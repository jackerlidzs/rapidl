/**
 * @module gmailnator
 * @description Gmailnator API client via RapidAPI.
 * Generates temporary Gmail addresses and reads their inbox
 * for automated email verification flows.
 */

const { logger, logStep } = require('../../utils/logger');

const RAPIDAPI_HOST = 'gmailnator.p.rapidapi.com';
const BASE_URL = `https://${RAPIDAPI_HOST}/api`;

/** Max retries for transient API errors (5xx, timeouts) */
const MAX_API_RETRIES = 3;
/** Base delay in ms for exponential backoff */
const BASE_RETRY_DELAY_MS = 3000;

/**
 * Makes a request to the Gmailnator API with automatic retry on 5xx errors.
 *
 * @param {string} method - HTTP method
 * @param {string} endpoint - API endpoint path (e.g. '/emails/generate')
 * @param {Object} [body] - Request body for POST
 * @returns {Promise<any>} Parsed JSON response
 */
async function apiRequest(method, endpoint, body = null) {
  const apiKey = process.env.RAPIDAPI_KEY;
  if (!apiKey) {
    throw new Error('RAPIDAPI_KEY not set in environment');
  }

  const url = `${BASE_URL}${endpoint}`;

  for (let attempt = 1; attempt <= MAX_API_RETRIES; attempt++) {
    const options = {
      method,
      headers: {
        'Content-Type': 'application/json',
        'x-rapidapi-host': RAPIDAPI_HOST,
        'x-rapidapi-key': apiKey,
      },
    };

    if (body) {
      options.body = JSON.stringify(body);
    }

    logger.debug(`Gmailnator API: ${method} ${endpoint} (attempt ${attempt}/${MAX_API_RETRIES})`);

    let response;
    try {
      response = await fetch(url, options);
    } catch (fetchErr) {
      if (attempt < MAX_API_RETRIES) {
        const delay = BASE_RETRY_DELAY_MS * Math.pow(2, attempt - 1);
        logger.warn(`Gmailnator network error: ${fetchErr.message} — retrying in ${delay / 1000}s (${attempt}/${MAX_API_RETRIES})`);
        await new Promise(resolve => setTimeout(resolve, delay));
        continue;
      }
      throw new Error(`Gmailnator network error after ${MAX_API_RETRIES} attempts: ${fetchErr.message}`);
    }

    if (response.ok) {
      const data = await response.json();
      if (attempt > 1) {
        logStep('EMAIL', `Gmailnator API succeeded on attempt ${attempt}`);
      }
      return data;
    }

    const text = await response.text();
    const status = response.status;

    const isRetryable = status >= 500 || status === 429;

    if (isRetryable && attempt < MAX_API_RETRIES) {
      const delay = BASE_RETRY_DELAY_MS * Math.pow(2, attempt - 1);
      logger.warn(`Gmailnator API error ${status} — retrying in ${delay / 1000}s (${attempt}/${MAX_API_RETRIES}): ${text.substring(0, 150)}`);
      await new Promise(resolve => setTimeout(resolve, delay));
      continue;
    }

    throw new Error(`Gmailnator API error ${status} (after ${attempt} attempt${attempt > 1 ? 's' : ''}): ${text.substring(0, 300)}`);
  }
}

/**
 * Generate a temporary Gmail address.
 *
 * @param {string[]} [types] - Email types
 * @returns {Promise<string>} Generated email address
 */
async function generateEmail(types = ['public_gmail_plus', 'public_gmail_dot']) {
  logStep('EMAIL', 'Generating temporary email via Gmailnator...');
  
  const data = await apiRequest('POST', '/emails/generate', { type: types });
  
  const email = data.email || data;
  logStep('EMAIL', `Generated: ${email}`);
  return email;
}

/**
 * List messages in a temporary email inbox.
 *
 * @param {string} email - The temporary email address
 * @returns {Promise<Array<{ messageId: string, from: string, subject: string, time_ago: string }>>}
 */
async function getInbox(email) {
  logger.debug(`Checking inbox for: ${email}`);

  const data = await apiRequest('POST', '/inbox', { email });
  
  const messages = Array.isArray(data) ? data : (data.messages || data.inbox || []);
  logger.debug(`Inbox has ${messages.length} message(s)`);
  return messages;
}

/**
 * Get the full content of a specific message.
 *
 * @param {string} messageId - The encrypted message ID from inbox listing
 * @returns {Promise<{ subject: string, from: string, content: string }>}
 */
async function getMessage(messageId) {
  logger.debug(`Getting message: ${messageId}`);
  
  const data = await apiRequest('GET', `/inbox/${encodeURIComponent(messageId)}`);
  return data;
}

/**
 * Poll inbox until an email matching the filter arrives, or timeout.
 *
 * @param {string} email - Temporary email address
 * @param {Function} filter - Function(message) => boolean to match the desired email
 * @param {Object} [options]
 * @param {number} [options.maxWaitMs=120000] - Maximum wait time (default 2 min)
 * @param {number} [options.intervalMs=5000] - Poll interval (default 5s)
 * @param {Function} [options.onPoll] - Callback(elapsedMs, messageCount) called after each poll
 * @returns {Promise<Object>} The matching message from inbox
 * @throws {Error} If timeout
 */
async function waitForEmail(email, filter, options = {}) {
  const maxWaitMs = options.maxWaitMs || 120000;
  const intervalMs = options.intervalMs || 5000;
  const onPoll = options.onPoll || null;
  const startTime = Date.now();

  logger.debug(`Polling inbox for ${email} (timeout: ${maxWaitMs / 1000}s, interval: ${intervalMs / 1000}s)`);

  while (Date.now() - startTime < maxWaitMs) {
    let messageCount = 0;
    try {
      const messages = await getInbox(email);
      messageCount = messages.length;

      for (const msg of messages) {
        if (filter(msg)) {
          logger.debug(`Found matching email: "${msg.subject || msg.title || '(no subject)'}"`);
          return msg;
        }
      }
    } catch (err) {
      logger.warn(`Inbox poll error (will retry): ${err.message}`);
    }

    const elapsed = Date.now() - startTime;
    logger.debug(`No matching email yet (${Math.round(elapsed / 1000)}s elapsed), waiting ${intervalMs / 1000}s...`);

    // Notify caller of polling progress
    if (onPoll) {
      try { onPoll(elapsed, messageCount); } catch (_) {}
    }

    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }

  throw new Error(`Timeout waiting for email at ${email} after ${maxWaitMs / 1000}s`);
}

module.exports = {
  generateEmail,
  getInbox,
  getMessage,
  waitForEmail,
};
