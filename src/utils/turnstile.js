/**
 * @module turnstile
 * @description Cloudflare Turnstile server-side verification.
 *
 * If TURNSTILE_SECRET_KEY is not set, verification is skipped (always passes).
 * No external dependency — uses native https module.
 */

const https = require('https');
const { logStep } = require('./logger');

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const SECRET_KEY = process.env.TURNSTILE_SECRET_KEY || '';

/**
 * Check if Turnstile is enabled (secret key configured).
 * @returns {boolean}
 */
function isTurnstileEnabled() {
  return SECRET_KEY.length > 0;
}

/**
 * Verify a Turnstile token with Cloudflare.
 *
 * @param {string} token - Turnstile response token from client
 * @param {string} [remoteIp] - Client IP (optional, for extra validation)
 * @returns {Promise<{ success: boolean, error?: string }>}
 */
async function verifyTurnstile(token, remoteIp) {
  // If not configured, skip verification
  if (!isTurnstileEnabled()) {
    return { success: true };
  }

  if (!token || typeof token !== 'string') {
    return { success: false, error: 'Missing Turnstile token' };
  }

  try {
    const body = JSON.stringify({
      secret: SECRET_KEY,
      response: token,
      remoteip: remoteIp || undefined,
    });

    const result = await new Promise((resolve, reject) => {
      const url = new URL(VERIFY_URL);
      const options = {
        hostname: url.hostname,
        path: url.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
        timeout: 10000,
      };

      const req = https.request(options, (res) => {
        let data = '';
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch {
            reject(new Error('Invalid Turnstile API response'));
          }
        });
      });

      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('Turnstile verification timeout'));
      });

      req.write(body);
      req.end();
    });

    if (result.success) {
      logStep('TURNSTILE', '✓ Token verified');
      return { success: true };
    }

    const errorCodes = (result['error-codes'] || []).join(', ');
    logStep('TURNSTILE', `✗ Verification failed: ${errorCodes}`);
    return { success: false, error: `Turnstile verification failed: ${errorCodes}` };
  } catch (err) {
    logStep('TURNSTILE', `✗ Error: ${err.message}`);
    // On network error, fail open (don't block legitimate users)
    return { success: true, error: `Turnstile check skipped: ${err.message}` };
  }
}

module.exports = { verifyTurnstile, isTurnstileEnabled };
