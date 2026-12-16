/**
 * @module middleware
 * @description Authentication & authorization middleware.
 *
 * authRequired  — Verify Bearer JWT or X-API-Key header
 * authOptional  — Try auth, fallback to guest mode (IP-based)
 * adminOnly     — Require role === 'admin'
 * premiumOnly   — Require role in ['vip', 'pro', 'credits', 'admin']
 * checkBanned   — Re-query DB to catch mid-session bans
 */

const { verifyAccessToken } = require('./jwt');
const { getDb } = require('../db/database');
const { logStep } = require('../utils/logger');

// ════════════════════════════════════════════════
// BLACKLIST & RATE-LIMIT UTILITIES
// ════════════════════════════════════════════════

/**
 * Parse an IPv4 address to a 32-bit integer.
 * @param {string} ip
 * @returns {number|null}
 */
function ipv4ToInt(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const p of parts) {
    const n = parseInt(p, 10);
    if (isNaN(n) || n < 0 || n > 255) return null;
    num = (num << 8) | n;
  }
  return num >>> 0; // unsigned
}

/**
 * Check if an IPv4 address matches a CIDR subnet.
 * @param {string} ip - e.g. '192.168.1.5'
 * @param {string} cidr - e.g. '192.168.1.0/24'
 * @returns {boolean}
 */
function ipv4InSubnet(ip, cidr) {
  const [subnet, bits] = cidr.split('/');
  const maskBits = parseInt(bits, 10);
  if (isNaN(maskBits) || maskBits < 0 || maskBits > 32) return false;
  const ipNum = ipv4ToInt(ip);
  const subnetNum = ipv4ToInt(subnet);
  if (ipNum === null || subnetNum === null) return false;
  const mask = maskBits === 0 ? 0 : (~0 << (32 - maskBits)) >>> 0;
  return (ipNum & mask) === (subnetNum & mask);
}

/**
 * Expand an IPv6 address to its full 8-group form.
 * @param {string} ip
 * @returns {number[]|null} array of 8 16-bit groups
 */
function ipv6ToGroups(ip) {
  // Handle IPv4-mapped IPv6 (::ffff:1.2.3.4)
  if (ip.includes('.')) {
    const v4match = ip.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (v4match) {
      const v4 = ipv4ToInt(v4match[1]);
      if (v4 === null) return null;
      return [0, 0, 0, 0, 0, 0xffff, (v4 >>> 16) & 0xffff, v4 & 0xffff];
    }
    return null;
  }

  const halves = ip.split('::');
  if (halves.length > 2) return null;

  const parseHalf = (s) => s ? s.split(':').map(g => parseInt(g, 16)) : [];
  const left = parseHalf(halves[0]);
  const right = halves.length === 2 ? parseHalf(halves[1]) : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0) return null;

  const groups = [...left, ...Array(missing).fill(0), ...right];
  if (groups.length !== 8 || groups.some(g => isNaN(g) || g < 0 || g > 0xffff)) return null;
  return groups;
}

/**
 * Check if an IPv6 address matches a CIDR subnet.
 * @param {string} ip
 * @param {string} cidr - e.g. '2001:db8::/32'
 * @returns {boolean}
 */
function ipv6InSubnet(ip, cidr) {
  const [subnet, bits] = cidr.split('/');
  const maskBits = parseInt(bits, 10);
  if (isNaN(maskBits) || maskBits < 0 || maskBits > 128) return false;

  const ipGroups = ipv6ToGroups(ip);
  const subGroups = ipv6ToGroups(subnet);
  if (!ipGroups || !subGroups) return false;

  let remaining = maskBits;
  for (let i = 0; i < 8; i++) {
    if (remaining <= 0) break;
    const bits16 = Math.min(remaining, 16);
    const mask = bits16 === 16 ? 0xffff : (~0 << (16 - bits16)) & 0xffff;
    if ((ipGroups[i] & mask) !== (subGroups[i] & mask)) return false;
    remaining -= 16;
  }
  return true;
}

/**
 * Check if an IP matches a CIDR subnet (IPv4 or IPv6).
 */
function ipInSubnet(ip, cidr) {
  if (cidr.includes(':')) return ipv6InSubnet(ip, cidr);
  return ipv4InSubnet(ip, cidr);
}

/**
 * Get blacklist entries from DB with in-memory caching (30s TTL).
 * @returns {Array<{id: number, type: string, value: string, expires_at: string|null}>}
 */
function getBlacklistEntries() {
  const state = require('../shared/state');
  const cache = state.blacklistCache;
  const now = Date.now();
  if (now - cache.lastFetch < cache.TTL) {
    return cache.entries;
  }
  try {
    const db = getDb();
    cache.entries = db.prepare(
      "SELECT id, type, value, expires_at FROM blacklist WHERE expires_at IS NULL OR expires_at > datetime('now')"
    ).all();
    cache.lastFetch = now;
  } catch {
    cache.entries = [];
  }
  return cache.entries;
}

/** Invalidate the blacklist cache (call after add/delete) */
function invalidateBlacklistCache() {
  const state = require('../shared/state');
  state.blacklistCache.lastFetch = 0;
}

/**
 * Check if a request should be blocked by the blacklist.
 * Checks IP (exact + subnet CIDR) and User-Agent (substring match).
 * @param {string} ip
 * @param {string} ua - User-Agent header
 * @returns {{ blocked: boolean, entry?: object, reason?: string }}
 */
function checkBlacklist(ip, ua) {
  const entries = getBlacklistEntries();

  for (const entry of entries) {
    let matched = false;

    if (entry.type === 'ip' && entry.value === ip) {
      matched = true;
    } else if (entry.type === 'subnet') {
      try { matched = ipInSubnet(ip, entry.value); } catch {}
    } else if (entry.type === 'ua' && ua) {
      matched = ua.toLowerCase().includes(entry.value.toLowerCase());
    }

    if (matched) {
      // Increment hit counter (fire-and-forget)
      try {
        const db = getDb();
        db.prepare('UPDATE blacklist SET hits = hits + 1 WHERE id = ?').run(entry.id);
      } catch {}
      return { blocked: true, entry, reason: `Blocked by ${entry.type}: ${entry.value}` };
    }
  }
  return { blocked: false };
}

/**
 * Check IP whitelist (legacy settings-based).
 * @param {string} ip
 * @returns {boolean} true if whitelisted
 */
function isWhitelisted(ip) {
  try {
    const db = getDb();
    const whitelistStr = db.prepare("SELECT value FROM settings WHERE key = 'ip_whitelist'").get()?.value || '';
    const whitelist = new Set(whitelistStr.split(',').map(s => s.trim()).filter(Boolean));
    return whitelist.has(ip);
  } catch {
    return false;
  }
}

/**
 * Rate-limit check. Tracks requests per IP and auto-bans if threshold exceeded.
 * @param {string} ip
 * @returns {{ limited: boolean, count?: number, max?: number }}
 */
function checkRateLimit(ip) {
  const state = require('../shared/state');
  try {
    const db = getDb();
    const enabled = db.prepare("SELECT value FROM settings WHERE key = 'autoban_rate_enabled'").get()?.value;
    if (enabled !== '1') return { limited: false };

    const windowSec = parseInt(db.prepare("SELECT value FROM settings WHERE key = 'autoban_rate_window'").get()?.value || '60');
    const maxReq = parseInt(db.prepare("SELECT value FROM settings WHERE key = 'autoban_rate_max'").get()?.value || '50');
    const banMinutes = parseInt(db.prepare("SELECT value FROM settings WHERE key = 'autoban_rate_ban_minutes'").get()?.value || '60');

    const now = Date.now();
    const windowMs = windowSec * 1000;
    let entry = state.requestRateMap.get(ip);

    if (!entry || (now - entry.windowStart) > windowMs) {
      state.requestRateMap.set(ip, { count: 1, windowStart: now });
      return { limited: false };
    }

    entry.count++;

    if (entry.count > maxReq) {
      // Auto-ban this IP
      const expiresAt = banMinutes > 0
        ? new Date(now + banMinutes * 60 * 1000).toISOString()
        : null;

      try {
        db.prepare(
          "INSERT OR IGNORE INTO blacklist (type, value, reason, source, expires_at) VALUES ('ip', ?, ?, 'auto', ?)"
        ).run(ip, `Rate limit exceeded: ${entry.count} requests in ${windowSec}s`, expiresAt);
        invalidateBlacklistCache();
        logStep('AUTOBAN', `⚠️ Rate limit auto-ban: ${ip} (${entry.count} req/${windowSec}s) → banned ${banMinutes > 0 ? banMinutes + 'min' : 'permanent'}`);
      } catch {}

      state.requestRateMap.delete(ip);
      return { limited: true, count: entry.count, max: maxReq };
    }

    return { limited: false };
  } catch {
    return { limited: false };
  }
}

/**
 * Combined blacklist + rate-limit enforcement.
 * Blocks ALL users except admin.
 * @param {object} req
 * @param {object} res
 * @param {string} ip
 * @param {string|undefined} role - user role if authenticated
 * @returns {boolean} true if request was blocked (response already sent)
 */
function enforceBlacklist(req, res, ip, role) {
  // Admin bypasses all blacklist/rate-limit checks
  if (role === 'admin') return false;

  // Whitelist bypass
  if (isWhitelisted(ip)) return false;

  const ua = req.headers['user-agent'] || '';

  // 1. Check blacklist (IP, Subnet, User-Agent)
  const bl = checkBlacklist(ip, ua);
  if (bl.blocked) {
    res.status(403).json({ error: 'Access denied' });
    return true;
  }

  // 2. Check rate limit (may auto-ban)
  const rl = checkRateLimit(ip);
  if (rl.limited) {
    res.status(429).json({ error: 'Too many requests. You have been temporarily blocked.' });
    return true;
  }

  return false;
}

// ════════════════════════════════════════════════
// AUTH MIDDLEWARE
// ════════════════════════════════════════════════

/**
 * If user has force_pw_change=1, block all requests except whitelisted ones
 * (view/update profile + logout). Returns true if request was blocked.
 * @param {object} req
 * @param {object} res
 * @returns {boolean} true if blocked (response sent)
 */
function enforcePasswordChange(req, res) {
  if (req.user?.force_pw_change !== 1) return false;

  // Use absolute path (req.originalUrl strips query string).
  // Whitelist: user must be able to view/update profile and logout.
  const fullPath = (req.originalUrl || '').split('?')[0];
  const method = req.method;
  const isAllowed =
    (method === 'GET' && fullPath === '/api/auth/me') ||
    (method === 'PUT' && fullPath === '/api/auth/me') ||
    (method === 'POST' && fullPath === '/api/auth/logout');

  if (isAllowed) return false;

  res.status(403).json({
    error: 'Password change required. Please change your default password before continuing.',
    force_pw_change: true,
  });
  return true;
}

/**
 * Authenticate requests via Bearer token or API key.
 * Sets req.user = { id, username, role, status, daily_limit }
 */
function authRequired(req, res, next) {
  const db = getDb();
  const ip = req.ip || req.connection?.remoteAddress || '0.0.0.0';

  // 1. Try query param token (SSE / EventSource can't send headers)
  let bearerToken = null;
  if (req.query.token) {
    bearerToken = req.query.token;
  }

  // 2. Try Bearer token from header
  const authHeader = req.headers.authorization;
  if (!bearerToken && authHeader && authHeader.startsWith('Bearer ')) {
    bearerToken = authHeader.slice(7);
  }

  if (bearerToken) {
    try {
      const decoded = verifyAccessToken(bearerToken);

      // Fetch fresh user data from DB (role/status may have changed)
      const user = db.prepare(
        'SELECT id, username, email, role, status, daily_limit, force_pw_change FROM users WHERE id = ?'
      ).get(decoded.id);

      if (!user) {
        return res.status(401).json({ error: 'User not found' });
      }

      if (user.status === 'banned') {
        return res.status(403).json({ error: 'Account banned' });
      }

      // ── Blacklist enforcement (all roles except admin) ──
      if (enforceBlacklist(req, res, ip, user.role)) return;

      req.user = user;
      if (enforcePasswordChange(req, res)) return;
      return next();
    } catch (err) {
      // Token expired or invalid — fall through to API key check
      if (!req.headers['x-api-key']) {
        return res.status(401).json({ error: 'Invalid or expired token' });
      }
    }
  }

  // 2. Fallback: X-API-Key header
  const apiKey = req.headers['x-api-key'];
  if (apiKey) {
    const row = db.prepare(`
      SELECT ak.id AS key_id, ak.user_id,
             u.id, u.username, u.email, u.role, u.status, u.daily_limit, u.force_pw_change
      FROM api_keys ak
      JOIN users u ON ak.user_id = u.id
      WHERE ak.key = ?
    `).get(apiKey);

    if (!row) {
      return res.status(401).json({ error: 'Invalid API key' });
    }

    if (row.status === 'banned') {
      return res.status(403).json({ error: 'Account banned' });
    }

    // ── Blacklist enforcement ──
    if (enforceBlacklist(req, res, ip, row.role)) return;

    // Update last_used timestamp
    db.prepare("UPDATE api_keys SET last_used = datetime('now') WHERE key = ?").run(apiKey);

    req.user = {
      id: row.user_id,
      username: row.username,
      email: row.email,
      role: row.role,
      status: row.status,
      daily_limit: row.daily_limit,
      force_pw_change: row.force_pw_change,
    };
    if (enforcePasswordChange(req, res)) return;
    return next();
  }

  // 3. No credentials provided
  return res.status(401).json({ error: 'Authentication required' });
}

/**
 * Optional auth: try Bearer/API-Key, fallback to guest mode.
 * Guest gets req.user = { id: 'guest_<hash>', username: 'guest', role: 'guest', ... }
 */
function authOptional(req, res, next) {
  const db = getDb();
  const ip = req.ip || req.connection?.remoteAddress || '0.0.0.0';

  // Try Bearer token
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    try {
      const decoded = verifyAccessToken(authHeader.slice(7));
      const user = db.prepare(
        'SELECT id, username, email, role, status, daily_limit, force_pw_change, bandwidth_used, bandwidth_limit FROM users WHERE id = ?'
      ).get(decoded.id);
      if (user && user.status !== 'banned') {
        // ── Blacklist enforcement (all roles except admin) ──
        if (enforceBlacklist(req, res, ip, user.role)) return;
        req.user = user;
        if (enforcePasswordChange(req, res)) return;
        return next();
      }
    } catch {}
  }

  // Try API Key
  const apiKey = req.headers['x-api-key'];
  if (apiKey) {
    const row = db.prepare(`
      SELECT ak.user_id, u.id, u.username, u.email, u.role, u.status, u.daily_limit, u.force_pw_change, u.bandwidth_used, u.bandwidth_limit
      FROM api_keys ak JOIN users u ON ak.user_id = u.id WHERE ak.key = ?
    `).get(apiKey);
    if (row && row.status !== 'banned') {
      // ── Blacklist enforcement ──
      if (enforceBlacklist(req, res, ip, row.role)) return;
      db.prepare("UPDATE api_keys SET last_used = datetime('now') WHERE key = ?").run(apiKey);
      req.user = { id: row.user_id, username: row.username, email: row.email, role: row.role, status: row.status, daily_limit: row.daily_limit, force_pw_change: row.force_pw_change, bandwidth_used: row.bandwidth_used, bandwidth_limit: row.bandwidth_limit };
      if (enforcePasswordChange(req, res)) return;
      return next();
    }
  }

  // ── Blacklist enforcement for guest ──
  if (enforceBlacklist(req, res, ip, 'guest')) return;

  // Fallback: Guest mode — track by IP + User-Agent + Canvas Fingerprint
  const crypto = require('crypto');
  const state = require('../shared/state');
  const ua = req.headers['user-agent'] || '';
  let fingerprint = req.headers['x-fingerprint'] || '';

  // ── Server-side fingerprint validation ──
  // Valid format: 'fp_' + exactly 16 hex characters
  const FP_REGEX = /^fp_[0-9a-f]{16}$/;
  let fingerprintValid = false;

  if (fingerprint && FP_REGEX.test(fingerprint)) {
    // Check fingerprint-to-UA binding (detect spoofed fingerprints)
    // A real fingerprint should be stable for the same browser/device
    if (!state.fingerprintUAMap) state.fingerprintUAMap = new Map();
    const uaHash = crypto.createHash('md5').update(ua).digest('hex').substring(0, 8);
    const existingUA = state.fingerprintUAMap.get(fingerprint);

    if (!existingUA) {
      // First time seeing this fingerprint — bind to this UA
      state.fingerprintUAMap.set(fingerprint, uaHash);
      fingerprintValid = true;
    } else if (existingUA === uaHash) {
      // Same fingerprint, same UA family — valid
      fingerprintValid = true;
    } else {
      // Same fingerprint but different UA — likely spoofed or shared
      logStep('ANTI-ABUSE', `Fingerprint ${fingerprint} UA mismatch: expected ${existingUA}, got ${uaHash}, possible spoof`);
      fingerprintValid = false;
      fingerprint = ''; // Treat as no fingerprint
    }
  }

  // Build guestId from 3 layers: IP + UA + Fingerprint
  const guestId = 'guest_' + crypto.createHash('sha256')
    .update(ip + '|' + ua + '|' + fingerprint)
    .digest('hex').substring(0, 16);

  // ── Track fingerprint → IP mapping (detect VPN switching) ──
  if (fingerprint && fingerprintValid) {
    if (!state.guestFingerprints.has(fingerprint)) {
      state.guestFingerprints.set(fingerprint, new Set());
    }
    const ipSet = state.guestFingerprints.get(fingerprint);
    ipSet.add(ip);

    // If same fingerprint from 3+ different IPs → suspicious (likely VPN abuse)
    if (ipSet.size >= 3) {
      logStep('ANTI-ABUSE', `⚠️ Fingerprint ${fingerprint} seen from ${ipSet.size} IPs: ${[...ipSet].join(', ')}`);
    }
  }

  // Get guest bandwidth from settings
  const guestBw = parseInt(db.prepare("SELECT value FROM settings WHERE key = 'guest_bandwidth'").get()?.value || '524288000');
  let guestDailyLimit = parseInt(db.prepare("SELECT value FROM settings WHERE key = 'guest_daily_limit'").get()?.value || '2');

  // Penalty: guests without valid fingerprint get reduced quota (anti-spoof)
  if (!fingerprintValid) {
    guestDailyLimit = Math.max(1, Math.floor(guestDailyLimit / 2));
  }

  req.user = {
    id: guestId,
    username: 'guest',
    role: 'guest',
    status: 'active',
    daily_limit: guestDailyLimit,
    bandwidth_limit: guestBw,
    bandwidth_used: 0,
    is_guest: true,
    guest_ip: ip,
    guest_fingerprint: fingerprint || null,
    fingerprint_valid: fingerprintValid,
  };
  next();
}

/**
 * Require admin role. Must be used AFTER authRequired.
 */
function adminOnly(req, res, next) {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}

/**
 * Require premium-tier role (vip, pro, credits, or admin).
 * Must be used AFTER authRequired.
 */
function premiumOnly(req, res, next) {
  const premiumRoles = ['vip', 'pro', 'credits', 'admin'];
  if (!premiumRoles.includes(req.user.role)) {
    return res.status(403).json({ error: 'Premium required' });
  }
  next();
}

/**
 * Re-query user status from DB to catch bans that occurred after login.
 * Must be used AFTER authRequired.
 */
function checkBanned(req, res, next) {
  const db = getDb();
  const user = db.prepare('SELECT status FROM users WHERE id = ?').get(req.user.id);

  if (!user) {
    return res.status(401).json({ error: 'User not found' });
  }

  if (user.status === 'banned') {
    logStep('AUTH', `Blocked banned user: ${req.user.username} (mid-session check)`);
    return res.status(403).json({ error: 'Account banned' });
  }

  next();
}

module.exports = { authRequired, authOptional, adminOnly, premiumOnly, checkBanned, invalidateBlacklistCache };
