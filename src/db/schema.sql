-- RapidDL v2.0 — Database Schema
-- 11 tables + indexes + default settings

-- ─── Users ──────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  username               TEXT UNIQUE NOT NULL,
  email                  TEXT UNIQUE NOT NULL,
  password               TEXT NOT NULL,              -- bcrypt hash
  role                   TEXT DEFAULT 'free',        -- 'admin', 'vip', 'pro', 'free'
  bandwidth_used         INTEGER DEFAULT 0,          -- bytes used today (reset daily)
  bandwidth_limit        INTEGER DEFAULT 1073741824, -- 1GB default (free)
  status                 TEXT DEFAULT 'active',      -- 'active', 'banned'
  daily_limit            INTEGER DEFAULT 3,          -- 0 = unlimited
  force_pw_change        INTEGER DEFAULT 0,          -- 1 = buộc đổi pass lần đầu login
  email_verified         INTEGER DEFAULT 0,          -- 1 = email verified (B2)
  email_verify_token     TEXT,                       -- token for email verification (B2)
  email_verify_expires   DATETIME,                   -- token expiry (B2)
  password_reset_token   TEXT,                       -- token for forgot password (B1)
  password_reset_expires DATETIME,                   -- token expiry (B1)
  created_at             DATETIME DEFAULT CURRENT_TIMESTAMP,
  last_login             DATETIME,
  updated_at             DATETIME DEFAULT CURRENT_TIMESTAMP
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

-- ─── Cloud Files ────────────────────────────
-- Completed cloud downloads. Persisted so users can list, stream, rename and
-- delete saved files after the in-memory session is gone (5 min) or the server
-- restarts. `stored_name` is the actual file name in DOWNLOAD_DIR; `filename`
-- is the user-facing name and can be changed without touching the disk file.
CREATE TABLE IF NOT EXISTS cloud_files (
  id          TEXT PRIMARY KEY,              -- cloud session UUID
  user_id     INTEGER NOT NULL,
  filename    TEXT NOT NULL,                 -- display / download name
  stored_name TEXT NOT NULL,                 -- actual file name in DOWNLOAD_DIR
  file_size   INTEGER DEFAULT 0,
  source_url  TEXT,
  history_id  INTEGER,                       -- usage_log row required for this file to appear on Home
  created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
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
  price       INTEGER NOT NULL,            -- 59000 hoặc 129000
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
-- NOTE: credits_bandwidth = 0 (unlimited) because credits-role users are gated
-- by per-GB credit balance, not bandwidth. Concurrent download limit is read
-- from MAX_CONCURRENT_DL env var (see shared/state.js), not from this table.
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('free_daily_limit',    '5'),
  ('guest_daily_limit',   '2'),
  ('premium_daily_limit', '0'),
  ('supported_hosts',     'rapidgator.net,rg.to'),
  ('pool_min_active',     '2'),
  ('guest_bandwidth',     '524288000'),
  ('free_bandwidth',      '1610612736'),
  ('credits_bandwidth',   '0'),
  ('vip_bandwidth',       '21474836480'),
  ('pro_bandwidth',       '53687091200'),
  ('credits_per_link',    '3'),
  ('credits_price',       '1000'),
  ('vip_price',           '59000'),
  ('pro_price',           '129000'),
  ('payos_bank',          'vietinbank');

-- ─── Blacklist ──────────────────────────────
-- IP, Subnet (CIDR), and User-Agent blocking.
-- Replaces the legacy comma-separated ip_blacklist setting.
CREATE TABLE IF NOT EXISTS blacklist (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  type        TEXT NOT NULL,                -- 'ip', 'subnet', 'ua' (user-agent)
  value       TEXT NOT NULL UNIQUE,         -- '1.2.3.4', '10.0.0.0/24', 'python-requests'
  reason      TEXT DEFAULT '',              -- lý do ban
  source      TEXT DEFAULT 'manual',        -- 'manual' | 'auto' | 'legacy'
  hits        INTEGER DEFAULT 0,           -- số lần bị chặn
  admin_id    INTEGER,                      -- admin nào thêm (null nếu auto)
  expires_at  DATETIME,                     -- null = permanent
  created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (admin_id) REFERENCES users(id)
);

-- ─── Indexes ────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_usage_user_date ON usage_log(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_quota_lookup ON daily_quota(user_id, date);
CREATE INDEX IF NOT EXISTS idx_refresh_token ON refresh_tokens(token);
CREATE INDEX IF NOT EXISTS idx_provider_active ON provider_accounts(is_active, premium);
CREATE INDEX IF NOT EXISTS idx_apikey_key ON api_keys(key);
CREATE INDEX IF NOT EXISTS idx_cloud_files_user ON cloud_files(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_payment_order ON payment_orders(order_code);
CREATE INDEX IF NOT EXISTS idx_payment_user ON payment_orders(user_id);
CREATE INDEX IF NOT EXISTS idx_credit_tx_user ON credit_transactions(user_id);
CREATE INDEX IF NOT EXISTS idx_sub_user ON subscriptions(user_id, status);
CREATE INDEX IF NOT EXISTS idx_blacklist_type ON blacklist(type);
CREATE INDEX IF NOT EXISTS idx_blacklist_value ON blacklist(value);
