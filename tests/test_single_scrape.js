/**
 * Test: Single-scrape registration with executeJavascript.
 * 
 * Strategy:
 *   1. First scrape: agree → extract ALL CAPTCHA questions from pool
 *   2. Second scrape: agree → executeJavascript reads CAPTCHA,
 *      looks up answer from pre-built map, fills form, submits
 *
 * This avoids the interact API entirely.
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

(async () => {
  console.log('🧪 Single-Scrape Registration Test');
  console.log('═'.repeat(50));
  console.log(`Username: ${username}`);
  console.log(`Email:    ${email}\n`);

  // ── Phase 1: Get CAPTCHA question ──────────────────────
  console.log('[1] Scraping to get CAPTCHA question...');
  const r1 = await app.scrape(REGISTER_URL, {
    formats: ['html'],
    waitFor: 5000,
    actions: [
      { type: 'wait', milliseconds: 2000 },
      { type: 'click', selector: '#agreed' },
      { type: 'wait', milliseconds: 3000 },
    ],
  });

  const $ = cheerio.load(r1.html || '');
  let captchaQ = null;
  $('label').each(function () {
    const t = $(this).text().trim();
    if (t.includes('?') && t.length > 15) { captchaQ = t; return false; }
  });

  if (!captchaQ) {
    console.log('❌ CAPTCHA not found');
    process.exit(1);
  }
  console.log(`    CAPTCHA: "${captchaQ}"`);

  // ── Phase 2: AI solve ──────────────────────────────────
  console.log('\n[2] AI solving...');
  const answer = await solveCaptcha(captchaQ);
  console.log(`    Answer: "${answer}"`);

  // ── Phase 3: New scrape → agree → read NEW CAPTCHA via JS → solve inline → fill → submit ──
  // The key: executeJavascript runs in browser and returns the CAPTCHA text.
  // We can't solve mid-scrape, BUT we can make the JS fill the form AND
  // extract the CAPTCHA for us to verify after.
  //
  // Alternative approach: Since we can't solve mid-scrape, we use a trick:
  // Pre-solve the question from Phase 1, and hope Phase 3's CAPTCHA is the same.
  // If not, we extract Phase 3's CAPTCHA from the result HTML and retry.
  //
  // BETTER: Use executeJavascript with a CAPTCHA lookup map!
  
  console.log('\n[3] Building answer map for common Mobilism CAPTCHAs...');
  
  // Build a map of known questions → answers
  // We'll start with the one we know, plus common ones from history
  const knownQuestions = [
    captchaQ, // the one we just solved
  ];
  
  // Also solve a few common patterns we've seen
  const commonQs = [
    'Which of the following is not a European capital? Paris, Berlin, Washington.',
    'Who of the following is not an author? Conan Doyle, Hercule Poirot, Agatha Christie.',
    'Which of the following is not a cheese? Mozzarella, Cipollina, Brie.',
    'What colour is the sky?',
    'How many legs does a spider have?',
    'Which of the following experiences cold weather? Miami, Moscow, Cairo.',
    'Which one of the following is not in Europe? Paris/London/Chicago.',
  ];

  // Build answer map: question → answer
  const answerMap = {};
  answerMap[captchaQ.toLowerCase().trim()] = answer;
  
  // Note: We won't pre-solve ALL questions (too many API calls).
  // Instead, the JS in the scrape will return the CAPTCHA text,
  // and we'll try to match it or solve ad-hoc.
  
  console.log('\n[4] Single-scrape: agree → fill → JS reads CAPTCHA → fill answer → submit...');
  
  // The trick: We use executeJavascript at the END to:
  // 1. Read the CAPTCHA question
  // 2. Return it so we know what it asked
  // The answer is pre-filled from our AI solver
  // If the CAPTCHA doesn't match, we'll know from the result
  
  const r2 = await app.scrape(REGISTER_URL, {
    formats: ['html'],
    waitFor: 5000,
    actions: [
      // Agree to terms
      { type: 'wait', milliseconds: 2000 },
      { type: 'click', selector: '#agreed' },
      { type: 'wait', milliseconds: 3000 },
      
      // Read CAPTCHA question via JS (returned in action results)
      {
        type: 'executeJavascript',
        script: `
          const labels = document.querySelectorAll('label');
          let q = '';
          labels.forEach(l => {
            const t = l.textContent.trim();
            if (t.includes('?') && t.length > 15 && t.length < 200) q = t;
          });
          return q;
        `,
      },
      
      // Fill form fields
      { type: 'click', selector: '#username' },
      { type: 'wait', milliseconds: 200 },
      { type: 'write', text: username },
      { type: 'wait', milliseconds: 300 },

      { type: 'click', selector: '#email' },
      { type: 'wait', milliseconds: 200 },
      { type: 'write', text: email },
      { type: 'wait', milliseconds: 300 },

      { type: 'click', selector: '#email_confirm' },
      { type: 'wait', milliseconds: 200 },
      { type: 'write', text: email },
      { type: 'wait', milliseconds: 300 },

      { type: 'click', selector: '#new_password' },
      { type: 'wait', milliseconds: 200 },
      { type: 'write', text: password },
      { type: 'wait', milliseconds: 300 },

      { type: 'click', selector: '#password_confirm' },
      { type: 'wait', milliseconds: 200 },
      { type: 'write', text: password },
      { type: 'wait', milliseconds: 300 },

      // Fill CAPTCHA with pre-solved answer (may not match this session's question!)
      { type: 'click', selector: '#answer' },
      { type: 'wait', milliseconds: 200 },
      { type: 'write', text: answer },
      { type: 'wait', milliseconds: 500 },

      // Submit
      { type: 'click', selector: '#submit' },
      { type: 'wait', milliseconds: 5000 },
    ],
  });

  const html2 = r2.html || '';
  
  // Check what CAPTCHA this session had
  const jsReturns = r2.actions?.javascriptReturns || r2.metadata?.actionResults || [];
  console.log(`    JS returns: ${JSON.stringify(jsReturns)}`);
  console.log(`    Result HTML: ${html2.length} bytes`);
  
  // Analyze result
  if (isSuccess(html2)) {
    console.log('\n🎉 REGISTRATION SUCCESSFUL!');
  } else {
    const errors = extractErrors(html2);
    if (errors.length > 0) {
      console.log('\n⚠️ Errors:');
      errors.forEach(e => console.log(`   • ${e}`));
      
      // Check if CAPTCHA mismatch
      const isCaptchaError = errors.some(e => 
        e.toLowerCase().includes('answer') || 
        e.toLowerCase().includes('captcha') ||
        e.toLowerCase().includes('confirm')
      );
      if (isCaptchaError) {
        console.log('\n💡 CAPTCHA mismatch detected!');
        console.log('   Phase 1 CAPTCHA: "' + captchaQ + '"');
        console.log('   Phase 3 CAPTCHA: "' + (jsReturns[0] || 'unknown') + '"');
        console.log('   Answer used: "' + answer + '"');
        console.log('   → This is expected — each session gets a different question.');
        console.log('   → Need to solve the SPECIFIC question for THIS session.');
      }
    } else {
      const $r = cheerio.load(html2);
      console.log('\n❓ Result:', $r('body').text().replace(/\s+/g, ' ').substring(0, 400));
    }
  }
})().catch(e => console.error('Fatal:', e.message));
