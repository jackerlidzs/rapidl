/**
 * Test Firecrawl — Full 2-phase registration flow on Mobilism
 * 
 * Phase 1: Scrape terms page → click "I agree" button → get Phase 2 HTML
 * Phase 2: Check if registration form with CAPTCHA is loaded
 */
const { FirecrawlClient } = require('@mendable/firecrawl-js');
const app = new FirecrawlClient({ apiKey: process.env.FIRECRAWL_API_KEY });

const REGISTER_URL = 'https://forum.mobilism.me/ucp.php?mode=register';

async function testPhase1And2() {
  console.log('═'.repeat(60));
  console.log('TEST: Scrape + Click "I agree" → Phase 2 form');
  console.log('═'.repeat(60));

  // Method A: Use actions to click the agree button
  console.log('\n--- Method A: Scrape with actions (click #agreed) ---');
  try {
    const result = await app.scrape(REGISTER_URL, {
      formats: ['html'],
      waitFor: 5000,
      actions: [
        { type: 'wait', milliseconds: 2000 },
        { type: 'click', selector: '#agreed' },
        { type: 'wait', milliseconds: 3000 },
      ],
    });

    const html = result.html || '';
    console.log('  HTML length:', html.length, 'bytes');
    analyzePhase2(html, 'A');
  } catch (err) {
    console.log('  ❌ Error:', err.message);
  }

  // Method B: Try button[name="agreed"]
  console.log('\n--- Method B: Scrape with actions (button[name="agreed"]) ---');
  try {
    const result = await app.scrape(REGISTER_URL, {
      formats: ['html'],
      waitFor: 5000,
      actions: [
        { type: 'wait', milliseconds: 2000 },
        { type: 'click', selector: 'button[name="agreed"]' },
        { type: 'wait', milliseconds: 3000 },
      ],
    });

    const html = result.html || '';
    console.log('  HTML length:', html.length, 'bytes');
    analyzePhase2(html, 'B');
  } catch (err) {
    console.log('  ❌ Error:', err.message);
  }

  // Method C: Try the interact API for stateful session
  console.log('\n--- Method C: Interact API (stateful session) ---');
  try {
    // Step 1: Initial scrape to get scrapeId
    const scrapeResult = await app.scrape(REGISTER_URL, {
      formats: ['html'],
      waitFor: 5000,
    });

    if (scrapeResult.scrapeId) {
      console.log('  scrapeId:', scrapeResult.scrapeId);

      // Step 2: Interact — click agree
      const interactResult = await app.interact(scrapeResult.scrapeId, {
        prompt: 'Click the green "I agree to these terms" button to accept the terms and proceed to the registration form.',
      });

      const html = interactResult.html || interactResult.content || '';
      console.log('  Interact HTML length:', html.length, 'bytes');
      analyzePhase2(html, 'C');
    } else {
      console.log('  ⚠️  No scrapeId returned — interact API not available');
      console.log('  Available keys:', Object.keys(scrapeResult).join(', '));
    }
  } catch (err) {
    console.log('  ❌ Interact Error:', err.message);
  }
}

function analyzePhase2(html, label) {
  const lower = html.toLowerCase();
  const isCF = lower.includes('just a moment') || (lower.includes('cloudflare') && lower.includes('challenge'));
  const hasFormToken = lower.includes('form_token');
  const hasCreationTime = lower.includes('creation_time');
  const hasQaConfirmId = lower.includes('qa_confirm_id');
  const hasQaAnswer = lower.includes('qa_answer') || lower.includes('answer');
  const hasUsername = lower.includes('name="username"') || lower.includes("name='username'");
  const hasPassword = lower.includes('new_password');
  const hasEmail = lower.includes('name="email"') || lower.includes("name='email'");
  const stillTerms = lower.includes('i agree to these terms');

  console.log(`  [${label}] CF blocked: ${isCF ? '❌' : '✅ NO'}`);
  console.log(`  [${label}] Still on terms page: ${stillTerms ? '⚠️ YES' : '✅ NO'}`);
  console.log(`  [${label}] form_token: ${hasFormToken ? '✅' : '❌'}`);
  console.log(`  [${label}] creation_time: ${hasCreationTime ? '✅' : '❌'}`);
  console.log(`  [${label}] qa_confirm_id: ${hasQaConfirmId ? '✅' : '❌'}`);
  console.log(`  [${label}] qa_answer: ${hasQaAnswer ? '✅' : '❌'}`);
  console.log(`  [${label}] username field: ${hasUsername ? '✅' : '❌'}`);
  console.log(`  [${label}] password field: ${hasPassword ? '✅' : '❌'}`);
  console.log(`  [${label}] email field: ${hasEmail ? '✅' : '❌'}`);

  if (hasQaConfirmId && hasFormToken) {
    console.log(`  [${label}] 🎉 Phase 2 LOADED — Registration form with CAPTCHA ready!`);
    
    // Extract CAPTCHA question
    const captchaMatch = html.match(/label[^>]*for=["'](?:qa_)?answer["'][^>]*>([\s\S]*?)<\/label/i);
    if (captchaMatch) {
      const q = captchaMatch[1].replace(/<[^>]+>/g, '').trim();
      console.log(`  [${label}] CAPTCHA: "${q}"`);
    }
  } else if (!stillTerms && hasFormToken) {
    console.log(`  [${label}] Partial Phase 2 — navigated but form incomplete`);
    // Show preview
    console.log(`  [${label}] Preview: ${html.substring(0, 500)}`);
  }
}

testPhase1And2().catch(console.error);
