import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DriveFile, DriveNote, NoteKind, StorageTier } from '../../shared/types'
import { api, formatBytes, getSavedToken } from '../api'
import { confirmAction } from '../notify'
import { CopyIcon, EditIcon, FileIcon, PaperclipIcon, PinIcon, SendIcon, TrashIcon } from './Icons'

interface Props {
  searchQuery: string
  tier: StorageTier
  notesSignal: number
  lastNoteEvent: { type: 'created' | 'updated' | 'deleted'; note?: DriveNote; id?: string } | null
  onCopy: (text: string, label?: string) => void
  onOpenFile: (file: DriveFile) => void
  onNotify: (text: string, kind?: 'ok' | 'err') => void
  onFileUploaded: () => void
}

type FilterMode = 'all' | 'pinned' | 'file' | NoteKind

const KIND_LABELS: Record<NoteKind, string> = {
  text: 'Text',
  link: 'Link',
  prompt: 'Prompt',
  code: 'Code',
}

function formatDayLabel(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  if (sameDay(d, now)) return 'Hôm nay'
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (sameDay(d, yesterday)) return 'Hôm qua'
  return d.toLocaleDateString('vi-VN', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' })
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
}

// Safely render plain text with clickable http/https links
function LinkifiedText({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/[^\s<>"]+)/gi)
  return (
    <>
      {parts.map((part, i) =>
        /^https?:\/\//i.test(part) ? (
          <a key={i} href={part} target="_blank" rel="noreferrer" className="note-link">
            {part}
          </a>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  )
}

export function NotesChat({
  searchQuery,
  tier,
  notesSignal,
  lastNoteEvent,
  onCopy,
  onOpenFile,
  onNotify,
  onFileUploaded,
}: Props) {
  const [notes, setNotes] = useState<DriveNote[]>([])
  const [filter, setFilter] = useState<FilterMode>('all')
  const [loading, setLoading] = useState(true)
  const [draft, setDraft] = useState('')
  const [draftTitle, setDraftTitle] = useState('')
  const [draftKind, setDraftKind] = useState<NoteKind | 'auto'>('auto')
  const [sending, setSending] = useState(false)
  const [editing, setEditing] = useState<DriveNote | null>(null)
  const [editText, setEditText] = useState('')
  const [editTitle, setEditTitle] = useState('')
  const [editKind, setEditKind] = useState<NoteKind>('text')

  const bottomRef = useRef<HTMLDivElement>(null)
  const attachRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const loadNotes = useCallback(async () => {
    setLoading(true)
    try {
      const res = await api.listNotes({
        kind: filter === 'text' || filter === 'link' || filter === 'prompt' || filter === 'code' ? filter : '',
        pinned: filter === 'pinned',
        hasFile: filter === 'file',
        q: searchQuery || undefined,
      })
      setNotes(res.items)
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không tải được ghi chú', 'err')
    } finally {
      setLoading(false)
    }
  }, [filter, searchQuery, onNotify])

  useEffect(() => {
    loadNotes()
  }, [loadNotes, notesSignal])

  // Apply incoming realtime WS note events instantly
  useEffect(() => {
    if (!lastNoteEvent) return
    if (lastNoteEvent.type === 'created' && lastNoteEvent.note) {
      const n = lastNoteEvent.note
      setNotes((prev) => (prev.some((x) => x.id === n.id) ? prev : [...prev, n]))
      window.setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' }), 40)
    } else if (lastNoteEvent.type === 'updated' && lastNoteEvent.note) {
      const n = lastNoteEvent.note
      setNotes((prev) => prev.map((x) => (x.id === n.id ? n : x)))
    } else if (lastNoteEvent.type === 'deleted' && lastNoteEvent.id) {
      setNotes((prev) => prev.filter((x) => x.id !== lastNoteEvent.id))
    }
  }, [lastNoteEvent])

  useEffect(() => {
    if (!loading) {
      bottomRef.current?.scrollIntoView({ behavior: 'auto' })
    }
  }, [loading])

  const pinnedNotes = useMemo(() => notes.filter((n) => n.pinned), [notes])
  const timelineGroups = useMemo(() => {
    const groups: { label: string; items: DriveNote[] }[] = []
    for (const note of notes) {
      const label = formatDayLabel(note.createdAt)
      const last = groups[groups.length - 1]
      if (!last || last.label !== label) {
        groups.push({ label, items: [note] })
      } else {
        last.items.push(note)
      }
    }
    return groups
  }, [notes])

  const sendMessage = async () => {
    const text = draft.trim()
    if (!text || sending) return
    setSending(true)
    try {
      const created = await api.createNote({
        kind: draftKind,
        title: draftTitle.trim(),
        content: text,
      })
      setNotes((prev) => (prev.some((x) => x.id === created.id) ? prev : [...prev, created]))
      setDraft('')
      setDraftTitle('')
      window.setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' }), 40)
      textareaRef.current?.focus()
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gửi thất bại', 'err')
    } finally {
      setSending(false)
    }
  }

  const uploadAndPostFile = async (file: File) => {
    setSending(true)
    try {
      const uploaded = await api.uploadFile(
        file,
        { folder: '/my-documents', tier },
        () => {},
      )
      const created = await api.createNote({
        kind: 'text',
        content: draft.trim(),
        fileId: uploaded.id,
      })
      setNotes((prev) => (prev.some((x) => x.id === created.id) ? prev : [...prev, created]))
      setDraft('')
      onFileUploaded()
      onNotify(`Đã lưu ${file.name} vào My Documents`, 'ok')
      window.setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' }), 40)
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Upload đính kèm thất bại', 'err')
    } finally {
      setSending(false)
    }
  }

  const handlePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items
    if (!items) return
    for (const item of items) {
      if (item.kind === 'file') {
        const file = item.getAsFile()
        if (file) {
          e.preventDefault()
          await uploadAndPostFile(file)
          return
        }
      }
    }
  }

  const togglePin = async (note: DriveNote) => {
    try {
      const updated = await api.updateNote(note.id, { pinned: !note.pinned })
      setNotes((prev) => prev.map((x) => (x.id === updated.id ? updated : x)))
      onNotify(updated.pinned ? 'Đã ghim lên đầu' : 'Đã bỏ ghim', 'ok')
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Cập nhật thất bại', 'err')
    }
  }

  const handleDelete = (note: DriveNote) => {
    confirmAction({
      title: 'Xóa tin nhắn / ghi chú này?',
      description: note.title || note.content.slice(0, 60) || undefined,
      confirmLabel: 'Xóa',
      onConfirm: async () => {
        await api.deleteNote(note.id)
        setNotes((prev) => prev.filter((x) => x.id !== note.id))
        onNotify('Đã xóa ghi chú', 'ok')
      },
    })
  }

  const startEdit = (note: DriveNote) => {
    setEditing(note)
    setEditText(note.content)
    setEditTitle(note.title)
    setEditKind(note.kind)
  }

  const saveEdit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editing) return
    try {
      const updated = await api.updateNote(editing.id, {
        title: editTitle,
        content: editText,
        kind: editKind,
      })
      setNotes((prev) => prev.map((x) => (x.id === updated.id ? updated : x)))
      setEditing(null)
      onNotify('Đã cập nhật', 'ok')
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lưu thất bại', 'err')
    }
  }

  const token = getSavedToken()

  return (
    <div className="notes-shell">
      {/* Filter bar (inspired by Zalo quick filters) */}
      <div className="notes-filters">
        {([
          ['all', 'Tất cả'],
          ['pinned', 'Đã ghim'],
          ['prompt', 'Prompt'],
          ['link', 'Link'],
          ['code', 'Code'],
          ['text', 'Text'],
          ['file', 'Có tệp'],
        ] as [FilterMode, string][]).map(([key, label]) => (
          <button
            key={key}
            className={`chip ${filter === key ? 'active' : ''}`}
            onClick={() => setFilter(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Pinned banner (quick-copy your favorite prompts & links) */}
      {pinnedNotes.length > 0 && filter !== 'pinned' && (
        <div className="pinned-bar">
          <div className="pinned-label">
            <PinIcon size={13} /> Đã ghim ({pinnedNotes.length})
          </div>
          <div className="pinned-items">
            {pinnedNotes.slice(0, 4).map((p) => (
              <button
                key={p.id}
                className="pinned-chip"
                onClick={() => onCopy(p.content, `Đã copy: ${p.title || KIND_LABELS[p.kind]}`)}
                title="Bấm để copy nhanh"
              >
                <span className={`note-kind-dot kind-${p.kind}`} />
                <span className="pinned-text">{p.title || p.content.slice(0, 48)}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Message stream */}
      <div className="notes-stream">
        {loading ? (
          <div className="notes-empty">Đang tải My Documents...</div>
        ) : notes.length === 0 ? (
          <div className="notes-empty">
            <strong>Cloud của tôi — kiểu Zalo My Documents</strong>
            <p>
              Gửi nhanh tin nhắn, link, câu prompt, đoạn code hoặc bấm <strong>Ctrl+V</strong> dán ảnh thẳng lên R2/B2. Đồng bộ realtime mọi thiết bị!
            </p>
          </div>
        ) : (
          timelineGroups.map((group) => (
            <div key={group.label} className="notes-day-group">
              <div className="day-divider">
                <span>{group.label}</span>
              </div>
              {group.items.map((note) => {
                const file = note.file
                const fileUrl = file
                  ? `${file.url}${!file.isPublic && token ? `?token=${encodeURIComponent(token)}` : ''}`
                  : ''
                return (
                  <div key={note.id} className="note-row">
                    <div className="note-bubble-wrap">
                      <div className="note-hover-actions">
                        <button
                          className="btn btn-ghost btn-icon btn-sm"
                          title="Copy nội dung"
                          onClick={() => onCopy(note.content || file?.url || '', 'Đã copy!')}
                        >
                          <CopyIcon size={14} />
                        </button>
                        <button
                          className="btn btn-ghost btn-icon btn-sm"
                          title={note.pinned ? 'Bỏ ghim' : 'Ghim lên đầu'}
                          onClick={() => togglePin(note)}
                        >
                          <PinIcon size={14} />
                        </button>
                        <button
                          className="btn btn-ghost btn-icon btn-sm"
                          title="Chỉnh sửa"
                          onClick={() => startEdit(note)}
                        >
                          <EditIcon size={14} />
                        </button>
                        <button
                          className="btn btn-ghost btn-icon btn-sm danger"
                          title="Xóa"
                          onClick={() => handleDelete(note)}
                        >
                          <TrashIcon size={14} />
                        </button>
                      </div>

                      <div className={`note-bubble bubble-${note.kind}`}>
                        <div className="note-bubble-meta">
                          <span className={`badge badge-kind-${note.kind}`}>
                            {KIND_LABELS[note.kind]}
                          </span>
                          {note.pinned && (
                            <span className="badge badge-lock">Ghim</span>
                          )}
                          {note.title && (
                            <strong className="note-title">{note.title}</strong>
                          )}
                        </div>

                        {file && (
                          <div className="note-file" onClick={() => onOpenFile(file)}>
                            {file.mime.startsWith('image/') ? (
                              <img src={fileUrl} alt={file.name} loading="lazy" />
                            ) : (
                              <div className="note-file-card">
                                <FileIcon size={18} />
                                <div className="note-file-info">
                                  <span className="note-file-name">{file.name}</span>
                                  <span className="note-file-sub tabular">
                                    {formatBytes(file.size)} · {file.provider.toUpperCase()}
                                  </span>
                                </div>
                              </div>
                            )}
                          </div>
                        )}

                        {note.content && (
                          note.kind === 'code' ? (
                            <pre className="note-code">{note.content}</pre>
                          ) : (
                            <div className="note-content">
                              <LinkifiedText text={note.content} />
                            </div>
                          )
                        )}

                        <div className="note-time tabular">
                          {formatTime(note.createdAt)} · Đã lưu
                        </div>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>

      {/* Zalo-style pinned composer */}
      <div className="notes-composer">
        <div className="composer-top">
          {([
            ['auto', 'Auto'],
            ['text', 'Text'],
            ['link', 'Link'],
            ['prompt', 'Prompt'],
            ['code', 'Code'],
          ] as [NoteKind | 'auto', string][]).map(([k, label]) => (
            <button
              key={k}
              type="button"
              className={`composer-chip ${draftKind === k ? 'active' : ''}`}
              onClick={() => setDraftKind(k)}
            >
              {label}
            </button>
          ))}
          {(draftKind === 'prompt' || draftKind === 'code') && (
            <input
              className="composer-title-input"
              placeholder="Tiêu đề ngắn (tùy chọn)..."
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
            />
          )}
        </div>

        <div className="composer-input-row">
          <input
            ref={attachRef}
            type="file"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) uploadAndPostFile(f)
              e.target.value = ''
            }}
          />
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={() => attachRef.current?.click()}
            title="Đính kèm tệp (lưu lên R2/B2)"
            disabled={sending}
          >
            <PaperclipIcon size={18} />
          </button>

          <textarea
            ref={textareaRef}
            className="composer-textarea"
            rows={2}
            placeholder="Nhập tin nhắn, dán link, prompt hoặc Ctrl+V dán ảnh... (Enter gửi · Shift+Enter xuống dòng)"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                sendMessage()
              }
            }}
          />

          <button
            type="button"
            className="btn btn-primary"
            onClick={sendMessage}
            disabled={sending || !draft.trim()}
          >
            <SendIcon /> Gửi
          </button>
        </div>
      </div>

      {/* Edit Modal */}
      {editing && (
        <div className="modal-backdrop" onClick={() => setEditing(null)}>
          <div className="modal modal-sm" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <span className="modal-title">Chỉnh sửa ghi chú</span>
              <button className="btn btn-ghost btn-sm" onClick={() => setEditing(null)}>Đóng</button>
            </div>
            <form onSubmit={saveEdit} style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="field">
                <label>Loại</label>
                <select className="input" value={editKind} onChange={(e) => setEditKind(e.target.value as NoteKind)}>
                  <option value="text">Text</option>
                  <option value="link">Link</option>
                  <option value="prompt">Prompt</option>
                  <option value="code">Code</option>
                </select>
              </div>
              <div className="field">
                <label>Tiêu đề (tùy chọn)</label>
                <input className="input" value={editTitle} onChange={(e) => setEditTitle(e.target.value)} />
              </div>
              <div className="field">
                <label>Nội dung</label>
                <textarea className="input" rows={6} value={editText} onChange={(e) => setEditText(e.target.value)} />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button className="btn" type="button" onClick={() => setEditing(null)}>Hủy</button>
                <button className="btn btn-primary" type="submit">Lưu</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
