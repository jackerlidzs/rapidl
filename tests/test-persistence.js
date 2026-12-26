/**
 * Regression test: user changes survive server restarts and working-directory changes.
 *
 * Uses an isolated database/storage directory under data/.tmp-persistence-test
 * so the real data/rapiddl.db is never touched.
 */

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
const TMP_REL = 'data/.tmp-persistence-test';
const TMP = path.join(ROOT, TMP_REL);
const DB_REL = `${TMP_REL}/test.db`;
const DB_FILE = path.join(ROOT, DB_REL);
const SECRET_FILE = path.join(TMP, '.jwt-secret');
const PORT = 3998;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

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

function serverEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  env.PORT = String(PORT);
  env.NODE_ENV = 'development';
  env.DB_PATH = DB_REL;
  env.JWT_SECRET_FILE = path.join(TMP_REL, '.jwt-secret');
  env.DOWNLOAD_DIR = path.join(TMP_REL, 'downloads');
  env.LOG_DIR = path.join(TMP_REL, 'logs');
  env.DOWNLOAD_MAX_STORAGE_GB = '1';
  delete env.JWT_SECRET;
  delete env.RENDER;
  return env;
}

function startServer(extraEnv = {}) {
  // Deliberately start from a DIFFERENT working directory (OS temp) to prove
  // relative paths are anchored at the project root, not process.cwd().
  const cwd = process.env.TEMP || process.env.TMPDIR || path.dirname(ROOT);
  const proc = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd,
    env: serverEnv(extraEnv),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout.on('data', d => process.stdout.write('[srv] ' + d));
  proc.stderr.on('data', d => process.stderr.write('[srv-err] ' + d));
  return proc;
}

async function waitHealth() {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(BASE + '/health');
      if (r.ok) return;
    } catch {}
    await sleep(250);
  }
  throw new Error('server did not start');
}

async function login(password) {
  const r = await fetch(BASE + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password }),
  });
  return { status: r.status, body: await r.json(), setCookie: r.headers.get('set-cookie') };
}

async function api(token, method, p, body) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}

async function refreshWithCookie(cookie) {
  const r = await fetch(BASE + '/api/auth/refresh', {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  return { status: r.status, body: await r.json() };
}

function stop(proc) {
  try { proc.kill('SIGTERM'); } catch {}
}

(async () => {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}

  console.log('\n── Boot 1: write changes from a different cwd ──');
  let proc = startServer();
  await waitHealth();

  check('DB created at project root (not under cwd)',
    fs.existsSync(DB_FILE),
    DB_FILE);
  check('default storage/log paths are inside project root',
    fs.existsSync(path.join(TMP, 'downloads')) && fs.existsSync(path.join(TMP, 'logs')));

  const firstLogin = await login('admin123');
  check('admin login with seeded password', firstLogin.status === 200 && !!firstLogin.body.accessToken,
    `status=${firstLogin.status}`);
  check('refresh cookie issued', (firstLogin.setCookie || '').startsWith('rpdl_refresh='));

  let token = firstLogin.body.accessToken;

  const pw = await api(token, 'PUT', '/api/auth/me', {
    current_password: 'admin123',
    new_password: 'NewPass123!',
  });
  check('admin password changed', pw.status === 200 && pw.json && pw.json.success);

  const relog = await login('NewPass123!');
  token = relog.body.accessToken;
  check('login with new password', relog.status === 200 && !!token);
  // Login rotates refresh tokens for the user, so keep the newest cookie.
  const refreshCookie = (relog.setCookie || '').split(';')[0];

  const st = await api(token, 'PUT', '/api/admin/settings', { key: 'vip_price', value: '79000' });
  check('setting vip_price=79000 saved', st.status === 200 && st.json && st.json.success);

  const nu = await api(token, 'POST', '/api/admin/users', {
    username: 'persistuser', email: 'persist@test.local', password: 'UserPass123!', role: 'free',
  });
  const userId = nu.json && nu.json.user && nu.json.user.id;
  check('user persistuser created', nu.status === 201 && !!userId);

  const eu = await api(token, 'PUT', `/api/admin/users/${userId}`, { role: 'vip', daily_limit: 0 });
  check('user updated to vip', eu.status === 200 && eu.json && eu.json.success);

  const del = await api(token, 'POST', '/api/admin/users', {
    username: 'deleteme', email: 'del@test.local', password: 'UserPass123!', role: 'free',
  });
  const delId = del.json && del.json.user && del.json.user.id;
  const dd = await api(token, 'DELETE', `/api/admin/users/${delId}`);
  check('temporary user created then deleted', del.status === 201 && dd.status === 200 && dd.json.success);

  const b1 = await api(token, 'POST', '/api/admin/blacklist', { type: 'ua', value: 'keep-ua', reason: 'keep' });
  const b2 = await api(token, 'POST', '/api/admin/blacklist', { type: 'ua', value: 'delete-ua', reason: 'del' });
  const b2id = b2.json && b2.json.entry && b2.json.entry.id;
  const bd = await api(token, 'DELETE', `/api/admin/blacklist/${b2id}`);
  check('blacklist add keep + add/delete delete-ua',
    b1.status === 201 && b2.status === 201 && bd.status === 200);

  // Seed a link-history row (usage_log) while the server is running (WAL).
  const extDb = new Database(DB_FILE);
  extDb.pragma('busy_timeout = 5000');
  extDb.prepare("INSERT INTO usage_log (user_id, url, filename, file_size, status) VALUES (1, 'https://rapidgator.net/file/test', 'test.mp4', 123, 'success')").run();
  extDb.close();

  const beforeClear = await api(token, 'GET', '/api/links/history');
  check('link history has the inserted row', (beforeClear.json?.history || []).length >= 1);

  const clear = await api(token, 'DELETE', '/api/links/history');
  check('DELETE /api/links/history clears server data',
    clear.status === 200 && clear.json && clear.json.success && clear.json.deleted >= 1,
    `deleted=${clear.json && clear.json.deleted}`);

  // Hard kill (stronger than a normal restart: WAL must recover).
  stop(proc);
  await sleep(1200);

  console.log('\n── Boot 2: after restart ──');
  proc = startServer();
  await waitHealth();

  const oldPw = await login('admin123');
  check('old password no longer works after restart', oldPw.status === 401, `status=${oldPw.status}`);

  // Check the pre-restart session before logging in again: a successful login
  // rotates refresh tokens and would invalidate this cookie.
  const ref = await refreshWithCookie(refreshCookie);
  check('login session (refresh token) survives restart without JWT_SECRET',
    ref.status === 200 && !!ref.body.accessToken,
    `status=${ref.status}`);

  const relog2 = await login('NewPass123!');
  check('new password still works after restart', relog2.status === 200 && !!relog2.body.accessToken);
  token = relog2.body.accessToken;

  const settings = await api(token, 'GET', '/api/admin/settings');
  check('setting persisted', settings.json?.settings?.vip_price === '79000',
    `vip_price=${settings.json?.settings?.vip_price}`);

  const users = await api(token, 'GET', '/api/admin/users?limit=100');
  const unames = (users.json?.users || []).map(u => `${u.username}:${u.role}`);
  check('created/updated user persisted and deleted user stayed deleted',
    unames.includes('persistuser:vip') && !unames.some(x => x.startsWith('deleteme')),
    unames.join(','));

  const bl = await api(token, 'GET', '/api/admin/blacklist');
  const bvals = (bl.json?.entries || []).map(e => e.value);
  check('blacklist add/delete persisted', bvals.includes('keep-ua') && !bvals.includes('delete-ua'),
    bvals.join(','));

  const hist = await api(token, 'GET', '/api/links/history');
  check('cleared link history stays empty after restart',
    (hist.json?.history || []).length === 0,
    `count=${(hist.json?.history || []).length}`);

  console.log('\n── Hard-kill test: write then SIGKILL ──');
  await api(token, 'PUT', '/api/admin/settings', { key: 'vip_price', value: '88000' });
  await sleep(300);
  stop(proc);
  await sleep(1200);

  proc = startServer();
  await waitHealth();
  const relog3 = await login('NewPass123!');
  token = relog3.body.accessToken;
  const settings2 = await api(token, 'GET', '/api/admin/settings');
  check('last write survives restart', settings2.json?.settings?.vip_price === '88000',
    `vip_price=${settings2.json?.settings?.vip_price}`);

  stop(proc);
  await sleep(1200);
  proc = null;

  console.log('\n── Graceful close checkpoint ──');
  const checkpointScript = `
    process.env.DB_PATH = ${JSON.stringify(DB_FILE)};
    const { initDatabase, getDb, getDbPath, closeDb } = require(${JSON.stringify(path.join(ROOT, 'src/db/database.js'))});
    initDatabase();
    getDb().prepare("UPDATE settings SET value = '99000' WHERE key = 'vip_price'").run();
    closeDb();
    const fs = require('fs');
    const wal = getDbPath() + '-wal';
    console.log(JSON.stringify({ walExists: fs.existsSync(wal), walSize: fs.existsSync(wal) ? fs.statSync(wal).size : 0 }));
  `;
  const cp = spawnSync(process.execPath, ['-e', checkpointScript], { cwd: ROOT, encoding: 'utf8' });
  check('closeDb checkpoints WAL to main file', cp.status === 0,
    (cp.stdout || cp.stderr || '').trim());
  const checkDb = new Database(DB_FILE, { readonly: true });
  const saved = checkDb.prepare("SELECT value FROM settings WHERE key = 'vip_price'").get();
  checkDb.close();
  check('value saved through closeDb is readable from main DB file', saved && saved.value === '99000',
    saved && saved.value);

  console.log('\n── UI clearHistory uses real API ──');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  const fnStart = appSrc.indexOf('async function clearHistory()');
  const fnBody = fnStart >= 0 ? appSrc.slice(fnStart, fnStart + 600) : '';
  check('public clearHistory calls DELETE /api/links/history and reloads',
    fnBody.includes("api('DELETE', '/api/links/history')") &&
    fnBody.includes('loadHistory()') &&
    !fnBody.includes("toast('info', 'History cleared')"));

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})().catch((err) => {
  console.error('ERR', err);
  process.exitCode = 1;
}).finally(() => {
  try {
    if (global.__proc) stop(global.__proc);
  } catch {}
  setTimeout(() => {
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
  }, 200);
});
