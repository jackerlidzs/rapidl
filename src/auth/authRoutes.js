/**
 * @module authRoutes
 * @description Authentication routes — register, login, refresh, logout, profile.
 *
 * POST /api/auth/register   — Create new account
 * POST /api/auth/login      — Login, issue tokens
 * POST /api/auth/refresh    — Refresh access token via httpOnly cookie
 * POST /api/auth/logout     — Clear refresh tokens + cookie
 * GET  /api/auth/me         — Get current user profile + daily quota
 * PUT  /api/auth/me         — Update email / password
 */

const express = require('express');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const router = express.Router();

const { signAccessToken, signRefreshToken, verifyRefreshToken } = require('./jwt');
const { authRequired } = require('./middleware');
const { getDb } = require('../db/database');
const { logStep } = require('../utils/logger');
const { sendVerificationEmail, sendPasswordResetEmail } = require('../utils/mailer');

const BCRYPT_ROUNDS = 12;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

// ─── Token helpers ─────────────────────────────
const VERIFY_TOKEN_TTL_HOURS = 24;
const RESET_TOKEN_TTL_HOURS = 1;

function generateToken() {
  return crypto.randomBytes(32).toString('hex');  // 64 hex chars
}

function expiryHoursFromNow(hours) {
  const d = new Date();
  d.setHours(d.getHours() + hours);
  return d.toISOString();
}

// ─── Validation helpers ────────────────────────
const USERNAME_REGEX = /^[a-zA-Z0-9]{3,20}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 6;

function validateRegisterInput(body) {
  const errors = [];
  if (!body.username || !USERNAME_REGEX.test(body.username)) {
    errors.push('Username must be 3-20 alphanumeric characters');
  }
  if (!body.email || !EMAIL_REGEX.test(body.email)) {
    errors.push('Valid email is required');
  }
  if (!body.password || body.password.length < MIN_PASSWORD_LENGTH) {
    errors.push(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  return errors;
}

// ─── Helper: set refresh cookie ────────────────
function setRefreshCookie(res, token) {
  res.cookie('rpdl_refresh', token, {
    httpOnly: true,
    secure: IS_PRODUCTION,
    sameSite: 'strict',
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    path: '/',
  });
}

// ─── Helper: get today's date string ──────────
function todayStr() {
  return new Date().toISOString().slice(0, 10); // 'YYYY-MM-DD'
}

// ─── Helper: compute refresh token expiry ─────
function refreshExpiry() {
  const d = new Date();
  d.setDate(d.getDate() + 7);
  return d.toISOString();
}

// ================================================================
// POST /api/auth/register
// ================================================================
router.post('/register', async (req, res) => {
  try {
    const { username, email, password } = req.body;

    // Validate input
    const errors = validateRegisterInput(req.body);
    if (errors.length > 0) {
      return res.status(400).json({ error: errors.join('. ') });
    }

    const db = getDb();

    // Check duplicate username
    const existingUser = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (existingUser) {
      return res.status(409).json({ error: 'Username already taken' });
    }

    // Check duplicate email
    const existingEmail = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existingEmail) {
      return res.status(409).json({ error: 'Email already registered' });
    }

    // Hash password & insert (with email verification token)
    const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const verifyToken = generateToken();
    const verifyExpires = expiryHoursFromNow(VERIFY_TOKEN_TTL_HOURS);
    const result = db.prepare(`
      INSERT INTO users (username, email, password, role, status, daily_limit, bandwidth_limit,
                         email_verify_token, email_verify_expires)
      VALUES (?, ?, ?, 'free', 'active', 5, 1610612736, ?, ?)
    `).run(username, email, hash, verifyToken, verifyExpires);

    // Initialize credits row
    db.prepare('INSERT OR IGNORE INTO credits (user_id, balance) VALUES (?, 0)').run(result.lastInsertRowid);

    logStep('AUTH', `✓ Registered: ${username} (${email})`);

    // Send verification email (non-blocking — don't fail register if mail fails)
    sendVerificationEmail(email, username, verifyToken).catch(err => {
      logStep('AUTH', `⚠️ Failed to send verification email to ${email}: ${err.message}`);
    });

    // Auto-login: generate tokens so user doesn't need to login again
    const newUser = db.prepare('SELECT id, username, email, role, status, daily_limit, force_pw_change, email_verified FROM users WHERE id = ?').get(result.lastInsertRowid);
    const accessToken = signAccessToken({ id: newUser.id, username: newUser.username, role: newUser.role, status: newUser.status });
    const refreshToken = signRefreshToken({ id: newUser.id });
    db.prepare('INSERT INTO refresh_tokens (user_id, token, expires_at) VALUES (?, ?, ?)').run(newUser.id, refreshToken, refreshExpiry());
    setRefreshCookie(res, refreshToken);

    return res.status(201).json({
      success: true,
      accessToken,
      user: {
        id: newUser.id,
        username: newUser.username,
        email: newUser.email,
        role: newUser.role,
        daily_limit: newUser.daily_limit,
        force_pw_change: newUser.force_pw_change,
        email_verified: newUser.email_verified,
      },
    });
  } catch (err) {
    logStep('AUTH', `✗ Register error: ${err.message}`);
    return res.status(500).json({ error: 'Registration failed' });
  }
});

// ================================================================
// POST /api/auth/login
// ================================================================
router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required' });
    }

    const db = getDb();

    // Find user
    const user = db.prepare(
      'SELECT id, username, email, password, role, status, daily_limit, force_pw_change, email_verified FROM users WHERE username = ?'
    ).get(username);

    if (!user) {
      logStep('AUTH', `✗ Login failed: user "${username}" not found`);
      return res.status(401).json({ error: 'Invalid username or password' });
    }

    // Check banned
    if (user.status === 'banned') {
      logStep('AUTH', `✗ Login blocked: "${username}" is banned`);
      return res.status(403).json({ error: 'Account banned' });
    }

    // Verify password
    const valid = await bcrypt.compare(password, user.password);
    if (!valid) {
      logStep('AUTH', `✗ Login failed: wrong password for "${username}"`);
      return res.status(401).json({ error: 'Invalid username or password' });
    }

    // Update last_login
    db.prepare("UPDATE users SET last_login = datetime('now') WHERE id = ?").run(user.id);

    // Cleanup old refresh tokens for this user
    db.prepare('DELETE FROM refresh_tokens WHERE user_id = ?').run(user.id);

    // Generate tokens
    const accessToken = signAccessToken({
      id: user.id,
      username: user.username,
      role: user.role,
      status: user.status,
    });

    const refreshToken = signRefreshToken({ id: user.id });

    // Store refresh token in DB
    db.prepare(
      'INSERT INTO refresh_tokens (user_id, token, expires_at) VALUES (?, ?, ?)'
    ).run(user.id, refreshToken, refreshExpiry());

    // Set httpOnly cookie
    setRefreshCookie(res, refreshToken);

    logStep('AUTH', `✓ Login: ${user.username} [${user.role}]`);

    return res.json({
      accessToken,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role,
        daily_limit: user.daily_limit,
        force_pw_change: user.force_pw_change,
        email_verified: user.email_verified,
      },
    });
  } catch (err) {
    logStep('AUTH', `✗ Login error: ${err.message}`);
    return res.status(500).json({ error: 'Login failed' });
  }
});

// ================================================================
// POST /api/auth/refresh
// ================================================================
router.post('/refresh', (req, res) => {
  try {
    const token = req.cookies?.rpdl_refresh;
    if (!token) {
      return res.status(401).json({ error: 'No refresh token' });
    }

    // Verify JWT signature + expiry
    let decoded;
    try {
      decoded = verifyRefreshToken(token);
    } catch (err) {
      return res.status(401).json({ error: 'Invalid or expired refresh token' });
    }

    const db = getDb();

    // Check token exists in DB and hasn't expired
    const storedToken = db.prepare(
      "SELECT id, user_id FROM refresh_tokens WHERE token = ? AND expires_at > datetime('now')"
    ).get(token);

    if (!storedToken) {
      return res.status(401).json({ error: 'Refresh token revoked or expired' });
    }

    // Get fresh user data
    const user = db.prepare(
      'SELECT id, username, email, role, status, daily_limit, force_pw_change, email_verified FROM users WHERE id = ?'
    ).get(storedToken.user_id);

    if (!user) {
      db.prepare('DELETE FROM refresh_tokens WHERE token = ?').run(token);
      return res.status(401).json({ error: 'User not found' });
    }

    // Check if banned — invalidate session
    if (user.status === 'banned') {
      db.prepare('DELETE FROM refresh_tokens WHERE user_id = ?').run(user.id);
      res.clearCookie('rpdl_refresh', { path: '/' });
      return res.status(403).json({ error: 'Account banned' });
    }

    // Issue new access token
    const accessToken = signAccessToken({
      id: user.id,
      username: user.username,
      role: user.role,
      status: user.status,
    });

    return res.json({
      accessToken,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role,
        daily_limit: user.daily_limit,
        force_pw_change: user.force_pw_change,
        email_verified: user.email_verified,
      },
    });
  } catch (err) {
    logStep('AUTH', `✗ Refresh error: ${err.message}`);
    return res.status(500).json({ error: 'Token refresh failed' });
  }
});

// ================================================================
// POST /api/auth/logout [authRequired]
// ================================================================
router.post('/logout', authRequired, (req, res) => {
  try {
    const db = getDb();

    // Delete all refresh tokens for this user
    db.prepare('DELETE FROM refresh_tokens WHERE user_id = ?').run(req.user.id);

    // Clear cookie
    res.clearCookie('rpdl_refresh', { path: '/' });

    logStep('AUTH', `✓ Logout: ${req.user.username}`);

    return res.json({ success: true });
  } catch (err) {
    logStep('AUTH', `✗ Logout error: ${err.message}`);
    return res.status(500).json({ error: 'Logout failed' });
  }
});

// ================================================================
// GET /api/auth/me [authRequired]
// ================================================================
router.get('/me', authRequired, (req, res) => {
  try {
    const db = getDb();

    // Fresh user data from DB
    const user = db.prepare(`
      SELECT id, username, email, role, status, daily_limit, force_pw_change, email_verified,
             bandwidth_used, bandwidth_limit, created_at, last_login, updated_at
      FROM users WHERE id = ?
    `).get(req.user.id);

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Get today's quota
    const today = todayStr();
    const quota = db.prepare(
      'SELECT links_used FROM daily_quota WHERE user_id = ? AND date = ?'
    ).get(user.id, today);

    const linksUsed = quota?.links_used || 0;
    const limit = user.daily_limit; // 0 = unlimited

    // Calculate tomorrow midnight UTC for reset time
    const tomorrow = new Date();
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    tomorrow.setUTCHours(0, 0, 0, 0);

    // Get active subscription (if any)
    const subscription = db.prepare(`
      SELECT plan, starts_at, expires_at, status FROM subscriptions
      WHERE user_id = ? AND status = 'active' ORDER BY expires_at DESC LIMIT 1
    `).get(user.id);

    // Get credits balance
    const credits = db.prepare('SELECT balance, total_spent FROM credits WHERE user_id = ?').get(user.id);

    let subInfo = null;
    if (subscription) {
      const expiresAt = new Date(subscription.expires_at);
      const daysLeft = Math.max(0, Math.ceil((expiresAt - Date.now()) / (24 * 60 * 60 * 1000)));
      subInfo = {
        plan: subscription.plan,
        starts_at: subscription.starts_at,
        expires_at: subscription.expires_at,
        days_left: daysLeft,
      };
    }

    return res.json({
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role,
        status: user.status,
        daily_limit: user.daily_limit,
        force_pw_change: user.force_pw_change,
        email_verified: user.email_verified,
        bandwidth_used: user.bandwidth_used,
        bandwidth_limit: user.bandwidth_limit,
        created_at: user.created_at,
        last_login: user.last_login,
        updated_at: user.updated_at,
      },
      quota: {
        used: linksUsed,
        limit,
        remaining: limit === 0 ? 'unlimited' : Math.max(0, limit - linksUsed),
        resets_at: tomorrow.toISOString(),
      },
      subscription: subInfo,
      credits: {
        balance: credits?.balance || 0,
        total_spent: credits?.total_spent || 0,
      },
    });
  } catch (err) {
    logStep('AUTH', `✗ Get profile error: ${err.message}`);
    return res.status(500).json({ error: 'Failed to get profile' });
  }
});

// ================================================================
// PUT /api/auth/me [authRequired]
// ================================================================
router.put('/me', authRequired, async (req, res) => {
  try {
    const { email, current_password, new_password } = req.body;
    const db = getDb();
    const userId = req.user.id;

    // Get current user data
    const user = db.prepare('SELECT id, password, email FROM users WHERE id = ?').get(userId);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    let updated = false;

    // Update email if provided
    if (email && email !== user.email) {
      if (!EMAIL_REGEX.test(email)) {
        return res.status(400).json({ error: 'Invalid email format' });
      }

      // Check duplicate
      const existing = db.prepare('SELECT id FROM users WHERE email = ? AND id != ?').get(email, userId);
      if (existing) {
        return res.status(409).json({ error: 'Email already in use' });
      }

      // Email changed: mark unverified + issue new verification token + send email
      const newToken = generateToken();
      const newExpires = expiryHoursFromNow(VERIFY_TOKEN_TTL_HOURS);
      db.prepare(`
        UPDATE users SET email = ?, email_verified = 0,
                         email_verify_token = ?, email_verify_expires = ?
        WHERE id = ?
      `).run(email, newToken, newExpires, userId);
      sendVerificationEmail(email, req.user.username, newToken).catch(err => {
        logStep('AUTH', `⚠️ Failed to send verification on email change to ${email}: ${err.message}`);
      });
      updated = true;
    }

    // Update password if provided
    if (new_password) {
      if (new_password.length < MIN_PASSWORD_LENGTH) {
        return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
      }

      if (!current_password) {
        return res.status(400).json({ error: 'Current password is required to set a new password' });
      }

      const valid = await bcrypt.compare(current_password, user.password);
      if (!valid) {
        return res.status(401).json({ error: 'Current password is incorrect' });
      }

      const hash = await bcrypt.hash(new_password, BCRYPT_ROUNDS);
      db.prepare('UPDATE users SET password = ?, force_pw_change = 0 WHERE id = ?').run(hash, userId);
      updated = true;
    }

    if (updated) {
      db.prepare("UPDATE users SET updated_at = datetime('now') WHERE id = ?").run(userId);
      logStep('AUTH', `✓ Profile updated: ${req.user.username}`);
    }

    return res.json({ success: true });
  } catch (err) {
    logStep('AUTH', `✗ Update profile error: ${err.message}`);
    return res.status(500).json({ error: 'Profile update failed' });
  }
});

// ================================================================
// GET /api/auth/verify-email?token=xxx (B2)
// Public — clicked from verification email
// ================================================================
router.get('/verify-email', (req, res) => {
  try {
    const { token } = req.query;
    if (!token || typeof token !== 'string') {
      return res.status(400).json({ error: 'Token is required' });
    }

    const db = getDb();
    const user = db.prepare(`
      SELECT id, username, email, email_verified, email_verify_expires
      FROM users WHERE email_verify_token = ?
    `).get(token);

    if (!user) {
      return res.status(400).json({ error: 'Invalid verification token' });
    }

    if (user.email_verified === 1) {
      return res.json({ success: true, already_verified: true });
    }

    if (user.email_verify_expires && new Date(user.email_verify_expires) < new Date()) {
      return res.status(400).json({ error: 'Verification link has expired. Please request a new one.' });
    }

    db.prepare(`
      UPDATE users
      SET email_verified = 1, email_verify_token = NULL, email_verify_expires = NULL,
          updated_at = datetime('now')
      WHERE id = ?
    `).run(user.id);

    logStep('AUTH', `✓ Email verified: ${user.username} (${user.email})`);
    return res.json({ success: true, username: user.username });
  } catch (err) {
    logStep('AUTH', `✗ Verify email error: ${err.message}`);
    return res.status(500).json({ error: 'Verification failed' });
  }
});

// ================================================================
// POST /api/auth/resend-verification [authRequired] (B2)
// ================================================================
router.post('/resend-verification', authRequired, async (req, res) => {
  try {
    const db = getDb();
    const user = db.prepare(
      'SELECT id, username, email, email_verified FROM users WHERE id = ?'
    ).get(req.user.id);

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (user.email_verified === 1) {
      return res.status(400).json({ error: 'Email is already verified' });
    }

    const token = generateToken();
    const expires = expiryHoursFromNow(VERIFY_TOKEN_TTL_HOURS);
    db.prepare(`
      UPDATE users SET email_verify_token = ?, email_verify_expires = ? WHERE id = ?
    `).run(token, expires, user.id);

    const result = await sendVerificationEmail(user.email, user.username, token);
    if (!result.ok) {
      return res.status(500).json({ error: 'Failed to send email. Please try again later.' });
    }

    logStep('AUTH', `✓ Resent verification: ${user.username} (${user.email})`);
    return res.json({ success: true, dev: result.dev });
  } catch (err) {
    logStep('AUTH', `✗ Resend verification error: ${err.message}`);
    return res.status(500).json({ error: 'Failed to resend verification' });
  }
});

// ================================================================
// POST /api/auth/forgot-password (B1) — Public
// Body: { email }
// Always returns success to avoid leaking which emails are registered.
// ================================================================
router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email || !EMAIL_REGEX.test(email)) {
      return res.status(400).json({ error: 'Valid email is required' });
    }

    const db = getDb();
    const user = db.prepare(
      'SELECT id, username, email FROM users WHERE email = ?'
    ).get(email);

    // Generic response — same whether or not email exists
    const genericResponse = {
      success: true,
      message: 'If that email is registered, you will receive a reset link shortly.',
    };

    if (!user) {
      // Don't leak. Log internally, return same response.
      logStep('AUTH', `⚠️ Forgot password requested for non-existent email: ${email}`);
      return res.json(genericResponse);
    }

    const token = generateToken();
    const expires = expiryHoursFromNow(RESET_TOKEN_TTL_HOURS);
    db.prepare(`
      UPDATE users SET password_reset_token = ?, password_reset_expires = ? WHERE id = ?
    `).run(token, expires, user.id);

    sendPasswordResetEmail(user.email, user.username, token).catch(err => {
      logStep('AUTH', `⚠️ Failed to send reset email to ${user.email}: ${err.message}`);
    });

    logStep('AUTH', `✓ Password reset requested: ${user.username} (${user.email})`);
    return res.json(genericResponse);
  } catch (err) {
    logStep('AUTH', `✗ Forgot password error: ${err.message}`);
    return res.status(500).json({ error: 'Request failed' });
  }
});

// ================================================================
// POST /api/auth/reset-password (B1 + B7) — Public
// Body: { token, new_password }
// On success: clears force_pw_change (recovers locked-out users) +
//             invalidates all refresh tokens for security.
// ================================================================
router.post('/reset-password', async (req, res) => {
  try {
    const { token, new_password } = req.body;
    if (!token || typeof token !== 'string') {
      return res.status(400).json({ error: 'Token is required' });
    }
    if (!new_password || new_password.length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
    }

    const db = getDb();
    const user = db.prepare(`
      SELECT id, username, email, password_reset_expires
      FROM users WHERE password_reset_token = ?
    `).get(token);

    if (!user) {
      return res.status(400).json({ error: 'Invalid or already-used reset token' });
    }

    if (user.password_reset_expires && new Date(user.password_reset_expires) < new Date()) {
      return res.status(400).json({ error: 'Reset link has expired. Please request a new one.' });
    }

    const hash = await bcrypt.hash(new_password, BCRYPT_ROUNDS);

    // Clear reset token + force_pw_change (B7: recover lockout) + invalidate sessions
    const tx = db.transaction(() => {
      db.prepare(`
        UPDATE users
        SET password = ?, force_pw_change = 0,
            password_reset_token = NULL, password_reset_expires = NULL,
            updated_at = datetime('now')
        WHERE id = ?
      `).run(hash, user.id);
      db.prepare('DELETE FROM refresh_tokens WHERE user_id = ?').run(user.id);
    });
    tx();

    logStep('AUTH', `✓ Password reset: ${user.username} (${user.email})`);
    return res.json({ success: true, username: user.username });
  } catch (err) {
    logStep('AUTH', `✗ Reset password error: ${err.message}`);
    return res.status(500).json({ error: 'Reset failed' });
  }
});

module.exports = router;
