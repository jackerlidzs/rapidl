/**
 * @module formParser
 * @description Cheerio-based HTML parser for the Mobilism registration flow.
 * Provides phase-specific extraction functions for form tokens, CAPTCHA data,
 * error messages, and success detection.
 */

const cheerio = require('cheerio');
const { logger } = require('../../utils/logger');

/**
 * Phase 1: Extracts initial form_token and creation_time from the
 * registration terms page.
 *
 * @param {string} html - Raw HTML from GET /ucp.php?mode=register
 * @returns {{ form_token: string|null, creation_time: string|null }}
 */
function extractPhase1Tokens(html) {
  const $ = cheerio.load(html);

  const formToken = $('input[name="form_token"]').val() || null;
  const creationTime = $('input[name="creation_time"]').val() || null;

  if (formToken) {
    logger.debug(`Phase 1 form_token: ${formToken.substring(0, 16)}...`);
  } else {
    logger.warn('Phase 1: form_token not found');
  }

  if (creationTime) {
    logger.debug(`Phase 1 creation_time: ${creationTime}`);
  } else {
    logger.warn('Phase 1: creation_time not found');
  }

  return { form_token: formToken, creation_time: creationTime };
}

/**
 * Phase 2: Extracts new form tokens, qa_confirm_id, and the CAPTCHA question
 * from the registration form page (after agreeing to terms).
 *
 * @param {string} html - Raw HTML from POST /ucp.php?mode=register (agree step)
 * @returns {{
 *   form_token: string|null,
 *   creation_time: string|null,
 *   qa_confirm_id: string|null,
 *   captchaQuestion: string|null
 * }}
 */
function extractPhase2Data(html) {
  const $ = cheerio.load(html);

  const formToken = $('input[name="form_token"]').val() || null;
  const creationTime = $('input[name="creation_time"]').val() || null;
  const qaConfirmId = $('input[name="qa_confirm_id"]').first().val() || null;
  // Extract label text without child span.help-block noise
  const captchaLabel = $('label[for="answer"]').clone();
  captchaLabel.find('span').remove();
  const captchaQuestion = captchaLabel.text().trim() || null;

  if (formToken) {
    logger.debug(`Phase 2 form_token: ${formToken.substring(0, 16)}...`);
  } else {
    logger.warn('Phase 2: form_token not found');
  }

  if (creationTime) {
    logger.debug(`Phase 2 creation_time: ${creationTime}`);
  } else {
    logger.warn('Phase 2: creation_time not found');
  }

  if (qaConfirmId) {
    logger.debug(`Phase 2 qa_confirm_id: ${qaConfirmId}`);
  } else {
    logger.warn('Phase 2: qa_confirm_id not found');
  }

  if (captchaQuestion) {
    logger.debug(`Phase 2 CAPTCHA question: "${captchaQuestion}"`);
  } else {
    logger.warn('Phase 2: CAPTCHA question not found via label[for="answer"]');
  }

  return {
    form_token: formToken,
    creation_time: creationTime,
    qa_confirm_id: qaConfirmId,
    captchaQuestion,
  };
}

/**
 * Extracts error messages from the response HTML.
 * Tries multiple selectors used by phpBB/Mobilism.
 *
 * @param {string} html - Raw HTML string
 * @returns {string[]} Array of error message strings (deduplicated)
 */
function extractErrors(html) {
  const $ = cheerio.load(html);
  const errors = [];
  const seen = new Set();

  const selectors = [
    '.error',
    '#message p',
    '#message',
    '[class*="error"]',
    '.errorbox p',
    '.errorbox li',
    '.alert.alert-info',
    '.alert.alert-danger',
  ];

  for (const selector of selectors) {
    $(selector).each((_i, el) => {
      const text = $(el).text().trim();
      if (text && !seen.has(text) && text.length < 500) {
        seen.add(text);
        errors.push(text);
      }
    });
  }

  if (errors.length > 0) {
    logger.warn(`Extracted ${errors.length} error(s): ${JSON.stringify(errors)}`);
  }

  return errors;
}

/**
 * Determines whether the registration was successful by checking
 * the response body for activation / success keywords.
 *
 * @param {string} html - Raw HTML string
 * @returns {boolean} True if registration appears successful
 */
function isSuccess(html) {
  const $ = cheerio.load(html);

  if ($('input[name="username"]').length > 0 || $('input[name="new_password"]').length > 0) {
    logger.warn('isSuccess: registration form inputs still present — not a success page');
    return false;
  }

  const bodyText = $('body').text().toLowerCase();

  const successIndicators = [
    'your account has been created',
    'thank you for registering',
    'registration has been completed',
    'registration successful',
    'your account is now active',
    'an email has been sent to the address you provided',
    'before you can login your account needs to be activated',
  ];

  for (const indicator of successIndicators) {
    if (bodyText.includes(indicator)) {
      logger.info(`Success detected: matched "${indicator}"`);
      return true;
    }
  }

  const metaRefresh = $('meta[http-equiv="refresh"]').attr('content') || '';
  if (metaRefresh.toLowerCase().includes('login') || metaRefresh.toLowerCase().includes('index')) {
    logger.info('Success detected: meta refresh to login/index');
    return true;
  }

  return false;
}

module.exports = {
  extractPhase1Tokens,
  extractPhase2Data,
  extractErrors,
  isSuccess,
};
