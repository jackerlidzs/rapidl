#!/usr/bin/env node
/**
 * RapidDL — Real Download Speed Test
 * Tests actual download speed for each role using a real Rapidgator link.
 *
 * Usage: node tests/test-download-speed.js [rapidgator-url]
 */

const http = require('http');
const jwt = require('jsonwebtoken');
const path = require('path');
const fs = require('fs');

require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

const BASE = `http://localhost:${process.env.PORT || 3000}`;
const JWT_SECRET = process.env.JWT_SECRET;
const TEST_URL = process.argv[2] || 'https://rapidgator.net/file/3ab4053fb302c89756749253d5903e65#';

// Expected speeds: { role: bytes/sec }
const EXPECTED_SPEEDS = {
  free:    { limit: 1572864,  label: '1.5 MB/s' },
  // credits: 3 MB/s, vip: 5 MB/s — need real users
  // We'll test with admin (no limit) as baseline
  admin:   { limit: 0, label: 'Unlimited' },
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
      timeout: 30000,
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

// Download first N bytes and measure speed
function downloadAndMeasure(url, headers, maxBytes = 5 * 1024 * 1024, maxTimeSec = 15) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const startTime = Date.now();
    let totalBytes = 0;
    let timedOut = false;

    const req = http.request({
      hostname: parsed.hostname, port: parsed.port,
      path: parsed.pathname + parsed.search,
      method: 'GET',
      headers: headers || {},
    }, (res) => {
      if (res.statusCode !== 200) {
        let data = '';
        res.on('data', c => data += c);
        res.on('end', () => resolve({ error: `HTTP ${res.statusCode}: ${data.substring(0, 200)}`, bytes: 0, speed: 0 }));
        return;
      }

      const timer = setTimeout(() => {
        timedOut = true;
        res.destroy();
      }, maxTimeSec * 1000);

      res.on('data', (chunk) => {
        totalBytes += chunk.length;
        if (totalBytes >= maxBytes) {
          clearTimeout(timer);
          res.destroy();
        }
      });

      res.on('end', () => finish());
      res.on('close', () => finish());
      res.on('error', () => finish());

      let finished = false;
      function finish() {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        const elapsed = (Date.now() - startTime) / 1000;
        const speed = elapsed > 0 ? totalBytes / elapsed : 0;
        resolve({ bytes: totalBytes, elapsed, speed, timedOut });
      }
    });

    req.on('error', (e) => resolve({ error: e.message, bytes: 0, speed: 0 }));
    req.end();
  });
}

async function generateLink(token, fingerprint) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (fingerprint) headers['X-Fingerprint'] = fingerprint;

  const res = await httpReq(`${BASE}/api/links/generate`, {
    method: 'POST',
    headers,
    body: { urls: [TEST_URL] },
  });
  return res;
}

async function main() {
  console.log('═══════════════════════════════════════════════');
  console.log('  RapidDL v2.0 — Download Speed Test');
  console.log('═══════════════════════════════════════════════');
  console.log(`  URL: ${TEST_URL}`);
  console.log(`  Server: ${BASE}`);
  console.log(`  Download: first 5MB, max 15 seconds`);

  // Check server
  try {
    await httpReq(`${BASE}/health`);
    console.log('  ✓ Server running\n');
  } catch {
    console.error('  ✗ Server not running. Start with: npm start');
    process.exit(1);
  }

  // Get admin user from DB
  const Database = require('better-sqlite3');
  const dbPath = path.resolve(__dirname, '..', process.env.DB_PATH || './data/rapiddl.db');
  const db = new Database(dbPath, { readonly: true });

  // Get all test users
  const users = db.prepare("SELECT id, username, role FROM users WHERE status = 'active' ORDER BY id").all();
  db.close();

  if (users.length === 0) {
    console.error('No users found in database');
    process.exit(1);
  }

  console.log(`Found ${users.length} users: ${users.map(u => `${u.username}(${u.role})`).join(', ')}\n`);

  // Test each unique role
  const testedRoles = new Set();
  const speedResults = [];

  for (const user of users) {
    if (testedRoles.has(user.role)) continue;
    if (user.role === 'admin') continue; // Test admin last
    testedRoles.add(user.role);

    const plan = EXPECTED_SPEEDS[user.role];
    const speedLabel = plan ? plan.label : '?';
    const speedLimit = plan ? plan.limit : -1;

    console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
    console.log(`  ${user.role.toUpperCase()} (user: ${user.username}, id: ${user.id})`);
    console.log(`  Expected speed: ${speedLabel}`);
    console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);

    // Generate link
    const token = jwt.sign(
      { id: user.id, username: user.username, role: user.role, status: 'active' },
      JWT_SECRET, { expiresIn: '10m' }
    );

    console.log('  → Generating link...');
    const genRes = await generateLink(token);

    if (genRes.status !== 200 || !genRes.data?.results?.[0]?.success) {
      const err = genRes.data?.results?.[0]?.error || genRes.data?.error || `HTTP ${genRes.status}`;
      console.log(`  ✗ Generate failed: ${err}\n`);
      continue;
    }

    const result = genRes.data.results[0];
    console.log(`  → File: ${result.filename} (${result.fileSize})`);
    console.log(`  → Wait: ${result.waitTime || 0}s`);

    // Get download URL
    const downloadUrl = result.downloadUrl || result.proxyUrl;
    if (!downloadUrl) {
      console.log('  ✗ No download URL in response\n');
      continue;
    }

    // Wait for countdown if needed
    const waitSec = result.waitTime || 0;
    if (waitSec > 0) {
      console.log(`  → Waiting ${waitSec}s (server-enforced countdown)...`);
      await new Promise(r => setTimeout(r, (waitSec + 1) * 1000));
    }

    // Download and measure speed
    console.log('  → Downloading (measuring speed)...');
    const dlResult = await downloadAndMeasure(
      downloadUrl.startsWith('/') ? `${BASE}${downloadUrl}` : downloadUrl,
      { 'Authorization': `Bearer ${token}` },
      5 * 1024 * 1024,  // 5 MB max
      15                 // 15 sec max
    );

    if (dlResult.error) {
      console.log(`  ✗ Download error: ${dlResult.error}\n`);
      continue;
    }

    const avgSpeed = dlResult.speed;
    const speedStr = `${fmtB(Math.round(avgSpeed))}/s`;

    console.log(`  → Downloaded: ${fmtB(dlResult.bytes)} in ${dlResult.elapsed.toFixed(1)}s`);
    console.log(`  → Average speed: ${speedStr}`);

    // Verify speed
    if (speedLimit > 0) {
      // Allow 20% tolerance
      const tolerance = speedLimit * 0.2;
      const withinLimit = avgSpeed <= speedLimit + tolerance;
      const aboveMinimum = avgSpeed >= speedLimit * 0.3; // At least 30% of expected

      if (withinLimit && aboveMinimum) {
        console.log(`  ✅ Speed OK: ${speedStr} ≤ ${fmtB(speedLimit)}/s (limit)`);
      } else if (!withinLimit) {
        console.log(`  ⚠️  Speed EXCEEDS limit: ${speedStr} > ${fmtB(speedLimit)}/s`);
      } else {
        console.log(`  ⚠️  Speed LOW: ${speedStr} (expected ≈ ${fmtB(speedLimit)}/s)`);
      }
    } else if (speedLimit === 0) {
      console.log(`  ✅ Unlimited speed: ${speedStr}`);
    }

    speedResults.push({
      role: user.role,
      user: user.username,
      bytesDownloaded: dlResult.bytes,
      elapsed: dlResult.elapsed,
      avgSpeed,
      expectedLimit: speedLimit,
      waitTime: waitSec,
    });

    console.log('');
  }

  // Test admin (baseline, unlimited speed)
  const admin = users.find(u => u.role === 'admin');
  if (admin) {
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    console.log(`  ADMIN BASELINE (user: ${admin.username}, id: ${admin.id})`);
    console.log('  Expected: Unlimited speed (no --limit-rate)');
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

    const token = jwt.sign(
      { id: admin.id, username: admin.username, role: 'admin', status: 'active' },
      JWT_SECRET, { expiresIn: '10m' }
    );

    console.log('  → Generating link...');
    const genRes = await generateLink(token);
    if (genRes.status === 200 && genRes.data?.results?.[0]?.success) {
      const result = genRes.data.results[0];
      console.log(`  → File: ${result.filename} (${result.fileSize})`);

      const downloadUrl = result.downloadUrl || result.proxyUrl;
      if (downloadUrl) {
        console.log('  → Downloading (measuring speed)...');
        const dlResult = await downloadAndMeasure(
          downloadUrl.startsWith('/') ? `${BASE}${downloadUrl}` : downloadUrl,
          { 'Authorization': `Bearer ${token}` },
          5 * 1024 * 1024, 15
        );
        if (!dlResult.error) {
          console.log(`  → Downloaded: ${fmtB(dlResult.bytes)} in ${dlResult.elapsed.toFixed(1)}s`);
          console.log(`  ✅ Admin speed: ${fmtB(Math.round(dlResult.speed))}/s (unlimited)\n`);
          speedResults.push({ role: 'admin', avgSpeed: dlResult.speed, expectedLimit: 0 });
        } else {
          console.log(`  ✗ ${dlResult.error}\n`);
        }
      }
    } else {
      console.log(`  ✗ Generate failed: ${genRes.data?.error || genRes.status}\n`);
    }
  }

  // Summary
  console.log('═══════════════════════════════════════════════');
  console.log('  Speed Test Summary');
  console.log('═══════════════════════════════════════════════');
  if (speedResults.length === 0) {
    console.log('  No downloads completed.');
  } else {
    console.log('  Role      | Avg Speed     | Expected Limit  | Status');
    console.log('  ----------|---------------|-----------------|-------');
    for (const r of speedResults) {
      const actual = `${fmtB(Math.round(r.avgSpeed))}/s`.padEnd(13);
      const expected = r.expectedLimit > 0 ? `${fmtB(r.expectedLimit)}/s`.padEnd(15) : 'Unlimited      ';
      const ok = r.expectedLimit === 0 || r.avgSpeed <= r.expectedLimit * 1.2;
      console.log(`  ${r.role.padEnd(10)}| ${actual} | ${expected} | ${ok ? '✅' : '⚠️'}`);
    }
  }
  console.log('');
}

main().catch(err => { console.error('Fatal:', err.message); process.exit(1); });
