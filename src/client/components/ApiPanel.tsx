import { useCallback, useEffect, useState } from 'react'
import type { ApiKeyRecord, ApiScope, CreatedApiKey } from '../../shared/types'
import { api } from '../api'
import { confirmAction, notify } from '../notify'
import { CopyIcon, KeyIcon, TrashIcon } from './Icons'

interface Props {
  onCopy: (text: string, label?: string) => void
  refreshSignal: number
}

const ALL_SCOPES: ApiScope[] = ['read', 'write', 'delete', 'admin']

export function ApiPanel({ onCopy, refreshSignal }: Props) {
  const [keys, setKeys] = useState<ApiKeyRecord[]>([])
  const [name, setName] = useState('')
  const [scopes, setScopes] = useState<ApiScope[]>(['read', 'write', 'delete'])
  const [createdKey, setCreatedKey] = useState<CreatedApiKey | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const origin = window.location.origin

  const loadKeys = useCallback(async () => {
    try {
      const res = await api.listKeys()
      setKeys(res.items)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không tải được API Keys')
    }
  }, [])

  useEffect(() => {
    loadKeys()
  }, [loadKeys, refreshSignal])

  const toggleScope = (scope: ApiScope) => {
    setScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    )
  }

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return
    setLoading(true)
    try {
      const created = await api.createKey(name.trim(), scopes)
      setCreatedKey(created)
      setName('')
      await loadKeys()
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'Tạo key thất bại')
    } finally {
      setLoading(false)
    }
  }

  const handleRevoke = (id: string, keyName: string) => {
    confirmAction({
      title: `Thu hồi API key "${keyName}"?`,
      description: 'Các app đang dùng key này sẽ bị chặn ngay lập tức.',
      confirmLabel: 'Thu hồi',
      onConfirm: async () => {
        await api.revokeKey(id)
        await loadKeys()
        notify.success(`Đã thu hồi ${keyName}`)
      },
    })
  }

  const curlUpload = `curl -X POST "${origin}/api/files/upload" \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -F "file=@./photo.png" \\
  -F "folder=/apps/nextjs" \\
  -F "tier=auto"`

  const curlList = `curl "${origin}/api/files?folder=/&limit=50" \\
  -H "Authorization: Bearer YOUR_API_KEY"`

  const jsSnippet = `// Upload nhanh từ Next.js / Convex / bất kỳ app nào (Presigned PUT hoặc direct)
const init = await fetch("${origin}/api/files/presign", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "Authorization": "Bearer YOUR_API_KEY",
  },
  body: JSON.stringify({ name: file.name, size: file.size, mime: file.type, folder: "/uploads", tier: "auto" }),
}).then(r => r.json());

await fetch(init.uploadUrl, { method: "PUT", body: file });
const saved = await fetch("${origin}" + init.confirmUrl, {
  method: "POST",
  headers: { "Authorization": "Bearer YOUR_API_KEY" },
}).then(r => r.json());

console.log("Public URL:", "${origin}" + saved.url);`

  return (
    <div className="api-panel">
      <div className="card">
        <div className="card-head-row">
          <h3 className="card-title-icon">
            <KeyIcon /> <span>Quản lý API Keys</span>
          </h3>
          <a className="btn btn-sm" href="/api/openapi.json" target="_blank" rel="noreferrer">
            OpenAPI 3.1
          </a>
        </div>
        <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-muted)' }}>
          Cấp API key riêng theo quyền cho Next.js, Convex, mobile app hoặc bot.
        </p>

        <form
          onSubmit={handleCreate}
          style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 14, alignItems: 'center' }}
        >
          <input
            className="input"
            style={{ flex: 1, minWidth: 200 }}
            placeholder="Tên app (vd: nextjs-saas, mobile-app, telegram-bot)"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <div className="scope-checks">
            {ALL_SCOPES.map((s) => (
              <label key={s}>
                <input
                  type="checkbox"
                  checked={scopes.includes(s)}
                  onChange={() => toggleScope(s)}
                />
                {s}
              </label>
            ))}
          </div>
          <button className="btn btn-primary" type="submit" disabled={loading || !name.trim() || scopes.length === 0}>
            {loading ? 'Đang tạo...' : 'Tạo Key'}
          </button>
        </form>

        {createdKey && (
          <div className="key-reveal">
            <div style={{ fontSize: 12, fontWeight: 600 }}>
              Key mới "{createdKey.name}" (chỉ hiện 1 lần duy nhất — copy lưu ngay!):
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <code className="mono" style={{ flex: 1, wordBreak: 'break-all', fontSize: 12 }}>
                {createdKey.token}
              </code>
              <button className="btn btn-sm" onClick={() => onCopy(createdKey.token, 'Đã copy API Key')}>
                <CopyIcon /> Copy
              </button>
            </div>
          </div>
        )}

        {error && <p style={{ color: 'var(--danger)', fontSize: 12 }}>{error}</p>}

        <div className="file-table-wrap" style={{ marginTop: 14 }}>
          <table className="file-table">
            <thead>
              <tr>
                <th>Tên app</th>
                <th>Prefix</th>
                <th className="hide-sm">Quyền</th>
                <th className="hide-sm">Dùng gần nhất</th>
                <th style={{ width: 56 }}></th>
              </tr>
            </thead>
            <tbody>
              {keys.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 20 }}>
                    Chưa có API Key nào. (Nếu đang ở chế độ mở, các endpoint đều cho phép gọi trực tiếp.)
                  </td>
                </tr>
              ) : (
                keys.map((k) => (
                  <tr key={k.id}>
                    <td><strong>{k.name}</strong></td>
                    <td className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>{k.keyPrefix}</td>
                    <td className="hide-sm" style={{ fontSize: 12 }}>{k.scopes.join(', ')}</td>
                    <td className="hide-sm tabular" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString('vi-VN') : 'Chưa dùng'}
                    </td>
                    <td>
                      <button
                        className="btn btn-ghost btn-icon danger"
                        onClick={() => handleRevoke(k.id, k.name)}
                        title="Thu hồi key"
                      >
                        <TrashIcon />
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <div className="card-head-row">
          <h3>
            1. Upload 1 phát bằng multipart <code className="inline-code">POST /api/files/upload</code>
          </h3>
          <button className="btn btn-sm" onClick={() => onCopy(curlUpload, 'Đã copy curl')}>
            <CopyIcon /> Copy
          </button>
        </div>
        <pre className="code-block">{curlUpload}</pre>
      </div>

      <div className="card">
        <div className="card-head-row">
          <h3>2. Upload tốc độ trần (Presigned PUT thẳng lên R2/B2)</h3>
          <button className="btn btn-sm" onClick={() => onCopy(jsSnippet, 'Đã copy JS snippet')}>
            <CopyIcon /> Copy
          </button>
        </div>
        <pre className="code-block">{jsSnippet}</pre>
      </div>

      <div className="card">
        <div className="card-head-row">
          <h3>3. Danh sách / CRUD Endpoints</h3>
          <button className="btn btn-sm" onClick={() => onCopy(curlList, 'Đã copy curl')}>
            <CopyIcon /> Copy
          </button>
        </div>
        <pre className="code-block">{curlList}</pre>
        <div style={{ marginTop: 12, fontSize: 12, color: 'var(--text-muted)', display: 'grid', gap: 5 }}>
          <div><code className="mono">GET    /api/stats</code> — dung lượng R2/B2 + số thiết bị WS online</div>
          <div><code className="mono">GET    /api/files?folder=/&amp;q=&amp;provider=r2|b2&amp;type=image|video|pdf|text&amp;all=1</code></div>
          <div><code className="mono">GET    /api/files/:id</code> — metadata file</div>
          <div><code className="mono">POST   /api/files/presign</code> &amp; <code className="mono">POST /api/files/:id/confirm</code> — upload thẳng bucket</div>
          <div><code className="mono">POST   /api/files/upload</code> — upload multipart tiện lợi</div>
          <div><code className="mono">PATCH  /api/files/:id</code> — đổi tên, chuyển folder, sửa tags, bật/tắt public</div>
          <div><code className="mono">DELETE /api/files/:id</code> — xóa sạch ở bucket + D1 + Edge Cache</div>
          <div><code className="mono">GET|POST|DELETE /api/folders</code> — quản lý thư mục</div>
          <div><code className="mono">GET|POST|DELETE /api/keys</code> — cấp &amp; thu hồi API key theo scope</div>
          <div><code className="mono">GET|POST /api/notes</code> &amp; <code className="mono">PATCH|DELETE /api/notes/:id</code> — My Documents (text, link, prompt, code, đính kèm tệp)</div>
          <div><code className="mono">GET    /files/*</code> — stream siêu tốc (Edge Cache + ETag + HTTP Range + B2 Bandwidth Alliance)</div>
          <div><code className="mono">WS     /ws</code> — đồng bộ realtime qua SQLite Durable Object (WebSocket Hibernation)</div>
        </div>
      </div>
    </div>
  )
}
