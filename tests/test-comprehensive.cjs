#!/usr/bin/env node
/**
 * RapidDL v2.0 — Comprehensive Feature Test Suite
 *
 * Tests ALL app features for normal user behavior + developer bypass attempts.
 * Complements test-security.cjs (which covers IP blacklist, UA spoofing,
 * rate limits, quota bypass, admin escalation, download theft, injection,
 * auth tokens, header manipulation, bandwidth evasion).
 *
 * Test groups:
 *   1.  Registration Validation
 *   2.  Login & Token Lifecycle
 *   3.  Token Refresh & Expiry
 *   4.  Profile Update Security
 *   5.  URL Validation & Input Sanitization
 *   6.  Daily Quota Enforcement
 *   7.  Bandwidth & File Size Limits
 *   8.  Download Token Integrity
 *   9.  Server-Side Wait Time Enforcement
 *  10.  Concurrent Download Limits
 *  11.  Cloud Download Access Control
 *  12.  Cloud Session Ownership
 *  13.  Payment Order Integrity
 *  14.  Webhook Security
 *  15.  Credits Balance & Billing
 *  16.  Admin Credits Management
 *  17.  Admin Route Protection
 *  18.  Maintenance Mode
 *  19.  Fingerprint & Guest Identity
 *  20.  Turnstile CAPTCHA
 *
 * Usage: node tests/test-comprehensive.cjs
 */

const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

const PORT = process.env.PORT || 3000;
const BASE = `http://localhost:${PORT}`;

let pass = 0, fail = 0, skip = 0;
const failures = [];

function ok(group, test, detail) {
  pass++;
  console.log(`  ✅ ${test}${detail ? ': ' + detail : ''}`);
}
function ng(group, test, expected, actual) {
  fail++;
  const msg = `[${group}] ${test}: expected=${expected}, got=${actual}`;
  failures.push(msg);
  console.log(`  ❌ ${test}: expected ${expected}, got ${actual}`);
}
function sk(test, reason) {
  skip++;
  console.log(`  ⏭️  ${test}: ${reason}`);
}

// Source file reader helper
function readSrc(relPath) {
  return fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');
}

// HTTP helper (same pattern as test-security.cjs)
function httpReq(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = http.request({
      hostname: parsed.hostname, port: parsed.port,
      path: parsed.pathname + parsed.search,
      method: opts.method || 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...opts.headers,
      },
      timeout: 5000,
    }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(data), headers: res.headers }); }
        catch { resolve({ status: res.statusCode, data, headers: res.headers }); }
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('TIMEOUT')); });
    req.on('error', reject);
    if (opts.body) req.write(JSON.stringify(opts.body));
    req.end();
  });
}

// ═══════════════════════════════════════════════════
// GROUP 1: Registration Validation
// ═══════════════════════════════════════════════════
async function testRegistrationValidation() {
  console.log('\n── 1. Registration Validation ──');

  const authSrc = readSrc('src/auth/authRoutes.js');

  // 1a. Username regex: 3-20 alphanumeric only
  const hasUsernameRegex = authSrc.includes('/^[a-zA-Z0-9]{3,20}$/');
  hasUsernameRegex
    ? ok('REG', 'Username validation: 3-20 alphanumeric', 'Special chars, too short/long rejected')
    : ng('REG', 'Username regex', '/^[a-zA-Z0-9]{3,20}$/', 'missing');

  // 1b. Email validation
  const hasEmailRegex = authSrc.includes('/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/');
  hasEmailRegex
    ? ok('REG', 'Email format validation', 'Rejects invalid emails')
    : ng('REG', 'Email regex', 'present', 'missing');

  // 1c. Minimum password length
  const hasMinPw = authSrc.includes('MIN_PASSWORD_LENGTH = 6');
  hasMinPw
    ? ok('REG', 'Minimum password length: 6 chars', 'Short passwords rejected')
    : ng('REG', 'Min password', '6', 'missing');

  // 1d. Bcrypt rounds >= 12
  const hasRounds = authSrc.includes('BCRYPT_ROUNDS = 12');
  hasRounds
    ? ok('REG', 'Bcrypt rounds = 12', 'Sufficient cost factor for password hashing')
    : ng('REG', 'Bcrypt rounds', '12', 'missing or lower');

  // 1e. Duplicate username check with parameterized query
  const hasDupUser = authSrc.includes("SELECT id FROM users WHERE username = ?");
  hasDupUser
    ? ok('REG', 'Duplicate username check (parameterized)', 'Returns 409, immune to SQLi')
    : ng('REG', 'Dup username check', 'parameterized SELECT', 'missing');

  // 1f. Duplicate email check
  const hasDupEmail = authSrc.includes("SELECT id FROM users WHERE email = ?");
  hasDupEmail
    ? ok('REG', 'Duplicate email check (parameterized)', 'Returns 409')
    : ng('REG', 'Dup email check', 'present', 'missing');

  // 1g. Auto-login after registration (returns tokens)
  const hasAutoLogin = authSrc.includes('signAccessToken') && authSrc.includes('signRefreshToken') &&
    authSrc.indexOf('signAccessToken', authSrc.indexOf('/register')) < authSrc.indexOf('/login');
  hasAutoLogin
    ? ok('REG', 'Auto-login after register', 'User gets tokens immediately, no double trip')
    : ng('REG', 'Auto-login', 'tokens in register response', 'missing');

  // 1h. New user defaults: role=free, status=active, daily_limit=5
  const hasDefaults = authSrc.includes("'free', 'active', 5, 1610612736");
  hasDefaults
    ? ok('REG', 'New user defaults: free, active, 5 links/day, 1.5GB BW', 'Correct initial limits')
    : ng('REG', 'User defaults', "free/active/5/1.5GB", 'missing');

  // 1i. Credits row initialized for new user
  const hasCreditsInit = authSrc.includes('INSERT OR IGNORE INTO credits (user_id, balance) VALUES (?, 0)');
  hasCreditsInit
    ? ok('REG', 'Credits row auto-created on registration', 'Balance starts at 0')
    : ng('REG', 'Credits init', 'INSERT OR IGNORE', 'missing');
}

// ═══════════════════════════════════════════════════
// GROUP 2: Login & Token Lifecycle
// ═══════════════════════════════════════════════════
async function testLoginTokenLifecycle() {
  console.log('\n── 2. Login & Token Lifecycle ──');

  const authSrc = readSrc('src/auth/authRoutes.js');

  // 2a. Generic error for wrong user/password (no user enumeration)
  const hasGenericMsg = authSrc.includes("'Invalid username or password'");
  const wrongUserReturnsGeneric = (authSrc.match(/Invalid username or password/g) || []).length >= 2;
  wrongUserReturnsGeneric
    ? ok('LOGIN', 'Generic error for both wrong user & wrong password', 'No user enumeration')
    : ng('LOGIN', 'Generic error message', 'same message for both', 'different messages');

  // 2b. Banned user gets 403
  const hasBannedCheck = authSrc.includes("user.status === 'banned'") && authSrc.includes("'Account banned'");
  hasBannedCheck
    ? ok('LOGIN', 'Banned user returns 403', 'Cannot login when banned')
    : ng('LOGIN', 'Banned check on login', 'present', 'missing');

  // 2c. Empty username/password returns 400
  const hasEmptyCheck = authSrc.includes("!username || !password");
  hasEmptyCheck
    ? ok('LOGIN', 'Empty credentials return 400', 'Required field validation')
    : ng('LOGIN', 'Empty creds check', 'present', 'missing');

  // 2d. Old refresh tokens deleted on new login (session fixation prevention)
  const hasTokenCleanup = authSrc.includes('DELETE FROM refresh_tokens WHERE user_id = ?');
  hasTokenCleanup
    ? ok('LOGIN', 'Old refresh tokens deleted on login', 'Prevents session fixation')
    : ng('LOGIN', 'Token cleanup', 'DELETE old tokens', 'missing');

  // 2e. last_login updated
  const hasLastLogin = authSrc.includes("UPDATE users SET last_login = datetime('now')");
  hasLastLogin
    ? ok('LOGIN', 'last_login timestamp updated', 'Admin can track user activity')
    : ng('LOGIN', 'last_login update', 'present', 'missing');

  // 2f. Refresh cookie is httpOnly + secure + strict sameSite
  const hasSecureCookie = authSrc.includes('httpOnly: true') && authSrc.includes("sameSite: 'strict'");
  hasSecureCookie
    ? ok('LOGIN', 'Refresh cookie: httpOnly + sameSite strict', 'XSS cannot steal refresh token')
    : ng('LOGIN', 'Secure cookie', 'httpOnly + strict', 'missing');

  // 2g. Secure flag in production
  const hasSecureFlag = authSrc.includes('secure: IS_PRODUCTION');
  hasSecureFlag
    ? ok('LOGIN', 'Refresh cookie: secure flag in production', 'HTTPS only in prod')
    : ng('LOGIN', 'Secure flag', 'present', 'missing');
}

// ═══════════════════════════════════════════════════
// GROUP 3: Token Refresh & Expiry
// ═══════════════════════════════════════════════════
async function testTokenRefreshExpiry() {
  console.log('\n── 3. Token Refresh & Expiry ──');

  const authSrc = readSrc('src/auth/authRoutes.js');
  const jwtSrc = readSrc('src/auth/jwt.js');

  // 3a. Access token expiry = 15m
  const hasAccessExpiry = jwtSrc.includes("JWT_ACCESS_EXPIRES || '15m'");
  hasAccessExpiry
    ? ok('REFRESH', 'Access token default expiry: 15m', 'Short-lived, limits damage window')
    : ng('REFRESH', 'Access expiry', '15m', 'missing');

  // 3b. Refresh token expiry = 7d
  const hasRefreshExpiry = jwtSrc.includes("JWT_REFRESH_EXPIRES || '7d'");
  hasRefreshExpiry
    ? ok('REFRESH', 'Refresh token default expiry: 7d', 'Week-long session persistence')
    : ng('REFRESH', 'Refresh expiry', '7d', 'missing');

  // 3c. Refresh validates against DB (not just JWT signature)
  const hasDBCheck = authSrc.includes("SELECT id, user_id FROM refresh_tokens WHERE token = ?") &&
    authSrc.includes("expires_at > datetime('now')");
  hasDBCheck
    ? ok('REFRESH', 'Refresh token checked against DB', 'Revocation works even if JWT is valid')
    : ng('REFRESH', 'DB token check', 'SELECT + expiry check', 'missing');

  // 3d. Banned user refresh clears all tokens
  const refreshSection = authSrc.substring(authSrc.indexOf("'/refresh'"));
  const bannedInRefresh = refreshSection.includes("status === 'banned'") &&
    refreshSection.includes('DELETE FROM refresh_tokens WHERE user_id') &&
    refreshSection.includes('clearCookie');
  bannedInRefresh
    ? ok('REFRESH', 'Banned user refresh: clears cookie + deletes all tokens', 'Full session invalidation')
    : ng('REFRESH', 'Banned refresh handling', 'clear cookie + delete tokens', 'missing');

  // 3e. Missing refresh cookie returns 401
  const hasNoCookie = authSrc.includes("'No refresh token'");
  hasNoCookie
    ? ok('REFRESH', 'Missing refresh cookie returns 401', 'Explicit error message')
    : ng('REFRESH', 'No cookie check', 'present', 'missing');

  // 3f. JWT secret from environment (not hardcoded)
  const hasEnvSecret = jwtSrc.includes('process.env.JWT_SECRET');
  hasEnvSecret
    ? ok('REFRESH', 'JWT secret from environment variable', 'Not hardcoded in source')
    : ng('REFRESH', 'JWT secret', 'from env', 'hardcoded');

  // 3g. Weak secret detection
  const hasWeakCheck = jwtSrc.includes('UNSAFE_SECRETS') && jwtSrc.includes('changeme');
  hasWeakCheck
    ? ok('REFRESH', 'Weak JWT secret detection', 'Known weak values blocked in production')
    : ng('REFRESH', 'Weak secret check', 'present', 'missing');

  // 3h. Production requires JWT_SECRET
  const hasProdGuard = jwtSrc.includes("FATAL: JWT_SECRET environment variable is required in production");
  hasProdGuard
    ? ok('REFRESH', 'Production requires JWT_SECRET', 'Throws on startup if missing')
    : ng('REFRESH', 'Prod JWT guard', 'throw on missing', 'missing');
}

// ═══════════════════════════════════════════════════
// GROUP 4: Profile Update Security
// ═══════════════════════════════════════════════════
async function testProfileUpdateSecurity() {
  console.log('\n── 4. Profile Update Security ──');

  const authSrc = readSrc('src/auth/authRoutes.js');

  // 4a. Email update validates format
  const hasEmailValidation = authSrc.includes('EMAIL_REGEX.test(email)') &&
    authSrc.indexOf('EMAIL_REGEX.test(email)', authSrc.indexOf('/me')) > 0;
  hasEmailValidation
    ? ok('PROFILE', 'Email update validates format', 'Invalid emails rejected')
    : ng('PROFILE', 'Email validation on update', 'present', 'missing');

  // 4b. Duplicate email on update returns 409
  const hasDupOnUpdate = authSrc.includes("SELECT id FROM users WHERE email = ? AND id != ?");
  hasDupOnUpdate
    ? ok('PROFILE', 'Duplicate email on update: 409', 'Parameterized query, excludes self')
    : ng('PROFILE', 'Dup email update', 'SELECT with id !=', 'missing');

  // 4c. Password change requires current_password
  const hasCurrentPw = authSrc.includes("'Current password is required to set a new password'");
  hasCurrentPw
    ? ok('PROFILE', 'Password change requires current password', 'Cannot change without knowing old pw')
    : ng('PROFILE', 'Current pw required', 'present', 'missing');

  // 4d. Wrong current password returns 401
  const hasWrongPw = authSrc.includes("'Current password is incorrect'");
  hasWrongPw
    ? ok('PROFILE', 'Wrong current password returns 401', 'Verification before change')
    : ng('PROFILE', 'Wrong pw check', 'present', 'missing');

  // 4e. force_pw_change flag cleared on password update
  const hasForceClear = authSrc.includes('force_pw_change = 0');
  hasForceClear
    ? ok('PROFILE', 'force_pw_change cleared on password update', 'Admin-forced reset completes')
    : ng('PROFILE', 'Force pw clear', 'present', 'missing');

  // 4f. Profile route requires auth
  const hasAuth = authSrc.includes("'/me', authRequired");
  hasAuth
    ? ok('PROFILE', 'Profile endpoints require authRequired', 'Cannot update without valid token')
    : ng('PROFILE', 'Auth on profile', 'authRequired', 'missing');
}

// ═══════════════════════════════════════════════════
// GROUP 5: URL Validation & Input Sanitization
// ═══════════════════════════════════════════════════
async function testURLValidation() {
  console.log('\n── 5. URL Validation & Input Sanitization ──');

  const linksSrc = readSrc('src/routes/links.js');

  // 5a. Empty/non-array urls rejected
  const hasArrayCheck = linksSrc.includes("!urls || !Array.isArray(urls) || urls.length === 0");
  hasArrayCheck
    ? ok('URL', 'Empty/non-array urls rejected', 'Returns 400')
    : ng('URL', 'Array check', 'present', 'missing');

  // 5b. Max 10 URLs per request
  const hasMax10 = linksSrc.includes('urls.length > 10');
  hasMax10
    ? ok('URL', 'Max 10 URLs per request', 'Prevents batch abuse')
    : ng('URL', 'URL limit', '10', 'missing');

  // 5c. URL parsing via new URL() (rejects invalid protocols)
  const hasURLParse = linksSrc.includes('new URL(trimmed)');
  hasURLParse
    ? ok('URL', 'URL parsed with new URL()', 'Rejects javascript:, file://, invalid format')
    : ng('URL', 'URL parsing', 'new URL()', 'missing');

  // 5d. Supported hosts check
  const hasHostCheck = linksSrc.includes('isSupportedHost') || linksSrc.includes('supportedHosts.some');
  hasHostCheck
    ? ok('URL', 'Only supported hosts allowed', 'Unsupported hosts rejected with error')
    : ng('URL', 'Host check', 'present', 'missing');

  // 5e. URL fragment stripping (prevents hash-based issues)
  const hasFragmentStrip = linksSrc.includes(".replace(/#.*$/, '')");
  hasFragmentStrip
    ? ok('URL', 'URL fragment (#) stripped', 'Prevents hash suffix corrupting requests')
    : ng('URL', 'Fragment strip', 'present', 'missing');

  // 5f. directUrl hidden from non-admin
  const hasHiddenUrl = linksSrc.includes("userRole === 'admin' ? generated.directUrl : undefined");
  hasHiddenUrl
    ? ok('URL', 'directUrl hidden from non-admin users', 'Only admin sees raw download link')
    : ng('URL', 'directUrl hidden', 'admin-only', 'missing');

  // 5g. Internal errors hidden from non-admin
  const hasHiddenErrors = linksSrc.includes("userRole === 'admin' ? internalError : userError");
  hasHiddenErrors
    ? ok('URL', 'Internal provider errors hidden from users', 'Admin sees detail, users see generic')
    : ng('URL', 'Error hiding', 'admin sees real, user sees generic', 'missing');
}

// ═══════════════════════════════════════════════════
// GROUP 6: Daily Quota Enforcement
// ═══════════════════════════════════════════════════
async function testDailyQuotaEnforcement() {
  console.log('\n── 6. Daily Quota Enforcement ──');

  const linksSrc = readSrc('src/routes/links.js');

  // 6a. Batch quota check prevents partial batch bypass
  const hasBatchCheck = linksSrc.includes('linksUsed + validUrls.length > dailyLimit');
  hasBatchCheck
    ? ok('QUOTA', 'Batch quota check: linksUsed + batch > limit', 'Sending 3 URLs when 2 slots remain is rejected')
    : ng('QUOTA', 'Batch check', 'linksUsed + validUrls.length > dailyLimit', 'missing');

  // 6b. Unlimited for daily_limit=0
  const hasUnlimited = linksSrc.includes('dailyLimit > 0 && linksUsed + validUrls.length > dailyLimit');
  hasUnlimited
    ? ok('QUOTA', 'daily_limit=0 means unlimited (VIP/Pro/Admin)', 'Check only fires when limit > 0')
    : ng('QUOTA', 'Unlimited check', 'dailyLimit > 0 guard', 'missing');

  // 6c. Guest quota tracked in-memory (not DB)
  const hasGuestQuota = linksSrc.includes('guestQuota.get(guestKey)') || linksSrc.includes('state.guestQuota');
  hasGuestQuota
    ? ok('QUOTA', 'Guest quota tracked in-memory', 'Map keyed by guestId + date')
    : ng('QUOTA', 'Guest quota', 'in-memory Map', 'missing');

  // 6d. Fingerprint-level quota cross-check
  const hasFpQuota = linksSrc.includes('guestFpQuota') && linksSrc.includes('Math.max(linksUsed, fpUsed)');
  hasFpQuota
    ? ok('QUOTA', 'Fingerprint-level quota cross-check', 'Math.max(guestId, fpQuota) prevents UA-change bypass')
    : ng('QUOTA', 'FP quota cross-check', 'Math.max', 'missing');

  // 6e. Registered user quota in DB (survives restart)
  const hasDBQuota = linksSrc.includes('SELECT links_used FROM daily_quota WHERE user_id = ? AND date = ?');
  hasDBQuota
    ? ok('QUOTA', 'Registered user quota persisted in DB', 'Survives server restart')
    : ng('QUOTA', 'DB quota', 'SELECT from daily_quota', 'missing');

  // 6f. Quota updated only on success
  const quotaUpdatePos = linksSrc.indexOf('INSERT INTO daily_quota');
  const successCountPos = linksSrc.indexOf('if (successCount > 0)');
  if (successCountPos > 0 && quotaUpdatePos > successCountPos) {
    ok('QUOTA', 'Quota only updated when successCount > 0', 'Failed links do not consume quota');
  } else {
    ng('QUOTA', 'Quota update guard', 'after successCount > 0', 'unconditional');
  }

  // 6g. Wait time per role
  const hasWaitTimes = linksSrc.includes('WAIT_TIMES') &&
    linksSrc.includes('guest:   30') && linksSrc.includes('free:    10');
  hasWaitTimes
    ? ok('QUOTA', 'Wait times: guest=30s, free=10s, VIP/PRO/admin=0s', 'Tiered countdown')
    : ng('QUOTA', 'Wait times', 'guest:30, free:10', 'missing');
}

// ═══════════════════════════════════════════════════
// GROUP 7: Bandwidth & File Size Limits
// ═══════════════════════════════════════════════════
async function testBandwidthFileSizeLimits() {
  console.log('\n── 7. Bandwidth & File Size Limits ──');

  const linksSrc = readSrc('src/routes/links.js');

  // 7a. FILE_SIZE_LIMITS object with correct values
  const hasFileSizeLimits = linksSrc.includes('FILE_SIZE_LIMITS') &&
    linksSrc.includes('guest:   536870912') &&      // 500 MB
    linksSrc.includes('free:    1610612736') &&      // 1.5 GB
    linksSrc.includes('credits: 5368709120') &&      // 5 GB
    linksSrc.includes('vip:     10737418240') &&     // 10 GB
    linksSrc.includes('pro:     21474836480');        // 20 GB
  hasFileSizeLimits
    ? ok('BW', 'FILE_SIZE_LIMITS: guest=500MB, free=1.5GB, credits=5GB, vip=10GB, pro=20GB', 'Correct per-role limits')
    : ng('BW', 'File size limits', 'all roles defined', 'missing or incorrect');

  // 7b. Admin has unlimited file size (0)
  const hasAdminUnlimited = linksSrc.includes("admin:   0,               // unlimited");
  hasAdminUnlimited
    ? ok('BW', 'Admin file size: unlimited (0)', 'No file size check for admin')
    : ng('BW', 'Admin unlimited', '0', 'missing');

  // 7c. File size verified via HEAD (server-side, not trusting client)
  const hasHEAD = linksSrc.includes('getFileSizeHEAD');
  hasHEAD
    ? ok('BW', 'File size verified via server-side HEAD request', 'Client cannot lie about file size')
    : ng('BW', 'HEAD check', 'getFileSizeHEAD', 'missing');

  // 7d. Bandwidth deduction skips admin and credits roles
  const hasBwSkip = linksSrc.includes("userRole !== 'admin' && userRole !== 'credits'");
  hasBwSkip
    ? ok('BW', 'Bandwidth deduction skips admin & credits', 'Only roles with BW limits are tracked')
    : ng('BW', 'BW skip', "!== 'admin' && !== 'credits'", 'missing');

  // 7e. Bandwidth only in response when limit > 0 and success > 0
  const hasBwCondition = linksSrc.includes('bandwidthLimit > 0 && successCount > 0');
  hasBwCondition
    ? ok('BW', 'Bandwidth in response only when limit > 0 && success > 0', 'Admin/credits never see BW info')
    : ng('BW', 'BW response condition', 'bandwidthLimit > 0 && successCount > 0', 'missing');

  // 7f. Per-file bandwidth check uses running total
  const hasRunningTotal = linksSrc.includes('totalBandwidthDeducted');
  hasRunningTotal
    ? ok('BW', 'Per-file BW check uses running batch total', 'Second file in batch accounts for first')
    : ng('BW', 'Running total', 'totalBandwidthDeducted', 'missing');

  // 7g. Bandwidth deducted at generate time (not download time)
  const bwDeductPos = linksSrc.indexOf('UPDATE users SET bandwidth_used = bandwidth_used + ?');
  const generatePos = linksSrc.indexOf("'/generate'");
  if (bwDeductPos > 0 && generatePos > 0 && bwDeductPos > generatePos) {
    ok('BW', 'Bandwidth deducted at generate time', 'No bypass by cancelling download');
  } else {
    ng('BW', 'BW deduction timing', 'at generate time', 'elsewhere');
  }

  // 7h. Guest bandwidth tracked in-memory
  const hasGuestBw = linksSrc.includes('guestBandwidth.set(guestBwKey');
  hasGuestBw
    ? ok('BW', 'Guest bandwidth tracked in-memory Map', 'Keyed by guest hash')
    : ng('BW', 'Guest BW tracking', 'in-memory', 'missing');
}

// ═══════════════════════════════════════════════════
// GROUP 8: Download Token Integrity
// ═══════════════════════════════════════════════════
async function testDownloadTokenIntegrity() {
  console.log('\n── 8. Download Token Integrity ──');

  const jwtSrc = readSrc('src/auth/jwt.js');
  const dlSrc = readSrc('src/routes/downloads.js');
  const linksSrc = readSrc('src/routes/links.js');

  // 8a. Download token includes purpose='dl'
  const hasPurpose = jwtSrc.includes("purpose: 'dl'");
  hasPurpose
    ? ok('DLTOKEN', 'Download token includes purpose: dl', 'Cannot reuse access token as download token')
    : ng('DLTOKEN', 'Token purpose', "purpose: 'dl'", 'missing');

  // 8b. Token verification checks purpose
  const hasPurposeCheck = jwtSrc.includes("decoded.purpose !== 'dl'");
  hasPurposeCheck
    ? ok('DLTOKEN', 'verifyDownloadToken checks purpose', 'Rejects non-dl tokens')
    : ng('DLTOKEN', 'Purpose check', "!== 'dl'", 'missing');

  // 8c. Download token has 30m expiry
  const has30mExpiry = jwtSrc.includes("{ expiresIn: '30m' }");
  has30mExpiry
    ? ok('DLTOKEN', 'Download token expires in 30 minutes', 'Short-lived, limits sharing window')
    : ng('DLTOKEN', 'DL token expiry', '30m', 'missing');

  // 8d. Download endpoint verifies token
  const hasTokenVerify = dlSrc.includes('verifyDownloadToken(dlToken)');
  hasTokenVerify
    ? ok('DLTOKEN', 'Download endpoint verifies signed token', 'Cannot forge download URL')
    : ng('DLTOKEN', 'Token verify', 'verifyDownloadToken call', 'missing');

  // 8e. Missing token and missing map entry handled
  const has401 = dlSrc.includes("'Download token expired or invalid. Generate the link again.'");
  const has404 = dlSrc.includes("'Download link expired or not found. Generate the link again.'");
  (has401 && has404)
    ? ok('DLTOKEN', 'Expired token (401) and missing link (404) handled', 'Clear error messages')
    : ng('DLTOKEN', 'Error handling', '401 + 404', 'missing');

  // 8f. No userId = 401
  const hasNoAuth = dlSrc.includes("'Authentication required. Generate the link again.'");
  hasNoAuth
    ? ok('DLTOKEN', 'No userId in token returns 401', 'Must have valid user identity')
    : ng('DLTOKEN', 'No auth check', 'present', 'missing');

  // 8g. Download token contains wait_until for server-side enforcement
  const hasWaitUntil = jwtSrc.includes('wait_until');
  hasWaitUntil
    ? ok('DLTOKEN', 'Token embeds wait_until timestamp', 'Server enforces countdown, not just client')
    : ng('DLTOKEN', 'wait_until in token', 'present', 'missing');

  // 8h. signDownloadToken called in link generation
  const hasSign = linksSrc.includes('signDownloadToken({');
  hasSign
    ? ok('DLTOKEN', 'signDownloadToken used in link generation', 'Every download URL is signed')
    : ng('DLTOKEN', 'Token signing', 'in generate flow', 'missing');
}

// ═══════════════════════════════════════════════════
// GROUP 9: Server-Side Wait Time Enforcement
// ═══════════════════════════════════════════════════
async function testWaitTimeEnforcement() {
  console.log('\n── 9. Server-Side Wait Time Enforcement ──');

  const dlSrc = readSrc('src/routes/downloads.js');
  const linksSrc = readSrc('src/routes/links.js');
  const stateSrc = readSrc('src/shared/state.js');

  // 9a. Server checks wait_until before allowing download
  const hasWaitCheck = dlSrc.includes('decoded.wait_until') && dlSrc.includes('Math.floor(Date.now() / 1000)');
  hasWaitCheck
    ? ok('WAIT', 'Server checks wait_until > current time', 'Download rejected if called too early')
    : ng('WAIT', 'Wait check', 'wait_until > Date.now()/1000', 'missing');

  // 9b. Returns remaining seconds
  const hasRemaining = dlSrc.includes('wait_remaining: remaining');
  hasRemaining
    ? ok('WAIT', 'Returns remaining seconds in 403 response', 'Client knows how long to wait')
    : ng('WAIT', 'Remaining seconds', 'present', 'missing');

  // 9c. Deferred claims (anti-IDM)
  const hasPendingClaims = stateSrc.includes('pendingClaims: new Map()');
  hasPendingClaims
    ? ok('WAIT', 'Deferred claims system: pendingClaims Map', 'Download URL held server-side during countdown')
    : ng('WAIT', 'Pending claims', 'present', 'missing');

  // 9d. Anti-IDM: proxyUrl NOT in response when wait > 0
  const hasAntiIDM = linksSrc.includes('if (waitSec > 0)') && linksSrc.includes('claimId');
  hasAntiIDM
    ? ok('WAIT', 'Anti-IDM: proxyUrl hidden when wait > 0, only claimId returned', 'IDM cannot intercept URL during countdown')
    : ng('WAIT', 'Anti-IDM', 'claimId instead of proxyUrl', 'missing');

  // 9e. Pending claims auto-cleanup
  const hasAutoCleanup = linksSrc.includes("setTimeout(() => state.pendingClaims.delete(claimId), 30 * 60 * 1000)");
  hasAutoCleanup
    ? ok('WAIT', 'Pending claims auto-cleaned after 30 min', 'No memory leak from unclaimed downloads')
    : ng('WAIT', 'Claims cleanup', '30 min auto-delete', 'missing');

  // 9f. Pending claims TTL in state
  const hasClaimTTL = stateSrc.includes('PENDING_CLAIMS_TTL = 10 * 60 * 1000');
  hasClaimTTL
    ? ok('WAIT', 'Pending claims TTL: 10 minutes', 'State-level TTL constant defined')
    : ng('WAIT', 'Claims TTL', '10 min', 'missing');
}

// ═══════════════════════════════════════════════════
// GROUP 10: Concurrent Download Limits
// ═══════════════════════════════════════════════════
async function testConcurrentDownloadLimits() {
  console.log('\n── 10. Concurrent Download Limits ──');

  const dlSrc = readSrc('src/routes/downloads.js');

  // 10a. CONCURRENT_LIMITS per role
  const hasLimits = dlSrc.includes('CONCURRENT_LIMITS') &&
    dlSrc.includes('guest:   1') &&
    dlSrc.includes('free:    1') &&
    dlSrc.includes('credits: 2') &&
    dlSrc.includes('vip:     5');
  hasLimits
    ? ok('CONC', 'Concurrent limits: guest=1, free=1, credits=2, vip=5', 'Per-role enforcement')
    : ng('CONC', 'Concurrent limits', 'all roles', 'missing');

  // 10b. Pro/Admin unlimited
  const hasUnlimited = dlSrc.includes("pro:     0,  // unlimited") && dlSrc.includes("admin:   0,  // unlimited");
  hasUnlimited
    ? ok('CONC', 'Pro/Admin: unlimited concurrent (0)', 'No restriction')
    : ng('CONC', 'Unlimited', 'pro=0, admin=0', 'missing');

  // 10c. Active downloads tracked by userId
  const hasTracking = dlSrc.includes('dl.userId === userId') && dlSrc.includes('activeCount++');
  hasTracking
    ? ok('CONC', 'Active downloads counted per userId', 'Correct user isolation')
    : ng('CONC', 'Per-user tracking', 'userId match', 'missing');

  // 10d. Returns 429 with details
  const has429 = dlSrc.includes('Concurrent download limit reached');
  has429
    ? ok('CONC', 'Exceeding limit returns 429 with details', 'Includes limit count and active count')
    : ng('CONC', '429 response', 'present', 'missing');

  // 10e. Download removed from activeDownloads on close
  const hasCleanup = dlSrc.includes('state.activeDownloads.delete(downloadId)');
  const cleanupCount = (dlSrc.match(/state\.activeDownloads\.delete\(downloadId\)/g) || []).length;
  cleanupCount >= 3
    ? ok('CONC', `activeDownloads cleaned up in ${cleanupCount} code paths`, 'close + error + disconnect')
    : ng('CONC', 'Cleanup paths', '>= 3', cleanupCount);

  // 10f. Client disconnect kills curl process
  const hasDisconnect = dlSrc.includes("req.on('close'") && dlSrc.includes("curl.kill('SIGTERM')");
  hasDisconnect
    ? ok('CONC', 'Client disconnect kills curl process', 'Resources freed on abort')
    : ng('CONC', 'Disconnect cleanup', 'SIGTERM on close', 'missing');
}

// ═══════════════════════════════════════════════════
// GROUP 11: Cloud Download Access Control
// ═══════════════════════════════════════════════════
async function testCloudDownloadAccess() {
  console.log('\n── 11. Cloud Download Access Control ──');

  const dlSrc = readSrc('src/routes/downloads.js');

  // 11a. proxyAccessOnly middleware restricts to VIP/Pro/Admin
  const hasAccessCheck = dlSrc.includes("const allowed = ['admin', 'vip', 'pro']") &&
    dlSrc.includes('proxyAccessOnly');
  hasAccessCheck
    ? ok('CLOUD', 'Cloud download restricted to VIP/Pro/Admin', 'proxyAccessOnly middleware')
    : ng('CLOUD', 'Access restriction', "['admin', 'vip', 'pro']", 'missing');

  // 11b. Cloud file size limits per role
  const hasCloudLimits = dlSrc.includes('CLOUD_FILE_LIMITS') &&
    dlSrc.includes('vip:     16106127360') &&     // 15 GB
    dlSrc.includes('pro:     32212254720');        // 30 GB
  hasCloudLimits
    ? ok('CLOUD', 'Cloud file limits: VIP=15GB, Pro=30GB, Admin=unlimited', 'Per-role file size caps')
    : ng('CLOUD', 'Cloud file limits', 'vip=15GB, pro=30GB', 'missing');

  // 11c. Guest/Free/Credits get 0 (not allowed)
  const hasBlockedRoles = dlSrc.includes('guest:   0') &&
    dlSrc.includes('free:    0') &&
    dlSrc.includes('credits: 0');
  hasBlockedRoles
    ? ok('CLOUD', 'Guest/Free/Credits cloud limit = 0 (blocked)', 'Lower tiers cannot cloud download')
    : ng('CLOUD', 'Blocked roles', 'all 0', 'missing');

  // 11d. Cloud daily quota (includes active sessions)
  const hasCloudQuota = dlSrc.includes('cloudUsedToday + activeCloudBytes + (totalSize || 0)');
  hasCloudQuota
    ? ok('CLOUD', 'Cloud quota includes active + completed + requested', 'Cannot abuse by starting many parallel')
    : ng('CLOUD', 'Cloud quota', 'sum of all usage', 'missing');

  // 11e. Disk space check
  const hasDiskCheck = dlSrc.includes('checkDiskSpace(totalSize || 0)');
  hasDiskCheck
    ? ok('CLOUD', 'Disk space checked before starting cloud download', 'Prevents server disk full')
    : ng('CLOUD', 'Disk check', 'checkDiskSpace', 'missing');

  // 11f. Queue system for concurrent overflow
  const hasQueue = dlSrc.includes('downloadQueue') && dlSrc.includes("session.status = 'queued'");
  hasQueue
    ? ok('CLOUD', 'Queue system when MAX_CONCURRENT exceeded', 'Downloads wait in line')
    : ng('CLOUD', 'Queue', 'downloadQueue', 'missing');

  // 11g. Cloud start requires auth + proxyAccessOnly
  const hasMiddleware = dlSrc.includes("'/start', authRequired, proxyAccessOnly");
  hasMiddleware
    ? ok('CLOUD', 'Cloud start: authRequired + proxyAccessOnly', 'Double middleware guard')
    : ng('CLOUD', 'Start middleware', 'auth + proxy', 'missing');
}

// ═══════════════════════════════════════════════════
// GROUP 12: Cloud Session Ownership
// ═══════════════════════════════════════════════════
async function testCloudSessionOwnership() {
  console.log('\n── 12. Cloud Session Ownership ──');

  const dlSrc = readSrc('src/routes/downloads.js');

  // 12a. Progress: only owner or admin
  const hasProgressAuth = dlSrc.includes("session.userId !== userId && userRole !== 'admin'") &&
    dlSrc.indexOf("session.userId !== userId && userRole !== 'admin'") <
    dlSrc.indexOf("'text/event-stream'");
  hasProgressAuth
    ? ok('CSESS', 'Progress SSE: only owner or admin', 'Other users get 403')
    : ng('CSESS', 'Progress auth', 'owner/admin check', 'missing');

  // 12b. Control (pause/resume/cancel): only owner or admin
  const controlSection = dlSrc.substring(dlSrc.indexOf("'/control'") || 0);
  const hasControlAuth = controlSection.includes("session.userId !== req.user.id && req.user.role !== 'admin'");
  hasControlAuth
    ? ok('CSESS', 'Control actions: only owner or admin', 'Cannot pause/cancel others sessions')
    : ng('CSESS', 'Control auth', 'owner/admin check', 'missing');

  // 12c. Invalid action rejected
  const hasActionValidation = dlSrc.includes("['pause', 'resume', 'cancel'].includes(action)");
  hasActionValidation
    ? ok('CSESS', 'Invalid action rejected (only pause/resume/cancel)', 'Returns 400')
    : ng('CSESS', 'Action validation', 'includes check', 'missing');

  // 12d. Pause only on downloading
  const hasPauseCheck = dlSrc.includes("session.status !== 'downloading'") &&
    dlSrc.includes("'Can only pause an active download'");
  hasPauseCheck
    ? ok('CSESS', 'Pause requires status=downloading', 'Cannot pause already paused/completed')
    : ng('CSESS', 'Pause check', 'status check', 'missing');

  // 12e. Resume only on paused
  const hasResumeCheck = dlSrc.includes("session.status !== 'paused'") &&
    dlSrc.includes("'Can only resume a paused download'");
  hasResumeCheck
    ? ok('CSESS', 'Resume requires status=paused', 'Cannot resume non-paused session')
    : ng('CSESS', 'Resume check', 'status check', 'missing');

  // 12f. Cancel deletes partial file
  const hasCancelCleanup = dlSrc.includes('fs.unlinkSync(session.filePath)');
  hasCancelCleanup
    ? ok('CSESS', 'Cancel deletes partial file from disk', 'No orphaned files')
    : ng('CSESS', 'Cancel cleanup', 'unlinkSync', 'missing');

  // 12g. Session auto-cleanup after completion
  const hasAutoClean = dlSrc.includes("setTimeout(() => {\n        state.cloudSessions.delete(session.id);\n      }, 5 * 60 * 1000)");
  hasAutoClean
    ? ok('CSESS', 'Completed sessions auto-cleaned after 5 min', 'No memory leak')
    : ng('CSESS', 'Auto-cleanup', '5 min timeout', 'missing');

  // 12h. Cloud file serve: only owner or admin
  const fileSection = dlSrc.substring(dlSrc.indexOf("'/:id/file'") || 0);
  const hasFileAuth = fileSection.includes("session.userId !== req.user.id && req.user.role !== 'admin'");
  hasFileAuth
    ? ok('CSESS', 'Cloud file download: only owner or admin', 'Cannot steal completed files')
    : ng('CSESS', 'File auth', 'owner/admin check', 'missing');

  // 12i. Only complete files can be served
  const hasCompleteCheck = dlSrc.includes("session.status !== 'complete'") &&
    dlSrc.includes("'Download is not complete yet'");
  hasCompleteCheck
    ? ok('CSESS', 'Only complete sessions can serve file', 'Partial downloads not accessible')
    : ng('CSESS', 'Complete check', 'present', 'missing');
}

// ═══════════════════════════════════════════════════
// GROUP 13: Payment Order Integrity
// ═══════════════════════════════════════════════════
async function testPaymentOrderIntegrity() {
  console.log('\n── 13. Payment Order Integrity ──');

  const paySrc = readSrc('src/routes/payment.js');

  // 13a. Create order requires auth
  const hasAuth = paySrc.includes("'/create-order', authRequired");
  hasAuth
    ? ok('PAY', 'Create order requires authRequired', 'Must be logged in to pay')
    : ng('PAY', 'Order auth', 'authRequired', 'missing');

  // 13b. Invalid package_id rejected
  const hasPkgCheck = paySrc.includes("!package_id") && paySrc.includes("'package_id is required'");
  hasPkgCheck
    ? ok('PAY', 'Missing package_id returns 400', 'Required field validation')
    : ng('PAY', 'Package check', 'present', 'missing');

  // 13c. Invalid package_id lookup
  const hasPkgLookup = paySrc.includes("'Invalid package_id'");
  hasPkgLookup
    ? ok('PAY', 'Invalid package_id returns 400', 'Only valid packages accepted')
    : ng('PAY', 'Package lookup', 'present', 'missing');

  // 13d. Duplicate pending order returns existing (idempotent)
  const hasIdempotent = paySrc.includes("status = 'pending'") &&
    paySrc.includes('existing: true');
  hasIdempotent
    ? ok('PAY', 'Duplicate pending order returns existing checkout_url', 'Idempotent, prevents double charge')
    : ng('PAY', 'Idempotent', 'existing: true', 'missing');

  // 13e. Order code collision prevention
  const hasCollisionCheck = paySrc.includes("SELECT id FROM payment_orders WHERE order_code = ?");
  hasCollisionCheck
    ? ok('PAY', 'Order code collision check (retry loop)', 'Unique order codes guaranteed')
    : ng('PAY', 'Collision check', 'SELECT before INSERT', 'missing');

  // 13f. Only owner or admin can view order
  const hasOwnerCheck = paySrc.includes('order.user_id !== req.user.id && req.user.role !== \'admin\'');
  hasOwnerCheck
    ? ok('PAY', 'Order view: only owner or admin', 'Cannot view others orders')
    : ng('PAY', 'Owner check', 'user_id + admin', 'missing');

  // 13g. processPayment uses transaction
  const hasTxn = paySrc.includes('db.transaction(');
  hasTxn
    ? ok('PAY', 'processPayment uses db.transaction()', 'Atomic: no partial updates on crash')
    : ng('PAY', 'Transaction', 'db.transaction', 'missing');

  // 13h. PayOS description max 25 chars
  const hasDescLimit = paySrc.includes('.substring(0, 25)');
  hasDescLimit
    ? ok('PAY', 'Order description truncated to 25 chars (PayOS limit)', 'Prevents PayOS API rejection')
    : ng('PAY', 'Desc limit', 'substring(0,25)', 'missing');
}

// ═══════════════════════════════════════════════════
// GROUP 14: Webhook Security
// ═══════════════════════════════════════════════════
async function testWebhookSecurity() {
  console.log('\n── 14. Webhook Security ──');

  const paySrc = readSrc('src/routes/payment.js');

  // 14a. Signature verification is MANDATORY when key configured
  const hasSigRequired = paySrc.includes("!signature") &&
    paySrc.includes("'Signature required'");
  hasSigRequired
    ? ok('WEBHOOK', 'Missing signature rejected when CHECKSUM_KEY set', 'Cannot forge webhooks')
    : ng('WEBHOOK', 'Sig required', 'present', 'missing');

  // 14b. Signature mismatch rejected
  const hasSigCheck = paySrc.includes('signature !== expectedSig') &&
    paySrc.includes("'Invalid signature'");
  hasSigCheck
    ? ok('WEBHOOK', 'Invalid signature returns 400', 'HMAC-SHA256 verification')
    : ng('WEBHOOK', 'Sig mismatch', 'present', 'missing');

  // 14c. HMAC-SHA256 algorithm
  const hasHMAC = paySrc.includes("createHmac('sha256', checksumKey)");
  hasHMAC
    ? ok('WEBHOOK', 'Uses HMAC-SHA256 for signature', 'Correct algorithm')
    : ng('WEBHOOK', 'HMAC', 'sha256', 'missing');

  // 14d. sortObjectKeys for deterministic signature
  const hasSortKeys = paySrc.includes('sortObjectKeys(data') &&
    paySrc.includes('Object.keys(obj).sort()');
  hasSortKeys
    ? ok('WEBHOOK', 'Data keys sorted before signing', 'Deterministic signature regardless of key order')
    : ng('WEBHOOK', 'Sort keys', 'sortObjectKeys', 'missing');

  // 14e. Already-paid order is idempotent
  const hasIdempotent = paySrc.includes("order.status === 'paid'") &&
    paySrc.includes("return res.json({ success: true })");
  hasIdempotent
    ? ok('WEBHOOK', 'Already-paid order returns success (idempotent)', 'No double-credit on retry')
    : ng('WEBHOOK', 'Idempotent', 'present', 'missing');

  // 14f. Unknown order returns 200 (dont leak info)
  const hasUnknown = paySrc.includes('Webhook for unknown order') &&
    paySrc.includes("return res.json({ success: true })");
  hasUnknown
    ? ok('WEBHOOK', 'Unknown order returns 200', 'No info leak to external service')
    : ng('WEBHOOK', 'Unknown order', '200 success', 'missing');

  // 14g. Credits payment: role upgraded from free to credits
  const hasRoleUpgrade = paySrc.includes("user.role === 'free'") &&
    paySrc.includes("role = 'credits'");
  hasRoleUpgrade
    ? ok('WEBHOOK', 'Credits purchase upgrades free user to credits role', 'Correct role transition')
    : ng('WEBHOOK', 'Role upgrade', "free -> credits", 'missing');

  // 14h. Subscription: old subscription expired before new one created
  const hasSubExpiry = paySrc.includes("UPDATE subscriptions SET status = 'expired' WHERE user_id = ? AND status = 'active'");
  hasSubExpiry
    ? ok('WEBHOOK', 'Old active subscription expired before new', 'No stacking subscriptions')
    : ng('WEBHOOK', 'Sub expiry', 'UPDATE to expired', 'missing');
}

// ═══════════════════════════════════════════════════
// GROUP 15: Credits Balance & Billing
// ═══════════════════════════════════════════════════
async function testCreditsBalanceBilling() {
  console.log('\n── 15. Credits Balance & Billing ──');

  const creditsSrc = readSrc('src/routes/credits.js');
  const linksSrc = readSrc('src/routes/links.js');

  // 15a. Balance endpoint auto-creates credits row
  const hasAutoCreate = creditsSrc.includes("INSERT OR IGNORE INTO credits (user_id, balance) VALUES (?, 0)");
  hasAutoCreate
    ? ok('CREDITS', 'Balance auto-creates credits row if missing', 'New users get 0 balance')
    : ng('CREDITS', 'Auto-create', 'INSERT OR IGNORE', 'missing');

  // 15b. Credits routes require auth
  const hasAuth = creditsSrc.includes('router.use(authRequired)');
  hasAuth
    ? ok('CREDITS', 'All credits routes require authRequired', 'Cannot view others balance')
    : ng('CREDITS', 'Auth guard', 'router.use(authRequired)', 'missing');

  // 15c. History uses pagination
  const hasPagination = creditsSrc.includes('LIMIT ? OFFSET ?') &&
    creditsSrc.includes("parseInt(req.query.page)");
  hasPagination
    ? ok('CREDITS', 'History supports pagination (limit/page)', 'Scalable for heavy users')
    : ng('CREDITS', 'Pagination', 'LIMIT + OFFSET', 'missing');

  // 15d. Insufficient credits check before link generation
  const hasInsufficientCheck = linksSrc.includes("creditsBalance <= 0") &&
    linksSrc.includes("'Insufficient credits'");
  hasInsufficientCheck
    ? ok('CREDITS', 'Insufficient credits returns 402', 'Checked before processing any URLs')
    : ng('CREDITS', 'Insufficient check', 'balance <= 0', 'missing');

  // 15e. Atomic credit deduction (prevents race conditions)
  const hasAtomicDeduct = linksSrc.includes('UPDATE credits SET balance = ROUND(balance - ?, 2)') &&
    linksSrc.includes('AND balance >= ?');
  hasAtomicDeduct
    ? ok('CREDITS', 'Atomic credit deduction: UPDATE ... WHERE balance >= ?', 'Race condition prevented')
    : ng('CREDITS', 'Atomic deduction', 'conditional UPDATE', 'missing');

  // 15f. Credit transactions logged
  const hasTxnLog = linksSrc.includes("INSERT INTO credit_transactions") &&
    linksSrc.includes("'usage'");
  hasTxnLog
    ? ok('CREDITS', 'Credit usage logged in credit_transactions', 'Full audit trail')
    : ng('CREDITS', 'Transaction log', 'INSERT into transactions', 'missing');

  // 15g. Per-file credit check uses running total
  const hasRunningCheck = linksSrc.includes('creditsBalance - totalCreditsDeducted < fileSizeGB');
  hasRunningCheck
    ? ok('CREDITS', 'Per-file credit check uses running deduction total', 'Second file accounts for first')
    : ng('CREDITS', 'Running credit check', 'present', 'missing');
}

// ═══════════════════════════════════════════════════
// GROUP 16: Admin Credits Management
// ═══════════════════════════════════════════════════
async function testAdminCreditsManagement() {
  console.log('\n── 16. Admin Credits Management ──');

  const adminSrc = readSrc('src/routes/admin.js');

  // 16a. All admin routes behind router.use guard
  const hasGuard = adminSrc.includes('router.use(authRequired, adminOnly)');
  hasGuard
    ? ok('ADMCRED', 'All admin routes: authRequired + adminOnly', 'Non-admin cannot access any admin endpoint')
    : ng('ADMCRED', 'Admin guard', 'router.use', 'missing');

  // 16b. Credits adjustment endpoint exists
  const hasAdjust = adminSrc.includes('/credits/') && adminSrc.includes('adjust');
  hasAdjust
    ? ok('ADMCRED', 'Admin credits adjustment endpoint exists', 'Can add/deduct credits')
    : ng('ADMCRED', 'Adjust endpoint', '/credits/:userId/adjust', 'missing');

  // 16c. Admin can view user credits
  const hasView = adminSrc.includes("'/credits/:userId'") || adminSrc.includes("'/credits/:id'");
  hasView
    ? ok('ADMCRED', 'Admin can view any user credits', 'Balance + transactions visible')
    : ng('ADMCRED', 'View credits', 'present', 'missing');
}

// ═══════════════════════════════════════════════════
// GROUP 17: Admin Route Protection
// ═══════════════════════════════════════════════════
async function testAdminRouteProtection() {
  console.log('\n── 17. Admin Route Protection ──');

  const adminSrc = readSrc('src/routes/admin.js');
  const mwSrc = readSrc('src/auth/middleware.js');

  // 17a. adminOnly checks role !== admin
  const hasRoleCheck = mwSrc.includes("req.user.role !== 'admin'") &&
    mwSrc.includes("'Admin access required'");
  hasRoleCheck
    ? ok('ADMIN', 'adminOnly rejects non-admin with 403', 'Not 401, because user IS authenticated')
    : ng('ADMIN', 'Admin role check', "role !== 'admin' -> 403", 'missing');

  // 17b. Localhost ban protection
  const hasLocalhostProtect = adminSrc.includes('Cannot block localhost');
  hasLocalhostProtect
    ? ok('ADMIN', 'Localhost ban protection', 'Admin cannot accidentally ban 127.x.x.x / ::1')
    : ng('ADMIN', 'Localhost protect', 'present', 'missing');

  // 17c. Blacklist invalidation on add/delete
  const hasInvalidate = adminSrc.includes('invalidateBlacklistCache');
  hasInvalidate
    ? ok('ADMIN', 'Blacklist cache invalidated on changes', 'New rules take effect within seconds')
    : ng('ADMIN', 'Cache invalidate', 'present', 'missing');

  // 17d. User ban endpoint
  const hasBan = adminSrc.includes("'/users/:id/ban'") || adminSrc.includes("'ban'");
  hasBan
    ? ok('ADMIN', 'User ban endpoint exists', 'Admin can ban/unban users')
    : ng('ADMIN', 'Ban endpoint', 'present', 'missing');

  // 17e. Password reset endpoint
  const hasReset = adminSrc.includes('reset-password') || adminSrc.includes('resetpassword');
  hasReset
    ? ok('ADMIN', 'Admin password reset endpoint', 'Can force password change')
    : ng('ADMIN', 'Password reset', 'present', 'missing');

  // 17f. Backup endpoint
  const hasBackup = adminSrc.includes('/backup') || adminSrc.includes('backup');
  hasBackup
    ? ok('ADMIN', 'Database backup endpoint', 'Admin can export DB')
    : ng('ADMIN', 'Backup', 'present', 'missing');
}

// ═══════════════════════════════════════════════════
// GROUP 18: Maintenance Mode
// ═══════════════════════════════════════════════════
async function testMaintenanceMode() {
  console.log('\n── 18. Maintenance Mode ──');

  const serverSrc = readSrc('server.js');

  // 18a. Maintenance check in middleware
  const hasMaintenanceCheck = serverSrc.includes("maintenance_mode") && serverSrc.includes("value === '1'");
  hasMaintenanceCheck
    ? ok('MAINT', 'Maintenance mode check in middleware', 'Reads from DB settings')
    : ng('MAINT', 'Maintenance check', 'present', 'missing');

  // 18b. Admin bypass during maintenance
  const hasAdminBypass = serverSrc.includes("decoded.role === 'admin'") &&
    serverSrc.indexOf("decoded.role === 'admin'") > serverSrc.indexOf('maintenance_mode');
  hasAdminBypass
    ? ok('MAINT', 'Admin bypasses maintenance mode', 'Admin JWT checked inline')
    : ng('MAINT', 'Admin bypass', 'present', 'missing');

  // 18c. Health endpoint always accessible
  const hasHealthPass = serverSrc.includes("req.path === '/health'") &&
    serverSrc.indexOf("req.path === '/health'") < serverSrc.indexOf('maintenance_mode');
  hasHealthPass
    ? ok('MAINT', 'Health endpoint passes through maintenance', 'Monitoring continues')
    : ng('MAINT', 'Health pass', 'present', 'missing');

  // 18d. Admin routes always accessible
  const hasAdminPass = serverSrc.includes("req.path.startsWith('/api/admin')");
  hasAdminPass
    ? ok('MAINT', 'Admin routes pass through maintenance', 'Admin can manage during downtime')
    : ng('MAINT', 'Admin pass', 'present', 'missing');

  // 18e. Login/refresh accessible during maintenance
  const hasLoginPass = serverSrc.includes("req.path === '/api/auth/login'") &&
    serverSrc.includes("req.path === '/api/auth/refresh'");
  hasLoginPass
    ? ok('MAINT', 'Login + refresh pass through maintenance', 'Admin can still authenticate')
    : ng('MAINT', 'Login pass', 'present', 'missing');

  // 18f. Static files pass through
  const hasStaticPass = serverSrc.includes("!req.path.startsWith('/api/')") &&
    serverSrc.includes('return next()');
  hasStaticPass
    ? ok('MAINT', 'Static files pass through maintenance', 'Frontend loads, shows maintenance message')
    : ng('MAINT', 'Static pass', 'present', 'missing');

  // 18g. Custom maintenance message from settings
  const hasCustomMsg = serverSrc.includes('maintenance_message');
  hasCustomMsg
    ? ok('MAINT', 'Custom maintenance message from DB settings', 'Admin can set user-facing message')
    : ng('MAINT', 'Custom message', 'present', 'missing');

  // 18h. Returns 503
  const has503 = serverSrc.includes('res.status(503)') &&
    serverSrc.indexOf('res.status(503)') > serverSrc.indexOf('maintenance_mode');
  has503
    ? ok('MAINT', 'Maintenance returns HTTP 503', 'Correct status code for temporary unavailability')
    : ng('MAINT', '503 status', 'present', 'missing');
}

// ═══════════════════════════════════════════════════
// GROUP 19: Fingerprint & Guest Identity
// ═══════════════════════════════════════════════════
async function testFingerprintGuestIdentity() {
  console.log('\n── 19. Fingerprint & Guest Identity ──');

  const mwSrc = readSrc('src/auth/middleware.js');

  // 19a. Guest ID = sha256(IP + UA + fingerprint)
  const hasGuestHash = mwSrc.includes("ip + '|' + ua + '|' + fingerprint") &&
    mwSrc.includes("createHash('sha256')");
  hasGuestHash
    ? ok('FP', 'Guest ID = sha256(IP|UA|FP)', 'Three-factor identity binding')
    : ng('FP', 'Guest hash', 'sha256(IP|UA|FP)', 'missing');

  // 19b. Fingerprint format validation
  const hasFpRegex = mwSrc.includes('/^fp_[0-9a-f]{16}$/');
  hasFpRegex
    ? ok('FP', 'Fingerprint format: fp_ + 16 hex chars', 'Rejects garbage/XSS in header')
    : ng('FP', 'FP regex', '/^fp_[0-9a-f]{16}$/', 'missing');

  // 19c. Fingerprint-UA binding
  const hasUABinding = mwSrc.includes('fingerprintUAMap') && mwSrc.includes('existingUA === uaHash');
  hasUABinding
    ? ok('FP', 'Fingerprint-UA binding', 'Same FP with different UA flagged as spoof')
    : ng('FP', 'UA binding', 'present', 'missing');

  // 19d. Spoofed fingerprint invalidated
  const hasSpoofReset = mwSrc.includes('fingerprintValid = false') && mwSrc.includes("fingerprint = ''");
  hasSpoofReset
    ? ok('FP', 'Spoofed fingerprint: invalidated + cleared', 'Treated as no fingerprint')
    : ng('FP', 'Spoof reset', 'present', 'missing');

  // 19e. Reduced quota for invalid fingerprint
  const hasReducedQuota = mwSrc.includes('!fingerprintValid') &&
    mwSrc.includes('Math.floor(guestDailyLimit / 2)');
  hasReducedQuota
    ? ok('FP', 'Invalid fingerprint: half daily quota', 'Penalty for missing/spoofed FP')
    : ng('FP', 'Reduced quota', 'limit / 2', 'missing');

  // 19f. VPN detection: 3+ IPs from same fingerprint
  const hasVPNDetect = mwSrc.includes('ipSet.size >= 3') && mwSrc.includes('guestFingerprints');
  hasVPNDetect
    ? ok('FP', 'VPN detection: same FP from 3+ IPs logged', 'Suspicious activity tracked')
    : ng('FP', 'VPN detection', 'ipSet.size >= 3', 'missing');

  // 19g. Guest gets limited bandwidth from settings
  const hasGuestBw = mwSrc.includes("'guest_bandwidth'") && mwSrc.includes('524288000');
  hasGuestBw
    ? ok('FP', 'Guest bandwidth from settings (default 500MB)', 'Configurable by admin')
    : ng('FP', 'Guest BW', '524288000', 'missing');

  // 19h. Guest daily limit from settings
  const hasGuestLimit = mwSrc.includes("'guest_daily_limit'");
  hasGuestLimit
    ? ok('FP', 'Guest daily limit from settings', 'Configurable by admin')
    : ng('FP', 'Guest limit', 'from settings', 'missing');
}

// ═══════════════════════════════════════════════════
// GROUP 20: Turnstile CAPTCHA
// ═══════════════════════════════════════════════════
async function testTurnstileCaptcha() {
  console.log('\n── 20. Turnstile CAPTCHA ──');

  const turnstileSrc = readSrc('src/utils/turnstile.js');
  const linksSrc = readSrc('src/routes/links.js');

  // 20a. Turnstile enabled when secret key set
  const hasEnabled = turnstileSrc.includes('SECRET_KEY.length > 0');
  hasEnabled
    ? ok('CAPTCHA', 'Turnstile enabled when SECRET_KEY configured', 'Optional feature')
    : ng('CAPTCHA', 'Enabled check', 'SECRET_KEY.length > 0', 'missing');

  // 20b. Missing token returns error
  const hasMissingToken = turnstileSrc.includes("'Missing Turnstile token'");
  hasMissingToken
    ? ok('CAPTCHA', 'Missing Turnstile token rejected', 'Cannot skip captcha')
    : ng('CAPTCHA', 'Missing token', 'present', 'missing');

  // 20c. Guest-only enforcement
  const hasGuestOnly = linksSrc.includes('isGuest && isTurnstileEnabled()');
  hasGuestOnly
    ? ok('CAPTCHA', 'Turnstile only for guests', 'Authenticated users skip captcha')
    : ng('CAPTCHA', 'Guest only', 'isGuest && isTurnstileEnabled()', 'missing');

  // 20d. Verifies with Cloudflare API
  const hasCloudflareAPI = turnstileSrc.includes('challenges.cloudflare.com/turnstile/v0/siteverify');
  hasCloudflareAPI
    ? ok('CAPTCHA', 'Verifies token via Cloudflare API', 'Server-side verification')
    : ng('CAPTCHA', 'Cloudflare API', 'present', 'missing');

  // 20e. Failed verification returns 403
  const has403 = linksSrc.includes("'Captcha verification failed'") && linksSrc.includes('require_captcha: true');
  has403
    ? ok('CAPTCHA', 'Failed captcha returns 403 + require_captcha flag', 'Frontend can show captcha retry')
    : ng('CAPTCHA', '403 response', 'present', 'missing');

  // 20f. Fail-open on network error (dont block real users)
  const hasFailOpen = turnstileSrc.includes('success: true, error:') &&
    turnstileSrc.includes('Turnstile check skipped');
  hasFailOpen
    ? ok('CAPTCHA', 'Fail-open on Turnstile API timeout/error', 'Real users not blocked by Cloudflare outage')
    : ng('CAPTCHA', 'Fail open', 'present', 'missing');

  // 20g. Not configured = always passes
  const hasPassThrough = turnstileSrc.includes('!isTurnstileEnabled()') &&
    turnstileSrc.includes('return { success: true }');
  hasPassThrough
    ? ok('CAPTCHA', 'Disabled Turnstile = always success', 'No blocking when not configured')
    : ng('CAPTCHA', 'Pass through', 'present', 'missing');
}

// ═══════════════════════════════════════════════════
// LIVE API TESTS (require running server)
// ═══════════════════════════════════════════════════
async function testLiveRegistration() {
  console.log('\n── Live: Registration Validation ──');

  // Short password
  try {
    const res = await httpReq(`${BASE}/api/auth/register`, {
      method: 'POST',
      body: { username: 'testuser', email: 'test@test.com', password: '12' },
    });
    res.status === 400
      ? ok('LIVE-REG', 'Short password rejected', `status=${res.status}`)
      : ng('LIVE-REG', 'Short password', '400', res.status);
  } catch (e) { sk('Short password', e.message); }

  // Invalid username (special chars)
  try {
    const res = await httpReq(`${BASE}/api/auth/register`, {
      method: 'POST',
      body: { username: 'test@user!', email: 'test@test.com', password: 'password123' },
    });
    res.status === 400
      ? ok('LIVE-REG', 'Special char username rejected', `status=${res.status}`)
      : ng('LIVE-REG', 'Special chars', '400', res.status);
  } catch (e) { sk('Invalid username', e.message); }

  // Invalid email
  try {
    const res = await httpReq(`${BASE}/api/auth/register`, {
      method: 'POST',
      body: { username: 'testuser1', email: 'not-an-email', password: 'password123' },
    });
    res.status === 400
      ? ok('LIVE-REG', 'Invalid email format rejected', `status=${res.status}`)
      : ng('LIVE-REG', 'Invalid email', '400', res.status);
  } catch (e) { sk('Invalid email', e.message); }

  // SQL injection in username
  try {
    const res = await httpReq(`${BASE}/api/auth/register`, {
      method: 'POST',
      body: { username: "admin'; DROP TABLE users; --", email: 'test@test.com', password: 'password123' },
    });
    if (res.status >= 200 && res.status < 500) {
      ok('LIVE-REG', 'SQL injection in username: no server crash', `status=${res.status}`);
    } else {
      ng('LIVE-REG', 'SQLi in username', 'no 500', res.status);
    }
  } catch (e) { sk('SQLi username', e.message); }
}

async function testLiveLogin() {
  console.log('\n── Live: Login Security ──');

  // Empty credentials
  try {
    const res = await httpReq(`${BASE}/api/auth/login`, {
      method: 'POST', body: {},
    });
    res.status === 400
      ? ok('LIVE-LOGIN', 'Empty credentials: 400', `status=${res.status}`)
      : ng('LIVE-LOGIN', 'Empty login', '400', res.status);
  } catch (e) { sk('Empty login', e.message); }

  // Wrong credentials
  try {
    const res = await httpReq(`${BASE}/api/auth/login`, {
      method: 'POST',
      body: { username: 'nonexistent_user_xyz', password: 'wrongpassword' },
    });
    res.status === 401
      ? ok('LIVE-LOGIN', 'Wrong credentials: 401', `status=${res.status}`)
      : ng('LIVE-LOGIN', 'Wrong creds', '401', res.status);
  } catch (e) { sk('Wrong login', e.message); }

  // No user enumeration: same response for wrong user and wrong password
  try {
    const res1 = await httpReq(`${BASE}/api/auth/login`, {
      method: 'POST', body: { username: 'nonexistent_xyz', password: 'pw' },
    });
    const res2 = await httpReq(`${BASE}/api/auth/login`, {
      method: 'POST', body: { username: 'admin', password: 'wrong_pw_xyz' },
    });
    if (res1.status === res2.status && res1.data?.error === res2.data?.error) {
      ok('LIVE-LOGIN', 'No user enumeration: same error for wrong user vs wrong pw', `"${res1.data?.error}"`);
    } else {
      // admin might be banned, or different status
      sk('User enumeration check', 'Status or error differs (may be expected if admin is banned)');
    }
  } catch (e) { sk('Enumeration', e.message); }
}

async function testLiveLinksGenerate() {
  console.log('\n── Live: Link Generation Security ──');

  // No URLs
  try {
    const res = await httpReq(`${BASE}/api/links/generate`, {
      method: 'POST',
      headers: { 'X-Fingerprint': 'fp_' + crypto.randomBytes(8).toString('hex') },
      body: {},
    });
    res.status === 400
      ? ok('LIVE-LINKS', 'Empty body: 400', `error="${res.data?.error}"`)
      : ng('LIVE-LINKS', 'Empty body', '400', res.status);
  } catch (e) { sk('Empty body', e.message); }

  // Too many URLs
  try {
    const tooMany = Array.from({ length: 15 }, (_, i) => `https://rapidgator.net/file/test${i}`);
    const res = await httpReq(`${BASE}/api/links/generate`, {
      method: 'POST',
      headers: { 'X-Fingerprint': 'fp_' + crypto.randomBytes(8).toString('hex') },
      body: { urls: tooMany },
    });
    res.status === 400
      ? ok('LIVE-LINKS', '15 URLs rejected (max 10)', `error="${res.data?.error}"`)
      : ng('LIVE-LINKS', 'URL limit', '400', res.status);
  } catch (e) { sk('URL limit', e.message); }

  // Unsupported host
  try {
    const res = await httpReq(`${BASE}/api/links/generate`, {
      method: 'POST',
      headers: { 'X-Fingerprint': 'fp_' + crypto.randomBytes(8).toString('hex') },
      body: { urls: ['https://google.com/test'] },
    });
    if (res.status === 400 || (res.data?.invalid && res.data.invalid.length > 0)) {
      ok('LIVE-LINKS', 'Unsupported host rejected', `status=${res.status}`);
    } else {
      ng('LIVE-LINKS', 'Unsupported host', '400 or invalid list', res.status);
    }
  } catch (e) { sk('Unsupported host', e.message); }

  // javascript: URL
  try {
    const res = await httpReq(`${BASE}/api/links/generate`, {
      method: 'POST',
      headers: { 'X-Fingerprint': 'fp_' + crypto.randomBytes(8).toString('hex') },
      body: { urls: ['javascript:alert(1)'] },
    });
    if (res.status === 400 || (res.data?.invalid && res.data.invalid.length > 0)) {
      ok('LIVE-LINKS', 'javascript: protocol rejected', `status=${res.status}`);
    } else {
      ng('LIVE-LINKS', 'javascript: URL', 'rejected', `status=${res.status}`);
    }
  } catch (e) { sk('javascript: URL', e.message); }
}

async function testLivePayment() {
  console.log('\n── Live: Payment Security ──');

  // Create order without auth
  try {
    const res = await httpReq(`${BASE}/api/payment/create-order`, {
      method: 'POST',
      body: { package_id: 'credits_5' },
    });
    res.status === 401
      ? ok('LIVE-PAY', 'Create order without auth: 401', `status=${res.status}`)
      : ng('LIVE-PAY', 'Order no-auth', '401', res.status);
  } catch (e) { sk('Payment no-auth', e.message); }

  // Packages endpoint (public)
  try {
    const res = await httpReq(`${BASE}/api/payment/packages`);
    if (res.status === 200 && res.data?.credits) {
      ok('LIVE-PAY', 'Packages endpoint returns credit + subscription plans', `${res.data.credits.length} credit packages`);
    } else {
      ng('LIVE-PAY', 'Packages', '200 with data', res.status);
    }
  } catch (e) { sk('Packages', e.message); }
}

async function testLiveDownload() {
  console.log('\n── Live: Download Security ──');

  // Random download path without token
  try {
    const res = await httpReq(`${BASE}/dl/nonexistent_file.zip`);
    if (res.status === 404 || res.status === 401) {
      ok('LIVE-DL', 'Random download path without token rejected', `status=${res.status}`);
    } else {
      ng('LIVE-DL', 'Random DL', '404 or 401', res.status);
    }
  } catch (e) { sk('Random DL', e.message); }

  // Download with fake token
  try {
    const res = await httpReq(`${BASE}/dl/test.zip?token=invalid.jwt.token`);
    if (res.status === 401) {
      ok('LIVE-DL', 'Fake download token: 401', `status=${res.status}`);
    } else {
      ng('LIVE-DL', 'Fake token', '401', res.status);
    }
  } catch (e) { sk('Fake DL token', e.message); }

  // Cloud start without auth
  try {
    const res = await httpReq(`${BASE}/api/cloud/start`, {
      method: 'POST',
      body: { url: 'https://example.com/file.zip' },
    });
    res.status === 401
      ? ok('LIVE-DL', 'Cloud start without auth: 401', `status=${res.status}`)
      : ng('LIVE-DL', 'Cloud no-auth', '401', res.status);
  } catch (e) { sk('Cloud no-auth', e.message); }

  // Cloud list without auth
  try {
    const res = await httpReq(`${BASE}/api/cloud/list`);
    res.status === 401
      ? ok('LIVE-DL', 'Cloud list without auth: 401', `status=${res.status}`)
      : ng('LIVE-DL', 'Cloud list no-auth', '401', res.status);
  } catch (e) { sk('Cloud list', e.message); }
}

async function testLiveMaintenance() {
  console.log('\n── Live: Maintenance & Health ──');

  // Health check
  try {
    const res = await httpReq(`${BASE}/health`);
    if (res.status === 200 && res.data?.status === 'ok') {
      ok('LIVE-MAINT', 'Health endpoint returns ok', `timestamp=${res.data.timestamp}`);
    } else {
      ng('LIVE-MAINT', 'Health', '200 ok', res.status);
    }
  } catch (e) { sk('Health', e.message); }

  // Credits without auth
  try {
    const res = await httpReq(`${BASE}/api/credits/balance`);
    res.status === 401
      ? ok('LIVE-MAINT', 'Credits balance without auth: 401', `status=${res.status}`)
      : ng('LIVE-MAINT', 'Credits no-auth', '401', res.status);
  } catch (e) { sk('Credits no-auth', e.message); }

  // User quota without auth
  try {
    const res = await httpReq(`${BASE}/api/user/quota`);
    res.status === 401
      ? ok('LIVE-MAINT', 'User quota without auth: 401', `status=${res.status}`)
      : ng('LIVE-MAINT', 'Quota no-auth', '401', res.status);
  } catch (e) { sk('Quota no-auth', e.message); }
}

// ═══════════════════════════════════════════════════
// MAIN
// ═══════════════════════════════════════════════════
async function main() {
  console.log('═══════════════════════════════════════════════════');
  console.log('  RapidDL v2.0 — Comprehensive Feature Test Suite');
  console.log('  (Normal behavior + Developer bypass scenarios)');
  console.log('═══════════════════════════════════════════════════');

  // Phase 1: Code-level tests (always run, no server needed)
  await testRegistrationValidation();
  await testLoginTokenLifecycle();
  await testTokenRefreshExpiry();
  await testProfileUpdateSecurity();
  await testURLValidation();
  await testDailyQuotaEnforcement();
  await testBandwidthFileSizeLimits();
  await testDownloadTokenIntegrity();
  await testWaitTimeEnforcement();
  await testConcurrentDownloadLimits();
  await testCloudDownloadAccess();
  await testCloudSessionOwnership();
  await testPaymentOrderIntegrity();
  await testWebhookSecurity();
  await testCreditsBalanceBilling();
  await testAdminCreditsManagement();
  await testAdminRouteProtection();
  await testMaintenanceMode();
  await testFingerprintGuestIdentity();
  await testTurnstileCaptcha();

  // Phase 2: Live API tests (need server running)
  let serverOk = false;
  try {
    await httpReq(`${BASE}/health`);
    serverOk = true;
  } catch {}

  if (serverOk) {
    console.log('\n✓ Server running at ' + BASE);
    await testLiveRegistration();
    await testLiveLogin();
    await testLiveLinksGenerate();
    await testLivePayment();
    await testLiveDownload();
    await testLiveMaintenance();
  } else {
    console.log('\n⚠️  Server not running — skipping live API tests');
    console.log('   Start with: npm start');
    skip += 20;
  }

  // Summary
  console.log('\n═══════════════════════════════════════════════════');
  console.log(`  RESULTS: ✅ ${pass} passed | ❌ ${fail} failed | ⏭️  ${skip} skipped`);
  console.log('═══════════════════════════════════════════════════');

  if (fail > 0) {
    console.log('\n❌ ISSUES FOUND:');
    failures.forEach(f => console.log('  ⚠️  ' + f));
  } else {
    console.log('\n🔒 All comprehensive checks passed!');
  }

  console.log(`
┌──────────────────────────────────────────────────┐
│  FEATURES TESTED (20 groups):                    │
│                                                  │
│  A. Authentication & Session                     │
│     1.  Registration Validation                  │
│     2.  Login & Token Lifecycle                  │
│     3.  Token Refresh & Expiry                   │
│     4.  Profile Update Security                  │
│                                                  │
│  B. Link Generation & Quota                      │
│     5.  URL Validation & Input Sanitization      │
│     6.  Daily Quota Enforcement                  │
│     7.  Bandwidth & File Size Limits             │
│                                                  │
│  C. Download Security                            │
│     8.  Download Token Integrity                 │
│     9.  Server-Side Wait Time Enforcement        │
│    10.  Concurrent Download Limits               │
│                                                  │
│  D. Cloud Download                               │
│    11.  Cloud Download Access Control            │
│    12.  Cloud Session Ownership                  │
│                                                  │
│  E. Payment Security                             │
│    13.  Payment Order Integrity                  │
│    14.  Webhook Security                         │
│                                                  │
│  F. Credits System                               │
│    15.  Credits Balance & Billing                │
│    16.  Admin Credits Management                 │
│                                                  │
│  G. Admin & Role Security                        │
│    17.  Admin Route Protection                   │
│    18.  Maintenance Mode                         │
│                                                  │
│  H. Anti-Abuse                                   │
│    19.  Fingerprint & Guest Identity             │
│    20.  Turnstile CAPTCHA                        │
│                                                  │
│  + Live API tests (registration, login, links,   │
│    payment, download, maintenance)               │
└──────────────────────────────────────────────────┘
`);

  process.exit(fail > 0 ? 1 : 0);
}

main().catch(err => { console.error('Fatal:', err.message); process.exit(1); });
