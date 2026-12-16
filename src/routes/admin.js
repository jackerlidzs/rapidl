/**
 * @module routes/admin
 * @description Admin-only routes for dashboard stats, user management,
 * settings, logs, download history, and credits management.
 *
 * All routes require authRequired + adminOnly middleware.
 *
 * GET    /api/admin/stats
 * GET    /api/admin/users
 * POST   /api/admin/users
 * PUT    /api/admin/users/:id
 * DELETE /api/admin/users/:id
 * PATCH  /api/admin/users/:id/ban
 * PATCH  /api/admin/users/:id/role
 * POST   /api/admin/users/:id/reset-password
 * GET    /api/admin/settings
 * PUT    /api/admin/settings
 * GET    /api/admin/logs
 * GET    /api/admin/downloads/history
 * GET    /api/admin/credits/:userId
 * POST   /api/admin/credits/:userId/adjust
 */

const express = require('express');
const bcrypt = require('bcrypt');
const fs = require('fs');
const path = require('path');
const router = express.Router();

const { authRequired, adminOnly, invalidateBlacklistCache } = require('../auth/middleware');
const { getDb } = require('../db/database');
const { logStep } = require('../utils/logger');

const LOG_DIR = process.env.LOG_DIR || './logs';

// All admin routes require auth + admin role
router.use(authRequired, adminOnly);

// ================================================================
// GET /api/admin/health — Detailed server health (admin only)
// ================================================================
router.get('/health', (req, res) => {
  const db = getDb();
  const state = require('../shared/state');
  const userCount = db.prepare('SELECT COUNT(*) as count FROM users').get().count;
  const providerCount = db.prepare('SELECT COUNT(*) as count FROM provider_accounts WHERE premium = 1').get().count;
  const memUsage = process.memoryUsage();

  return res.json({
    status: 'ok',
    uptime: Math.floor(process.uptime()),
    version: '2.0.0',
    database: 'connected',
    users: userCount,
    activeProviders: providerCount,
    memory: {
      rss_mb: Math.round(memUsage.rss / 1024 / 1024),
      heap_used_mb: Math.round(memUsage.heapUsed / 1024 / 1024),
      heap_total_mb: Math.round(memUsage.heapTotal / 1024 / 1024),
    },
    state: {
      downloadMap: state._downloadMapRaw.size,
      fileSizeCache: state.fileSizeCache.size,
      activeDownloads: state.activeDownloads.size,
      cloudSessions: state.cloudSessions.size,
      pendingClaims: state.pendingClaims.size,
      guestFingerprints: state.guestFingerprints.size,
    },
    timestamp: new Date().toISOString(),
  });
});

// ================================================================
// GET /api/admin/stats
// ================================================================
router.get('/stats', (req, res) => {
  const db = getDb();

  // ─── User stats ───
  const usersTotal = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  const usersPremium = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role IN ('vip', 'pro')").get().c;
  const usersFree = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'free'").get().c;
  const usersBanned = db.prepare("SELECT COUNT(*) AS c FROM users WHERE status = 'banned'").get().c;
  const usersOnlineToday = db.prepare("SELECT COUNT(*) AS c FROM users WHERE last_login >= date('now')").get().c;

  // ─── Provider stats ───
  const providerTotal = db.prepare('SELECT COUNT(*) AS c FROM provider_accounts').get().c;
  const providerActive = db.prepare('SELECT COUNT(*) AS c FROM provider_accounts WHERE is_active = 1 AND premium = 1').get().c;
  const providerExpired = db.prepare('SELECT COUNT(*) AS c FROM provider_accounts WHERE premium = 0').get().c;

  // ─── Links stats ───
  const linksToday = db.prepare("SELECT COUNT(*) AS c FROM usage_log WHERE date(created_at) = date('now')").get().c;
  const linksTotal = db.prepare('SELECT COUNT(*) AS c FROM usage_log').get().c;

  // ─── System stats ───
  const memUsage = process.memoryUsage();

  return res.json({
    users: {
      total: usersTotal,
      premium: usersPremium,
      free: usersFree,
      banned: usersBanned,
      online_today: usersOnlineToday,
    },
    provider: {
      total: providerTotal,
      active: providerActive,
      expired: providerExpired,
    },
    links: {
      today: linksToday,
      total: linksTotal,
    },
    system: {
      uptime: Math.floor(process.uptime()),
      node_version: process.version,
      platform: process.platform,
      memory_mb: Math.round(memUsage.rss / 1024 / 1024),
    },
  });
});

// ================================================================
// GET /api/admin/users?page=1&limit=20&search=&role=&status=
// ================================================================
router.get('/users', (req, res) => {
  const db = getDb();
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
  const search = (req.query.search || '').trim();
  const role = (req.query.role || '').trim();
  const status = (req.query.status || '').trim();

  // Build WHERE clauses dynamically
  const conditions = [];
  const params = [];

  if (search) {
    conditions.push("(u.username LIKE ? OR u.email LIKE ?)");
    params.push(`%${search}%`, `%${search}%`);
  }
  if (role) {
    conditions.push("u.role = ?");
    params.push(role);
  }
  if (status) {
    conditions.push("u.status = ?");
    params.push(status);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  // Get total count
  const total = db.prepare(`SELECT COUNT(*) AS c FROM users u ${whereClause}`).get(...params).c;
  const pages = Math.ceil(total / limit) || 1;
  const offset = (page - 1) * limit;

  // Get paginated users with credits balance
  const users = db.prepare(`
    SELECT u.id, u.username, u.email, u.role, u.status, u.daily_limit,
           u.bandwidth_used, u.bandwidth_limit,
           u.force_pw_change, u.created_at, u.last_login, u.updated_at,
           COALESCE(c.balance, 0) AS credit_balance
    FROM users u
    LEFT JOIN credits c ON u.id = c.user_id
    ${whereClause}
    ORDER BY u.id ASC
    LIMIT ? OFFSET ?
  `).all(...params, limit, offset);

  return res.json({ users, total, page, pages });
});

// ================================================================
// POST /api/admin/users
// ================================================================
router.post('/users', async (req, res) => {
  try {
    const db = getDb();
    const { username, email, password, role } = req.body;

    // Validate
    if (!username || !email || !password) {
      return res.status(400).json({ error: 'username, email, and password are required' });
    }
    if (!/^[a-zA-Z0-9]{3,20}$/.test(username)) {
      return res.status(400).json({ error: 'Username must be 3-20 alphanumeric characters' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const validRoles = ['admin', 'vip', 'pro', 'credits', 'free'];
    const userRole = validRoles.includes(role) ? role : 'free';

    // Check duplicate
    const existing = db.prepare('SELECT id FROM users WHERE username = ? OR email = ?').get(username, email);
    if (existing) {
      return res.status(409).json({ error: 'Username or email already exists' });
    }

    const hash = await bcrypt.hash(password, 12);

    // Auto-set daily_limit based on role
    let dailyLimit;
    if (['admin', 'vip', 'pro'].includes(userRole)) {
      dailyLimit = 0; // unlimited
    } else {
      const setting = db.prepare("SELECT value FROM settings WHERE key = 'free_daily_limit'").get();
      dailyLimit = setting ? parseInt(setting.value) : 3;
    }

    // Auto-set bandwidth_limit based on role
    let bandwidthLimit = 1610612736; // 1.5GB default (free tier)
    const bandwidthMap = {
      admin: 0,
      pro: 53687091200,
      vip: 21474836480,
      credits: 0,
      free: 1610612736,
    };
    bandwidthLimit = bandwidthMap[userRole] ?? 1610612736;

    const result = db.prepare(`
      INSERT INTO users (username, email, password, role, status, daily_limit, bandwidth_limit)
      VALUES (?, ?, ?, ?, 'active', ?, ?)
    `).run(username, email, hash, userRole, dailyLimit, bandwidthLimit);

    // Initialize credits
    db.prepare('INSERT OR IGNORE INTO credits (user_id, balance) VALUES (?, 0)').run(result.lastInsertRowid);

    logStep('ADMIN', `User created: ${username} (role: ${userRole}) by admin #${req.user.id}`);

    return res.status(201).json({
      success: true,
      user: {
        id: result.lastInsertRowid,
        username,
        email,
        role: userRole,
        daily_limit: dailyLimit,
      },
    });
  } catch (err) {
    logStep('ADMIN', `Create user error: ${err.message}`);
    return res.status(500).json({ error: 'Failed to create user' });
  }
});

// ================================================================
// PUT /api/admin/users/:id
// ================================================================
router.put('/users/:id', (req, res) => {
  const db = getDb();
  const userId = parseInt(req.params.id);
  const { email, role, daily_limit, status } = req.body;

  // Check user exists
  const user = db.prepare('SELECT id, role FROM users WHERE id = ?').get(userId);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  const updates = [];
  const params = [];

  if (email !== undefined) {
    // Check duplicate email
    const dup = db.prepare('SELECT id FROM users WHERE email = ? AND id != ?').get(email, userId);
    if (dup) return res.status(409).json({ error: 'Email already in use' });
    updates.push('email = ?');
    params.push(email);
  }

  if (role !== undefined) {
    const validRoles = ['admin', 'vip', 'pro', 'credits', 'free'];
    if (!validRoles.includes(role)) {
      return res.status(400).json({ error: 'Invalid role' });
    }
    updates.push('role = ?');
    params.push(role);

    // Auto-update daily_limit when role changes
    let newDailyLimit;
    if (['admin', 'vip', 'pro'].includes(role)) {
      newDailyLimit = 0;
    } else {
      const setting = db.prepare("SELECT value FROM settings WHERE key = 'free_daily_limit'").get();
      newDailyLimit = setting ? parseInt(setting.value) : 3;
    }
    updates.push('daily_limit = ?');
    params.push(newDailyLimit);

    // Auto-update bandwidth_limit
    const bwMap = { admin: 0, pro: 53687091200, vip: 21474836480, credits: 0, free: 1610612736 };
    updates.push('bandwidth_limit = ?');
    params.push(bwMap[role] ?? 1610612736);
  }

  if (daily_limit !== undefined) {
    updates.push('daily_limit = ?');
    params.push(parseInt(daily_limit));
  }

  if (status !== undefined) {
    if (!['active', 'banned'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status (must be active or banned)' });
    }
    updates.push('status = ?');
    params.push(status);

    // If banning, kick sessions
    if (status === 'banned') {
      db.prepare('DELETE FROM refresh_tokens WHERE user_id = ?').run(userId);
    }
  }

  if (updates.length === 0) {
    return res.status(400).json({ error: 'No fields to update' });
  }

  updates.push("updated_at = datetime('now')");
  params.push(userId);

  db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  logStep('ADMIN', `User #${userId} updated by admin #${req.user.id}: ${updates.join(', ')}`);

  return res.json({ success: true });
});

// ================================================================
// DELETE /api/admin/users/:id
// ================================================================
router.delete('/users/:id', (req, res) => {
  const db = getDb();
  const userId = parseInt(req.params.id);

  // Prevent self-deletion
  if (req.user.id === userId) {
    return res.status(400).json({ error: 'Cannot delete your own account' });
  }

  const user = db.prepare('SELECT id, username FROM users WHERE id = ?').get(userId);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  // Delete related records (some tables missing ON DELETE CASCADE)
  const cleanup = db.transaction(() => {
    db.prepare('DELETE FROM usage_log WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM download_history WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM credit_transactions WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM payment_orders WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM subscriptions WHERE user_id = ?').run(userId);
    // CASCADE handles: refresh_tokens, api_keys, daily_quota, credits
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  });
  cleanup();

  logStep('ADMIN', `User #${userId} (${user.username}) deleted by admin #${req.user.id}`);
  return res.json({ success: true });
});

// ================================================================
// POST /api/admin/users/bulk-delete
// ================================================================
router.post('/users/bulk-delete', (req, res) => {
  const db = getDb();
  const { ids } = req.body;

  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: 'ids array is required' });
  }

  // Filter out admin's own ID and non-admin users only
  const adminId = req.user.id;
  const validIds = ids.map(id => parseInt(id)).filter(id => id !== adminId && !isNaN(id));

  if (validIds.length === 0) {
    return res.status(400).json({ error: 'No valid users to delete' });
  }

  // Check that none of the users are admin
  const placeholders = validIds.map(() => '?').join(',');
  const admins = db.prepare(`SELECT id FROM users WHERE id IN (${placeholders}) AND role = 'admin'`).all(...validIds);
  const adminIds = new Set(admins.map(a => a.id));
  const toDelete = validIds.filter(id => !adminIds.has(id));

  if (toDelete.length === 0) {
    return res.status(400).json({ error: 'Cannot delete admin accounts' });
  }

  const ph = toDelete.map(() => '?').join(',');
  let deleted = 0;

  try {
    const txn = db.transaction(() => {
      db.prepare(`DELETE FROM usage_log WHERE user_id IN (${ph})`).run(...toDelete);
      db.prepare(`DELETE FROM download_history WHERE user_id IN (${ph})`).run(...toDelete);
      db.prepare(`DELETE FROM credit_transactions WHERE user_id IN (${ph})`).run(...toDelete);
      db.prepare(`DELETE FROM payment_orders WHERE user_id IN (${ph})`).run(...toDelete);
      db.prepare(`DELETE FROM subscriptions WHERE user_id IN (${ph})`).run(...toDelete);
      const result = db.prepare(`DELETE FROM users WHERE id IN (${ph})`).run(...toDelete);
      deleted = result.changes;
    });
    txn();

    logStep('ADMIN', `Bulk deleted ${deleted} user(s) [IDs: ${toDelete.join(',')}] by admin #${adminId}`);
    return res.json({ success: true, deleted, failed: toDelete.length - deleted });
  } catch (err) {
    logStep('ADMIN', `Bulk delete error: ${err.message}`);
    return res.status(500).json({ error: 'Bulk delete failed: ' + err.message });
  }
});

// ================================================================
// PATCH /api/admin/users/:id/ban
// ================================================================
router.patch('/users/:id/ban', (req, res) => {
  const db = getDb();
  const userId = parseInt(req.params.id);

  // Prevent self-ban
  if (req.user.id === userId) {
    return res.status(400).json({ error: 'Cannot ban your own account' });
  }

  const user = db.prepare('SELECT id, username, status FROM users WHERE id = ?').get(userId);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  const newStatus = user.status === 'active' ? 'banned' : 'active';

  db.prepare("UPDATE users SET status = ?, updated_at = datetime('now') WHERE id = ?").run(newStatus, userId);

  // If banning → kick all sessions
  if (newStatus === 'banned') {
    db.prepare('DELETE FROM refresh_tokens WHERE user_id = ?').run(userId);
    logStep('ADMIN', `User #${userId} (${user.username}) BANNED by admin #${req.user.id}`);
  } else {
    logStep('ADMIN', `User #${userId} (${user.username}) UNBANNED by admin #${req.user.id}`);
  }

  return res.json({ success: true, status: newStatus });
});

// ================================================================
// PATCH /api/admin/users/:id/role
// ================================================================
router.patch('/users/:id/role', (req, res) => {
  const db = getDb();
  const userId = parseInt(req.params.id);
  const { role } = req.body;

  const validRoles = ['admin', 'vip', 'pro', 'credits', 'free'];
  if (!role || !validRoles.includes(role)) {
    return res.status(400).json({ error: 'Invalid role. Must be: ' + validRoles.join(', ') });
  }

  const user = db.prepare('SELECT id, username, role AS old_role FROM users WHERE id = ?').get(userId);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  // Auto-update daily_limit based on new role
  let dailyLimit;
  if (['admin', 'vip', 'pro'].includes(role)) {
    dailyLimit = 0;
  } else {
    const setting = db.prepare("SELECT value FROM settings WHERE key = 'free_daily_limit'").get();
    dailyLimit = setting ? parseInt(setting.value) : 3;
  }

  // Auto-update bandwidth_limit
  const bwMap = { admin: 0, pro: 53687091200, vip: 21474836480, credits: 0, free: 1610612736 };
  const bandwidthLimit = bwMap[role] ?? 1610612736;

  db.prepare(`
    UPDATE users SET role = ?, daily_limit = ?, bandwidth_limit = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(role, dailyLimit, bandwidthLimit, userId);

  logStep('ADMIN', `User #${userId} (${user.username}) role changed: ${user.old_role} → ${role} by admin #${req.user.id}`);

  return res.json({ success: true });
});

// ================================================================
// POST /api/admin/users/:id/reset-password
// ================================================================
router.post('/users/:id/reset-password', async (req, res) => {
  try {
    const db = getDb();
    const userId = parseInt(req.params.id);
    const { new_password } = req.body;

    if (!new_password || new_password.length < 6) {
      return res.status(400).json({ error: 'new_password must be at least 6 characters' });
    }

    const user = db.prepare('SELECT id, username FROM users WHERE id = ?').get(userId);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const hash = await bcrypt.hash(new_password, 12);

    db.prepare(`
      UPDATE users SET password = ?, force_pw_change = 1, updated_at = datetime('now')
      WHERE id = ?
    `).run(hash, userId);

    // Kick all sessions so user must log in with new password
    db.prepare('DELETE FROM refresh_tokens WHERE user_id = ?').run(userId);

    logStep('ADMIN', `Password reset for user #${userId} (${user.username}) by admin #${req.user.id}`);

    return res.json({ success: true });
  } catch (err) {
    logStep('ADMIN', `Reset password error: ${err.message}`);
    return res.status(500).json({ error: 'Failed to reset password' });
  }
});

// ================================================================
// GET /api/admin/settings
// ================================================================
router.get('/settings', (req, res) => {
  const db = getDb();
  const rows = db.prepare('SELECT key, value, updated_at FROM settings ORDER BY key ASC').all();

  // Convert to { key: value } object + include raw rows for detailed view
  const settings = {};
  rows.forEach(row => {
    settings[row.key] = row.value;
  });

  return res.json({ settings, details: rows });
});

// ================================================================
// PUT /api/admin/settings
// ================================================================
router.put('/settings', (req, res) => {
  const db = getDb();
  const { key, value } = req.body;

  if (!key || value === undefined || value === null) {
    return res.status(400).json({ error: 'key and value are required' });
  }

  // Check if setting exists
  const existing = db.prepare('SELECT key FROM settings WHERE key = ?').get(key);
  if (!existing) {
    // Allow creating new settings
    db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))").run(key, String(value));
  } else {
    db.prepare("UPDATE settings SET value = ?, updated_at = datetime('now') WHERE key = ?").run(String(value), key);
  }

  logStep('ADMIN', `Setting updated: ${key} = ${value} by admin #${req.user.id}`);

  return res.json({ success: true });
});

// ================================================================
// GET /api/admin/logs?lines=100
// ================================================================
router.get('/logs', (req, res) => {
  const lines = Math.min(500, Math.max(10, parseInt(req.query.lines) || 100));
  const logFile = path.resolve(LOG_DIR, 'combined.log');

  if (!fs.existsSync(logFile)) {
    return res.json({ lines: [], total: 0 });
  }

  try {
    const content = fs.readFileSync(logFile, 'utf8');
    const allLines = content.split('\n').filter(line => line.trim());
    const tailLines = allLines.slice(-lines);

    return res.json({
      lines: tailLines,
      total: allLines.length,
      showing: tailLines.length,
    });
  } catch (err) {
    logStep('ADMIN', `Error reading log file: ${err.message}`);
    return res.status(500).json({ error: 'Failed to read log file' });
  }
});

// ================================================================
// GET /api/admin/downloads/history
// ================================================================
router.get('/downloads/history', (req, res) => {
  const db = getDb();
  const limit = Math.min(200, Math.max(10, parseInt(req.query.limit) || 100));

  const history = db.prepare(`
    SELECT dh.id, dh.user_id, dh.filename, dh.file_size, dh.status,
           dh.duration_ms, dh.created_at, u.username
    FROM download_history dh
    LEFT JOIN users u ON dh.user_id = u.id
    ORDER BY dh.created_at DESC
    LIMIT ?
  `).all(limit);

  return res.json({ history });
});

// ================================================================
// DELETE /api/admin/downloads/history — Clear all download history
// ================================================================
router.delete('/downloads/history', (req, res) => {
  const db = getDb();
  const info = db.prepare('DELETE FROM download_history').run();
  logStep('ADMIN', `Download history cleared by ${req.user.username}, deleted ${info.changes} records`);
  return res.json({ success: true, deleted: info.changes });
});

// ================================================================
// GET /api/admin/credits/all  — List all users' credits
// (Must be before /credits/:userId to avoid param matching 'all')
// ================================================================
router.get('/credits/all', (req, res) => {
  const db = getDb();

  const users = db.prepare(`
    SELECT u.id, u.username, u.email, u.role,
           COALESCE(c.balance, 0) AS balance,
           COALESCE(c.total_spent, 0) AS total_spent,
           c.updated_at AS credits_updated
    FROM users u
    LEFT JOIN credits c ON u.id = c.user_id
    ORDER BY c.balance DESC, u.id ASC
  `).all();

  const totalCredits = db.prepare('SELECT COALESCE(SUM(balance), 0) AS total FROM credits').get().total;

  return res.json({ users, total_credits: totalCredits });
});

// ================================================================
// GET /api/admin/credits/:userId
// ================================================================
router.get('/credits/:userId', (req, res) => {
  const db = getDb();
  const userId = parseInt(req.params.userId);

  const user = db.prepare('SELECT id, username, email, role FROM users WHERE id = ?').get(userId);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  const credits = db.prepare('SELECT balance, total_spent, updated_at FROM credits WHERE user_id = ?').get(userId);
  const transactions = db.prepare(`
    SELECT id, amount, type, ref_id, description, admin_id, balance_after, created_at
    FROM credit_transactions
    WHERE user_id = ?
    ORDER BY created_at DESC
    LIMIT 50
  `).all(userId);

  return res.json({
    user: { id: user.id, username: user.username, email: user.email, role: user.role },
    credits: credits || { balance: 0, total_spent: 0, updated_at: null },
    transactions,
  });
});

// ================================================================
// POST /api/admin/credits/:userId/adjust
// ================================================================
router.post('/credits/:userId/adjust', (req, res) => {
  const db = getDb();
  const userId = parseInt(req.params.userId);
  const { amount, description } = req.body;

  if (amount === undefined || amount === null || isNaN(parseInt(amount))) {
    return res.status(400).json({ error: 'amount is required and must be a number' });
  }

  const adjustAmount = parseInt(amount);
  if (adjustAmount === 0) {
    return res.status(400).json({ error: 'amount cannot be zero' });
  }

  const user = db.prepare('SELECT id, username FROM users WHERE id = ?').get(userId);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  // Ensure credits row exists
  db.prepare('INSERT OR IGNORE INTO credits (user_id, balance) VALUES (?, 0)').run(userId);

  // Get current balance
  const current = db.prepare('SELECT balance FROM credits WHERE user_id = ?').get(userId);
  const newBalance = current.balance + adjustAmount;

  if (newBalance < 0) {
    return res.status(400).json({
      error: 'Insufficient credits',
      current_balance: current.balance,
      requested: adjustAmount,
    });
  }

  // Update balance in a transaction
  const txn = db.transaction(() => {
    db.prepare("UPDATE credits SET balance = ?, updated_at = datetime('now') WHERE user_id = ?")
      .run(newBalance, userId);

    // Track total_spent if deducting
    if (adjustAmount < 0) {
      db.prepare("UPDATE credits SET total_spent = total_spent + ? WHERE user_id = ?")
        .run(Math.abs(adjustAmount), userId);
    }

    db.prepare(`
      INSERT INTO credit_transactions (user_id, amount, type, description, admin_id, balance_after)
      VALUES (?, ?, 'admin_adjust', ?, ?, ?)
    `).run(userId, adjustAmount, description || `Admin adjustment by #${req.user.id}`, req.user.id, newBalance);
  });

  txn();

  logStep('ADMIN', `Credits adjusted for user #${userId} (${user.username}): ${adjustAmount > 0 ? '+' : ''}${adjustAmount} → balance: ${newBalance} by admin #${req.user.id}`);

  return res.json({
    success: true,
    balance: newBalance,
    adjustment: adjustAmount,
  });
});
// ================================================================
// GET /api/admin/payments?page=1&limit=20&status=&type=
// ================================================================
router.get('/payments', (req, res) => {
  const db = getDb();
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
  const status = (req.query.status || '').trim();
  const type = (req.query.type || '').trim();

  const conditions = [];
  const params = [];

  if (status) {
    conditions.push('po.status = ?');
    params.push(status);
  }
  if (type) {
    conditions.push('po.type = ?');
    params.push(type);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const total = db.prepare(`SELECT COUNT(*) AS c FROM payment_orders po ${whereClause}`).get(...params).c;
  const pages = Math.ceil(total / limit) || 1;
  const offset = (page - 1) * limit;

  const orders = db.prepare(`
    SELECT po.id, po.order_code, po.user_id, po.type, po.credits, po.amount,
           po.status, po.paid_at, po.created_at, u.username
    FROM payment_orders po
    LEFT JOIN users u ON po.user_id = u.id
    ${whereClause}
    ORDER BY po.created_at DESC
    LIMIT ? OFFSET ?
  `).all(...params, limit, offset);

  // Summary stats
  const totalRevenue = db.prepare("SELECT COALESCE(SUM(amount), 0) AS total FROM payment_orders WHERE status = 'paid'").get().total;
  const todayRevenue = db.prepare("SELECT COALESCE(SUM(amount), 0) AS total FROM payment_orders WHERE status = 'paid' AND date(paid_at) = date('now')").get().total;

  return res.json({ orders, total, page, pages, revenue: { total: totalRevenue, today: todayRevenue } });
});

// ================================================================
// GET /api/admin/subscriptions?status=
// ================================================================
router.get('/subscriptions', (req, res) => {
  const db = getDb();
  const status = (req.query.status || '').trim();

  let query = `
    SELECT s.id, s.user_id, s.plan, s.price, s.starts_at, s.expires_at,
           s.status, s.order_code, s.created_at, u.username, u.email
    FROM subscriptions s
    LEFT JOIN users u ON s.user_id = u.id
  `;
  const params = [];

  if (status) {
    query += ' WHERE s.status = ?';
    params.push(status);
  }

  query += ' ORDER BY s.created_at DESC LIMIT 200';

  const subscriptions = db.prepare(query).all(...params);

  // Summary
  const activeCount = db.prepare("SELECT COUNT(*) AS c FROM subscriptions WHERE status = 'active'").get().c;
  const totalCount = db.prepare('SELECT COUNT(*) AS c FROM subscriptions').get().c;

  return res.json({ subscriptions, active: activeCount, total: totalCount });
});

// ================================================================
// PUT /api/admin/subscriptions/:id  — Cancel or extend subscription
// ================================================================
router.put('/subscriptions/:id', (req, res) => {
  const db = getDb();
  const subId = parseInt(req.params.id);
  const { action, days } = req.body; // action: 'cancel' | 'extend'

  const sub = db.prepare(`
    SELECT s.id, s.user_id, s.plan, s.status, s.expires_at, u.username
    FROM subscriptions s
    JOIN users u ON s.user_id = u.id
    WHERE s.id = ?
  `).get(subId);

  if (!sub) {
    return res.status(404).json({ error: 'Subscription not found' });
  }

  if (action === 'cancel') {
    // Cancel subscription and revert user to free
    db.prepare("UPDATE subscriptions SET status = 'cancelled' WHERE id = ?").run(subId);

    // Check if user has other active subscriptions
    const otherActive = db.prepare(
      "SELECT id FROM subscriptions WHERE user_id = ? AND status = 'active' AND id != ?"
    ).get(sub.user_id, subId);

    if (!otherActive) {
      // Revert to free
      const freeDailyLimit = parseInt(
        db.prepare("SELECT value FROM settings WHERE key = 'free_daily_limit'").get()?.value || '3'
      );
      db.prepare(`
        UPDATE users SET role = 'free', daily_limit = ?, bandwidth_limit = 1610612736, updated_at = datetime('now')
        WHERE id = ?
      `).run(freeDailyLimit, sub.user_id);
    }

    logStep('ADMIN', `Subscription #${subId} cancelled for ${sub.username} by admin #${req.user.id}`);
    return res.json({ success: true, status: 'cancelled' });

  } else if (action === 'extend') {
    const extendDays = parseInt(days) || 30;
    const currentExpiry = new Date(sub.expires_at);
    const baseDate = currentExpiry > new Date() ? currentExpiry : new Date();
    const newExpiry = new Date(baseDate.getTime() + extendDays * 24 * 60 * 60 * 1000);

    db.prepare("UPDATE subscriptions SET expires_at = ?, status = 'active' WHERE id = ?")
      .run(newExpiry.toISOString(), subId);

    // Ensure user has correct role
    const roleConfig = {
      vip: { daily_limit: 0, bandwidth_limit: 21474836480 },
      pro: { daily_limit: 0, bandwidth_limit: 53687091200 },
    };
    const config = roleConfig[sub.plan] || roleConfig.vip;
    db.prepare(`
      UPDATE users SET role = ?, daily_limit = ?, bandwidth_limit = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(sub.plan, config.daily_limit, config.bandwidth_limit, sub.user_id);

    logStep('ADMIN', `Subscription #${subId} extended +${extendDays}d for ${sub.username} (new expiry: ${newExpiry.toISOString()}) by admin #${req.user.id}`);
    return res.json({ success: true, status: 'active', expires_at: newExpiry.toISOString() });

  } else {
    return res.status(400).json({ error: 'action must be cancel or extend' });
  }
});

// ================================================================
// GET /api/admin/users/:id/detail — Full user profile
// ================================================================
router.get('/users/:id/detail', (req, res) => {
  const db = getDb();
  const userId = parseInt(req.params.id);

  const user = db.prepare(`
    SELECT id, username, email, role, status, daily_limit,
           bandwidth_used, bandwidth_limit, force_pw_change,
           created_at, last_login, updated_at
    FROM users WHERE id = ?
  `).get(userId);

  if (!user) return res.status(404).json({ error: 'User not found' });

  // Credits
  const credits = db.prepare('SELECT balance, total_spent, updated_at FROM credits WHERE user_id = ?').get(userId)
    || { balance: 0, total_spent: 0, updated_at: null };

  // Recent credit transactions
  const creditTxns = db.prepare(`
    SELECT id, amount, type, description, balance_after, created_at
    FROM credit_transactions WHERE user_id = ?
    ORDER BY created_at DESC LIMIT 10
  `).all(userId);

  // Active subscription
  const subscription = db.prepare(`
    SELECT id, plan, price, starts_at, expires_at, status, order_code
    FROM subscriptions WHERE user_id = ? AND status = 'active'
    ORDER BY created_at DESC LIMIT 1
  `).get(userId) || null;

  // Recent links
  const recentLinks = db.prepare(`
    SELECT url, filename, file_size, status, created_at
    FROM usage_log WHERE user_id = ?
    ORDER BY created_at DESC LIMIT 15
  `).all(userId);

  // Daily quota for today
  const today = new Date().toISOString().substring(0, 10);
  const quota = db.prepare('SELECT links_used FROM daily_quota WHERE user_id = ? AND date = ?').get(userId, today);

  // Stats
  const totalLinks = db.prepare('SELECT COUNT(*) AS c FROM usage_log WHERE user_id = ?').get(userId).c;
  const totalDownloads = db.prepare('SELECT COUNT(*) AS c FROM download_history WHERE user_id = ?').get(userId).c;
  const totalPayments = db.prepare("SELECT COUNT(*) AS c FROM payment_orders WHERE user_id = ? AND status = 'paid'").get(userId).c;
  const totalSpent = db.prepare("SELECT COALESCE(SUM(amount), 0) AS total FROM payment_orders WHERE user_id = ? AND status = 'paid'").get(userId).total;

  // Active sessions count
  const sessionCount = db.prepare("SELECT COUNT(*) AS c FROM refresh_tokens WHERE user_id = ? AND expires_at > datetime('now')").get(userId).c;

  return res.json({
    user,
    credits,
    creditTxns,
    subscription,
    recentLinks,
    quota: { links_used: quota?.links_used || 0, date: today },
    stats: { totalLinks, totalDownloads, totalPayments, totalSpent, activeSessions: sessionCount },
  });
});

// ================================================================
// POST /api/admin/users/:id/reset-bandwidth
// ================================================================
router.post('/users/:id/reset-bandwidth', (req, res) => {
  const db = getDb();
  const userId = parseInt(req.params.id);

  const user = db.prepare('SELECT id, username, bandwidth_used FROM users WHERE id = ?').get(userId);
  if (!user) return res.status(404).json({ error: 'User not found' });

  const oldUsage = user.bandwidth_used;
  db.prepare("UPDATE users SET bandwidth_used = 0, updated_at = datetime('now') WHERE id = ?").run(userId);

  logStep('ADMIN', `Bandwidth reset for user #${userId} (${user.username}): ${oldUsage} → 0 by admin #${req.user.id}`);
  return res.json({ success: true, old_usage: oldUsage });
});

// ================================================================
// POST /api/admin/users/:id/reset-quota
// ================================================================
router.post('/users/:id/reset-quota', (req, res) => {
  const db = getDb();
  const userId = parseInt(req.params.id);

  const user = db.prepare('SELECT id, username FROM users WHERE id = ?').get(userId);
  if (!user) return res.status(404).json({ error: 'User not found' });

  const today = new Date().toISOString().substring(0, 10);
  db.prepare('DELETE FROM daily_quota WHERE user_id = ? AND date = ?').run(userId, today);

  logStep('ADMIN', `Daily quota reset for user #${userId} (${user.username}) by admin #${req.user.id}`);
  return res.json({ success: true });
});

// ================================================================
// POST /api/admin/users/:id/force-logout
// ================================================================
router.post('/users/:id/force-logout', (req, res) => {
  const db = getDb();
  const userId = parseInt(req.params.id);

  const user = db.prepare('SELECT id, username FROM users WHERE id = ?').get(userId);
  if (!user) return res.status(404).json({ error: 'User not found' });

  const result = db.prepare('DELETE FROM refresh_tokens WHERE user_id = ?').run(userId);

  logStep('ADMIN', `Force logout user #${userId} (${user.username}): ${result.changes} session(s) killed by admin #${req.user.id}`);
  return res.json({ success: true, sessions_killed: result.changes });
});

// ================================================================
// POST /api/admin/payments/:code/update-status
// ================================================================
router.post('/payments/:code/update-status', (req, res) => {
  const db = getDb();
  const orderCode = req.params.code;
  const { status } = req.body;

  if (!['paid', 'cancelled', 'expired'].includes(status)) {
    return res.status(400).json({ error: 'Status must be: paid, cancelled, or expired' });
  }

  const order = db.prepare('SELECT id, order_code, user_id, type, credits, amount, status AS current_status FROM payment_orders WHERE order_code = ?').get(orderCode);
  if (!order) return res.status(404).json({ error: 'Order not found' });

  if (order.current_status === 'paid') {
    return res.status(400).json({ error: 'Cannot change status of a paid order' });
  }

  if (status === 'paid') {
    // Process the payment inline (add credits or activate subscription)
    const txn = db.transaction(() => {
      db.prepare("UPDATE payment_orders SET status = 'paid', paid_at = datetime('now') WHERE order_code = ?").run(orderCode);

      if (order.type === 'credits') {
        db.prepare('INSERT OR IGNORE INTO credits (user_id, balance) VALUES (?, 0)').run(order.user_id);
        const current = db.prepare('SELECT balance FROM credits WHERE user_id = ?').get(order.user_id);
        const newBalance = (current?.balance || 0) + order.credits;
        db.prepare("UPDATE credits SET balance = ?, updated_at = datetime('now') WHERE user_id = ?").run(newBalance, order.user_id);
        db.prepare(`INSERT INTO credit_transactions (user_id, amount, type, ref_id, description, admin_id, balance_after) VALUES (?, ?, 'admin_adjust', ?, ?, ?, ?)`)
          .run(order.user_id, order.credits, order.order_code, `Admin marked paid: ${order.amount}đ → ${order.credits} credits`, req.user.id, newBalance);

        const user = db.prepare('SELECT role FROM users WHERE id = ?').get(order.user_id);
        if (user && user.role === 'free') {
          db.prepare("UPDATE users SET role = 'credits', daily_limit = 0, bandwidth_limit = 0 WHERE id = ?").run(order.user_id);
        }
      } else if (order.type === 'vip' || order.type === 'pro') {
        const now = new Date();
        const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
        db.prepare("UPDATE subscriptions SET status = 'expired' WHERE user_id = ? AND status = 'active'").run(order.user_id);
        db.prepare(`INSERT INTO subscriptions (user_id, plan, price, starts_at, expires_at, status, order_code) VALUES (?, ?, ?, datetime('now'), ?, 'active', ?)`)
          .run(order.user_id, order.type, order.amount, expiresAt.toISOString(), order.order_code);
        const roleConfig = { vip: { dl: 0, bw: 21474836480 }, pro: { dl: 0, bw: 53687091200 } };
        const cfg = roleConfig[order.type];
        db.prepare("UPDATE users SET role = ?, daily_limit = ?, bandwidth_limit = ?, updated_at = datetime('now') WHERE id = ?")
          .run(order.type, cfg.dl, cfg.bw, order.user_id);
      }
    });
    txn();
    logStep('ADMIN', `Order #${orderCode} manually marked PAID by admin #${req.user.id}`);
  } else {
    db.prepare("UPDATE payment_orders SET status = ? WHERE order_code = ?").run(status, orderCode);
    logStep('ADMIN', `Order #${orderCode} marked ${status} by admin #${req.user.id}`);
  }

  return res.json({ success: true, status });
});

// ================================================================
// GET /api/admin/system/info — System health info
// ================================================================
router.get('/system/info', (req, res) => {
  const state = require('../shared/state');
  const { getDiskUsage, formatBytes } = require('../utils/scheduler');
  const disk = getDiskUsage();
  const mem = process.memoryUsage();

  return res.json({
    memory: {
      rss_mb: Math.round(mem.rss / 1024 / 1024),
      heap_used_mb: Math.round(mem.heapUsed / 1024 / 1024),
      heap_total_mb: Math.round(mem.heapTotal / 1024 / 1024),
    },
    disk: {
      total_size: disk.totalSize,
      total_size_fmt: formatBytes(disk.totalSize),
      file_count: disk.files.length,
    },
    state: {
      guest_quotas: state.guestQuota.size,
      guest_fingerprints: state.guestFingerprints.size,
      guest_bandwidth: state.guestBandwidth.size,
      pending_claims: state.pendingClaims.size,
      active_downloads: state.activeDownloads.size,
      cloud_sessions: state.cloudSessions.size,
      download_map: state.downloadMap.size,
      file_size_cache: state.fileSizeCache.size,
    },
    uptime: Math.floor(process.uptime()),
    node_version: process.version,
  });
});

// ================================================================
// GET /api/admin/backup — Download SQLite database backup
// ================================================================
router.get('/backup', (req, res) => {
  const dbPath = path.resolve(process.env.DB_PATH || './data/rapiddl.db');
  if (!fs.existsSync(dbPath)) {
    return res.status(404).json({ error: 'Database file not found' });
  }

  // Create a WAL checkpoint to ensure all data is flushed to the main file
  try {
    const db = getDb();
    db.pragma('wal_checkpoint(TRUNCATE)');
  } catch {}

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const filename = `rapiddl-backup-${timestamp}.db`;

  logStep('ADMIN', `Database backup downloaded by ${req.user.username}`);

  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

  const stream = fs.createReadStream(dbPath);
  stream.pipe(res);
});

// ================================================================
// POST /api/admin/maintenance — Toggle maintenance mode
// ================================================================
router.post('/maintenance', (req, res) => {
  const db = getDb();
  const { enabled, message } = req.body;

  if (typeof enabled !== 'undefined') {
    const val = enabled ? '1' : '0';
    db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('maintenance_mode', ?, datetime('now'))").run(val);
    logStep('ADMIN', `Maintenance mode ${val === '1' ? 'ENABLED' : 'DISABLED'} by ${req.user.username}`);
  }
  if (message) {
    db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('maintenance_message', ?, datetime('now'))").run(message);
  }

  const current = db.prepare("SELECT value FROM settings WHERE key = 'maintenance_mode'").get();
  return res.json({ success: true, maintenance_mode: current?.value === '1' });
});

// ================================================================
// GET /api/admin/blacklist?page=1&limit=50&type=&search=
// ================================================================
router.get('/blacklist', (req, res) => {
  const db = getDb();
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit) || 50));
  const type = (req.query.type || '').trim();
  const search = (req.query.search || '').trim();

  const conditions = [];
  const params = [];

  if (type) {
    conditions.push('b.type = ?');
    params.push(type);
  }
  if (search) {
    conditions.push('(b.value LIKE ? OR b.reason LIKE ?)');
    params.push(`%${search}%`, `%${search}%`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const total = db.prepare(`SELECT COUNT(*) AS c FROM blacklist b ${whereClause}`).get(...params).c;
  const pages = Math.ceil(total / limit) || 1;
  const offset = (page - 1) * limit;

  const entries = db.prepare(`
    SELECT b.id, b.type, b.value, b.reason, b.source, b.hits, b.admin_id,
           b.expires_at, b.created_at, u.username AS admin_name
    FROM blacklist b
    LEFT JOIN users u ON b.admin_id = u.id
    ${whereClause}
    ORDER BY b.created_at DESC
    LIMIT ? OFFSET ?
  `).all(...params, limit, offset);

  return res.json({ entries, total, page, pages });
});

// ================================================================
// GET /api/admin/blacklist/stats
// ================================================================
router.get('/blacklist/stats', (req, res) => {
  const db = getDb();

  const total = db.prepare('SELECT COUNT(*) AS c FROM blacklist').get().c;
  const active = db.prepare(
    "SELECT COUNT(*) AS c FROM blacklist WHERE expires_at IS NULL OR expires_at > datetime('now')"
  ).get().c;
  const byType = db.prepare(
    'SELECT type, COUNT(*) AS count FROM blacklist GROUP BY type'
  ).all();
  const bySource = db.prepare(
    'SELECT source, COUNT(*) AS count FROM blacklist GROUP BY source'
  ).all();
  const totalHits = db.prepare('SELECT COALESCE(SUM(hits), 0) AS total FROM blacklist').get().total;
  const topHits = db.prepare(
    'SELECT type, value, hits FROM blacklist ORDER BY hits DESC LIMIT 10'
  ).all();
  const recentAuto = db.prepare(
    "SELECT type, value, reason, expires_at, created_at FROM blacklist WHERE source = 'auto' ORDER BY created_at DESC LIMIT 10"
  ).all();

  return res.json({ total, active, byType, bySource, totalHits, topHits, recentAuto });
});

// ================================================================
// POST /api/admin/blacklist
// ================================================================
router.post('/blacklist', (req, res) => {
  const db = getDb();
  const { type, value, reason, expires_minutes } = req.body;

  // Validate type
  const validTypes = ['ip', 'subnet', 'ua'];
  if (!type || !validTypes.includes(type)) {
    return res.status(400).json({ error: 'type must be: ip, subnet, or ua' });
  }

  // Validate value
  if (!value || !value.trim()) {
    return res.status(400).json({ error: 'value is required' });
  }
  const cleanValue = value.trim();

  // Type-specific validation
  if (type === 'ip') {
    // IPv4 or IPv6 basic validation
    const ipv4Regex = /^(\d{1,3}\.){3}\d{1,3}$/;
    const ipv6Regex = /^[0-9a-fA-F:]+$/;
    if (!ipv4Regex.test(cleanValue) && !ipv6Regex.test(cleanValue)) {
      return res.status(400).json({ error: 'Invalid IP address format' });
    }
    // Prevent blocking localhost
    if (cleanValue.startsWith('127.') || cleanValue === '::1' || cleanValue === 'localhost') {
      return res.status(400).json({ error: 'Cannot block localhost' });
    }
  } else if (type === 'subnet') {
    // Must contain /
    if (!cleanValue.includes('/')) {
      return res.status(400).json({ error: 'Subnet must be in CIDR notation (e.g. 192.168.1.0/24 or 2001:db8::/32)' });
    }
    const [subnet, bits] = cleanValue.split('/');
    const maskBits = parseInt(bits, 10);
    if (cleanValue.includes(':')) {
      // IPv6 CIDR
      if (isNaN(maskBits) || maskBits < 0 || maskBits > 128) {
        return res.status(400).json({ error: 'IPv6 subnet mask must be 0-128' });
      }
    } else {
      // IPv4 CIDR
      if (isNaN(maskBits) || maskBits < 0 || maskBits > 32) {
        return res.status(400).json({ error: 'IPv4 subnet mask must be 0-32' });
      }
      // Prevent blocking all IPs
      if (maskBits < 8) {
        return res.status(400).json({ error: 'Subnet mask too broad (min /8). This would block too many IPs.' });
      }
    }
  } else if (type === 'ua') {
    if (cleanValue.length < 2) {
      return res.status(400).json({ error: 'User-Agent pattern must be at least 2 characters' });
    }
  }

  // Check duplicate
  const existing = db.prepare('SELECT id FROM blacklist WHERE value = ?').get(cleanValue);
  if (existing) {
    return res.status(409).json({ error: 'This value is already in the blacklist' });
  }

  // Calculate expiry
  let expiresAt = null;
  if (expires_minutes && parseInt(expires_minutes) > 0) {
    expiresAt = new Date(Date.now() + parseInt(expires_minutes) * 60 * 1000).toISOString();
  }

  const result = db.prepare(`
    INSERT INTO blacklist (type, value, reason, source, admin_id, expires_at)
    VALUES (?, ?, ?, 'manual', ?, ?)
  `).run(type, cleanValue, reason || '', req.user.id, expiresAt);

  invalidateBlacklistCache();
  logStep('ADMIN', `Blacklist +${type}: ${cleanValue} (reason: ${reason || 'none'}) by admin #${req.user.id}`);

  return res.status(201).json({
    success: true,
    entry: {
      id: result.lastInsertRowid,
      type,
      value: cleanValue,
      reason: reason || '',
      source: 'manual',
      expires_at: expiresAt,
    },
  });
});

// ================================================================
// DELETE /api/admin/blacklist/:id
// ================================================================
router.delete('/blacklist/:id', (req, res) => {
  const db = getDb();
  const id = parseInt(req.params.id);

  const entry = db.prepare('SELECT id, type, value FROM blacklist WHERE id = ?').get(id);
  if (!entry) {
    return res.status(404).json({ error: 'Blacklist entry not found' });
  }

  db.prepare('DELETE FROM blacklist WHERE id = ?').run(id);
  invalidateBlacklistCache();

  logStep('ADMIN', `Blacklist -${entry.type}: ${entry.value} removed by admin #${req.user.id}`);

  return res.json({ success: true, removed: entry });
});

module.exports = router;
