/**
 * @module database
 * @description SQLite database initialization with better-sqlite3.
 * Creates all tables from schema.sql and seeds admin user on first boot.
 */

const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');
const { resolveDbPath } = require('../shared/paths');

const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

let db = null;

/**
 * The resolved absolute path of the SQLite database currently in use.
 * @returns {string}
 */
function getDbPath() {
  return resolveDbPath();
}

/**
 * Initialize the database: create file, run schema, seed admin.
 * @returns {import('better-sqlite3').Database}
 */
function initDatabase() {
  const dbPath = resolveDbPath();

  // Ensure data directory exists
  const dataDir = path.dirname(dbPath);
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  // Open database (creates file if not exists)
  db = new Database(dbPath);

  // Durability + concurrency settings.
  // WAL keeps every committed change on disk immediately; FULL sync makes
  // commits survive crashes/power loss. busy_timeout avoids SQLITE_BUSY when
  // a second process (e.g. admin backup) touches the file.
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = FULL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');

  // Run schema.sql
  const schema = fs.readFileSync(SCHEMA_PATH, 'utf8');
  db.exec(schema);

  // Migrate users table — add columns to existing DBs
  migrateUsersTable();

  // Migrate cloud_files table — link saved files to their link history
  migrateCloudFilesTable();

  // Seed admin user if not exists
  seedAdmin();

  // Migrate settings to latest pricing values
  migrateSettings();

  return db;
}

/**
 * Add new columns to existing users table for forgot-password / email verification.
 * SQLite ALTER TABLE ADD COLUMN is idempotent only if we wrap in try/catch.
 */
function migrateUsersTable() {
  const cols = [
    "ALTER TABLE users ADD COLUMN email_verified INTEGER DEFAULT 0",
    "ALTER TABLE users ADD COLUMN email_verify_token TEXT",
    "ALTER TABLE users ADD COLUMN email_verify_expires DATETIME",
    "ALTER TABLE users ADD COLUMN password_reset_token TEXT",
    "ALTER TABLE users ADD COLUMN password_reset_expires DATETIME",
  ];
  for (const sql of cols) {
    try { db.exec(sql); } catch (err) {
      // SQLite throws "duplicate column name" if already added — safe to ignore
      if (!/duplicate column/i.test(err.message)) throw err;
    }
  }
}

/**
 * Add the history link column to cloud_files on existing databases.
 * A saved cloud file is only listed on Home while the usage_log row it points
 * to still exists (i.e. the file has link history and history was not cleared).
 */
function migrateCloudFilesTable() {
  try {
    const cols = db.prepare('PRAGMA table_info(cloud_files)').all().map(c => c.name);
    if (cols.includes('history_id')) return;

    db.exec('ALTER TABLE cloud_files ADD COLUMN history_id INTEGER');

    // One-time backfill: link existing cloud files to the newest matching
    // history row, so files that already have history stay visible while
    // files without history stay hidden.
    db.exec(`
      UPDATE cloud_files
      SET history_id = (
        SELECT ul.id FROM usage_log ul
        WHERE ul.user_id = cloud_files.user_id
          AND LOWER(ul.filename) = LOWER(cloud_files.filename)
        ORDER BY ul.id DESC LIMIT 1
      )
      WHERE history_id IS NULL
    `);
  } catch (err) {
    if (!/duplicate column/i.test(err.message)) throw err;
  }
}

/**
 * Seed default settings for any keys that don't exist yet.
 * Uses INSERT OR IGNORE to preserve admin-customized values.
 */
function migrateSettings() {
  const defaults = {
    'free_daily_limit':    '5',
    'guest_daily_limit':   '2',
    'premium_daily_limit': '0',
    'guest_bandwidth':     '524288000',
    'free_bandwidth':      '1610612736',
    'credits_bandwidth':   '0',
    'vip_bandwidth':       '21474836480',
    'pro_bandwidth':       '53687091200',
    'vip_price':           '59000',
    'pro_price':           '129000',
    'credits_price':       '1000',
    // Maintenance mode
    'maintenance_mode':    '0',
    'maintenance_message': 'Site is under maintenance. Please check back later.',
    // Auto-ban abuse detection (fingerprint-based)
    'autoban_enabled':           '1',
    'autoban_guest_ip_threshold':'5',   // Max IPs per fingerprint before auto-ban
    'autoban_guest_quota_burst': '20',  // Max links per guest in 1 hour → ban
    // Auto-ban rate limiting
    'autoban_rate_enabled':      '1',   // Enable rate-limit auto-ban
    'autoban_rate_window':       '60',  // Window in seconds (60s = 1 min)
    'autoban_rate_max':          '50',  // Max requests per window
    'autoban_rate_ban_minutes':  '60',  // Ban duration in minutes (0 = permanent)
    // Blocked User-Agent patterns (comma-separated, substring match)
    'autoban_ua_block':          'python-requests,Go-http-client,wget,libwww-perl,scrapy',
    // IP whitelist (comma-separated, legacy — still used for whitelist bypass)
    'ip_blacklist':        '',
    'ip_whitelist':        '',
  };

  const stmt = db.prepare("INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))");
  const tx = db.transaction(() => {
    for (const [key, value] of Object.entries(defaults)) {
      stmt.run(key, value);
    }
  });
  tx();

  // ─── Migrate legacy ip_blacklist → blacklist table ───
  migrateLegacyBlacklist();
}

/**
 * One-time migration: move comma-separated ip_blacklist entries
 * from settings table to the new blacklist table.
 */
function migrateLegacyBlacklist() {
  try {
    const migrated = db.prepare("SELECT value FROM settings WHERE key = 'blacklist_migrated'").get();
    if (migrated) return; // Already migrated

    const row = db.prepare("SELECT value FROM settings WHERE key = 'ip_blacklist'").get();
    const ips = (row?.value || '').split(',').map(s => s.trim()).filter(Boolean);

    if (ips.length > 0) {
      const insert = db.prepare(
        "INSERT OR IGNORE INTO blacklist (type, value, reason, source) VALUES ('ip', ?, 'Migrated from legacy ip_blacklist', 'legacy')"
      );
      const tx = db.transaction(() => {
        for (const ip of ips) {
          insert.run(ip);
        }
      });
      tx();
    }

    // Mark as migrated
    db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('blacklist_migrated', '1', datetime('now'))").run();
  } catch (err) {
    // Non-fatal: table may not exist yet on first boot
  }
}

/**
 * Seed the default admin user with force_pw_change=1
 */
function seedAdmin() {
  const username = process.env.ADMIN_USERNAME || 'admin';
  const password = process.env.ADMIN_PASSWORD || 'admin123';
  const email = process.env.ADMIN_EMAIL || 'admin@rapiddl.local';
  const IS_PROD = process.env.NODE_ENV === 'production';

  // Production safety: fail-fast on weak default password
  if (IS_PROD && password === 'admin123') {
    throw new Error('FATAL: ADMIN_PASSWORD environment variable must be set to a strong value in production (default "admin123" is not allowed)');
  }

  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (existing) return; // Already seeded

  const hash = bcrypt.hashSync(password, 10);
  db.prepare(`
    INSERT INTO users (username, email, password, role, status, daily_limit, force_pw_change, bandwidth_limit)
    VALUES (?, ?, ?, 'admin', 'active', 0, 1, 0)
  `).run(username, email, hash);

  // Initialize credits for admin
  const admin = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (admin) {
    db.prepare('INSERT OR IGNORE INTO credits (user_id, balance) VALUES (?, 0)').run(admin.id);
  }
}

/**
 * Get the database instance (must call initDatabase first)
 * @returns {import('better-sqlite3').Database}
 */
function getDb() {
  if (!db) throw new Error('Database not initialized. Call initDatabase() first.');
  return db;
}

/**
 * Flush the SQLite WAL into the main database file.
 * @param {'PASSIVE'|'FULL'|'RESTART'|'TRUNCATE'} [mode='PASSIVE']
 * @returns {Array|Object|null}
 */
function checkpointDb(mode = 'PASSIVE') {
  if (!db) return null;
  const allowed = ['PASSIVE', 'FULL', 'RESTART', 'TRUNCATE'];
  const safeMode = allowed.includes(String(mode).toUpperCase())
    ? String(mode).toUpperCase()
    : 'PASSIVE';
  try {
    return db.pragma(`wal_checkpoint(${safeMode})`);
  } catch {
    return null;
  }
}

/**
 * Close the database connection gracefully.
 * Checkpoints the WAL first so the main .db file contains all committed data
 * (important before container restarts / deploys).
 */
function closeDb() {
  if (db) {
    try {
      db.pragma('wal_checkpoint(TRUNCATE)');
    } catch { /* best effort — SQLite still recovers from WAL on next open */ }
    try {
      db.close();
    } catch { /* already closed */ }
    db = null;
  }
}

module.exports = { initDatabase, getDb, getDbPath, checkpointDb, closeDb };
