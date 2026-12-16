/**
 * Test registration flow with manual CAPTCHA answer input.
 * Uses Firecrawl Interact API — SAME browser session for
 * CAPTCHA extraction and form submission.
 */
require('dotenv').config();

const readline = require('readline');
const { scrapeAndAgree, fillAndSubmit, stopSession } = require('../src/provider/http/firecrawlClient');
const { extractErrors, isSuccess } = require('../src/provider/parser/formParser');
const cheerio = require('cheerio');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise(r => rl.question(q, r));

const username = 'rapid' + Math.random().toString(36).substring(2, 8);
const email = username + '@gmail.com';
const password = 'Test1234@#';

(async () => {
  console.log('🔥 Manual CAPTCHA Registration Test (Stateful Session)');
  console.log('═'.repeat(55));
  console.log(`Username: ${username}`);
  console.log(`Email:    ${email}\n`);

  // Step 1: Get CAPTCHA + scrapeId (keeps browser session alive)
  console.log('[1] Navigating + Agree...');
  const { html, scrapeId } = await scrapeAndAgree();
  console.log(`    HTML: ${html.length} bytes`);
  console.log(`    ScrapeId: ${scrapeId || 'NONE (will fallback)'}`);

  const $ = cheerio.load(html);
  let captchaQ = null;
  $('label').each(function () {
    const t = $(this).text().trim();
    if (t.includes('?') && t.length > 15) { captchaQ = t; return false; }
  });

  if (!captchaQ) {
    console.log('❌ CAPTCHA not found');
    await stopSession(scrapeId);
    process.exit(1);
  }

  console.log(`\n📝 CAPTCHA: "${captchaQ}"`);
  const answer = await ask('\n👉 Your answer: ');

  // Step 2: Submit on SAME session (interact API)
  console.log(`\n[2] Submitting on same session (answer="${answer}")...`);
  const result = await fillAndSubmit({
    username, email, password,
    qa_answer: answer,
    scrapeId,
  });
  console.log(`    Result: ${result.length} bytes`);

  // Cleanup session
  await stopSession(scrapeId);

  // Analyze
  if (isSuccess(result)) {
    console.log('\n🎉 REGISTRATION SUCCESSFUL!');
  } else {
    const errors = extractErrors(result);
    if (errors.length > 0) {
      console.log('\n⚠️ Errors:');
      errors.forEach(e => console.log(`   • ${e}`));
    } else {
      const $r = cheerio.load(result);
      console.log('\n❓ Result:', $r('body').text().substring(0, 400));
    }
  }

  rl.close();
})().catch(e => { console.error('Fatal:', e.message); rl.close(); });
