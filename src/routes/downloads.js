/**
 * @module routes/downloads
 * @description Proxy download streaming and cloud download management.
 *
 * Proxy download:
 *   GET /dl/:filename          [authRequired + adminOnly]
 *
 * Cloud download:
 *   POST   /api/cloud/start          [authRequired + proxyAccessOnly]
 *          Body: { url (admin), sourceToken (VIP/PRO/Admin), filename, totalSize }
 *   GET    /api/cloud/:id/progress   [authRequired]
 *   POST   /api/cloud/:id/control    [authRequired + proxyAccessOnly]
 *   GET    /api/cloud/list           [authRequired + proxyAccessOnly]
 *   GET    /api/cloud/files          [authRequired + proxyAccessOnly]
 *   PATCH  /api/cloud/files/:id      [authRequired + proxyAccessOnly]
 *   DELETE /api/cloud/files/:id      [authRequired + proxyAccessOnly]
 *   GET    /api/cloud/:id/file       [cloudFileAuth + proxyAccessOnly]
 */

const express = require('express');
const { spawn } = require('child_process');
const { Transform } = require('stream');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const proxyRouter = express.Router();
const cloudRouter = express.Router();

const { authRequired, authOptional, adminOnly } = require('../auth/middleware');
const { verifyDownloadToken, signCloudFileToken, verifyCloudFileToken } = require('../auth/jwt');
const { getDb } = require('../db/database');
const { logStep, logger } = require('../utils/logger');
const state = require('../shared/state');
const { curlImpersonate, formatBytesServer, CURL_PATH } = require('../shared/helpers');
const { IMPERSONATE_TARGET, getProxyArgs, describeCurlError } = require('../shared/curlBinary');
const { checkDiskSpace, formatBytes } = require('../utils/scheduler');
const { DOWNLOAD_DIR } = require('../shared/paths');
const {
  getMediaType,
  parseRangeHeader,
  parseContentRange,
  parseUpstreamHeaders,
  isHeaderDumpComplete,
  buildInlineDisposition,
} = require('../shared/mediaStream');

/**
 * Application-level speed throttle using Transform stream.
 * More reliable than curl's --limit-rate which can stall with certain
 * servers, HTTP/2, or curl-impersonate variants.
 */
class ThrottleStream extends Transform {
  /**
   * @param {number} bytesPerSecond - Max throughput in bytes/sec. 0 = unlimited.
   */
  constructor(bytesPerSecond) {
    super();
    this.bytesPerSecond = bytesPerSecond;
    this.bytesSentThisWindow = 0;
    this.windowStart = Date.now();
    this._pending = [];      // queued chunks waiting to be flushed
    this._timer = null;
    this._destroyed = false;
  }

  _transform(chunk, encoding, callback) {
    if (this.bytesPerSecond <= 0 || this._destroyed) {
      // Unlimited — pass through immediately
      this.push(chunk);
      return callback();
    }
    this._pending.push({ chunk, callback });
    this._drain();
  }

  _drain() {
    if (this._destroyed || this._pending.length === 0) return;

    const now = Date.now();
    const elapsed = (now - this.windowStart) / 1000;

    // Reset window every second
    if (elapsed >= 1) {
      this.bytesSentThisWindow = 0;
      this.windowStart = now;
    }

    const available = this.bytesPerSecond - this.bytesSentThisWindow;
    if (available <= 0) {
      // Budget exhausted for this window — wait until next window
      if (!this._timer) {
        const waitMs = Math.max(10, 1000 - Math.floor(elapsed * 1000));
        this._timer = setTimeout(() => {
          this._timer = null;
          this._drain();
        }, waitMs);
      }
      return;
    }

    // Send as much as we can from the front of the queue
    const item = this._pending[0];
    if (item.chunk.length <= available) {
      // Whole chunk fits in budget
      this._pending.shift();
      this.bytesSentThisWindow += item.chunk.length;
      this.push(item.chunk);
      item.callback();
      // Try to drain more
      if (this._pending.length > 0) this._drain();
    } else {
      // Partial send: split chunk
      const part = item.chunk.slice(0, available);
      item.chunk = item.chunk.slice(available);
      this.bytesSentThisWindow += part.length;
      this.push(part);
      // Don't call callback yet — chunk not fully consumed
      // Schedule next drain
      if (!this._timer) {
        const msInWindow = Date.now() - this.windowStart;
        this._timer = setTimeout(() => {
          this._timer = null;
          this._drain();
        }, Math.max(10, 1000 - msInWindow));
      }
    }
  }

  _flush(callback) {
    // Flush remaining pending chunks
    const flushPending = () => {
      if (this._pending.length === 0) return callback();
      this._drain();
      if (this._pending.length > 0) {
        setTimeout(flushPending, 50);
      } else {
        callback();
      }
    };
    flushPending();
  }

  _destroy(err, callback) {
    this._destroyed = true;
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    // Flush pending callbacks to prevent backpressure hang
    for (const item of this._pending) {
      try { item.callback(); } catch {}
    }
    this._pending = [];
    callback(err);
  }
}

/**
 * Middleware: Allow Admin, VIP, PRO only (for proxy downloads).
 */
function proxyAccessOnly(req, res, next) {
  const allowed = ['admin', 'vip', 'pro'];
  if (!allowed.includes(req.user.role)) {
    return res.status(403).json({ error: 'This feature requires VIP, PRO, or Admin access' });
  }
  next();
}

const DOWNLOADS_DIR = DOWNLOAD_DIR;

// ─── Speed limits by role (bytes/sec) — defaults, overridden by DB settings ──
const SPEED_LIMIT_DEFAULTS = {
  guest:   307200,       // 300 KB/s
  free:    1572864,      // 1.5 MB/s
  credits: 5242880,      // 5 MB/s
  vip:     8388608,      // 8 MB/s
  pro:     0,            // unlimited (Max Speed)
  admin:   0,            // unlimited
};

/**
 * Get the speed limit for a role, checking DB settings first.
 * DB key format: {role}_speed_limit  (e.g. guest_speed_limit)
 * @param {string} role
 * @returns {number} bytes/sec, 0 = unlimited
 */
function getSpeedLimit(role) {
  try {
    const db = getDb();
    const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(`${role}_speed_limit`);
    if (row && row.value !== '' && !isNaN(parseInt(row.value))) {
      return parseInt(row.value);
    }
  } catch { /* fallback to default */ }
  return SPEED_LIMIT_DEFAULTS[role] ?? 0;
}

// ─── Cloud download max file size by role (bytes) ─────
const CLOUD_FILE_LIMITS = {
  guest:   0,               // not allowed
  free:    0,               // not allowed
  credits: 0,               // not allowed
  vip:     16106127360,     // 15 GB
  pro:     32212254720,     // 30 GB
  admin:   0,               // unlimited (0 = no limit)
};

// ─── Max concurrent downloads per role ────────────────
const CONCURRENT_LIMITS = {
  guest:   1,
  free:    1,
  credits: 2,
  vip:     5,
  pro:     0,  // unlimited (Không giới hạn)
  admin:   0,  // unlimited
};

// ─── Max concurrent inline media streams per user (Range requests are short-lived,
//     so allow a few at once: a player may open a new one on each seek) ────
const STREAM_CONCURRENCY_LIMIT = 4;

// ================================================================
// Cloud file persistence helpers
// ================================================================
const FORBIDDEN_FILENAME_CHARS = /[<>:"/\\|?*\x00-\x1f]/g;

/**
 * Turn an arbitrary user-supplied name into a safe, flat file name.
 * Returns '' when nothing usable is left.
 * @param {string} name
 * @returns {string}
 */
function sanitizeCloudFilename(name) {
  if (typeof name !== 'string') return '';
  const base = path.basename(name.replace(/\\/g, '/'));
  return base
    .replace(FORBIDDEN_FILENAME_CHARS, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 200);
}

/**
 * True when a disk name is already used by a file on disk, an active
 * session, or a saved cloud_files row.
 * @param {string} storedName
 * @returns {boolean}
 */
function isStoredNameTaken(storedName) {
  if (fs.existsSync(path.join(DOWNLOADS_DIR, storedName))) return true;
  for (const [, sess] of state.cloudSessions) {
    if (sess.storedName === storedName || path.basename(sess.filePath || '') === storedName) return true;
  }
  try {
    const db = getDb();
    const row = db.prepare('SELECT 1 FROM cloud_files WHERE stored_name = ? LIMIT 1').get(storedName);
    if (row) return true;
  } catch { /* table may not exist yet in isolated tests */ }
  return false;
}

/**
 * Pick a unique on-disk name ("file.mp4", "file (1).mp4", ...).
 * @param {string} displayName
 * @returns {string}
 */
function pickUniqueStoredName(displayName) {
  if (!isStoredNameTaken(displayName)) return displayName;
  const ext = path.extname(displayName);
  const base = ext ? displayName.slice(0, -ext.length) : displayName;
  for (let i = 1; i < 100000; i++) {
    const candidate = `${base} (${i})${ext}`;
    if (!isStoredNameTaken(candidate)) return candidate;
  }
  return `${base} (${Date.now()})${ext}`;
}

/**
 * Persist a completed cloud download into the cloud_files table.
 * @param {Object} session
 */
function recordCloudFile(session) {
  try {
    const db = getDb();
    const storedName = session.storedName || path.basename(session.filePath || session.filename);

    const save = db.transaction(() => {
      // A cloud file is only listed on Home while its link history exists.
      // Reuse the history row created when the link was generated, or create
      // one when the download was started directly (e.g. via the API).
      const existingHistory = db.prepare(`
        SELECT id FROM usage_log
        WHERE user_id = ? AND LOWER(filename) = LOWER(?)
        ORDER BY id DESC LIMIT 1
      `).get(session.userId, session.filename);

      let historyId;
      if (existingHistory) {
        historyId = existingHistory.id;
      } else {
        const info = db.prepare(`
          INSERT INTO usage_log (user_id, url, filename, file_size, status)
          VALUES (?, ?, ?, ?, 'success')
        `).run(
          session.userId,
          session.url || '',
          session.filename,
          session.downloadedSize || 0
        );
        historyId = Number(info.lastInsertRowid);
      }

      db.prepare(`
        INSERT INTO cloud_files (id, user_id, filename, stored_name, file_size, source_url, history_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
        ON CONFLICT(id) DO UPDATE SET
          filename = excluded.filename,
          stored_name = excluded.stored_name,
          file_size = excluded.file_size,
          source_url = excluded.source_url,
          history_id = excluded.history_id,
          updated_at = datetime('now')
      `).run(
        session.id,
        session.userId,
        session.filename,
        storedName,
        session.downloadedSize || 0,
        session.url || null,
        historyId
      );
    });

    save();
  } catch (err) {
    logger.error(`Failed to record cloud file ${session.id}: ${err.message}`);
  }
}

/**
 * Convert a SQLite datetime string to ISO-8601 (UTC).
 * @param {string|null} value
 * @returns {string|null}
 */
function sqliteToIso(value) {
  if (!value) return null;
  const s = String(value);
  if (s.includes('T')) {
    return /[Zz]|[+-]\d{2}:?\d{2}$/.test(s) ? s : `${s}Z`;
  }
  const d = new Date(`${s.replace(' ', 'T')}Z`);
  return isNaN(d.getTime()) ? s : d.toISOString();
}

/**
 * Shape a cloud_files row for API responses (never exposes stored_name).
 * @param {Object} row
 * @returns {Object}
 */
function formatCloudFileRow(row) {
  const media = getMediaType(row.filename);
  return {
    id: row.id,
    filename: row.filename,
    fileSize: row.file_size || 0,
    formattedSize: formatBytesServer(row.file_size || 0),
    createdAt: sqliteToIso(row.created_at),
    updatedAt: sqliteToIso(row.updated_at),
    mediaKind: media ? media.kind : null,
    isMedia: !!media,
    active: state.cloudSessions.has(row.id),
    fileToken: signCloudFileToken({ id: row.user_id, fileId: row.id }),
  };
}

/**
 * Auth for GET /api/cloud/:id/file.
 * Accepts either a dedicated `?ftoken=` cloud-file token (long-lived, used
 * by the player / download links) or normal Bearer / ?token= / API-key auth.
 */
function cloudFileAuth(req, res, next) {
  if (req.query.ftoken) {
    try {
      const decoded = verifyCloudFileToken(req.query.ftoken);
      if (decoded.fileId !== req.params.id) {
        return res.status(403).json({ error: 'Token does not match file' });
      }
      const db = getDb();
      const user = db.prepare(
        'SELECT id, username, email, role, status, daily_limit, force_pw_change FROM users WHERE id = ?'
      ).get(decoded.id);
      if (!user) return res.status(401).json({ error: 'User not found' });
      if (user.status === 'banned') return res.status(403).json({ error: 'Account banned' });
      req.user = user;
      return next();
    } catch {
      return res.status(401).json({ error: 'File token expired or invalid' });
    }
  }
  return authRequired(req, res, next);
}

// ================================================================
// GET/HEAD /dl/stream/:filename  — Inline media stream (video/audio) with HTTP Range support
// Auth: accepts JWT Bearer header OR ?token= signed download token (same as /dl/:filename)
// Mounted on proxyRouter at '/' → accessed as /dl/stream/:filename
// Supports: Range: bytes=start-end | bytes=start- | bytes=-suffix → 206 Partial Content
// ================================================================
proxyRouter.get('/stream/:filename', async (req, res) => {
  const filename = decodeURIComponent(req.params.filename);
  const directUrl = state.downloadMap.get(filename);

  if (!directUrl) {
    return res.status(404).json({ error: 'Download link expired or not found. Generate the link again.' });
  }

  // ── Auth: signed download token from URL or fall back to Bearer JWT ──
  let userRole = 'guest';
  let userId = null;
  let decodedDlToken = null;

  const dlToken = req.query.token;
  if (dlToken) {
    try {
      decodedDlToken = verifyDownloadToken(dlToken);
      userRole = decodedDlToken.role || 'guest';
      userId = decodedDlToken.id;
    } catch (err) {
      return res.status(401).json({ error: 'Download token expired or invalid. Generate the link again.' });
    }
  } else {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const { verifyAccessToken } = require('../auth/jwt');
        const decoded = verifyAccessToken(authHeader.slice(7));
        userRole = decoded.role || 'guest';
        userId = decoded.id;
      } catch { /* invalid token, continue as guest */ }
    }
  }

  if (!userId) {
    return res.status(401).json({ error: 'Authentication required. Generate the link again.' });
  }

  // ── Server-side wait time enforcement (same as download) ──
  if (decodedDlToken && decodedDlToken.wait_until && decodedDlToken.wait_until > Math.floor(Date.now() / 1000)) {
    const remaining = decodedDlToken.wait_until - Math.floor(Date.now() / 1000);
    return res.status(403).json({
      error: `Please wait ${remaining} seconds before downloading`,
      wait_remaining: remaining,
      wait_until: decodedDlToken.wait_until,
    });
  }

  // ── Only whitelisted media extensions can be streamed inline ──
  // (Content-Type is derived from the extension, never from upstream headers)
  const media = getMediaType(filename);
  if (!media) {
    return res.status(415).json({
      error: 'Online preview is only supported for video/audio files (.mp4, .webm, .mp3, ...)',
    });
  }

  // ── Per-user concurrent stream guard ──
  let activeForUser = 0;
  for (const [, s] of state.activeStreams) {
    if (s.userId === userId) activeForUser++;
  }
  if (activeForUser >= STREAM_CONCURRENCY_LIMIT) {
    return res.status(429).json({
      error: `Too many simultaneous streams (${STREAM_CONCURRENCY_LIMIT}). Close another player and try again.`,
      limit: STREAM_CONCURRENCY_LIMIT,
      active: activeForUser,
    });
  }

  // ── Resolve total size (cached, else HEAD) ──
  let totalSize = 0;
  const cached = state.fileSizeCache.get(directUrl);
  if (cached && (Date.now() - cached.cachedAt) < 300000 && cached.size) {
    totalSize = cached.size;
  } else {
    try {
      const { stdout: headOut } = await curlImpersonate(['-s', '-L', '-I', directUrl]);
      const clMatch = headOut.match(/content-length:\s*(\d+)/i);
      if (clMatch) totalSize = parseInt(clMatch[1], 10);
      if (totalSize > 1000) {
        state.fileSizeCache.set(directUrl, { size: totalSize, cachedAt: Date.now() });
      }
    } catch (e) {
      logStep('STREAM', `HEAD request failed for ${filename}: ${e.message}`);
    }
  }

  // ── Parse Range header ──
  const rangeHeader = req.headers.range;
  const range = rangeHeader ? parseRangeHeader(rangeHeader, totalSize) : null;
  if (range && range.unsatisfiable) {
    res.status(416);
    if (totalSize > 0) res.setHeader('Content-Range', `bytes */${totalSize}`);
    return res.json({ error: 'Requested range not satisfiable' });
  }

  // ── HEAD: respond with metadata only (no upstream body fetch) ──
  if (req.method === 'HEAD') {
    res.status(200);
    res.setHeader('Content-Type', media.mime);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Disposition', buildInlineDisposition(filename));
    res.setHeader('Cache-Control', 'no-store');
    if (totalSize > 0) res.setHeader('Content-Length', String(totalSize));
    return res.end();
  }

  // ── Upstream request args ──
  const rangeRequested = !!range;
  const requestedStart = rangeRequested ? range.start : 0;
  let requestedEnd = rangeRequested ? range.end : null;

  if (rangeRequested && requestedEnd === null && totalSize > 0) {
    requestedEnd = totalSize - 1;
  }

  const rangeArgs = [];
  if (rangeRequested) {
    rangeArgs.push('-r', `${requestedStart}-${requestedEnd !== null ? requestedEnd : ''}`);
  }

  // NOTE: no --compressed here — binary media must not be re-encoded, and
  // Content-Length / byte offsets must stay exact for Range requests.
  const streamId = crypto.randomUUID();
  const headerFile = path.join(os.tmpdir(), `rdl-stream-${streamId}.hdr`);
  const args = [
    '--impersonate', IMPERSONATE_TARGET,
    ...getProxyArgs(),
    '-s', '-L',
    '--connect-timeout', '15',
    '--max-time', '3600',
    '-D', headerFile,
    '-o', '-',
    ...rangeArgs,
    directUrl,
  ];

  const curl = spawn(CURL_PATH, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  state.activeStreams.set(streamId, {
    filename,
    userId,
    userRole,
    started: Date.now(),
    process: curl,
  });

  let spawnError = null;
  let curlStderr = '';
  curl.on('error', (err) => { spawnError = err; });
  curl.stderr.on('data', (d) => {
    if (curlStderr.length < 2000) curlStderr += d.toString();
  });

  // ── Start consuming stdout immediately ──
  // On Node, a child's stdout that is left unread until after the process exits
  // is destroyed and its buffered bytes are lost. So attach listeners right away
  // and queue chunks until the response headers are ready.
  const chunkQueue = [];
  let queueBytes = 0;
  let dataEnded = false;
  let dataError = null;
  let wakeReader = null;
  const wake = () => { if (wakeReader) { const fn = wakeReader; wakeReader = null; fn(); } };
  const QUEUE_HIGH_WATER = 1024 * 1024; // pause upstream when >1MB is buffered
  const QUEUE_LOW_WATER = 512 * 1024;

  curl.stdout.on('data', (chunk) => {
    chunkQueue.push(chunk);
    queueBytes += chunk.length;
    if (queueBytes > QUEUE_HIGH_WATER) {
      try { curl.stdout.pause(); } catch {}
    }
    wake();
  });
  curl.stdout.on('end', () => { dataEnded = true; wake(); });
  curl.stdout.on('error', (err) => { dataError = err; wake(); });

  async function* readUpstreamBody() {
    while (true) {
      if (chunkQueue.length > 0) {
        const c = chunkQueue.shift();
        queueBytes -= c.length;
        if (queueBytes <= QUEUE_LOW_WATER && !dataEnded) {
          try { curl.stdout.resume(); } catch {}
        }
        yield c;
        continue;
      }
      if (dataError) throw dataError;
      if (dataEnded) return;
      await new Promise((resolve) => { wakeReader = resolve; });
    }
  }

  const cleanupHeaderFile = () => {
    fs.promises.unlink(headerFile).catch(() => {});
  };
  const killCurl = () => {
    try { if (!curl.killed) curl.kill('SIGTERM'); } catch { /* ignore */ }
  };

  // ── Wait until curl has written the final upstream response headers ──
  // (Polling the -D dump lets us know the upstream status before committing
  //  our own status line to the client.)
  const waitForUpstreamHeaders = async (timeoutMs = 20000) => {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      if (spawnError) return null;
      try {
        const raw = fs.readFileSync(headerFile, 'utf8');
        if (raw.trim() && isHeaderDumpComplete(raw)) {
          const parsed = parseUpstreamHeaders(raw);
          // Skip intermediate redirect blocks (3xx) when -L is following them
          if (parsed.status > 0 && (parsed.status < 300 || parsed.status >= 400)) {
            return parsed;
          }
        }
      } catch { /* file not created yet */ }
      if (curl.exitCode !== null) {
        // Process ended — try one last read
        try {
          const raw = fs.readFileSync(headerFile, 'utf8');
          const parsed = parseUpstreamHeaders(raw);
          if (parsed.status > 0) return parsed;
        } catch { /* ignore */ }
        return null;
      }
      await new Promise(r => setTimeout(r, 25));
    }
    return null;
  };

  const upstream = await waitForUpstreamHeaders();

  if (!upstream) {
    state.activeStreams.delete(streamId);
    killCurl();
    cleanupHeaderFile();
    if (!res.headersSent) {
      const reason = spawnError
        ? describeCurlError(spawnError, curlStderr)
        : 'Upstream server did not respond in time';
      logger.warn(`Stream headers failed for ${filename}: ${reason}`);
      res.status(502).json({ error: 'Failed to reach download server. Please try again.' });
    }
    return;
  }

  if (upstream.status >= 400) {
    state.activeStreams.delete(streamId);
    killCurl();
    cleanupHeaderFile();
    logStep('STREAM', `Upstream error ${upstream.status} while streaming ${filename}`);
    return res.status(502).json({ error: `Upstream server returned ${upstream.status}. The link may have expired.` });
  }

  // ── Decide what we actually send to the client ──
  let respStatus = 200;
  let respStart = 0;
  let respEnd = null;
  let respTotal = 0;
  let contentLength = -1;
  let skipBytes = 0;
  let remainingBytes = Infinity;

  const upstreamLength = parseInt(upstream.headers['content-length'] || '0', 10) || 0;

  if (upstream.status === 206) {
    const cr = parseContentRange(upstream.headers['content-range']);
    if (cr) {
      respStatus = 206;
      respStart = cr.start;
      respEnd = cr.end;
      respTotal = cr.total || totalSize || 0;
    } else if (rangeRequested) {
      respStatus = 206;
      respStart = requestedStart;
      respEnd = requestedEnd !== null ? requestedEnd : (totalSize ? totalSize - 1 : requestedStart + upstreamLength - 1);
      respTotal = totalSize || upstreamLength;
      respEnd = Math.min(respEnd, respStart + upstreamLength - 1);
    } else {
      // No Content-Range but 206 → pass through as 200
      respStatus = 200;
      contentLength = upstreamLength || totalSize || -1;
      respEnd = contentLength > 0 ? contentLength - 1 : null;
    }

    if (respStatus === 206) {
      contentLength = respEnd - respStart + 1;
      remainingBytes = contentLength;
    }
  } else {
    // Upstream ignored Range (200) or no Range was requested
    if (rangeRequested) {
      const total = totalSize || upstreamLength;
      if (total > 0) {
        let start = requestedStart;
        let end = requestedEnd !== null ? requestedEnd : total - 1;
        end = Math.min(end, total - 1);
        if (start >= total) {
          state.activeStreams.delete(streamId);
          killCurl();
          cleanupHeaderFile();
          res.status(416);
          res.setHeader('Content-Range', `bytes */${total}`);
          return res.json({ error: 'Requested range not satisfiable' });
        }
        respStatus = 206;
        respStart = start;
        respEnd = end;
        respTotal = total;
        contentLength = end - start + 1;
        skipBytes = start;          // upstream is sending from byte 0 → discard
        remainingBytes = contentLength;
      } else {
        // Size unknown — cannot slice reliably; serve full 200 instead
        respStatus = 200;
        contentLength = upstreamLength || -1;
      }
    } else {
      respStatus = 200;
      contentLength = totalSize || upstreamLength || -1;
    }
  }

  // ── Send response headers ──
  res.status(respStatus);
  res.setHeader('Content-Type', media.mime);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Disposition', buildInlineDisposition(filename));
  res.setHeader('Cache-Control', 'no-store');
  if (contentLength > 0) {
    res.setHeader('Content-Length', String(contentLength));
  }
  if (respStatus === 206) {
    res.setHeader('Content-Range', `bytes ${respStart}-${respEnd}/${respTotal || '*'}`);
  }

  logStep('STREAM', `▶ Stream ${filename}: ${respStatus === 206 ? `range ${respStart}-${respEnd}/${respTotal || '?'}` : 'full'} (${media.kind}, ${contentLength > 0 ? formatBytesServer(contentLength) : 'size ?'}) [${userRole}]`);

  // ─── Cleanup when the client disconnects (seek, close player, tab close) ───
  let finished = false;
  let bytesSent = 0;

  res.on('close', () => {
    if (finished) return;
    killCurl();
    state.activeStreams.delete(streamId);
    cleanupHeaderFile();
    logStep('STREAM', `Client disconnected: ${filename} (${formatBytesServer(bytesSent)} sent) [${userRole}]`);
  });

  // ─── Stream body: slice (if upstream ignored Range) + throttle + backpressure ───
  const speedLimit = getSpeedLimit(userRole);
  let windowStart = Date.now();
  let windowBytes = 0;
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  try {
    for await (const chunk of readUpstreamBody()) {
      if (res.destroyed) break;

      let piece = chunk;

      if (skipBytes > 0) {
        if (piece.length <= skipBytes) {
          skipBytes -= piece.length;
          continue;
        }
        piece = piece.subarray(skipBytes);
        skipBytes = 0;
      }

      if (remainingBytes !== Infinity) {
        if (remainingBytes <= 0) break;
        if (piece.length > remainingBytes) {
          piece = piece.subarray(0, remainingBytes);
        }
      }

      if (piece.length === 0) continue;

      // Application-level speed throttle (per role, same limits as downloads)
      if (speedLimit > 0) {
        const now = Date.now();
        if (now - windowStart >= 1000) {
          windowStart = now;
          windowBytes = 0;
        }
        if (windowBytes + piece.length > speedLimit) {
          await sleep(Math.max(10, 1000 - (now - windowStart)));
          windowStart = Date.now();
          windowBytes = 0;
        }
        windowBytes += piece.length;
      }

      const ok = res.write(piece);
      bytesSent += piece.length;

      if (remainingBytes !== Infinity) {
        remainingBytes -= piece.length;
        if (remainingBytes <= 0) {
          killCurl();
          break;
        }
      }

      if (!ok) {
        await new Promise((resolve) => {
          res.once('drain', resolve);
          res.once('close', resolve);
        });
      }
    }
  } catch (err) {
    logger.warn(`Stream body error for ${filename}: ${err.message}`);
  }

  finished = true;
  state.activeStreams.delete(streamId);
  cleanupHeaderFile();
  killCurl();
  if (!res.writableEnded && !res.destroyed) {
    res.end();
  }
});

// ================================================================
// GET /dl/:filename  — Proxy download via curl-impersonate stream
// Auth: accepts JWT Bearer header OR ?token= signed download token
// Mounted on proxyRouter at '/' → accessed as /dl/:filename
// ================================================================
proxyRouter.get('/:filename', async (req, res) => {
  const filename = decodeURIComponent(req.params.filename);
  const directUrl = state.downloadMap.get(filename);

  if (!directUrl) {
    return res.status(404).json({ error: 'Download link expired or not found. Generate the link again.' });
  }

  // ── Auth: verify signed download token from URL or fall back to Bearer JWT ──
  let userRole = 'guest';
  let userId = null;

  const dlToken = req.query.token;
  if (dlToken) {
    try {
      const decoded = verifyDownloadToken(dlToken);
      userRole = decoded.role || 'guest';
      userId = decoded.id;
    } catch (err) {
      return res.status(401).json({ error: 'Download token expired or invalid. Generate the link again.' });
    }
  } else {
    // Fallback: check Bearer JWT header
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const { verifyAccessToken } = require('../auth/jwt');
        const decoded = verifyAccessToken(authHeader.slice(7));
        userRole = decoded.role || 'guest';
        userId = decoded.id;
      } catch { /* token invalid, continue as guest */ }
    }
  }

  // Verify user is authenticated (any role with valid token)
  if (!userId) {
    return res.status(401).json({ error: 'Authentication required. Generate the link again.' });
  }

  // ── Concurrent download limit per role ──
  const maxConcurrent = CONCURRENT_LIMITS[userRole] ?? 1;
  if (maxConcurrent > 0) {
    let activeCount = 0;
    for (const [, dl] of state.activeDownloads) {
      if (dl.userId === userId) activeCount++;
    }
    if (activeCount >= maxConcurrent) {
      return res.status(429).json({
        error: `Concurrent download limit reached (${maxConcurrent}). Wait for current download to finish.`,
        limit: maxConcurrent,
        active: activeCount,
        upgrade: userRole === 'vip' ? 'Nâng cấp PRO để tải không giới hạn' : 
                 ['guest', 'free', 'credits'].includes(userRole) ? 'Nâng cấp VIP để tải 5 file cùng lúc' : null,
      });
    }
  }

  // ── Server-side wait time enforcement ──
  // Token contains wait_until timestamp; reject download if called too early
  if (dlToken) {
    try {
      const decoded = require('../auth/jwt').verifyDownloadToken(dlToken);
      if (decoded.wait_until && decoded.wait_until > Math.floor(Date.now() / 1000)) {
        const remaining = decoded.wait_until - Math.floor(Date.now() / 1000);
        return res.status(403).json({
          error: `Please wait ${remaining} seconds before downloading`,
          wait_remaining: remaining,
          wait_until: decoded.wait_until,
        });
      }
    } catch { /* token already verified above, skip */ }
  }

  logStep('DOWNLOAD', `Proxy download: ${filename} for user #${userId} (role: ${userRole})`);

  const downloadId = crypto.randomUUID();

  // ── HEAD request for Content-Length (cached, like original) ──
  let totalSize = 0;
  const cached = state.fileSizeCache.get(directUrl);
  if (cached && (Date.now() - cached.cachedAt) < 300000) {
    totalSize = cached.size;
  } else {
    try {
      const { stdout: headOut } = await curlImpersonate(['-s', '-L', '-I', directUrl]);
      const clMatch = headOut.match(/content-length:\s*(\d+)/i);
      if (clMatch) totalSize = parseInt(clMatch[1], 10);
      if (totalSize > 1000) {
        state.fileSizeCache.set(directUrl, { size: totalSize, cachedAt: Date.now() });
      }
    } catch (e) {
      logStep('DOWNLOAD', `HEAD request failed: ${e.message}`);
    }
  }

  // Spawn curl-impersonate to stream the file (no --limit-rate; throttled at app level)
  const args = [
    '--impersonate', IMPERSONATE_TARGET,
    ...getProxyArgs(),
    '--compressed',
    '-s', '-L',
    '--connect-timeout', '15',
    '--max-time', '3600',
    '-o', '-',  // output to stdout
    directUrl,
  ];

  const curl = spawn(CURL_PATH, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  // Track active download for concurrent limit enforcement + admin dashboard
  state.activeDownloads.set(downloadId, {
    filename,
    userId: userId,
    userRole: userRole,
    bytes: 0,
    started: Date.now(),
    process: curl,
  });

  // Set response headers — RFC 5987 for Unicode filenames (Korean, etc.)
  const safeName = filename.replace(/[^\x20-\x7E]/g, '_');
  const encodedName = encodeURIComponent(filename).replace(/'/g, '%27');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}"; filename*=UTF-8''${encodedName}`);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Accept-Ranges', 'none');
  res.setHeader('X-Download-Id', downloadId);

  if (totalSize > 0) {
    res.setHeader('Content-Length', totalSize.toString());
  }

  let totalBytes = 0;

  const isRegisteredUser = userId && typeof userId === 'number';

  // ── Application-level speed throttle (replaces curl --limit-rate) ──
  const speedLimit = getSpeedLimit(userRole);
  const throttle = new ThrottleStream(speedLimit);

  // Pipe: curl stdout → throttle → manual write to res
  // (Using manual 'data'/'end' instead of pipe() so we can track bytes)
  curl.stdout.pipe(throttle);

  throttle.on('data', (chunk) => {
    totalBytes += chunk.length;
    const dl = state.activeDownloads.get(downloadId);
    if (dl) dl.bytes = totalBytes;
    res.write(chunk);
  });

  throttle.on('end', () => {
    res.end();
  });

  curl.on('close', (code) => {
    const dlInfo = state.activeDownloads.get(downloadId);
    const started = dlInfo?.started || Date.now();
    state.activeDownloads.delete(downloadId);

    const status = code === 0 ? 'complete' : 'failed';

    // Record in download_history (only for registered users with numeric ID)
    if (isRegisteredUser) {
      try {
        const db = getDb();
        const duration = Date.now() - started;
        db.prepare(`
          INSERT INTO download_history (user_id, filename, file_size, status, duration_ms)
          VALUES (?, ?, ?, ?, ?)
        `).run(userId, filename, totalBytes, status, duration);
      } catch (e) {
        logger.warn(`Failed to log download: ${e.message}`);
      }
    }

    if (code === 0) {
      logStep('DOWNLOAD', `✓ Proxy complete: ${filename} (${formatBytesServer(totalBytes)}) [${userRole}]`);
    } else {
      logger.warn(`Proxy download failed: ${filename} (exit code ${code})`);
    }
  });

  curl.on('error', (err) => {
    state.activeDownloads.delete(downloadId);
    throttle.destroy();
    logger.error(`Proxy download error: ${describeCurlError(err)}`);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Download stream failed' });
    }
  });

  // Clean up if client disconnects
  req.on('close', () => {
    if (curl && !curl.killed) {
      curl.kill('SIGTERM');
      throttle.destroy();
      state.activeDownloads.delete(downloadId);

      logStep('DOWNLOAD', `Client disconnected, cancelled: ${filename} (${formatBytesServer(totalBytes)} transferred) [${userRole}]`);
    }
  });
});

// ================================================================
// POST /api/cloud/start  — Start a cloud download to server disk
// ================================================================
cloudRouter.post('/start', authRequired, proxyAccessOnly, async (req, res) => {
  const {
    url: requestedUrl,
    filename: requestedFilename,
    totalSize: providedSize,
    sourceToken,
  } = req.body || {};

  // Resolve the source URL.
  // - Admin receives the direct Mobilism URL in link results and may pass it
  //   directly.
  // - Everyone else never receives directUrl; their proxy URL carries a signed
  //   download token. We verify it and look up the origin URL server-side.
  let url = req.user.role === 'admin' && typeof requestedUrl === 'string' ? requestedUrl : null;
  let filename = requestedFilename;

  if (sourceToken) {
    try {
      const decoded = verifyDownloadToken(sourceToken);
      if (decoded.id !== req.user.id && req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Access denied' });
      }
      const mappedUrl = state.downloadMap.get(decoded.filename);
      if (!mappedUrl) {
        return res.status(410).json({ error: 'Download link expired — please generate the link again' });
      }
      url = mappedUrl;
      if (!filename) filename = decoded.filename;
    } catch {
      return res.status(401).json({ error: 'Invalid or expired source token' });
    }
  } else if (req.user.role !== 'admin') {
    return res.status(400).json({ error: 'sourceToken is required' });
  }

  if (!url) {
    return res.status(400).json({ error: 'url is required' });
  }

  // Determine filename
  if (!filename) {
    try {
      const urlObj = new URL(url);
      filename = decodeURIComponent(urlObj.pathname.split('/').pop()) || 'download';
    } catch {
      filename = 'download';
    }
  }

  // Sanitize filename (flat, safe name used for display + as base for disk name)
  filename = sanitizeCloudFilename(filename) || 'download';

  // Get file size via HEAD if not provided
  let totalSize = providedSize ? parseInt(providedSize) : null;
  if (!totalSize) {
    try {
      const { stdout } = await curlImpersonate([
        '-s', '-I', '--compressed',
        '--connect-timeout', '10',
        '--max-time', '15',
        url,
      ]);
      const match = stdout.match(/content-length:\s*(\d+)/i);
      if (match) totalSize = parseInt(match[1], 10);
    } catch {
      // Continue without file size — we'll track it during download
    }
  }

  // ── Check cloud file size limit per role ──
  const cloudMaxFile = CLOUD_FILE_LIMITS[req.user.role] ?? 0;
  if (cloudMaxFile > 0 && totalSize && totalSize > cloudMaxFile) {
    return res.status(413).json({
      error: `File too large for cloud download: ${formatBytesServer(totalSize)} exceeds your ${formatBytesServer(cloudMaxFile)} limit`,
      fileSizeBytes: totalSize,
      maxCloudFileBytes: cloudMaxFile,
      upgrade: req.user.role === 'vip' ? 'Nâng cấp PRO để Cloud Download tới 30GB/file' : null,
    });
  }

  // ── Check cloud daily quota (total cloud bandwidth used today) ──
  // CLOUD_FILE_LIMITS doubles as daily cloud quota: VIP=15GB/day, PRO=30GB/day
  if (cloudMaxFile > 0) {
    const db = getDb();
    const today = new Date().toISOString().substring(0, 10);
    const cloudUsedToday = db.prepare(`
      SELECT COALESCE(SUM(file_size), 0) AS total
      FROM download_history
      WHERE user_id = ? AND date(created_at) = ? AND status = 'complete'
    `).get(req.user.id, today)?.total || 0;

    // Also count currently active cloud sessions for this user
    let activeCloudBytes = 0;
    for (const [, sess] of state.cloudSessions) {
      if (sess.userId === req.user.id && ['downloading', 'pending', 'queued'].includes(sess.status)) {
        activeCloudBytes += sess.totalSize || 0;
      }
    }

    const totalCloudUsage = cloudUsedToday + activeCloudBytes + (totalSize || 0);
    if (totalCloudUsage > cloudMaxFile) {
      const usedFmt = formatBytesServer(cloudUsedToday + activeCloudBytes);
      const limitFmt = formatBytesServer(cloudMaxFile);
      const remainFmt = formatBytesServer(Math.max(0, cloudMaxFile - cloudUsedToday - activeCloudBytes));
      return res.status(429).json({
        error: `Cloud download quota exceeded: ${usedFmt} used of ${limitFmt} daily limit (${remainFmt} remaining)`,
        cloudUsedToday: cloudUsedToday + activeCloudBytes,
        cloudDailyLimit: cloudMaxFile,
        cloudRemaining: Math.max(0, cloudMaxFile - cloudUsedToday - activeCloudBytes),
        upgrade: req.user.role === 'vip' ? 'Nâng cấp PRO để Cloud Download tới 30GB/ngày' : 'Đã dùng hết cloud quota hôm nay. Quota sẽ reset lúc 00:00',
      });
    }
  }

  // Create session.
  // `filename` is the user-facing name; `storedName` is a unique flat name on
  // disk so two downloads with the same name never overwrite each other.
  const sessionId = crypto.randomUUID();
  const storedName = pickUniqueStoredName(filename);
  const filePath = path.join(DOWNLOADS_DIR, storedName);

  const session = {
    id: sessionId,
    userId: req.user.id,
    userRole: req.user.role,
    url,
    filename,
    storedName,
    filePath,
    totalSize: totalSize || 0,
    downloadedSize: 0,
    status: 'pending',    // pending → downloading → complete | failed | paused | cancelled
    process: null,
    speed: 0,
    startedAt: Date.now(),
    lastUpdate: Date.now(),
    error: null,
  };

  // Check disk space before starting
  const diskCheck = checkDiskSpace(totalSize || 0);
  if (!diskCheck.ok) {
    logStep('CLOUD', `✗ Rejected: not enough disk space (${formatBytes(diskCheck.currentSize)} / ${formatBytes(diskCheck.maxSize)}, need ${formatBytes(totalSize || 0)})`);
    return res.status(507).json({
      error: 'Server storage is full. Please try again later.',
      currentUsage: formatBytes(diskCheck.currentSize),
      maxStorage: formatBytes(diskCheck.maxSize),
      available: formatBytes(diskCheck.available),
    });
  }

  state.cloudSessions.set(sessionId, session);
  const fileToken = signCloudFileToken({ id: req.user.id, fileId: sessionId });

  // Check concurrent limit
  if (state.activeCloudDownloads >= state.MAX_CONCURRENT) {
    session.status = 'queued';
    state.downloadQueue.push(sessionId);
    logStep('CLOUD', `Queued: ${filename} (${state.downloadQueue.length} in queue)`);

    return res.json({
      id: sessionId,
      filename,
      status: 'queued',
      totalSize: totalSize || 0,
      queuePosition: state.downloadQueue.length,
      fileToken,
    });
  }

  // Start download immediately
  startCloudDownload(session);

  logStep('CLOUD', `Started: ${filename} (${formatBytesServer(totalSize || 0)}) | Disk: ${formatBytes(diskCheck.currentSize)} / ${formatBytes(diskCheck.maxSize)}`);

  return res.json({
    id: sessionId,
    filename,
    status: 'downloading',
    totalSize: totalSize || 0,
    fileToken,
  });
});

/**
 * Start a cloud download session (spawn curl-impersonate).
 * @param {Object} session - Cloud session object from cloudSessions Map
 */
function startCloudDownload(session) {
  state.activeCloudDownloads++;
  session.status = 'downloading';
  session.startedAt = Date.now();

  const args = [
    '--impersonate', IMPERSONATE_TARGET,
    ...getProxyArgs(),
    '--compressed',
    '-s', '-L',
    '--connect-timeout', '15',
    '--max-time', '3600', // 1 hour max
    '-o', session.filePath,
  ];

  // Resume support
  if (session.downloadedSize > 0) {
    args.push('-C', '-');
  }

  // NOTE: Cloud downloads are restricted to VIP/PRO/Admin by proxyAccessOnly middleware.
  // Speed limiting is handled at the application level for proxy downloads only.
  // Cloud downloads write directly to disk, so no throttle needed here.

  args.push(session.url);

  const curl = spawn(CURL_PATH, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  session.process = curl;

  curl.on('close', (code) => {
    state.activeCloudDownloads = Math.max(0, state.activeCloudDownloads - 1);
    session.process = null;

    if (code === 0 && session.status !== 'cancelled' && session.status !== 'paused') {
      // Verify downloaded file
      try {
        const stat = fs.statSync(session.filePath);
        session.downloadedSize = stat.size;
        session.status = 'complete';
        recordCloudFile(session);
        logStep('CLOUD', `✓ Complete: ${session.filename} (${formatBytesServer(stat.size)})`);
      } catch {
        session.status = 'failed';
        session.error = 'File not found after download';
      }
    } else if (session.status !== 'paused' && session.status !== 'cancelled') {
      session.status = 'failed';
      session.error = 'Download failed';
      logger.warn(`Cloud download failed: ${session.filename} (exit ${code})`);
    }

    // Record in download_history
    const db = getDb();
    db.prepare(`
      INSERT INTO download_history (user_id, filename, file_size, status, duration_ms)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      session.userId,
      session.filename,
      session.downloadedSize,
      session.status,
      Date.now() - session.startedAt
    );

    // Update user bandwidth
    if (session.downloadedSize > 0) {
      db.prepare('UPDATE users SET bandwidth_used = bandwidth_used + ? WHERE id = ?')
        .run(session.downloadedSize, session.userId);
    }

    // Process queue
    processDownloadQueue();

    // Auto-cleanup completed/failed sessions after 5 minutes
    if (session.status === 'complete' || session.status === 'failed') {
      setTimeout(() => {
        state.cloudSessions.delete(session.id);
      }, 5 * 60 * 1000);
    }
  });

  curl.on('error', (err) => {
    state.activeCloudDownloads = Math.max(0, state.activeCloudDownloads - 1);
    session.process = null;
    session.status = 'failed';
    session.error = describeCurlError(err);
    logger.error(`Cloud download error: ${describeCurlError(err)}`);
    processDownloadQueue();
  });
}

/**
 * Process the download queue — start next download if under concurrent limit.
 */
function processDownloadQueue() {
  while (state.downloadQueue.length > 0 && state.activeCloudDownloads < state.MAX_CONCURRENT) {
    const nextId = state.downloadQueue.shift();
    const session = state.cloudSessions.get(nextId);

    if (session && session.status === 'queued') {
      logStep('CLOUD', `Dequeued: ${session.filename}`);
      startCloudDownload(session);
    }
  }
}

// ================================================================
// GET /api/cloud/:id/progress  — SSE progress stream
// Auth: accepts ?token= query param (EventSource can't send headers)
// ================================================================
cloudRouter.get('/:id/progress', (req, res) => {
  const sessionId = req.params.id;
  const session = state.cloudSessions.get(sessionId);

  if (!session) {
    return res.status(404).json({ error: 'Session not found' });
  }

  // Auth: try Bearer header first, then ?token= query param
  let userId = null;
  let userRole = 'guest';

  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    try {
      const { verifyAccessToken } = require('../auth/jwt');
      const decoded = verifyAccessToken(authHeader.slice(7));
      userId = decoded.id;
      userRole = decoded.role;
    } catch { /* ignore */ }
  }

  if (!userId && req.query.token) {
    try {
      const { verifyAccessToken } = require('../auth/jwt');
      const decoded = verifyAccessToken(req.query.token);
      userId = decoded.id;
      userRole = decoded.role;
    } catch { /* ignore */ }
  }

  if (!userId) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  // Only owner or admin can see progress
  if (session.userId !== userId && userRole !== 'admin') {
    return res.status(403).json({ error: 'Access denied' });
  }

  // Set up SSE
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  let lastSize = 0;
  let lastTime = Date.now();

  const interval = setInterval(() => {
    // Get current file size
    let currentSize = 0;
    try {
      if (fs.existsSync(session.filePath)) {
        currentSize = fs.statSync(session.filePath).size;
      }
    } catch {
      currentSize = session.downloadedSize || 0;
    }

    session.downloadedSize = currentSize;

    // Calculate speed (bytes/sec)
    const now = Date.now();
    const elapsed = (now - lastTime) / 1000;
    const speed = elapsed > 0 ? Math.round((currentSize - lastSize) / elapsed) : 0;
    lastSize = currentSize;
    lastTime = now;
    session.speed = speed;

    // Calculate progress & ETA
    const totalSize = session.totalSize || 0;
    const progress = totalSize > 0 ? Math.min(100, Math.round((currentSize / totalSize) * 10000) / 100) : 0;
    const remaining = totalSize > 0 ? totalSize - currentSize : 0;
    const eta = speed > 0 ? Math.round(remaining / speed) : null;

    if (session.status === 'complete') {
      const data = JSON.stringify({
        type: 'complete',
        id: session.id,
        filename: session.filename,
        bytes: currentSize,
        formattedSize: formatBytesServer(currentSize),
        duration: Date.now() - session.startedAt,
        fileToken: signCloudFileToken({ id: session.userId, fileId: session.id }),
      });
      res.write(`data: ${data}\n\n`);
      clearInterval(interval);
      res.end();
      return;
    }

    if (session.status === 'failed' || session.status === 'cancelled') {
      const data = JSON.stringify({
        type: 'error',
        status: session.status,
        message: session.error || session.status,
        bytes: currentSize,
      });
      res.write(`data: ${data}\n\n`);
      clearInterval(interval);
      res.end();
      return;
    }

    // Progress update
    const data = JSON.stringify({
      type: 'progress',
      status: session.status,
      progress,
      downloadedSize: currentSize,
      totalSize,
      formattedDownloaded: formatBytesServer(currentSize),
      formattedTotal: formatBytesServer(totalSize),
      speed,
      formattedSpeed: formatBytesServer(speed) + '/s',
      eta,
      formattedEta: eta !== null ? formatEta(eta) : null,
    });
    res.write(`data: ${data}\n\n`);
  }, 1000);

  // Client disconnect
  req.on('close', () => {
    clearInterval(interval);
  });
});

/**
 * Format seconds to human-readable ETA string.
 */
function formatEta(seconds) {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return `${h}h ${m}m`;
}

// ================================================================
// POST /api/cloud/:id/control  — Pause/Resume/Cancel
// ================================================================
cloudRouter.post('/:id/control', authRequired, proxyAccessOnly, (req, res) => {
  const sessionId = req.params.id;
  const { action } = req.body;
  const session = state.cloudSessions.get(sessionId);

  if (!session) {
    return res.status(404).json({ error: 'Session not found' });
  }

  // Only owner or admin
  if (session.userId !== req.user.id && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Access denied' });
  }

  if (!['pause', 'resume', 'cancel'].includes(action)) {
    return res.status(400).json({ error: 'action must be pause, resume, or cancel' });
  }

  switch (action) {
    case 'pause': {
      if (session.status !== 'downloading') {
        return res.status(400).json({ error: 'Can only pause an active download' });
      }

      // Get current size before killing
      try {
        if (fs.existsSync(session.filePath)) {
          session.downloadedSize = fs.statSync(session.filePath).size;
        }
      } catch { /* ignore */ }

      // Kill the curl process
      if (session.process && !session.process.killed) {
        session.status = 'paused'; // Set before kill so close handler doesn't mark as failed
        session.process.kill('SIGTERM');
      } else {
        session.status = 'paused';
      }

      logStep('CLOUD', `Paused: ${session.filename} at ${formatBytesServer(session.downloadedSize)}`);
      return res.json({ id: sessionId, status: 'paused', downloadedSize: session.downloadedSize });
    }

    case 'resume': {
      if (session.status !== 'paused') {
        return res.status(400).json({ error: 'Can only resume a paused download' });
      }

      // Check concurrent limit
      if (state.activeCloudDownloads >= state.MAX_CONCURRENT) {
        session.status = 'queued';
        state.downloadQueue.push(sessionId);
        return res.json({ id: sessionId, status: 'queued', queuePosition: state.downloadQueue.length });
      }

      startCloudDownload(session);
      logStep('CLOUD', `Resumed: ${session.filename} from ${formatBytesServer(session.downloadedSize)}`);
      return res.json({ id: sessionId, status: 'downloading' });
    }

    case 'cancel': {
      // Kill process if running
      if (session.process && !session.process.killed) {
        session.status = 'cancelled'; // Set before kill
        session.process.kill('SIGTERM');
      } else {
        session.status = 'cancelled';
      }

      // Remove from queue if queued
      const queueIdx = state.downloadQueue.indexOf(sessionId);
      if (queueIdx !== -1) {
        state.downloadQueue.splice(queueIdx, 1);
      }

      // Delete partial file
      try {
        if (fs.existsSync(session.filePath)) {
          fs.unlinkSync(session.filePath);
        }
      } catch (err) {
        logger.warn(`Failed to delete partial file: ${err.message}`);
      }

      logStep('CLOUD', `Cancelled: ${session.filename}`);

      // Remove session from active map so it disappears from list
      // Give the process 'close' handler time to run first (for history recording)
      setTimeout(() => {
        state.cloudSessions.delete(sessionId);
      }, 3000);

      return res.json({ id: sessionId, status: 'cancelled' });
    }
  }
});

// ================================================================
// GET /api/cloud/list  — List cloud download sessions
// ================================================================
cloudRouter.get('/list', authRequired, proxyAccessOnly, (req, res) => {
  const sessions = [];

  for (const [id, session] of state.cloudSessions) {
    // Only owner sees their own sessions; admin sees all
    if (session.userId !== req.user.id && req.user.role !== 'admin') {
      continue;
    }

    // Update downloaded size for active sessions
    if (session.status === 'downloading') {
      try {
        if (fs.existsSync(session.filePath)) {
          session.downloadedSize = fs.statSync(session.filePath).size;
        }
      } catch { /* ignore */ }
    }

    sessions.push({
      id,
      filename: session.filename,
      status: session.status,
      totalSize: session.totalSize,
      downloadedSize: session.downloadedSize,
      formattedTotal: formatBytesServer(session.totalSize),
      formattedDownloaded: formatBytesServer(session.downloadedSize),
      progress: session.totalSize > 0
        ? Math.round((session.downloadedSize / session.totalSize) * 10000) / 100
        : 0,
      speed: session.speed,
      formattedSpeed: formatBytesServer(session.speed) + '/s',
      startedAt: new Date(session.startedAt).toISOString(),
      error: session.error,
      userId: req.user.role === 'admin' ? session.userId : undefined,
    });
  }

  return res.json({
    sessions,
    total: sessions.length,
    active: state.activeCloudDownloads,
    maxConcurrent: state.MAX_CONCURRENT,
    queued: state.downloadQueue.length,
  });
});

// ================================================================
// GET /api/cloud/files  — List saved cloud files (persisted)
// Auth: VIP / PRO / Admin. Admin sees all files, others see their own.
// ================================================================
cloudRouter.get('/files', authRequired, proxyAccessOnly, (req, res) => {
  try {
    const db = getDb();
    const isAdmin = req.user.role === 'admin';
    // Only list cloud files that still have their link history row; files
    // without history stay hidden on Home.
    const historyExists = `EXISTS (
      SELECT 1 FROM usage_log ul
      WHERE ul.id = cf.history_id AND ul.user_id = cf.user_id
    )`;
    const rows = isAdmin
      ? db.prepare(`
          SELECT cf.*, u.username
          FROM cloud_files cf
          LEFT JOIN users u ON u.id = cf.user_id
          WHERE ${historyExists}
          ORDER BY cf.created_at DESC, cf.rowid DESC
          LIMIT 500
        `).all()
      : db.prepare(`
          SELECT cf.*, u.username
          FROM cloud_files cf
          LEFT JOIN users u ON u.id = cf.user_id
          WHERE cf.user_id = ? AND ${historyExists}
          ORDER BY cf.created_at DESC, cf.rowid DESC
          LIMIT 500
        `).all(req.user.id);

    const deleteRow = db.prepare('DELETE FROM cloud_files WHERE id = ?');
    const files = [];
    for (const row of rows) {
      const filePath = path.join(DOWNLOADS_DIR, path.basename(row.stored_name || ''));
      let stat = null;
      try { stat = fs.statSync(filePath); } catch { /* missing on disk */ }
      if (!stat || !stat.isFile()) {
        // File was removed by the cleanup scheduler or manually
        try { deleteRow.run(row.id); } catch {}
        continue;
      }
      row.file_size = stat.size;
      const item = formatCloudFileRow(row);
      if (isAdmin) {
        item.userId = row.user_id;
        item.username = row.username || null;
      }
      files.push(item);
    }

    return res.json({ files, total: files.length });
  } catch (err) {
    logger.error(`Cloud files list error: ${err.message}`);
    return res.status(500).json({ error: 'Failed to list cloud files' });
  }
});

// ================================================================
// PATCH /api/cloud/files/:id  — Rename a saved cloud file
// Body: { filename: string }
// ================================================================
cloudRouter.patch('/files/:id', authRequired, proxyAccessOnly, (req, res) => {
  const id = req.params.id;
  const rawName = req.body && req.body.filename;

  if (typeof rawName !== 'string' || !rawName.trim()) {
    return res.status(400).json({ error: 'filename is required' });
  }
  if (/[\\/]/.test(rawName)) {
    return res.status(400).json({ error: 'Filename must not contain path separators' });
  }
  const newName = sanitizeCloudFilename(rawName.trim());
  if (!newName) {
    return res.status(400).json({ error: 'Invalid filename' });
  }

  try {
    const db = getDb();
    const row = db.prepare('SELECT * FROM cloud_files WHERE id = ?').get(id);
    if (!row) {
      return res.status(404).json({ error: 'Cloud file not found' });
    }
    if (row.user_id !== req.user.id && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Access denied' });
    }

    db.prepare("UPDATE cloud_files SET filename = ?, updated_at = datetime('now') WHERE id = ?")
      .run(newName, id);

    // Keep the linked history entry in sync so the renamed file still matches
    // its history on Home (and does not affect other files with the old name).
    if (row.history_id) {
      db.prepare('UPDATE usage_log SET filename = ? WHERE id = ? AND user_id = ?')
        .run(newName, row.history_id, row.user_id);
    }

    // Keep the live in-memory session in sync (so the result card uses the new name)
    const session = state.cloudSessions.get(id);
    if (session) session.filename = newName;

    const updated = db.prepare(`
      SELECT cf.*, u.username
      FROM cloud_files cf
      LEFT JOIN users u ON u.id = cf.user_id
      WHERE cf.id = ?
    `).get(id);

    logStep('CLOUD', `Renamed: ${row.filename} → ${newName}`);
    return res.json({ success: true, file: formatCloudFileRow(updated) });
  } catch (err) {
    logger.error(`Cloud file rename error: ${err.message}`);
    return res.status(500).json({ error: 'Failed to rename cloud file' });
  }
});

// ================================================================
// DELETE /api/cloud/files/:id  — Delete a saved cloud file
// Removes the file from server disk + cloud_files row.
// ================================================================
cloudRouter.delete('/files/:id', authRequired, proxyAccessOnly, (req, res) => {
  const id = req.params.id;

  try {
    const db = getDb();
    const row = db.prepare('SELECT * FROM cloud_files WHERE id = ?').get(id);
    const session = state.cloudSessions.get(id);

    if (!row && !session) {
      return res.status(404).json({ error: 'Cloud file not found' });
    }

    const ownerId = row ? row.user_id : session.userId;
    if (ownerId !== req.user.id && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Access denied' });
    }

    // Stop an active download if one is still running for this id
    if (session) {
      if (session.process && !session.process.killed) {
        session.status = 'cancelled';
        session.process.kill('SIGTERM');
      }
      const queueIdx = state.downloadQueue.indexOf(id);
      if (queueIdx !== -1) state.downloadQueue.splice(queueIdx, 1);
    }

    const storedName = row
      ? path.basename(row.stored_name || '')
      : path.basename(session.storedName || session.filePath || session.filename || '');
    const filePath = storedName ? path.join(DOWNLOADS_DIR, storedName) : null;

    if (filePath) {
      try {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      } catch (err) {
        logger.error(`Failed to delete cloud file ${storedName}: ${err.message}`);
        return res.status(500).json({ error: 'Failed to delete file from server' });
      }
    }

    try { db.prepare('DELETE FROM cloud_files WHERE id = ?').run(id); } catch {}
    state.cloudSessions.delete(id);

    logStep('CLOUD', `✕ Deleted: ${row ? row.filename : storedName}`);
    return res.json({ success: true, id });
  } catch (err) {
    logger.error(`Cloud file delete error: ${err.message}`);
    return res.status(500).json({ error: 'Failed to delete cloud file' });
  }
});

// ================================================================
// GET /api/cloud/:id/file  — Serve completed cloud download file
// Auth: owner or admin only (Bearer / ?token= / ?ftoken= / API key)
// Works for live sessions AND persisted cloud_files rows (after restart).
// ================================================================
cloudRouter.get('/:id/file', cloudFileAuth, proxyAccessOnly, (req, res) => {
  const sessionId = req.params.id;
  const session = state.cloudSessions.get(sessionId);

  let filePath = null;
  let filename = null;

  if (session) {
    // Only owner or admin
    if (session.userId !== req.user.id && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Access denied' });
    }
    if (session.status !== 'complete') {
      return res.status(400).json({ error: 'Download is not complete yet', status: session.status });
    }
    filePath = session.filePath;
    filename = session.filename;
  } else {
    // Fall back to the persisted cloud_files row
    try {
      const db = getDb();
      const row = db.prepare('SELECT * FROM cloud_files WHERE id = ?').get(sessionId);
      if (!row) {
        return res.status(404).json({ error: 'File not found or expired' });
      }
      if (row.user_id !== req.user.id && req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Access denied' });
      }
      filePath = path.join(DOWNLOADS_DIR, path.basename(row.stored_name || ''));
      filename = row.filename;
    } catch (err) {
      logger.error(`Cloud file lookup error: ${err.message}`);
      return res.status(500).json({ error: 'Failed to load file' });
    }
  }

  // Check file exists
  if (!filePath || !fs.existsSync(filePath)) {
    // Remove a stale DB row so the list doesn't show a dead entry
    try { getDb().prepare('DELETE FROM cloud_files WHERE id = ?').run(sessionId); } catch {}
    return res.status(404).json({ error: 'File has been cleaned up. Please download again.' });
  }

  // Stream the file with proper headers.
  // Supports HTTP Range (seeking in the built-in player) and ?inline=1 for
  // whitelisted media extensions (served with a safe video/audio MIME type).
  const stat = fs.statSync(filePath);
  const media = getMediaType(filename);
  const inlineMedia = !!media && req.query.inline === '1';

  res.setHeader('Accept-Ranges', 'bytes');
  if (inlineMedia) {
    res.setHeader('Content-Type', media.mime);
    res.setHeader('Content-Disposition', buildInlineDisposition(filename));
  } else {
    const safeName = filename.replace(/[^\x20-\x7E]/g, '_');
    const encodedName = encodeURIComponent(filename).replace(/'/g, '%27');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"; filename*=UTF-8''${encodedName}`);
    res.setHeader('Content-Type', 'application/octet-stream');
  }

  // ── Range parsing (same rules as the proxy stream endpoint) ──
  const range = req.headers.range ? parseRangeHeader(req.headers.range, stat.size) : null;
  if (range && range.unsatisfiable) {
    res.status(416);
    res.setHeader('Content-Range', `bytes */${stat.size}`);
    return res.json({ error: 'Requested range not satisfiable' });
  }

  let streamOpts = {};
  if (range) {
    const start = range.start;
    const end = range.end !== null ? Math.min(range.end, stat.size - 1) : stat.size - 1;
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
    res.setHeader('Content-Length', String(end - start + 1));
    streamOpts = { start, end };
  } else {
    res.status(200);
    res.setHeader('Content-Length', stat.size.toString());
  }

  const stream = fs.createReadStream(filePath, streamOpts);
  stream.pipe(res);

  // Stop reading if the client disconnects (seek / close player)
  res.on('close', () => {
    if (!stream.destroyed) stream.destroy();
  });

  stream.on('error', (err) => {
    logger.error(`Cloud file serve error: ${err.message}`);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to serve file' });
    }
  });
});

module.exports = { proxyRouter, cloudRouter };
