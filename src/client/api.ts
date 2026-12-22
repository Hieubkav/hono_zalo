import type {
  ApiKeyRecord,
  ApiScope,
  CreatedApiKey,
  DriveFile,
  DriveFolder,
  DriveNote,
  InitUploadResponse,
  NoteKind,
  StorageStats,
  StorageTier,
} from '../shared/types'

const TOKEN_STORAGE_KEY = 'edge_drive_token'

export function getSavedToken(): string {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY) || ''
  } catch {
    return ''
  }
}

export function setSavedToken(token: string) {
  try {
    if (token.trim()) localStorage.setItem(TOKEN_STORAGE_KEY, token.trim())
    else localStorage.removeItem(TOKEN_STORAGE_KEY)
  } catch {
    // ignore storage errors
  }
}

export class AuthRequiredError extends Error {
  constructor() {
    super('Unauthorized')
    this.name = 'AuthRequiredError'
  }
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getSavedToken()
  const headers = new Headers(init.headers)
  if (token) headers.set('Authorization', `Bearer ${token}`)
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }

  const res = await fetch(path, { ...init, headers })
  if (res.status === 401) throw new AuthRequiredError()
  if (!res.ok) {
    let msg = `HTTP ${res.status}`
    try {
      const data = (await res.json()) as { error?: string }
      if (data.error) msg = data.error
    } catch {
      // ignore parse error
    }
    throw new Error(msg)
  }
  return (await res.json()) as T
}

export const formatBytes = (bytes: number): string => {
  if (!bytes || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const val = bytes / Math.pow(1024, idx)
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(val >= 10 ? 1 : 2)} ${units[idx]}`
}

export const api = {
  getStats: () => apiFetch<StorageStats>('/api/stats'),

  listFolders: () => apiFetch<{ items: DriveFolder[] }>('/api/folders'),

  createFolder: (name: string, parent: string) =>
    apiFetch<DriveFolder>('/api/folders', {
      method: 'POST',
      body: JSON.stringify({ name, parent }),
    }),

  deleteFolder: (path: string, recursive = false) =>
    apiFetch<{ ok: boolean }>(`/api/folders?path=${encodeURIComponent(path)}${recursive ? '&recursive=1' : ''}`, {
      method: 'DELETE',
    }),

  listFiles: (params: {
    folder?: string
    q?: string
    provider?: '' | 'r2' | 'b2'
    type?: string
    all?: boolean
    sort?: string
  }) => {
    const sp = new URLSearchParams()
    if (params.folder) sp.set('folder', params.folder)
    if (params.q) sp.set('q', params.q)
    if (params.provider) sp.set('provider', params.provider)
    if (params.type) sp.set('type', params.type)
    if (params.all) sp.set('all', '1')
    if (params.sort) sp.set('sort', params.sort)
    sp.set('limit', '200')
    return apiFetch<{ items: DriveFile[]; total: number }>(`/api/files?${sp.toString()}`)
  },

  updateFile: (
    id: string,
    patch: { name?: string; folder?: string; tags?: string[]; isPublic?: boolean },
  ) =>
    apiFetch<DriveFile>(`/api/files/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteFile: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/files/${id}`, { method: 'DELETE' }),

  listKeys: () => apiFetch<{ items: ApiKeyRecord[] }>('/api/keys'),

  createKey: (name: string, scopes: ApiScope[]) =>
    apiFetch<CreatedApiKey>('/api/keys', {
      method: 'POST',
      body: JSON.stringify({ name, scopes }),
    }),

  revokeKey: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/keys/${id}`, { method: 'DELETE' }),

  listNotes: (params: {
    kind?: '' | NoteKind
    pinned?: boolean
    hasFile?: boolean
    q?: string
  }) => {
    const sp = new URLSearchParams()
    if (params.kind) sp.set('kind', params.kind)
    if (params.pinned) sp.set('pinned', '1')
    if (params.hasFile) sp.set('hasFile', '1')
    if (params.q) sp.set('q', params.q)
    sp.set('limit', '300')
    return apiFetch<{ items: DriveNote[]; total: number }>(`/api/notes?${sp.toString()}`)
  },

  createNote: (payload: {
    kind?: NoteKind | 'auto'
    title?: string
    content: string
    tags?: string[]
    pinned?: boolean
    fileId?: string | null
  }) =>
    apiFetch<DriveNote>('/api/notes', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateNote: (
    id: string,
    patch: {
      kind?: NoteKind
      title?: string
      content?: string
      tags?: string[]
      pinned?: boolean
    },
  ) =>
    apiFetch<DriveNote>(`/api/notes/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteNote: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/notes/${id}`, { method: 'DELETE' }),

  async uploadFile(
    file: File,
    opts: { folder: string; tier: StorageTier; isPublic?: boolean },
    onProgress: (info: {
      progress: number
      speedBps: number
      provider: 'r2' | 'b2'
      mode: 'presigned' | 'direct'
    }) => void,
  ): Promise<DriveFile> {
    const init = await apiFetch<InitUploadResponse>('/api/files/presign', {
      method: 'POST',
      body: JSON.stringify({
        name: file.name,
        size: file.size,
        mime: file.type || 'application/octet-stream',
        folder: opts.folder,
        tier: opts.tier,
        isPublic: opts.isPublic ?? true,
      }),
    })

    const startTime = performance.now()
    const token = getSavedToken()

    const uploadedFile = await new Promise<DriveFile | null>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open(init.method, init.uploadUrl, true)
      if (init.uploadMode === 'direct') {
        if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`)
        xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream')
      }

      xhr.upload.onprogress = (ev) => {
        if (!ev.lengthComputable) return
        const elapsedSec = Math.max((performance.now() - startTime) / 1000, 0.05)
        onProgress({
          progress: Math.min(99, Math.round((ev.loaded / ev.total) * 100)),
          speedBps: ev.loaded / elapsedSec,
          provider: init.provider,
          mode: init.uploadMode,
        })
      }

      xhr.onload = () => {
        if (xhr.status === 401) {
          reject(new AuthRequiredError())
          return
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          if (init.uploadMode === 'direct') {
            try {
              resolve(JSON.parse(xhr.responseText) as DriveFile)
              return
            } catch {
              resolve(null)
              return
            }
          }
          resolve(null)
        } else {
          reject(new Error(`Upload failed (${xhr.status})`))
        }
      }

      xhr.onerror = () => reject(new Error('Network error during upload (check CORS on R2/B2)'))
      xhr.send(file)
    })

    onProgress({
      progress: 100,
      speedBps: file.size / Math.max((performance.now() - startTime) / 1000, 0.05),
      provider: init.provider,
      mode: init.uploadMode,
    })

    if (uploadedFile) return uploadedFile

    return apiFetch<DriveFile>(init.confirmUrl, { method: 'POST' })
  },
}
