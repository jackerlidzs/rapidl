/**
 * Test FULL automated registration flow:
 *   Phase 1+2: Firecrawl scrape + agree → extract CAPTCHA + scrapeId
 *   Phase 3:   AI solver (Gemini/Claude via cliproxy)
 *   Phase 4:   Firecrawl interact → fill form + submit (SAME session)
 *
 * No manual input — fully automated.
 */
require('dotenv').config();

const { scrapeAndAgree, fillAndSubmit, stopSession } = require('../src/provider/http/firecrawlClient');
const { solveCaptcha } = require('../src/provider/ai/captchaSolver');
const { extractErrors, isSuccess } = require('../src/provider/parser/formParser');
const cheerio = require('cheerio');

const username = 'rapid' + Math.random().toString(36).substring(2, 8);
const email = username + '@gmail.com';
const password = 'Test1234@#';

(async () => {
  console.log('🤖 Fully Automated Registration Test');
  console.log('═'.repeat(50));
  console.log(`Username: ${username}`);
  console.log(`Email:    ${email}\n`);

  // Phase 1+2: Scrape + Agree → get CAPTCHA + scrapeId
  console.log('[1] Navigating + Agree (Firecrawl)...');
  const { html, scrapeId } = await scrapeAndAgree();
  console.log(`    HTML: ${html.length} bytes`);
  console.log(`    ScrapeId: ${scrapeId || 'NONE'}`);

  // Extract CAPTCHA
  const $ = cheerio.load(html);
  let captchaQ = null;
  $('label').each(function () {
    const t = $(this).text().trim();
    if (t.includes('?') && t.length > 15) { captchaQ = t; return false; }
  });

  if (!captchaQ) {
    console.log('❌ CAPTCHA not found in HTML');
    await stopSession(scrapeId);
    process.exit(1);
  }
  console.log(`    CAPTCHA: "${captchaQ}"`);

  // Phase 3: AI solver (immediately, no delay)
  console.log('\n[2] AI Solver...');
  const answer = await solveCaptcha(captchaQ);
  console.log(`    Answer: "${answer}"`);

  // Phase 4: Submit on SAME session (interact API)
  console.log('\n[3] Submitting on same session...');
  try {
    const result = await fillAndSubmit({
      username, email, password,
      qa_answer: answer,
      scrapeId,
    });
    console.log(`    Result: ${result.length} bytes`);

    // Cleanup
    await stopSession(scrapeId);

    // Analyze result
    if (isSuccess(result)) {
      console.log('\n🎉 REGISTRATION SUCCESSFUL!');
      console.log('   Check email for activation link.');
    } else {
      const errors = extractErrors(result);
      if (errors.length > 0) {
        console.log('\n⚠️ Errors:');
        errors.forEach(e => console.log(`   • ${e}`));
      } else {
        const $r = cheerio.load(result);
        const bodyText = $r('body').text().replace(/\s+/g, ' ').trim();
        console.log('\n❓ Result:', bodyText.substring(0, 500));
      }
    }
  } catch (err) {
    await stopSession(scrapeId);
    console.error('\n❌ Submit failed:', err.message);
  }
})().catch(e => console.error('Fatal:', e.message));
