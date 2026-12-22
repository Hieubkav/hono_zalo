import { useEffect, useState } from 'react'
import type { DriveFile, DriveFolder } from '../../shared/types'
import { api, formatBytes, getSavedToken } from '../api'
import { confirmAction, notify } from '../notify'
import { CopyIcon, DownloadIcon, FileIcon, TrashIcon } from './Icons'

interface Props {
  file: DriveFile
  folders: DriveFolder[]
  onClose: () => void
  onUpdated: (file: DriveFile) => void
  onDeleted: (id: string) => void
  onCopy: (text: string, label?: string) => void
}

const isTextLike = (mime: string, name: string) =>
  mime.startsWith('text/') ||
  ['application/json', 'application/javascript', 'application/xml'].includes(mime) ||
  /\.(ts|tsx|js|jsx|mjs|cjs|md|txt|json|yml|yaml|sql|css|html|toml|env|sh|py|rs|go)$/i.test(name)

export function FilePreview({
  file,
  folders,
  onClose,
  onUpdated,
  onDeleted,
  onCopy,
}: Props) {
  const [name, setName] = useState(file.name)
  const [folder, setFolder] = useState(file.folder)
  const [tagsText, setTagsText] = useState(file.tags.join(', '))
  const [isPublic, setIsPublic] = useState(file.isPublic)
  const [saving, setSaving] = useState(false)
  const [textContent, setTextContent] = useState<string | null>(null)

  const token = getSavedToken()
  const authSuffix = !file.isPublic && token ? `${file.url.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}` : ''
  const mediaUrl = `${file.url}${authSuffix}`
  const dlUrl = `${file.downloadUrl}${!file.isPublic && token ? `&token=${encodeURIComponent(token)}` : ''}`
  const fullUrl = `${window.location.origin}${file.url}`

  useEffect(() => {
    setName(file.name)
    setFolder(file.folder)
    setTagsText(file.tags.join(', '))
    setIsPublic(file.isPublic)
  }, [file])

  useEffect(() => {
    if (!isTextLike(file.mime, file.name) || file.size > 512 * 1024) {
      setTextContent(null)
      return
    }
    let cancelled = false
    fetch(mediaUrl)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((t) => {
        if (!cancelled) setTextContent(t)
      })
      .catch(() => {
        if (!cancelled) setTextContent(null)
      })
    return () => {
      cancelled = true
    }
  }, [mediaUrl, file.mime, file.name, file.size])

  const handleSave = async () => {
    setSaving(true)
    try {
      const updated = await api.updateFile(file.id, {
        name: name.trim() || file.name,
        folder,
        tags: tagsText
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        isPublic,
      })
      onUpdated(updated)
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'Lưu thất bại')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = () => {
    confirmAction({
      title: `Xóa "${file.name}"?`,
      description: `Xóa vĩnh viễn khỏi ${file.provider.toUpperCase()} và cache.`,
      confirmLabel: 'Xóa',
      onConfirm: async () => {
        await api.deleteFile(file.id)
        onDeleted(file.id)
        onClose()
      },
    })
  }

  const renderPreview = () => {
    if (file.mime.startsWith('image/')) {
      return <img src={mediaUrl} alt={file.name} />
    }
    if (file.mime.startsWith('video/')) {
      return <video src={mediaUrl} controls autoPlay={false} />
    }
    if (file.mime.startsWith('audio/')) {
      return <audio src={mediaUrl} controls style={{ width: '100%' }} />
    }
    if (file.mime === 'application/pdf') {
      return <iframe src={mediaUrl} title={file.name} />
    }
    if (textContent !== null) {
      return <pre className="preview-text">{textContent}</pre>
    }
    return (
      <div style={{ textAlign: 'center', color: 'var(--text-muted)' }}>
        <FileIcon size={48} />
        <p style={{ marginTop: 10 }}>{file.mime}</p>
        <a className="btn btn-primary" href={dlUrl} target="_blank" rel="noreferrer">
          <DownloadIcon /> Tải file xuống
        </a>
      </div>
    )
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <span className={`badge badge-${file.provider}`}>{file.provider}</span>
            <span className="modal-title">{file.name}</span>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button className="btn btn-sm" onClick={() => onCopy(fullUrl, 'Đã copy link')}>
              <CopyIcon /> Link
            </button>
            <a className="btn btn-sm" href={dlUrl} target="_blank" rel="noreferrer">
              <DownloadIcon /> Tải về
            </a>
            <button className="btn btn-sm" onClick={onClose}>
              Đóng
            </button>
          </div>
        </div>

        <div className="modal-body-split">
          <div className="preview-stage">{renderPreview()}</div>
          <div className="preview-side">
            <div className="field">
              <label>Tên file</label>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
            </div>

            <div className="field">
              <label>Thư mục</label>
              <select className="input" value={folder} onChange={(e) => setFolder(e.target.value)}>
                {folders.map((f) => (
                  <option key={f.path} value={f.path}>
                    {f.path}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label>Tags (phân cách dấu phẩy)</label>
              <input
                className="input"
                value={tagsText}
                placeholder="design, invoice, v2"
                onChange={(e) => setTagsText(e.target.value)}
              />
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={isPublic}
                onChange={(e) => setIsPublic(e.target.checked)}
              />
              Công khai (cache edge siêu nhanh)
            </label>

            <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
              {saving ? 'Đang lưu...' : 'Lưu thay đổi'}
            </button>

            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12, fontSize: 12, color: 'var(--text-muted)', display: 'grid', gap: 6 }}>
              <div>ID: <span className="mono">{file.id}</span></div>
              <div>Dung lượng: <strong>{formatBytes(file.size)}</strong></div>
              <div>MIME: <span className="mono">{file.mime}</span></div>
              <div>Lượt tải: <strong>{file.downloads}</strong></div>
              <div>Cập nhật: {new Date(file.updatedAt).toLocaleString('vi-VN')}</div>
            </div>

            <button
              className="btn btn-sm"
              onClick={() => onCopy(file.id, 'Đã copy File ID')}
            >
              <CopyIcon /> Copy ID cho REST API
            </button>

            <button className="btn btn-danger-solid btn-sm" style={{ marginTop: 'auto' }} onClick={handleDelete}>
              <TrashIcon /> Xóa vĩnh viễn
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
