#!/usr/bin/env node
/**
 * @module scripts/setup-curl-impersonate
 * @description Downloads the curl-impersonate binary for the current platform
 * into bin/<platform>-<arch>/curl-impersonate(.exe).
 *
 * Why: production (e.g. Render, Linux) has no ~/.cuimp cache and the old
 * curl-impersonate v0.6.x binaries bundled in earlier commits do not support
 * `--impersonate chrome145`. Without a compatible binary every Mobilism call
 * fails with a misleading "Cloudflare blocked" / "Mobilism auth failed" error.
 *
 * The script is idempotent and runs automatically on `npm install` / `npm ci`
 * through the "postinstall" script. It:
 *   1. Validates the binary that curlBinary.js would currently resolve. If it
 *      already supports `--impersonate <target>`, nothing is downloaded.
 *   2. Otherwise downloads the pinned lexiforest/curl-impersonate release for
 *      this platform, extracts it with the system `tar`, installs it under
 *      bin/<platform>-<arch>/, and validates it.
 *
 * Environment variables:
 *   CURL_SETUP_SKIP=1         skip everything
 *   CURL_SETUP_OPTIONAL=1     exit 0 even if the download fails
 *   CURL_IMPERSONATE_VERSION  release tag to download (default v2.5.0)
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { execFileSync } = require('child_process');

const {
  PROJECT_ROOT,
  CURL_PATH,
  IMPERSONATE_TARGET,
  executableName,
  validateCurlBinary,
} = require('../src/shared/curlBinary');

const RELEASE_VERSION = (process.env.CURL_IMPERSONATE_VERSION || 'v2.5.0').trim();
const RELEASE_BASE = `https://github.com/lexiforest/curl-impersonate/releases/download/${RELEASE_VERSION}`;

/** Platform/arch → release asset suffix. */
const ASSETS = {
  'linux-x64': 'x86_64-linux-gnu',
  'linux-arm64': 'aarch64-linux-gnu',
  'darwin-x64': 'x86_64-macos',
  'darwin-arm64': 'arm64-macos',
  'win32-x64': 'x86_64-win32',
  'win32-arm64': 'arm64-win32',
};

function log(msg) {
  console.log(`[setup-curl] ${msg}`);
}

function fail(msg) {
  console.error(`[setup-curl] ✕ ${msg}`);
  if (process.env.CURL_SETUP_OPTIONAL === '1') {
    console.error('[setup-curl] CURL_SETUP_OPTIONAL=1 → continuing without a validated binary');
    process.exit(0);
  }
  process.exit(1);
}

function platformKey() {
  return `${process.platform}-${process.arch}`;
}

function destinationPath() {
  return path.join(PROJECT_ROOT, 'bin', platformKey(), executableName());
}

/**
 * Download a URL following redirects into a file.
 * @param {string} url
 * @param {string} dest
 * @param {number} [redirectsLeft]
 * @returns {Promise<void>}
 */
function download(url, dest, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'rapidl-setup-curl-impersonate' } }, (res) => {
      const { statusCode, headers } = res;

      if (statusCode >= 300 && statusCode < 400 && headers.location) {
        res.resume();
        if (redirectsLeft <= 0) return reject(new Error('Too many redirects'));
        const next = new URL(headers.location, url).toString();
        return download(next, dest, redirectsLeft - 1).then(resolve, reject);
      }

      if (statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${statusCode} while downloading ${url}`));
      }

      const out = fs.createWriteStream(dest);
      out.on('error', reject);
      res.on('error', reject);
      out.on('finish', () => out.close(() => resolve()));
      res.pipe(out);
    });

    req.setTimeout(120000, () => {
      req.destroy(new Error(`Timed out downloading ${url}`));
    });
    req.on('error', reject);
  });
}

async function main() {
  if (process.env.CURL_SETUP_SKIP === '1') {
    log('CURL_SETUP_SKIP=1 → skipped');
    return;
  }

  // 1. Is a usable binary already available (env var, bundled or ~/.cuimp)?
  if (process.env.CURL_SETUP_FORCE !== '1') {
    const existing = await validateCurlBinary();
    if (existing.ok) {
      log(`✓ ${existing.version || 'curl-impersonate'} at ${existing.path}`);
      log(`✓ supports --impersonate ${IMPERSONATE_TARGET} — nothing to download`);
      return;
    }

    if (existing.version === null && existing.error && !/ENOENT|EACCES|ENOEXEC/.test(existing.error)) {
      // The binary exists but is incompatible (e.g. old v0.6.x without --impersonate chrome145).
      log(`Existing binary at ${existing.path} is not usable: ${existing.error}`);
    }

    if ((process.env.CURLIMPERSONATE_PATH || '').trim()) {
      log(`Note: CURLIMPERSONATE_PATH="${process.env.CURLIMPERSONATE_PATH}" did not pass validation but takes precedence at runtime. Fix or unset it.`);
    }
  } else {
    log('CURL_SETUP_FORCE=1 → downloading even if an existing binary works');
  }

  const key = platformKey();
  const assetArch = ASSETS[key];
  if (!assetArch) {
    fail(`Unsupported platform "${key}". Supported: ${Object.keys(ASSETS).join(', ')}. Set CURLIMPERSONATE_PATH manually.`);
  }

  const assetName = `curl-impersonate-${RELEASE_VERSION}.${assetArch}.tar.gz`;
  const url = `${RELEASE_BASE}/${assetName}`;
  const dest = destinationPath();

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rapidl-curl-'));
  const archivePath = path.join(workDir, assetName);
  const extractDir = path.join(workDir, 'extract');
  fs.mkdirSync(extractDir, { recursive: true });

  try {
    log(`Downloading ${assetName} …`);
    log(`  from ${url}`);
    await download(url, archivePath);

    const stat = fs.statSync(archivePath);
    if (!stat.size) throw new Error('Downloaded archive is empty');
    log(`Downloaded ${(stat.size / 1024 / 1024).toFixed(2)} MB`);

    log('Extracting …');
    try {
      execFileSync('tar', ['-xzf', archivePath, '-C', extractDir], { stdio: 'pipe' });
    } catch (err) {
      throw new Error(`tar extraction failed: ${(err.stderr || err.message).toString().trim().substring(0, 300)}`);
    }

    // The archive contains the binary plus curl_chrome* wrapper scripts.
    const possibleNames = ['curl-impersonate.exe', 'curl-impersonate'];
    let extracted = null;
    for (const name of possibleNames) {
      const p = path.join(extractDir, name);
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        extracted = p;
        break;
      }
    }
    if (!extracted) {
      const entries = fs.readdirSync(extractDir).join(', ');
      throw new Error(`curl-impersonate binary not found in archive. Entries: ${entries.substring(0, 300)}`);
    }

    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (fs.existsSync(dest)) fs.rmSync(dest, { force: true });
    fs.copyFileSync(extracted, dest);

    if (process.platform !== 'win32') {
      fs.chmodSync(dest, 0o755);
    }

    log(`Installed: ${dest}`);

    // 2. Validate the freshly installed binary.
    const check = await validateCurlBinary({ binaryPath: dest });
    if (!check.ok) {
      try { fs.rmSync(dest, { force: true }); } catch {}
      throw new Error(`Downloaded binary failed validation: ${check.error}`);
    }

    log(`✓ ${check.version}`);
    log(`✓ supports --impersonate ${IMPERSONATE_TARGET}`);
    log('Done.');
  } catch (err) {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}
    fail(err.message);
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}
  }
}

main().catch((err) => fail(err.message));
