/**
 * test-video-stream.js
 * Integration test for inline video streaming with HTTP Range support.
 *
 * Spins up:
 *   1. A fake upstream file server (supports Range, or ignores it on demand)
 *   2. An Express server mounting the real proxyRouter (/dl/stream/:filename)
 *
 * Covers:
 *   - HEAD metadata (Content-Type video/mp4, Accept-Ranges, Content-Length, inline)
 *   - Full GET (200)
 *   - Range: bytes=0-99, bytes=1000-, bytes=-200, Safari probe bytes=0-1
 *   - 416 for unsatisfiable range
 *   - Upstream ignoring Range → server slices the body itself (206 correct bytes)
 *   - 415 for non-media extensions
 *   - 401 for missing/invalid token, 403 during wait time
 *   - activeStreams cleanup
 *
 * Run: node tests/test-video-stream.js
 */

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-video-stream-1234567890';

const http = require('http');
const express = require('express');
const assert = require('assert');
const path = require('path');

const { proxyRouter } = require('../src/routes/downloads');
const { signDownloadToken } = require('../src/auth/jwt');
const mediaStream = require('../src/shared/mediaStream');
const state = require('../src/shared/state');

const SIZE = 256 * 1024; // 256 KB fake mp4
const PAYLOAD = Buffer.alloc(SIZE);
for (let i = 0; i < SIZE; i++) PAYLOAD[i] = (i * 31 + 7) % 251;

let ignoreRange = false;
let upstreamPort = 0;
let appPort = 0;

// ─── Fake upstream server ──────────────────────────────
function startUpstream() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
      if (m && !ignoreRange) {
        const start = parseInt(m[1], 10);
        const end = m[2] === '' ? SIZE - 1 : Math.min(parseInt(m[2], 10), SIZE - 1);
        if (start >= SIZE) {
          res.writeHead(416, { 'Content-Range': `bytes */${SIZE}` });
          return res.end();
        }
        res.writeHead(206, {
          'Content-Type': 'application/octet-stream',
          'Accept-Ranges': 'bytes',
          'Content-Length': String(end - start + 1),
          'Content-Range': `bytes ${start}-${end}/${SIZE}`,
        });
        if (req.method === 'HEAD') return res.end();
        return res.end(PAYLOAD.subarray(start, end + 1));
      }

      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Accept-Ranges': ignoreRange ? 'none' : 'bytes',
        'Content-Length': String(SIZE),
      });
      if (req.method === 'HEAD') return res.end();
      res.end(PAYLOAD);
    });
    server.listen(0, '127.0.0.1', () => {
      upstreamPort = server.address().port;
      resolve(server);
    });
  });
}

// ─── Real proxyRouter test server ─────────────────────
function startApp() {
  return new Promise((resolve) => {
    const app = express();
    app.use('/dl', proxyRouter);
    const server = app.listen(0, '127.0.0.1', () => {
      appPort = server.address().port;
      resolve(server);
    });
  });
}

async function request(pathname, opts = {}) {
  const res = await fetch(`http://127.0.0.1:${appPort}${pathname}`, {
    method: opts.method || 'GET',
    headers: opts.headers || {},
  });
  const buf = res.method === 'HEAD'
    ? Buffer.alloc(0)
    : Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, body: buf };
}

let passed = 0;
function ok(name) {
  passed++;
  console.log(`  ✓ ${name}`);
}

async function main() {
  console.log('\n── Unit: mediaStream helpers ──');
  // parseRangeHeader
  assert.deepStrictEqual(mediaStream.parseRangeHeader('bytes=0-99', 1000), { start: 0, end: 99 });
  assert.deepStrictEqual(mediaStream.parseRangeHeader('bytes=100-', 1000), { start: 100, end: 999 });
  assert.deepStrictEqual(mediaStream.parseRangeHeader('bytes=-100', 1000), { start: 900, end: 999 });
  assert.deepStrictEqual(mediaStream.parseRangeHeader('bytes=0-1', 1000), { start: 0, end: 1 });
  assert.deepStrictEqual(mediaStream.parseRangeHeader('bytes=0-999999', 1000), { start: 0, end: 999 });
  assert.deepStrictEqual(mediaStream.parseRangeHeader('bytes=1000-', 1000), { unsatisfiable: true });
  assert.deepStrictEqual(mediaStream.parseRangeHeader('bytes=500-100', 1000), { unsatisfiable: true });
  assert.strictEqual(mediaStream.parseRangeHeader('items=0-10', 1000), null);
  assert.deepStrictEqual(mediaStream.parseRangeHeader('bytes=0-10,20-30', 1000), { start: 0, end: 10 });
  ok('parseRangeHeader handles all forms');

  // Media type whitelist
  assert.deepStrictEqual(mediaStream.getMediaType('movie.MP4'), { mime: 'video/mp4', kind: 'video', ext: 'mp4' });
  assert.deepStrictEqual(mediaStream.getMediaType('clip.webm'), { mime: 'video/webm', kind: 'video', ext: 'webm' });
  assert.strictEqual(mediaStream.getMediaType('page.html'), null);
  assert.strictEqual(mediaStream.getMediaType('archive.zip'), null);
  assert.strictEqual(mediaStream.getMediaType('noext'), null);
  ok('getMediaType whitelist (no html/zip inline)');

  // Upstream header dump parsing (redirect + final)
  const dump = 'HTTP/1.1 302 Found\r\nLocation: http://x\r\n\r\nHTTP/2 206\r\nContent-Range: bytes 10-19/100\r\ncontent-length: 10\r\n\r\n';
  const parsed = mediaStream.parseUpstreamHeaders(dump);
  assert.strictEqual(parsed.status, 206);
  assert.strictEqual(parsed.headers['content-range'], 'bytes 10-19/100');
  assert.strictEqual(mediaStream.isHeaderDumpComplete(dump), true);
  ok('parseUpstreamHeaders picks final block');

  console.log('\n── Integration: /dl/stream/:filename ──');
  const upstream = await startUpstream();
  const app = await startApp();

  const directUrl = `http://127.0.0.1:${upstreamPort}/file.mp4`;
  const filename = 'test-video.mp4';
  state.downloadMap.set(filename, directUrl);

  const token = signDownloadToken({ id: 9001, role: 'admin', filename, wait_time: 0 });
  const base = `/dl/stream/${encodeURIComponent(filename)}?token=${token}`;

  try {
    // 1. HEAD
    const head = await request(base, { method: 'HEAD' });
    assert.strictEqual(head.status, 200);
    assert.strictEqual(head.headers.get('content-type'), 'video/mp4');
    assert.strictEqual(head.headers.get('accept-ranges'), 'bytes');
    assert.strictEqual(head.headers.get('content-length'), String(SIZE));
    assert.ok(/^inline;/.test(head.headers.get('content-disposition') || ''));
    ok('HEAD returns video/mp4 + Accept-Ranges + inline disposition');

    // 2. Full GET (no Range)
    const full = await request(base);
    assert.strictEqual(full.status, 200);
    assert.strictEqual(full.headers.get('content-type'), 'video/mp4');
    assert.strictEqual(full.body.length, SIZE);
    assert.ok(full.body.equals(PAYLOAD));
    ok('GET without Range streams full file (200)');

    // 3. Range bytes=0-99
    const r1 = await request(base, { headers: { Range: 'bytes=0-99' } });
    assert.strictEqual(r1.status, 206);
    assert.strictEqual(r1.headers.get('content-range'), `bytes 0-99/${SIZE}`);
    assert.strictEqual(r1.headers.get('content-length'), '100');
    assert.ok(r1.body.equals(PAYLOAD.subarray(0, 100)));
    ok('Range bytes=0-99 → 206 with exact bytes');

    // 4. Range bytes=1000- (open ended)
    const r2 = await request(base, { headers: { Range: 'bytes=1000-' } });
    assert.strictEqual(r2.status, 206);
    assert.strictEqual(r2.headers.get('content-range'), `bytes 1000-${SIZE - 1}/${SIZE}`);
    assert.strictEqual(r2.body.length, SIZE - 1000);
    assert.ok(r2.body.equals(PAYLOAD.subarray(1000)));
    ok('Range bytes=1000- → 206 to end of file');

    // 5. Suffix range bytes=-200
    const r3 = await request(base, { headers: { Range: 'bytes=-200' } });
    assert.strictEqual(r3.status, 206);
    assert.strictEqual(r3.headers.get('content-range'), `bytes ${SIZE - 200}-${SIZE - 1}/${SIZE}`);
    assert.ok(r3.body.equals(PAYLOAD.subarray(SIZE - 200)));
    ok('Range bytes=-200 → last 200 bytes');

    // 6. Safari probe bytes=0-1
    const r4 = await request(base, { headers: { Range: 'bytes=0-1' } });
    assert.strictEqual(r4.status, 206);
    assert.strictEqual(r4.body.length, 2);
    assert.ok(r4.body.equals(PAYLOAD.subarray(0, 2)));
    ok('Range bytes=0-1 (Safari probe) → 2 bytes');

    // 7. Unsatisfiable range
    const r5 = await request(base, { headers: { Range: 'bytes=9999999-' } });
    assert.strictEqual(r5.status, 416);
    assert.strictEqual(r5.headers.get('content-range'), `bytes */${SIZE}`);
    ok('Unsatisfiable range → 416');

    // 8. Upstream ignores Range → app slices the body itself
    ignoreRange = true;
    const r6 = await request(base, { headers: { Range: 'bytes=100-199' } });
    assert.strictEqual(r6.status, 206);
    assert.strictEqual(r6.headers.get('content-range'), `bytes 100-199/${SIZE}`);
    assert.strictEqual(r6.body.length, 100);
    assert.ok(r6.body.equals(PAYLOAD.subarray(100, 200)));
    ok('Upstream ignores Range → app slices to exact 206 bytes');
    ignoreRange = false;

    // 9. Non-media extension → 415
    state.downloadMap.set('archive.zip', directUrl);
    const zipToken = signDownloadToken({ id: 9001, role: 'admin', filename: 'archive.zip', wait_time: 0 });
    const r7 = await request(`/dl/stream/${encodeURIComponent('archive.zip')}?token=${zipToken}`);
    assert.strictEqual(r7.status, 415);
    ok('Non-media extension → 415');

    // 10. Auth failures
    const r8 = await request(`/dl/stream/${encodeURIComponent(filename)}`);
    assert.strictEqual(r8.status, 401);
    const r9 = await request(`/dl/stream/${encodeURIComponent(filename)}?token=invalid`);
    assert.strictEqual(r9.status, 401);
    ok('Missing / invalid token → 401');

    // 11. Wait-time enforcement
    const waitToken = signDownloadToken({ id: 9001, role: 'guest', filename, wait_time: 30 });
    const r10 = await request(`/dl/stream/${encodeURIComponent(filename)}?token=${waitToken}`);
    assert.strictEqual(r10.status, 403);
    const waitBody = JSON.parse(r10.body.toString());
    assert.ok(waitBody.wait_remaining > 0);
    ok('Wait-time token → 403 with wait_remaining');

    // 12. Expired/nonexistent map entry → 404
    const missingToken = signDownloadToken({ id: 9001, role: 'admin', filename: 'missing.mp4', wait_time: 0 });
    const r11 = await request(`/dl/stream/${encodeURIComponent('missing.mp4')}?token=${missingToken}`);
    assert.strictEqual(r11.status, 404);
    ok('Unknown file in downloadMap → 404');

    // Give in-flight curl processes a moment to close, then verify cleanup
    await new Promise(r => setTimeout(r, 500));
    assert.strictEqual(state.activeStreams.size, 0);
    ok('activeStreams cleaned up after all requests');

    console.log(`\n✅ ALL ${passed} CHECKS PASSED\n`);
  } finally {
    app.close();
    upstream.close();
  }
}

main().catch((err) => {
  console.error('\n❌ TEST FAILED:', err);
  process.exit(1);
});
