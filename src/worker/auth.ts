import type { MiddlewareHandler } from 'hono'
import type { ApiKeyRow, Env } from './env'
import type { ApiScope } from '../shared/types'

export interface AuthContext {
  mode: 'open' | 'master' | 'key'
  keyId?: string
  scopes: ApiScope[]
}

export function isOpenAccess(env: Env): boolean {
  return !env.MASTER_KEY && env.ALLOW_OPEN_ACCESS !== 'false'
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

export function extractToken(req: Request): string | null {
  const auth = req.headers.get('Authorization')
  if (auth?.startsWith('Bearer ')) {
    const token = auth.slice(7).trim()
    if (token) return token
  }
  const apiKey = req.headers.get('X-API-Key')?.trim()
  if (apiKey) return apiKey

  const url = new URL(req.url)
  const qToken = url.searchParams.get('token')?.trim()
  if (qToken) return qToken

  return null
}

export async function resolveAuth(env: Env, req: Request): Promise<AuthContext | null> {
  const token = extractToken(req)

  if (token) {
    if (env.MASTER_KEY && constantTimeEqual(token, env.MASTER_KEY)) {
      return {
        mode: 'master',
        scopes: ['read', 'write', 'delete', 'admin'],
      }
    }

    const hash = await sha256Hex(token)
    const row = await env.DB.prepare(
      `SELECT id, scopes, revoked_at FROM api_keys WHERE key_hash = ? LIMIT 1`,
    )
      .bind(hash)
      .first<Pick<ApiKeyRow, 'id' | 'scopes' | 'revoked_at'>>()

    if (row && !row.revoked_at) {
      const scopes = row.scopes
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean) as ApiScope[]
      return {
        mode: 'key',
        keyId: row.id,
        scopes,
      }
    }
    return null
  }

  if (isOpenAccess(env)) {
    return {
      mode: 'open',
      scopes: ['read', 'write', 'delete', 'admin'],
    }
  }

  return null
}

export function requireScope(
  scope: ApiScope,
): MiddlewareHandler<{ Bindings: Env; Variables: { auth: AuthContext } }> {
  return async (c, next) => {
    const auth = await resolveAuth(c.env, c.req.raw)
    if (!auth) {
      return c.json(
        {
          error: 'Unauthorized',
          hint: 'Pass Authorization: Bearer <API_KEY> or X-API-Key header.',
        },
        401,
      )
    }

    if (!auth.scopes.includes('admin') && !auth.scopes.includes(scope)) {
      return c.json(
        { error: `Forbidden: missing required scope "${scope}"` },
        403,
      )
    }

    if (auth.mode === 'key' && auth.keyId) {
      c.executionCtx.waitUntil(
        c.env.DB.prepare(`UPDATE api_keys SET last_used_at = ? WHERE id = ?`)
          .bind(Date.now(), auth.keyId)
          .run(),
      )
    }

    c.set('auth', auth)
    await next()
  }
}

export async function generateApiKeyToken(): Promise<{
  token: string
  prefix: string
  hash: string
}> {
  const bytes = new Uint8Array(24)
  crypto.getRandomValues(bytes)
  const raw = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
  const token = `edrv_${raw}`
  const prefix = `${token.slice(0, 12)}...${token.slice(-4)}`
  const hash = await sha256Hex(token)
  return { token, prefix, hash }
}
