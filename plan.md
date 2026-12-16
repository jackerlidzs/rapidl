# RapidDL v2.0 — Production Spec

> **QUAN TRỌNG:** Chỉ implement khi được duyệt. Viết đầy đủ 100% code, không placeholder.

---

## TECH STACK

```
Runtime      : Node.js >= 18
Framework    : Express.js
Database     : SQLite (better-sqlite3)
Auth         : JWT (jsonwebtoken) + bcrypt
Logger       : Winston
Scheduler    : node-cron
HTTP Client  : curl-impersonate binary (child_process.spawn / execFile)
HTML Parser  : Cheerio v1.0
AI CAPTCHA   : fetch() native (OpenAI-compatible endpoint, không dùng npm openai)
Security     : helmet, cors, express-rate-limit, cookie-parser
ID Generator : uuid
```

---

## USER ROLES & FEATURES

```
┌──────────────────────────┬────────┬───────┬─────────┬──────┬──────┬───────┐
│ Feature                  │ Guest  │ Free  │ Credits │ VIP  │ Pro  │ Admin │
├──────────────────────────┼────────┼───────┼─────────┼──────┼──────┼───────┤
│ Đăng nhập                │  ❌    │  ✅   │   ✅    │  ✅  │  ✅  │  ✅   │
│ Generate links           │ 3/ngày │3/ngày │ 3cr/lnk │  ∞   │  ∞   │  ∞    │
│ Bandwidth/ngày           │ 500MB  │ 1 GB  │  5 GB   │10 GB │50 GB │  ∞    │
│ Max file size            │ 500MB  │ 1 GB  │  5 GB   │10 GB │50 GB │  ∞    │
│ Tốc độ                   │500KB/s │1 MB/s │ 3 MB/s  │5MB/s │No cap│  ∞    │
│ Direct link              │  ✅    │  ✅   │   ✅    │  ✅  │  ✅  │  ✅   │
│ Proxy download           │  ❌    │  ❌   │   ✅    │  ✅  │  ✅  │  ✅   │
│ Cloud download           │  ❌    │  ❌   │   ❌    │  ✅  │  ✅  │  ✅   │
│ Link history             │  ❌    │7 ngày │ 30 ngày │ Full │ Full │  ✅   │
│ API Key access           │  ❌    │  ✅   │   ✅    │  ✅  │  ✅  │  ✅   │
│ Credits management       │  ❌    │  ❌   │   ❌    │  ❌  │  ❌  │  ✅   │
│ User management          │  ❌    │  ❌   │   ❌    │  ❌  │  ❌  │  ✅   │
│ Admin dashboard          │  ❌    │  ❌   │   ❌    │  ❌  │  ❌  │  ✅   │
└──────────────────────────┴────────┴───────┴─────────┴──────┴──────┴───────┘

Gói tháng: VIP = 79,000đ/tháng | Pro = 99,000đ/tháng
Credits:   10,000đ = 10 credits | 1 link = 3 credits | Nạp tối thiểu 10,000đ
Thanh toán: QR chuyển khoản VietinBank qua PayOS (tự động xác nhận)
```

---

## FOLDER STRUCTURE

```
d:\rapid\
├── .env
├── .gitignore
├── package.json
├── server.js                        # Entry point duy nhất
│
├── src/
│   ├── auth/
│   │   ├── jwt.js                   # sign/verify access+refresh tokens
│   │   ├── middleware.js            # authRequired, adminOnly, premiumOnly, apiKeyAuth, checkBanned
│   │   └── authRoutes.js           # /api/auth/*
│   │
│   ├── provider/                    # (ex-mobilism) — logic quản lý tài khoản nguồn
│   │   ├── ai/captchaSolver.js     # fetch() native với AI_BASE_URL
│   │   ├── email/gmailnator.js     # Gmailnator RapidAPI client
│   │   ├── http/curlClient.js      # curl-impersonate wrapper (spawn-based, cookie-jar)
│   │   ├── parser/formParser.js    # Cheerio form parser cho Mobilism registration
│   │   ├── premium/premiumFlow.js  # Premium trial activation flow
│   │   ├── registration/
│   │   │   ├── autoRegisterFlow.js # Full auto: email → register → activate → premium
│   │   │   └── registerFlow.js     # 4-phase registration flow
│   │   └── pool/
│   │       ├── accountPool.js      # getActiveAccount(), round-robin, markExpired()
│   │       └── poolMonitor.js      # Cảnh báo khi pool < pool_min_active
│   │
│   ├── routes/
│   │   ├── links.js                # /api/links/* — generate, history + inspect (adminOnly)
│   │   ├── user.js                 # /api/user/* — quota, api-key
│   │   ├── provider.js             # /api/provider/* — CRUD + auto-register + SSE
│   │   ├── admin.js                # /api/admin/* — stats, users CRUD, settings, logs, credits mgmt
│   │   ├── payment.js              # /api/payment/* — PayOS create order, webhook, history
│   │   ├── credits.js              # /api/credits/* — balance, history
│   │   └── downloads.js            # /api/cloud/*, /dl/* — cloud download + proxy stream
│   │
│   ├── db/
│   │   ├── database.js             # init SQLite, run schema, seed admin
│   │   └── schema.sql              # All CREATE TABLE statements
│   │
│   ├── shared/
│   │   ├── state.js                # In-memory state (downloadMap, cloudSessions, fileSizeCache...)
│   │   └── helpers.js              # curlImpersonate(execFile), extractFileInfo, checkRapidgatorLink...
│   │
│   └── utils/
│       ├── logger.js               # Winston + logStep(stage, msg) helper
│       ├── delay.js                # randomDelay(min, max)
│       └── scheduler.js            # node-cron: quota reset, expiry check, pool monitor
│
├── public/                             # Trang public (Guest/Free/VIP/Pro)
│   ├── index.html                      # Landing page — Get Link UI + Login modal
│   ├── myaccount.html                  # My Account page (sidebar: profile, billing, history)
│   ├── status.html                     # Host status page (/status)
│   ├── app.js                          # All frontend logic (JWT, generate, auth modal)
│   └── style.css                       # Dark theme styles
│
├── admin/                              # Admin dashboard (riêng biệt, sidebar layout)
│   ├── index.html                      # Admin dashboard — sidebar + pages
│   ├── admin.js                        # Admin frontend logic
│   └── admin.css                       # Admin-specific styles
│
├── data/                           # Auto-created on first boot
│   └── rapiddl.db                  # SQLite database
├── cookies/
│   └── provider_session.txt        # curl-impersonate session cookie
├── downloads/                      # Cloud download files
└── logs/
    ├── combined.log
    └── error.log
```

---

## DATABASE SCHEMA (src/db/schema.sql)

```sql
-- ─── Users ──────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  username        TEXT UNIQUE NOT NULL,
  email           TEXT UNIQUE NOT NULL,
  password        TEXT NOT NULL,              -- bcrypt hash
  role            TEXT DEFAULT 'free',        -- 'admin', 'vip', 'pro', 'free'
  bandwidth_used  INTEGER DEFAULT 0,          -- bytes used today (reset daily)
  bandwidth_limit INTEGER DEFAULT 1073741824, -- 1GB default (free)
  status          TEXT DEFAULT 'active',      -- 'active', 'banned'
  daily_limit     INTEGER DEFAULT 3,          -- 0 = unlimited
  force_pw_change INTEGER DEFAULT 0,          -- 1 = buộc đổi pass lần đầu login
  created_at      DATETIME DEFAULT CURRENT_TIMESTAMP,
  last_login      DATETIME,
  updated_at      DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- ─── Refresh Tokens ─────────────────────────
-- Logout = DELETE row. Access token 15m window chấp nhận được.
CREATE TABLE IF NOT EXISTS refresh_tokens (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL,
  token       TEXT UNIQUE NOT NULL,
  expires_at  DATETIME NOT NULL,
  created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- ─── Daily Quota ────────────────────────────
-- Composite PK (user_id, date) → query O(1), không cần scan usage_log
CREATE TABLE IF NOT EXISTS daily_quota (
  user_id     INTEGER NOT NULL,
  date        TEXT NOT NULL,                  -- 'YYYY-MM-DD'
  links_used  INTEGER DEFAULT 0,
  PRIMARY KEY (user_id, date),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- ─── Usage Log ──────────────────────────────
CREATE TABLE IF NOT EXISTS usage_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL,
  url         TEXT NOT NULL,
  filename    TEXT,
  file_size   INTEGER DEFAULT 0,
  status      TEXT,                           -- 'success', 'error', 'dead', 'unsupported'
  created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

-- ─── Download History ───────────────────────
CREATE TABLE IF NOT EXISTS download_history (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER,
  filename    TEXT NOT NULL,
  file_size   INTEGER DEFAULT 0,
  status      TEXT,                           -- 'complete', 'failed', 'cancelled'
  duration_ms INTEGER,
  created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

-- ─── Provider Accounts ──────────────────────
-- SQLite table thay vì JSON file. Consistent, query dễ.
CREATE TABLE IF NOT EXISTS provider_accounts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  username    TEXT UNIQUE NOT NULL,
  email       TEXT NOT NULL,
  password    TEXT NOT NULL,                  -- plaintext (cần cho login Mobilism)
  premium     INTEGER DEFAULT 0,             -- 0 = free/expired, 1 = premium active
  is_active   INTEGER DEFAULT 0,             -- 1 = account đang được dùng cho link generation
  expires_at  DATETIME,                      -- premium expiry date
  created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
  last_check  DATETIME                       -- lần cuối check premium status
);

-- ─── API Keys ───────────────────────────────
-- Mỗi user 1 key, prefix "rpdl_". Dùng cho CLI/script không cần JWT.
CREATE TABLE IF NOT EXISTS api_keys (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL UNIQUE,
  key         TEXT UNIQUE NOT NULL,           -- format: rpdl_{uuid}
  created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
  last_used   DATETIME,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- ─── Credits ────────────────────────────────
CREATE TABLE IF NOT EXISTS credits (
  user_id     INTEGER PRIMARY KEY,
  balance     INTEGER DEFAULT 0,
  total_spent INTEGER DEFAULT 0,
  updated_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- ─── Payment Orders (PayOS) ────────────────
CREATE TABLE IF NOT EXISTS payment_orders (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code    TEXT UNIQUE NOT NULL,
  user_id       INTEGER NOT NULL,
  type          TEXT NOT NULL,             -- 'credits', 'vip', 'pro'
  credits       INTEGER DEFAULT 0,
  amount        INTEGER NOT NULL,          -- VND
  status        TEXT DEFAULT 'pending',    -- 'pending', 'paid', 'cancelled', 'expired'
  payos_id      TEXT,
  checkout_url  TEXT,
  qr_code       TEXT,
  paid_at       DATETIME,
  created_at    DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

-- ─── Credit Transactions ───────────────────
CREATE TABLE IF NOT EXISTS credit_transactions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL,
  amount        INTEGER NOT NULL,          -- +10 (nạp) hoặc -3 (dùng)
  type          TEXT NOT NULL,             -- 'topup', 'usage', 'refund', 'bonus', 'admin_adjust'
  ref_id        TEXT,
  description   TEXT,
  admin_id      INTEGER,                   -- admin nào thao tác (nếu type=admin_adjust)
  balance_after INTEGER,
  created_at    DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

-- ─── Subscriptions ─────────────────────────
CREATE TABLE IF NOT EXISTS subscriptions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL,
  plan        TEXT NOT NULL,               -- 'vip', 'pro'
  price       INTEGER NOT NULL,            -- 79000 hoặc 99000
  starts_at   DATETIME NOT NULL,
  expires_at  DATETIME NOT NULL,
  status      TEXT DEFAULT 'active',       -- 'active', 'expired', 'cancelled'
  order_code  TEXT,
  created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

-- ─── Settings ───────────────────────────────
-- Runtime config. Admin thay đổi qua API, không cần restart server.
CREATE TABLE IF NOT EXISTS settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- ─── Default Settings ──────────────────────
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('free_daily_limit',    '3'),
  ('premium_daily_limit', '0'),
  ('max_concurrent_dl',   '3'),
  ('supported_hosts',     'rapidgator.net,rg.to'),
  ('pool_min_active',     '2'),
  ('guest_bandwidth',     '524288000'),   -- 500MB in bytes
  ('free_bandwidth',      '1073741824'),  -- 1GB
  ('credits_bandwidth',   '5368709120'),  -- 5GB
  ('vip_bandwidth',       '10737418240'), -- 10GB
  ('pro_bandwidth',       '53687091200'), -- 50GB
  ('credits_per_link',    '3'),
  ('credit_rate',         '1000'),        -- 1 credit = 1000 VND
  ('vip_price',           '79000'),
  ('pro_price',           '99000'),
  ('payos_bank',          'vietinbank');

-- ─── Indexes ────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_usage_user_date ON usage_log(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_quota_lookup ON daily_quota(user_id, date);
CREATE INDEX IF NOT EXISTS idx_refresh_token ON refresh_tokens(token);
CREATE INDEX IF NOT EXISTS idx_provider_active ON provider_accounts(is_active, premium);
CREATE INDEX IF NOT EXISTS idx_apikey_key ON api_keys(key);
CREATE INDEX IF NOT EXISTS idx_payment_order ON payment_orders(order_code);
CREATE INDEX IF NOT EXISTS idx_payment_user ON payment_orders(user_id);
CREATE INDEX IF NOT EXISTS idx_credit_tx_user ON credit_transactions(user_id);
CREATE INDEX IF NOT EXISTS idx_sub_user ON subscriptions(user_id, status);
```

---

## AUTH SYSTEM

### src/auth/jwt.js

```
Exports:
  signAccessToken(payload)    → JWT, expires JWT_ACCESS_EXPIRES (default 15m)
  signRefreshToken(payload)   → JWT, expires JWT_REFRESH_EXPIRES (default 7d)
  verifyAccessToken(token)    → decoded payload hoặc throw
  verifyRefreshToken(token)   → decoded payload hoặc throw

payload = { id, username, role, status }
JWT_SECRET đọc từ process.env.JWT_SECRET
```

### src/auth/middleware.js

```
authRequired:
  1. Đọc header: Authorization: Bearer {accessToken}
  2. Fallback: đọc header X-API-Key → lookup api_keys table
     → query JOIN users → gắn req.user
     → UPDATE api_keys SET last_used = now
  3. Nếu không có header nào → 401 { error: 'Authentication required' }
  4. Verify token → gắn req.user = { id, username, role, status, daily_limit }
  5. Nếu user.status === 'banned' → 403 { error: 'Account banned' }

adminOnly:
  → req.user.role !== 'admin' → 403 { error: 'Admin access required' }

premiumOnly:
  → req.user.role không phải 'premium' hoặc 'admin' → 403 { error: 'Premium required' }

checkBanned:
  → Re-query user status từ DB (cho trường hợp bị ban sau khi login)
  → status === 'banned' → 403
```

### src/auth/authRoutes.js

```
POST /api/auth/register
  Input:  { username, email, password }
  Validate:
    - username: /^[a-zA-Z0-9]{3,20}$/
    - email: valid format
    - password: >= 6 chars
  Logic:
    - Check duplicate username/email
    - bcrypt.hash(password, 12)
    - INSERT INTO users
    - Không auto-login, user phải login sau register
  Return: { success: true, user: { id, username, email, role } }

POST /api/auth/login
  Input:  { username, password }
  Logic:
    - SELECT user by username
    - Nếu không tìm thấy → 401
    - Nếu status === 'banned' → 403
    - bcrypt.compare(password, hash)
    - Nếu sai → 401
    - UPDATE users SET last_login = now
    - Xóa refresh tokens cũ: DELETE FROM refresh_tokens WHERE user_id
    - signAccessToken({ id, username, role, status })
    - signRefreshToken({ id })
    - INSERT INTO refresh_tokens (user_id, token, expires_at)
    - Set httpOnly cookie: res.cookie('rpdl_refresh', refreshToken, {
        httpOnly: true,
        secure: NODE_ENV === 'production',
        sameSite: 'strict',
        maxAge: 7 * 24 * 60 * 60 * 1000
      })
  Return: {
    accessToken,
    user: { id, username, email, role, daily_limit, force_pw_change }
  }

POST /api/auth/refresh
  Input:  cookie 'rpdl_refresh'
  Logic:
    - Đọc refresh token từ cookie
    - verifyRefreshToken(token)
    - SELECT FROM refresh_tokens WHERE token = ? AND expires_at > now
    - Nếu không tồn tại → 401
    - Query user info mới nhất từ DB
    - Nếu user banned → 403, xóa refresh token
    - signAccessToken({ id, username, role, status })
  Return: { accessToken }

POST /api/auth/logout [authRequired]
  Logic:
    - DELETE FROM refresh_tokens WHERE user_id = req.user.id
    - res.clearCookie('rpdl_refresh')
  Return: { success: true }

GET /api/auth/me [authRequired]
  Logic:
    - Query user từ DB (fresh data, không dùng JWT payload)
    - Query daily_quota hôm nay
  Return: {
    user: { id, username, email, role, status, daily_limit, force_pw_change, created_at, last_login },
    quota: { used, limit, remaining }
  }

PUT /api/auth/me [authRequired]
  Input:  { email?, current_password?, new_password? }
  Logic:
    - Nếu đổi email → check duplicate, UPDATE
    - Nếu đổi password → verify current_password trước
      → bcrypt.hash(new_password, 12)
      → UPDATE users SET password = ?, force_pw_change = 0
    - UPDATE users SET updated_at = now
  Return: { success: true }
```

---

## PROVIDER POOL

### src/provider/pool/accountPool.js

```
Exports:
  getActiveAccount()
    → SELECT * FROM provider_accounts
      WHERE is_active = 1 AND premium = 1
      AND (expires_at IS NULL OR expires_at > datetime('now'))
    → Nếu không có → throw Error('No active provider account available')
    → Return: { id, username, password, email, expires_at }

  getAllPremiumAccounts()
    → SELECT * FROM provider_accounts
      WHERE premium = 1
      AND (expires_at IS NULL OR expires_at > datetime('now'))
      ORDER BY created_at ASC
    → Return: array (dùng cho round-robin retry)

  markExpired(id)
    → UPDATE provider_accounts SET premium = 0 WHERE id = ?
    → logStep('POOL', `Account #${id} marked as expired`)

  setActive(id)
    → UPDATE provider_accounts SET is_active = 0 (tất cả)
    → UPDATE provider_accounts SET is_active = 1 WHERE id = ?
```

### src/provider/pool/poolMonitor.js

```
Exports:
  checkPool()
    → SELECT COUNT(*) FROM provider_accounts WHERE premium = 1
      AND (expires_at IS NULL OR expires_at > datetime('now'))
    → Lấy pool_min_active từ settings table
    → Nếu count < pool_min_active:
        logStep('POOL', `⚠️ Pool thấp: ${count}/${minActive} active accounts`)
    → Không auto-generate, chỉ log cảnh báo
    → Return: { total, active, expired, warning: boolean }
```

---

## PROVIDER MIGRATION (từ mobilism/)

Di chuyển toàn bộ `mobilism/src/` → `src/provider/` với các thay đổi:

### Thay đổi chung cho MỌI file trong src/provider/:
- Fix import paths: `../utils/logger` → `../../utils/logger`
- Fix import paths: `../utils/delay` → `../../utils/delay`
- Thay toàn bộ `console.log` → `logStep()`
- Xóa toàn bộ box logs `╔══╗ ║ ╚══╝`
- Thống nhất env var: `CURL_IMPERSONATE_BIN` → `CURLIMPERSONATE_PATH`

### src/provider/ai/captchaSolver.js — Đặc biệt
Migrate từ `openai` npm package → `fetch()` native:

```javascript
async function solveCaptcha(question) {
  const baseUrl = process.env.AI_BASE_URL;
  const apiKey = process.env.AI_API_KEY;
  const model = process.env.AI_MODEL || 'gpt-4o-mini';

  if (!baseUrl || !apiKey) throw new Error('AI_BASE_URL and AI_API_KEY required');

  logStep('CAPTCHA', `Solving: "${question}"`);

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      max_tokens: 50,
      temperature: 0,
      messages: [
        { role: 'system', content: 'You are solving anti-bot verification questions. Reply with the answer ONLY, one word or short phrase, no explanation.' },
        { role: 'user', content: question.trim() },
      ],
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`AI API error ${res.status}: ${text.substring(0, 200)}`);
  }

  const data = await res.json();
  const answer = (data.choices?.[0]?.message?.content || '').trim();
  if (!answer) throw new Error('AI returned empty answer');

  logStep('CAPTCHA', `Answer: "${answer}"`);
  return answer;
}
```

### src/provider/registration/autoRegisterFlow.js — Đặc biệt
Thêm `onStep` callback parameter + INSERT vào SQLite sau khi hoàn tất:

```javascript
async function autoRegisterFull({ username, password, email, onStep = () => {} }) {
  // Gọi onStep(stage, msg) tại mỗi bước:
  //   START → EMAIL → CAPTCHA → ANSWER → REGISTERED
  //   → ACTIVATED → LOGIN → PREMIUM → DONE

  onStep('START', `Starting auto-register for ${username}`);

  // ... existing logic nhưng thêm onStep calls ...

  onStep('EMAIL', `Generated: ${email}`);
  // ...
  onStep('CAPTCHA', `Solving: "${captchaQuestion}"`);
  onStep('ANSWER', `Answer: "${answer}"`);
  // ...
  onStep('REGISTERED', `Account created`);
  onStep('ACTIVATED', `Email activated`);
  onStep('LOGIN', `Logged in`);
  onStep('PREMIUM', `Premium trial activated`);

  // Sau khi hoàn tất → INSERT provider_accounts
  const db = require('../../db/database').getDb();
  db.prepare(`
    INSERT INTO provider_accounts (username, email, password, premium, is_active, expires_at)
    VALUES (?, ?, ?, 1, 0, ?)
  `).run(username, email, password, expiryDate);

  onStep('DONE', `Complete! Username: ${username}, Email: ${email}`);

  return { success: true, ... };
}
```

---

## ROUTES — CHI TIẾT

### src/routes/links.js

```
POST /api/links/generate [authRequired + checkBanned]
  Input: { urls: string[] }
  Logic:
    1. Lấy supported_hosts từ settings table → validate từng URL host
    2. Check daily quota:
       - Lấy daily_limit từ req.user.daily_limit (0 = unlimited)
       - SELECT links_used FROM daily_quota WHERE user_id=? AND date=today
       - Nếu links_used >= daily_limit > 0 → 429 {
           error: 'Daily quota exceeded',
           used: links_used,
           limit: daily_limit,
           resets_at: '00:00 tomorrow UTC'
         }
    3. getActiveAccount() từ accountPool
    4. Loop từng URL:
       a. checkRapidgatorLink(url) — pre-check link alive
       b. Gọi Mobilism getlink logic (giữ nguyên từ server.js hiện tại)
       c. Nếu lỗi provider → thử account tiếp trong getAllPremiumAccounts() (max 2 retries)
       d. HEAD request lấy file size
       e. Build proxyUrl nếu user là premium/admin
    5. INSERT usage_log cho từng URL
    6. UPDATE daily_quota: INSERT OR REPLACE SET links_used = links_used + {count success}
    7. Return: { results: [...] }  (format giống server.js hiện tại)

POST /api/links/inspect [authRequired, adminOnly]
  Input: { url: string }
  Logic: Giữ nguyên inspect logic từ server.js hiện tại (expose raw HTML → chỉ Admin)
  Return: { url, mobilismUrl, fileInfo, extractedLinks, rawHtml }

GET /api/links/history [authRequired]
  Logic:
    - Free user:  SELECT FROM usage_log WHERE user_id=? AND created_at >= date('now', '-7 days') LIMIT 50
    - Premium/Admin: SELECT FROM usage_log WHERE user_id=? ORDER BY created_at DESC LIMIT 200
  Return: { history: [...] }
```

### src/routes/user.js

```
GET /api/user/quota [authRequired]
  Logic:
    - SELECT links_used FROM daily_quota WHERE user_id=? AND date=today
    - daily_limit từ req.user.daily_limit
  Return: {
    used: links_used || 0,
    limit: daily_limit,               // 0 = unlimited
    remaining: limit === 0 ? 'unlimited' : limit - used,
    resets_at: '2026-04-05T00:00:00Z'  // midnight UTC next day
  }

GET /api/user/api-key [authRequired]
  Logic:
    - SELECT key FROM api_keys WHERE user_id=?
    - Nếu chưa có → tạo mới: key = 'rpdl_' + uuid.v4()
    - INSERT INTO api_keys
  Return: { key: 'rpdl_xxxxxxxx-xxxx-...' }

POST /api/user/api-key/regenerate [authRequired]
  Logic:
    - Tạo key mới: 'rpdl_' + uuid.v4()
    - DELETE FROM api_keys WHERE user_id=?
    - INSERT INTO api_keys
  Return: { key: 'rpdl_new-key...' }
```

### src/routes/provider.js [adminOnly]

```
GET /api/provider/accounts
  → SELECT * FROM provider_accounts ORDER BY created_at DESC
  → Return: { accounts: [...], active_account: username }

POST /api/provider/register
  Input: { username, email, password }
  → Chạy registerFlow thủ công
  → INSERT provider_accounts
  → Return: { success, account }

POST /api/provider/auto-register
  Input: { username?, password? }  (optional, auto-generate nếu không truyền)
  → Trigger autoRegisterFull({ onStep })
  → Return: { success, account }

GET /api/provider/auto-register/stream
  → SSE endpoint: Content-Type text/event-stream
  → Tạo username/password tự động
  → Wrap autoRegisterFull với onStep callback
  → Mỗi bước emit: data: {"stage":"EMAIL","msg":"Generated: xxx@gmail.com"}\n\n
  → DONE emit: data: {"stage":"DONE","account":{"username":"...","email":"...","premium":true}}\n\n
  → res.end()

POST /api/provider/activate-premium
  Input: { id }
  → Chạy premiumFlow cho account đó
  → UPDATE provider_accounts SET premium=1, expires_at=?
  → Return: { success }

DELETE /api/provider/accounts/:id
  → DELETE FROM provider_accounts WHERE id=?
  → Return: { success }

POST /api/provider/accounts/:id/check
  → Dùng Mobilism login + mblservices.org check premium
  → UPDATE provider_accounts SET premium=?, expires_at=?, last_check=now
  → Return: { premium, expires_at, days_left }

PATCH /api/provider/accounts/:id/set-active
  → UPDATE provider_accounts SET is_active=0 (tất cả)
  → UPDATE provider_accounts SET is_active=1 WHERE id=?
  → Return: { success, active_account: username }

POST /api/provider/accounts/health-check
  → Loop tất cả accounts → check premium status
  → UPDATE mỗi account
  → Return: { checked: N, active: N, expired: N }
```

### src/routes/admin.js [adminOnly]

```
GET /api/admin/stats
  Return: {
    users: {
      total,
      premium,             -- COUNT WHERE role='premium'
      free,                -- COUNT WHERE role='free'
      banned,              -- COUNT WHERE status='banned'
      online_today         -- COUNT WHERE last_login >= date('now')
    },
    provider: {
      total,
      active,              -- COUNT WHERE is_active=1 AND premium=1
      expired              -- COUNT WHERE premium=0
    },
    links: {
      today,               -- COUNT usage_log WHERE date(created_at)=date('now')
      total                -- COUNT usage_log
    },
    system: {
      uptime: process.uptime(),
      node_version: process.version,
      platform: process.platform,
      memory_mb: Math.round(process.memoryUsage().rss / 1024 / 1024)
    }
  }

GET /api/admin/users?page=1&limit=20&search=&role=&status=
  → Paginated, filterable, searchable
  → Search: LIKE '%search%' trên username và email
  → Return: { users: [...], total, page, pages }

POST /api/admin/users
  Input: { username, email, password, role }
  → bcrypt.hash, INSERT users
  → daily_limit tự set: admin/premium=0, free=lấy từ settings
  → Return: { success, user }

PUT /api/admin/users/:id
  Input: { email?, role?, daily_limit?, status? }
  → UPDATE users SET ... WHERE id=?
  → Nếu đổi role → auto-update daily_limit
  → Return: { success }

DELETE /api/admin/users/:id
  → Không cho xóa chính mình: if (req.user.id === parseInt(id)) → 400
  → DELETE FROM users WHERE id=?
  → CASCADE: refresh_tokens, api_keys, daily_quota tự xóa
  → Return: { success }

PATCH /api/admin/users/:id/ban
  → Toggle: SELECT status → nếu 'active' thì SET 'banned', ngược lại SET 'active'
  → Nếu ban → DELETE FROM refresh_tokens WHERE user_id (kick session)
  → Return: { success, status: new_status }

PATCH /api/admin/users/:id/role
  Input: { role: 'admin'|'premium'|'free' }
  → UPDATE users SET role=?
  → Auto-update daily_limit:
      admin/premium → 0 (unlimited)
      free → lấy từ settings.free_daily_limit
  → Return: { success }

POST /api/admin/users/:id/reset-password
  Input: { new_password }
  → bcrypt.hash(new_password, 12)
  → UPDATE users SET password=?, force_pw_change=1
  → DELETE FROM refresh_tokens WHERE user_id (kick session)
  → Return: { success }

GET /api/admin/settings
  → SELECT * FROM settings
  → Return: { settings: { key: value, ... } }

PUT /api/admin/settings
  Input: { key, value }
  → UPDATE settings SET value=?, updated_at=datetime('now') WHERE key=?
  → Return: { success }

GET /api/admin/logs?lines=100
  → Đọc tail N dòng từ combined.log
  → Return: { lines: string[] }

GET /api/admin/downloads/history
  → SELECT dh.*, u.username FROM download_history dh
    LEFT JOIN users u ON dh.user_id = u.id
    ORDER BY dh.created_at DESC LIMIT 100
  → Return: { history: [...] }
```

### src/routes/downloads.js

```
GET /dl/:filename [authRequired + premiumOnly]
  → Lookup filename trong downloadMap (in-memory)
  → Stream file qua curl-impersonate (spawn, pipe stdout → res)
  → Content-Disposition + Content-Length headers
  → Giữ nguyên logic từ server.js hiện tại

POST /api/cloud/start [authRequired + premiumOnly]
  Input: { url, filename, totalSize? }
  → HEAD request lấy file size nếu chưa có
  → Spawn curl-impersonate download → DOWNLOADS_DIR
  → Track trong in-memory cloudSessions Map
  → Concurrent limit check: nếu >= MAX_CONCURRENT → queue
  → Return: { id, filename, status, totalSize }

GET /api/cloud/:id/progress [authRequired]
  → SSE: Content-Type text/event-stream
  → Poll file size mỗi 1s
  → Emit: { type:'progress', progress, downloadedSize, totalSize, speed, eta, status }
  → Complete: { type:'complete', filename, bytes }
  → Error: { type:'error', message }

POST /api/cloud/:id/control [authRequired + premiumOnly]
  Input: { action: 'pause'|'resume'|'cancel' }
  → pause: SIGTERM curl process, lưu state
  → resume: spawn lại curl với -C - (resume offset)
  → cancel: SIGTERM + xóa partial file
  → Return: { id, status }

GET /api/cloud/list [authRequired + premiumOnly]
  → Filter cloudSessions theo req.user.id (user chỉ thấy của mình)
  → Admin thấy tất cả
  → Return: { sessions: [...] }
```

---

## SCHEDULER (src/utils/scheduler.js)

```javascript
// Export: initScheduler()
// Dùng node-cron, 3 jobs:

'0 0 * * *'     → Cleanup daily quota cũ
  // DELETE FROM daily_quota WHERE date < date('now')
  // logStep('CRON', '✓ Daily quota reset')

'0 */6 * * *'   → Check provider account expiry
  // UPDATE provider_accounts SET premium = 0
  //   WHERE expires_at IS NOT NULL AND expires_at < datetime('now')
  // logStep('CRON', `✓ Provider expiry checked, ${expired} marked expired`)

'*/30 * * * *'  → Pool monitor
  // poolMonitor.checkPool()
  // Cảnh báo nếu healthy accounts < pool_min_active
```

---

## LOGGER (src/utils/logger.js)

```
Format: [HH:mm:ss] LEVEL  » STAGE      message

Ví dụ:
  [10:52:36] INFO  » PREMIUM    ✓ Activated
  [10:52:37] INFO  » CRON       ✓ Daily quota reset
  [10:52:38] WARN  » POOL       ⚠️ Pool thấp: 1/2 active accounts
  [10:52:39] ERROR » AUTH       Login failed for user: admin
  [10:53:00] INFO  » ───────────────────────────────────

Rules:
  - STAGE padEnd(10)
  - Xóa hoàn toàn box logs ╔══╗ ║ ╚══╝
  - Thêm separator ─── sau mỗi DONE event
  - Winston transports: Console + File (combined.log, error.log)
  - File paths configurable qua LOG_DIR env
  - File rotation: maxsize 10MB, maxFiles 5

Export:
  logger     → Winston instance (logger.info, logger.error, etc.)
  logStep    → function(stage, msg) { logger.info(`» ${stage.padEnd(10)} ${msg}`) }
```

---

## PROJECT MERGE — Gộp 2 project thành 1

### Hiện trạng 2 project riêng biệt

```
Project 1: d:\rapid\ (RapidDL)
├── server.js (1066 dòng) — Express backend: getlink, cloud download, proxy, premium check
├── public/ — Frontend UI
├── package.json — cheerio, dotenv, express
└── .env — MOBILISM_USERNAME, MOBILISM_PASSWORD, CURLIMPERSONATE_PATH

Project 2: d:\rapid\mobilism\ (Auto-Register)
├── app.js (57 dòng) — Express entry point riêng, port riêng
├── src/ — 8 modules: ai, email, http, parser, premium, registration, routes, utils
├── package.json — cheerio, dotenv, express, openai, winston
└── .env — AI_API_KEY, AI_BASE_URL, RAPIDAPI_KEY, CURL_IMPERSONATE_BIN
```

### Sau khi gộp — file mapping chi tiết

```
mobilism/src/ai/captchaSolver.js       → src/provider/ai/captchaSolver.js
mobilism/src/email/gmailnator.js       → src/provider/email/gmailnator.js
mobilism/src/http/curlClient.js        → src/provider/http/curlClient.js
mobilism/src/parser/formParser.js      → src/provider/parser/formParser.js
mobilism/src/premium/premiumFlow.js    → src/provider/premium/premiumFlow.js
mobilism/src/registration/registerFlow.js     → src/provider/registration/registerFlow.js
mobilism/src/registration/autoRegisterFlow.js → src/provider/registration/autoRegisterFlow.js
mobilism/src/utils/logger.js           → src/utils/logger.js (MERGE — dùng chung)
mobilism/src/utils/delay.js            → src/utils/delay.js (COPY nguyên)
mobilism/src/routes/register.js        → src/routes/provider.js (MERGE vào 1 file)
mobilism/src/routes/autoRegister.js    → src/routes/provider.js (MERGE vào 1 file)
mobilism/src/routes/premium.js         → src/routes/provider.js (MERGE vào 1 file)
mobilism/app.js                        → XÓA (server.js thay thế)
mobilism/package.json                  → XÓA (gộp vào root package.json)
mobilism/.env                          → XÓA (gộp vào root .env)
```

### Import path changes cho MỌI file trong src/provider/

```javascript
// CŨ (trong mobilism/src/)
const logger = require('../utils/logger');
const { randomDelay } = require('../utils/delay');

// MỚI (trong src/provider/)
const { logger, logStep } = require('../../utils/logger');
const { randomDelay } = require('../../utils/delay');
```

### captchaSolver.js — Loại bỏ `openai` package

```javascript
// CŨ: dùng openai npm package
const OpenAI = require('openai');
let client = null;
function getClient() {
  client = new OpenAI({ apiKey, baseURL });
}
const response = await openai.chat.completions.create({ model, messages });

// MỚI: dùng fetch() native
const res = await fetch(`${process.env.AI_BASE_URL}/chat/completions`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${process.env.AI_API_KEY}`,
  },
  body: JSON.stringify({ model: process.env.AI_MODEL, max_tokens: 50, temperature: 0, messages })
});
const data = await res.json();
return data.choices[0].message.content.trim();
```

### curlClient.js — Thống nhất env var

```javascript
// CŨ
const bin = process.env.CURL_IMPERSONATE_BIN || 'curl-impersonate-chrome';

// MỚI
const bin = process.env.CURLIMPERSONATE_PATH || 'curl-impersonate-chrome';
```

### autoRegisterFlow.js — Thêm onStep + SQLite save

```javascript
// CŨ
async function autoRegisterFull({ username, password, email: providedEmail })

// MỚI
async function autoRegisterFull({ username, password, email: providedEmail, onStep = () => {} })

// Thêm calls tại mỗi bước:
onStep('START', `Starting auto-register for ${username}`);
onStep('EMAIL', `Generated: ${email}`);
onStep('CAPTCHA', `Solving: "${captchaQuestion}"`);
onStep('ANSWER', `Answer: "${answer}"`);
onStep('REGISTERED', `Account created`);
onStep('ACTIVATED', `Email activated`);
onStep('LOGIN', `Logged in`);
onStep('PREMIUM', `Premium trial activated`);

// Sau khi hoàn tất → INSERT INTO provider_accounts
const { getDb } = require('../../db/database');
getDb().prepare(`
  INSERT INTO provider_accounts (username, email, password, premium, is_active, expires_at)
  VALUES (?, ?, ?, 1, 0, ?)
`).run(username, email, password, expiryDate);

onStep('DONE', JSON.stringify({ username, email, premium: true }));
```

### Thay box logs → logStep()

```javascript
// CŨ (trong registerFlow.js, autoRegisterFlow.js, premiumFlow.js)
logger.info(`╔══════════════════════════════════════════╗`);
logger.info(`║  Registering: ${username}`);
logger.info(`╚══════════════════════════════════════════╝`);

// MỚI
logStep('REGISTER', `Starting registration for ${username}`);
```

### .env merge

```env
# Từ RapidDL .env:
PORT=3000
MOBILISM_USERNAME=...        → đổi thành PROVIDER_USERNAME
MOBILISM_PASSWORD=...        → đổi thành PROVIDER_PASSWORD
CURLIMPERSONATE_PATH=...     → giữ nguyên

# Từ Mobilism .env (thêm vào):
AI_BASE_URL=...              → thêm mới
AI_API_KEY=...               → thêm mới
AI_MODEL=...                 → thêm mới
RAPIDAPI_KEY=...             → thêm mới
# CURL_IMPERSONATE_BIN       → XÓA (dùng CURLIMPERSONATE_PATH)
```

### package.json merge

```
Từ RapidDL:     cheerio, dotenv, express
Từ Mobilism:    cheerio (trùng), dotenv (trùng), express (trùng), winston (mới)
Thêm mới:       bcrypt, better-sqlite3, cookie-parser, cors, express-rate-limit,
                 helmet, jsonwebtoken, node-cron, uuid
Loại bỏ:        openai (thay bằng fetch native)
```

### Sau khi gộp xong

```
d:\rapid\mobilism\  → KHÔNG XÓA ngay, giữ backup
                    → Xóa khi confirm v2.0 chạy ổn định
```

---

## SERVER.JS CODE DECOMPOSITION — Tách server.js 1066 dòng

### Hiện trạng server.js

```
Dòng 1-55     : Imports, globals, curlImpersonate() helper
Dòng 56-263   : Helper functions (extractFileInfo, extractDownloadLink, checkRapidgatorLink, etc.)
Dòng 265-395  : Auth routes (/api/auth/cookie, /api/auth/status, /api/auth/premium)
Dòng 397-614  : Link routes (/api/inspect, /api/getlink)
Dòng 616-755  : Proxy download (/dl/:filename, /api/proxy-download)
Dòng 757-1054 : Cloud download (/api/cloud/start, progress, control, list + helpers)
Dòng 1056-1066: Server start
```

### Shared state (in-memory) — cần module riêng

```javascript
// Các biến global trong server.js hiện tại:
let cfClearance = '';                    // cf_clearance cookie
const activeDownloads = new Map();       // proxy download tracking
const downloadMap = new Map();           // filename → directUrl mapping
let premiumCache = { ... };              // premium status cache
const fileSizeCache = new Map();         // url → { size, cachedAt }
const cloudSessions = new Map();         // cloud download sessions
const downloadQueue = [];                // cloud download queue
let activeCloudDownloads = 0;            // concurrent download count
```

**Giải pháp:** Tạo `src/shared/state.js` — singleton module export tất cả shared state:

```javascript
// src/shared/state.js
module.exports = {
  cfClearance: '',
  setCfClearance(val) { this.cfClearance = val; },
  getCfClearance() { return this.cfClearance; },

  downloadMap: new Map(),          // filename → directUrl
  fileSizeCache: new Map(),        // url → { size, cachedAt }
  premiumCache: { premium: false, daysLeft: null, expiry: null, plan: null, checkedAt: 0 },

  // Cloud download state
  cloudSessions: new Map(),
  downloadQueue: [],
  activeCloudDownloads: 0,
  MAX_CONCURRENT: parseInt(process.env.MAX_CONCURRENT_DL || '3', 10),
};
```

### Tách helper functions — `src/shared/helpers.js`

```javascript
// Chuyển từ server.js (dòng 36-263):
module.exports = {
  formatBytesServer,          // format bytes → human readable
  curlImpersonate,            // execFile-based curl (50MB maxBuffer) — KHÁC với provider curlClient
  buildCookieString,          // cf_clearance cookie string
  extractFileInfo,            // parse HTML for filename + size
  extractDownloadLink,        // parse HTML for download URLs
  checkRapidgatorLink,        // HEAD request validate link alive
};

// NOTE: curlImpersonate ở đây dùng execFile + maxBuffer
// KHÁC với src/provider/http/curlClient.js dùng spawn + cookie-jar
// Cả 2 CẦN PHẢI GIỮA RIÊNG - use case khác nhau
```

### Code mapping: server.js → route modules

```
server.js dòng 265-282  → src/auth/authRoutes.js    (cookie route — giữ hoặc bỏ nếu auth mới thay thế)
server.js dòng 284-395  → src/routes/links.js       (premium check → di chuyển vào provider/pool logic)
server.js dòng 397-614  → src/routes/links.js       (inspect + getlink → thêm quota + usage_log)
server.js dòng 616-755  → src/routes/downloads.js   (proxy download)
server.js dòng 757-1054 → src/routes/downloads.js   (cloud download + SSE + control)
```

### Route nào GIỮ, nào BỎ, nào ĐỔI

```
POST /api/auth/cookie       → BỎ (auth mới thay thế)
GET  /api/auth/status       → BỎ (GET /api/auth/me thay thế)
GET  /api/auth/premium      → ĐỔI thành /api/provider/accounts/:id/check
                               (logic check mblservices.org giữ nguyên)
POST /api/inspect            → ĐỔI thành POST /api/links/inspect [adminOnly]
POST /api/getlink            → ĐỔI thành POST /api/links/generate [authRequired + quota]
GET  /dl/:filename           → GIỮ [premiumOnly thêm auth]
GET  /api/proxy-download     → BỎ (/dl/:filename đã thay thế)
POST /api/cloud/start        → GIỮ
```

---

## FRONTEND — Redesigned UI

### Kiến trúc UI: 2 giao diện riêng biệt

```
1. PUBLIC SITE (public/):
   - Landing page: Get Link ngay không cần login
   - Status page: Host status chi tiết
   - Login/Register modal: popup khi bấm Login hoặc cần premium features

2. ADMIN DASHBOARD (admin/):
   - Layout: Sidebar trái + Content phải
   - Chỉ admin mới truy cập được (redirect nếu không phải admin)
```

### JWT Flow (app.js)

```
accessToken  → JS variable trong memory (KHÔNG localStorage — XSS safe)
refreshToken → httpOnly cookie 'rpdl_refresh' (JS không truy cập được)

Startup:
  1. Gọi POST /api/auth/refresh (cookie tự gửi)
  2. Nếu OK → lưu accessToken, update UI (hiện user pill, history, premium badge)
  3. Nếu fail → giữ guest mode (vẫn dùng được Get Link)

Guest mode:
  - Không cần login, vẫn generate được links
  - Server track bằng IP (daily_quota cho guest)
  - Anti-IP-spoofing (chống fake IP):
    1. Fingerprint: IP + User-Agent + Accept-Language → hash composite key
    2. Rate limit: express-rate-limit 10 req/min cho /api/links (guest)
    3. CAPTCHA trigger: sau link thứ 2 trong ngày, yêu cầu giải CAPTCHA đơn giản
    4. X-Forwarded-For validation: chỉ trust proxy nếu có TRUST_PROXY=true
    5. Cookie fallback: set httpOnly cookie 'rpdl_guest_id' (uuid) backup tracking
  - Khi bấm Proxy/Cloud → hiện toast "Login required" hoặc mở login modal

Auto-refresh:
  setInterval(refreshToken, 14 * 60 * 1000)  // 14 phút (token sống 15m)

Mọi API call (khi đã login):
  headers: { 'Authorization': `Bearer ${accessToken}` }

Interceptor:
  Nếu response 401 → gọi /api/auth/refresh
    → Nếu OK → retry request với token mới
    → Nếu fail → revert về guest mode
```

---

### Page 1: Landing / Get Link (public/index.html)

**Mô tả:** Trang chính, guest vào thấy ngay — KHÔNG cần login để dùng.

**Header:**
```
⚡ RapidDL       ● 2 Online ▾         [Login]
                   │                     │
                   │ (click → dropdown)  └─ mở login modal
                   └─ Host Status Panel:
                      ┌─────────────────────────────────┐
                      │ HOST STATUS     Updated 2m ago  │
                      ├─────────────────────────────────┤
                      │ ● rapidgator.net                │
                      │   Premium · No speed limit      │
                      │   ▓▓▓▓░░░░  7.2/20 GB          │
                      │                        [Online] │
                      ├─────────────────────────────────┤
                      │ ● rg.to                         │
                      │   Mirror · Bandwidth limited    │
                      │   ▓▓▓▓▓▓░░  15.6/20 GB         │
                      │                       [Limited] │
                      ├─────────────────────────────────┤
                      │     View all hosts →            │
                      └─────────────────────────────────┘
```

**Khi đã login — header thay đổi:**
```
⚡ RapidDL     ● 2 Online ▾   ⭐ 8d left ↻   👤 admin [Admin] ▾
                                                  ├─ 👤 Profile
                                                   ├─ 🔑 API Key
                                                   ├─ 🔒 Change Password
                                                   ├─ ─────────────
                                                   └─ 🚪 Logout (màu đỏ)
```

**Logout flow (landing page):**
- Click user pill → dropdown → 🚪 Logout
- Xóa token → revert về guest mode
- Hiện lại Login button, ẩn user pill / premium pill / history

**Hosts bar (bên dưới header):**
```
HOSTS   [● rapidgator.net 7.2/20 GB]   [● rg.to Limited]
```

**Link Input Card:**
```
┌─────────────────────────────────────────────────┐
│ 🔗 Rapidgator Links                             │
│ Paste one or more Rapidgator links, one per line│
│ ┌─────────────────────────────────────────┐     │
│ │ https://rapidgator.net/file/abc123/...  │     │
│ │ https://rapidgator.net/file/def456/...  │     │
│ └─────────────────────────────────────────┘     │
│ [⚡ Generate Links]  [🔍 Inspect]*              │
│                       *admin only               │
└─────────────────────────────────────────────────┘
```

**Result Cards:**
```
┌─────────────────────────────────────────────────┐
│ 📄 example-file-v2.1.zip                        │
│    ✓ Generated · 📦 245.8 MB                    │
│                                                  │
│ [⬇ Direct Download]  [📥 Proxy]  [☁ Cloud]     │
│                        └─ premium only (toast)   │
│ 🔗 https://rapidgator.net/file/abc123/...       │
└─────────────────────────────────────────────────┘
```

**History (hiện khi đã login):**
```
┌─────────────────────────────────────────────────┐
│ 📋 Download History  [1]           [Clear]      │
│ ─────────────────────────────────────────────── │
│ kam24072906.mp4  312.53 MB   3/27/2026, 12:30   │
└─────────────────────────────────────────────────┘
```

---

### Page 2: Host Status (public/status.html)

**Mô tả:** Trang /status riêng biệt, ai cũng xem được.

**Summary Cards:**
```
[● 3 Online]  [● 1 Limited]  [● 1 Offline]  [99.8% Uptime 30d]
```

**Host Details Table:**
```
┌──────────────┬─────────┬──────────┬──────────┬──────────┬──────────────────┬───────────┐
│ Server       │ Status  │ Premium  │ Free     │ No Acct  │ Link Limit       │ Daily Use │
│              │         │ Limit    │ Limit    │          │ (Free/Guest)     │           │
├──────────────┼─────────┼──────────┼──────────┼──────────┼──────────────────┼───────────┤
│ rapidgator   │ Online  │Unlimited │ 20 GB/d  │ 5 GB/d   │ 3 links/day      │ 7.2/20   │
│ rg.to        │ Limited │Unlimited │ 20 GB/d  │ 5 GB/d   │ 3 links/day      │ 15.6/20  │
│ uploaded.net │ Online  │Unlimited │ 10 GB/d  │ Blocked  │ 2 links/day      │ 1.2/10   │
│ nitroflare   │ Maint.  │ —        │ —        │ —        │ —                │ N/A      │
│ turbobit     │ Offline │ N/A      │ N/A      │ N/A      │ N/A              │ N/A      │
└──────────────┴─────────┴──────────┴──────────┴──────────┴──────────────────┴───────────┘
```

**Info Cards:**
```
┌─ ⭐ Premium Users ──┐  ┌─ 👤 Free Users ──┐
│ Unlimited bandwidth │  │ Daily limit/host │
│ No speed cap        │  │ ~1-2 MB/s speed  │
│ Unlimited links     │  │ 3 links/day      │
│ Proxy & Cloud DL    │  │ Direct only      │
│ Full history        │  │ 7-day history    │
└─────────────────────┘  └──────────────────┘
┌─ 🚫 No Account ────┐  ┌─ 📊 30-Day Uptime ┐
│ 5 GB/day            │  │ ▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓ │
│ ~500 KB/s           │  │ 30 days ago  Today│
│ 3 links/day         │  │                   │
│ No history          │  │                   │
└─────────────────────┘  └───────────────────┘
```

---

### Page 3: Admin Dashboard (public/dashboard.html → /dashboard)

**Mô tả:** Giao diện admin riêng biệt, sidebar bên trái. **Phải login (role=admin) mới vào được** — redirect về landing nếu chưa login hoặc không phải admin.


**Sidebar:**
```
┌─────────────────────────┐
│ ⚡ RapidDL               │
│ ───────────────────────  │
│ MAIN                     │
│  ⚡ Get Links            │
│  📥 Downloads  [2]       │
│                          │
│ ADMIN                    │
│  📊 Dashboard  ←         │
│  👥 Users      [1]       │
│  🏭 Accounts             │
│  📡 Processes  [5]       │
│  📋 Logs                 │
│  ⚙️ Settings             │
│                          │
│ ───────────────────────  │
│ [A] admin  Administrator │
│                     [→]  │  ← Logout icon button (cùng hàng)
└─────────────────────────┘
```

**Sidebar user row layout:**
```
[Avatar] [username + role] [→ Logout icon]
```
- Avatar: gradient background, chữ cái đầu
- Logout: icon button 32×32px, border, hover → đỏ
- Click logout → redirect về landing.html
- Responsive (≤900px): sidebar thu gọn 60px, ẩn text/badge, chỉ icon

**Dashboard Page:**
```
┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐
│ 👥 42   │ │ 📊 156  │ │ 📥 2/3  │ │ 🏭 5    │
│ Users   │ │ Today   │ │ Cloud   │ │ Pool    │
│ 3a 12p  │ │ T:4,892 │ │ Act/Max │ │ 3ok 2ex │
└─────────┘ └─────────┘ └─────────┘ └─────────┘

┌── Recent Activity ──┐  ┌── Provider Pool ──────┐
│ ● john generated .. │  │ Account  Status Expiry│
│ ● sarah cloud DL .. │  │ *9ioff  Active  Apr11│
│ ● newuser register  │  │  acc_x  Active  Apr12│
│ ● pool monitor 3/2  │  │  acc_o  Expired Mar28│
│ ● spammer99 banned  │  └────────────────────  │
└─────────────────────┘
```

**Users Page:**
```
[🔍 Search users...]  [+ Add User]
┌────────┬────────────┬────────┬─────┬────────┬──────────┬─────────┐
│ User   │ Email      │ Role   │Quota│ Status │ Last     │ Actions │
│ admin  │ admin@..   │ Admin  │ ∞   │ Active │ Just now │ [Edit]  │
│ sarah  │ sarah@..   │Premium │ ∞   │ Active │ 2h ago   │ [E][B]  │
│ john   │ john@..    │ Free   │ 2/3 │ Active │ 5h ago   │ [E][B]  │
│spam99  │ spam@..    │ Free   │ 3/3 │ Banned │ 3d ago   │ [U][D]  │
└────────┴────────────┴────────┴─────┴────────┴──────────┴─────────┘
```

**Accounts Page (Provider):**
```
[⚡ Auto Register]  [🔄 Health Check All]

SSE Log Box (monospace, dark bg, color-coded):
  START      Starting auto-register for acc_x7k2m9
  EMAIL      Generated: x7k2m9_edu@gmail.com
  CAPTCHA    Solving: "What color is the sky?"
  ANSWER     Answer: "blue"
  REGISTERED Account created ✓
  ACTIVATED  Email activated ✓
  PREMIUM    Premium trial activated ✓
  DONE       Complete! username: acc_x7k2m9

Color codes:
  START/EMAIL:                #94a3b8 (slate)
  CAPTCHA/ANSWER:             #f59e0b (amber)
  REGISTERED/ACTIVATED/LOGIN: #22c55e (green)
  PREMIUM/DONE:               #a78bfa (violet)
  ERROR:                      #ef4444 (red)

Provider accounts table:
  columns: ● | username | email | premium | expiry | last check | actions
  actions: [Set Active] [Check] [Del]
  Active row: border-left 3px solid #7c3aed
```

**Processes Page (Real-time Download Monitor):**
```
Admin có toàn quyền xem và quản lý TẤT CẢ downloads (guest, free, premium).

Summary bar:
  [📡 12 Active]  [⏸ 2 Paused]  [✓ 48 Completed]  [↓ 2.4 GB/s Total]

Filter/Search:
  [🔍 Search...]  [All ▾]  [Status: Active ▾]  [Role: All ▾]

Real-time process table (SSE auto-update):
┌──────┬────────────┬───────────────────────┬──────┬──────────┬─────────┬────────┬──────────┐
│ User │ Role       │ File                  │ Size │ Progress │ Speed   │ Status │ Actions  │
├──────┼────────────┼───────────────────────┼──────┼──────────┼─────────┼────────┼──────────┤
│john  │ Free       │ movie-2024.mkv        │2.1GB │ ████░░ 65% │ 2.1MB/s│Active  │[⏸][✗][🗑]│
│guest │ Guest(IP)  │ software-v3.zip       │450MB │ ██░░░░ 32%│  800KB/s│Active  │[⏸][✗][🗑]│
│sarah │ Premium    │ premium-pack.rar      │4.2GB │ █████░ 89%│ 5.4MB/s│Active  │[⏸][✗][🗑]│
│john  │ Free       │ old-file.zip          │200MB │ ██████ 100%│    0  │Done    │[↻][🗑]   │
│guest │ Guest(IP)  │ blocked.exe           │ 50MB │ ░░░░░░  0%│    0  │Paused  │[▶][✗][🗑]│
└──────┴────────────┴───────────────────────┴──────┴──────────┴─────────┴────────┴──────────┘

Admin actions (mọi quyền):
  [⏸] Pause    — tạm dừng download của bất kỳ user
  [▶] Resume   — tiếp tục download đã pause
  [✗] Cancel   — hủy download, xóa partial file
  [🗑] Delete   — xóa file đã tải xong khỏi server
  [↻] Re-download — tải lại file
  [⚡] Priority — đặt ưu tiên cao/thấp cho download

Batch actions:
  [☐ Select All]  [⏸ Pause Selected]  [✗ Cancel Selected]  [🗑 Delete Selected]

SSE real-time:
  - Progress bars animate mỗi 1s
  - Speed + ETA update realtime
  - Toast notification khi download complete/error
  - Badge count cập nhật trên sidebar "Processes [12]"
```

**Settings Page:**
```
┌─ Free Daily Limit ── ┐  ┌─ Premium Daily Limit ┐
│ [3]                  │  │ [0] (0=unlimited)    │
├─ Guest Daily Limit ──┤  ├─ Max Concurrent DL ──┤
│ [3]                  │  │ [3]                  │
├─ Pool Min Active ────┤  ├─ Auto-Refresh (min) ─┤
│ [2]                  │  │ [5]                  │
├─ Supported Hosts ────────────────────────────── ┤
│ [rapidgator.net, rg.to                        ] │
└──────────────────────────────────────────────── ┘
[💾 Save Settings]  [↻ Reset Defaults]
```

**Logs Page:**
```
[🔄 Refresh]  [📥 Export]
┌─────────────────────────────────────────────────────────────┐
│ [01:25:36] INFO  » LINKS      ✓ Generated for john_doe     │
│ [01:24:12] INFO  » AUTH       ✓ Login: sarah_pro           │
│ [01:22:00] INFO  » CRON       ✓ Pool monitor: 3/2 active   │
│ [01:15:44] WARN  » POOL       ⚠️ Account #4 expires in 2d │
│ [00:00:01] INFO  » CRON       ✓ Daily quota reset          │
└─────────────────────────────────────────────────────────────┘
```

---

### Login/Register Modal (popup từ landing page)

**Trigger:** Bấm nút Login ở header, hoặc bấm premium features.
**Title:** "Welcome to RapidDL"

```
┌──────────────────────────────────────────┐
│ 🔒 Welcome to RapidDL           ×       │
│ ──────────────────────────────────────── │
│    [ Login ]  [ Register ]  ← tabs      │
│                                          │
│    USERNAME                              │
│    ┌──────────────────────────────┐      │
│    │ Enter username               │      │
│    └──────────────────────────────┘      │
│    EMAIL (register only)                 │
│    ┌──────────────────────────────┐      │
│    │ your@email.com               │      │
│    └──────────────────────────────┘      │
│    PASSWORD                              │
│    ┌──────────────────────────────┐      │
│    │ Enter password               │      │
│    └──────────────────────────────┘      │
│                                          │
│         [ 🔓 Login / Register ]          │
│                                          │
│  Don't have an account? Register here    │
└──────────────────────────────────────────┘
```

---

### style.css Design Tokens

```css
:root {
  --bg: #0a0a0f;           /* Dark background */
  --sf: rgba(18,18,30,.7); /* Card surface */
  --sf2: #12121e;          /* Input/modal bg */
  --bd: rgba(255,255,255,.06);  /* Border */
  --tx: #e8e8ed;           /* Primary text */
  --tx2: #8b8b9e;          /* Secondary text */
  --tx3: #5a5a6e;          /* Muted text */
  --ac: #7c3aed;           /* Accent primary */
  --ac2: #a78bfa;          /* Accent light */
  --acg: linear-gradient(135deg, #6366f1, #8b5cf6, #a855f7);
  --green: #22c55e;
  --amber: #f59e0b;
  --red: #ef4444;
}

Fonts: Sora (UI), JetBrains Mono (code/monospace)
Logo: Lightning bolt SVG, color #facc15 (yellow) with glow

Key styles:
  - Cards: backdrop-filter blur, 1px border, border-radius 14-16px
  - Modal: backdrop-filter blur(8px), bg rgba(0,0,0,0.65)
  - Buttons: gradient #6366f1→#a855f7, box-shadow glow
  - Role badges: inline-flex, rounded-full
      Admin = rgba(124,58,237,.1) / #a78bfa
      Premium = rgba(245,158,11,.1) / #f59e0b
      Free = rgba(100,116,139,.1) / #94a3b8
  - Status badges: Online=#22c55e, Limited=#f59e0b, Offline=#ef4444, Maintenance=#64748b
  - Log box: bg #0a0a12, monospace, color-coded stages
  - Host status panel: absolute dropdown, animated
  - Sidebar (admin): fixed left, 240px, dark bg #0e0e16
  - Responsive: sidebar collapses to 60px icon-only on mobile
```

### Mockup Files (demo/)

```
Các file mockup đã tạo để preview:
  demo/landing.html   — Landing page (Guest/Free/Premium view)
  demo/status.html    — Host status page
  demo/dashboard.html — Admin dashboard với sidebar
```�─┐      │
│    │ 👤 Username                  │      │
│    └──────────────────────────────┘      │
│    ┌──────────────────────────────┐      │
│    │ 🔒 Password                  │      │
│    └──────────────────────────────┘      │
│    ┌──────────────────────────────┐      │
│    │ 📧 Email (register only)    │      │
│    └──────────────────────────────┘      │
│                                          │
│         [ 🔓 Login / Register ]          │
└──────────────────────────────────────────┘
```

**Header** (sau login)
```
⚡ RapidDL   [● Ready]  [⭐ Premium 6d ↻]   [2/3 links]   👤 admin ▾
                                              ↑ quota         ├─ Profile
                                              (free only)     ├─ API Key
                                                              ├─ Change Password
                                                              └─ Logout
```

**Tab Navigation**
```
Free/Premium:   [ ⚡ Links ]  [ 📥 Downloads ]
Admin:          [ ⚡ Links ]  [ 📥 Downloads ]  [ 🏭 Provider ]  [ ⚙️ Admin ]
```

**Tab Links** (all users)
```
- Quota bar (free only): "2/3 links used today" gradient progress bar
- Textarea paste links
- [⚡ Generate Links]  [🔍 Inspect]
- Download Results cards (giữ nguyên UI hiện tại)
- Proxy/Cloud buttons ẩn cho free user
```

**Tab Downloads** (premium/admin)
```
- Active downloads: SSE real-time progress bars
- Speed, ETA, percentage
- [⏸ Pause] [▶ Resume] [✗ Cancel] buttons
- Completed history table
```

**Tab Provider** (admin only)
```
- Stats: "3 active · 2 expired · Active: abc123"
- [⚡ Auto Register]  [🔄 Health Check All]
- SSE Log box (monospace, dark bg, color-coded by stage):
    START/EMAIL:                #94a3b8 (slate)
    CAPTCHA/ANSWER:             #f59e0b (amber)
    REGISTERED/ACTIVATED/LOGIN: #22c55e (green)
    PREMIUM/DONE:               #a78bfa (violet)
    ERROR:                      #ef4444 (red)
- Provider accounts table:
    columns: ● | username | email | premium | expiry | # links | actions
    actions: [Set Active] [Check] [Activate] [Delete]
    Active row: highlight border left #7c3aed
```

**Tab Admin** (admin only)
```
- Stats cards: [👥 42 Users] [📊 156 Links Today] [📥 2/3 DL's] [🏭 5 Pool]
- Users table:
    columns: username | email | role badge | quota | status | last login | actions
    actions dropdown: Edit, Ban/Unban, Set Role, Reset Password, View History, Delete
    role badges: Admin=#7c3aed, Premium=#f59e0b, Free=#64748b
    status badges: Active=#22c55e, Banned=#ef4444
- Settings panel:
    free_daily_limit [3] | premium_daily_limit [0] | max_concurrent_dl [3]
    supported_hosts [textarea]
    [💾 Save Settings]
- Logs viewer: readonly textarea, [🔄 Refresh] button, scrolls to bottom
```

### style.css additions

```
- Modal: backdrop-filter blur(8px), bg rgba(0,0,0,0.7)
- Tabs: border-bottom 2px solid transparent, active = #7c3aed
- Quota bar: gradient #7c3aed → #a78bfa, height 6px, rounded
- Role badges: inline-flex, padded, rounded-full, colored
- Status badges: same
- Log box: bg #0d0d14, border #2a2a3a, font-family monospace, 13px, max-h 200px overflow-y
- .log-line: display flex, gap 12px, padding 2px 0
- .log-stage: min-width 90px, font-weight 600
- Provider active row: border-left 3px solid #7c3aed
- Account table: existing table style, hover highlight
- Settings form: existing input styles
- User dropdown menu: absolute positioned, bg #1a1a24, border, shadow
- Force password change banner: bg warning, full width top
- Responsive: mobile tabs stack, table horizontal scroll
```

---

## PACKAGE.JSON

```json
{
  "name": "rapiddl",
  "version": "2.0.0",
  "description": "Production Rapidgator get-link service with auth & admin",
  "main": "server.js",
  "scripts": {
    "start": "node server.js",
    "dev": "node --watch server.js"
  },
  "dependencies": {
    "bcrypt": "^5.1.1",
    "better-sqlite3": "^11.7.0",
    "cheerio": "^1.0.0",
    "cookie-parser": "^1.4.7",
    "cors": "^2.8.5",
    "dotenv": "^16.4.7",
    "express": "^4.21.2",
    "express-rate-limit": "^7.5.0",
    "helmet": "^8.0.0",
    "jsonwebtoken": "^9.0.2",
    "node-cron": "^3.0.3",
    "uuid": "^11.0.5",
    "winston": "^3.17.0"
  },
  "engines": {
    "node": ">=18.0.0"
  }
}
```

---

## .ENV

```env
# ─── Server ──────────────────────────────────
PORT=3000
NODE_ENV=production

# ─── JWT ─────────────────────────────────────
JWT_SECRET=change-this-to-random-256bit-string
JWT_ACCESS_EXPIRES=15m
JWT_REFRESH_EXPIRES=7d

# ─── Admin Default ───────────────────────────
ADMIN_USERNAME=admin
ADMIN_PASSWORD=admin123
ADMIN_EMAIL=admin@rapiddl.local

# ─── Provider (Mobilism credentials for link generation) ──
PROVIDER_USERNAME=9ioffz73c5bt
PROVIDER_PASSWORD=mobilism0000

# ─── curl-impersonate ────────────────────────
CURLIMPERSONATE_PATH=C:\Users\jacke\.cuimp\binaries\bin\curl-impersonate.exe

# ─── AI CAPTCHA Solver ──────────────────────
AI_BASE_URL=http://34.121.86.120:8317/v1
AI_API_KEY=sk-cliproxy-123456
AI_MODEL=claude-sonnet-4-6

# ─── Gmailnator (temp email) ────────────────
RAPIDAPI_KEY=0999d73f2cmshc639d13ebf0ee2ap1221ccjsn024c4997d4c4

# ─── Paths ───────────────────────────────────
COOKIE_FILE=./cookies/provider_session.txt
DB_PATH=./data/rapiddl.db
LOG_DIR=./logs
DOWNLOAD_DIR=./downloads
```

---

## .GITIGNORE

```
node_modules/
.env
*.db
cookies/
logs/
downloads/
downloads_bk/
*.pb
*.rar
```

---

## EXECUTION PHASES

### Phase 1 – Foundation ⏱️ ~45m
```
- [ ] package.json (merge cả 2 project) + npm install
- [ ] .env (merge cả 2 .env) + .gitignore
- [ ] Tạo toàn bộ folder structure (src/auth, src/provider, src/routes, src/db, src/shared, src/utils, data/, cookies/, logs/, downloads/)
- [ ] src/db/schema.sql (7 tables + indexes)
- [ ] src/db/database.js (initDatabase: create tables, seed admin)
- [ ] src/utils/logger.js (Winston + logStep — merge từ mobilism/src/utils/logger.js)
- [ ] src/utils/delay.js (copy từ mobilism/src/utils/delay.js)
- [ ] src/utils/scheduler.js (3 cron jobs)
- [ ] src/shared/state.js (extract shared state từ server.js: downloadMap, cloudSessions, fileSizeCache...)
- [ ] src/shared/helpers.js (extract helpers từ server.js: curlImpersonate, extractFileInfo, checkRapidgatorLink...)
- [ ] server.js skeleton (middleware + health + startup order)
- [ ] Verify: node server.js → starts, DB created, admin seeded, /health OK
```

### Phase 2 – Auth System ⏱️ ~1.5h
```
- [ ] src/auth/jwt.js (sign/verify access+refresh)
- [ ] src/auth/middleware.js (authRequired, adminOnly, premiumOnly, apiKeyAuth, checkBanned)
- [ ] src/auth/authRoutes.js (register, login, refresh, logout, me, update profile)
- [ ] httpOnly cookie cho refresh token
- [ ] force_pw_change logic
- [ ] Mount /api/auth trong server.js
- [ ] Verify: curl register → login → me → refresh → logout
```

### Phase 3 – Provider Migration + Pool ⏱️ ~1.5h
```
- [ ] Copy mobilism/src/ → src/provider/ (fix ALL import paths)
- [ ] captchaSolver.js: migrate openai → fetch() native
- [ ] curlClient.js: CURL_IMPERSONATE_BIN → CURLIMPERSONATE_PATH
- [ ] autoRegisterFlow.js: thêm onStep + INSERT provider_accounts
- [ ] Thay console.log → logStep(), xóa box logs ╔══╗
- [ ] src/provider/pool/accountPool.js
- [ ] src/provider/pool/poolMonitor.js
- [ ] src/routes/provider.js (CRUD + SSE stream)
- [ ] Mount /api/provider trong server.js
- [ ] Verify: list accounts, SSE stream auto-register
```

### Phase 4 – Links + Access Control ⏱️ ~1h
```
- [ ] src/routes/links.js (tách /api/getlink + /api/inspect từ server.js dòng 397-614)
- [ ] /api/links/inspect → adminOnly (không cho free/premium thấy raw HTML)
- [ ] Import helpers từ src/shared/helpers.js (curlImpersonate, extractFileInfo, extractDownloadLink, checkRapidgatorLink)
- [ ] Import state từ src/shared/state.js (downloadMap, fileSizeCache, premiumCache)
- [ ] Thay MOBILISM_USERNAME/PASSWORD → accountPool.getActiveAccount()
- [ ] Daily quota check với daily_quota table
- [ ] accountPool integration + auto-retry (max 2 accounts)
- [ ] usage_log INSERT + quota increment
- [ ] Link history (free: 7d/50 rows, premium: full/200 rows)
- [ ] Mount /api/links trong server.js
- [ ] Verify: free user = 429 sau 3 links, premium = unlimited
```

### Phase 5 – User Features ⏱️ ~30m
```
- [ ] src/routes/user.js (quota, api-key, regenerate)
- [ ] apiKeyAuth trong middleware.js (X-API-Key header lookup)
- [ ] Mount /api/user trong server.js
- [ ] Verify: API key tạo → dùng qua curl X-API-Key header → OK
```

### Phase 6 – Admin Dashboard API ⏱️ ~1.5h
```
- [ ] /api/admin/stats (users, provider, links, system)
- [ ] /api/admin/users CRUD (list, create, edit, delete)
- [ ] /api/admin/users/:id/ban (toggle)
- [ ] /api/admin/users/:id/role (auto-update daily_limit)
- [ ] /api/admin/users/:id/reset-password (force_pw_change=1)
- [ ] /api/admin/settings GET + PUT
- [ ] /api/admin/logs (tail file)
- [ ] /api/admin/downloads/history
- [ ] Mount /api/admin trong server.js
- [ ] Verify: all admin routes return correct data
```

### Phase 7 – Downloads ⏱️ ~1h
```
- [ ] src/routes/downloads.js (tách từ server.js dòng 616-1054)
- [ ] Cloud download: start, SSE progress, control (pause/resume/cancel)
- [ ] Proxy download: /dl/:filename stream
- [ ] Import state từ src/shared/state.js (downloadMap, fileSizeCache, cloudSessions, downloadQueue)
- [ ] Import helpers từ src/shared/helpers.js (curlImpersonate, buildCookieString)
- [ ] Mount /api/cloud + /dl trong server.js
- [ ] Verify: start → progress SSE → complete
```

### Phase 8 – Frontend UI ⏱️ ~3h
```
PUBLIC SITE (public/):
- [x] index.html (demo: landing.html): Landing page — Get Link UI ngay khi vào
      - Header: logo, host status dropdown, login/user pill
      - Hosts bar: chip status cho từng host
      - Link input card: textarea + Generate button
      - Result cards: filename, size, Direct/Proxy/Cloud
      - History section (hiện khi đã login)
      - Login/Register modal (popup)
      - User dropdown: Profile, API Key, Change Password, Logout
      - Logout flow: xóa token, revert guest mode
- [x] status.html: Host status page
      - Summary cards (online/limited/offline/uptime)
      - Host details table (premium/free/guest limits, daily usage)
      - Info cards (role comparison)
      - 30-day uptime bar
- [ ] app.js: JWT flow (migrate từ demo inline script)
- [ ] style.css: Dark theme (migrate từ demo inline style)

ADMIN DASHBOARD (admin/ — demo: dashboard.html):
- [x] Sidebar layout + 8 content pages (single-file, JS page switching)
      - Sidebar: Main (Get Links, Downloads) + Admin (Dashboard, Users, Accounts, Processes, Logs, Settings)
      - User row ở bottom: [Avatar] [name/role] [→ Logout icon]
      - Logout: redirect về landing.html
      - Responsive: sidebar thu gọn 60px (≤900px)
- [x] Dashboard page: Stats cards, Recent Activity, Provider Pool overview
- [x] Users page: Search, table CRUD, role badges, ban/edit/delete
- [x] Accounts page: Auto Register, SSE log box, provider accounts table
- [x] Processes page: Real-time download monitor, admin controls (Pause/Resume/Cancel/Delete)
- [x] Logs page: Server logs viewer, refresh, export
- [x] Settings page: Grid config (Free/Premium/Guest limits, pool, hosts)
- [x] Get Links page: Link to landing page (admin privileges)
- [x] Downloads page: Placeholder for active downloads
- [ ] admin.js: JWT flow, API calls (migrate từ demo inline script)
- [ ] admin.css: Styles (migrate từ demo inline style)
- [ ] Verify: full browser test all pages, all roles

MY ACCOUNT (public/myaccount.html — sidebar layout cho user):
- [ ] Sidebar: Get Links, Downloads | My Account, Billing, History
- [ ] My Account page: Profile card, Usage/Bandwidth card, Subscription status
- [ ] Billing page: Credits balance, Nạp credits (QR modal), VIP/Pro plans
- [ ] History page: Credit transactions + download history
- [ ] Change Password modal
- [ ] Toast notifications (không modal): file quá lớn, hết quota, hết credits
- [ ] Hash-based routing (#account, #billing, #history)

PAYMENT INTEGRATION (PayOS + VietinBank):
- [ ] QR payment modal: hiện QR code + bank info + countdown 15min
- [ ] Polling order status mỗi 3s
- [ ] Success toast: "+10 credits" + update balance
- [ ] Webhook handler (server-side): verify PayOS signature + cộng credits

ADMIN — CREDITS MANAGEMENT (thêm vào dashboard):
- [ ] Tab "Credits" trong admin → quản lý credits tất cả users
- [ ] Admin CRUD credits: thêm/sửa/xóa credits cho user
- [ ] Lịch sử credit transactions (admin view)
- [ ] Payment orders list (admin view)
- [ ] Subscription management (admin view)

CÒN LẠI (migration từ demo → production):
- [ ] Tách inline CSS → file riêng (style.css, admin.css)
- [ ] Tách inline JS → file riêng (app.js, admin.js)
- [ ] Kết nối fetch() → real API endpoints
- [ ] Thêm JWT auth interceptor
```

### Phase 8.5 – Payment & Credits Backend ⏱️ ~2h
```
- [ ] npm install @payos/node
- [ ] src/routes/payment.js
      - POST /api/payment/create-order (tạo PayOS payment link)
      - GET  /api/payment/order/:code (check status)
      - POST /api/payment/webhook (PayOS callback — verify signature, cộng credits)
      - GET  /api/payment/packages (danh sách gói)
      - GET  /api/payment/history (lịch sử nạp)
- [ ] src/routes/credits.js
      - GET  /api/credits/balance
      - GET  /api/credits/history
- [ ] Admin credits routes (thêm vào admin.js):
      - GET  /api/admin/credits (list all users credits)
      - POST /api/admin/credits/:userId (cộng/trừ credits — full audit log)
      - GET  /api/admin/payments (all payment orders)
      - GET  /api/admin/subscriptions (all subs)
      - PUT  /api/admin/subscriptions/:id (cancel/extend)
- [ ] Cập nhật links.js: check bandwidth + credits + subscription
- [ ] Scheduler: check subscription expiry daily → revert expired → role='free'
- [ ] Scheduler: reset bandwidth_used daily at 00:00
- [ ] .env: PAYOS_CLIENT_ID, PAYOS_API_KEY, PAYOS_CHECKSUM_KEY
- [ ] Verify: create order → QR → webhook → credits added
```

### Phase 9 – Production Hardening ⏱️ ~30m
```
- [ ] helmet() security headers
- [ ] cors() configuration
- [ ] Global rate limit: 100 req/15min
- [ ] Auth rate limit: 10 req/15min
- [ ] Global error handler middleware
- [ ] 404 handler
- [ ] Graceful shutdown SIGTERM/SIGINT (close DB, cleanup)
- [ ] .gitignore finalize
```

### Phase 10 – Test & Deploy ⏱️ ~30m
```
- [ ] Test: register → login → refresh → logout
- [ ] Test: free user 3 links → 429 on 4th
- [ ] Test: premium unlimited
- [ ] Test: credits topup → generate link → credits deducted
- [ ] Test: VIP/Pro subscription → unlimited links → bandwidth check
- [ ] Test: subscription expired → revert to free → toast notification
- [ ] Test: admin add/edit/remove credits for user
- [ ] Test: PayOS webhook → credits auto-added
- [ ] Test: guest 500MB limit → toast "đăng nhập"
- [ ] Test: free 1GB limit → toast "nâng cấp"
- [ ] Test: admin CRUD users
- [ ] Test: admin ban user → user gets 403
- [ ] Test: provider auto-register SSE
- [ ] Test: cloud download start → progress → complete
- [ ] Test: API key auth via X-API-Key header
- [ ] Browser test: all tabs, all roles
- [ ] Deploy: local first, PM2 config later
```

**Tổng estimated: ~11 giờ**

---

## DECISIONS LOG

| # | Quyết định | Lý do |
|---|------------|-------|
| 1 | Namespace: `provider` (không `account-factory`) | URL ngắn, dễ gõ |
| 2 | AI: `fetch()` native (bỏ `openai` package) | Bớt 36MB dep, Node 18 native |
| 3 | Quota: table `daily_quota` riêng | O(1) lookup, không scan usage_log |
| 4 | Auth: chỉ `refresh_tokens` table, không blacklist | Đơn giản, 15m window OK |
| 5 | Provider accounts: SQLite table, không JSON | Consistent, query dễ |
| 6 | API Key: có, prefix `rpdl_` | CLI/script access |
| 7 | Scheduler: node-cron 3 jobs | Auto quota reset, pool health |
| 8 | `force_pw_change`: có | Security cho seed admin + reset PW |
| 9 | Refresh token: httpOnly cookie | XSS safe |
| 10 | Access token: JS memory variable | XSS safe, refresh từ cookie |
| 11 | Free limit: **3 links/ngày** | User decision |
| 12 | Pool: trong `src/provider/pool/` | Domain thuộc provider |
| 13 | Bỏ activity_log table | Over-engineering cho v2.0 |
| 14 | Admin password: `admin123` | `force_pw_change=1` bắt đổi |
| 15 | Email verification: bỏ | Đơn giản hóa |
| 16 | Deploy: local trước | Test xong mới production |
| 17 | Guest mode: generate links không cần login | UX tốt hơn, giảm friction |
| 18 | Guest quota: track bằng IP | Không cần account cho basic usage |
| 19 | Admin dashboard: sidebar layout riêng | Tách biệt admin UI khỏi public UI |
| 20 | Status page: /status riêng biệt | Hiện host limits, usage, uptime |
| 21 | Logo SVG: màu vàng sấm sét #facc15 | Nổi bật trên dark theme |
| 22 | Logout dashboard: icon button cùng hàng user | Compact, không chiếm thêm hàng |
| 23 | Logout landing: trong user dropdown | UX chuẩn — dropdown menu |
| 24 | Processes page: badge count trên sidebar | Admin thấy ngay số downloads active |
| 25 | Sidebar go(): truyền event parameter | Fix bug implicit event global — page switching không đúng |
| 26 | Processes table: overflow-x card-level | Tránh thanh cuộn ngang browser-level |
| 27 | Demo trước, migrate sau | Prototype nhanh, validate UI trước khi tách file |
| 28 | Guest bandwidth: 500MB/ngày | Giới hạn thấp → khuyến khích đăng ký tài khoản |
| 29 | Free bandwidth: 1GB/ngày | Khuyến khích nạp credits hoặc mua gói |
| 30 | Credits: 10k VND = 10 credits, 3cr/link | Đơn giản, dễ hiểu |
| 31 | Thanh toán: PayOS + VietinBank | QR chuyển khoản, webhook tự động, 0đ phí |
| 32 | VIP 79k, Pro 99k/tháng | 2 tier subscription rõ ràng |
| 33 | Toast thay modal cho upgrade prompt | Không chặn UI, UX nhẹ nhàng |
| 34 | Hết hạn sub → revert Free + toast | User biết để renew, không dùng được premium features |
| 35 | Admin full CRUD credits | Refund, bonus, fix lỗi nạp tiền |
| 36 | MyAccount page riêng cho user | Tách biệt khỏi admin dashboard |
| 37 | PayOS webhook verify signature | Bảo mật — chống giả mạo thanh toán |
