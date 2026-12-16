/**
 * Test Firecrawl API bypass Cloudflare on Mobilism registration page.
 * 
 * Usage:
 *   $env:FIRECRAWL_API_KEY="fc-xxxxx"; node tests/test_firecrawl_mobilism.js
 */

const { FirecrawlClient } = require('@mendable/firecrawl-js');

const API_KEY = process.env.FIRECRAWL_API_KEY;
if (!API_KEY) {
  console.error('❌ FIRECRAWL_API_KEY not set!');
  process.exit(1);
}

const app = new FirecrawlClient({ apiKey: API_KEY });
const REGISTER_URL = 'https://forum.mobilism.me/ucp.php?mode=register';

async function test1_SimpleScrape() {
  console.log('\n' + '═'.repeat(60));
  console.log('TEST 1: Simple Scrape — Bypass Cloudflare check');
  console.log('═'.repeat(60));
  console.log(`URL: ${REGISTER_URL}\nScraping...\n`);

  try {
    const result = await app.scrape(REGISTER_URL, {
      formats: ['html', 'markdown'],
      waitFor: 5000,
    });

    const html = result.html || '';
    const markdown = result.markdown || '';
    const statusCode = result.metadata?.statusCode;

    console.log(`  Status Code: ${statusCode}`);
    console.log(`  HTML length: ${html.length} bytes`);
    console.log(`  Markdown length: ${markdown.length} bytes`);

    const htmlLower = html.toLowerCase();
    const isCFBlocked =
      htmlLower.includes('just a moment') ||
      (htmlLower.includes('cloudflare') && htmlLower.includes('challenge')) ||
      htmlLower.includes('cf-challenge') ||
      htmlLower.includes('turnstile');

    const hasRegForm =
      htmlLower.includes('form_token') ||
      htmlLower.includes('creation_time') ||
      htmlLower.includes('i agree to these terms') ||
      htmlLower.includes('board rules');

    console.log(`\n  Cloudflare blocked: ${isCFBlocked ? '❌ YES' : '✅ NO'}`);
    console.log(`  Registration form found: ${hasRegForm ? '✅ YES' : '❌ NO'}`);

    if (isCFBlocked) {
      console.log('\n  ⚠️  CF blocking. HTML preview:');
      console.log('  ' + html.substring(0, 500).replace(/\n/g, '\n  '));
    } else if (hasRegForm) {
      console.log('\n  ✅ SUCCESS — CF bypassed! Registration page loaded.');
      const tokenMatch = html.match(/name="form_token"\s+value="([^"]+)"/);
      const timeMatch = html.match(/name="creation_time"\s+value="([^"]+)"/);
      console.log(`  form_token: ${tokenMatch ? tokenMatch[1].substring(0, 20) + '...' : 'not found'}`);
      console.log(`  creation_time: ${timeMatch ? timeMatch[1] : 'not found'}`);
    } else {
      console.log('\n  ⚠️  No CF block but form not detected. Preview:');
      console.log('  ' + (markdown || html).substring(0, 600).replace(/\n/g, '\n  '));
    }

    return !isCFBlocked && hasRegForm;
  } catch (err) {
    console.log(`❌ Error: ${err.message}`);
    if (err.response) console.log('  Response:', JSON.stringify(err.response).substring(0, 300));
    return false;
  }
}

async function test2_ScrapeWithActions() {
  console.log('\n' + '═'.repeat(60));
  console.log('TEST 2: Scrape with Actions — Agree to Terms');
  console.log('═'.repeat(60));
  console.log(`URL: ${REGISTER_URL}\nScraping with click "I agree"...\n`);

  try {
    const result = await app.scrape(REGISTER_URL, {
      formats: ['html'],
      waitFor: 5000,
      actions: [
        { type: 'wait', milliseconds: 3000 },
        { type: 'click', selector: 'input[name="agreed"]' },
        { type: 'wait', milliseconds: 3000 },
      ],
    });

    const html = result.html || '';
    const htmlLower = html.toLowerCase();

    console.log(`  HTML length: ${html.length} bytes`);

    const isCFBlocked = htmlLower.includes('just a moment') || 
      (htmlLower.includes('cloudflare') && htmlLower.includes('challenge'));

    const hasPhase2 =
      htmlLower.includes('qa_confirm_id') ||
      htmlLower.includes('qa_answer') ||
      htmlLower.includes('new_password');

    const hasTokens = htmlLower.includes('form_token') && htmlLower.includes('creation_time');

    console.log(`  Cloudflare blocked: ${isCFBlocked ? '❌ YES' : '✅ NO'}`);
    console.log(`  Phase 2 form: ${hasPhase2 ? '✅ YES' : '❌ NO'}`);
    console.log(`  Form tokens: ${hasTokens ? '✅ YES' : '❌ NO'}`);

    if (hasPhase2 && hasTokens) {
      console.log('\n  ✅ SUCCESS — Phase 2 form loaded!');

      const captchaMatch = html.match(/label[^>]*for=["'](?:qa_)?answer["'][^>]*>([\s\S]*?)<\/label/i);
      if (captchaMatch) {
        const question = captchaMatch[1].replace(/<[^>]+>/g, '').trim();
        console.log(`  CAPTCHA question: "${question}"`);
      }

      const qaMatch = html.match(/name="qa_confirm_id"\s+value="([^"]+)"/);
      console.log(`  qa_confirm_id: ${qaMatch ? qaMatch[1] : 'not found'}`);
    } else if (!isCFBlocked) {
      console.log('\n  ⚠️  CF bypassed but Phase 2 not loaded. HTML preview:');
      console.log('  ' + html.substring(0, 500).replace(/\n/g, '\n  '));
    }

    return !isCFBlocked && hasPhase2;
  } catch (err) {
    console.log(`❌ Error: ${err.message}`);
    return false;
  }
}

async function main() {
  console.log('🔥 Firecrawl × Mobilism — Cloudflare Bypass Test');
  console.log(`API Key: ${API_KEY.substring(0, 8)}...${API_KEY.slice(-4)}`);

  const r1 = await test1_SimpleScrape();
  const r2 = await test2_ScrapeWithActions();

  console.log('\n' + '═'.repeat(60));
  console.log('RESULTS');
  console.log('═'.repeat(60));
  console.log(`  Test 1 (Simple Scrape):     ${r1 ? '✅ PASS' : '❌ FAIL'}`);
  console.log(`  Test 2 (Actions — Agree):   ${r2 ? '✅ PASS' : '❌ FAIL'}`);
  console.log('═'.repeat(60));

  if (r1 && r2) {
    console.log('\n🎉 Firecrawl can bypass CF + load registration form!');
    console.log('   → Ready to integrate into auto-register flow.');
  } else if (r1) {
    console.log('\n⚠️  Basic scrape works but actions need tuning.');
  } else {
    console.log('\n❌ Firecrawl cannot bypass CF on Mobilism.');
  }
}

main().catch(console.error);
