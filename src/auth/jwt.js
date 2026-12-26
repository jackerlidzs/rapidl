/**
 * @module jwt
 * @description Sign and verify JWT access + refresh tokens.
 *
 * Access  token: short-lived (default 15m), stored in JS memory (XSS-safe).
 * Refresh token: long-lived (default 7d), stored as httpOnly cookie.
 *
 * Payload shape: { id, username, role, status }
 */

const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { resolveJwtSecretFile } = require('../shared/paths');

// ─── JWT Secret validation ─────────────────────────────
const UNSAFE_SECRETS = [
  'change-this-to-random-256bit-string',
  'secret', 'jwt_secret', 'mysecret', 'test',
  'password', '123456', 'changeme',
];

let JWT_SECRET = process.env.JWT_SECRET;
const IS_PROD = process.env.NODE_ENV === 'production';

/**
 * Development only: reuse one generated secret across restarts so refresh
 * tokens (and therefore login sessions) survive `npm start` restarts.
 */
function loadOrCreateDevSecret() {
  const secretFile = resolveJwtSecretFile();
  const readSaved = () => {
    try {
      const saved = fs.readFileSync(secretFile, 'utf8').trim();
      return saved.length >= 32 ? saved : null;
    } catch {
      return null;
    }
  };

  const existing = readSaved();
  if (existing) return { secret: existing, file: secretFile, persisted: true };

  try {
    fs.mkdirSync(path.dirname(secretFile), { recursive: true });
    const fresh = crypto.randomBytes(64).toString('hex');
    fs.writeFileSync(secretFile, fresh + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return { secret: fresh, file: secretFile, persisted: true };
  } catch {
    // Another process may have created it first, or the existing file is invalid
    const raced = readSaved();
    if (raced) return { secret: raced, file: secretFile, persisted: true };
    try {
      const fresh = crypto.randomBytes(64).toString('hex');
      fs.writeFileSync(secretFile, fresh + '\n', { encoding: 'utf8', mode: 0o600 });
      return { secret: fresh, file: secretFile, persisted: true };
    } catch {
      return { secret: crypto.randomBytes(64).toString('hex'), file: secretFile, persisted: false };
    }
  }
}

if (!JWT_SECRET) {
  if (IS_PROD) {
    throw new Error('FATAL: JWT_SECRET environment variable is required in production');
  }
  // Dev: persist an auto-generated secret so tokens survive restarts
  const devSecret = loadOrCreateDevSecret();
  JWT_SECRET = devSecret.secret;
  if (devSecret.persisted) {
    console.warn(`\n  WARNING: JWT_SECRET not set, using saved development secret (${devSecret.file}) — sessions survive restarts. Set JWT_SECRET in .env for production.\n`);
  } else {
    console.warn('\n  WARNING: JWT_SECRET not set and the development secret file could not be written — tokens will not survive restarts\n');
  }
} else if (UNSAFE_SECRETS.includes(JWT_SECRET.toLowerCase().trim())) {
  if (IS_PROD) {
    throw new Error(`FATAL: JWT_SECRET is a known weak/placeholder value ("${JWT_SECRET}"). Generate a secure random secret for production: node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"`);
  }
  console.warn(`\n⚠️  WARNING: JWT_SECRET is a known weak value ("${JWT_SECRET}"). Change it before deploying to production.\n`);
}

const ACCESS_EXPIRES = process.env.JWT_ACCESS_EXPIRES || '15m';
const REFRESH_EXPIRES = process.env.JWT_REFRESH_EXPIRES || '7d';
const CLOUD_FILE_EXPIRES = process.env.JWT_CLOUD_FILE_EXPIRES || '12h';

/**
 * Sign an access token (short-lived)
 * @param {{ id: number, username: string, role: string, status: string }} payload
 * @returns {string} JWT access token
 */
function signAccessToken(payload) {
  return jwt.sign(
    { id: payload.id, username: payload.username, role: payload.role, status: payload.status },
    JWT_SECRET,
    { expiresIn: ACCESS_EXPIRES }
  );
}

/**
 * Sign a refresh token (long-lived)
 * @param {{ id: number }} payload
 * @returns {string} JWT refresh token
 */
function signRefreshToken(payload) {
  return jwt.sign(
    { id: payload.id },
    JWT_SECRET,
    { expiresIn: REFRESH_EXPIRES }
  );
}

/**
 * Verify an access token
 * @param {string} token
 * @returns {{ id: number, username: string, role: string, status: string }} decoded payload
 * @throws {jwt.JsonWebTokenError|jwt.TokenExpiredError}
 */
function verifyAccessToken(token) {
  return jwt.verify(token, JWT_SECRET);
}

/**
 * Verify a refresh token
 * @param {string} token
 * @returns {{ id: number }} decoded payload
 * @throws {jwt.JsonWebTokenError|jwt.TokenExpiredError}
 */
function verifyRefreshToken(token) {
  return jwt.verify(token, JWT_SECRET);
}

/**
 * Sign a download token (short-lived, for /dl/:filename?token=xxx)
 * @param {{ id: number, role: string, filename: string }} payload
 * @returns {string} JWT download token
 */
function signDownloadToken(payload) {
  const waitSeconds = payload.wait_time || 0;
  const tokenPayload = {
    id: payload.id,
    role: payload.role,
    filename: payload.filename,
    purpose: 'dl',
  };

  // Server-side wait enforcement: token is not valid before wait time expires
  if (waitSeconds > 0) {
    tokenPayload.wait_until = Math.floor(Date.now() / 1000) + waitSeconds;
  }

  return jwt.sign(tokenPayload, JWT_SECRET, { expiresIn: '30m' });
}

/**
 * Verify a download token
 * @param {string} token
 * @returns {{ id: number, role: string, filename: string, purpose: string }}
 * @throws {jwt.JsonWebTokenError|jwt.TokenExpiredError}
 */
function verifyDownloadToken(token) {
  const decoded = jwt.verify(token, JWT_SECRET);
  if (decoded.purpose !== 'dl') {
    throw new Error('Invalid token purpose');
  }
  return decoded;
}

/**
 * Sign a dedicated token for streaming/downloading a saved cloud file.
 * Unlike the 15m access token, this stays valid long enough for a full
 * playback session (seek / Range requests).
 *
 * @param {{ id: number, fileId: string }} payload
 * @returns {string} JWT cloud-file token
 */
function signCloudFileToken(payload) {
  return jwt.sign(
    { id: payload.id, fileId: payload.fileId, purpose: 'cloud' },
    JWT_SECRET,
    { expiresIn: CLOUD_FILE_EXPIRES }
  );
}

/**
 * Verify a cloud-file token.
 * @param {string} token
 * @returns {{ id: number, fileId: string, purpose: string }}
 * @throws {jwt.JsonWebTokenError|jwt.TokenExpiredError}
 */
function verifyCloudFileToken(token) {
  const decoded = jwt.verify(token, JWT_SECRET);
  if (decoded.purpose !== 'cloud') {
    throw new Error('Invalid token purpose');
  }
  return decoded;
}

module.exports = { signAccessToken, signRefreshToken, verifyAccessToken, verifyRefreshToken, signDownloadToken, verifyDownloadToken, signCloudFileToken, verifyCloudFileToken };
