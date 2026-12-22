import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  DriveFile,
  DriveFolder,
  DriveNote,
  RealtimeEvent,
  StorageStats,
  StorageTier,
} from '../shared/types'
import { api, AuthRequiredError, formatBytes, getSavedToken, setSavedToken } from './api'
import { useRealtime } from './useRealtime'
import { FilePreview } from './components/FilePreview'
import { ApiPanel } from './components/ApiPanel'
import { NotesChat } from './components/NotesChat'
import {
  CodeIcon,
  CopyIcon,
  DownloadIcon,
  DropboxLogoIcon,
  FileIcon,
  FolderBlueIcon,
  FolderNavIcon,
  FolderPlusIcon,
  GridIcon,
  ImageIcon,
  KeyIcon,
  ListIcon,
  MessageIcon,
  SearchIcon,
  TrashIcon,
  UploadIcon,
  VideoIcon,
} from './components/Icons'

type ViewTab = 'drive' | 'notes' | 'image' | 'video' | 'pdf' | 'text' | 'api'

interface UploadJob {
  id: string
  name: string
  size: number
  progress: number
  speedBps: number
  provider?: 'r2' | 'b2'
  mode?: 'presigned' | 'direct'
  status: 'uploading' | 'done' | 'error'
  error?: string
}

interface Toast {
  id: number
  text: string
  kind?: 'ok' | 'err'
}

export default function App() {
  const [tab, setTab] = useState<ViewTab>('drive')
  const [currentFolder, setCurrentFolder] = useState('/')
  const [folders, setFolders] = useState<DriveFolder[]>([])
  const [files, setFiles] = useState<DriveFile[]>([])
  const [stats, setStats] = useState<StorageStats | null>(null)
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [providerFilter, setProviderFilter] = useState<'' | 'r2' | 'b2'>('')
  const [sort, setSort] = useState('newest')
  // Dropbox defaults to clean List/Table view
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list')
  const [tier, setTier] = useState<StorageTier>('auto')
  const [loading, setLoading] = useState(true)
  const [dragging, setDragging] = useState(false)
  const [uploads, setUploads] = useState<UploadJob[]>([])
  const [selectedFile, setSelectedFile] = useState<DriveFile | null>(null)
  const [showNewFolder, setShowNewFolder] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [needsAuth, setNeedsAuth] = useState(false)
  const [tokenInput, setTokenInput] = useState(getSavedToken())
  const [toasts, setToasts] = useState<Toast[]>([])
  const [keyRefreshSignal, setKeyRefreshSignal] = useState(0)
  const [notesSignal, setNotesSignal] = useState(0)
  const [lastNoteEvent, setLastNoteEvent] = useState<{
    type: 'created' | 'updated' | 'deleted'
    note?: DriveNote
    id?: string
  } | null>(null)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const dragDepthRef = useRef(0)

  const toast = useCallback((text: string, kind?: 'ok' | 'err') => {
    const id = Date.now() + Math.random()
    setToasts((prev) => [...prev.slice(-3), { id, text, kind }])
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id))
    }, 2600)
  }, [])

  const copyText = useCallback(
    async (text: string, label = 'Đã copy!') => {
      try {
        await navigator.clipboard.writeText(text)
        toast(label, 'ok')
      } catch {
        toast('Không copy được', 'err')
      }
    },
    [toast],
  )

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(query.trim()), 180)
    return () => window.clearTimeout(t)
  }, [query])

  const loadStats = useCallback(async () => {
    try {
      const s = await api.getStats()
      setStats(s)
      setNeedsAuth(false)
    } catch (err) {
      if (err instanceof AuthRequiredError) setNeedsAuth(true)
    }
  }, [])

  const loadFolders = useCallback(async () => {
    try {
      const res = await api.listFolders()
      setFolders(res.items)
    } catch (err) {
      if (err instanceof AuthRequiredError) setNeedsAuth(true)
    }
  }, [])

  const loadFiles = useCallback(async () => {
    if (tab === 'api' || tab === 'notes') return
    setLoading(true)
    try {
      const typeFilter = tab === 'drive' ? '' : tab
      const res = await api.listFiles({
        folder: currentFolder,
        q: debouncedQuery || undefined,
        provider: providerFilter,
        type: typeFilter || undefined,
        all: tab !== 'drive' || Boolean(debouncedQuery),
        sort,
      })
      setFiles(res.items)
      setNeedsAuth(false)
    } catch (err) {
      if (err instanceof AuthRequiredError) setNeedsAuth(true)
      else toast(err instanceof Error ? err.message : 'Lỗi tải danh sách file', 'err')
    } finally {
      setLoading(false)
    }
  }, [tab, currentFolder, debouncedQuery, providerFilter, sort, toast])

  useEffect(() => {
    loadStats()
    loadFolders()
  }, [loadStats, loadFolders])

  useEffect(() => {
    loadFiles()
  }, [loadFiles])

  const onRealtimeEvent = useCallback(
    (ev: RealtimeEvent) => {
      if (ev.type === 'file.created') {
        loadStats()
        const matchesCurrentFolder = tab === 'drive' && !debouncedQuery && ev.file.folder === currentFolder
        const matchesTab = tab !== 'drive' && tab !== 'api' && ev.file.mime.includes(tab === 'pdf' ? 'pdf' : tab)
        if (matchesCurrentFolder || matchesTab || debouncedQuery) {
          setFiles((prev) => {
            if (prev.some((f) => f.id === ev.file.id)) {
              return prev.map((f) => (f.id === ev.file.id ? ev.file : f))
            }
            return [ev.file, ...prev]
          })
        }
        toast(`Đã thêm ${ev.file.name} (${ev.file.provider.toUpperCase()})`, 'ok')
      } else if (ev.type === 'file.updated') {
        setFiles((prev) => prev.map((f) => (f.id === ev.file.id ? ev.file : f)))
        setSelectedFile((cur) => (cur?.id === ev.file.id ? ev.file : cur))
        loadStats()
      } else if (ev.type === 'file.deleted') {
        setFiles((prev) => prev.filter((f) => f.id !== ev.id))
        setSelectedFile((cur) => (cur?.id === ev.id ? null : cur))
        loadStats()
      } else if (ev.type === 'folder.created' || ev.type === 'folder.deleted') {
        loadFolders()
        loadStats()
        if (ev.type === 'folder.deleted' && currentFolder.startsWith(ev.path)) {
          setCurrentFolder('/')
        }
      } else if (ev.type === 'note.created') {
        setLastNoteEvent({ type: 'created', note: ev.note })
        loadStats()
        if (tab !== 'notes') {
          toast(`My Documents: ${ev.note.title || ev.note.content.slice(0, 32)}`, 'ok')
        }
      } else if (ev.type === 'note.updated') {
        setLastNoteEvent({ type: 'updated', note: ev.note })
      } else if (ev.type === 'note.deleted') {
        setLastNoteEvent({ type: 'deleted', id: ev.id })
        loadStats()
      } else if (ev.type === 'key.changed') {
        setKeyRefreshSignal((n) => n + 1)
      }
    },
    [tab, currentFolder, debouncedQuery, loadFolders, loadStats, toast],
  )

  const { connected, clients } = useRealtime(onRealtimeEvent)

  const uploadMany = useCallback(
    async (fileList: FileList | File[]) => {
      const arr = Array.from(fileList)
      if (arr.length === 0) return
      const targetFolder = tab === 'drive' ? currentFolder : '/'

      await Promise.all(
        arr.map(async (file) => {
          const jobId = `${Date.now()}-${Math.random()}`
          setUploads((prev) => [
            {
              id: jobId,
              name: file.name,
              size: file.size,
              progress: 2,
              speedBps: 0,
              status: 'uploading',
            },
            ...prev,
          ])

          try {
            await api.uploadFile(file, { folder: targetFolder, tier }, (info) => {
              setUploads((prev) =>
                prev.map((j) =>
                  j.id === jobId
                    ? {
                        ...j,
                        progress: info.progress,
                        speedBps: info.speedBps,
                        provider: info.provider,
                        mode: info.mode,
                      }
                    : j,
                ),
              )
            })
            setUploads((prev) =>
              prev.map((j) => (j.id === jobId ? { ...j, progress: 100, status: 'done' } : j)),
            )
            loadStats()
            loadFiles()
          } catch (err) {
            if (err instanceof AuthRequiredError) setNeedsAuth(true)
            const msg = err instanceof Error ? err.message : 'Upload thất bại'
            setUploads((prev) =>
              prev.map((j) => (j.id === jobId ? { ...j, status: 'error', error: msg } : j)),
            )
            toast(`Lỗi upload ${file.name}: ${msg}`, 'err')
          }
        }),
      )
    },
    [tab, currentFolder, tier, loadStats, loadFiles, toast],
  )

  useEffect(() => {
    const onDragEnter = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      dragDepthRef.current++
      setDragging(true)
    }
    const onDragOver = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
    }
    const onDragLeave = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
      if (dragDepthRef.current === 0) setDragging(false)
    }
    const onDrop = (e: DragEvent) => {
      if (!e.dataTransfer?.files?.length) return
      e.preventDefault()
      dragDepthRef.current = 0
      setDragging(false)
      uploadMany(e.dataTransfer.files)
    }

    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [uploadMany])

  const childFolders = useMemo(() => {
    if (tab !== 'drive' || debouncedQuery) return []
    return folders.filter((f) => f.path !== '/' && f.parent === currentFolder)
  }, [folders, currentFolder, tab, debouncedQuery])

  const breadcrumbs = useMemo(() => {
    if (currentFolder === '/') return [{ label: 'Tất cả tệp', path: '/' }]
    const parts = currentFolder.slice(1).split('/')
    const crumbs = [{ label: 'Tất cả tệp', path: '/' }]
    let acc = ''
    for (const p of parts) {
      acc = `${acc}/${p}`
      crumbs.push({ label: p, path: acc })
    }
    return crumbs
  }, [currentFolder])

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newFolderName.trim()) return
    try {
      await api.createFolder(newFolderName.trim(), currentFolder)
      setNewFolderName('')
      setShowNewFolder(false)
      await loadFolders()
      toast('Đã tạo thư mục', 'ok')
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Tạo thư mục thất bại', 'err')
    }
  }

  const handleDeleteFolder = async (folder: DriveFolder, e: React.MouseEvent) => {
    e.stopPropagation()
    if (!confirm(`Xóa thư mục "${folder.name}" và toàn bộ tệp bên trong?`)) return
    try {
      await api.deleteFolder(folder.path, true)
      await loadFolders()
      await loadFiles()
      await loadStats()
      toast(`Đã xóa ${folder.name}`, 'ok')
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Xóa thư mục thất bại', 'err')
    }
  }

  const handleDeleteFile = async (file: DriveFile, e: React.MouseEvent) => {
    e.stopPropagation()
    if (!confirm(`Xóa "${file.name}"?`)) return
    try {
      await api.deleteFile(file.id)
      setFiles((prev) => prev.filter((f) => f.id !== file.id))
      loadStats()
      toast(`Đã xóa ${file.name}`, 'ok')
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Xóa tệp thất bại', 'err')
    }
  }

  const handleSaveToken = (e: React.FormEvent) => {
    e.preventDefault()
    setSavedToken(tokenInput)
    setNeedsAuth(false)
    loadStats()
    loadFolders()
    loadFiles()
  }

  const r2Pct = stats && stats.total.limitBytes > 0 ? Math.min(100, (stats.r2.usedBytes / stats.total.limitBytes) * 100) : 0
  const b2Pct = stats && stats.total.limitBytes > 0 ? Math.min(100 - r2Pct, (stats.b2.usedBytes / stats.total.limitBytes) * 100) : 0
  const isEmpty = childFolders.length === 0 && files.length === 0

  const renderFileIcon = (file: DriveFile, size = 32) => {
    const isImg = file.mime.startsWith('image/')
    if (isImg) {
      const thumbUrl = `${file.url}${!file.isPublic && getSavedToken() ? `?token=${encodeURIComponent(getSavedToken())}` : ''}`
      return <img className="row-thumb" src={thumbUrl} alt="" loading="lazy" />
    }
    const color =
      file.mime.startsWith('video/')
        ? '#7c3aed'
        : file.mime === 'application/pdf'
          ? '#dc2626'
          : file.mime.startsWith('text/') || file.mime === 'application/json'
            ? '#0284c7'
            : '#665f5a'
    return (
      <span className="row-icon-box" style={{ width: size, height: size, color }}>
        {file.mime.startsWith('video/') ? (
          <VideoIcon size={17} />
        ) : file.mime.startsWith('text/') || file.mime === 'application/json' ? (
          <CodeIcon size={17} />
        ) : (
          <FileIcon size={17} />
        )}
      </span>
    )
  }

  return (
    <div className="app-shell">
      {/* Dropbox Warm Sidebar */}
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-left">
            <span className="brand-logo">
              <DropboxLogoIcon size={24} />
            </span>
            EdgeDrive
          </div>
          <span
            className={`ws-pill ${connected ? 'live' : ''}`}
            title={connected ? `Realtime đang đồng bộ (${clients} tab)` : 'Đang kết nối lại...'}
          >
            <span className="ws-dot" />
            {connected ? `${clients} Live` : 'Sync'}
          </span>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) uploadMany(e.target.files)
            e.target.value = ''
          }}
        />

        <div className="sidebar-nav-scroll">
          <nav className="nav-group" aria-label="Điều hướng chính">
            <div className="nav-label">Lưu trữ</div>
            <button className={`nav-item ${tab === 'notes' ? 'active' : ''}`} onClick={() => setTab('notes')}>
              <MessageIcon /> My Documents
            </button>
            <button className={`nav-item ${tab === 'drive' ? 'active' : ''}`} onClick={() => setTab('drive')}>
              <FolderNavIcon /> Tất cả tệp
            </button>
            <button className={`nav-item ${tab === 'image' ? 'active' : ''}`} onClick={() => setTab('image')}>
              <ImageIcon /> Ảnh
            </button>
            <button className={`nav-item ${tab === 'video' ? 'active' : ''}`} onClick={() => setTab('video')}>
              <VideoIcon /> Video
            </button>
            <button className={`nav-item ${tab === 'pdf' ? 'active' : ''}`} onClick={() => setTab('pdf')}>
              <FileIcon size={18} /> Tài liệu PDF
            </button>
            <button className={`nav-item ${tab === 'text' ? 'active' : ''}`} onClick={() => setTab('text')}>
              <CodeIcon /> Code & Text
            </button>
          </nav>

          <nav className="nav-group" aria-label="Developer">
            <div className="nav-label">Tích hợp</div>
            <button className={`nav-item ${tab === 'api' ? 'active' : ''}`} onClick={() => setTab('api')}>
              <KeyIcon /> REST API & Keys
            </button>
          </nav>
        </div>

        <div className="storage-panel">
          <div className="storage-head">
            <strong>Dung lượng</strong>
            <span>
              {stats ? `${formatBytes(stats.total.usedBytes)} / ${formatBytes(stats.total.limitBytes)}` : '...'}
            </span>
          </div>
          <div className="storage-bar-track" role="progressbar" aria-valuenow={Math.round(r2Pct + b2Pct)} aria-valuemin={0} aria-valuemax={100}>
            <div className="storage-bar-r2" style={{ width: `${r2Pct}%` }} />
            <div className="storage-bar-b2" style={{ width: `${b2Pct}%` }} />
          </div>
          <div className="storage-item">
            <span>
              <span className="storage-dot" style={{ background: 'var(--primary)' }} />
              R2 {stats?.r2.presignedEnabled ? <span className="tag-ok">(presign)</span> : <span className="tag-muted">(direct)</span>}
            </span>
            <span>{stats ? `${formatBytes(stats.r2.usedBytes)}` : '-'}</span>
          </div>
          <div className="storage-item">
            <span>
              <span className="storage-dot" style={{ background: 'var(--b2-bar)' }} />
              B2 {stats?.b2.configured ? <span className="tag-ok">(sẵn sàng)</span> : <span className="tag-muted">(chưa gắn)</span>}
            </span>
            <span>{stats ? `${formatBytes(stats.b2.usedBytes)}` : '-'}</span>
          </div>
          {stats && (
            <div className="storage-breakdown">
              <span>Ảnh: {formatBytes(stats.breakdown?.imageBytes ?? 0)}</span>
              <span>Video: {formatBytes(stats.breakdown?.videoBytes ?? 0)}</span>
              <span>Ghi chú: {stats.total.noteCount ?? 0}</span>
            </div>
          )}
        </div>
      </aside>

      {/* Pure White Workspace */}
      <main className="main">
        <header className="topbar">
          <div className="search-wrap">
            <SearchIcon />
            <input
              className="search-input"
              placeholder="Tìm kiếm tệp, thư mục hoặc tag..."
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                if (tab === 'api') setTab('drive')
              }}
            />
          </div>

          <div className="topbar-meta hide-sm">
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {stats?.authMode === 'protected' ? 'Đã khóa MASTER_KEY' : 'Chế độ mở (local)'}
            </span>
          </div>
        </header>

        <section className={`content ${tab === 'notes' ? 'content-chat' : ''}`}>
          {tab === 'api' ? (
            <>
              <div className="page-header">
                <h1 className="crumb current" style={{ margin: 0 }}>REST API & Keys</h1>
              </div>
              <ApiPanel onCopy={copyText} refreshSignal={keyRefreshSignal} />
            </>
          ) : tab === 'notes' ? (
            <NotesChat
              searchQuery={debouncedQuery}
              tier={tier}
              notesSignal={notesSignal}
              lastNoteEvent={lastNoteEvent}
              onCopy={copyText}
              onOpenFile={(f) => setSelectedFile(f)}
              onNotify={toast}
              onFileUploaded={() => {
                loadStats()
                loadFolders()
                setNotesSignal((n) => n)
              }}
            />
          ) : (
            <>
              <div className="page-header">
                <div className="breadcrumbs">
                  {tab === 'drive' && !debouncedQuery ? (
                    breadcrumbs.map((b, idx) => (
                      <span key={b.path} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        {idx > 0 && <span className="crumb-sep">/</span>}
                        <button
                          className={`crumb ${idx === breadcrumbs.length - 1 ? 'current' : ''}`}
                          onClick={() => setCurrentFolder(b.path)}
                        >
                          {b.label}
                        </button>
                      </span>
                    ))
                  ) : (
                    <span className="crumb current">
                      {debouncedQuery ? `Kết quả cho “${debouncedQuery}”` : tab === 'image' ? 'Ảnh' : tab === 'video' ? 'Video' : tab === 'pdf' ? 'Tài liệu PDF' : 'Code & Text'}
                    </span>
                  )}
                </div>
              </div>

              {/* Dropbox Action Bar — strictly 1 primary solid button (RUI-031) */}
              <div className="action-bar">
                <div className="action-left">
                  <button className="btn btn-primary" onClick={() => fileInputRef.current?.click()}>
                    <UploadIcon /> Tải lên
                  </button>
                  {tab === 'drive' && (
                    <button className="btn" onClick={() => setShowNewFolder(true)}>
                      <FolderPlusIcon /> Tạo thư mục
                    </button>
                  )}
                  <select
                    className="select"
                    aria-label="Chọn tầng lưu trữ upload"
                    value={tier}
                    onChange={(e) => setTier(e.target.value as StorageTier)}
                  >
                    <option value="auto">Tầng: Auto (R2 → B2)</option>
                    <option value="hot">Tầng: R2 (Hot)</option>
                    <option value="cold">Tầng: B2 (Cold)</option>
                  </select>
                </div>

                <div className="action-right">
                  {!isEmpty && (
                    <>
                      <select
                        className="select"
                        aria-label="Lọc bucket"
                        value={providerFilter}
                        onChange={(e) => setProviderFilter(e.target.value as '' | 'r2' | 'b2')}
                      >
                        <option value="">Mọi bucket</option>
                        <option value="r2">Chỉ R2</option>
                        <option value="b2">Chỉ B2</option>
                      </select>
                      <select
                        className="select"
                        aria-label="Sắp xếp"
                        value={sort}
                        onChange={(e) => setSort(e.target.value)}
                      >
                        <option value="newest">Mới nhất</option>
                        <option value="oldest">Cũ nhất</option>
                        <option value="name">Tên A–Z</option>
                        <option value="size">Nặng nhất</option>
                      </select>
                      <div className="btn-group" role="group" aria-label="Chế độ xem">
                        <button
                          className={`btn ${viewMode === 'list' ? 'active' : ''}`}
                          onClick={() => setViewMode('list')}
                          title="Dạng danh sách"
                        >
                          <ListIcon />
                        </button>
                        <button
                          className={`btn ${viewMode === 'grid' ? 'active' : ''}`}
                          onClick={() => setViewMode('grid')}
                          title="Dạng lưới"
                        >
                          <GridIcon />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>

              {loading ? (
                <div className="empty-state">
                  <p>Đang tải danh sách tệp...</p>
                </div>
              ) : isEmpty ? (
                <div className="empty-state">
                  <div className="empty-icon">
                    <UploadIcon size={24} />
                  </div>
                  <strong style={{ fontSize: 16, color: 'var(--text)' }}>
                    Thư mục này chưa có tệp nào
                  </strong>
                  <p>
                    Kéo thả tệp vào bất kỳ đâu trên màn hình để tải thẳng lên R2 hoặc Backblaze B2 — đồng bộ realtime mọi tab.
                  </p>
                  <button className="btn" onClick={() => fileInputRef.current?.click()}>
                    <UploadIcon /> Chọn tệp từ máy
                  </button>
                </div>
              ) : viewMode === 'list' ? (
                /* Classic Dropbox Table View */
                <div className="file-table-wrap">
                  <table className="file-table">
                    <thead>
                      <tr>
                        <th>Tên</th>
                        <th style={{ width: 92 }}>Kho</th>
                        <th className="num hide-sm" style={{ width: 112 }}>Kích thước</th>
                        <th className="hide-sm" style={{ width: 160 }}>Cập nhật</th>
                        <th style={{ width: 120 }}></th>
                      </tr>
                    </thead>
                    <tbody>
                      {childFolders.map((folder) => (
                        <tr key={folder.path} onClick={() => setCurrentFolder(folder.path)}>
                          <td>
                            <div className="name-cell">
                              <span className="row-icon-box folder">
                                <FolderBlueIcon size={28} />
                              </span>
                              <div className="row-name-wrap">
                                <span className="row-name">{folder.name}</span>
                              </div>
                            </div>
                          </td>
                          <td>
                            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Thư mục</span>
                          </td>
                          <td className="num hide-sm" style={{ color: 'var(--text-muted)' }}>—</td>
                          <td className="hide-sm" style={{ color: 'var(--text-muted)', fontSize: 13 }}>
                            {folder.createdAt ? new Date(folder.createdAt).toLocaleDateString('vi-VN') : '—'}
                          </td>
                          <td onClick={(e) => e.stopPropagation()}>
                            <div className="row-actions">
                              <button
                                className="btn btn-ghost btn-icon danger"
                                onClick={(e) => handleDeleteFolder(folder, e)}
                                title="Xóa thư mục"
                              >
                                <TrashIcon />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}

                      {files.map((file) => (
                        <tr key={file.id} onClick={() => setSelectedFile(file)}>
                          <td>
                            <div className="name-cell">
                              {renderFileIcon(file)}
                              <div className="row-name-wrap">
                                <span className="row-name" title={file.name}>{file.name}</span>
                                {!file.isPublic && (
                                  <span className="row-sub">Riêng tư · {file.mime}</span>
                                )}
                              </div>
                            </div>
                          </td>
                          <td>
                            <span className={`badge badge-${file.provider}`}>
                              {file.provider.toUpperCase()}
                            </span>
                          </td>
                          <td className="num hide-sm" style={{ color: 'var(--text-secondary)' }}>
                            {formatBytes(file.size)}
                          </td>
                          <td className="hide-sm tabular" style={{ color: 'var(--text-muted)', fontSize: 13 }}>
                            {new Date(file.updatedAt).toLocaleDateString('vi-VN')}
                          </td>
                          <td onClick={(e) => e.stopPropagation()}>
                            <div className="row-actions">
                              <button
                                className="btn btn-ghost btn-icon"
                                title="Copy link"
                                onClick={() => copyText(`${window.location.origin}${file.url}`, 'Đã copy link')}
                              >
                                <CopyIcon />
                              </button>
                              <a
                                className="btn btn-ghost btn-icon"
                                title="Tải xuống"
                                href={`${file.downloadUrl}${!file.isPublic && getSavedToken() ? `&token=${encodeURIComponent(getSavedToken())}` : ''}`}
                                target="_blank"
                                rel="noreferrer"
                              >
                                <DownloadIcon />
                              </a>
                              <button
                                className="btn btn-ghost btn-icon danger"
                                title="Xóa"
                                onClick={(e) => handleDeleteFile(file, e)}
                              >
                                <TrashIcon />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                /* Clean Light Grid View */
                <>
                  {childFolders.length > 0 && (
                    <>
                      <div className="section-title">Thư mục</div>
                      <div className="folder-grid">
                        {childFolders.map((folder) => (
                          <div key={folder.path} className="folder-card" onClick={() => setCurrentFolder(folder.path)}>
                            <div className="folder-card-left">
                              <FolderBlueIcon size={26} />
                              <span className="folder-name">{folder.name}</span>
                            </div>
                            <button
                              className="btn btn-ghost btn-icon danger"
                              onClick={(e) => handleDeleteFolder(folder, e)}
                              title="Xóa thư mục"
                            >
                              <TrashIcon />
                            </button>
                          </div>
                        ))}
                      </div>
                    </>
                  )}

                  {files.length > 0 && (
                    <>
                      <div className="section-title">Tệp ({files.length})</div>
                      <div className="file-grid">
                        {files.map((file) => {
                          const isImg = file.mime.startsWith('image/')
                          const thumbUrl = isImg
                            ? `${file.url}${!file.isPublic && getSavedToken() ? `?token=${encodeURIComponent(getSavedToken())}` : ''}`
                            : ''
                          return (
                            <div key={file.id} className="file-card" onClick={() => setSelectedFile(file)}>
                              <div className="file-thumb">
                                {isImg ? (
                                  <img src={thumbUrl} alt={file.name} loading="lazy" />
                                ) : (
                                  <span style={{ color: 'var(--text-muted)' }}>
                                    <FileIcon size={36} />
                                  </span>
                                )}
                                <div className="badge-row">
                                  <span className={`badge badge-${file.provider}`}>{file.provider.toUpperCase()}</span>
                                  {!file.isPublic && <span className="badge badge-lock">Riêng tư</span>}
                                </div>
                              </div>
                              <div className="file-meta">
                                <div className="file-title" title={file.name}>{file.name}</div>
                                <div className="file-sub">
                                  <span>{formatBytes(file.size)}</span>
                                  <span>{new Date(file.updatedAt).toLocaleDateString('vi-VN')}</span>
                                </div>
                                <div className="file-actions" onClick={(e) => e.stopPropagation()}>
                                  <button
                                    className="btn btn-ghost btn-sm"
                                    title="Copy link"
                                    onClick={() => copyText(`${window.location.origin}${file.url}`, 'Đã copy link')}
                                  >
                                    <CopyIcon />
                                  </button>
                                  <a
                                    className="btn btn-ghost btn-sm"
                                    title="Tải xuống"
                                    href={`${file.downloadUrl}${!file.isPublic && getSavedToken() ? `&token=${encodeURIComponent(getSavedToken())}` : ''}`}
                                    target="_blank"
                                    rel="noreferrer"
                                  >
                                    <DownloadIcon />
                                  </a>
                                  <button
                                    className="btn btn-ghost btn-sm danger"
                                    title="Xóa"
                                    onClick={(e) => handleDeleteFile(file, e)}
                                  >
                                    <TrashIcon />
                                  </button>
                                </div>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </>
                  )}
                </>
              )}
            </>
          )}
        </section>
      </main>

      {/* Drop Overlay */}
      {dragging && (
        <div className="drop-overlay">
          <div className="drop-card">
            <UploadIcon size={36} />
            <h2 style={{ margin: '12px 0 4px', fontSize: 20 }}>Thả tệp vào đây để tải lên</h2>
            <p style={{ margin: 0, fontSize: 14 }}>
              Đích: <strong className="mono">{tab === 'drive' ? currentFolder : '/'}</strong> · Tầng {tier.toUpperCase()}
            </p>
          </div>
        </div>
      )}

      {/* Upload Queue */}
      {uploads.length > 0 && (
        <div className="upload-tray">
          <div className="upload-tray-head">
            <span>
              Đang tải lên ({uploads.filter((u) => u.status === 'done').length}/{uploads.length})
            </span>
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => setUploads((prev) => prev.filter((u) => u.status === 'uploading'))}
            >
              Ẩn đã xong
            </button>
          </div>
          <div className="upload-tray-list">
            {uploads.map((u) => (
              <div key={u.id} className="upload-row">
                <div className="upload-row-top">
                  <span className="upload-row-name">{u.name}</span>
                  <span className="tabular" style={{ color: 'var(--text-muted)', flexShrink: 0 }}>
                    {u.status === 'done'
                      ? `Xong · ${u.provider?.toUpperCase() || ''}`
                      : u.status === 'error'
                        ? 'Lỗi'
                        : `${u.progress}% · ${formatBytes(u.speedBps)}/s`}
                  </span>
                </div>
                <div className="progress-track">
                  <div
                    className={`progress-fill ${u.status === 'done' ? 'done' : u.status === 'error' ? 'error' : ''}`}
                    style={{ width: `${u.progress}%` }}
                  />
                </div>
                {u.error && <span style={{ color: 'var(--danger)', fontSize: 12 }}>{u.error}</span>}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Preview Modal */}
      {selectedFile && (
        <FilePreview
          file={selectedFile}
          folders={folders}
          onClose={() => setSelectedFile(null)}
          onUpdated={(updated) => {
            setSelectedFile(updated)
            setFiles((prev) => prev.map((f) => (f.id === updated.id ? updated : f)))
            toast('Đã lưu thay đổi', 'ok')
          }}
          onDeleted={(id) => {
            setFiles((prev) => prev.filter((f) => f.id !== id))
            loadStats()
            toast('Đã xóa tệp', 'ok')
          }}
          onCopy={copyText}
        />
      )}

      {/* New Folder Modal */}
      {showNewFolder && (
        <div className="modal-backdrop" onClick={() => setShowNewFolder(false)}>
          <div className="modal modal-sm" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <span className="modal-title">Tạo thư mục mới</span>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowNewFolder(false)}>Đóng</button>
            </div>
            <form onSubmit={handleCreateFolder} style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div className="field">
                <label>Tạo trong: {currentFolder}</label>
                <input
                  className="input"
                  autoFocus
                  placeholder="vd: projects, screenshots, backups"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button className="btn" type="button" onClick={() => setShowNewFolder(false)}>Hủy</button>
                <button className="btn btn-primary" type="submit">Tạo thư mục</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Optional Auth Token Modal */}
      {needsAuth && (
        <div className="modal-backdrop">
          <div className="modal modal-sm">
            <div className="modal-head">
              <span className="modal-title">Nhập khóa truy cập</span>
            </div>
            <form onSubmit={handleSaveToken} style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
              <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>
                Server đang bật bảo vệ. Nhập <code>MASTER_KEY</code> hoặc API Key của bạn — trình duyệt sẽ lưu trong <code>localStorage</code> để lần sau vào thẳng.
              </p>
              <input
                className="input mono"
                type="password"
                autoFocus
                placeholder="MASTER_KEY hoặc edrv_..."
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
              />
              <button className="btn btn-primary" type="submit">Mở EdgeDrive</button>
            </form>
          </div>
        </div>
      )}

      <div className="toast-stack" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind || ''}`}>
            {t.text}
          </div>
        ))}
      </div>
    </div>
  )
}
