/**
 * @module curlBinary
 * @description Resolves the curl-impersonate executable for the current platform
 * and validates that it supports the configured `--impersonate` target.
 *
 * Resolution order (first match wins):
 *   1. CURLIMPERSONATE_PATH env var (absolute path, relative path, or bare command)
 *   2. bin/<platform>-<arch>/curl-impersonate(.exe)  (downloaded by scripts/setup-curl-impersonate.js)
 *   3. bin/curl-impersonate(.exe)
 *   4. ~/.cuimp/binaries/bin/curl-impersonate.exe   (Windows local dev convenience)
 *   5. curl-impersonate(.exe) from PATH
 *
 * The code always runs curl with `--impersonate <target>` (default chrome145).
 * The older curl-impersonate v0.6.x binaries (curl 8.1.1) do NOT support that
 * flag, so validation warns loudly instead of failing with a misleading
 * "Cloudflare blocked" error later.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

// NOTE: this module is imported by build-time scripts (postinstall) where the
// winston logger must NOT be loaded: logger.js creates file transports under
// LOG_DIR (e.g. /var/data/logs), and the persistent disk is only mounted at
// runtime on Render. Use console directly to keep the module dependency-free.
function warn(msg) {
  console.warn(`[curlBinary] ${msg}`);
}

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const IMPERSONATE_TARGET = (process.env.CURL_IMPERSONATE_TARGET || 'chrome145').trim() || 'chrome145';

/** @returns {string} */
function executableName() {
  return process.platform === 'win32' ? 'curl-impersonate.exe' : 'curl-impersonate';
}

/** @param {string} p */
function isExistingFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Make sure a bundled binary is executable on POSIX (git may check it out as 0644). */
function ensureExecutable(filePath) {
  if (process.platform === 'win32' || !path.isAbsolute(filePath)) return;
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
  } catch {
    try {
      fs.chmodSync(filePath, 0o755);
      warn(`chmod 755 ${filePath}`);
    } catch (err) {
      warn(`Cannot chmod ${filePath}: ${err.message}`);
    }
  }
}

/** Build the list of bundled binary locations for this platform. */
function listBundledCandidates() {
  const exe = executableName();
  const platformDir = `${process.platform}-${process.arch}`;
  const candidates = [
    path.join(PROJECT_ROOT, 'bin', platformDir, exe),
    path.join(PROJECT_ROOT, 'bin', platformDir, 'curl-impersonate'),
    path.join(PROJECT_ROOT, 'bin', exe),
  ];

  // Windows local dev: cuimp's binary cache
  if (process.platform === 'win32') {
    candidates.push(path.join(os.homedir(), '.cuimp', 'binaries', 'bin', 'curl-impersonate.exe'));
  }

  return [...new Set(candidates)];
}

/**
 * Resolve the curl-impersonate executable path.
 *
 * @returns {{ path: string, source: string }}
 */
function resolveCurlPath() {
  const envPath = (process.env.CURLIMPERSONATE_PATH || '').trim();

  if (envPath) {
    const candidates = [path.resolve(envPath), path.resolve(PROJECT_ROOT, envPath)];
    for (const candidate of candidates) {
      if (isExistingFile(candidate)) {
        ensureExecutable(candidate);
        return { path: candidate, source: 'CURLIMPERSONATE_PATH' };
      }
    }

    // A bare command name (e.g. "curl-impersonate") is resolved through PATH
    const isBareCommand = !envPath.includes('/') && !envPath.includes('\\');
    if (isBareCommand) {
      return { path: envPath, source: 'CURLIMPERSONATE_PATH (PATH)' };
    }

    warn(`CURLIMPERSONATE_PATH="${envPath}" does not exist — falling back to bundled binary`);
  }

  for (const candidate of listBundledCandidates()) {
    if (isExistingFile(candidate)) {
      ensureExecutable(candidate);
      return { path: candidate, source: 'bundled' };
    }
  }

  return { path: executableName(), source: 'PATH' };
}

const resolved = resolveCurlPath();
const CURL_PATH = resolved.path;
const CURL_SOURCE = resolved.source;

/**
 * Optional outbound proxy for curl-impersonate, e.g.:
 *   CURL_PROXY=http://user:pass@host:port
 *   CURL_PROXY=socks5h://user:pass@host:port
 *
 * Only the explicit CURL_PROXY variable is used so platform-injected
 * HTTP(S)_PROXY variables cannot silently change routing.
 *
 * @returns {string[]} curl arguments (empty when no proxy is configured)
 */
function getProxyArgs() {
  const proxy = (process.env.CURL_PROXY || '').trim();
  return proxy ? ['--proxy', proxy] : [];
}

/**
 * True when an error came from the OS failing to start the curl binary
 * (missing file, wrong architecture, missing execute permission).
 *
 * @param {Error & { code?: string }} err
 */
function isCurlSpawnError(err) {
  return !!err && (err.code === 'ENOENT' || err.code === 'EACCES' || err.code === 'ENOEXEC' || err.code === 'EPERM');
}

/**
 * Turn a raw child_process error into an actionable message that names the
 * resolved binary and how to fix it. Never echoes the curl command line,
 * because it can contain account credentials passed via `-d`.
 *
 * @param {Error & { code?: string, stderr?: string }} err
 * @param {string} [stderr]
 * @returns {string}
 */
function describeCurlError(err, stderr) {
  if (!err) return 'unknown error';
  if (isCurlSpawnError(err)) {
    return `${err.message} — curl-impersonate binary not found or not executable at "${CURL_PATH}" (source: ${CURL_SOURCE}). Run "npm run setup:curl" or set CURLIMPERSONATE_PATH.`;
  }
  const detail = String(stderr || err.stderr || '').trim().substring(0, 300);
  if (detail) return detail;
  if (err.code !== undefined && err.code !== null) {
    return `curl-impersonate exited with code ${err.code}`;
  }
  const message = String(err.message || 'unknown error');
  return message.length > 300 ? `${message.substring(0, 300)}…` : message;
}

let lastCheck = null;

/**
 * Result of the last validateCurlBinary() call.
 * @returns {{ path: string, source: string, target: string, ok: boolean|null, version: string|null, error: string|null }}
 */
function getCurlBinaryInfo() {
  if (lastCheck) return lastCheck;
  return {
    path: CURL_PATH,
    source: CURL_SOURCE,
    target: IMPERSONATE_TARGET,
    ok: null,
    version: null,
    error: null,
  };
}

/**
 * Verify the binary exists, runs, and supports `--impersonate <target>`.
 *
 * @param {{ timeout?: number, binaryPath?: string }} [options]
 * @returns {Promise<{ path: string, source: string, target: string, ok: boolean, version: string|null, error: string|null }>}
 */
function validateCurlBinary(options = {}) {
  const timeout = options.timeout || 10000;
  const binaryPath = options.binaryPath || CURL_PATH;

  return new Promise((resolve) => {
    execFile(
      binaryPath,
      ['--impersonate', IMPERSONATE_TARGET, '--version'],
      { timeout, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          const detail = (stderr || '').trim().substring(0, 300) || describeCurlError(err);
          const result = {
            path: binaryPath,
            source: options.binaryPath ? 'downloaded' : CURL_SOURCE,
            target: IMPERSONATE_TARGET,
            ok: false,
            version: null,
            error: detail,
          };
          if (!options.binaryPath) lastCheck = result;
          return resolve(result);
        }

        const version = (stdout || '').split(/\r?\n/)[0].trim();
        const result = {
          path: binaryPath,
          source: options.binaryPath ? 'downloaded' : CURL_SOURCE,
          target: IMPERSONATE_TARGET,
          ok: true,
          version,
          error: null,
        };
        if (!options.binaryPath) lastCheck = result;
        resolve(result);
      }
    );
  });
}

module.exports = {
  PROJECT_ROOT,
  CURL_PATH,
  CURL_SOURCE,
  IMPERSONATE_TARGET,
  executableName,
  getProxyArgs,
  isCurlSpawnError,
  describeCurlError,
  resolveCurlPath,
  validateCurlBinary,
  getCurlBinaryInfo,
};
