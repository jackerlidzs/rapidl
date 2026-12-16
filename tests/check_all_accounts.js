/**
 * Check ALL provider accounts login status on:
 *   1. dl.mobilism.org (downloader) - using mobilism0000 password
 *   2. mblservices.org (premium check) - using mobilism0000 password
 *
 * Usage:
 *   node tests/check_all_accounts.js
 */

require('dotenv').config();
const { initDatabase, getDb } = require('../src/db/database');
const { curlImpersonate } = require('../src/shared/helpers');

process.env.CURLIMPERSONATE_PATH = process.env.CURLIMPERSONATE_PATH || 'C:\\Users\\jacke\\.cuimp\\binaries\\bin\\curl-impersonate.exe';

const DL_URL = 'https://dl.mobilism.org/amember/downloader/downloader/app/bindex3.php';
const MBL_LOGIN_URL = 'https://mblservices.org/amember/login';
const MBL_MEMBER_URL = 'https://mblservices.org/amember/member';

/**
 * Test login on dl.mobilism.org
 */
async function checkDlMobilism(username, password) {
  const postBody = `username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`;
  try {
    const { stdout } = await curlImpersonate([
      '-s', '--compressed', '-L',
      '--connect-timeout', '15',
      '--max-time', '30',
      '-X', 'POST',
      '-H', 'Content-Type: application/x-www-form-urlencoded',
      '-H', 'Origin: https://dl.mobilism.org',
      '-H', `Referer: ${DL_URL}`,
      '-d', postBody,
      DL_URL,
    ]);

    const lower = (stdout || '').toLowerCase();
    const len = stdout?.length || 0;

    if (lower.includes('username or password is incorrect')) return { status: '❌ AUTH_FAIL', detail: 'Wrong password' };
    if (lower.includes('not a premium member')) return { status: '❌ NOT_PREMIUM', detail: 'Not premium' };
    if (lower.includes('premium has expired') || lower.includes('account expired') || lower.includes('renew account'))
      return { status: '❌ EXPIRED', detail: 'Premium expired' };
    if (lower.includes('account is not active')) return { status: '❌ INACTIVE', detail: 'Account not active' };
    if (lower.includes("try 'mobilism0000'") || lower.includes("try &#39;mobilism0000&#39;"))
      return { status: '⚠️ WRONG_PW', detail: 'Need mobilism0000' };
    if (lower.includes('download-link not found') || lower.includes('rg temporarily not available') || lower.includes('temporarily not available'))
      return { status: '✅ AUTH_OK (RG down)', detail: 'Auth OK but RG not available (upstream)' };
    if (lower.includes('no download link'))
      return { status: '✅ AUTH_OK', detail: 'Auth OK (no dl param)', len };
    // If we got HTML with form or download content
    if (len > 500 && !lower.includes('cloudflare'))
      return { status: '✅ AUTH_OK', detail: `Auth OK, html_len=${len}` };
    if (lower.includes('cloudflare') || lower.includes('just a moment'))
      return { status: '⚠️ CF_BLOCK', detail: 'Cloudflare challenge' };

    return { status: '❓ UNKNOWN', detail: `html_len=${len}`, snippet: (stdout || '').substring(0, 200) };
  } catch (err) {
    return { status: '❌ ERROR', detail: err.message };
  }
}

/**
 * Test login on mblservices.org + check premium status
 */
async function checkMblServices(username, password) {
  try {
    // Step 1: Login
    const { stdout: loginHtml } = await curlImpersonate([
      '-s', '--compressed', '-L',
      '--connect-timeout', '15',
      '--max-time', '30',
      '-X', 'POST',
      '-H', 'Content-Type: application/x-www-form-urlencoded',
      '-H', 'Origin: https://mblservices.org',
      '-H', 'Referer: https://mblservices.org/amember/login',
      '-c', '-',  // output cookies to stdout
      '-d', `amember_login=${encodeURIComponent(username)}&amember_pass=${encodeURIComponent(password)}`,
      MBL_LOGIN_URL,
    ]);

    const lower = (loginHtml || '').toLowerCase();
    const len = loginHtml?.length || 0;

    // Extract session cookie from Set-Cookie header in response
    // Actually -c - outputs to stdout mixed with HTML, let's use a different approach
    // We'll use cookie jar file approach

    if (lower.includes('incorrect login') || lower.includes('incorrect username') || lower.includes('user not found') || lower.includes('invalid login'))
      return { status: '❌ AUTH_FAIL', detail: 'Wrong credentials' };

    // Check if login produced a redirect/member page
    if (lower.includes('member') && (lower.includes('active') || lower.includes('subscription') || lower.includes('premium'))) {
      // Try to extract expiry
      const expiryMatch = loginHtml.match(/(\d{4}-\d{2}-\d{2})/);
      const expiry = expiryMatch ? expiryMatch[1] : 'unknown';
      
      if (lower.includes('expired'))
        return { status: '❌ EXPIRED', detail: `Premium expired (${expiry})` };
      
      return { status: '✅ PREMIUM', detail: `Active premium, expiry: ${expiry}`, len };
    }

    if (lower.includes('cloudflare') || lower.includes('just a moment'))
      return { status: '⚠️ CF_BLOCK', detail: 'Cloudflare challenge' };

    // Fallback: check raw HTML
    if (len < 100)
      return { status: '❓ EMPTY', detail: `Response too short: ${len}` };

    return { status: '❓ UNKNOWN', detail: `html_len=${len}`, snippet: (loginHtml || '').substring(0, 300) };
  } catch (err) {
    return { status: '❌ ERROR', detail: err.message };
  }
}

/**
 * Alternative: check mblservices with cookie jar (more reliable)
 */
async function checkMblServicesWithCookieJar(username, password) {
  const fs = require('fs');
  const path = require('path');
  const cookieFile = path.join(__dirname, `../.tmp_cookie_${username}.txt`);

  try {
    // Step 1: Login with cookie jar
    const { stdout: loginResp } = await curlImpersonate([
      '-s', '--compressed', '-L',
      '--connect-timeout', '15',
      '--max-time', '30',
      '-X', 'POST',
      '-H', 'Content-Type: application/x-www-form-urlencoded',
      '-c', cookieFile,
      '-d', `amember_login=${encodeURIComponent(username)}&amember_pass=${encodeURIComponent(password)}`,
      MBL_LOGIN_URL,
    ]);

    const loginLower = (loginResp || '').toLowerCase();

    if (loginLower.includes('incorrect login') || loginLower.includes('incorrect username') || loginLower.includes('user not found') || loginLower.includes('invalid login'))
      return { status: '❌ AUTH_FAIL', detail: 'Wrong credentials' };

    if (loginLower.includes('cloudflare') || loginLower.includes('just a moment'))
      return { status: '⚠️ CF_BLOCK', detail: 'Cloudflare challenge on login' };

    // Step 2: Visit member page with cookies
    const { stdout: memberResp } = await curlImpersonate([
      '-s', '--compressed', '-L',
      '--connect-timeout', '15',
      '--max-time', '30',
      '-b', cookieFile,
      MBL_MEMBER_URL,
    ]);

    const memberLower = (memberResp || '').toLowerCase();
    const memberLen = memberResp?.length || 0;

    // Extract expiry date
    const expiryMatch = memberResp?.match(/(\d{4}-\d{2}-\d{2})/);
    const expiry = expiryMatch ? expiryMatch[1] : null;

    // Check premium status
    const isPremium = memberLower.includes('premium') || memberLower.includes('active') || memberLower.includes('subscription');
    const isExpired = memberLower.includes('expired') || memberLower.includes('no active');
    const isLoginPage = memberLower.includes('amember_login') || memberLower.includes('login');

    if (isLoginPage && !isPremium)
      return { status: '❌ AUTH_FAIL', detail: 'Login failed (redirected to login page)' };
    if (isExpired)
      return { status: '❌ EXPIRED', detail: `Premium expired${expiry ? ` (${expiry})` : ''}` };
    if (isPremium)
      return { status: '✅ PREMIUM', detail: `Active${expiry ? `, expires: ${expiry}` : ''}`, len: memberLen };

    return { status: '❓ UNKNOWN', detail: `html_len=${memberLen}`, snippet: (memberResp || '').substring(0, 300) };
  } catch (err) {
    return { status: '❌ ERROR', detail: err.message };
  } finally {
    try { fs.unlinkSync(cookieFile); } catch {}
  }
}

async function main() {
  initDatabase();
  const db = getDb();

  const accounts = db.prepare(`
    SELECT id, username, password, email, premium, is_active, expires_at, created_at
    FROM provider_accounts
    ORDER BY id ASC
  `).all();

  console.log(`\n${'═'.repeat(80)}`);
  console.log(`  MOBILISM ACCOUNT POOL CHECK — ${accounts.length} accounts`);
  console.log(`  Time: ${new Date().toISOString()}`);
  console.log(`${'═'.repeat(80)}\n`);

  const results = [];

  for (let i = 0; i < accounts.length; i++) {
    const a = accounts[i];
    console.log(`[${i + 1}/${accounts.length}] ──── Account: ${a.username} (ID: ${a.id}) ────`);
    console.log(`  DB: premium=${a.premium}, active=${a.is_active}, expires=${a.expires_at || 'N/A'}`);

    // Check dl.mobilism.org (always use mobilism0000)
    process.stdout.write('  dl.mobilism.org: checking... ');
    const dlResult = await checkDlMobilism(a.username, 'mobilism0000');
    console.log(`${dlResult.status} — ${dlResult.detail}`);

    // Check mblservices.org (use mobilism0000)
    process.stdout.write('  mblservices.org: checking... ');
    const mblResult = await checkMblServicesWithCookieJar(a.username, 'mobilism0000');
    console.log(`${mblResult.status} — ${mblResult.detail}`);

    // Also try with account password if different from mobilism0000
    if (a.password && a.password !== 'mobilism0000') {
      process.stdout.write(`  mblservices.org (acc pw): checking... `);
      const mblResult2 = await checkMblServicesWithCookieJar(a.username, a.password);
      console.log(`${mblResult2.status} — ${mblResult2.detail}`);
    }

    results.push({
      id: a.id,
      username: a.username,
      db_premium: a.premium,
      db_active: a.is_active,
      db_expires: a.expires_at,
      dl_mobilism: dlResult.status,
      dl_detail: dlResult.detail,
      mblservices: mblResult.status,
      mbl_detail: mblResult.detail,
    });

    if (dlResult.snippet) console.log(`  [snippet] ${dlResult.snippet}`);
    if (mblResult.snippet) console.log(`  [snippet] ${mblResult.snippet}`);
    console.log();
  }

  // Summary
  console.log(`\n${'═'.repeat(80)}`);
  console.log('  SUMMARY');
  console.log(`${'═'.repeat(80)}`);
  console.log(`\n  ${'Username'.padEnd(20)} ${'dl.mobilism.org'.padEnd(25)} ${'mblservices.org'.padEnd(25)} DB Status`);
  console.log(`  ${'─'.repeat(20)} ${'─'.repeat(25)} ${'─'.repeat(25)} ${'─'.repeat(15)}`);

  for (const r of results) {
    const dbStatus = r.db_premium ? (r.db_active ? 'active+premium' : 'premium') : 'free';
    console.log(`  ${r.username.padEnd(20)} ${r.dl_mobilism.padEnd(25)} ${r.mblservices.padEnd(25)} ${dbStatus}`);
  }

  const dlOk = results.filter(r => r.dl_mobilism.includes('✅')).length;
  const mblOk = results.filter(r => r.mblservices.includes('✅')).length;
  const dlFail = results.filter(r => r.dl_mobilism.includes('❌')).length;
  const mblFail = results.filter(r => r.mblservices.includes('❌')).length;

  console.log(`\n  dl.mobilism.org:  ✅ ${dlOk} OK | ❌ ${dlFail} FAIL | ❓ ${results.length - dlOk - dlFail} UNKNOWN`);
  console.log(`  mblservices.org: ✅ ${mblOk} OK | ❌ ${mblFail} FAIL | ❓ ${results.length - mblOk - mblFail} UNKNOWN`);
  console.log();
}

main().catch(console.error);
