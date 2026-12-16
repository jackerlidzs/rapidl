/**
 * @module registerFlow
 * @description Orchestrates Mobilism forum registration using iterative CAPTCHA map.
 *
 * Strategy (solves the session-mismatch problem):
 *   1. Single scrape: agree → executeJavascript reads CAPTCHA from DOM,
 *      looks up answer from pre-built map, fills ALL fields, submits
 *   2. If CAPTCHA not in map → AI solve → add to map → retry new scrape
 *   3. Map grows each iteration until we hit a known question → success
 *
 * The CAPTCHA map is persisted to disk so it grows across multiple runs.
 * Pre-seeded with 7 known Mobilism CAPTCHA answers.
 *
 * Uses Firecrawl Cloud API to bypass Cloudflare (replaces curl-impersonate).
 * Browser handles form_token/creation_time/qa_confirm_id automatically.
 */

const { scrapeRegisterWithMap, scrapeAndAgree } = require('../http/firecrawlClient');
const { extractErrors, isSuccess } = require('../parser/formParser');
const { solveCaptcha } = require('../ai/captchaSolver');
const { logger, logStep } = require('../../utils/logger');
const cheerio = require('cheerio');
const fs = require('fs');
const path = require('path');

/** Max scrape attempts per registration (reduced from 10 — AI solves CAPTCHA in-browser now) */
const MAX_ATTEMPTS = 5;

/** Path to persistent CAPTCHA answer map */
const CAPTCHA_MAP_PATH = path.join(__dirname, '../../../data/captcha_map.json');

/**
 * Pre-seeded CAPTCHA answers from known Mobilism registration questions.
 * These serve as the starting map so the first registration doesn't need
 * to learn from scratch.
 */
const SEED_MAP = {
  'which of the following is not among the ancient wonders of the world? petra, pyramid of giza, eiffel tower.': 'Eiffel Tower',
  'which of the following experiences cold weather? miami, moscow, cairo.': 'Moscow',
  'which of the following has a high alcoholic content? whiskey, beer, wine.': 'Whiskey',
  'which of the following is not a european capital? paris, berlin, washington.': 'Washington',
  'which of the following has nice beaches? moscow, helsinki, miami.': 'Miami',
  'which of the following has ancient architecture? boston, jerusalem, seattle.': 'Jerusalem',
  'which of the following is not a real animal? comodo dragon, salamander, unicorn.': 'Unicorn',
  'which of the following countries remained neutral in world war ii? russia, switzerland, france.': 'Switzerland',
  'which of the following is not in europe? miami, rome, barcelona.': 'Miami',
  'which of the following is not a type of meat? mutton, beef, tofu.': 'Tofu',
  'which country in europe is historically neutral in conflicts? portugal, switzerland, austria.': 'Switzerland',
  'who of the following is not an author? conan doyle, hercule poirot, agatha christie.': 'Hercule Poirot',
  'what colour is the sky?': 'Blue',
  'how many legs does a spider have?': '8',
};

/**
 * Load the persistent CAPTCHA answer map from disk, merged with seed data.
 * @returns {Object} CAPTCHA answer map
 */
function loadCaptchaMap() {
  const map = { ...SEED_MAP };
  try {
    if (fs.existsSync(CAPTCHA_MAP_PATH)) {
      const saved = JSON.parse(fs.readFileSync(CAPTCHA_MAP_PATH, 'utf8'));
      Object.assign(map, saved);
      logger.debug(`Loaded ${Object.keys(saved).length} cached CAPTCHA answers`);
    }
  } catch (err) {
    logger.warn(`Could not load CAPTCHA map: ${err.message}`);
  }
  return map;
}

/**
 * Save the CAPTCHA answer map to disk for persistence across runs.
 * @param {Object} map
 */
function saveCaptchaMap(map) {
  try {
    const dir = path.dirname(CAPTCHA_MAP_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(CAPTCHA_MAP_PATH, JSON.stringify(map, null, 2), 'utf8');
    logger.debug(`Saved ${Object.keys(map).length} CAPTCHA answers to ${CAPTCHA_MAP_PATH}`);
  } catch (err) {
    logger.warn(`Could not save CAPTCHA map: ${err.message}`);
  }
}

/**
 * Main registration orchestrator.
 *
 * Strategy: CAPTCHA is solved in real-time inside the browser via AI API call.
 *   - Browser JS reads CAPTCHA from DOM
 *   - Tries map lookup first (instant, no API call)
 *   - If not in map, calls AI API directly from browser (Gemini / OpenAI proxy)
 *   - Fills form + submits — all in ONE browser session
 *   - AI-solved answers are saved to the map for future fast-path lookups
 *
 * Retries only needed for: CAPTCHA wrong answer, token/session errors,
 * or transient failures. NOT for "unknown CAPTCHA" (that's solved in-browser now).
 *
 * @param {Object} userInfo
 * @param {string} userInfo.username
 * @param {string} userInfo.email
 * @param {string} userInfo.password
 * @returns {Promise<{ success: boolean, message: string, errors?: string[] }>}
 */
async function registerAccount({ username, email, password }) {
  logStep('REGISTER', `Starting registration for ${username} (AI in-browser CAPTCHA solving)`);

  const answerMap = loadCaptchaMap();
  logStep('REGISTER', `CAPTCHA map loaded: ${Object.keys(answerMap).length} entries`);

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    logStep('REGISTER', `Attempt ${attempt}/${MAX_ATTEMPTS} (map: ${Object.keys(answerMap).length})`);

    try {
      const { html, jsResult } = await scrapeRegisterWithMap({
        username,
        email,
        password,
        answerMap,
      });

      // ── Handle: no CAPTCHA found on page ──
      if (jsResult?.status === 'no_captcha') {
        logger.warn('CAPTCHA question not found on page');
        // Fallback: try extracting from HTML
        const $ = cheerio.load(html);
        let q = null;
        $('label').each(function () {
          const t = $(this).text().trim();
          if (t.includes('?') && t.length > 15 && t.length < 200) { q = t; return false; }
        });
        if (q && !answerMap[q.toLowerCase().trim()]) {
          logStep('REGISTER', `Learning CAPTCHA from HTML: "${q}"`);
          const ans = await solveCaptcha(q);
          answerMap[q.toLowerCase().trim()] = ans;
          saveCaptchaMap(answerMap);
        }
        continue;
      }

      // ── Handle: AI failed to solve CAPTCHA in-browser ──
      if (jsResult?.status === 'ai_failed') {
        const q = jsResult.question;
        const errs = jsResult.errors || [];
        logStep('REGISTER', `AI in-browser failed for: "${q}" (errors: ${errs.join(', ')})`);

        // Fallback: solve server-side and add to map for next attempt
        try {
          const ans = await solveCaptcha(q);
          logStep('REGISTER', `Server-side solved: "${q}" → "${ans}"`);
          answerMap[q.toLowerCase().trim()] = ans;
          saveCaptchaMap(answerMap);
        } catch (solveErr) {
          logger.error(`Server-side CAPTCHA solve also failed: ${solveErr.message}`);
        }
        continue;
      }

      // ── Handle: form submitted ──
      if (jsResult?.status === 'submitted') {
        const source = jsResult.source || 'unknown';
        logStep('REGISTER', `Submitted (source: ${source}) Q: "${jsResult.question}" → A: "${jsResult.answer}"`);

        // Save AI-solved answer to map for future fast-path lookups
        if (source !== 'map' && jsResult.question && jsResult.answer) {
          answerMap[jsResult.question.toLowerCase().trim()] = jsResult.answer;
          saveCaptchaMap(answerMap);
          logStep('REGISTER', `Saved to map: "${jsResult.question}" → "${jsResult.answer}"`);
        }

        if (isSuccess(html)) {
          saveCaptchaMap(answerMap);
          logStep('REGISTER', `✓ Registration completed for: ${username}`);
          return {
            success: true,
            message: 'Registration successful! Check your email for activation link.',
            errors: [],
          };
        }

        const errors = extractErrors(html);
        if (errors.length > 0) {
          logger.warn(`Registration errors: ${JSON.stringify(errors)}`);

          // CAPTCHA wrong → remove from map and retry (AI will re-solve next time)
          const isCaptchaError = errors.some(e => {
            const l = e.toLowerCase();
            return l.includes('captcha') || l.includes('answer') || l.includes('anti-spam') || l.includes('incorrect');
          });

          if (isCaptchaError) {
            logStep('REGISTER', `Wrong CAPTCHA answer, removing from map: "${jsResult.question}"`);
            delete answerMap[jsResult.question.toLowerCase().trim()];
            saveCaptchaMap(answerMap);
            continue;
          }

          // Non-retryable errors
          const isEmailError = errors.some(e => {
            const l = e.toLowerCase();
            return (l.includes('email') && (l.includes('popular') || l.includes('only allows'))) ||
                   l.includes('e-mail address');
          });

          const isUsernameTaken = errors.some(e => {
            const l = e.toLowerCase();
            return l.includes('username') && (l.includes('taken') || l.includes('already') || l.includes('exists'));
          });

          if (isEmailError || isUsernameTaken) {
            saveCaptchaMap(answerMap);
            return {
              success: false,
              message: errors.join('; '),
              errors,
            };
          }

          // Token/session errors → retry (new scrape gets fresh tokens)
          const isTokenError = errors.some(e => {
            const l = e.toLowerCase();
            return l.includes('token') || l.includes('expired') || l.includes('session');
          });

          if (isTokenError) {
            logger.warn('Token/session error — retrying with new scrape');
            continue;
          }

          // Unknown error — retry
          continue;
        }

        // No errors detected but not success either — dump for debug
        try {
          fs.writeFileSync('debug_registration_response.html', html);
          logger.warn('Saved debug HTML to debug_registration_response.html');
        } catch (_) {}
        continue;
      }

      // ── No JS result parsed — fallback to HTML analysis ──
      if (!jsResult) {
        logger.warn('Could not parse JS result from scrape');

        if (isSuccess(html)) {
          saveCaptchaMap(answerMap);
          logStep('REGISTER', `✓ Registration completed for: ${username} (detected from HTML)`);
          return {
            success: true,
            message: 'Registration successful! Check your email for activation link.',
            errors: [],
          };
        }

        // Try to learn CAPTCHA from HTML
        const $ = cheerio.load(html);
        let q = null;
        $('label').each(function () {
          const t = $(this).text().trim();
          if (t.includes('?') && t.length > 15 && t.length < 200) { q = t; return false; }
        });
        if (q && !answerMap[q.toLowerCase().trim()]) {
          const ans = await solveCaptcha(q);
          answerMap[q.toLowerCase().trim()] = ans;
          saveCaptchaMap(answerMap);
        }
      }

    } catch (err) {
      logger.error(`Registration attempt ${attempt} error: ${err.message}`);
      // Continue to next attempt on transient errors
    }
  }

  saveCaptchaMap(answerMap);
  logger.error(`Exhausted all ${MAX_ATTEMPTS} registration attempts`);
  return {
    success: false,
    message: `Registration failed after ${MAX_ATTEMPTS} attempts. CAPTCHA map has ${Object.keys(answerMap).length} entries.`,
    errors: ['Exceeded maximum registration attempts'],
  };
}

module.exports = { registerAccount };

