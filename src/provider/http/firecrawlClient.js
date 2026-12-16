/**
 * @module firecrawlClient
 * @description HTTP client using Firecrawl Cloud API to bypass Cloudflare
 * on forum.mobilism.me. Drop-in replacement for curlClient.js in the
 * registration flow.
 *
 * Uses single-scrape + executeJavascript approach:
 *   - scrapeAndAgree()        → navigate + click agree → return HTML + scrapeId
 *   - scrapeRegisterWithMap() → agree + executeJavascript reads CAPTCHA from DOM,
 *                               looks up answer from pre-built map, fills form,
 *                               submits — all in ONE browser session.
 *
 * This avoids the Interact API entirely (which has session expiry issues)
 * and solves the CAPTCHA mismatch problem because reading + answering
 * happens in the SAME browser session.
 */

const { FirecrawlClient } = require('@mendable/firecrawl-js');
const { logger } = require('../../utils/logger');

const REGISTER_URL = 'https://forum.mobilism.me/ucp.php?mode=register';

/** Lazy-init singleton so env is loaded before construction */
let _client = null;
function getClient() {
  if (!_client) {
    const apiKey = process.env.FIRECRAWL_API_KEY;
    if (!apiKey) {
      throw new Error('FIRECRAWL_API_KEY not set in environment');
    }
    _client = new FirecrawlClient({ apiKey });
    logger.debug('Firecrawl client initialized');
  }
  return _client;
}

/**
 * Phase 1+2: Navigate to register page → click "I agree" → return Phase 2 HTML.
 * Firecrawl handles Cloudflare bypass automatically.
 *
 * @returns {Promise<{ html: string, scrapeId: string }>}
 */
async function scrapeAndAgree() {
  logger.debug(`Firecrawl: scrapeAndAgree → ${REGISTER_URL}`);

  const client = getClient();
  const result = await client.scrape(REGISTER_URL, {
    formats: ['html'],
    waitFor: 5000,
    actions: [
      { type: 'wait', milliseconds: 2000 },
      { type: 'click', selector: '#agreed' },
      { type: 'wait', milliseconds: 3000 },
    ],
  });

  const html = result.html || '';
  const scrapeId = result.metadata?.scrapeId || result.metadata?.scrape_id || null;

  logger.debug(`Firecrawl: scrapeAndAgree response: ${html.length} bytes, scrapeId: ${scrapeId}`);

  if (html.length < 500) {
    throw new Error(`Firecrawl: scrapeAndAgree returned suspiciously short HTML (${html.length} bytes)`);
  }

  return { html, scrapeId };
}

/**
 * Build browser-side JavaScript that runs inside Firecrawl's executeJavascript.
 *
 * Reads CAPTCHA question from DOM → tries map lookup (fast path) →
 * if not in map, calls AI API directly from the browser to solve it →
 * fills all form fields → submits the form.
 *
 * This solves the CAPTCHA in real-time within ONE browser session,
 * eliminating the wasteful map-retry loop where each scrape got a
 * random question and had to retry if not in the map.
 *
 * AI backend priority:
 *   1. Map lookup (instant, no API call)
 *   2. Native Gemini API (works from Firecrawl's US servers, no geoblock)
 *   3. OpenAI-compatible proxy (if configured)
 *
 * Uses async/await for the AI fetch call. Firecrawl's executeJavascript
 * runs via Puppeteer's page.evaluate which supports async functions.
 *
 * @param {string} user      - Username
 * @param {string} em        - Email
 * @param {string} pwd       - Password
 * @param {Object} map       - CAPTCHA answer map { "question lowercase": "answer" }
 * @param {Object} aiConfig  - AI API configuration
 * @param {string} [aiConfig.geminiApiKey]  - Native Gemini API key
 * @param {string} [aiConfig.geminiModel]   - Gemini model name
 * @param {string} [aiConfig.proxyBaseUrl]  - OpenAI-compatible proxy base URL
 * @param {string} [aiConfig.proxyApiKey]   - OpenAI-compatible proxy API key
 * @param {string} [aiConfig.proxyModel]    - OpenAI-compatible proxy model name
 * @returns {string} JavaScript code string
 */
function buildBrowserScript(user, em, pwd, map, aiConfig = {}) {
  const mapJson = JSON.stringify(map);
  const userJson = JSON.stringify(user);
  const emJson = JSON.stringify(em);
  const pwdJson = JSON.stringify(pwd);
  const aiConfigJson = JSON.stringify({
    geminiApiKey: aiConfig.geminiApiKey || '',
    geminiModel: aiConfig.geminiModel || 'gemini-2.5-flash',
    proxyBaseUrl: aiConfig.proxyBaseUrl || '',
    proxyApiKey: aiConfig.proxyApiKey || '',
    proxyModel: aiConfig.proxyModel || 'gpt-4o-mini',
  });

  return `
    (async function() {
      // 1. Read CAPTCHA question from DOM
      var labels = document.querySelectorAll('label');
      var question = '';
      for (var i = 0; i < labels.length; i++) {
        var t = labels[i].textContent.trim();
        if (t.indexOf('?') !== -1 && t.length > 15 && t.length < 300) {
          question = t;
          break;
        }
      }

      if (!question) {
        return JSON.stringify({ status: 'no_captcha' });
      }

      // 2. Try map lookup first (fast path — no API call needed)
      var answerMap = ${mapJson};
      var key = question.toLowerCase().trim();
      var answer = answerMap[key] || null;
      var source = 'map';

      // Fuzzy match if exact match fails
      if (!answer) {
        var keys = Object.keys(answerMap);
        for (var j = 0; j < keys.length; j++) {
          if (key.indexOf(keys[j]) !== -1 || keys[j].indexOf(key) !== -1) {
            answer = answerMap[keys[j]];
            break;
          }
        }
      }

      // 3. If not in map, call AI API to solve in real-time
      if (!answer) {
        var cfg = ${aiConfigJson};
        var systemPrompt = 'You are solving anti-bot verification questions for forum registration. Reply with the answer ONLY, one word or short phrase, no explanation.';
        var aiErrors = [];

        // Try native Gemini API first (works from Firecrawl's US servers)
        if (!answer && cfg.geminiApiKey) {
          try {
            var geminiUrl = 'https://generativelanguage.googleapis.com/v1beta/models/'
              + cfg.geminiModel + ':generateContent?key=' + cfg.geminiApiKey;
            var geminiResp = await fetch(geminiUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                contents: [{ parts: [{ text: systemPrompt + '\\n\\nQuestion: ' + question.trim() }] }],
                generationConfig: { temperature: 0, maxOutputTokens: 50 }
              })
            });
            if (geminiResp.ok) {
              var geminiData = await geminiResp.json();
              var geminiAnswer = '';
              try { geminiAnswer = geminiData.candidates[0].content.parts[0].text.trim(); } catch(e) {}
              if (geminiAnswer) { answer = geminiAnswer; source = 'gemini'; }
            } else {
              aiErrors.push('gemini:' + geminiResp.status);
            }
          } catch(e) {
            aiErrors.push('gemini:' + (e.message || String(e)).substring(0, 80));
          }
        }

        // Try OpenAI-compatible proxy as fallback
        if (!answer && cfg.proxyBaseUrl && cfg.proxyApiKey) {
          try {
            var proxyResp = await fetch(cfg.proxyBaseUrl + '/chat/completions', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + cfg.proxyApiKey
              },
              body: JSON.stringify({
                model: cfg.proxyModel,
                max_tokens: 50,
                temperature: 0,
                messages: [
                  { role: 'system', content: systemPrompt },
                  { role: 'user', content: question.trim() }
                ]
              })
            });
            if (proxyResp.ok) {
              var proxyData = await proxyResp.json();
              var proxyAnswer = '';
              try { proxyAnswer = proxyData.choices[0].message.content.trim(); } catch(e) {}
              if (proxyAnswer) { answer = proxyAnswer; source = 'proxy'; }
            } else {
              aiErrors.push('proxy:' + proxyResp.status);
            }
          } catch(e) {
            aiErrors.push('proxy:' + (e.message || String(e)).substring(0, 80));
          }
        }

        if (!answer) {
          return JSON.stringify({
            status: 'ai_failed',
            question: question,
            errors: aiErrors
          });
        }
      }

      // 4. Fill ALL form fields
      function fill(sel, val) {
        var el = document.querySelector(sel);
        if (!el) return false;
        el.focus();
        el.value = '';
        el.value = val;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }

      fill('#username', ${userJson});
      fill('#email', ${emJson});
      fill('#email_confirm', ${emJson});
      fill('#new_password', ${pwdJson});
      fill('#password_confirm', ${pwdJson});
      fill('#answer', answer);

      // 5. Submit the form
      var btn = document.querySelector('#submit');
      if (btn) { btn.click(); }

      return JSON.stringify({
        status: 'submitted',
        question: question,
        answer: answer,
        source: source
      });
    })();
  `;
}

/**
 * Parse the executeJavascript return value from a Firecrawl scrape response.
 * Firecrawl returns results in actions.javascriptReturns as
 * [{type: "string", value: "...json..."}].
 *
 * @param {Object} result - Firecrawl scrape result
 * @returns {Object|null} Parsed JS result or null
 */
function parseJsResult(result) {
  const candidates = [];

  if (result.actions) {
    if (Array.isArray(result.actions.javascriptReturns)) {
      candidates.push(...result.actions.javascriptReturns);
    }
    if (Array.isArray(result.actions.results)) {
      candidates.push(...result.actions.results);
    }
  }

  for (const c of candidates) {
    try {
      // Firecrawl format: {type: "string", value: "{...json...}"}
      if (c && typeof c === 'object' && c.type === 'string' && typeof c.value === 'string') {
        const parsed = JSON.parse(c.value);
        if (parsed?.status) return parsed;
      }
      // Direct string
      if (typeof c === 'string') {
        let parsed = JSON.parse(c);
        if (typeof parsed === 'string') parsed = JSON.parse(parsed);
        if (parsed?.status) return parsed;
      }
    } catch (_) {}
  }

  return null;
}

/**
 * Get AI configuration from environment variables.
 * Used to pass AI API credentials into the browser script.
 *
 * @returns {Object} AI config object
 */
function getAIConfig() {
  return {
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
    proxyBaseUrl: process.env.AI_BASE_URL || '',
    proxyApiKey: process.env.AI_API_KEY || '',
    proxyModel: process.env.AI_MODEL || 'gpt-4o-mini',
  };
}

/**
 * Single-scrape registration with real-time CAPTCHA solving.
 *
 * Agrees to terms → runs executeJavascript that:
 *   1. Reads CAPTCHA from DOM
 *   2. Tries map lookup (fast path)
 *   3. If not in map, calls AI API from browser to solve in real-time
 *   4. Fills ALL form fields and submits
 *
 * All in ONE browser session — no wasteful retry loop.
 *
 * @param {Object} params
 * @param {string} params.username
 * @param {string} params.email
 * @param {string} params.password
 * @param {Object} params.answerMap - CAPTCHA answer map { "question": "answer" }
 * @returns {Promise<{ html: string, jsResult: Object|null }>}
 */
async function scrapeRegisterWithMap({ username, email, password, answerMap }) {
  const aiConfig = getAIConfig();
  const hasAI = !!(aiConfig.geminiApiKey || (aiConfig.proxyBaseUrl && aiConfig.proxyApiKey));

  logger.debug(`Firecrawl: scrapeRegisterWithMap for ${username} (map: ${Object.keys(answerMap).length} entries, AI: ${hasAI})`);

  const client = getClient();
  const script = buildBrowserScript(username, email, password, answerMap, aiConfig);

  const result = await client.scrape(REGISTER_URL, {
    formats: ['html'],
    waitFor: 5000,
    actions: [
      { type: 'wait', milliseconds: 2000 },
      { type: 'click', selector: '#agreed' },
      { type: 'wait', milliseconds: 3000 },
      { type: 'executeJavascript', script },
      { type: 'wait', milliseconds: 6000 },
    ],
  });

  const html = result.html || '';
  const jsResult = parseJsResult(result);

  logger.debug(`Firecrawl: scrapeRegisterWithMap response: ${html.length} bytes, jsResult: ${JSON.stringify(jsResult)}`);

  return { html, jsResult };
}

/**
 * Simple URL scrape using Firecrawl (Cloudflare bypass).
 * Used for visiting activation links and other pages that
 * curl-impersonate cannot access due to Cloudflare protection.
 *
 * @param {string} url - URL to scrape
 * @param {Object} [options] - Optional scrape options
 * @param {number} [options.waitFor=3000] - Wait time in ms after page load
 * @returns {Promise<string>} Page HTML content
 */
async function scrapeUrl(url, options = {}) {
  const { waitFor = 3000 } = options;

  logger.debug(`Firecrawl: scrapeUrl → ${url}`);

  const client = getClient();
  const result = await client.scrape(url, {
    formats: ['html'],
    waitFor,
    actions: [
      { type: 'wait', milliseconds: waitFor },
    ],
  });

  const html = result.html || '';
  logger.debug(`Firecrawl: scrapeUrl response: ${html.length} bytes`);

  return html;
}

module.exports = { scrapeAndAgree, scrapeRegisterWithMap, scrapeUrl, parseJsResult };

