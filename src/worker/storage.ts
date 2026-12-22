import { AwsClient } from 'aws4fetch'
import type { Env } from './env'
import type { Provider, StorageTier } from '../shared/types'

export const DEFAULT_R2_LIMIT = 10_200_547_328 // ~9.5 GB safety headroom under 10 GB free
export const DEFAULT_B2_LIMIT = 10_200_547_328 // ~9.5 GB safety headroom under 10 GB free

export function encodeS3Key(key: string): string {
  return key
    .replace(/^\/+/, '')
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

export function sanitizeFolder(folder?: string): string {
  if (!folder) return '/'
  const cleaned = folder
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/\/$/, '')
  if (!cleaned || cleaned === '/') return '/'
  return cleaned.startsWith('/') ? cleaned : `/${cleaned}`
}

export function sanitizeFilename(name: string): string {
  const base = name.split(/[/\\]/).pop() || 'file'
  return base.replace(/[\r\n\0<>:"|?*]/g, '_').trim() || 'file'
}

export function buildObjectKey(folder: string, id: string, filename: string): string {
  const cleanFolder = sanitizeFolder(folder).replace(/^\/+/, '')
  const safeName = sanitizeFilename(filename)
  const prefix = cleanFolder ? `${cleanFolder}/` : ''
  return `${prefix}${id}-${safeName}`
}

export function isR2PresignedConfigured(env: Env): boolean {
  return Boolean(
    env.R2_ACCESS_KEY_ID &&
      env.R2_SECRET_ACCESS_KEY &&
      env.R2_ENDPOINT &&
      env.R2_BUCKET,
  )
}

export function isB2Configured(env: Env): boolean {
  return Boolean(
    env.B2_KEY_ID && env.B2_APP_KEY && env.B2_ENDPOINT && env.B2_BUCKET,
  )
}

function getS3Client(env: Env, provider: Provider) {
  if (provider === 'r2') {
    if (!isR2PresignedConfigured(env)) {
      throw new Error('R2 S3 credentials are not configured')
    }
    const endpoint = env.R2_ENDPOINT!.replace(/\/+$/, '')
    return {
      client: new AwsClient({
        accessKeyId: env.R2_ACCESS_KEY_ID!,
        secretAccessKey: env.R2_SECRET_ACCESS_KEY!,
        region: 'auto',
        service: 's3',
      }),
      urlFor: (key: string) => `${endpoint}/${env.R2_BUCKET}/${encodeS3Key(key)}`,
    }
  }

  if (!isB2Configured(env)) {
    throw new Error('Backblaze B2 credentials are not configured')
  }
  const endpoint = env.B2_ENDPOINT!.replace(/\/+$/, '')
  return {
    client: new AwsClient({
      accessKeyId: env.B2_KEY_ID!,
      secretAccessKey: env.B2_APP_KEY!,
      region: env.B2_REGION || 'us-west-004',
      service: 's3',
    }),
    urlFor: (key: string) => `${endpoint}/${env.B2_BUCKET}/${encodeS3Key(key)}`,
  }
}

export function chooseProvider(
  env: Env,
  tier: StorageTier | undefined,
  r2UsedBytes: number,
  incomingSize: number,
): Provider {
  const b2Ready = isB2Configured(env)
  if (!b2Ready) return 'r2'
  if (tier === 'cold') return 'b2'
  if (tier === 'hot') return 'r2'
  const r2Limit = Number(env.R2_SOFT_LIMIT_BYTES) || DEFAULT_R2_LIMIT
  return r2UsedBytes + incomingSize <= r2Limit ? 'r2' : 'b2'
}

export async function createPresignedPutUrl(
  env: Env,
  provider: Provider,
  key: string,
  expiresSeconds = 600,
): Promise<string> {
  const { client, urlFor } = getS3Client(env, provider)
  const url = new URL(urlFor(key))
  url.searchParams.set('X-Amz-Expires', String(expiresSeconds))
  const signed = await client.sign(
    new Request(url.toString(), { method: 'PUT' }),
    { aws: { signQuery: true } },
  )
  return signed.url
}

export async function headObject(
  env: Env,
  provider: Provider,
  key: string,
): Promise<{ exists: boolean; size?: number; etag?: string }> {
  if (provider === 'r2') {
    const obj = await env.R2.head(key)
    if (!obj) return { exists: false }
    return { exists: true, size: obj.size, etag: obj.httpEtag }
  }
  const { client, urlFor } = getS3Client(env, 'b2')
  const res = await client.fetch(urlFor(key), { method: 'HEAD' })
  if (!res.ok) return { exists: false }
  const len = res.headers.get('Content-Length')
  return {
    exists: true,
    size: len ? Number(len) : undefined,
    etag: res.headers.get('ETag') ?? undefined,
  }
}

export async function putDirectToB2(
  env: Env,
  key: string,
  body: ReadableStream | ArrayBuffer | Uint8Array | string,
  mime: string,
  size?: number,
): Promise<Response> {
  const { client, urlFor } = getS3Client(env, 'b2')
  const headers: Record<string, string> = { 'Content-Type': mime }
  if (typeof size === 'number' && size > 0) {
    headers['Content-Length'] = String(size)
  }
  return client.fetch(urlFor(key), {
    method: 'PUT',
    headers,
    body,
  })
}

export async function getObjectResponse(
  env: Env,
  provider: Provider,
  key: string,
  requestHeaders: Headers,
): Promise<Response> {
  const rangeHeader = requestHeaders.get('Range')
  const ifNoneMatch = requestHeaders.get('If-None-Match')

  if (provider === 'r2') {
    const obj = await env.R2.get(key, {
      range: rangeHeader ? requestHeaders : undefined,
      onlyIf: ifNoneMatch ? requestHeaders : undefined,
    })
    if (!obj) return new Response('Not found', { status: 404 })

    const headers = new Headers()
    obj.writeHttpMetadata(headers)
    if (obj.httpEtag) headers.set('ETag', obj.httpEtag)

    // R2 returns R2Object (without body) when conditional request fails with 304
    if (!('body' in obj)) {
      return new Response(null, { status: 304, headers })
    }

    if (rangeHeader && obj.range && 'offset' in obj.range && 'length' in obj.range) {
      const start = obj.range.offset ?? 0
      const len = obj.range.length ?? obj.size - start
      const end = start + len - 1
      headers.set('Content-Range', `bytes ${start}-${end}/${obj.size}`)
      headers.set('Content-Length', String(len))
      headers.set('Accept-Ranges', 'bytes')
      return new Response(obj.body, { status: 206, headers })
    }

    headers.set('Content-Length', String(obj.size))
    headers.set('Accept-Ranges', 'bytes')
    return new Response(obj.body, { status: 200, headers })
  }

  // B2 proxied through Cloudflare => Bandwidth Alliance ($0 egress)
  const { client, urlFor } = getS3Client(env, 'b2')
  const forwardHeaders = new Headers()
  if (rangeHeader) forwardHeaders.set('Range', rangeHeader)
  if (ifNoneMatch) forwardHeaders.set('If-None-Match', ifNoneMatch)

  return client.fetch(urlFor(key), {
    method: 'GET',
    headers: forwardHeaders,
  })
}

export async function deleteObject(
  env: Env,
  provider: Provider,
  key: string,
): Promise<void> {
  if (provider === 'r2') {
    await env.R2.delete(key)
    return
  }
  const { client, urlFor } = getS3Client(env, 'b2')
  await client.fetch(urlFor(key), { method: 'DELETE' })
}
