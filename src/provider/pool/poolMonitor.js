/**
 * @module poolMonitor
 * @description Monitors provider account pool health.
 * - Quick DB check (checkPool) — runs every 30 min via scheduler
 * - Deep health check (deepHealthCheck) — login both mblservices.org + dl.mobilism.org
 * - Startup check (checkProviderPoolOnStartup) — deep check on server boot
 */

const fs = require('fs');
const path = require('path');
const { COOKIE_DIR } = require('../../shared/paths');
const { getDb } = require('../../db/database');
const { logStep, logger } = require('../../utils/logger');
const { validateCurlBinary } = require('../../shared/curlBinary');
const { isCloudflareChallenge, getCloudflareChallengeInfo } = require('../../shared/helpers');

// The same downloader app is served on both hosts. dl.mobilism.org challenges
// some datacenter IPs (e.g. Render) while mblservices.org is reachable, so try
// mblservices.org first and fall back to dl.mobilism.org.
const DL_MOBILISM_URLS = [...new Set([
  (process.env.MOBILISM_DL_BASE || '').trim(),
  'https://mblservices.org/amember/downloader/downloader/app/bindex3.php',
  'https://dl.mobilism.org/amember/downloader/downloader/app/bindex3.php',
].filter(Boolean))];
const DL_MOBILISM_URL = DL_MOBILISM_URLS[0];
const MBL_LOGIN_URL = 'https://mblservices.org/amember/login';
const MBL_MEMBER_URL = 'https://mblservices.org/amember/member';
const DEFAULT_DL_PASSWORD = 'mobilism0000';

/**
 * Build password candidates for Mobilism logins.
 * Paid/premium accounts use their own Premium password; trial accounts use
 * the shared 'mobilism0000' password, so try the stored password first and
 * fall back to the trial password.
 *
 * @param {string|{username: string, password?: string}} accountOrUsername
 * @returns {string[]}
 */
function getLoginPasswordCandidates(accountOrUsername) {
  const stored = typeof accountOrUsername === 'string'
    ? ''
    : (accountOrUsername && typeof accountOrUsername.password === 'string' ? accountOrUsername.password : '');
  const candidates = [];
  if (stored) candidates.push(stored);
  if (!candidates.includes(DEFAULT_DL_PASSWORD)) candidates.push(DEFAULT_DL_PASSWORD);
  return candidates;
}

/**
 * Check pool health — quick DB-only check.
 *
 * @returns {{ total: number, active: number, expired: number, warning: boolean }}
 */
function checkPool() {
  const db = getDb();

  const total = db.prepare('SELECT COUNT(*) as count FROM provider_accounts').get().count;

  const active = db.prepare(`
    SELECT COUNT(*) as count FROM provider_accounts
    WHERE premium = 1
    AND (expires_at IS NULL OR expires_at > datetime('now'))
  `).get().count;

  const expired = total - active;

  // Get pool_min_active from settings
  const setting = db.prepare("SELECT value FROM settings WHERE key = 'pool_min_active'").get();
  const minActive = parseInt(setting?.value || '2', 10);

  const warning = active < minActive;

  if (warning) {
    logStep('POOL', `⚠️ Pool low: ${active}/${minActive} active accounts`);
  } else {
    logStep('POOL', `✓ Pool healthy: ${active}/${minActive} active accounts`);
  }

  return { total, active, expired, warning };
}

/**
 * Check a single account on mblservices.org — login + parse premium/expiry.
 *
 * Tries the account's stored password first (paid/premium accounts), then
 * falls back to the shared 'mobilism0000' trial password.
 *
 * @param {string|{username: string, password?: string}} accountOrUsername
 * @returns {Promise<{ loginOk: boolean, premium: boolean, plan: string|null, expiresAt: string|null, daysLeft: number|null, error: string|null }>}
 */
async function checkMblServices(accountOrUsername) {
  const { curlImpersonate } = require('../../shared/helpers');
  const username = typeof accountOrUsername === 'string' ? accountOrUsername : accountOrUsername.username;
  const passwordCandidates = getLoginPasswordCandidates(accountOrUsername);
  const cookieFile = path.join(COOKIE_DIR, `hc_mbl_${username}.txt`);
  let lastError = null;
  let memberHtml = '';

  try {
    for (const password of passwordCandidates) {
      try { fs.unlinkSync(cookieFile); } catch {}

      // Step 1: Login
      const loginBody = `amember_login=${encodeURIComponent(username)}&amember_pass=${encodeURIComponent(password)}&login_attempt_id=1`;
      await curlImpersonate([
        '-s', '--compressed', '-L',
        '--connect-timeout', '15', '--max-time', '30',
        '-X', 'POST',
        '-H', 'Content-Type: application/x-www-form-urlencoded',
        '-H', 'Origin: https://mblservices.org',
        '-H', 'Referer: https://mblservices.org/amember/login',
        '-c', cookieFile, '-b', cookieFile,
        '-d', loginBody,
        MBL_LOGIN_URL,
      ]);

      // Step 2: GET member dashboard
      const { stdout } = await curlImpersonate([
        '-s', '--compressed', '-L',
        '--connect-timeout', '15', '--max-time', '30',
        '-H', 'Referer: https://mblservices.org/amember/login',
        '-c', cookieFile, '-b', cookieFile,
        MBL_MEMBER_URL,
      ]);

      try { fs.unlinkSync(cookieFile); } catch {}

      if (!stdout || stdout.length < 200) {
        lastError = 'Empty response';
        continue;
      }

      // Check CF block
      if (isCloudflareChallenge(stdout)) {
        lastError = 'Cloudflare blocked';
        break;
      }

      const loginLower = stdout.toLowerCase();

      // Check login failure
      if (loginLower.includes('amember_login') && !loginLower.includes('logout')) {
        lastError = 'Login failed';
        continue;
      }

      memberHtml = stdout;
      break;
    }

    if (!memberHtml) {
      return { loginOk: false, premium: false, plan: null, expiresAt: null, daysLeft: null, error: lastError || 'Login failed' };
    }

    const lower = memberHtml.toLowerCase();

    // Parse: <strong>Premium Account 10 Day Trial</strong> - expires 04/18/26
    let premium = false;
    let plan = null;
    let expiresAt = null;
    let daysLeft = null;

    const expiryMatch = memberHtml.match(/<strong>([^<]+)<\/strong>\s*-\s*expires\s+(\d{1,2})\/(\d{1,2})\/(\d{2,4})/i);
    if (expiryMatch) {
      plan = expiryMatch[1].trim();
      const month = parseInt(expiryMatch[2], 10) - 1;
      const day = parseInt(expiryMatch[3], 10);
      let year = parseInt(expiryMatch[4], 10);
      if (year < 100) year += 2000;

      const expDate = new Date(year, month, day);
      expiresAt = expDate.toISOString().substring(0, 10);
      daysLeft = Math.ceil((expDate - new Date()) / (1000 * 60 * 60 * 24));
      premium = daysLeft > 0;
    } else if (lower.includes('no active subscriptions') || lower.includes('amember_login')) {
      premium = false;
    } else if (lower.includes('active subscriptions') && lower.includes('premium')) {
      premium = true;
    }

    return { loginOk: true, premium, plan, expiresAt, daysLeft, error: null };
  } catch (err) {
    try { fs.unlinkSync(cookieFile); } catch {}
    return { loginOk: false, premium: false, plan: null, expiresAt: null, daysLeft: null, error: err.message };
  }
}

/**
 * Check a single account on the Mobilism downloader — auth test only.
 * Tries every downloader hostname and skips Cloudflare challenge pages.
 * Uses the account's stored password first, then falls back to 'mobilism0000'.
 *
 * @param {string|{username: string, password?: string}} accountOrUsername
 * @returns {Promise<{ authOk: boolean, loginOk: boolean, rgAvailable: boolean|null, detail: string, host?: string }>}
 */
async function checkDlMobilism(accountOrUsername) {
  const { curlImpersonate } = require('../../shared/helpers');
  const username = typeof accountOrUsername === 'string' ? accountOrUsername : accountOrUsername.username;
  const passwordCandidates = getLoginPasswordCandidates(accountOrUsername);

  let lastCloudflare = null;
  let lastDetail = null;

  try {
    for (const dlUrl of DL_MOBILISM_URLS) {
      const dlOrigin = new URL(dlUrl).origin;

      for (const password of passwordCandidates) {
        const postBody = `username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`;
        const { stdout } = await curlImpersonate([
          '-s', '--compressed', '-L',
          '--connect-timeout', '15', '--max-time', '30',
          '-X', 'POST',
          '-H', 'Content-Type: application/x-www-form-urlencoded',
          '-H', `Origin: ${dlOrigin}`,
          '-H', `Referer: ${dlUrl}`,
          '-d', postBody,
          dlUrl,
        ]);

        const lower = (stdout || '').toLowerCase();

        if (isCloudflareChallenge(stdout)) {
          const cf = getCloudflareChallengeInfo(stdout);
          lastCloudflare = `${dlOrigin}: marker "${cf ? cf.marker : 'unknown'}"${cf && cf.title ? `, title "${cf.title}"` : ''}`;
          break; // Try the next downloader hostname (password doesn't matter)
        }

        if (lower.includes('username or password is incorrect')) {
          lastDetail = 'Wrong password';
          continue; // Try the next password candidate
        }
        if (lower.includes("try 'mobilism0000'") || lower.includes("try &#39;mobilism0000&#39;")) {
          lastDetail = 'Need mobilism0000 password';
          continue; // Try the next password candidate
        }
        if (lower.includes('not a premium member'))
          return { authOk: false, loginOk: true, rgAvailable: null, detail: 'Not premium', host: dlOrigin };
        if (lower.includes('premium has expired') || lower.includes('account expired') || lower.includes('renew account'))
          return { authOk: false, loginOk: true, rgAvailable: null, detail: 'Premium expired', host: dlOrigin };
        if (lower.includes('account is not active'))
          return { authOk: false, loginOk: true, rgAvailable: null, detail: 'Account not active', host: dlOrigin };
        if (lower.includes('download-link not found') || lower.includes('rg temporarily not available') || lower.includes('temporarily not available'))
          return { authOk: true, loginOk: true, rgAvailable: false, detail: 'Auth OK, RG upstream down', host: dlOrigin };
        if (lower.includes('no download link'))
          return { authOk: true, loginOk: true, rgAvailable: null, detail: 'Auth OK', host: dlOrigin };

        // If we got a decent response without error keywords, auth is likely OK
        if ((stdout || '').length > 500)
          return { authOk: true, loginOk: true, rgAvailable: null, detail: 'Auth OK (unrecognized response)', host: dlOrigin };

        lastDetail = `Unknown response (${(stdout || '').length} bytes)`;
        break;
      }
    }

    if (lastCloudflare) {
      return {
        authOk: false,
        loginOk: false,
        rgAvailable: null,
        detail: `Cloudflare blocked (${lastCloudflare})`,
      };
    }

    return {
      authOk: false,
      loginOk: false,
      rgAvailable: null,
      detail: lastDetail || 'Login failed',
    };
  } catch (err) {
    return { authOk: false, loginOk: false, rgAvailable: null, detail: `Error: ${err.message}` };
  }
}

/**
 * Deep health check — login all accounts to both mblservices.org + dl.mobilism.org.
 * Updates DB with premium status, expiry, and last_check timestamp.
 * Can be called from API or scheduler.
 *
 * @returns {Promise<{ accounts: Array, summary: Object }>}
 */
async function deepHealthCheck() {
  const db = getDb();
  const accounts = db.prepare('SELECT * FROM provider_accounts ORDER BY id ASC').all();

  if (accounts.length === 0) {
    logStep('HEALTH', '⚠️ No provider accounts in pool');
    return { accounts: [], summary: { total: 0, mbl_ok: 0, dl_ok: 0, rg_available: false } };
  }

  // Validate the curl-impersonate binary first so a broken deployment shows the
  // real cause instead of a per-account "Cloudflare blocked" mystery.
  const curl = await validateCurlBinary();
  if (curl.ok) {
    logStep('HEALTH', `curl-impersonate: ✓ ${curl.version} (${curl.path})`);
  } else {
    logStep('HEALTH', `curl-impersonate: ✕ NOT usable — ${curl.error}`);
    logStep('HEALTH', `  binary: ${curl.path} (source: ${curl.source})`);
  }

  logStep('HEALTH', `━━━ Deep Health Check: ${accounts.length} account(s) ━━━`);

  const results = [];
  let mblOk = 0, mblFail = 0;
  let dlOk = 0, dlFail = 0;
  let rgAvailable = false;

  for (const account of accounts) {
    logStep('HEALTH', `Checking ${account.username} (ID: ${account.id})...`);

    // Check mblservices.org
    const mbl = await checkMblServices(account);
    if (mbl.error) {
      logStep('HEALTH', `  mblservices.org: ✕ ${mbl.error}`);
      mblFail++;
    } else if (mbl.premium) {
      const fmtExp = mbl.expiresAt || '?';
      logStep('HEALTH', `  mblservices.org: ✓ Premium (${mbl.plan || 'active'}, expires ${fmtExp}, ${mbl.daysLeft}d left)`);
      mblOk++;
    } else {
      logStep('HEALTH', `  mblservices.org: ✕ Not premium / expired`);
      mblFail++;
    }

    // Check dl.mobilism.org
    const dl = await checkDlMobilism(account);
    const dlHost = dl.host ? ` (${dl.host})` : '';
    if (dl.authOk) {
      logStep('HEALTH', `  dl.mobilism.org: ✓ ${dl.detail}${dlHost}`);
      dlOk++;
      if (dl.rgAvailable === true) rgAvailable = true;
    } else {
      logStep('HEALTH', `  dl.mobilism.org: ✕ ${dl.detail}${dlHost}`);
      dlFail++;
    }

    // Update DB — use mblservices.org result as source of truth for premium status
    const isPremium = mbl.premium ? 1 : 0;
    db.prepare(`
      UPDATE provider_accounts 
      SET premium = ?, expires_at = ?, last_check = datetime('now')
      WHERE id = ?
    `).run(isPremium, mbl.expiresAt, account.id);

    results.push({
      id: account.id,
      username: account.username,
      is_active: account.is_active,
      mblservices: {
        status: mbl.error ? 'error' : (mbl.premium ? 'premium' : 'expired'),
        login_ok: mbl.loginOk,
        plan: mbl.plan,
        expires_at: mbl.expiresAt,
        days_left: mbl.daysLeft,
        error: mbl.error,
      },
      dl_mobilism: {
        status: dl.authOk ? 'ok' : 'fail',
        login_ok: dl.loginOk,
        rg_available: dl.rgAvailable,
        detail: dl.detail,
        host: dl.host || null,
      },
      db_updated: {
        premium: isPremium,
        expires_at: mbl.expiresAt,
      },
    });
  }

  const summary = {
    total: accounts.length,
    mbl_ok: mblOk,
    mbl_fail: mblFail,
    dl_ok: dlOk,
    dl_fail: dlFail,
    rg_available: rgAvailable,
    curl: {
      ok: curl.ok,
      path: curl.path,
      source: curl.source,
      version: curl.version,
      target: curl.target,
      error: curl.error,
    },
    checked_at: new Date().toISOString(),
  };

  logStep('HEALTH', `━━━ Results: mblservices ${mblOk}✓/${mblFail}✕ | dl.mobilism ${dlOk}✓/${dlFail}✕ | RG: ${rgAvailable ? 'available' : 'down'} ━━━`);

  return { accounts: results, summary };
}

/**
 * Startup health check — deep check on server boot.
 * Wrapper around deepHealthCheck for backward compatibility.
 */
async function checkProviderPoolOnStartup() {
  try {
    const { summary } = await deepHealthCheck();
    logStep('POOL', `───────────────────────────────────`);
    logStep('POOL', `Pool check complete: ${summary.mbl_ok} premium, ${summary.dl_ok} dl-auth OK (${summary.total} total)`);
    logStep('POOL', `───────────────────────────────────`);
  } catch (err) {
    logStep('POOL', `✕ Startup health check failed: ${err.message}`);
  }
}

module.exports = {
  checkPool,
  deepHealthCheck,
  checkProviderPoolOnStartup,
  checkMblServices,
  checkDlMobilism,
  getLoginPasswordCandidates,
};
