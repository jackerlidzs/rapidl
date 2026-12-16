/**
 * @module routes/credits
 * @description User-facing credits routes.
 *
 * GET /api/credits/balance   [authRequired] — Current credits balance
 * GET /api/credits/history   [authRequired] — Credit transaction history
 */

const express = require('express');
const router = express.Router();

const { authRequired } = require('../auth/middleware');
const { getDb } = require('../db/database');

// All credits routes require auth
router.use(authRequired);

// ================================================================
// GET /api/credits/balance
// ================================================================
router.get('/balance', (req, res) => {
  const db = getDb();
  const userId = req.user.id;

  // Ensure credits row exists
  db.prepare('INSERT OR IGNORE INTO credits (user_id, balance) VALUES (?, 0)').run(userId);

  const credits = db.prepare(
    'SELECT balance, total_spent, updated_at FROM credits WHERE user_id = ?'
  ).get(userId);

  return res.json({
    balance: credits.balance,
    total_spent: credits.total_spent,
    billing: 'per-GB',
    rate: '1 Credit = 1 GB',
    gb_available: credits.balance,
    updated_at: credits.updated_at,
  });
});

// ================================================================
// GET /api/credits/history
// ================================================================
router.get('/history', (req, res) => {
  const db = getDb();
  const userId = req.user.id;
  const limit = Math.min(200, Math.max(10, parseInt(req.query.limit) || 50));
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const offset = (page - 1) * limit;

  const total = db.prepare(
    'SELECT COUNT(*) AS c FROM credit_transactions WHERE user_id = ?'
  ).get(userId).c;

  const transactions = db.prepare(`
    SELECT id, amount, type, ref_id, description, balance_after, created_at
    FROM credit_transactions
    WHERE user_id = ?
    ORDER BY created_at DESC
    LIMIT ? OFFSET ?
  `).all(userId, limit, offset);

  return res.json({
    transactions,
    total,
    page,
    pages: Math.ceil(total / limit) || 1,
  });
});

module.exports = router;
