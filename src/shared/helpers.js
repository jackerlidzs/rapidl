/**
 * @module helpers
 * @description Shared helper functions extracted from server.js.
 * curlImpersonate here uses execFile (for quick requests).
 * DIFFERENT from provider/http/curlClient.js which uses spawn + cookie-jar.
 */

const { execFile } = require('child_process');
const cheerio = require('cheerio');
const state = require('./state');
const {
  CURL_PATH,
  IMPERSONATE_TARGET,
  getProxyArgs,
  describeCurlError,
} = require('./curlBinary');

const SUPPORTED_HOSTS = (process.env.SUPPORTED_HOSTS || 'rapidgator.net,rg.to')
  .split(',').map(h => h.trim().toLowerCase());

/**
 * Format bytes to human-readable string
 */
function formatBytesServer(bytes) {
  if (!bytes) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return (bytes / Math.pow(1024, i)).toFixed(2) + ' ' + u[i];
}

/**
 * Execute curl-impersonate with the configured impersonation target (chrome145 by default)
 * @param {string[]} args - curl arguments
 * @param {{ timeout?: number }} [options] - Optional execFile timeout in milliseconds
 * @returns {Promise<{stdout: string, stderr: string, exitCode: number|null, signal: string|null, timedOut: boolean, error: string|null}>}
 */
function curlImpersonate(args, options = {}) {
  const timeout = Number(options.timeout) > 0 ? Number(options.timeout) : 120000;

  return new Promise((resolve, reject) => {
    execFile(
      CURL_PATH,
      ['--impersonate', IMPERSONATE_TARGET, '--compressed', ...getProxyArgs(), ...args],
      {
        maxBuffer: 50 * 1024 * 1024,
        timeout,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (err && !stdout) {
          err.message = describeCurlError(err, stderr);
          return reject(err);
        }

        // Resolve even when curl exited with an error but produced partial
        // output, so callers can tell a truncated page from a complete one and
        // retry instead of treating it as a valid response.
        const exitCode = err
          ? (typeof err.code === 'number' ? err.code : null)
          : 0;
        const timedOut = !!err && (
          err.killed === true ||
          err.code === 28 ||
          err.code === 'ETIMEDOUT' ||
          err.signal === 'SIGTERM'
        );
        const error = err
          ? (timedOut
              ? `curl-impersonate timed out after ${Math.round(timeout / 1000)}s`
              : describeCurlError(err, stderr))
          : null;

        resolve({
          stdout,
          stderr,
          exitCode,
          signal: err ? (err.signal || null) : null,
          timedOut,
          error,
        });
      }
    );
  });
}

/**
 * Strings that only appear on an actual Cloudflare challenge/block page.
 * Keep this list narrow: normal pages behind Cloudflare include a JSD script
 * referencing `/cdn-cgi/challenge-platform/scripts/jsd/main.js` and
 * `window.__CF$cv$params`, so those (and a bare mention of "cloudflare") must
 * NOT be treated as a blocked request.
 */
const CLOUDFLARE_CHALLENGE_MARKERS = [
  'just a moment',
  '_cf_chl_opt',
  'cf-browser-verification',
  'attention required! | cloudflare',
  'enable javascript and cookies to continue',
  'checking if the site connection is secure',
  'error 1020',
];

/**
 * Detect an actual Cloudflare challenge/block page.
 *
 * @param {string} html
 * @returns {boolean}
 */
function isCloudflareChallenge(html) {
  return !!getCloudflareChallengeInfo(html);
}

/**
 * Like isCloudflareChallenge() but returns what matched, for diagnostics.
 *
 * @param {string} html
 * @returns {{ marker: string, title: string } | null}
 */
function getCloudflareChallengeInfo(html) {
  if (!html) return null;
  const lower = html.toLowerCase();
  for (const marker of CLOUDFLARE_CHALLENGE_MARKERS) {
    if (lower.includes(marker)) {
      const titleMatch = html.match(/<title[^>]*>([^<]*)<\/title>/i);
      return {
        marker,
        title: (titleMatch ? titleMatch[1] : '').trim().substring(0, 100),
      };
    }
  }
  if (lower.includes('<title>access denied') && lower.includes('cloudflare')) {
    const titleMatch = html.match(/<title[^>]*>([^<]*)<\/title>/i);
    return {
      marker: '<title>access denied + cloudflare',
      title: (titleMatch ? titleMatch[1] : '').trim().substring(0, 100),
    };
  }
  return null;
}

/**
 * Build cf_clearance cookie string from shared state
 */
function buildCookieString() {
  const cf = state.getCfClearance();
  return cf ? `cf_clearance=${cf}` : '';
}

/**
 * Extract filename and file size from Rapidgator/Mobilism HTML
 */
function extractFileInfo(html) {
  let filename = null;
  let size = null;

  // Pattern 1: "File XXX, Size 4.50 GB..."
  const fileInfoMatch = html.match(/File\s+(.+?),\s*Size\s+([\d.]+\s*[KMGT]?B)/i);
  if (fileInfoMatch) {
    filename = fileInfoMatch[1].trim();
    size = fileInfoMatch[2].trim();
  }

  // Pattern 2: Extract from download attribute value
  if (!filename) {
    const dlMatch = html.match(/download="[^"]*\/([^"]+)"/i);
    if (dlMatch) filename = dlMatch[1];
  }

  // Pattern 3: Extract from <a> text content
  if (!filename) {
    const $ = cheerio.load(html);
    const aText = $('a[download]').text().trim();
    if (aText) filename = aText;
  }

  // Pattern 4: Extract from download link href URL path (Korean/Unicode filenames)
  if (!filename || !filename.match(/\.\w{2,5}$/)) {
    const $ = cheerio.load(html);
    $('a[download], a[href*="mblservices.org"]').each((_, el) => {
      if (filename && filename.match(/\.\w{2,5}$/)) return;
      const href = $(el).attr('href');
      if (href) {
        try {
          const urlPath = new URL(href).pathname.split('/').pop();
          if (urlPath) {
            const decoded = decodeURIComponent(urlPath);
            if (decoded.match(/\.\w{2,5}$/)) {
              filename = decoded;
            }
          }
        } catch {}
      }
    });
  }

  if (filename) {
    filename = filename.replace(/^["'\s]+|["'\s]+$/g, '');
  }

  return { filename, size };
}

/**
 * Extract download links from HTML using multiple strategies
 */
function extractDownloadLink(html) {
  const $ = cheerio.load(html);

  // Strategy 1: <a> with download attribute
  const downloadLinks = [];
  $('a[download]').each((_, el) => {
    const href = $(el).attr('href') || $(el).attr('download');
    if (href && href.startsWith('http')) downloadLinks.push(href);
  });

  // Strategy 2: Direct download links in anchors
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    if (href && !downloadLinks.includes(href) && (
      href.includes('mblservices.org') ||
      href.includes('download') ||
      href.match(/https?:\/\/.*\.(rar|zip|7z|apk|exe|dmg|iso|tar|gz|pdf|epub|mobi)/i)
    )) {
      downloadLinks.push(href);
    }
  });

  // Strategy 3: Meta refresh redirect
  let metaUrl = null;
  $('meta[http-equiv="refresh"]').each((_, el) => {
    const content = $(el).attr('content');
    if (content) {
      const urlMatch = content.match(/url=(.+)/i);
      if (urlMatch) metaUrl = urlMatch[1].trim();
    }
  });
  if (!metaUrl) {
    const metaMatch = html.match(/meta\s+http-equiv="refresh"\s+content="[^"]*URL=([^"]+)"/i);
    if (metaMatch) metaUrl = metaMatch[1].trim();
  }

  // Strategy 4: JavaScript URLs
  const scripts = [];
  $('script').each((_, el) => {
    const text = $(el).html();
    if (text) scripts.push(text);
  });

  const scriptUrls = [];
  const urlPattern = /https?:\/\/[^\s'"<>]+/g;
  scripts.forEach(s => {
    const matches = s.match(urlPattern);
    if (matches) {
      matches.forEach(url => {
        if (url.includes('mblservices.org') ||
          url.match(/\.(rar|zip|7z|apk|exe|dmg|iso|tar|gz|pdf|epub|mobi)/i)) {
          scriptUrls.push(url);
        }
      });
    }
  });

  // Strategy 5: location.href redirects
  const locationRedirects = [];
  scripts.forEach(s => {
    const locMatches = s.match(/(?:window\.)?location(?:\.href)?\s*=\s*['"](https?:\/\/[^'"]+)['"]/g);
    if (locMatches) {
      locMatches.forEach(m => {
        const urlMatch = m.match(/['"](https?:\/\/[^'"]+)['"]/);
        if (urlMatch) locationRedirects.push(urlMatch[1]);
      });
    }
  });

  // Strategy 6: iframe src
  const iframeSrcs = [];
  $('iframe[src]').each((_, el) => {
    const src = $(el).attr('src');
    if (src) iframeSrcs.push(src);
  });

  // Combine all candidate links (in priority order)
  const allCandidates = [
    ...downloadLinks,
    metaUrl,
    ...locationRedirects,
    ...scriptUrls,
    ...iframeSrcs,
  ].filter(Boolean);

  // Filter out forum/help links that are NOT actual downloads
  const forumPatterns = [
    'forum.mobilism.org/viewtopic',
    'forum.mobilism.me/viewtopic',
    'mblservices.org/amember/login',
    'mblservices.org/amember/signup',
  ];
  const validLinks = allCandidates.filter(url =>
    !forumPatterns.some(p => url.includes(p))
  );

  const bestGuess = (validLinks[0] || null)?.replace(/["'\s]+$/g, '') || null;

  return {
    downloadLinks,
    scriptUrls,
    metaUrl,
    iframeSrcs,
    locationRedirects,
    bestGuess,
  };
}

/**
 * Check if a Rapidgator link is valid (alive, not deleted/DMCA)
 */
async function checkRapidgatorLink(url) {
  try {
    const { stdout } = await curlImpersonate([
      '-s', '-L',
      '--connect-timeout', '10',
      '--max-time', '15',
      '-w', '\n%{http_code}',
      url,
    ]);

    const lines = stdout.trim().split('\n');
    const httpCode = parseInt(lines[lines.length - 1], 10) || 0;
    const html = lines.slice(0, -1).join('\n');
    const htmlLower = html.toLowerCase();

    if (httpCode === 404) return { valid: false, reason: 'Page not found (404)', httpCode };
    if (httpCode === 403) return { valid: false, reason: 'Access denied (403)', httpCode };
    if (httpCode >= 500) return { valid: false, reason: `Server error (${httpCode})`, httpCode };

    // File deleted
    if (htmlLower.includes('file not found') ||
      htmlLower.includes('this file has been deleted') ||
      htmlLower.includes('file was deleted') ||
      htmlLower.includes('file has been removed') ||
      htmlLower.includes('file is no longer available')) {
      return { valid: false, reason: 'File has been deleted', httpCode };
    }

    // Invalid link
    if (htmlLower.includes('wrong link') ||
      htmlLower.includes('invalid link') ||
      htmlLower.includes('link is invalid')) {
      return { valid: false, reason: 'Invalid or expired link', httpCode };
    }

    // DMCA
    if (htmlLower.includes('dmca') ||
      htmlLower.includes('copyright complaint') ||
      htmlLower.includes('has been blocked')) {
      return { valid: false, reason: 'File removed (DMCA/Copyright)', httpCode };
    }

    // Generic not found
    if (htmlLower.includes('page not found') ||
      htmlLower.includes('error 404')) {
      return { valid: false, reason: 'Page not found', httpCode };
    }

    const fileInfo = extractFileInfo(html);
    return { valid: true, httpCode, filename: fileInfo.filename, size: fileInfo.size };
  } catch (err) {
    return { valid: false, reason: `Cannot reach server: ${err.message}`, httpCode: 0 };
  }
}

/**
 * Check if a hostname is in the supported hosts list
 */
function isSupportedHost(hostname) {
  return SUPPORTED_HOSTS.some(h => hostname === h || hostname.endsWith('.' + h));
}

module.exports = {
  formatBytesServer,
  curlImpersonate,
  buildCookieString,
  isCloudflareChallenge,
  getCloudflareChallengeInfo,
  CLOUDFLARE_CHALLENGE_MARKERS,
  extractFileInfo,
  extractDownloadLink,
  checkRapidgatorLink,
  isSupportedHost,
  SUPPORTED_HOSTS,
  CURL_PATH,
};
