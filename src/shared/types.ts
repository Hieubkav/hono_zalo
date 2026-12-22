export type Provider = 'r2' | 'b2'
export type StorageTier = 'auto' | 'hot' | 'cold'
export type FileStatus = 'pending' | 'ready'
export type ApiScope = 'read' | 'write' | 'delete' | 'admin'
export type NoteKind = 'text' | 'link' | 'prompt' | 'code'

export interface DriveFile {
  id: string
  key: string
  name: string
  folder: string
  provider: Provider
  size: number
  mime: string
  status: FileStatus
  tags: string[]
  isPublic: boolean
  downloads: number
  url: string
  downloadUrl: string
  createdAt: number
  updatedAt: number
}

export interface DriveFolder {
  path: string
  name: string
  parent: string
  createdAt: number
}

export interface DriveNote {
  id: string
  kind: NoteKind
  title: string
  content: string
  tags: string[]
  pinned: boolean
  fileId: string | null
  file?: DriveFile | null
  createdAt: number
  updatedAt: number
}

export interface StorageStats {
  r2: {
    usedBytes: number
    limitBytes: number
    fileCount: number
    presignedEnabled: boolean
  }
  b2: {
    usedBytes: number
    limitBytes: number
    fileCount: number
    configured: boolean
  }
  total: {
    usedBytes: number
    limitBytes: number
    fileCount: number
    folderCount: number
    noteCount: number
  }
  breakdown: {
    imageBytes: number
    videoBytes: number
    otherBytes: number
  }
  authMode: 'open' | 'protected'
  realtimeClients?: number
}

export interface ApiKeyRecord {
  id: string
  name: string
  keyPrefix: string
  scopes: ApiScope[]
  lastUsedAt: number | null
  createdAt: number
  revokedAt: number | null
}

export interface CreatedApiKey extends ApiKeyRecord {
  token: string
}

export type RealtimeEvent =
  | { type: 'connected'; clients: number; ts: number }
  | { type: 'presence'; clients: number; ts: number }
  | { type: 'file.created'; file: DriveFile; ts: number }
  | { type: 'file.updated'; file: DriveFile; ts: number }
  | { type: 'file.deleted'; id: string; key: string; folder: string; ts: number }
  | { type: 'folder.created'; folder: DriveFolder; ts: number }
  | { type: 'folder.deleted'; path: string; ts: number }
  | { type: 'note.created'; note: DriveNote; ts: number }
  | { type: 'note.updated'; note: DriveNote; ts: number }
  | { type: 'note.deleted'; id: string; ts: number }
  | { type: 'key.changed'; ts: number }
  | { type: 'stats.invalidate'; ts: number }

export interface InitUploadResponse {
  id: string
  key: string
  provider: Provider
  uploadMode: 'presigned' | 'direct'
  uploadUrl: string
  confirmUrl: string
  url: string
  downloadUrl: string
  method: 'PUT' | 'POST'
}
