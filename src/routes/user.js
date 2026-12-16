/**
 * @module routes/user
 * @description User-facing routes for quota and API key management.
 *
 * GET  /api/user/quota              [authRequired]
 * GET  /api/user/api-key            [authRequired]
 * POST /api/user/api-key/regenerate [authRequired]
 */

const express = require('express');
const crypto = require('crypto');
const router = express.Router();

const { authRequired } = require('../auth/middleware');
const { getDb } = require('../db/database');
const { logStep } = require('../utils/logger');

// All user routes require auth
router.use(authRequired);

// ================================================================
// GET /api/user/quota
// ================================================================
router.get('/quota', (req, res) => {
  const db = getDb();
  const userId = req.user.id;
  const dailyLimit = req.user.daily_limit;
  const today = new Date().toISOString().substring(0, 10);

  const row = db.prepare('SELECT links_used FROM daily_quota WHERE user_id = ? AND date = ?').get(userId, today);
  const linksUsed = row?.links_used || 0;

  // Tomorrow midnight UTC
  const tomorrow = new Date();
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  tomorrow.setUTCHours(0, 0, 0, 0);

  return res.json({
    used: linksUsed,
    limit: dailyLimit,
    remaining: dailyLimit === 0 ? 'unlimited' : Math.max(0, dailyLimit - linksUsed),
    resets_at: tomorrow.toISOString(),
  });
});

// ================================================================
// GET /api/user/api-key
// ================================================================
router.get('/api-key', (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only feature' });
  const db = getDb();
  const userId = req.user.id;

  let row = db.prepare('SELECT key, created_at, last_used FROM api_keys WHERE user_id = ?').get(userId);

  if (!row) {
    // Generate new key
    const key = `rpdl_${crypto.randomUUID()}`;
    db.prepare('INSERT INTO api_keys (user_id, key) VALUES (?, ?)').run(userId, key);
    row = { key, created_at: new Date().toISOString(), last_used: null };
    logStep('USER', `Generated API key for user #${userId}`);
  }

  return res.json({
    key: row.key,
    created_at: row.created_at,
    last_used: row.last_used,
  });
});

// ================================================================
// POST /api/user/api-key/regenerate
// ================================================================
router.post('/api-key/regenerate', (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only feature' });
  const db = getDb();
  const userId = req.user.id;

  // Delete old key(s)
  db.prepare('DELETE FROM api_keys WHERE user_id = ?').run(userId);

  // Generate new key
  const key = `rpdl_${crypto.randomUUID()}`;
  db.prepare('INSERT INTO api_keys (user_id, key) VALUES (?, ?)').run(userId, key);

  logStep('USER', `Regenerated API key for user #${userId}`);

  return res.json({
    key,
    created_at: new Date().toISOString(),
    last_used: null,
  });
});

module.exports = router;
