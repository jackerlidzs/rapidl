/**
 * Test: Iterative CAPTCHA Map Registration
 *
 * Strategy (solves the session-mismatch problem):
 *   1. Single scrape: agree → executeJavascript reads CAPTCHA from DOM,
 *      looks up answer from pre-built map, fills ALL fields, submits
 *   2. If CAPTCHA not in map → AI solve → add to map → retry new scrape
 *   3. Map grows each iteration until we hit a known question → success
 *
 * This avoids the interact API entirely and solves the CAPTCHA mismatch
 * problem because reading + answering happens in the SAME browser session.
 */
require('dotenv').config();

const { FirecrawlClient } = require('@mendable/firecrawl-js');
const { solveCaptcha } = require('../src/provider/ai/captchaSolver');
const { extractErrors, isSuccess } = require('../src/provider/parser/formParser');
const cheerio = require('cheerio');

const app = new FirecrawlClient({ apiKey: process.env.FIRECRAWL_API_KEY });
const REGISTER_URL = 'https://forum.mobilism.me/ucp.php?mode=register';

const username = 'rapid' + Math.random().toString(36).substring(2, 8);
const email = username + '@gmail.com';
const password = 'Test1234@#';

const MAX_ATTEMPTS = 8;

// Persistent answer map — grows as we encounter new questions
const answerMap = {};

/**
 * Build the executeJavascript code that runs inside the browser.
 * Reads CAPTCHA, looks up answer, fills form, submits — all in one shot.
 */
function buildBrowserScript(user, em, pwd, map) {
  // Escape values for safe embedding in JS string
  const mapJson = JSON.stringify(map);
  const userJson = JSON.stringify(user);
  const emJson = JSON.stringify(em);
  const pwdJson = JSON.stringify(pwd);

  // IMPORTANT: Firecrawl executeJavascript runs via CDP Runtime.evaluate.
  // - No top-level `return` — must use IIFE that returns a value
  // - Avoid for...of on NodeList (use Array.from + forEach or traditional for)
  // - The LAST EXPRESSION is the return value
  return `
    (function() {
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

      // 2. Look up answer from embedded map
      var map = ${mapJson};
      var key = question.toLowerCase().trim();
      var answer = map[key] || null;

      // Fuzzy match if exact match fails
      if (!answer) {
        var keys = Object.keys(map);
        for (var j = 0; j < keys.length; j++) {
          if (key.indexOf(keys[j]) !== -1 || keys[j].indexOf(key) !== -1) {
            answer = map[keys[j]];
            break;
          }
        }
      }

      if (!answer) {
        return JSON.stringify({ status: 'unknown', question: question });
      }

      // 3. Fill ALL form fields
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

      // 4. Submit the form
      var btn = document.querySelector('#submit');
      if (btn) { btn.click(); }

      return JSON.stringify({ status: 'submitted', question: question, answer: answer });
    })();
  `;
}

/**
 * Parse the executeJavascript return value from Firecrawl response.
 * Firecrawl stores it in various locations depending on version.
 */
function parseJsResult(result) {
  // Collect all possible locations
  const candidates = [];

  // actions.results / actions.javascriptReturns
  if (result.actions) {
    if (Array.isArray(result.actions.results)) candidates.push(...result.actions.results);
    if (Array.isArray(result.actions.javascriptReturns)) candidates.push(...result.actions.javascriptReturns);
  }

  // metadata.actionResults
  if (result.metadata) {
    if (Array.isArray(result.metadata.actionResults)) candidates.push(...result.metadata.actionResults);
    for (const v of Object.values(result.metadata)) {
      if (typeof v === 'string' && v.includes('"status"')) candidates.push(v);
    }
  }

  // Try parsing each candidate
  for (const c of candidates) {
    try {
      // Firecrawl returns: {type: "string", value: "{...json...}"}
      if (c && typeof c === 'object' && c.type === 'string' && typeof c.value === 'string') {
        let parsed = JSON.parse(c.value);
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

(async () => {
  console.log('🧪 CAPTCHA Map Registration Test');
  console.log('═'.repeat(55));
  console.log(`Username: ${username}`);
  console.log(`Email:    ${email}`);
  console.log(`Password: ${password}\n`);

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    console.log(`\n─── Attempt ${attempt}/${MAX_ATTEMPTS} (map: ${Object.keys(answerMap).length} entries) ───`);

    try {
      const t0 = Date.now();

      const result = await app.scrape(REGISTER_URL, {
        formats: ['html'],
        waitFor: 5000,
        actions: [
          { type: 'wait', milliseconds: 2000 },
          { type: 'click', selector: '#agreed' },
          { type: 'wait', milliseconds: 3000 },
          { type: 'executeJavascript', script: buildBrowserScript(username, email, password, answerMap) },
          { type: 'wait', milliseconds: 6000 },
        ],
      });

      const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
      const html = result.html || '';

      // Debug: log raw action results
      console.log(`  ⏱ ${elapsed}s | HTML: ${html.length} bytes`);
      if (result.actions) {
        console.log(`  📋 actions keys: ${Object.keys(result.actions).join(', ')}`);
        for (const [k, v] of Object.entries(result.actions)) {
          if (Array.isArray(v) && v.length > 0) {
            console.log(`  📋 actions.${k}: ${JSON.stringify(v).substring(0, 300)}`);
          }
        }
      }

      const jsResult = parseJsResult(result);
      console.log(`  🔍 JS result: ${JSON.stringify(jsResult)}`);

      // ── Handle: no CAPTCHA found ──
      if (jsResult?.status === 'no_captcha') {
        console.log('  ❌ CAPTCHA not found on page');
        // Fallback: try extracting from HTML
        const $ = cheerio.load(html);
        let q = null;
        $('label').each(function () {
          const t = $(this).text().trim();
          if (t.includes('?') && t.length > 15 && t.length < 200) { q = t; return false; }
        });
        if (q) {
          console.log(`  📝 Found from HTML fallback: "${q}"`);
          const ans = await solveCaptcha(q);
          console.log(`  ✅ Solved: "${ans}"`);
          answerMap[q.toLowerCase().trim()] = ans;
        } else {
          console.log('  ⚠️ Page may not have loaded properly');
        }
        continue;
      }

      // ── Handle: unknown CAPTCHA → AI solve → add to map ──
      if (jsResult?.status === 'unknown') {
        const q = jsResult.question;
        console.log(`  📝 New CAPTCHA: "${q}"`);
        console.log(`  🤖 AI solving...`);
        const ans = await solveCaptcha(q);
        console.log(`  ✅ Answer: "${ans}"`);
        answerMap[q.toLowerCase().trim()] = ans;
        console.log(`  📚 Map now has ${Object.keys(answerMap).length} entries`);
        continue;
      }

      // ── Handle: form submitted ──
      if (jsResult?.status === 'submitted') {
        console.log(`  📤 Submitted! Q: "${jsResult.question}"`);
        console.log(`  📤 Answer used: "${jsResult.answer}"`);

        // Check for success
        if (isSuccess(html)) {
          console.log('\n' + '🎉'.repeat(5) + ' REGISTRATION SUCCESSFUL! ' + '🎉'.repeat(5));
          console.log(`\n📚 Final CAPTCHA Map (${Object.keys(answerMap).length} entries):`);
          for (const [q, a] of Object.entries(answerMap)) {
            console.log(`  • "${q}" → "${a}"`);
          }
          return;
        }

        // Check for errors
        const errors = extractErrors(html);
        if (errors.length > 0) {
          console.log('  ⚠️ Errors:');
          errors.forEach(e => console.log(`     • ${e}`));

          // CAPTCHA wrong → re-solve
          const captchaWrong = errors.some(e => {
            const l = e.toLowerCase();
            return l.includes('answer') || l.includes('captcha') || l.includes('incorrect') || l.includes('anti-spam');
          });

          if (captchaWrong) {
            console.log('  💡 Wrong CAPTCHA answer — re-solving...');
            const q = jsResult.question;
            delete answerMap[q.toLowerCase().trim()];
            const newAns = await solveCaptcha(q);
            console.log(`  ✅ New answer: "${newAns}"`);
            answerMap[q.toLowerCase().trim()] = newAns;
            continue;
          }

          // Email domain error → fatal
          const emailBad = errors.some(e => {
            const l = e.toLowerCase();
            return l.includes('email') && (l.includes('popular') || l.includes('only allows'));
          });
          if (emailBad) {
            console.log('  ❌ Email domain rejected — need a different email provider');
            break;
          }

          // Username taken → fatal
          const userTaken = errors.some(e => e.toLowerCase().includes('username'));
          if (userTaken) {
            console.log('  ❌ Username already taken');
            break;
          }

          // Other error — retry
          continue;
        }

        // No errors but not success either — dump page content
        const $ = cheerio.load(html);
        const bodyText = $('body').text().replace(/\s+/g, ' ').substring(0, 400);
        console.log(`  ❓ Unknown result: ${bodyText}`);
        continue;
      }

      // ── No JS result parsed — fallback HTML analysis ──
      if (!jsResult) {
        console.log('  ⚠️ Could not parse JS return value');
        console.log('  📋 Full metadata:', JSON.stringify(result.metadata || {}).substring(0, 500));

        if (isSuccess(html)) {
          console.log('\n🎉 REGISTRATION SUCCESSFUL! (detected from HTML)');
          return;
        }

        // Try to learn CAPTCHA from HTML
        const $ = cheerio.load(html);
        let q = null;
        $('label').each(function () {
          const t = $(this).text().trim();
          if (t.includes('?') && t.length > 15 && t.length < 200) { q = t; return false; }
        });
        if (q && !answerMap[q.toLowerCase().trim()]) {
          console.log(`  📝 Learning from HTML: "${q}"`);
          const ans = await solveCaptcha(q);
          answerMap[q.toLowerCase().trim()] = ans;
          console.log(`  ✅ Solved: "${ans}"`);
        }
      }

    } catch (err) {
      console.error(`  ❌ Error: ${err.message.substring(0, 300)}`);
    }
  }

  console.log(`\n📚 Final CAPTCHA Map (${Object.keys(answerMap).length} entries):`);
  for (const [q, a] of Object.entries(answerMap)) {
    console.log(`  • "${q}" → "${a}"`);
  }
  console.log('\n❌ Registration did not succeed within max attempts');
})().catch(e => console.error('Fatal:', e.message));
