/**
 * @module curlClient
 * @description HTTP client wrapping curl-impersonate binary via child_process.spawn.
 * Uses --impersonate chrome145 to bypass Cloudflare and bot detection.
 * Maintains session cookies through a single shared cookie file.
 *
 * NOTE: This is for PROVIDER operations (registration, premium, etc.)
 * DIFFERENT from src/shared/helpers.js curlImpersonate which uses execFile for quick requests.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { logger } = require('../../utils/logger');
const { resolveCookieFile } = require('../../shared/paths');
const {
  CURL_PATH,
  IMPERSONATE_TARGET,
  getProxyArgs,
  describeCurlError,
} = require('../../shared/curlBinary');

const BASE_URL = 'https://forum.mobilism.me';

/**
 * Browser-like headers sent with every request.
 * @type {Object.<string, string>}
 */
const BROWSER_HEADERS = {
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  'Accept-Encoding': 'gzip, deflate, br, zstd',
  'Origin': BASE_URL,
  'Referer': `${BASE_URL}/ucp.php?mode=register`,
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'same-origin',
  'Upgrade-Insecure-Requests': '1',
};

/**
 * Ensures the cookie file's parent directory exists.
 *
 * @param {string} cookiePath - Absolute or relative path to cookie file
 */
function ensureCookieDir(cookiePath) {
  const dir = path.dirname(path.resolve(cookiePath));
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
    logger.debug(`Created cookie directory: ${dir}`);
  }
}

/**
 * Returns the cookie file path from environment config.
 * Creates parent directory if needed.
 *
 * @returns {string} Cookie file path
 */
function getCookieFile() {
  const cookiePath = resolveCookieFile();
  ensureCookieDir(cookiePath);
  return cookiePath;
}

/**
 * Builds the common curl arguments including impersonation,
 * cookie handling, and browser headers.
 *
 * @returns {string[]} Array of curl argument strings
 */
function buildCommonArgs() {
  const cookieFile = getCookieFile();
  const args = [
    '--impersonate', IMPERSONATE_TARGET,
    ...getProxyArgs(),
    '--compressed',
    '--cookie', cookieFile,
    '--cookie-jar', cookieFile,
    '--location',
    '--max-time', '30',
    '--silent',
    '--show-error',
  ];

  for (const [key, value] of Object.entries(BROWSER_HEADERS)) {
    args.push('-H', `${key}: ${value}`);
  }

  return args;
}

/**
 * Executes the curl-impersonate binary as a child process.
 *
 * @param {string[]} args - Full argument array for the curl binary
 * @returns {Promise<string>} Response body (HTML)
 * @throws {Error} If process exits with non-zero code or spawn fails
 */
function executeCurl(args) {
  return new Promise((resolve, reject) => {
    const bin = CURL_PATH;
    logger.debug(`Executing: ${bin} [${args.length} args]`);

    const child = spawn(bin, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 35000,
      windowsHide: true,
    });

    const stdoutChunks = [];
    const stderrChunks = [];

    child.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk) => stderrChunks.push(chunk));

    child.on('error', (err) => {
      reject(new Error(`curl-impersonate spawn error: ${describeCurlError(err)}`));
    });

    child.on('close', (code) => {
      const body = Buffer.concat(stdoutChunks).toString('utf-8');
      const stderr = Buffer.concat(stderrChunks).toString('utf-8');

      if (stderr) {
        logger.warn(`curl stderr: ${stderr.substring(0, 500)}`);
      }

      if (code !== 0) {
        reject(new Error(`curl-impersonate exited with code ${code}. stderr: ${stderr.substring(0, 300)}`));
        return;
      }

      resolve(body);
    });
  });
}

/**
 * Performs a GET request using curl-impersonate.
 *
 * @param {string} url - Full URL to request
 * @returns {Promise<string>} Response body HTML
 * @throws {Error} If the request fails
 */
async function curlGet(url) {
  logger.debug(`GET ${url}`);
  const args = [...buildCommonArgs(), url];
  const body = await executeCurl(args);
  logger.debug(`GET response: ${body.length} bytes`);
  return body;
}

/**
 * Performs a POST request using curl-impersonate.
 *
 * @param {string} url - Full URL to POST to
 * @param {string} bodyString - URL-encoded form body string
 * @returns {Promise<string>} Response body HTML
 * @throws {Error} If the request fails
 */
async function curlPost(url, bodyString) {
  logger.debug(`POST ${url}`);
  logger.debug(`POST body (truncated): ${bodyString.substring(0, 200)}`);

  const args = [
    ...buildCommonArgs(),
    '-X', 'POST',
    '-H', 'Content-Type: application/x-www-form-urlencoded',
    '--data', bodyString,
    url,
  ];

  const body = await executeCurl(args);
  logger.debug(`POST response: ${body.length} bytes`);
  return body;
}

module.exports = { curlGet, curlPost };
