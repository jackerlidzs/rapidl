/**
 * Regression test: a slow/partial Mobilism response (the "tried all passwords"
 * first click) is retried automatically instead of failing the Get Link request.
 *
 * Runs against a local mock Mobilism downloader via MOBILISM_DL_BASE; no
 * external network or real database is required.
 */

const http = require('http');
const assert = require('assert');

const PORT = 3995;
const BASE = `http://127.0.0.1:${PORT}`;

// Configure the module before requiring it (constants are read at load time).
process.env.MOBILISM_DL_BASE = `${BASE}/mobilism`;
process.env.MOBILISM_TIMEOUT_SECONDS = '1';
process.env.MOBILISM_MAX_ATTEMPTS = '2';
process.env.MOBILISM_RETRY_DELAY_MS = '100';

const router = require('../src/routes/links');
const generate = router._generateLinkViaMobilism;
// Keep the test fully offline: only use the local mock downloader host.
router._MOBILISM_DL_BASES.splice(0, router._MOBILISM_DL_BASES.length, `${BASE}/mobilism`);
const { curlImpersonate } = require('../src/shared/helpers');

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const OK_PAGE = `<!doctype html><html><body>
  <a download href="https://mblservices.org/amember/downloader/downloader/app/files/s/demo/123/0/clip.mp4">clip.mp4</a>
</body></html>`;

const AUTH_ERROR_PAGE = `<!doctype html><html><body>
  <p>Username or password is incorrect</p>
  <p>Please check your Mobilism credentials and try again.</p>
</body></html>`;

let mode = 'ok';
let requests = [];

const server = http.createServer((req, res) => {
  if (req.url === '/slow') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.write('<html><body>' + 'x'.repeat(500));
    setTimeout(() => { try { res.end('</body></html>'); } catch {} }, 2500);
    return;
  }

  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    requests.push({ url: req.url, body });

    if (mode === 'timeout-then-ok') {
      if (requests.length === 1) {
        // Partial response, then stall past --max-time (like production)
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.write('<html><body>' + 'x'.repeat(500));
        setTimeout(() => { try { res.end('</body></html>'); } catch {} }, 2500);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(OK_PAGE);
      return;
    }

    if (mode === 'no-link-then-ok') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(requests.length === 1
        ? `<html><body>${'processing '.repeat(80)}</body></html>`
        : OK_PAGE);
      return;
    }

    if (mode === 'always-timeout') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.write('<html><body>' + 'x'.repeat(500));
      setTimeout(() => { try { res.end('</body></html>'); } catch {} }, 2500);
      return;
    }

    if (mode === 'auth-error') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(AUTH_ERROR_PAGE);
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(OK_PAGE);
  });
});

(async () => {
  await new Promise(r => server.listen(PORT, '127.0.0.1', r));
  const account = { username: 'testuser', password: 'forum-password' };

  console.log('\n── curlImpersonate reports a partial/timeout response ──');
  const slow = await curlImpersonate(['-s', '--max-time', '1', BASE + '/slow'], { timeout: 5000 });
  check('timedOut flag is set', slow.timedOut === true, JSON.stringify({
    timedOut: slow.timedOut, exitCode: slow.exitCode, error: slow.error,
  }));
  check('partial body is preserved', slow.stdout.length > 0 && !slow.stdout.includes('</html>'),
    `${slow.stdout.length} bytes`);

  console.log('\n── Timed-out response is retried and succeeds on the next attempt ──');
  mode = 'timeout-then-ok';
  requests = [];
  let result = await generate('https://rapidgator.net/file/abc/Clip.mp4.html', account);
  check('get link succeeds on first user click', result.success === true && !!result.directUrl,
    result.error || result.directUrl);
  check('same downloader password is retried (account_pw not tried)',
    requests.length === 2 && requests.every(r => r.body.includes('password=mobilism0000')),
    `requests=${requests.length}`);

  console.log('\n── Processing page without link is retried and succeeds ──');
  mode = 'no-link-then-ok';
  requests = [];
  result = await generate('https://rapidgator.net/file/abc/Clip.mp4.html', account);
  check('get link succeeds after processing page', result.success === true && !!result.directUrl,
    result.error || result.directUrl);
  check('retried once', requests.length === 2, `requests=${requests.length}`);

  console.log('\n── Persistent timeout stops after max attempts and reports transient ──');
  mode = 'always-timeout';
  requests = [];
  result = await generate('https://rapidgator.net/file/abc/Clip.mp4.html', account);
  check('still fails when every attempt times out', result.success === false);
  check('marked transient so callers know it is retryable', result.isTransient === true,
    JSON.stringify({ isTransient: result.isTransient, error: result.error }));
  check('stopped after max attempts (2)', requests.length === 2, `requests=${requests.length}`);

  console.log('\n── Wrong credentials are not retried ──');
  mode = 'auth-error';
  requests = [];
  result = await generate('https://rapidgator.net/file/abc/Clip.mp4.html', account);
  check('fails on auth error', result.success === false);
  check('not marked transient', result.isTransient === false,
    JSON.stringify({ isTransient: result.isTransient }));
  check('no extra retry pass (2 variants x 2 passwords = 4 requests)', requests.length === 4,
    `requests=${requests.length}`);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})().catch(err => {
  console.error('ERR', err);
  process.exitCode = 1;
}).finally(() => {
  server.close();
  setTimeout(() => process.exit(process.exitCode || 0), 100);
});
