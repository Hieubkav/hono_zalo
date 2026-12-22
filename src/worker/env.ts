export interface Env {
  ASSETS: Fetcher
  R2: R2Bucket
  DB: D1Database
  DRIVE_HUB: DurableObjectNamespace

  // Vars
  R2_SOFT_LIMIT_BYTES: string
  B2_SOFT_LIMIT_BYTES: string
  ALLOW_OPEN_ACCESS?: string
  MAX_DIRECT_UPLOAD_BYTES?: string
  R2_BUCKET?: string
  R2_ENDPOINT?: string
  B2_BUCKET?: string
  B2_REGION?: string
  B2_ENDPOINT?: string

  // Secrets (optional in local dev)
  MASTER_KEY?: string
  R2_ACCESS_KEY_ID?: string
  R2_SECRET_ACCESS_KEY?: string
  B2_KEY_ID?: string
  B2_APP_KEY?: string
}

export interface FileRow {
  id: string
  key: string
  name: string
  folder: string
  provider: 'r2' | 'b2'
  size: number
  mime: string
  status: 'pending' | 'ready'
  tags: string
  is_public: number
  downloads: number
  created_at: number
  updated_at: number
}

export interface FolderRow {
  path: string
  name: string
  parent: string
  created_at: number
}

export interface ApiKeyRow {
  id: string
  name: string
  key_prefix: string
  key_hash: string
  scopes: string
  last_used_at: number | null
  created_at: number
  revoked_at: number | null
}

export interface NoteRow {
  id: string
  kind: 'text' | 'link' | 'prompt' | 'code'
  title: string
  content: string
  tags: string
  pinned: number
  file_id: string | null
  created_at: number
  updated_at: number
}
