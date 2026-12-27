/**
 * Regression test: Cloud Files / History stay hidden until there is data and
 * a saved cloud file is only listed while its history entry exists.
 *
 * Uses an isolated database/storage directory under data/.tmp-cloud-visibility-test.
 */

const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
const TMP_REL = 'data/.tmp-cloud-visibility-test';
const TMP = path.join(ROOT, TMP_REL);
const DB_REL = `${TMP_REL}/test.db`;
const DB_FILE = path.join(ROOT, DB_REL);
const DL_DIR = path.join(TMP, 'downloads');
const LOG_DIR = path.join(TMP, 'logs');
const PORT = 3997;
const MEDIA_PORT = 3996;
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

function startServer() {
  const env = {
    ...process.env,
    PORT: String(PORT),
    NODE_ENV: 'development',
    DB_PATH: DB_REL,
    DOWNLOAD_DIR: path.join(TMP_REL, 'downloads'),
    LOG_DIR: path.join(TMP_REL, 'logs'),
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'admin12345',
    ADMIN_EMAIL: 'admin@test.local',
    JWT_SECRET: 'c'.repeat(64),
    DOWNLOAD_MAX_STORAGE_GB: '1',
  };
  const proc = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout.on('data', d => process.stdout.write('[srv] ' + d));
  proc.stderr.on('data', d => process.stderr.write('[srv-err] ' + d));
  return proc;
}

async function waitHealth() {
  for (let i = 0; i < 120; i++) {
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
  return { status: r.status, body: await r.json() };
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

async function waitForComplete(token, id) {
  for (let i = 0; i < 80; i++) {
    const list = await api(token, 'GET', '/api/cloud/list');
    const s = (list.json.sessions || []).find(x => x.id === id);
    if (s && s.status === 'complete') return;
    if (s && (s.status === 'failed' || s.status === 'cancelled')) {
      throw new Error('cloud failed: ' + JSON.stringify(s));
    }
    await sleep(250);
  }
  throw new Error('timeout waiting for cloud complete');
}

(async () => {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
  fs.mkdirSync(DL_DIR, { recursive: true });

  const payload = Buffer.alloc(4096);
  for (let i = 0; i < payload.length; i++) payload[i] = i % 256;
  const mediaServer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': payload.length });
    res.end(req.method === 'HEAD' ? undefined : payload);
  });
  await new Promise(r => mediaServer.listen(MEDIA_PORT, '127.0.0.1', r));
  const originUrl = `http://127.0.0.1:${MEDIA_PORT}/clip.mp4`;

  let proc = startServer();
  try {
    await waitHealth();
    let lr = await login('admin12345');
    check('admin login', lr.status === 200 && !!lr.body.accessToken, `status=${lr.status}`);
    let token = lr.body.accessToken;

    // Seeded admin must change the default password before other APIs work.
    const pw = await api(token, 'PUT', '/api/auth/me', {
      current_password: 'admin12345',
      new_password: 'admin123456',
    });
    check('admin password changed', pw.status === 200 && pw.json?.success, `status=${pw.status}`);
    lr = await login('admin123456');
    token = lr.body.accessToken;
    check('admin login with new password', lr.status === 200 && !!token);

    console.log('\n── Fresh account: both sections have no data ──');
    let hist = await api(token, 'GET', '/api/links/history');
    let files = await api(token, 'GET', '/api/cloud/files');
    check('history is empty (History section hidden)', hist.json?.history?.length === 0);
    check('cloud files is empty (Cloud Files section hidden)', files.json?.files?.length === 0);

    console.log('\n── Save to Cloud creates file + history ──');
    const start = await api(token, 'POST', '/api/cloud/start', {
      url: originUrl,
      filename: 'clip.mp4',
      totalSize: payload.length,
    });
    check('cloud start accepted', start.status === 200 && !!start.json?.id, `status=${start.status}`);
    await waitForComplete(token, start.json.id);

    files = await api(token, 'GET', '/api/cloud/files');
    hist = await api(token, 'GET', '/api/links/history');
    check('saved cloud file is listed', files.json?.files?.length === 1,
      JSON.stringify((files.json?.files || []).map(f => f.filename)));
    check('history entry exists for the saved file',
      (hist.json?.history || []).some(h => h.filename === 'clip.mp4'));
    const fileId = files.json.files[0].id;

    console.log('\n── Rename keeps file linked to its history ──');
    const rename = await api(token, 'PATCH', `/api/cloud/files/${fileId}`, { filename: 'renamed.mp4' });
    check('rename succeeded', rename.status === 200, `status=${rename.status}`);
    files = await api(token, 'GET', '/api/cloud/files');
    hist = await api(token, 'GET', '/api/links/history');
    check('renamed file is still listed',
      files.json?.files?.length === 1 && files.json.files[0].filename === 'renamed.mp4');
    check('history entry was updated to the new name',
      (hist.json?.history || []).some(h => h.filename === 'renamed.mp4') &&
      !(hist.json?.history || []).some(h => h.filename === 'clip.mp4'));

    console.log('\n── Clear history hides saved cloud files too ──');
    const clear = await api(token, 'DELETE', '/api/links/history');
    check('clear history succeeded', clear.status === 200 && clear.json?.success,
      `deleted=${clear.json?.deleted}`);
    hist = await api(token, 'GET', '/api/links/history');
    files = await api(token, 'GET', '/api/cloud/files');
    check('history is empty after clear', hist.json?.history?.length === 0);
    check('cloud file is hidden when its history is gone', files.json?.files?.length === 0,
      JSON.stringify((files.json?.files || []).map(f => f.filename)));
    check('file still exists on disk (hidden, not deleted)',
      fs.existsSync(path.join(DL_DIR, 'clip.mp4')));

    console.log('\n── Saving again with history makes the new file appear ──');
    const start2 = await api(token, 'POST', '/api/cloud/start', {
      url: originUrl,
      filename: 'renamed.mp4',
      totalSize: payload.length,
    });
    await waitForComplete(token, start2.json.id);
    files = await api(token, 'GET', '/api/cloud/files');
    check('newly saved file is listed again',
      files.json?.files?.length === 1 && files.json.files[0].id === start2.json.id,
      JSON.stringify((files.json?.files || []).map(f => f.filename)));
  } finally {
    try { proc.kill('SIGTERM'); } catch {}
    mediaServer.close();
    await sleep(1200);
  }

  console.log('\n── Migration of an existing cloud_files table without history_id ──');
  const legacyDb = path.join(TMP, 'legacy.db');
  try { fs.rmSync(legacyDb, { force: true }); } catch {}
  const raw = new Database(legacyDb);
  raw.exec(`
    CREATE TABLE usage_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, url TEXT NOT NULL,
      filename TEXT, file_size INTEGER DEFAULT 0, status TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE cloud_files (
      id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, filename TEXT NOT NULL,
      stored_name TEXT NOT NULL, file_size INTEGER DEFAULT 0, source_url TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    INSERT INTO usage_log (id, user_id, url, filename, status)
      VALUES (7, 1, 'https://rapidgator.net/file/x', 'legacy.mp4', 'success');
    INSERT INTO cloud_files (id, user_id, filename, stored_name)
      VALUES ('legacy', 1, 'legacy.mp4', 'legacy.mp4'), ('nohist', 1, 'nohist.mp4', 'nohist.mp4');
  `);
  raw.close();

  const migrationScript = `
    process.env.DB_PATH = ${JSON.stringify(legacyDb)};
    const { initDatabase, getDb, closeDb } = require(${JSON.stringify(path.join(ROOT, 'src/db/database.js'))});
    initDatabase();
    const db = getDb();
    const cols = db.prepare('PRAGMA table_info(cloud_files)').all().map(c => c.name);
    const rows = db.prepare('SELECT id, history_id FROM cloud_files ORDER BY id').all();
    console.log(JSON.stringify({ cols, rows }));
    closeDb();
  `;
  const { spawnSync } = require('child_process');
  const mig = spawnSync(process.execPath, ['-e', migrationScript], { cwd: ROOT, encoding: 'utf8' });
  const migOut = (mig.stdout || '').trim().split('\n').pop();
  let migData = null;
  try { migData = JSON.parse(migOut); } catch {}
  check('history_id column added to existing DB', !!migData && migData.cols.includes('history_id'),
    mig.stdout?.trim());
  const legacyRow = migData && migData.rows.find(r => r.id === 'legacy');
  const nohistRow = migData && migData.rows.find(r => r.id === 'nohist');
  check('existing file with matching history is linked', legacyRow && legacyRow.history_id === 7,
    JSON.stringify(legacyRow));
  check('existing file without history stays unlinked (hidden)', nohistRow && nohistRow.history_id === null,
    JSON.stringify(nohistRow));

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})().catch((err) => {
  console.error('ERR', err);
  process.exitCode = 1;
}).finally(() => {
  setTimeout(() => {
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
  }, 200);
});
