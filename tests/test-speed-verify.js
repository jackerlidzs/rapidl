#!/usr/bin/env node
/**
 * RapidDL — Speed Limit Verification Test
 * Generates ONE link via admin, then downloads the same file
 * with tokens set to different roles to verify --limit-rate.
 *
 * Usage: node tests/test-speed-verify.js [rapidgator-url]
 */

const http = require('http');
const jwt = require('jsonwebtoken');
const path = require('path');
const crypto = require('crypto');

require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

const BASE = `http://localhost:${process.env.PORT || 3000}`;
const JWT_SECRET = process.env.JWT_SECRET;
const TEST_URL = process.argv[2] || 'https://rapidgator.net/file/3ab4053fb302c89756749253d5903e65#';

const SPEED_LIMITS = {
  free:    { limit: 1572864,  label: '1.5 MB/s' },
  credits: { limit: 3145728,  label: '3 MB/s' },
  vip:     { limit: 5242880,  label: '5 MB/s' },
  pro:     { limit: 0,        label: 'Unlimited' },
  admin:   { limit: 0,        label: 'Unlimited' },
};

function fmtB(b) {
  if (b >= 1073741824) return (b / 1073741824).toFixed(2) + ' GB';
  if (b >= 1048576) return (b / 1048576).toFixed(2) + ' MB';
  if (b >= 1024) return (b / 1024).toFixed(1) + ' KB';
  return b + ' B';
}

function httpReq(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = http.request({
      hostname: parsed.hostname, port: parsed.port,
      path: parsed.pathname + parsed.search,
      method: opts.method || 'GET',
      headers: { ...opts.headers },
      timeout: 60000,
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

function downloadMeasure(url, maxTimeSec = 10) {
  return new Promise((resolve) => {
    const parsed = new URL(url);
    const startTime = Date.now();
    let totalBytes = 0;
    let finished = false;

    const req = http.request({
      hostname: parsed.hostname, port: parsed.port,
      path: parsed.pathname + parsed.search,
      method: 'GET',
    }, (res) => {
      if (res.statusCode !== 200) {
        let data = '';
        res.on('data', c => data += c);
        res.on('end', () => resolve({ error: `HTTP ${res.statusCode}`, bytes: 0, speed: 0 }));
        return;
      }

      const timer = setTimeout(() => {
        if (!finished) { finished = true; res.destroy(); finish(); }
      }, maxTimeSec * 1000);

      res.on('data', (chunk) => { totalBytes += chunk.length; });
      res.on('end', () => { clearTimeout(timer); if (!finished) { finished = true; finish(); } });
      res.on('close', () => { clearTimeout(timer); if (!finished) { finished = true; finish(); } });

      function finish() {
        const elapsed = (Date.now() - startTime) / 1000;
        resolve({ bytes: totalBytes, elapsed, speed: elapsed > 0 ? totalBytes / elapsed : 0 });
      }
    });
    req.on('error', (e) => resolve({ error: e.message, bytes: 0, speed: 0 }));
    req.end();
  });
}

// Sign a download token for a specific role (mimics what links.js does)
function signDownloadToken(role, filename, directUrl) {
  return jwt.sign({
    filename, directUrl,
    id: 999, role,
    wait_until: 0, // no wait
    type: 'download',
  }, JWT_SECRET, { expiresIn: '5m' });
}

async function main() {
  console.log('═══════════════════════════════════════════════');
  console.log('  RapidDL — Speed Limit Verification');
  console.log('═══════════════════════════════════════════════');
  console.log(`  Test URL: ${TEST_URL}`);
  console.log(`  Measure: 10 seconds per role\n`);

  // Check server
  try { await httpReq(`${BASE}/health`); } catch {
    console.error('✗ Server not running'); process.exit(1);
  }

  // Step 1: Generate link via admin to get directUrl
  console.log('── Step 1: Generate link via admin ──');
  const Database = require('better-sqlite3');
  const dbPath = path.resolve(__dirname, '..', process.env.DB_PATH || './data/rapiddl.db');
  const db = new Database(dbPath, { readonly: true });
  const admin = db.prepare("SELECT id, username FROM users WHERE role = 'admin' LIMIT 1").get();
  db.close();

  if (!admin) { console.error('No admin user found'); process.exit(1); }

  const adminToken = jwt.sign(
    { id: admin.id, username: admin.username, role: 'admin', status: 'active' },
    JWT_SECRET, { expiresIn: '10m' }
  );

  const genRes = await httpReq(`${BASE}/api/links/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${adminToken}` },
    body: { urls: [TEST_URL] },
  });

  if (genRes.status !== 200 || !genRes.data?.results?.[0]?.success) {
    console.error('Generate failed:', genRes.data?.results?.[0]?.error || genRes.data?.error || genRes.status);
    process.exit(1);
  }

  const result = genRes.data.results[0];
  console.log(`  ✓ File: ${result.filename} (${result.fileSize})`);

  // The download URL contains the filename — we need to extract it
  const filename = result.filename;
  const proxyUrl = result.downloadUrl || result.proxyUrl;

  if (!proxyUrl) {
    console.error('No proxy URL found');
    process.exit(1);
  }

  // Extract the download path from the proxy URL
  let downloadPath;
  try {
    const parsedProxy = new URL(proxyUrl);
    downloadPath = parsedProxy.pathname; // /dl/filename.mp4
  } catch {
    // If proxyUrl is already a path
    downloadPath = proxyUrl.split('?')[0];
  }

  console.log(`  ✓ Proxy: ${downloadPath}\n`);

  // Step 2: Test download speed for each role
  const rolesToTest = ['free', 'vip', 'pro', 'admin'];
  const results = [];

  for (const role of rolesToTest) {
    const info = SPEED_LIMITS[role];
    console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
    console.log(`  ${role.toUpperCase()} — Expected: ${info.label}`);
    console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);

    // Create download token with the role
    // Must include purpose:'dl' to pass verifyDownloadToken
    const dlToken = jwt.sign({
      filename,
      id: admin.id,
      role: role,
      wait_until: 0,
      purpose: 'dl',
    }, JWT_SECRET, { expiresIn: '5m' });

    const fullUrl = `${BASE}${downloadPath}?token=${encodeURIComponent(dlToken)}`;

    console.log(`  → Downloading for 10 seconds...`);
    const dl = await downloadMeasure(fullUrl, 10);

    if (dl.error) {
      console.log(`  ✗ Error: ${dl.error}\n`);
      continue;
    }

    const avgSpeed = dl.speed;
    const speedStr = `${fmtB(Math.round(avgSpeed))}/s`;

    console.log(`  → Downloaded: ${fmtB(dl.bytes)} in ${dl.elapsed.toFixed(1)}s`);
    console.log(`  → Avg speed: ${speedStr}`);

    if (info.limit > 0) {
      const tolerance = info.limit * 0.25; // 25% tolerance
      const withinLimit = avgSpeed <= info.limit + tolerance;
      if (withinLimit) {
        console.log(`  ✅ PASS: ${speedStr} ≤ ${info.label} (+25% tolerance)`);
      } else {
        console.log(`  ❌ FAIL: ${speedStr} EXCEEDS ${info.label}`);
      }
    } else {
      console.log(`  ✅ Unlimited: ${speedStr}`);
    }

    results.push({ role, avgSpeed, limit: info.limit, label: info.label, bytes: dl.bytes, elapsed: dl.elapsed });
    console.log('');
  }

  // Summary
  console.log('═══════════════════════════════════════════════');
  console.log('  Speed Test Summary');
  console.log('═══════════════════════════════════════════════');
  console.log('  Role      | Measured      | Limit           | Status');
  console.log('  ----------|---------------|-----------------|-------');
  for (const r of results) {
    const measured = `${fmtB(Math.round(r.avgSpeed))}/s`.padEnd(13);
    const limit = r.limit > 0 ? `${r.label}`.padEnd(15) : 'Unlimited      ';
    const ok = r.limit === 0 || r.avgSpeed <= r.limit * 1.25;
    console.log(`  ${r.role.toUpperCase().padEnd(10)}| ${measured} | ${limit} | ${ok ? '✅' : '❌'}`);
  }
  console.log('');
}

main().catch(err => { console.error('Fatal:', err.message); process.exit(1); });
