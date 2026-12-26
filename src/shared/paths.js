/**
 * @module paths
 * @description Centralised resolution of persistent paths.
 *
 * Paths are resolved against the project root, NOT process.cwd(), so running
 * the server from another directory (IDE task, `node path/to/server.js`, a
 * service manager, etc.) still opens the same database and storage folders.
 * A relative DB_PATH from the environment is also anchored at the project root.
 */

const fs = require('fs');
const path = require('path');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

/**
 * Resolve a path against the project root when it is relative.
 * @param {string} input
 * @returns {string}
 */
function resolveFromRoot(input) {
  return path.isAbsolute(input)
    ? path.normalize(input)
    : path.resolve(PROJECT_ROOT, input);
}

/**
 * Resolve the SQLite database file.
 *
 * Order:
 *  1. Explicit DB_PATH (absolute, or relative to the project root).
 *  2. On Render, /var/data/rapiddl.db when the persistent disk is mounted
 *     (prevents silently writing to the ephemeral checkout if DB_PATH is missing).
 *  3. <project root>/data/rapiddl.db.
 *
 * @returns {string}
 */
function resolveDbPath() {
  if (process.env.DB_PATH && String(process.env.DB_PATH).trim()) {
    return resolveFromRoot(String(process.env.DB_PATH).trim());
  }
  if (process.env.RENDER && fs.existsSync('/var/data')) {
    return '/var/data/rapiddl.db';
  }
  return path.join(PROJECT_ROOT, 'data', 'rapiddl.db');
}

const DOWNLOAD_DIR = resolveFromRoot(process.env.DOWNLOAD_DIR || 'downloads');
const LOG_DIR = resolveFromRoot(process.env.LOG_DIR || 'logs');
const COOKIE_DIR = resolveFromRoot('cookies');

/**
 * Resolve a cookie file path under the project's cookies directory.
 * Relative COOKIE_FILE values are anchored at the project root (not cwd),
 * so provider sessions are reused regardless of where the server was started.
 * @param {string} [name='provider_session.txt']
 * @returns {string}
 */
function resolveCookieFile(name = 'provider_session.txt') {
  if (process.env.COOKIE_FILE && String(process.env.COOKIE_FILE).trim()) {
    return resolveFromRoot(String(process.env.COOKIE_FILE).trim());
  }
  return path.join(COOKIE_DIR, name);
}

/**
 * File used to keep the auto-generated development JWT secret stable
 * between restarts (development only; production must set JWT_SECRET).
 * @returns {string}
 */
function resolveJwtSecretFile() {
  return resolveFromRoot(process.env.JWT_SECRET_FILE || 'data/.jwt-secret');
}

module.exports = {
  PROJECT_ROOT,
  resolveFromRoot,
  resolveDbPath,
  resolveCookieFile,
  resolveJwtSecretFile,
  DOWNLOAD_DIR,
  LOG_DIR,
  COOKIE_DIR,
};
