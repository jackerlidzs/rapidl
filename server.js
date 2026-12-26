/**
 * RapidDL v2.0 — Production Server
 * Entry point: middleware setup, route mounting, startup sequence.
 */

const path = require('path');
// Load .env from the project root so configuration is the same regardless of
// the directory the server was started from.
require('dotenv').config({ path: path.join(__dirname, '.env') });
const express = require('express');
const fs = require('fs');
const cookieParser = require('cookie-parser');

// ─── Core Modules ─────────────────────────────
const { initDatabase, getDb, getDbPath, closeDb } = require('./src/db/database');
const { logger, logStep } = require('./src/utils/logger');
const { initScheduler } = require('./src/utils/scheduler');
const { startupCleanup } = require('./src/utils/scheduler');
const { isTurnstileEnabled } = require('./src/utils/turnstile');
const { DOWNLOAD_DIR: DOWNLOADS_DIR, COOKIE_DIR, LOG_DIR } = require('./src/shared/paths');

const app = express();
const PORT = process.env.PORT || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// ─── Ensure directories exist ─────────────────
[DOWNLOADS_DIR, COOKIE_DIR, LOG_DIR].forEach(dir => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

// ─── Security Middleware ──────────────────────
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');

// Helmet — security headers with restrictive CSP
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", "https://challenges.cloudflare.com"],
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      imgSrc: ["'self'", "data:", "blob:"],
      mediaSrc: ["'self'", "blob:"],
      connectSrc: ["'self'"],
      frameSrc: ["https://challenges.cloudflare.com"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
    },
  },
  crossOriginEmbedderPolicy: false,
}));

// CORS — restrict in production, permissive in development
const corsOrigin = process.env.CORS_ORIGIN;
app.use(cors({
  origin: corsOrigin
    ? corsOrigin.split(',').map(o => o.trim())   // Explicit whitelist from .env
    : IS_PROD
      ? false                                     // Production: same-origin only
      : true,                                     // Development: allow all origins
  credentials: true,                              // allow cookies (refresh token)
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key', 'X-Fingerprint'],
}));

// Rate limits: relaxed in dev, strict in production

// Global rate limit: 100 req/15min (prod) or 1000 req/15min (dev)
// Mounted at /api/, so req.path is relative to that prefix (e.g. "/cloud/:id/file").
// Media streaming is exempt: a video player fires one Range request per
// seek/chunk and would exhaust the 100 req/15min budget within seconds,
// stalling playback with 429s. The cloud file route still requires a signed
// file token or a valid login and only serves stored bytes.
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: IS_PROD ? 100 : 1000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later' },
  skip: (req) =>
    req.path === '/health' ||
    req.path.startsWith('/payment/webhook') ||
    ((req.method === 'GET' || req.method === 'HEAD') && /^\/cloud\/[^/]+\/file$/.test(req.path)),
});
app.use('/api/', globalLimiter);

// Auth rate limit: 10 req/15min (prod) or 200 req/15min (dev)
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: IS_PROD ? 10 : 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts, please try again later' },
});
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);
app.use('/api/auth/forgot-password', authLimiter);
app.use('/api/auth/reset-password', authLimiter);
app.use('/api/auth/resend-verification', authLimiter);

// Links generate rate limit: 20 req/15min (prod) or 200 req/15min (dev)
const genLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: IS_PROD ? 20 : 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many link generation requests, please try again later' },
});
app.use('/api/links/generate', genLimiter);

// ─── Body Parsing & Cookies ──────────────────
app.use(express.json({ limit: '16kb' }));
app.use(express.urlencoded({ limit: '16kb', extended: true }));
app.use(cookieParser());

// Static files: always revalidate (ETag → 304 when unchanged).
// A long max-age here meant a deploy could stay invisible in the browser for
// up to a day (old app.js without new UI), so public assets use no-cache too.
const staticOpts = {
  etag: true,
  setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache'),
};
app.use(express.static(path.join(__dirname, 'public'), staticOpts));
// Admin dashboard must always revalidate so a deploy never mixes new HTML
// with a stale cached admin.js (e.g. a new button whose handler is missing).
const adminStaticOpts = {
  etag: true,
  setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache'),
};
app.use('/admin', express.static(path.join(__dirname, 'admin'), adminStaticOpts));
// NOTE: /downloads is NOT served statically — cloud files are served
// through authenticated route GET /api/cloud/:id/file

// ─── Maintenance Mode Middleware ──────────────
app.use((req, res, next) => {
  // Always allow: health check, admin routes, static files, login/refresh only
  if (req.path === '/health' || req.path.startsWith('/api/admin')) return next();
  if (req.path === '/api/auth/login' || req.path === '/api/auth/refresh') return next();
  if (!req.path.startsWith('/api/')) return next(); // static files pass through

  try {
    const db = getDb();
    const row = db.prepare("SELECT value FROM settings WHERE key = 'maintenance_mode'").get();
    if (row && row.value === '1') {
      // Allow admin users through (check JWT)
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        try {
          const { verifyAccessToken } = require('./src/auth/jwt');
          const decoded = verifyAccessToken(authHeader.slice(7));
          if (decoded.role === 'admin') return next();
        } catch {}
      }
      const msgRow = db.prepare("SELECT value FROM settings WHERE key = 'maintenance_message'").get();
      return res.status(503).json({
        error: 'maintenance',
        message: msgRow?.value || 'Site is under maintenance. Please check back later.',
      });
    }
  } catch {}
  next();
});

// Request logging (minimal)
app.use((req, res, next) => {
  if (!req.path.startsWith('/api/')) return next();
  const start = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - start;
    if (ms > 1000 || res.statusCode >= 400) {
      logger.info(`${req.method} ${req.path} → ${res.statusCode} (${ms}ms)`);
    }
  });
  next();
});

// ─── Health Check (public: minimal info only) ──
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ─── Route Mounting ───────────────────────────
// Phase 2: Auth System
app.use('/api/auth', require('./src/auth/authRoutes'));

// Phase 4: Provider System
app.use('/api/provider', require('./src/routes/provider'));

// Phase 5: Links API + User
app.use('/api/links', require('./src/routes/links'));
app.use('/api/user', require('./src/routes/user'));

// Phase 6: Admin API
app.use('/api/admin', require('./src/routes/admin'));

// Phase 7: Downloads (proxy stream + cloud download)
const { proxyRouter, cloudRouter } = require('./src/routes/downloads');
app.use('/dl', proxyRouter);
app.use('/api/cloud', cloudRouter);

// Phase 8.5: Payment & Credits
app.use('/api/payment', require('./src/routes/payment'));
app.use('/api/credits', require('./src/routes/credits'));

// Public config endpoint (no auth needed — returns Turnstile key, etc.)
app.get('/api/config/public', (req, res) => {
  res.json({
    turnstile_enabled: isTurnstileEnabled(),
    turnstile_site_key: process.env.TURNSTILE_SITE_KEY || null,
    supported_hosts: ['rapidgator.net', 'rg.to'],
  });
});

// ─── 404 Handler ──────────────────────────────
app.use((req, res) => {
  // SPA fallback: serve index.html for non-API, non-file requests
  if (!req.path.startsWith('/api/') && !path.extname(req.path)) {
    return res.sendFile(path.join(__dirname, 'public', 'index.html'));
  }
  res.status(404).json({ error: 'Not found' });
});

// ─── Global Error Handler ─────────────────────
app.use((err, req, res, _next) => {
  logger.error(`Unhandled error: ${err.message}`, { stack: err.stack });
  res.status(500).json({ error: 'Internal server error' });
});

// ─── Startup Sequence ─────────────────────────
async function startup() {
  try {
    // 1. Initialize database
    logStep('STARTUP', 'Initializing database...');
    const db = initDatabase();
    const dbFile = getDbPath();
    logStep('STARTUP', `✓ Database ready: ${dbFile}`);
    if (process.env.RENDER && !dbFile.startsWith('/var/data')) {
      logger.warn(`Database is outside Render persistent disk (/var/data): ${dbFile} — data will be lost on deploy/restart. Set DB_PATH=/var/data/rapiddl.db and attach the disk.`);
    }

    // 2. Initialize scheduler
    logStep('STARTUP', 'Initializing scheduler...');
    initScheduler(db);

    // 2.5. Validate curl-impersonate binary (required for Mobilism + downloads)
    logStep('STARTUP', 'Checking curl-impersonate...');
    try {
      const { validateCurlBinary } = require('./src/shared/curlBinary');
      const curlInfo = await validateCurlBinary();
      if (curlInfo.ok) {
        logStep('STARTUP', `✓ curl-impersonate: ${curlInfo.version}`);
        logStep('STARTUP', `  binary: ${curlInfo.path} (${curlInfo.source})`);
      } else {
        logger.error(`✕ curl-impersonate is NOT usable: ${curlInfo.error}`);
        logger.error(`  binary: ${curlInfo.path} (source: ${curlInfo.source})`);
        logger.error(`  Fix: run "npm run setup:curl" or set CURLIMPERSONATE_PATH to a curl-impersonate binary that supports --impersonate ${curlInfo.target}`);
      }
    } catch (err) {
      logger.error(`✕ curl-impersonate check failed: ${err.message}`);
    }

    // 3. Provider pool — manual check via admin dashboard

    // 4. Startup cleanup — delete old cloud download files
    logStep('STARTUP', 'Running download cleanup...');
    startupCleanup();

    // 5. Start HTTP server
    app.listen(PORT, () => {
      logStep('STARTUP', '───────────────────────────────────');
      logStep('STARTUP', `✓ RapidDL v2.0 running on http://localhost:${PORT}`);
      logStep('STARTUP', `  Health: http://localhost:${PORT}/health`);
      logStep('STARTUP', `  Admin:  http://localhost:${PORT}/admin`);
      logStep('STARTUP', '───────────────────────────────────');
    });
  } catch (err) {
    logger.error(`Startup failed: ${err.message}`, { stack: err.stack });
    process.exit(1);
  }
}

// ─── Graceful Shutdown ────────────────────────
function shutdown(signal) {
  logStep('SHUTDOWN', `${signal} received, shutting down...`);
  closeDb(); // checkpoints WAL before closing
  logStep('SHUTDOWN', '✓ Database closed (WAL checkpointed)');
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// ─── Start ────────────────────────────────────
startup();
