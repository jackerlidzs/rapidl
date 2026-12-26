/**
 * @module routes/provider
 * @description Provider account management routes (admin only).
 * Merged from mobilism/src/routes/register.js, autoRegister.js, premium.js
 *
 * All routes require [authRequired + adminOnly] middleware.
 *
 * GET    /api/provider/accounts           — List all provider accounts
 * POST   /api/provider/accounts           — Manually add an existing Mobilism account
 * POST   /api/provider/register           — Manual register (4-phase flow)
 * POST   /api/provider/auto-register      — Full auto (email→register→activate→premium)
 * GET    /api/provider/auto-register/stream — SSE stream for auto-register progress
 * POST   /api/provider/activate-premium   — Activate premium for specific account
 * DELETE /api/provider/accounts/:id       — Delete provider account
 * POST   /api/provider/accounts/:id/check — Check premium status
 * PATCH  /api/provider/accounts/:id/set-active — Set account as active
 * POST   /api/provider/accounts/health-check  — Health check all accounts
 */

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const router = express.Router();

const { authRequired, adminOnly } = require('../auth/middleware');
const { getDb } = require('../db/database');
const { logStep, logger } = require('../utils/logger');

// Provider modules
const { registerAccount } = require('../provider/registration/registerFlow');
const { autoRegisterFull, generateUsername } = require('../provider/registration/autoRegisterFlow');
const { activatePremiumTrial } = require('../provider/premium/premiumFlow');
const { getActiveAccount, setActive } = require('../provider/pool/accountPool');
const { checkPool, deepHealthCheck } = require('../provider/pool/poolMonitor');

// All provider routes require admin
router.use(authRequired, adminOnly);

const DEFAULT_PASSWORD = '123123@#';

// ================================================================
// GET /api/provider/accounts
// ================================================================
router.get('/accounts', (req, res) => {
  try {
    const db = getDb();
    const accounts = db.prepare(
      'SELECT * FROM provider_accounts ORDER BY created_at DESC'
    ).all();

    const active = accounts.find(a => a.is_active === 1);

    return res.json({
      accounts,
      active_account: active ? active.username : null,
    });
  } catch (err) {
    logger.error(`Provider list error: ${err.message}`);
    return res.status(500).json({ error: 'Failed to list accounts' });
  }
});

// ================================================================
// POST /api/provider/accounts
// Manually add an existing Mobilism account to the provider pool.
// Body: { username*, password?, email?, premium?, expires_at?,
//         set_active?, check? }
// ================================================================
router.post('/accounts', async (req, res) => {
  const body = req.body || {};
  const username = typeof body.username === 'string' ? body.username.trim() : '';
  const password = typeof body.password === 'string' && body.password.length > 0 ? body.password : DEFAULT_PASSWORD;
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const premium = body.premium === true || body.premium === 1 || body.premium === '1';
  const setActiveFlag = body.set_active === true || body.set_active === 1 || body.set_active === '1';
  const shouldCheck = body.check === true || body.check === 1 || body.check === '1';

  if (!username) {
    return res.status(400).json({ error: 'username is required' });
  }
  if (/\s/.test(username)) {
    return res.status(400).json({ error: 'username must not contain spaces' });
  }

  let expiresAt = null;
  if (body.expires_at) {
    const raw = String(body.expires_at).trim();
    const parsed = new Date(raw);
    if (!raw || Number.isNaN(parsed.getTime())) {
      return res.status(400).json({ error: 'Invalid expires_at date' });
    }
    // Keep YYYY-MM-DD as-is (SQLite datetime comparison friendly);
    // store full timestamps in "YYYY-MM-DD HH:MM:SS" format.
    expiresAt = /^\d{4}-\d{2}-\d{2}$/.test(raw)
      ? raw
      : parsed.toISOString().replace('T', ' ').substring(0, 19);
  }

  try {
    const db = getDb();

    const existing = db.prepare('SELECT id FROM provider_accounts WHERE username = ?').get(username);
    if (existing) {
      return res.status(409).json({ error: `Account "${username}" already exists (id #${existing.id})` });
    }

    const insert = db.prepare(`
      INSERT INTO provider_accounts (username, email, password, premium, is_active, expires_at)
      VALUES (?, ?, ?, ?, 0, ?)
    `);
    const result = insert.run(username, email, password, premium ? 1 : 0, expiresAt);
    const id = Number(result.lastInsertRowid);

    if (setActiveFlag) setActive(id);

    logStep('PROVIDER', `Manually added provider account: ${username} (id #${id})`);

    // Optionally verify premium/expiry on mblservices.org right away.
    // Unlike post-activation, never invent a +7d expiry here — if the
    // check fails we keep exactly what the admin entered.
    let check = null;
    if (shouldCheck) {
      const found = await checkPremiumExpiry({ username });
      if (found.error) {
        check = { ok: false, error: found.error };
        logStep('PROVIDER', `Check after add failed for ${username}: ${found.error}`);
      } else {
        db.prepare("UPDATE provider_accounts SET premium = ?, expires_at = ?, last_check = datetime('now') WHERE id = ?")
          .run(found.premium ? 1 : 0, found.expiresAt, id);
        check = {
          ok: true,
          premium: found.premium,
          plan: found.planName,
          expires_at: found.expiresAt,
          days_left: found.daysLeft,
        };
        logStep('PROVIDER', `Check after add: ${username} premium=${found.premium}, plan="${found.planName || 'unknown'}", expires=${found.expiresAt}, days=${found.daysLeft}`);
      }
    }

    const account = db.prepare('SELECT * FROM provider_accounts WHERE id = ?').get(id);
    if (account) delete account.password;

    return res.status(201).json({ success: true, account, check });
  } catch (err) {
    if (/UNIQUE constraint/i.test(err.message)) {
      return res.status(409).json({ error: `Account "${username}" already exists` });
    }
    logger.error(`Add provider account error: ${err.message}`);
    return res.status(500).json({ error: 'Failed to add provider account' });
  }
});

// ================================================================
// POST /api/provider/register
// ================================================================
router.post('/register', async (req, res) => {
  const { username, email, password } = req.body;

  if (!username || !email || !password) {
    return res.status(400).json({ error: 'username, email, and password are required' });
  }

  logStep('PROVIDER', `Manual register request: ${username}`);

  try {
    // Clear stale cookies
    const cookiePath = process.env.COOKIE_FILE || './cookies/provider_session.txt';
    try { fs.unlinkSync(cookiePath); } catch (e) {}

    const result = await registerAccount({ username, email, password });

    if (result.success) {
      // Save to DB
      const db = getDb();
      db.prepare(`
        INSERT OR IGNORE INTO provider_accounts (username, email, password, premium, is_active)
        VALUES (?, ?, ?, 0, 0)
      `).run(username, email, password);

      logStep('PROVIDER', `✓ Manual register complete: ${username}`);
      return res.json({ success: true, message: result.message });
    }

    return res.status(422).json({
      success: false,
      message: result.message,
      errors: result.errors || [],
    });
  } catch (err) {
    logger.error(`Manual register error: ${err.message}`);
    return res.status(500).json({ error: 'Registration failed' });
  }
});

// ================================================================
// POST /api/provider/auto-register
// ================================================================
router.post('/auto-register', async (req, res) => {
  let { username, password } = req.body || {};

  if (!username) username = generateUsername(12);
  if (!password) password = DEFAULT_PASSWORD;

  logStep('PROVIDER', `Auto-register request: ${username}`);

  try {
    req.setTimeout(300000);
    res.setTimeout(300000);

    const result = await autoRegisterFull({ username, password });

    if (result.success) {
      return res.json(result);
    }

    return res.status(422).json(result);
  } catch (err) {
    logger.error(`Auto-register error: ${err.message}`);
    return res.status(500).json({ error: 'Auto-registration failed' });
  }
});

// ================================================================
// GET /api/provider/auto-register/stream — SSE endpoint
// Supports ?mode=register_only to skip premium activation
// ================================================================
router.get('/auto-register/stream', async (req, res) => {
  // SSE setup
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const username = generateUsername(12);
  const password = DEFAULT_PASSWORD;
  const registerOnly = req.query.mode === 'register_only';

  const sendEvent = (stage, msg) => {
    try {
      res.write(`data: ${JSON.stringify({ stage, msg })}\n\n`);
    } catch (e) {
      // Client disconnected
    }
  };

  sendEvent('INIT', `Starting ${registerOnly ? 'register-only' : 'auto-register'} for ${username}`);

  try {
    const result = await autoRegisterFull({
      username,
      password,
      onStep: sendEvent,
      skipPremium: registerOnly,
    });

    if (result.success) {
      sendEvent('DONE', JSON.stringify({
        username,
        email: result.details?.email,
        premium: !registerOnly,
        account: result.details,
      }));
    } else {
      sendEvent('ERROR', result.message);
    }
  } catch (err) {
    sendEvent('ERROR', err.message);
  }

  res.end();
});

// ================================================================
// Helper: Check real premium expiry from mblservices.org
// Reused by activate-premium (post-activation check) and /check
// ================================================================
async function checkPremiumExpiry(account) {
  const { curlImpersonate } = require('../shared/helpers');
  const accountCookieFile = `./cookies/check_${account.username}.txt`;
  try { fs.unlinkSync(accountCookieFile); } catch (e) {}

  const mblPassword = 'mobilism0000';

  await curlImpersonate([
    '-s', '--compressed', '-L',
    '--connect-timeout', '15', '--max-time', '30',
    '-X', 'POST',
    '-H', 'Content-Type: application/x-www-form-urlencoded',
    '-H', 'Origin: https://mblservices.org',
    '-H', 'Referer: https://mblservices.org/amember/login',
    '-c', accountCookieFile, '-b', accountCookieFile,
    '-d', `amember_login=${encodeURIComponent(account.username)}&amember_pass=${encodeURIComponent(mblPassword)}&login_attempt_id=1`,
    'https://mblservices.org/amember/login',
  ]);

  const { stdout: memberHtml } = await curlImpersonate([
    '-s', '--compressed', '-L',
    '--connect-timeout', '15', '--max-time', '30',
    '-H', 'Referer: https://mblservices.org/amember/login',
    '-c', accountCookieFile, '-b', accountCookieFile,
    'https://mblservices.org/amember/member',
  ]);

  try { fs.unlinkSync(accountCookieFile); } catch (e) {}

  if (!memberHtml || memberHtml.length < 200) {
    return { error: 'Failed to load member page' };
  }

  let premium = false, expiresAt = null, daysLeft = null, planName = null;

  const isLoggedIn = memberHtml.includes(account.username) || memberHtml.includes('Logout');
  if (!isLoggedIn) return { premium: false, error: 'Login failed' };

  const expiryMatch = memberHtml.match(/<strong>([^<]+)<\/strong>\s*-\s*expires\s+(\d{1,2})\/(\d{1,2})\/(\d{2,4})/i);
  if (expiryMatch) {
    planName = expiryMatch[1].trim();
    const month = parseInt(expiryMatch[2], 10) - 1;
    const day = parseInt(expiryMatch[3], 10);
    let year = parseInt(expiryMatch[4], 10);
    if (year < 100) year += 2000;
    const expDate = new Date(year, month, day);
    expiresAt = expDate.toISOString().substring(0, 10);
    daysLeft = Math.ceil((expDate - new Date()) / (1000 * 60 * 60 * 24));
    premium = daysLeft > 0;
  } else if (memberHtml.toLowerCase().includes('active subscriptions') && memberHtml.toLowerCase().includes('premium')) {
    premium = true;
  }

  if (memberHtml.toLowerCase().includes('no active subscriptions') || memberHtml.includes('amember_login')) {
    premium = false;
  }

  return { premium, expiresAt, daysLeft, planName };
}

async function updateExpiryAfterActivation(db, id, account, emit) {
  try {
    const check = await checkPremiumExpiry(account);

    if (check.expiresAt) {
      db.prepare("UPDATE provider_accounts SET premium = 1, expires_at = ?, last_check = datetime('now') WHERE id = ?").run(check.expiresAt, id);
      const msg = `Premium verified: ${check.planName || 'Premium'}, expires ${check.expiresAt} (${check.daysLeft}d left)`;
      logStep('PROVIDER', msg);
      if (emit) emit('ACTIVATED', msg);
      return check;
    }

    // Fallback: +7d estimate
    const expiryDate = new Date();
    expiryDate.setDate(expiryDate.getDate() + 7);
    const expiryStr = expiryDate.toISOString().replace('T', ' ').substring(0, 19);
    db.prepare("UPDATE provider_accounts SET premium = 1, expires_at = ?, last_check = datetime('now') WHERE id = ?").run(expiryStr, id);
    logStep('PROVIDER', 'Expiry check inconclusive, estimated +7d');
    return { premium: true, expiresAt: expiryStr, daysLeft: 7 };
  } catch (err) {
    logger.warn(`Expiry check failed: ${err.message}`);
    const expiryDate = new Date();
    expiryDate.setDate(expiryDate.getDate() + 7);
    const expiryStr = expiryDate.toISOString().replace('T', ' ').substring(0, 19);
    db.prepare("UPDATE provider_accounts SET premium = 1, expires_at = ?, last_check = datetime('now') WHERE id = ?").run(expiryStr, id);
    return { premium: true, expiresAt: expiryStr, daysLeft: 7 };
  }
}

// ================================================================
// GET /api/provider/activate-premium/stream — SSE for premium activation
// ================================================================
router.get('/activate-premium/stream', async (req, res) => {
  const { id } = req.query;
  if (!id) return res.status(400).json({ error: 'Account id required' });

  const db = getDb();
  const account = db.prepare('SELECT * FROM provider_accounts WHERE id = ?').get(id);
  if (!account) return res.status(404).json({ error: 'Account not found' });

  // SSE setup
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const sendEvent = (stage, msg) => {
    try {
      res.write(`data: ${JSON.stringify({ stage, msg })}\n\n`);
    } catch (e) { /* Client disconnected */ }
  };

  sendEvent('INIT', `Starting premium activation for ${account.username}`);

  try {
    const cookiePath = process.env.COOKIE_FILE || './cookies/provider_session.txt';
    try { fs.unlinkSync(cookiePath); } catch (e) {}

    const result = await activatePremiumTrial({
      username: account.username,
      password: account.password,
      onStep: sendEvent,
    });

    if (result.success) {
      await updateExpiryAfterActivation(db, id, account, sendEvent);
      sendEvent('DONE', result.message);
    } else {
      sendEvent('ERROR', result.message);
    }
  } catch (err) {
    sendEvent('ERROR', `Premium activation error: ${err.message}`);
  }

  res.end();
});

// ================================================================
// POST /api/provider/activate-premium (fallback, non-streaming)
// ================================================================
router.post('/activate-premium', async (req, res) => {
  const { id } = req.body;
  if (!id) return res.status(400).json({ error: 'Account id required' });

  const db = getDb();
  const account = db.prepare('SELECT * FROM provider_accounts WHERE id = ?').get(id);
  if (!account) return res.status(404).json({ error: 'Account not found' });

  logStep('PROVIDER', `Activating premium for: ${account.username}`);

  try {
    const cookiePath = process.env.COOKIE_FILE || './cookies/provider_session.txt';
    try { fs.unlinkSync(cookiePath); } catch (e) {}

    const result = await activatePremiumTrial({
      username: account.username,
      password: account.password,
    });

    if (result.success) {
      const expiryResult = await updateExpiryAfterActivation(db, id, account, null);
      return res.json({ success: true, message: result.message, expires_at: expiryResult.expiresAt, days_left: expiryResult.daysLeft });
    }

    return res.status(422).json({ success: false, message: result.message });
  } catch (err) {
    logger.error(`Premium activation error: ${err.message}`);
    return res.status(500).json({ error: 'Premium activation failed' });
  }
});

// ================================================================
// DELETE /api/provider/accounts/:id
// ================================================================
router.delete('/accounts/:id', (req, res) => {
  try {
    const db = getDb();
    const id = parseInt(req.params.id, 10);
    const result = db.prepare('DELETE FROM provider_accounts WHERE id = ?').run(id);

    if (result.changes === 0) {
      return res.status(404).json({ error: 'Account not found' });
    }

    logStep('PROVIDER', `Deleted provider account #${id}`);
    return res.json({ success: true });
  } catch (err) {
    logger.error(`Delete provider account error: ${err.message}`);
    return res.status(500).json({ error: 'Failed to delete account' });
  }
});

// ================================================================
// POST /api/provider/accounts/:id/check — Check premium status
// Uses mblservices.org/amember/member dashboard (reliable expiry display)
// ================================================================
router.post('/accounts/:id/check', async (req, res) => {
  const db = getDb();
  const id = parseInt(req.params.id, 10);
  const account = db.prepare('SELECT * FROM provider_accounts WHERE id = ?').get(id);
  if (!account) return res.status(404).json({ error: 'Account not found' });

  logStep('PROVIDER', `Checking premium status: ${account.username}`);

  try {
    const check = await checkPremiumExpiry(account);

    if (check.error) {
      if (check.premium === false) {
        db.prepare("UPDATE provider_accounts SET premium = 0, last_check = datetime('now') WHERE id = ?").run(id);
      }
      return check.premium === false
        ? res.json({ username: account.username, premium: false, error: check.error })
        : res.status(422).json({ error: check.error });
    }

    db.prepare(`
      UPDATE provider_accounts 
      SET premium = ?, expires_at = ?, last_check = datetime('now')
      WHERE id = ?
    `).run(check.premium ? 1 : 0, check.expiresAt, id);

    logStep('PROVIDER', `Check: ${account.username} premium=${check.premium}, plan="${check.planName || 'unknown'}", expires=${check.expiresAt}, days=${check.daysLeft}`);

    return res.json({
      username: account.username,
      premium: check.premium,
      plan: check.planName,
      expires_at: check.expiresAt,
      days_left: check.daysLeft,
    });
  } catch (err) {
    logger.error(`Premium check error: ${err.message}`);
    return res.status(500).json({ error: 'Premium check failed: ' + err.message });
  }
});

// ================================================================
// PATCH /api/provider/accounts/:id/set-active
// ================================================================
router.patch('/accounts/:id/set-active', (req, res) => {
  try {
    const db = getDb();
    const id = parseInt(req.params.id, 10);

    const account = db.prepare('SELECT * FROM provider_accounts WHERE id = ?').get(id);
    if (!account) return res.status(404).json({ error: 'Account not found' });

    setActive(id);

    return res.json({ success: true, active_account: account.username });
  } catch (err) {
    logger.error(`Set active error: ${err.message}`);
    return res.status(500).json({ error: 'Failed to set active account' });
  }
});

// ================================================================
// POST /api/provider/accounts/health-check — Deep check all accounts
// Verifies login on both mblservices.org + dl.mobilism.org
// ================================================================
router.post('/accounts/health-check', async (req, res) => {
  try {
    // Set a longer timeout for deep check (may take 30s+ with multiple accounts)
    req.setTimeout(120000);
    res.setTimeout(120000);

    const { mode } = req.body || {};

    // Quick mode: DB-only check (backward compatible)
    if (mode === 'quick') {
      const result = checkPool();
      return res.json({
        mode: 'quick',
        checked: result.total,
        active: result.active,
        expired: result.expired,
        warning: result.warning,
      });
    }

    // Default: deep check (login to both services)
    const { accounts, summary } = await deepHealthCheck();
    return res.json({
      mode: 'deep',
      accounts,
      summary,
    });
  } catch (err) {
    logger.error(`Health check error: ${err.message}`);
    return res.status(500).json({ error: 'Health check failed: ' + err.message });
  }
});

module.exports = router;
