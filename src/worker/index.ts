import { Hono } from 'hono'
import { cors } from 'hono/cors'
import type { ApiKeyRow, Env, FileRow, FolderRow, NoteRow } from './env'
import type {
  ApiKeyRecord,
  ApiScope,
  DriveFile,
  DriveFolder,
  DriveNote,
  NoteKind,
  StorageStats,
  StorageTier,
} from '../shared/types'
import {
  buildObjectKey,
  chooseProvider,
  createPresignedPutUrl,
  DEFAULT_B2_LIMIT,
  DEFAULT_R2_LIMIT,
  deleteObject,
  encodeS3Key,
  getObjectResponse,
  headObject,
  isB2Configured,
  isR2PresignedConfigured,
  putDirectToB2,
  sanitizeFilename,
  sanitizeFolder,
} from './storage'
import {
  generateApiKeyToken,
  isOpenAccess,
  requireScope,
  resolveAuth,
} from './auth'
import { emitRealtime, getHub, getRealtimeCount } from './hub'
import { buildOpenApiSpec } from './openapi'

export { DriveHub } from './hub'

const app = new Hono<{ Bindings: Env }>()

// Open CORS so any future app (Next.js, Convex, mobile, scripts) can call the REST API
app.use(
  '/api/*',
  cors({
    origin: '*',
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization', 'X-API-Key'],
    maxAge: 86400,
  }),
)

app.use(
  '/files/*',
  cors({
    origin: '*',
    allowMethods: ['GET', 'HEAD', 'OPTIONS'],
    exposeHeaders: ['Content-Length', 'Content-Range', 'ETag', 'X-Storage-Provider'],
    maxAge: 86400,
  }),
)

function mapFileRow(row: FileRow): DriveFile {
  let tags: string[] = []
  try {
    tags = JSON.parse(row.tags || '[]')
  } catch {
    tags = []
  }
  const encodedPath = encodeS3Key(row.key)
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    folder: row.folder,
    provider: row.provider,
    size: row.size,
    mime: row.mime,
    status: row.status,
    tags,
    isPublic: Boolean(row.is_public),
    downloads: row.downloads,
    url: `/files/${encodedPath}`,
    downloadUrl: `/files/${encodedPath}?download=1`,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function mapFolderRow(row: FolderRow): DriveFolder {
  return {
    path: row.path,
    name: row.name,
    parent: row.parent,
    createdAt: row.created_at,
  }
}

function mapKeyRow(row: ApiKeyRow): ApiKeyRecord {
  return {
    id: row.id,
    name: row.name,
    keyPrefix: row.key_prefix,
    scopes: row.scopes
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean) as ApiScope[],
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
  }
}

function detectNoteKind(content: string): NoteKind {
  const trimmed = content.trim()
  if (/```/.test(trimmed) || /^(curl |npm |npx |git |const |let |function |import |export |SELECT |CREATE )/im.test(trimmed)) {
    return 'code'
  }
  if (/https?:\/\/\S+/i.test(trimmed)) {
    return 'link'
  }
  return 'text'
}

function mapNoteRow(row: NoteRow, file?: DriveFile | null): DriveNote {
  let tags: string[] = []
  try {
    tags = JSON.parse(row.tags || '[]')
  } catch {
    tags = []
  }
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    content: row.content,
    tags,
    pinned: Boolean(row.pinned),
    fileId: row.file_id,
    file: file ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

async function hydrateNoteFile(db: D1Database, fileId: string | null): Promise<DriveFile | null> {
  if (!fileId) return null
  const f = await db
    .prepare(`SELECT * FROM files WHERE id = ? AND status = 'ready' LIMIT 1`)
    .bind(fileId)
    .first<FileRow>()
  return f ? mapFileRow(f) : null
}

async function ensureFolderChain(db: D1Database, folderPath: string) {
  const clean = sanitizeFolder(folderPath)
  if (clean === '/') return
  const parts = clean.slice(1).split('/')
  let current = ''
  const now = Date.now()
  for (const part of parts) {
    const parent = current || '/'
    current = `${current}/${part}`
    await db
      .prepare(
        `INSERT OR IGNORE INTO folders (path, name, parent, created_at) VALUES (?, ?, ?, ?)`,
      )
      .bind(current, part, parent, now)
      .run()
  }
}

async function getR2UsedBytes(db: D1Database): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COALESCE(SUM(size), 0) AS used FROM files WHERE provider = 'r2'`,
    )
    .first<{ used: number }>()
  return row?.used ?? 0
}

async function purgeFileCache(origin: string, key: string) {
  const encoded = encodeS3Key(key)
  const cache = caches.default
  await Promise.allSettled([
    cache.delete(new Request(`${origin}/files/${encoded}`, { method: 'GET' })),
    cache.delete(
      new Request(`${origin}/files/${encoded}?download=1`, { method: 'GET' }),
    ),
  ])
}

// ---------- Health & OpenAPI ----------
app.get('/api/health', (c) =>
  c.json({
    ok: true,
    service: 'edge-drive',
    authMode: isOpenAccess(c.env) ? 'open' : 'protected',
    r2Presigned: isR2PresignedConfigured(c.env),
    b2Configured: isB2Configured(c.env),
    ts: Date.now(),
  }),
)

app.get('/api/openapi.json', (c) => {
  const origin = new URL(c.req.url).origin
  return c.json(buildOpenApiSpec(origin))
})

// ---------- WebSocket Realtime Hub ----------
app.get('/ws', async (c) => {
  const auth = await resolveAuth(c.env, c.req.raw)
  if (!auth) {
    return c.json({ error: 'Unauthorized' }, 401)
  }
  const hub = getHub(c.env)
  return hub.fetch(c.req.raw)
})

// ---------- Stats ----------
app.get('/api/stats', requireScope('read'), async (c) => {
  const [usageRows, breakdownRow, folderCountRow, noteCountRow, clients] = await Promise.all([
    c.env.DB.prepare(
      `SELECT provider, COUNT(*) AS cnt, COALESCE(SUM(size), 0) AS used
       FROM files WHERE status = 'ready' GROUP BY provider`,
    ).all<{ provider: 'r2' | 'b2'; cnt: number; used: number }>(),
    c.env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN mime LIKE 'image/%' THEN size ELSE 0 END), 0) AS image_bytes,
         COALESCE(SUM(CASE WHEN mime LIKE 'video/%' THEN size ELSE 0 END), 0) AS video_bytes,
         COALESCE(SUM(CASE WHEN mime NOT LIKE 'image/%' AND mime NOT LIKE 'video/%' THEN size ELSE 0 END), 0) AS other_bytes
       FROM files WHERE status = 'ready'`,
    ).first<{ image_bytes: number; video_bytes: number; other_bytes: number }>(),
    c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM folders`).first<{ cnt: number }>(),
    c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM notes`).first<{ cnt: number }>(),
    getRealtimeCount(c.env),
  ])

  let r2Used = 0
  let r2Count = 0
  let b2Used = 0
  let b2Count = 0
  for (const r of usageRows.results) {
    if (r.provider === 'r2') {
      r2Used = r.used
      r2Count = r.cnt
    } else if (r.provider === 'b2') {
      b2Used = r.used
      b2Count = r.cnt
    }
  }

  const r2Limit = Number(c.env.R2_SOFT_LIMIT_BYTES) || DEFAULT_R2_LIMIT
  const b2Limit = Number(c.env.B2_SOFT_LIMIT_BYTES) || DEFAULT_B2_LIMIT
  const b2Ready = isB2Configured(c.env)

  const stats: StorageStats = {
    r2: {
      usedBytes: r2Used,
      limitBytes: r2Limit,
      fileCount: r2Count,
      presignedEnabled: isR2PresignedConfigured(c.env),
    },
    b2: {
      usedBytes: b2Used,
      limitBytes: b2Limit,
      fileCount: b2Count,
      configured: b2Ready,
    },
    total: {
      usedBytes: r2Used + b2Used,
      limitBytes: r2Limit + (b2Ready ? b2Limit : 0),
      fileCount: r2Count + b2Count,
      folderCount: folderCountRow?.cnt ?? 1,
      noteCount: noteCountRow?.cnt ?? 0,
    },
    breakdown: {
      imageBytes: breakdownRow?.image_bytes ?? 0,
      videoBytes: breakdownRow?.video_bytes ?? 0,
      otherBytes: breakdownRow?.other_bytes ?? 0,
    },
    authMode: isOpenAccess(c.env) ? 'open' : 'protected',
    realtimeClients: clients,
  }

  return c.json(stats)
})

// ---------- Files CRUD ----------
app.get('/api/files', requireScope('read'), async (c) => {
  const folderParam = c.req.query('folder')
  const q = c.req.query('q')?.trim()
  const provider = c.req.query('provider')
  const typeFilter = c.req.query('type')
  const tag = c.req.query('tag')?.trim()
  const showAll = c.req.query('all') === '1'
  const sort = c.req.query('sort') || 'newest'
  const limit = Math.min(Math.max(Number(c.req.query('limit') || 100), 1), 500)
  const offset = Math.max(Number(c.req.query('offset') || 0), 0)

  const where: string[] = [`status = 'ready'`]
  const params: (string | number)[] = []

  if (!showAll && !q) {
    where.push(`folder = ?`)
    params.push(sanitizeFolder(folderParam))
  } else if (folderParam && folderParam !== '/' && !showAll) {
    const clean = sanitizeFolder(folderParam)
    where.push(`(folder = ? OR folder LIKE ?)`)
    params.push(clean, `${clean}/%`)
  }

  if (q) {
    where.push(`(name LIKE ? OR key LIKE ? OR tags LIKE ?)`)
    const like = `%${q}%`
    params.push(like, like, like)
  }

  if (provider === 'r2' || provider === 'b2') {
    where.push(`provider = ?`)
    params.push(provider)
  }

  if (typeFilter === 'image') where.push(`mime LIKE 'image/%'`)
  else if (typeFilter === 'video') where.push(`mime LIKE 'video/%'`)
  else if (typeFilter === 'audio') where.push(`mime LIKE 'audio/%'`)
  else if (typeFilter === 'pdf') where.push(`mime = 'application/pdf'`)
  else if (typeFilter === 'text') {
    where.push(`(mime LIKE 'text/%' OR mime IN ('application/json', 'application/javascript', 'application/xml'))`)
  } else if (typeFilter === 'other') {
    where.push(`mime NOT LIKE 'image/%' AND mime NOT LIKE 'video/%' AND mime NOT LIKE 'audio/%' AND mime != 'application/pdf' AND mime NOT LIKE 'text/%'`)
  }

  if (tag) {
    where.push(`tags LIKE ?`)
    params.push(`%"${tag}"%`)
  }

  let orderBy = 'updated_at DESC'
  if (sort === 'name') orderBy = 'LOWER(name) ASC'
  else if (sort === 'size') orderBy = 'size DESC'
  else if (sort === 'oldest') orderBy = 'created_at ASC'

  const sql = `SELECT * FROM files WHERE ${where.join(' AND ')} ORDER BY ${orderBy} LIMIT ? OFFSET ?`
  const result = await c.env.DB.prepare(sql)
    .bind(...params, limit, offset)
    .all<FileRow>()

  const countRow = await c.env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM files WHERE ${where.join(' AND ')}`,
  )
    .bind(...params)
    .first<{ cnt: number }>()

  return c.json({
    items: result.results.map(mapFileRow),
    total: countRow?.cnt ?? result.results.length,
    limit,
    offset,
  })
})

app.get('/api/files/:id', requireScope('read'), async (c) => {
  const id = c.req.param('id')
  const row = await c.env.DB.prepare(`SELECT * FROM files WHERE id = ?`)
    .bind(id)
    .first<FileRow>()
  if (!row) return c.json({ error: 'File not found' }, 404)
  return c.json(mapFileRow(row))
})

// Init fast upload: returns presigned PUT URL (R2/B2) or direct Worker PUT fallback
app.post('/api/files/presign', requireScope('write'), async (c) => {
  const body = await c.req.json<{
    name: string
    size: number
    mime?: string
    folder?: string
    tier?: StorageTier
    tags?: string[]
    isPublic?: boolean
  }>()

  const name = sanitizeFilename(body.name || '')
  const size = Number(body.size)
  if (!name || !Number.isFinite(size) || size < 0) {
    return c.json({ error: 'Invalid name or size' }, 400)
  }

  const folder = sanitizeFolder(body.folder)
  const mime = body.mime?.trim() || 'application/octet-stream'
  const tags = Array.isArray(body.tags)
    ? body.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 20)
    : []
  const isPublic = body.isPublic === false ? 0 : 1

  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16)
  const key = buildObjectKey(folder, id, name)
  const r2Used = await getR2UsedBytes(c.env.DB)
  const provider = chooseProvider(c.env, body.tier, r2Used, size)

  await ensureFolderChain(c.env.DB, folder)

  const now = Date.now()
  await c.env.DB.prepare(
    `INSERT INTO files (id, key, name, folder, provider, size, mime, status, tags, is_public, downloads, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, 0, ?, ?)`,
  )
    .bind(id, key, name, folder, provider, size, mime, JSON.stringify(tags), isPublic, now, now)
    .run()

  const canPresign =
    provider === 'r2' ? isR2PresignedConfigured(c.env) : isB2Configured(c.env)

  const encoded = encodeS3Key(key)
  if (canPresign) {
    const uploadUrl = await createPresignedPutUrl(c.env, provider, key, 600)
    return c.json({
      id,
      key,
      provider,
      uploadMode: 'presigned' as const,
      uploadUrl,
      confirmUrl: `/api/files/${id}/confirm`,
      url: `/files/${encoded}`,
      downloadUrl: `/files/${encoded}?download=1`,
      method: 'PUT' as const,
    })
  }

  // Zero-config direct Worker upload fallback (local wrangler dev / R2 binding only)
  return c.json({
    id,
    key,
    provider,
    uploadMode: 'direct' as const,
    uploadUrl: `/api/files/upload/${id}`,
    confirmUrl: `/api/files/${id}/confirm`,
    url: `/files/${encoded}`,
    downloadUrl: `/files/${encoded}?download=1`,
    method: 'PUT' as const,
  })
})

// Direct raw streaming PUT (used automatically when presigned credentials aren't set, or via curl -T)
app.put('/api/files/upload/:id', requireScope('write'), async (c) => {
  const id = c.req.param('id')
  const row = await c.env.DB.prepare(`SELECT * FROM files WHERE id = ?`)
    .bind(id)
    .first<FileRow>()
  if (!row) return c.json({ error: 'Upload session not found' }, 404)

  const body = c.req.raw.body
  if (!body) return c.json({ error: 'Empty body' }, 400)

  const mime = c.req.header('Content-Type') || row.mime || 'application/octet-stream'

  let actualSize = row.size
  if (row.provider === 'r2') {
    const obj = await c.env.R2.put(row.key, body, {
      httpMetadata: { contentType: mime },
    })
    actualSize = obj?.size ?? row.size
  } else {
    const res = await putDirectToB2(c.env, row.key, body, mime, row.size)
    if (!res.ok) {
      return c.json({ error: `B2 upload failed (${res.status})` }, 502)
    }
  }

  const now = Date.now()
  await c.env.DB.prepare(
    `UPDATE files SET status = 'ready', size = ?, mime = ?, updated_at = ? WHERE id = ?`,
  )
    .bind(actualSize, mime, now, id)
    .run()

  const updated = await c.env.DB.prepare(`SELECT * FROM files WHERE id = ?`)
    .bind(id)
    .first<FileRow>()
  const file = mapFileRow(updated!)

  c.executionCtx.waitUntil(
    emitRealtime(c.env, { type: 'file.created', file, ts: now }),
  )

  return c.json(file, 201)
})

// Confirm after browser PUTs directly to presigned URL
app.post('/api/files/:id/confirm', requireScope('write'), async (c) => {
  const id = c.req.param('id')
  const row = await c.env.DB.prepare(`SELECT * FROM files WHERE id = ?`)
    .bind(id)
    .first<FileRow>()
  if (!row) return c.json({ error: 'File not found' }, 404)

  const meta = await headObject(c.env, row.provider, row.key)
  if (!meta.exists) {
    return c.json({ error: 'Object not found in bucket yet' }, 409)
  }

  const finalSize = meta.size ?? row.size
  const now = Date.now()
  await c.env.DB.prepare(
    `UPDATE files SET status = 'ready', size = ?, updated_at = ? WHERE id = ?`,
  )
    .bind(finalSize, now, id)
    .run()

  const updated = await c.env.DB.prepare(`SELECT * FROM files WHERE id = ?`)
    .bind(id)
    .first<FileRow>()
  const file = mapFileRow(updated!)

  c.executionCtx.waitUntil(
    emitRealtime(c.env, { type: 'file.created', file, ts: now }),
  )

  return c.json(file)
})

// Convenient single-shot multipart upload for external apps (curl -F file=@a.png)
app.post('/api/files/upload', requireScope('write'), async (c) => {
  const form = await c.req.formData()
  const rawFile = form.get('file')
  if (!rawFile || typeof rawFile === 'string') {
    return c.json({ error: 'Missing multipart field "file"' }, 400)
  }
  const uploadedFile = rawFile as unknown as File

  const name = sanitizeFilename(uploadedFile.name || 'upload.bin')
  const folder = sanitizeFolder(String(form.get('folder') || '/'))
  const tier = (String(form.get('tier') || 'auto') as StorageTier) || 'auto'
  const isPublic = String(form.get('isPublic') ?? 'true') !== 'false' ? 1 : 0
  const rawTags = String(form.get('tags') || '')
  const tags = rawTags
    ? rawTags.split(',').map((t) => t.trim()).filter(Boolean).slice(0, 20)
    : []
  const mime = uploadedFile.type || 'application/octet-stream'
  const size = uploadedFile.size

  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16)
  const key = buildObjectKey(folder, id, name)
  const r2Used = await getR2UsedBytes(c.env.DB)
  const provider = chooseProvider(c.env, tier, r2Used, size)

  await ensureFolderChain(c.env.DB, folder)

  if (provider === 'r2') {
    await c.env.R2.put(key, uploadedFile.stream(), {
      httpMetadata: { contentType: mime },
    })
  } else {
    const res = await putDirectToB2(c.env, key, uploadedFile.stream(), mime, size)
    if (!res.ok) {
      return c.json({ error: `B2 upload failed (${res.status})` }, 502)
    }
  }

  const now = Date.now()
  await c.env.DB.prepare(
    `INSERT INTO files (id, key, name, folder, provider, size, mime, status, tags, is_public, downloads, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'ready', ?, ?, 0, ?, ?)`,
  )
    .bind(id, key, name, folder, provider, size, mime, JSON.stringify(tags), isPublic, now, now)
    .run()

  const row = await c.env.DB.prepare(`SELECT * FROM files WHERE id = ?`)
    .bind(id)
    .first<FileRow>()
  const file = mapFileRow(row!)

  c.executionCtx.waitUntil(
    emitRealtime(c.env, { type: 'file.created', file, ts: now }),
  )

  return c.json(file, 201)
})

// Update metadata (rename, move folder, tags, visibility)
app.patch('/api/files/:id', requireScope('write'), async (c) => {
  const id = c.req.param('id')
  const row = await c.env.DB.prepare(`SELECT * FROM files WHERE id = ?`)
    .bind(id)
    .first<FileRow>()
  if (!row) return c.json({ error: 'File not found' }, 404)

  const body = await c.req.json<{
    name?: string
    folder?: string
    tags?: string[]
    isPublic?: boolean
  }>()

  const nextName = body.name ? sanitizeFilename(body.name) : row.name
  const nextFolder = body.folder !== undefined ? sanitizeFolder(body.folder) : row.folder
  const nextTags = Array.isArray(body.tags)
    ? JSON.stringify(body.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 20))
    : row.tags
  const nextPublic = body.isPublic !== undefined ? (body.isPublic ? 1 : 0) : row.is_public

  if (nextFolder !== row.folder) {
    await ensureFolderChain(c.env.DB, nextFolder)
  }

  const now = Date.now()
  await c.env.DB.prepare(
    `UPDATE files SET name = ?, folder = ?, tags = ?, is_public = ?, updated_at = ? WHERE id = ?`,
  )
    .bind(nextName, nextFolder, nextTags, nextPublic, now, id)
    .run()

  if (nextPublic !== row.is_public) {
    const origin = new URL(c.req.url).origin
    c.executionCtx.waitUntil(purgeFileCache(origin, row.key))
  }

  const updated = await c.env.DB.prepare(`SELECT * FROM files WHERE id = ?`)
    .bind(id)
    .first<FileRow>()
  const file = mapFileRow(updated!)

  c.executionCtx.waitUntil(
    emitRealtime(c.env, { type: 'file.updated', file, ts: now }),
  )

  return c.json(file)
})

// Delete file from storage bucket, D1, and edge cache
app.delete('/api/files/:id', requireScope('delete'), async (c) => {
  const id = c.req.param('id')
  const row = await c.env.DB.prepare(`SELECT * FROM files WHERE id = ?`)
    .bind(id)
    .first<FileRow>()
  if (!row) return c.json({ error: 'File not found' }, 404)

  await deleteObject(c.env, row.provider, row.key)
  await c.env.DB.prepare(`DELETE FROM files WHERE id = ?`).bind(id).run()

  const origin = new URL(c.req.url).origin
  c.executionCtx.waitUntil(
    Promise.all([
      purgeFileCache(origin, row.key),
      emitRealtime(c.env, {
        type: 'file.deleted',
        id: row.id,
        key: row.key,
        folder: row.folder,
        ts: Date.now(),
      }),
    ]),
  )

  return c.json({ ok: true, id: row.id, key: row.key, provider: row.provider })
})

// ---------- Folders CRUD ----------
app.get('/api/folders', requireScope('read'), async (c) => {
  const res = await c.env.DB.prepare(
    `SELECT * FROM folders ORDER BY path ASC`,
  ).all<FolderRow>()
  return c.json({ items: res.results.map(mapFolderRow) })
})

app.post('/api/folders', requireScope('write'), async (c) => {
  const body = await c.req.json<{ path?: string; name?: string; parent?: string }>()
  let targetPath = '/'
  if (body.path) {
    targetPath = sanitizeFolder(body.path)
  } else if (body.name) {
    const parent = sanitizeFolder(body.parent)
    const cleanName = sanitizeFilename(body.name).replace(/\//g, '-')
    targetPath = parent === '/' ? `/${cleanName}` : `${parent}/${cleanName}`
  }

  if (targetPath === '/') {
    return c.json({ error: 'Folder name is required' }, 400)
  }

  await ensureFolderChain(c.env.DB, targetPath)
  const row = await c.env.DB.prepare(`SELECT * FROM folders WHERE path = ?`)
    .bind(targetPath)
    .first<FolderRow>()
  const folder = mapFolderRow(row!)

  c.executionCtx.waitUntil(
    emitRealtime(c.env, { type: 'folder.created', folder, ts: Date.now() }),
  )

  return c.json(folder, 201)
})

app.delete('/api/folders', requireScope('delete'), async (c) => {
  const target = sanitizeFolder(c.req.query('path'))
  const recursive = c.req.query('recursive') === '1'
  if (target === '/') return c.json({ error: 'Cannot delete root folder' }, 400)

  const filesInside = await c.env.DB.prepare(
    `SELECT id, key, provider FROM files WHERE folder = ? OR folder LIKE ?`,
  )
    .bind(target, `${target}/%`)
    .all<Pick<FileRow, 'id' | 'key' | 'provider'>>()

  if (filesInside.results.length > 0 && !recursive) {
    return c.json(
      {
        error: 'Folder not empty. Pass ?recursive=1 to delete contents.',
        fileCount: filesInside.results.length,
      },
      409,
    )
  }

  const origin = new URL(c.req.url).origin
  await Promise.allSettled(
    filesInside.results.map(async (f) => {
      await deleteObject(c.env, f.provider, f.key)
      await purgeFileCache(origin, f.key)
    }),
  )

  await c.env.DB.prepare(
    `DELETE FROM files WHERE folder = ? OR folder LIKE ?`,
  )
    .bind(target, `${target}/%`)
    .run()

  await c.env.DB.prepare(
    `DELETE FROM folders WHERE path = ? OR path LIKE ?`,
  )
    .bind(target, `${target}/%`)
    .run()

  c.executionCtx.waitUntil(
    emitRealtime(c.env, { type: 'folder.deleted', path: target, ts: Date.now() }),
  )

  return c.json({ ok: true, deletedPath: target, deletedFiles: filesInside.results.length })
})

// ---------- Scoped API Keys CRUD (for future apps!) ----------
app.get('/api/keys', requireScope('admin'), async (c) => {
  const res = await c.env.DB.prepare(
    `SELECT * FROM api_keys WHERE revoked_at IS NULL ORDER BY created_at DESC`,
  ).all<ApiKeyRow>()
  return c.json({ items: res.results.map(mapKeyRow) })
})

app.post('/api/keys', requireScope('admin'), async (c) => {
  const body = await c.req.json<{ name: string; scopes?: ApiScope[] }>()
  const name = body.name?.trim()
  if (!name) return c.json({ error: 'Key name is required' }, 400)

  const allowed: ApiScope[] = ['read', 'write', 'delete', 'admin']
  const scopes =
    Array.isArray(body.scopes) && body.scopes.length > 0
      ? body.scopes.filter((s): s is ApiScope => allowed.includes(s))
      : (['read', 'write', 'delete'] as ApiScope[])

  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12)
  const { token, prefix, hash } = await generateApiKeyToken()
  const now = Date.now()

  await c.env.DB.prepare(
    `INSERT INTO api_keys (id, name, key_prefix, key_hash, scopes, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, name, prefix, hash, scopes.join(','), now)
    .run()

  c.executionCtx.waitUntil(
    emitRealtime(c.env, { type: 'key.changed', ts: now }),
  )

  return c.json(
    {
      id,
      name,
      keyPrefix: prefix,
      scopes,
      lastUsedAt: null,
      createdAt: now,
      revokedAt: null,
      token, // Shown once!
    },
    201,
  )
})

app.delete('/api/keys/:id', requireScope('admin'), async (c) => {
  const id = c.req.param('id')
  await c.env.DB.prepare(`UPDATE api_keys SET revoked_at = ? WHERE id = ?`)
    .bind(Date.now(), id)
    .run()
  c.executionCtx.waitUntil(
    emitRealtime(c.env, { type: 'key.changed', ts: Date.now() }),
  )
  return c.json({ ok: true, id })
})

// ---------- Zalo "My Documents" style Notes / Links / Prompts / Code CRUD ----------
app.get('/api/notes', requireScope('read'), async (c) => {
  const kind = c.req.query('kind')
  const pinnedOnly = c.req.query('pinned') === '1'
  const hasFile = c.req.query('hasFile') === '1'
  const q = c.req.query('q')?.trim()
  const limit = Math.min(Math.max(Number(c.req.query('limit') || 200), 1), 500)

  const where: string[] = []
  const params: (string | number)[] = []

  if (kind === 'text' || kind === 'link' || kind === 'prompt' || kind === 'code') {
    where.push(`kind = ?`)
    params.push(kind)
  }
  if (pinnedOnly) where.push(`pinned = 1`)
  if (hasFile) where.push(`file_id IS NOT NULL`)
  if (q) {
    where.push(`(title LIKE ? OR content LIKE ? OR tags LIKE ?)`)
    const like = `%${q}%`
    params.push(like, like, like)
  }

  const sql = `SELECT * FROM notes${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY pinned DESC, created_at ASC LIMIT ?`
  const res = await c.env.DB.prepare(sql)
    .bind(...params, limit)
    .all<NoteRow>()

  const fileIds = Array.from(
    new Set(res.results.map((r) => r.file_id).filter((id): id is string => Boolean(id))),
  )

  const fileMap = new Map<string, DriveFile>()
  if (fileIds.length > 0) {
    const placeholders = fileIds.map(() => '?').join(',')
    const filesRes = await c.env.DB.prepare(
      `SELECT * FROM files WHERE id IN (${placeholders}) AND status = 'ready'`,
    )
      .bind(...fileIds)
      .all<FileRow>()
    for (const f of filesRes.results) {
      fileMap.set(f.id, mapFileRow(f))
    }
  }

  return c.json({
    items: res.results.map((r) => mapNoteRow(r, r.file_id ? fileMap.get(r.file_id) ?? null : null)),
    total: res.results.length,
  })
})

app.post('/api/notes', requireScope('write'), async (c) => {
  const body = await c.req.json<{
    kind?: NoteKind | 'auto'
    title?: string
    content?: string
    tags?: string[]
    pinned?: boolean
    fileId?: string | null
  }>()

  const content = (body.content ?? '').trim()
  const fileId = body.fileId?.trim() || null
  if (!content && !fileId) {
    return c.json({ error: 'Content or fileId is required' }, 400)
  }

  const allowedKinds: NoteKind[] = ['text', 'link', 'prompt', 'code']
  const kind: NoteKind =
    body.kind && body.kind !== 'auto' && allowedKinds.includes(body.kind)
      ? body.kind
      : detectNoteKind(content)

  const title = (body.title ?? '').trim().slice(0, 120)
  const tags = Array.isArray(body.tags)
    ? body.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 20)
    : []
  const pinned = body.pinned ? 1 : 0
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16)
  const now = Date.now()

  await c.env.DB.prepare(
    `INSERT INTO notes (id, kind, title, content, tags, pinned, file_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, kind, title, content, JSON.stringify(tags), pinned, fileId, now, now)
    .run()

  const row = await c.env.DB.prepare(`SELECT * FROM notes WHERE id = ?`)
    .bind(id)
    .first<NoteRow>()
  const hydratedFile = await hydrateNoteFile(c.env.DB, row!.file_id)
  const note = mapNoteRow(row!, hydratedFile)

  c.executionCtx.waitUntil(
    emitRealtime(c.env, { type: 'note.created', note, ts: now }),
  )

  return c.json(note, 201)
})

app.patch('/api/notes/:id', requireScope('write'), async (c) => {
  const id = c.req.param('id')
  const row = await c.env.DB.prepare(`SELECT * FROM notes WHERE id = ?`)
    .bind(id)
    .first<NoteRow>()
  if (!row) return c.json({ error: 'Note not found' }, 404)

  const body = await c.req.json<{
    kind?: NoteKind
    title?: string
    content?: string
    tags?: string[]
    pinned?: boolean
  }>()

  const allowedKinds: NoteKind[] = ['text', 'link', 'prompt', 'code']
  const nextKind = body.kind && allowedKinds.includes(body.kind) ? body.kind : row.kind
  const nextTitle = body.title !== undefined ? body.title.trim().slice(0, 120) : row.title
  const nextContent = body.content !== undefined ? body.content.trim() : row.content
  const nextTags = Array.isArray(body.tags)
    ? JSON.stringify(body.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 20))
    : row.tags
  const nextPinned = body.pinned !== undefined ? (body.pinned ? 1 : 0) : row.pinned
  const now = Date.now()

  await c.env.DB.prepare(
    `UPDATE notes SET kind = ?, title = ?, content = ?, tags = ?, pinned = ?, updated_at = ? WHERE id = ?`,
  )
    .bind(nextKind, nextTitle, nextContent, nextTags, nextPinned, now, id)
    .run()

  const updated = await c.env.DB.prepare(`SELECT * FROM notes WHERE id = ?`)
    .bind(id)
    .first<NoteRow>()
  const hydratedFile = await hydrateNoteFile(c.env.DB, updated!.file_id)
  const note = mapNoteRow(updated!, hydratedFile)

  c.executionCtx.waitUntil(
    emitRealtime(c.env, { type: 'note.updated', note, ts: now }),
  )

  return c.json(note)
})

app.delete('/api/notes/:id', requireScope('delete'), async (c) => {
  const id = c.req.param('id')
  const row = await c.env.DB.prepare(`SELECT id FROM notes WHERE id = ?`)
    .bind(id)
    .first<{ id: string }>()
  if (!row) return c.json({ error: 'Note not found' }, 404)

  await c.env.DB.prepare(`DELETE FROM notes WHERE id = ?`).bind(id).run()
  c.executionCtx.waitUntil(
    emitRealtime(c.env, { type: 'note.deleted', id, ts: Date.now() }),
  )

  return c.json({ ok: true, id })
})

// ---------- Ultra-fast Edge-Cached File Serving (R2 native + B2 Bandwidth Alliance) ----------
app.get('/files/*', async (c) => {
  const reqUrl = new URL(c.req.url)
  const wantsDownload = reqUrl.searchParams.get('download') === '1'
  const isRangeRequest = Boolean(c.req.header('Range'))

  const cache = caches.default
  const cacheKey = new Request(reqUrl.toString(), { method: 'GET' })

  if (!isRangeRequest) {
    const cached = await cache.match(cacheKey)
    if (cached) return cached
  }

  const rawPath = reqUrl.pathname.replace(/^\/files\//, '')
  const key = rawPath
    .split('/')
    .map((s) => decodeURIComponent(s))
    .join('/')

  const row = await c.env.DB.prepare(
    `SELECT * FROM files WHERE key = ? AND status = 'ready' LIMIT 1`,
  )
    .bind(key)
    .first<FileRow>()

  if (!row) return c.text('File not found', 404)

  if (!row.is_public) {
    const auth = await resolveAuth(c.env, c.req.raw)
    if (!auth || (!auth.scopes.includes('admin') && !auth.scopes.includes('read'))) {
      return c.text('Unauthorized', 401)
    }
  }

  const upstream = await getObjectResponse(c.env, row.provider, row.key, c.req.raw.headers)
  if (!upstream.ok && upstream.status !== 206 && upstream.status !== 304) {
    return c.text('Upstream object unavailable', upstream.status === 404 ? 404 : 502)
  }

  const headers = new Headers(upstream.headers)
  headers.set('Content-Type', row.mime || headers.get('Content-Type') || 'application/octet-stream')
  headers.set('X-Storage-Provider', row.provider)
  headers.set('Accept-Ranges', 'bytes')

  const safeDispName = row.name.replace(/["\r\n]/g, '_')
  headers.set(
    'Content-Disposition',
    `${wantsDownload ? 'attachment' : 'inline'}; filename="${safeDispName}"; filename*=UTF-8''${encodeURIComponent(row.name)}`,
  )

  if (row.is_public) {
    headers.set('Cache-Control', 'public, max-age=31536000, immutable')
  } else {
    headers.set('Cache-Control', 'private, no-store')
  }

  const res = new Response(upstream.status === 304 ? null : upstream.body, {
    status: upstream.status,
    headers,
  })

  if (row.is_public && res.status === 200) {
    c.executionCtx.waitUntil(cache.put(cacheKey, res.clone()))
  }

  if (res.status === 200 && !isRangeRequest) {
    c.executionCtx.waitUntil(
      c.env.DB.prepare(`UPDATE files SET downloads = downloads + 1 WHERE id = ?`)
        .bind(row.id)
        .run(),
    )
  }

  return res
})

// Fallback to Cloudflare Workers Static Assets (SPA)
app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw))

export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledEvent, env: Env) {
    // Clean up abandoned pending uploads older than 1 hour
    const cutoff = Date.now() - 60 * 60 * 1000
    await env.DB.prepare(
      `DELETE FROM files WHERE status = 'pending' AND created_at < ?`,
    )
      .bind(cutoff)
      .run()
  },
}
