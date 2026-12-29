/**
 * @module routes/links
 * @description Link generation, inspection, and history routes.
 *
 * POST /api/links/generate  [authOptional + checkBanned]
 * POST /api/links/inspect    [authRequired + adminOnly]
 * GET  /api/links/history    [authRequired]
 */

const express = require('express');
const router = express.Router();

// Health check — goes through maintenance middleware so frontend can detect maintenance mode
router.get('/health', (req, res) => res.json({ status: 'ok' }));

// Public host status — supported file-host servers + provider pool health
router.get('/hosts', (req, res) => {
  try {
    const db = getDb();
    const hostsRaw = db.prepare("SELECT value FROM settings WHERE key = 'supported_hosts'").get()?.value || 'rapidgator.net';
    const minActive = parseInt(db.prepare("SELECT value FROM settings WHERE key = 'pool_min_active'").get()?.value || '2', 10);
    const poolActive = db.prepare(`
      SELECT COUNT(*) as count FROM provider_accounts
      WHERE premium = 1 AND (expires_at IS NULL OR expires_at > datetime('now'))
    `).get().count;
    const poolTotal = db.prepare('SELECT COUNT(*) as count FROM provider_accounts').get().count;

    let status, detail;
    if (poolActive === 0) { status = 'offline'; detail = 'No active provider'; }
    else if (poolActive < minActive) { status = 'limited'; detail = `Pool low: ${poolActive}/${minActive} active`; }
    else { status = 'online'; detail = `Premium · ${poolActive} active`; }

    const hosts = hostsRaw.split(',').map(h => h.trim()).filter(Boolean).map(name => ({
      name, status, detail,
    }));

    return res.json({ hosts, poolActive, poolTotal, minActive });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch host status' });
  }
});

const { URL } = require('url');

const { authRequired, authOptional, adminOnly, checkBanned } = require('../auth/middleware');
const { signDownloadToken } = require('../auth/jwt');
const { getDb } = require('../db/database');
const { logStep, logger } = require('../utils/logger');
const state = require('../shared/state');
const {
  curlImpersonate,
  buildCookieString,
  isCloudflareChallenge,
  getCloudflareChallengeInfo,
  extractFileInfo,
  extractDownloadLink,
  checkRapidgatorLink,
  formatBytesServer,
  isSupportedHost,
} = require('../shared/helpers');
const { isCurlSpawnError } = require('../shared/curlBinary');
const { getActiveAccount, getAllPremiumAccounts } = require('../provider/pool/accountPool');
const { verifyTurnstile, isTurnstileEnabled } = require('../utils/turnstile');

// ─── Mobilism downloader endpoint ────────────────────
// The same downloader app is served on both hosts. Cloudflare's challenge rules
// can differ per hostname: dl.mobilism.org challenges datacenter IPs (e.g.
// Render) while mblservices.org is reachable, so try mblservices.org first and
// fall back to dl.mobilism.org (or another URL via MOBILISM_DL_BASE env var).
const MOBILISM_DL_BASES = [...new Set([
  (process.env.MOBILISM_DL_BASE || '').trim(),
  'https://mblservices.org/amember/downloader/downloader/app/bindex3.php',
  'https://dl.mobilism.org/amember/downloader/downloader/app/bindex3.php',
].filter(Boolean))];
const MOBILISM_DL_BASE = MOBILISM_DL_BASES[0];

// First-time link generation on Mobilism can take longer than a minute while
// it fetches the file from Rapidgator. The old 60s limit cut the HTML mid-page,
// which looked like "tried all passwords"; a retry then succeeded instantly
// because Mobilism had cached the result.
const MOBILISM_TIMEOUT_SECONDS = Math.max(1, parseInt(process.env.MOBILISM_TIMEOUT_SECONDS || '120', 10) || 120);
const MOBILISM_MAX_ATTEMPTS = Math.max(1, parseInt(process.env.MOBILISM_MAX_ATTEMPTS || '2', 10) || 2);
const MOBILISM_RETRY_DELAY_MS = Math.max(0, parseInt(process.env.MOBILISM_RETRY_DELAY_MS || '1500', 10) || 0);
const MOBILISM_EXEC_TIMEOUT_MS = (MOBILISM_TIMEOUT_SECONDS + 20) * 1000;

// ─── Wait time per role (countdown before download, in seconds) ───
const WAIT_TIMES = {
  guest:   30,
  free:    10,
  credits: 0,
  vip:     0,
  pro:     0,
  admin:   0,
};

/**
 * Generate a download link via Mobilism's premium downloader.
 *
 * @param {string} rapidgatorUrl - The Rapidgator file URL
 * @param {{ username: string, password: string }} account - Provider account
 * @returns {Promise<{ success: boolean, directUrl?: string, filename?: string, fileSize?: string, error?: string }>}
 */
async function generateLinkViaMobilism(rapidgatorUrl, account) {
  let lastResult = null;

  for (let attempt = 1; attempt <= MOBILISM_MAX_ATTEMPTS; attempt++) {
    const result = await generateLinkViaMobilismOnce(rapidgatorUrl, account);
    if (result.success) return result;

    lastResult = result;
    const retryable = result.isTransient === true && !result.isCloudflare;
    if (!retryable || attempt >= MOBILISM_MAX_ATTEMPTS) return result;

    logStep('LINKS', `Retrying Mobilism get-link (${attempt + 1}/${MOBILISM_MAX_ATTEMPTS}): ${result.error}`);
    await new Promise(r => setTimeout(r, MOBILISM_RETRY_DELAY_MS));
  }

  return lastResult || { success: false, error: 'Link generation failed' };
}

/**
 * Single pass of link generation via Mobilism (all hosts/url variants/passwords).
 *
 * @param {string} rapidgatorUrl - Rapidgator file URL
 * @param {{ username: string, password: string }} account - Provider account
 * @returns {Promise<{ success: boolean, directUrl?: string, filename?: string, fileSize?: string, error?: string, isCloudflare?: boolean, isUpstream?: boolean, isTransient?: boolean }>}
 */
async function generateLinkViaMobilismOnce(rapidgatorUrl, account) {
  // ── Normalize URL: strip trailing # (corrupts query string) ──
  let cleanUrl = rapidgatorUrl.replace(/#.*$/, '');

  // Build list of URL variants to try:
  // 1. Original cleaned URL
  // 2. rg.to alternate domain (Mobilism may prefer short domain)
  const urlVariants = [cleanUrl];
  if (cleanUrl.includes('rapidgator.net')) {
    urlVariants.push(cleanUrl.replace('rapidgator.net', 'rg.to'));
  } else if (cleanUrl.includes('rg.to')) {
    urlVariants.push(cleanUrl.replace('rg.to', 'rapidgator.net'));
  }

  // Mobilism dl.mobilism.org uses 'mobilism0000' as the downloader password.
  // The account.password (e.g. '123123@#') is the FORUM password — always fails
  // on dl.mobilism.org. Try mobilism0000 first to avoid wasting 3-15s per request.
  const passwords = ['mobilism0000', account.password];

  // Track if we got an upstream error (auth OK but RG unavailable)
  let upstreamError = false;
  let cloudflareBlocked = false;
  let mobilismReached = false;
  let lastError = null;
  let lastShortResponse = null;
  let curlSpawnFailed = false;
  let transientFailure = false;

  outer:
  for (const dlBase of MOBILISM_DL_BASES) {
    const dlOrigin = new URL(dlBase).origin;
    for (const urlVariant of urlVariants) {
      for (const pass of passwords) {
        try {
          const mobilismUrl = `${dlBase}?dl=${urlVariant}`;
          const postBody = `username=${encodeURIComponent(account.username)}&password=${encodeURIComponent(pass)}`;
          const pwLabel = pass === 'mobilism0000' ? 'mobilism0000' : 'account_pw';

          const cookieStr = buildCookieString();
          const args = [
            '-s', '--compressed', '-L',
            '--connect-timeout', '15',
            '--max-time', String(MOBILISM_TIMEOUT_SECONDS),
            '-X', 'POST',
            '-H', 'Content-Type: application/x-www-form-urlencoded',
            '-H', `Origin: ${dlOrigin}`,
            '-H', `Referer: ${mobilismUrl}`,
            '-d', postBody,
          ];

          if (cookieStr) {
            args.push('-b', cookieStr);
          }

          args.push(mobilismUrl);

          const {
            stdout, stderr, timedOut, error: curlError,
          } = await curlImpersonate(args, { timeout: MOBILISM_EXEC_TIMEOUT_MS });

          if (!stdout || stdout.length < 100) {
            const reason = timedOut
              ? `timed out after ${MOBILISM_TIMEOUT_SECONDS}s`
              : (curlError || (stderr ? stderr.trim().substring(0, 150) : ''));
            lastShortResponse = `short response (${stdout ? stdout.length : 0} bytes)${reason ? `: ${reason}` : ''}`;
            logStep('LINKS', `Empty/short Mobilism response (${stdout ? stdout.length : 0} bytes, pw: ${pwLabel}, host: ${dlOrigin}), trying next`);
            if (timedOut || curlError) {
              transientFailure = true;
              break outer;
            }
            continue; // Try next password
          }

          // An actual Cloudflare challenge means the request never reached Mobilism.
          // Trying another password or URL variant on this host will not help,
          // but another downloader hostname may not be challenged.
          if (isCloudflareChallenge(stdout)) {
            const cf = getCloudflareChallengeInfo(stdout);
            logStep('LINKS', `✕ Cloudflare challenge from Mobilism (${account.username}, pw: ${pwLabel}, ${stdout.length} bytes, host: ${dlOrigin}, marker: ${cf ? cf.marker : 'unknown'}, title: "${cf ? cf.title : ''}")`);
            cloudflareBlocked = true;
            continue outer;
          }

          mobilismReached = true;
          cloudflareBlocked = false;

          // ── Detect Mobilism error messages BEFORE parsing links ──
          const lowerHtml = stdout.toLowerCase();

          // Auth errors → try next password
          const isAuthError =
            lowerHtml.includes('username or password is incorrect') ||
            lowerHtml.includes('not a premium member') ||
            lowerHtml.includes('premium has expired') ||
            lowerHtml.includes('account is not active') ||
            lowerHtml.includes('try \'mobilism0000\'') ||
            lowerHtml.includes('try &#39;mobilism0000&#39;');

          if (isAuthError) {
            logStep('LINKS', `Mobilism auth failed (pw: ${pwLabel}): incorrect credentials`);
            continue; // Try next password
          }

          // Upstream errors → Mobilism authenticated OK but RG service is down
          const isUpstreamError =
            lowerHtml.includes('download-link not found') ||
            lowerHtml.includes('rg temporarily not available') ||
            lowerHtml.includes('temporarily not available');

          if (isUpstreamError) {
            logStep('LINKS', `⚠️ Mobilism upstream error (pw: ${pwLabel}, url: ${urlVariant}): RG temporarily not available`);
            upstreamError = true;
            transientFailure = true;
            // Auth worked, issue is upstream — stop and let the retry wrapper try again.
            break outer;
          }

          // Account expired error
          if (lowerHtml.includes('account expired') || lowerHtml.includes('renew account')) {
            logStep('LINKS', `Mobilism account ${account.username} expired on ${dlOrigin}`);
            return { success: false, error: `Account ${account.username} expired on Mobilism downloader` };
          }

          // Extract download link from Mobilism response
          const extracted = extractDownloadLink(stdout);
          const fileInfo = extractFileInfo(stdout);

          // Filter: bestGuess must NOT be a forum/help link
          let directUrl = extracted.bestGuess;
          if (directUrl) {
            const isForum = directUrl.includes('forum.mobilism.org/viewtopic') ||
                            directUrl.includes('mblservices.org/amember/login') ||
                            directUrl.includes('forum.mobilism.me');
            if (isForum) {
              logStep('LINKS', `Filtered out forum link: ${directUrl}`);
              directUrl = null;
            }
          }

          if (directUrl) {
            logStep('LINKS', `✓ Download link found via ${account.username} (pw: ${pwLabel})`);
            return {
              success: true,
              directUrl,
              filename: fileInfo.filename,
              fileSize: fileInfo.size,
              allLinks: extracted,
            };
          }

          // No valid download link found (but no error either — might be processing page)
          if (timedOut || curlError) {
            transientFailure = true;
            const reason = timedOut
              ? `curl timed out after ${MOBILISM_TIMEOUT_SECONDS}s`
              : curlError;
            logStep('LINKS', `Incomplete Mobilism response (${stdout.length} bytes, pw: ${pwLabel}, host: ${dlOrigin}): ${reason}`);
          } else {
            logStep('LINKS', `No download link in response (${stdout.length} bytes, pw: ${pwLabel}, host: ${dlOrigin}), trying next`);
          }
          // Reaching Mobilism without an auth error means trying another
          // password/domain won't help; retry the same request instead.
          transientFailure = true;
          break outer;

        } catch (err) {
          lastError = err.message;
          if (isCurlSpawnError(err)) {
            curlSpawnFailed = true;
            break outer;
          }
          transientFailure = true;
          logStep('LINKS', `Error with password ${pass === 'mobilism0000' ? 'mobilism0000' : 'account_pw'}: ${err.message}`);
          break outer;
        }
      }
    }
    // The first host that actually reached Mobilism is enough; don't retry the
    // same credentials against the other downloader hostname.
    if (mobilismReached) break;
  }

  // Return specific error message depending on what happened
  if (cloudflareBlocked && !mobilismReached) {
    return {
      success: false,
      error: 'Mobilism request was blocked by Cloudflare on all downloader hosts (server IP blocked). Set CURL_PROXY or try another host/region.',
      isCloudflare: true,
    };
  }

  if (curlSpawnFailed) {
    return {
      success: false,
      error: `curl-impersonate could not be started: ${lastError}`,
    };
  }

  if (upstreamError) {
    return {
      success: false,
      error: 'Mobilism upstream: RG temporarily not available (auth OK but downloader cannot reach Rapidgator)',
      isUpstream: true,
      isTransient: true,
    };
  }

  const details = [lastError, lastShortResponse].filter(Boolean).join('; ');
  return {
    success: false,
    error: `Mobilism auth failed or no download link found (tried all passwords)${details ? ` — last error: ${details}` : ''}`,
    isTransient: transientFailure,
  };
}

/**
 * HEAD request to get file size from a direct download URL.
 *
 * @param {string} url - Direct download URL
 * @returns {Promise<number|null>} File size in bytes, or null
 */
async function getFileSizeHEAD(url) {
  // Check cache first (5 min TTL)
  const cached = state.fileSizeCache.get(url);
  if (cached && Date.now() - cached.cachedAt < 300_000) {
    return cached.size;
  }

  try {
    const { stdout } = await curlImpersonate([
      '-s', '-I', '--compressed',
      '--connect-timeout', '10',
      '--max-time', '15',
      url,
    ]);

    const match = stdout.match(/content-length:\s*(\d+)/i);
    const size = match ? parseInt(match[1], 10) : null;

    if (size) {
      state.fileSizeCache.set(url, { size, cachedAt: Date.now() });
    }

    return size;
  } catch {
    return null;
  }
}

// ================================================================
// POST /api/links/generate
// ================================================================
router.post('/generate', authOptional, async (req, res) => {
  const { urls, turnstile_token } = req.body;
  const isGuest = !!req.user.is_guest;

  // ─── 0. Turnstile captcha verification (Guest only) ───
  if (isGuest && isTurnstileEnabled()) {
    const turnstileResult = await verifyTurnstile(turnstile_token, req.user.guest_ip);
    if (!turnstileResult.success) {
      return res.status(403).json({
        error: 'Captcha verification failed',
        detail: turnstileResult.error,
        require_captcha: true,
      });
    }
  }

  if (!urls || !Array.isArray(urls) || urls.length === 0) {
    return res.status(400).json({ error: 'urls array is required' });
  }

  if (urls.length > 10) {
    return res.status(400).json({ error: 'Maximum 10 URLs per request' });
  }

  const db = getDb();
  const userId = req.user.id;
  const userRole = req.user.role;

  // ─── 1. Get supported hosts from settings ───
  const hostsRow = db.prepare("SELECT value FROM settings WHERE key = 'supported_hosts'").get();
  const supportedHosts = (hostsRow?.value || 'rapidgator.net,rg.to').split(',').map(h => h.trim().toLowerCase());

  // ─── 2. Validate URLs ───
  const validUrls = [];
  const invalidUrls = [];

  for (const rawUrl of urls) {
    const trimmed = (rawUrl || '').trim();
    if (!trimmed) continue;

    try {
      const parsed = new URL(trimmed);
      const hostname = parsed.hostname.toLowerCase();
      const isSupported = supportedHosts.some(h => hostname === h || hostname.endsWith('.' + h));

      if (!isSupported) {
        invalidUrls.push({ url: trimmed, error: `Unsupported host: ${hostname}` });
      } else {
        validUrls.push(trimmed);
      }
    } catch {
      invalidUrls.push({ url: trimmed, error: 'Invalid URL format' });
    }
  }

  if (validUrls.length === 0) {
    return res.status(400).json({
      error: 'No valid supported URLs found',
      invalid: invalidUrls,
    });
  }

  // ─── 3. Check daily quota ───
  const dailyLimit = req.user.daily_limit;
  const today = new Date().toISOString().substring(0, 10);

  let linksUsed = 0;
  if (isGuest) {
    // Guest: track via in-memory map keyed by guestId + date
    const guestKey = `${userId}:${today}`;
    linksUsed = state.guestQuota.get(guestKey) || 0;

    // ── Also check fingerprint-level quota (anti-VPN abuse) ──
    const fingerprint = req.user.guest_fingerprint;
    if (fingerprint) {
      const fpKey = `${fingerprint}:${today}`;
      const fpUsed = state.guestFpQuota.get(fpKey) || 0;
      // Use the higher of guestId vs fingerprint quota (stricter)
      linksUsed = Math.max(linksUsed, fpUsed);
    }
  } else {
    let quotaRow = db.prepare('SELECT links_used FROM daily_quota WHERE user_id = ? AND date = ?').get(userId, today);
    linksUsed = quotaRow?.links_used || 0;
  }

  if (dailyLimit > 0 && linksUsed + validUrls.length > dailyLimit) {
    const tomorrow = new Date();
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    tomorrow.setUTCHours(0, 0, 0, 0);

    return res.status(429).json({
      error: 'Daily quota exceeded',
      used: linksUsed,
      limit: dailyLimit,
      remaining: Math.max(0, dailyLimit - linksUsed),
      resets_at: tomorrow.toISOString(),
    });
  }

  // ─── 3.5. Check bandwidth limit ───
  // Bandwidth is deducted immediately at generate time (not during download).
  // This eliminates bypass risks and simplifies the entire flow.
  if (userRole !== 'admin') {
    if (isGuest) {
      const guestBwKey = `bw_${userId}`;
      if (!state.guestBandwidth) state.guestBandwidth = new Map();
      const bwUsed = state.guestBandwidth.get(guestBwKey) || 0;
      const bwLimit = req.user.bandwidth_limit || 524288000; // 500MB default
      if (bwLimit > 0 && bwUsed >= bwLimit) {
        return res.status(429).json({
          error: 'Daily bandwidth limit exceeded',
          used: bwUsed,
          limit: bwLimit,
          remaining: 0,
          usedFormatted: formatBytesServer(bwUsed),
          limitFormatted: formatBytesServer(bwLimit),
          upgrade: 'Register free or upgrade to VIP/PRO for more bandwidth',
        });
      }
    } else {
      const userRow = db.prepare('SELECT bandwidth_used, bandwidth_limit FROM users WHERE id = ?').get(userId);
      if (userRow && userRow.bandwidth_limit > 0 && userRow.bandwidth_used >= userRow.bandwidth_limit) {
        const upgradeMap = {
          free: 'Upgrade to VIP (20 GB/day) or PRO (50 GB/day)',
          credits: 'Upgrade to VIP or PRO for more bandwidth',
          vip: 'Upgrade to PRO for 50 GB/day bandwidth',
          pro: 'Daily 50 GB limit reached, resets at 00:00',
        };
        return res.status(429).json({
          error: 'Daily bandwidth limit exceeded',
          used: userRow.bandwidth_used,
          limit: userRow.bandwidth_limit,
          remaining: 0,
          usedFormatted: formatBytesServer(userRow.bandwidth_used),
          limitFormatted: formatBytesServer(userRow.bandwidth_limit),
          upgrade: upgradeMap[userRole] || 'Upgrade your plan for more bandwidth',
        });
      }
    }
  }

  // ─── 3.6. Check credits for credits-role users (per-GB billing) ───
  // 1 Credit = 1 GB (1,000₫/GB). Deduction based on actual file size.
  let creditsBalance = null;
  let totalCreditsDeducted = 0;
  let totalBandwidthDeducted = 0; // bytes deducted in this batch (for per-file running total)

  if (userRole === 'credits') {
    db.prepare('INSERT OR IGNORE INTO credits (user_id, balance) VALUES (?, 0)').run(userId);
    const creditRow = db.prepare('SELECT balance FROM credits WHERE user_id = ?').get(userId);
    creditsBalance = creditRow?.balance || 0;

    // Pre-check: must have some balance
    if (creditsBalance <= 0) {
      return res.status(402).json({
        error: 'Insufficient credits',
        balance: creditsBalance,
        billing: 'per-GB (1 Credit = 1 GB = 1,000₫)',
        topup: 'Top up credits to continue downloading',
      });
    }
  }

  // ─── 4. Get provider account ───
  let providerAccounts;
  try {
    providerAccounts = getAllPremiumAccounts();
    if (providerAccounts.length === 0) {
      logger.error('No premium provider accounts available');
      return res.status(503).json({
        error: userRole === 'admin'
          ? 'No premium provider accounts available'
          : 'Service temporarily unavailable, please try again later',
      });
    }
  } catch (err) {
    logger.error(`Provider pool error: ${err.message}`);
    return res.status(503).json({
      error: userRole === 'admin'
        ? `Provider pool unavailable: ${err.message}`
        : 'Service temporarily unavailable, please try again later',
    });
  }

  // ─── 5. Generate links ───
  const results = [];
  let successCount = 0;
  const HOST = `${req.protocol}://${req.get('host')}`;

  for (const url of validUrls) {
    logStep('LINKS', `Processing: ${url}`);

    // Pre-check if link is alive
    const linkCheck = await checkRapidgatorLink(url);

    if (!linkCheck.valid) {
      results.push({
        url,
        success: false,
        status: 'dead',
        error: linkCheck.reason,
      });

      // Log dead link (skip for guest — userId is a string, would violate FK)
      if (!isGuest) {
        db.prepare(
          'INSERT INTO usage_log (user_id, url, filename, status) VALUES (?, ?, ?, ?)'
        ).run(userId, url, null, 'dead');
      }

      continue;
    }

    // Try each provider account (max 2 retries)
    let generated = null;
    let usedAccount = null;

    for (let i = 0; i < Math.min(providerAccounts.length, 3); i++) {
      const account = providerAccounts[i];

      logStep('LINKS', `Trying provider: ${account.username} (${i + 1}/${Math.min(providerAccounts.length, 3)})`);

      generated = await generateLinkViaMobilism(url, account);

      if (generated.success) {
        usedAccount = account;
        break;
      }

      logger.warn(`Provider ${account.username} failed: ${generated.error}`);
    }

    if (generated && generated.success) {
      // Get file size via HEAD if not already known
      let fileSizeBytes = null;
      if (generated.directUrl) {
        fileSizeBytes = await getFileSizeHEAD(generated.directUrl);
      }

      // ── Check file size against user's remaining bandwidth ──
      const FILE_SIZE_LIMITS = {
        guest:   536870912,       // 500 MB
        free:    1610612736,      // 1.5 GB
        credits: 5368709120,      // 5 GB
        vip:     10737418240,     // 10 GB
        pro:     21474836480,     // 20 GB
        admin:   0,               // unlimited
      };

      const maxFileSize = FILE_SIZE_LIMITS[userRole] ?? FILE_SIZE_LIMITS.guest;
      if (maxFileSize > 0 && fileSizeBytes && fileSizeBytes > maxFileSize) {
        const fileSizeFmt = formatBytesServer(fileSizeBytes);
        const limitFmt = formatBytesServer(maxFileSize);
        const upgradeMap = {
          guest: 'Register free to download up to 1.5 GB, or upgrade to VIP/PRO',
          free: 'Upgrade to VIP (10 GB) or PRO (20 GB) for larger files',
          credits: 'Upgrade to VIP (10 GB) or PRO (20 GB) for larger files',
          vip: 'Upgrade to PRO for files up to 20 GB',
          pro: 'Max file size is 20 GB, system limit',
        };
        let fname = generated.filename || url.split('/').pop().replace(/#.*$/, '') || url;
        try { fname = decodeURIComponent(fname); } catch {}
        results.push({
          url,
          filename: fname,
          success: false,
          status: 'filesize',
          error: `File ${fileSizeFmt} exceeds ${limitFmt} limit for ${userRole.toUpperCase()} plan`,
          upgrade: upgradeMap[userRole] || 'Upgrade your plan',
          fileSizeBytes,
          fileSizeFormatted: fileSizeFmt,
        });
        continue;
      }

      // ── Check remaining bandwidth (per-file) ──
      // Uses running total from this batch to account for previous files in same request
      if (userRole !== 'admin' && fileSizeBytes) {
        let bwUsed = 0;
        let bwLimit = 0;

        if (isGuest) {
          const guestBwKey = `bw_${userId}`;
          if (!state.guestBandwidth) state.guestBandwidth = new Map();
          bwUsed = (state.guestBandwidth.get(guestBwKey) || 0) + totalBandwidthDeducted;
          bwLimit = req.user.bandwidth_limit || 524288000;
        } else {
          const userRow = db.prepare('SELECT bandwidth_used, bandwidth_limit FROM users WHERE id = ?').get(userId);
          bwUsed = (userRow?.bandwidth_used || 0) + totalBandwidthDeducted;
          bwLimit = userRow?.bandwidth_limit || 0;
        }

        if (bwLimit > 0 && (bwUsed + fileSizeBytes) > bwLimit) {
          const remainingBw = Math.max(0, bwLimit - bwUsed);
          const fileSizeFmt = formatBytesServer(fileSizeBytes);
          const remainFmt = formatBytesServer(remainingBw);
          const upgradeMap = {
            guest: 'Register free or upgrade to VIP/PRO for more bandwidth',
            free: 'Upgrade to VIP (20 GB/day) or PRO (50 GB/day)',
            credits: 'Upgrade to VIP or PRO for more bandwidth',
            vip: 'Upgrade to PRO for 50 GB/day bandwidth',
            pro: 'Daily 50 GB limit reached, resets at 00:00',
          };
          let fname = generated.filename || url.split('/').pop().replace(/#.*$/, '') || url;
          try { fname = decodeURIComponent(fname); } catch {}
          results.push({
            url,
            filename: fname,
            success: false,
            status: 'bandwidth',
            error: `File ${fileSizeFmt} exceeds remaining bandwidth (${remainFmt} left of ${formatBytesServer(bwLimit)})`,
            upgrade: upgradeMap[userRole] || 'Upgrade your plan for more bandwidth',
            fileSizeBytes,
            fileSizeFormatted: fileSizeFmt,
          });
          continue;
        }
      }

      // ── Check credits balance for per-GB billing ──
      if (userRole === 'credits' && fileSizeBytes) {
        const fileSizeGB = Math.round((fileSizeBytes / (1024 * 1024 * 1024)) * 100) / 100 || 0.01;
        if (creditsBalance - totalCreditsDeducted < fileSizeGB) {
          const remaining = Math.round((creditsBalance - totalCreditsDeducted) * 100) / 100;
          results.push({
            url,
            filename: generated.filename || url.split('/').pop() || url,
            success: false,
            status: 'error',
            error: `Insufficient credits, need ${fileSizeGB} GB, ${remaining} GB remaining`,
            upgrade: 'Top up credits to continue downloading',
          });
          continue;
        }
        // Track running deduction
        totalCreditsDeducted += fileSizeGB;
      }

      // ── Decode filename (Mobilism returns URL-encoded names like Korean) ──
      let filename = null;

      // 1) Use provider-extracted filename if available
      if (generated.filename) {
        try { filename = decodeURIComponent(generated.filename); } catch { filename = generated.filename; }
      }

      // 2) Extract from directUrl (most reliable for Korean/Unicode filenames)
      if ((!filename || !filename.match(/\.\w{2,5}$/)) && generated.directUrl) {
        try {
          const urlPath = new URL(generated.directUrl).pathname.split('/').pop();
          if (urlPath) {
            const decoded = decodeURIComponent(urlPath);
            if (decoded.match(/\.\w{2,5}$/)) {
              filename = decoded;
            }
          }
        } catch {}
      }

      // 3) Last resort: input URL path (strip # fragment)
      if (!filename || !filename.match(/\.\w{2,5}$/)) {
        let urlDerived = url.split('/').pop().replace(/#.*$/, '');
        try { urlDerived = decodeURIComponent(urlDerived); } catch {}
        if (urlDerived && urlDerived.match(/\.\w{2,5}$/)) {
          filename = urlDerived;
        }
      }

      filename = filename || 'download';

      // ── Build proxy URL for ALL users (signed token) ──
      let proxyUrl = null;
      let streamUrl = null;
      let downloadToken = null;
      if (filename && generated.directUrl) {
        // Handle filename collision (same name, different URL)
        let mapKey = filename;
        if (state.downloadMap.has(mapKey) && state.downloadMap.get(mapKey) !== generated.directUrl) {
          mapKey = filename.replace(/(\.[^.]+)$/, `_${Date.now().toString(36)}$1`);
        }
        state.downloadMap.set(mapKey, generated.directUrl);

        // Generate signed download token (30min expiry)
        downloadToken = signDownloadToken({
          id: userId,
          role: userRole,
          filename: mapKey,
          wait_time: (WAIT_TIMES[userRole] ?? 30),
        });

        const encodedKey = encodeURIComponent(mapKey);
        proxyUrl = `${HOST}/dl/${encodedKey}?token=${downloadToken}`;
        // Inline stream endpoint (same signed token) — supports HTTP Range for the
        // built-in video player. Only meaningful for playable media files.
        streamUrl = `${HOST}/dl/stream/${encodedKey}?token=${downloadToken}`;
      }

      // ── Extract host label ──
      let hostLabel = 'Unknown';
      try {
        const hn = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
        hostLabel = hn.split('.')[0];
        hostLabel = hostLabel.charAt(0).toUpperCase() + hostLabel.slice(1);
      } catch {}

      // ── Build result (directUrl hidden from non-admin) ──
      // When wait_time > 0, do NOT include proxyUrl in response (IDM intercepts it).
      // Instead, send downloadToken + downloadPath separately.
      // Frontend assembles URL only after countdown finishes.
      const waitSec = WAIT_TIMES[userRole] ?? 30;
      const resultObj = {
        url,
        success: true,
        status: 'success',
        filename,
        fileSize: generated.fileSize,
        fileSizeBytes,
        fileSizeFormatted: fileSizeBytes ? formatBytesServer(fileSizeBytes) : generated.fileSize,
        directUrl: userRole === 'admin' ? generated.directUrl : undefined,
        hostLabel,
        provider: userRole === 'admin' ? usedAccount?.username : undefined,
      };

      if (waitSec > 0) {
        // ── Anti-IDM: store download URL server-side, return only claimId ──
        const crypto = require('crypto');
        const claimId = crypto.randomUUID();
        state.pendingClaims.set(claimId, {
          proxyUrl,
          streamUrl,
          waitSeconds: waitSec,
          createdAt: Date.now(),
        });
        // Auto-cleanup after 30 minutes
        setTimeout(() => state.pendingClaims.delete(claimId), 30 * 60 * 1000);
        resultObj.claimId = claimId;
      } else {
        // No wait time — safe to include proxyUrl directly
        resultObj.proxyUrl = proxyUrl;
        resultObj.streamUrl = streamUrl;
      }

      results.push(resultObj);

      // Track bandwidth deducted for this file (only for roles with bandwidth limits)
      if (fileSizeBytes && fileSizeBytes > 0 && userRole !== 'admin' && userRole !== 'credits') {
        totalBandwidthDeducted += fileSizeBytes;
      }

      // Log success
      if (!isGuest) {
        db.prepare(
          'INSERT INTO usage_log (user_id, url, filename, file_size, status) VALUES (?, ?, ?, ?, ?)'
        ).run(userId, url, filename, fileSizeBytes || 0, 'success');
      }

      successCount++;
    } else {
      // Internal provider errors (auth failures, API issues) are NEVER exposed to users.
      // Only admins see the real error for debugging. All others get a generic message.
      const internalError = generated?.error || 'Unknown error';
      const isUpstream = generated?.isUpstream === true;
      logger.warn(`Link generation failed for ${url}: ${internalError}${isUpstream ? ' [UPSTREAM]' : ''}`);

      // Give different user-facing messages for upstream vs auth errors
      let userError;
      if (isUpstream) {
        userError = 'Download server temporarily unavailable, please try again in a few minutes';
      } else {
        userError = 'Failed to generate link, service temporarily unavailable, please try again later';
      }

      results.push({
        url,
        success: false,
        status: isUpstream ? 'upstream_error' : 'error',
        error: userRole === 'admin' ? internalError : userError,
        filename: linkCheck.filename,
        fileSize: linkCheck.size,
        retryable: isUpstream, // frontend can show retry button
      });
    }
  }

   // ─── 6. Update daily quota ───
  if (successCount > 0) {
    if (isGuest) {
      const guestKey = `${userId}:${today}`;
      state.guestQuota.set(guestKey, (state.guestQuota.get(guestKey) || 0) + successCount);

      // Also update fingerprint-level quota (anti-VPN abuse)
      const fingerprint = req.user.guest_fingerprint;
      if (fingerprint) {
        const fpKey = `${fingerprint}:${today}`;
        state.guestFpQuota.set(fpKey, (state.guestFpQuota.get(fpKey) || 0) + successCount);
      }
    } else {
      db.prepare(`
        INSERT INTO daily_quota (user_id, date, links_used)
        VALUES (?, ?, ?)
        ON CONFLICT(user_id, date) DO UPDATE SET links_used = links_used + ?
      `).run(userId, today, successCount, successCount);
    }
  }

  // ─── 6.5. Deduct credits for credits-role users (per-GB billing) ───
  // 1 Credit = 1 GB = 1,000₫. Deduction based on actual file size.
  // Uses atomic SQL conditional UPDATE to prevent race conditions.
  let newCreditsBalance = creditsBalance;
  if (userRole === 'credits' && totalCreditsDeducted > 0) {
    const deduction = Math.round(totalCreditsDeducted * 100) / 100; // round to 0.01 GB

    // Atomic deduction: only succeeds if balance >= deduction
    const result = db.prepare(
      "UPDATE credits SET balance = ROUND(balance - ?, 2), total_spent = total_spent + ?, updated_at = datetime('now') WHERE user_id = ? AND balance >= ?"
    ).run(deduction, deduction, userId, deduction);

    if (result.changes === 0) {
      // Race condition detected — balance was modified by another request
      logStep('CREDITS', `⚠️ Atomic deduction failed for user #${userId}: balance insufficient (race condition prevented)`);
    } else {
      // Read back the actual new balance from DB
      const updated = db.prepare('SELECT balance FROM credits WHERE user_id = ?').get(userId);
      newCreditsBalance = updated?.balance ?? 0;

      db.prepare(`
        INSERT INTO credit_transactions (user_id, amount, type, description, balance_after)
        VALUES (?, ?, 'usage', ?, ?)
      `).run(userId, -deduction, `${successCount} file(s), ${deduction} GB`, newCreditsBalance);

      logStep('CREDITS', `Deducted ${deduction} GB credits from user #${userId} (${successCount} files, balance: ${newCreditsBalance} GB)`);
    }
  }

  // ─── 6.6. Deduct bandwidth immediately at generate time ───
  // Bandwidth = file size. Deducted immediately when link is generated,
  // not during actual download. Simple, no bypass possible.
  let newBandwidthUsed = 0;
  let bandwidthLimit = 0;
  if (totalBandwidthDeducted > 0) {
    if (isGuest) {
      const guestBwKey = `bw_${userId}`;
      if (!state.guestBandwidth) state.guestBandwidth = new Map();
      const current = state.guestBandwidth.get(guestBwKey) || 0;
      newBandwidthUsed = current + totalBandwidthDeducted;
      state.guestBandwidth.set(guestBwKey, newBandwidthUsed);
      bandwidthLimit = req.user.bandwidth_limit || 524288000;
      logStep('BANDWIDTH', `Guest ${userId}: +${formatBytesServer(totalBandwidthDeducted)} → ${formatBytesServer(newBandwidthUsed)} / ${formatBytesServer(bandwidthLimit)}`);
    } else {
      // Atomic conditional UPDATE — only succeeds if (limit unlimited) or (used + deducted <= limit).
      // Prevents race where 2 concurrent batches both pass pre-check then both UPDATE,
      // exceeding the limit. If changes=0, a parallel request consumed the bandwidth first.
      const updateResult = db.prepare(
        'UPDATE users SET bandwidth_used = bandwidth_used + ? WHERE id = ? AND (bandwidth_limit = 0 OR bandwidth_used + ? <= bandwidth_limit)'
      ).run(totalBandwidthDeducted, userId, totalBandwidthDeducted);
      if (updateResult.changes === 0) {
        logStep('BANDWIDTH', `⚠️ Race detected for user #${userId} (${userRole}): deduct ${formatBytesServer(totalBandwidthDeducted)} would exceed limit, request granted but bandwidth NOT counted`);
      }
      const updated = db.prepare('SELECT bandwidth_used, bandwidth_limit FROM users WHERE id = ?').get(userId);
      newBandwidthUsed = updated?.bandwidth_used || 0;
      bandwidthLimit = updated?.bandwidth_limit || 0;
      logStep('BANDWIDTH', `User #${userId} (${userRole}): +${formatBytesServer(totalBandwidthDeducted)} → ${formatBytesServer(newBandwidthUsed)} / ${bandwidthLimit > 0 ? formatBytesServer(bandwidthLimit) : 'unlimited'}`);
    }
  }

  // ─── 7. Return results ───
  let quotaUsed = linksUsed + successCount;
  if (!isGuest) {
    const newQuota = db.prepare('SELECT links_used FROM daily_quota WHERE user_id = ? AND date = ?').get(userId, today);
    quotaUsed = newQuota?.links_used || quotaUsed;
  }

  logStep('LINKS', `Generated ${successCount}/${validUrls.length} links for ${isGuest ? 'guest' : 'user #' + userId}`);


  const response = {
    results,
    invalid: invalidUrls.length > 0 ? invalidUrls : undefined,
    quota: {
      used: quotaUsed,
      limit: dailyLimit,
      remaining: dailyLimit === 0 ? 'unlimited' : Math.max(0, dailyLimit - quotaUsed),
    },
    wait_time: WAIT_TIMES[userRole] ?? 30,
    is_guest: isGuest || undefined,
  };

  // Include bandwidth info only for roles with actual bandwidth limits and successful downloads
  if (bandwidthLimit > 0 && successCount > 0) {
    response.bandwidth = {
      used: newBandwidthUsed,
      limit: bandwidthLimit,
      remaining: Math.max(0, bandwidthLimit - newBandwidthUsed),
      deducted: totalBandwidthDeducted,
      usedFormatted: formatBytesServer(newBandwidthUsed),
      limitFormatted: formatBytesServer(bandwidthLimit),
      deductedFormatted: formatBytesServer(totalBandwidthDeducted),
    };
  }

  // Include credits info for credits-role users
  if (userRole === 'credits') {
    response.credits = {
      balance: newCreditsBalance,
      gb_deducted: Math.round(totalCreditsDeducted * 100) / 100,
      billing: 'per-GB',
      rate: '1,000₫/GB',
    };
  }

  return res.json(response);
});

// ================================================================
// POST /api/links/inspect  [adminOnly]
// ================================================================
router.post('/inspect', authRequired, adminOnly, async (req, res) => {
  const { url } = req.body;

  if (!url || typeof url !== 'string') {
    return res.status(400).json({ error: 'url is required' });
  }

  logStep('LINKS', `Inspect: ${url}`);

  try {
    // Get active provider account
    let account;
    try {
      account = getActiveAccount();
    } catch {
      const all = getAllPremiumAccounts();
      if (all.length === 0) {
        return res.status(503).json({ error: 'No provider accounts available' });
      }
      account = all[0];
    }

    const cleanUrl = url.replace(/#.*$/, '');
    // Use mobilism0000 for the downloader app (account.password is the forum password)
    const postBody = `username=${encodeURIComponent(account.username)}&password=${encodeURIComponent('mobilism0000')}`;

    const cookieStr = buildCookieString();
    let mobilismUrl = '';
    let stdout = '';
    let cfInfo = null;
    for (const dlBase of MOBILISM_DL_BASES) {
      const dlOrigin = new URL(dlBase).origin;
      mobilismUrl = `${dlBase}?dl=${cleanUrl}`;
      const args = [
        '-s', '--compressed', '-L',
        '--connect-timeout', '15',
        '--max-time', '60',
        '-X', 'POST',
        '-H', 'Content-Type: application/x-www-form-urlencoded',
        '-H', `Origin: ${dlOrigin}`,
        '-d', postBody,
      ];

      if (cookieStr) {
        args.push('-b', cookieStr);
      }

      args.push(mobilismUrl);

      ({ stdout } = await curlImpersonate(args));
      cfInfo = getCloudflareChallengeInfo(stdout);
      if (!cfInfo) break;
      logStep('LINKS', `Inspect: Cloudflare challenge from ${dlOrigin} (marker: ${cfInfo.marker}), trying next host`);
    }

    const fileInfo = extractFileInfo(stdout);
    const extractedLinks = extractDownloadLink(stdout);

    return res.json({
      url,
      mobilismUrl,
      cloudflare: cfInfo,
      fileInfo,
      extractedLinks,
      rawLength: stdout.length,
      rawHtml: stdout,
      provider: account.username,
    });
  } catch (err) {
    logger.error(`Inspect error: ${err.message}`);
    return res.status(500).json({ error: `Inspect failed: ${err.message}` });
  }
});

// ================================================================
// GET /api/links/history
// ================================================================
router.get('/history', authRequired, (req, res) => {
  const db = getDb();
  const userId = req.user.id;
  const userRole = req.user.role;

  let history;

  // History limits per role
  const HISTORY_CONFIG = {
    free:    { days: 7,  limit: 50 },
    credits: { days: 30, limit: 100 },
    vip:     { days: 0,  limit: 200 },   // 0 = no time limit
    pro:     { days: 0,  limit: 500 },
    admin:   { days: 0,  limit: 1000 },
  };
  const hc = HISTORY_CONFIG[userRole] || HISTORY_CONFIG.free;

  if (hc.days > 0) {
    history = db.prepare(`
      SELECT id, url, filename, file_size, status, created_at
      FROM usage_log
      WHERE user_id = ? AND created_at >= datetime('now', '-' || ? || ' days')
      ORDER BY created_at DESC
      LIMIT ?
    `).all(userId, hc.days, hc.limit);
  } else {
    history = db.prepare(`
      SELECT id, url, filename, file_size, status, created_at
      FROM usage_log
      WHERE user_id = ?
      ORDER BY created_at DESC
      LIMIT ?
    `).all(userId, hc.limit);
  }

  return res.json({ history, total: history.length });
});

// ================================================================
// DELETE /api/links/history — Clear link history (admin, vip, pro)
// ================================================================
router.delete('/history', authRequired, (req, res) => {
  const userRole = req.user.role;
  const allowedRoles = ['admin', 'vip', 'pro'];
  if (!allowedRoles.includes(userRole)) {
    return res.status(403).json({ error: 'Upgrade to VIP or PRO to clear history' });
  }

  const db = getDb();
  const result = db.prepare('DELETE FROM usage_log WHERE user_id = ?').run(req.user.id);
  logStep('USER', `Cleared ${result.changes} history entries for user #${req.user.id} (${userRole})`);

  return res.json({ success: true, deleted: result.changes });
});

// ════════════════════════════════════════════════════
// POST /api/links/claim — get download URL after wait time
// ════════════════════════════════════════════════════
router.post('/claim', (req, res) => {
  const { claimId } = req.body;
  if (!claimId) return res.status(400).json({ error: 'claimId is required' });

  const claim = state.pendingClaims.get(claimId);
  if (!claim) {
    logger.warn(`CLAIM      Claim not found: ${claimId.substring(0, 8)}... (total pending: ${state.pendingClaims.size})`);
    return res.status(404).json({ error: 'Claim not found or expired' });
  }

  // ── Enforce minimum wait time server-side (safety net) ──
  const elapsed = (Date.now() - claim.createdAt) / 1000;
  if (elapsed < claim.waitSeconds) {
    const remaining = Math.ceil(claim.waitSeconds - elapsed);
    logger.info(`CLAIM      Wait not done: ${remaining}s remaining for ${claimId.substring(0, 8)}...`);
    return res.status(403).json({
      error: `Please wait ${remaining} seconds`,
      wait_remaining: remaining,
    });
  }

  // ── Return download URL and delete claim (one-time use) ──
  const proxyUrl = claim.proxyUrl;
  const streamUrl = claim.streamUrl || null;
  state.pendingClaims.delete(claimId);
  logger.info(`CLAIM      ✓ Claimed: ${claimId.substring(0, 8)}... (elapsed: ${Math.round(elapsed)}s)`);

  return res.json({ success: true, proxyUrl, streamUrl });
});

module.exports = router;
// Exposed for the link-retry regression test.
module.exports._generateLinkViaMobilism = generateLinkViaMobilism;
module.exports._MOBILISM_DL_BASES = MOBILISM_DL_BASES;
