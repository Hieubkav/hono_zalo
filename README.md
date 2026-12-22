# EdgeDrive (Hono + R2 + Backblaze B2 + Realtime DO)

Cloud Drive cá nhân siêu tốc, \$0 egress, chạy trọn trong **1 repo / 1 Cloudflare Worker Free**.

## Kiến trúc đạt trần tốc độ
- **Static Assets (Vite + React SPA):** Cloudflare phục vụ trực tiếp (**free & unlimited requests**, không đánh thức Worker nhờ `run_worker_first: ["/api/*", "/files/*", "/ws"]`).
- **Hono API:** Zero bloat, OpenAPI 3.1 tự mô tả tại `/api/openapi.json`, CORS mở để mọi app sau này gọi thẳng.
- **Tự động chia tầng R2 + Backblaze B2 (20 GB Free, \$0 egress):**
  - **R2 (Hot / 9.5 GB soft limit):** Binding native `c.env.R2` + Presigned PUT URL qua `aws4fetch` (SigV4 bằng Web Crypto C++ native).
  - **Backblaze B2 (Cold / 9.5 GB soft limit hoặc tràn tự động):** Proxy stream qua Cloudflare → hưởng **Bandwidth Alliance (\$0 egress)**.
  - **Upload tốc độ trần:** Trình duyệt `PUT` thẳng lên R2/B2 bằng Presigned URL (né trần 128 MB RAM & 10 ms CPU Free). Khi chưa cấu hình S3 key (vd: `wrangler dev` local), tự fallback sang direct streaming R2!
- **Edge Cache + HTTP Range:** Route `/files/*` dùng `caches.default`, `ETag`, `Cache-Control: immutable` cho file public, hỗ trợ tua video/audio/PDF tức thì.
- **Realtime Sync (SQLite Durable Object + WebSocket Hibernation):** Mở nhiều tab/thiết bị hay upload qua REST API đều cập nhật tức thì mà **không tốn compute khi im lặng**.
- **Scoped API Keys CRUD (`/api/keys`):** Cấp API key riêng (`read`, `write`, `delete`, `admin`) cho Next.js, Convex, mobile app, bot... (chỉ lưu SHA-256 hash trong D1).

## 1. Chạy thử ngay ở Local (không cần tài khoản Cloudflare)
```bash
npm install
npm run db:migrate:local
npm run dev
```
Mở `http://localhost:8787` → kéo thả file vào là chạy realtime ngay!

> Muốn hot-reload UI riêng trong lúc code: chạy `npm run dev:worker` ở terminal 1 và `npm run dev:ui` ở terminal 2 (`http://localhost:5173`).

## 2. Deploy lên Cloudflare Workers Free
```bash
# Tạo D1 database & R2 bucket
npx wrangler d1 create drive-index
npx wrangler r2 bucket create edge-drive-r2
```
1. Dán `database_id` vừa tạo vào `wrangler.jsonc`.
2. Chạy migration remote:
   ```bash
   npm run db:migrate:remote
   ```
3. *(Tùy chọn)* Bật Presigned PUT cho R2 & gộp Backblaze B2:
   - Điền `R2_ENDPOINT`, `B2_BUCKET`, `B2_REGION`, `B2_ENDPOINT` trong `wrangler.jsonc`.
   - Set secrets:
     ```bash
     npx wrangler secret put R2_ACCESS_KEY_ID
     npx wrangler secret put R2_SECRET_ACCESS_KEY
     npx wrangler secret put B2_KEY_ID
     npx wrangler secret put B2_APP_KEY
     ```
   - Cấu hình **CORS** cho R2 & B2 bucket cho phép `PUT`, `HEAD`, `GET` từ domain của bạn.
4. **Khuyến nghị bảo mật trước khi public lên `*.workers.dev`:**
   - Mặc định local đang để `ALLOW_OPEN_ACCESS = "true"` để bạn vào thẳng không cần login.
   - Khi public lên internet, hãy làm **1 trong 2**:
     - **Đặt `MASTER_KEY`** (`npx wrangler secret put MASTER_KEY`): UI chỉ hỏi **1 lần duy nhất** rồi lưu vào `localStorage`, lần sau vào thẳng như không có login — trong khi bot internet không xóa/đổ rác được!
     - **Hoặc** bật **Cloudflare Zero Trust Access** (Free 50 users) che Web UI, đổi `ALLOW_OPEN_ACCESS` thành `"false"`, và dùng **API Keys** (`/api/keys`) cho các app ngoài.
5. Deploy:
   ```bash
   npm run deploy
   ```

## 3. RESTful CRUD API nhanh
- `GET /api/stats` — thống kê R2/B2 & số tab live
- `GET /api/files?folder=/&q=&provider=r2|b2&type=image|video|pdf|text&all=1`
- `POST /api/files/presign` + `POST /api/files/:id/confirm` — upload thẳng bucket
- `POST /api/files/upload` — upload multipart 1 phát (`curl -F file=@a.png`)
- `GET /api/files/:id` | `PATCH /api/files/:id` | `DELETE /api/files/:id`
- `GET|POST|DELETE /api/folders`
- `GET|POST|DELETE /api/keys`
- `GET /api/openapi.json` — OpenAPI 3.1 spec
- `GET /files/*` — tải/preview tốc độ trần (hỗ trợ `?download=1` & `Range`)
- `WS /ws` — realtime WebSocket hub
