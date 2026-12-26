# RapidDL v2.0 — Context cho AI Sessions

> **Đọc file này đầu tiên** khi bắt đầu session mới. Chi tiết đầy đủ → `plan.md`

---

## 🔧 Tech Stack
- **Runtime:** Node.js >= 18 + Express.js
- **Database:** SQLite (better-sqlite3)
- **Auth:** JWT (access token 15m in memory + refresh token httpOnly cookie)
- **Payment:** PayOS SDK (`@payos/node`) + VietinBank QR chuyển khoản
- **Frontend:** HTML5 + Vanilla CSS + Vanilla JS (dark glassmorphism theme)
- **Logo:** Yellow lightning bolt `#facc15`

## 📁 Project Structure
```
d:\rapid\
├── demo/               ← UI mockup đang chạy (landing.html, dashboard.html, login.html, status.html)
├── plan.md             ← Source of truth — đầy đủ spec
├── CONTEXT.md          ← File này (cheat sheet)
├── src/                ← Backend code (khi implement)
│   ├── auth/           ← JWT + middleware
│   ├── routes/         ← links, user, provider, admin, payment, credits, downloads
│   ├── provider/       ← Mobilism account automation
│   ├── db/             ← SQLite schema + migration
│   └── utils/          ← Logger, scheduler, delay
├── public/             ← Frontend: index.html, myaccount.html, status.html, app.js, style.css
└── admin/              ← Admin: index.html, admin.js, admin.css
```

## 👥 User Roles (5 cấp)

| Role | Bandwidth/ngày | Links/ngày | Max file | Giá |
|------|---------------|------------|----------|-----|
| **Guest** | 500 MB | 3 | 500 MB | Free |
| **Free** | 1 GB | 3 | 1 GB | Free (cần đăng ký) |
| **Credits** | 5 GB | Theo credits | 5 GB | 10,000đ = 10 credits |
| **VIP** | 10 GB | Unlimited | 10 GB | 79,000đ/tháng |
| **Pro** | 50 GB | Unlimited | 50 GB | 99,000đ/tháng |
| **Admin** | ∞ | ∞ | ∞ | — |

## 💰 Credits System
- **Quy đổi:** 10,000 VND = 10 credits
- **Chi phí/link:** 3 credits
- **Nạp tối thiểu:** 10,000đ
- **Thanh toán:** QR chuyển khoản **VietinBank** qua **PayOS** (webhook tự động xác nhận)

## 🔑 Quyết định quan trọng
1. **Toast, KHÔNG modal** — Khi vượt quota/bandwidth, chỉ toast notification + clickable link (không popup chặn UI)
2. **Guest 500MB** — Chưa login chỉ được 500MB/ngày
3. **Hết subscription** → Revert về Free + toast "Gia hạn →"
4. **Admin CRUD credits** — Full quyền thêm/sửa/xóa credits cho user (audit log)
5. **Hash routing** — Dashboard/MyAccount dùng URL hash (#users, #billing, #history)
6. **Anti-spoofing** — 5 lớp: fingerprint, rate limit, CAPTCHA, XFF validation, cookie backup
7. **Demo trước, migrate sau** — UI mockup trong `demo/`, tách CSS/JS khi production

## 🧩 curl-impersonate (bắt buộc cho Mobilism/Rapidgator)
- Binary được resolve trong `src/shared/curlBinary.js`:
  `CURLIMPERSONATE_PATH` → `bin/<platform>-<arch>/curl-impersonate(.exe)` → `bin/` → `~/.cuimp` (Windows) → `PATH`.
- `scripts/setup-curl-impersonate.js` tự tải lexiforest/curl-impersonate **v2.5.0**
  (hỗ trợ `--impersonate chrome145`) khi `npm install` / `npm ci` và trong `render.yaml` `buildCommand`.
  Binary cũ trong commit "add curl-impersonate" (curl 8.1.1 / v0.6.x, mode 0644) không dùng được nữa và đã bị xoá.
- `bin/` không commit vào Git (xem `.gitignore`). Chi tiết + bảng biến môi trường: `docs/CURL_IMPERSONATE.md`.
- Kiểm tra nhanh: `node tests/test-curl-binary.js` (đường dẫn, version, hỗ trợ `chrome145` hay không).
- Nếu IP của Render bị Cloudflare chặn, đặt `CURL_PROXY` trên Render Dashboard.

## 📊 Implementation Phases

| Phase | Mô tả | Status |
|-------|--------|--------|
| 1 | Project Init + .env | ✅ Done |
| 2 | Database Schema + Seed | ✅ Done |
| 3 | Auth System (JWT, middleware) | ✅ Done |
| 4 | Provider (Mobilism automation) | ✅ Done |
| 5 | Links API (generate, history) | ✅ Done |
| 6 | Admin API (stats, users, settings, logs) | ✅ Done |
| 7 | Downloads (cloud, proxy, SSE) | ✅ Done |
| 8 | Frontend UI (landing, dashboard, myaccount, billing) | ✅ Done |
| 8.5 | Payment & Credits Backend (PayOS, routes, scheduler) | ✅ Done |
| 9 | Production Hardening (helmet, cors, rate limit) | ✅ Done |
| 10 | Test & Deploy | 🔶 Test ✅ · Deploy ⬜ |

### Phase 8 Chi tiết:
- ✅ `public/index.html` — Landing page (auth modal, hosts bar, quota bar, inspect modal) 
- ✅ `public/style.css` — Full CSS (dark glassmorphism theme)
- ✅ `public/app.js` — Real JWT auth flow, API integration (generate links, quota, credits, history)
- ✅ `public/status.html` — Host status page (summary, table, uptime chart, role comparison)
- ✅ `public/myaccount.html` — Profile, Billing, History, API Key (4 tabs, real API)
- ✅ `admin/index.html` — Admin dashboard (sidebar, pages: stats/users/providers/payments/logs/settings)
- ✅ `admin/admin.css` — Admin CSS
- ✅ `admin/admin.js` — Real API integration (stats, CRUD users, providers, payments, logs, settings)

## 🗄 Database Tables (11 total)
`users` `refresh_tokens` `daily_quota` `usage_log` `download_history`
`provider_accounts` `api_keys` `settings`
`credits` `payment_orders` `credit_transactions` `subscriptions`

## 🎨 Frontend Pages

| Page | URL | Users | Mô tả |
|------|-----|-------|--------|
| Landing | `/` | All | Get Links UI + login/register |
| Status | `/status` | All | Host status + uptime |
| My Account | `/myaccount` | Free/VIP/Pro | Profile, Billing, History |
| Dashboard | `/dashboard` | Admin only | Stats, Users, Accounts, Processes, Logs, Settings, Credits |

## 💳 Payment Flow
```
User click "Nạp Credits" → POST /api/payment/create-order
→ PayOS tạo QR code → Hiện QR modal + countdown 15min
→ User quét QR → chuyển khoản VietinBank
→ PayOS webhook → POST /api/payment/webhook → verify signature
→ Cộng credits hoặc upgrade VIP/Pro → toast "Nạp thành công!"
```

## ⚠️ Lưu ý khi implement
1. Đọc `plan.md` để xem spec chi tiết cho phase đang implement
2. Code 100% — KHÔNG placeholder/mock data
3. Demo UI đã có trong `demo/` — migrate sang `public/` và `admin/`
4. Tất cả tính năng UI phải hoạt động (fetch API thật, không static)
5. `go()` function trong dashboard cần event parameter
6. Admin default: username=`admin`, password=`admin123`, `force_pw_change=1`

## 📝 Session Notes (Session gần nhất — 7/4/2026)

### Files đã tạo/sửa session này:
```
src/routes/credits.js   — [NEW] GET /api/credits/balance, GET /api/credits/history
src/routes/payment.js   — [DONE trước] PayOS integration, order creation, webhook
src/routes/admin.js     — [UPDATED] +payments, +subscriptions, +credits/all routes
src/routes/links.js     — [UPDATED] +bandwidth check, +credits deduction (step 3.5, 3.6, 6.5)
server.js               — [UPDATED] +helmet, +cors, +rate limit, mounted payment/credits routes
public/index.html       — [REWRITTEN] Production landing page with real auth
public/style.css        — [REWRITTEN] Full production CSS
public/app.js           — [REWRITTEN] Real JWT auth + API calls
admin/index.html        — [NEW] Admin dashboard HTML
admin/admin.css         — [NEW] Admin dashboard CSS
admin/admin.js          — [NEW] Admin JS with real API integration
public/status.html      — [NEW] Host status page (summary, table, uptime, role comparison)
public/myaccount.html   — [NEW] My Account (profile, billing, history, API key — 4 tabs)
```

### Route Map hoàn chỉnh:
```
POST /api/auth/login          — Login (JWT)
POST /api/auth/register       — Register
POST /api/auth/refresh        — Refresh token
POST /api/auth/logout         — Logout
GET  /api/auth/me             — Get current user

GET  /api/user/quota          — Daily quota info
POST /api/user/change-password

POST /api/links/generate      — Generate premium links (+credits check, +bandwidth check)
GET  /api/links/history       — User's link history
POST /api/links/inspect       — Admin: inspect raw HTML

GET  /api/provider/accounts   — List provider accounts
POST /api/provider/accounts   — Add account
POST /api/provider/accounts/:id/check — Health check
DELETE /api/provider/accounts/:id
POST /api/provider/health     — Check all

GET  /api/payment/packages    — List packages (credits + subscriptions)
POST /api/payment/create-order — Create PayOS order
GET  /api/payment/status/:code — Poll order status
POST /api/payment/webhook     — PayOS webhook (HMAC verified)
GET  /api/payment/history     — User payment history

GET  /api/credits/balance     — User credits balance
GET  /api/credits/history     — User credit transactions

GET  /api/admin/stats         — Dashboard stats
GET  /api/admin/users         — List users (search, filter)
POST /api/admin/users         — Create user
PUT  /api/admin/users/:id     — Update user
DELETE /api/admin/users/:id   — Delete user
PATCH /api/admin/users/:id/ban  — Toggle ban
PATCH /api/admin/users/:id/role — Change role
POST /api/admin/users/:id/reset-password
GET  /api/admin/settings      — List settings
PUT  /api/admin/settings      — Update setting
GET  /api/admin/logs          — Server logs
GET  /api/admin/downloads/history — Download history
GET  /api/admin/credits/all   — All users' credits
GET  /api/admin/credits/:userId — User credit details
POST /api/admin/credits/:userId/adjust — Admin adjust credits
GET  /api/admin/payments      — All payment orders
GET  /api/admin/subscriptions — All subscriptions
PUT  /api/admin/subscriptions/:id — Cancel/extend subscription

GET  /dl/:filename            — Proxy download (speed-limited by role)
POST /api/cloud/start         — Start cloud download
GET  /api/cloud/progress/:id  — SSE progress stream
POST /api/cloud/:id/pause     — Pause
POST /api/cloud/:id/resume    — Resume
POST /api/cloud/:id/cancel    — Cancel
GET  /api/cloud/list          — List downloads
```

### Việc cần làm tiếp:
1. **Phase 10:** Test toàn bộ end-to-end + deploy production

