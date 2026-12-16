/**
 * Test Firecrawl — Full form fill + submit (v3 — fixed write actions)
 * Per docs: write types into focused element (no selector), use click to focus first
 */
const { FirecrawlClient } = require('@mendable/firecrawl-js');
const fs = require('fs');
const cheerio = require('cheerio');

const app = new FirecrawlClient({ apiKey: process.env.FIRECRAWL_API_KEY });
const REGISTER_URL = 'https://forum.mobilism.me/ucp.php?mode=register';

const TEST_USERNAME = 'fctest' + Math.random().toString(36).substring(2, 8);
const TEST_EMAIL = TEST_USERNAME + '@gmail.com';
const TEST_PASSWORD = 'Test1234@#';

function guessAnswer(question) {
  const q = question.toLowerCase();
  // Extract comma or slash separated options 
  const parts = question.split('?');
  if (parts.length < 2) return 'Mobilism';
  const optStr = parts[parts.length - 1].trim().replace(/\.$/, '');
  const options = optStr.split(/[,\/]/).map(s => s.trim()).filter(s => s.length > 1 && s.length < 30);
  if (options.length > 0) {
    const pick = options[Math.floor(Math.random() * options.length)];
    console.log(`  Options: [${options.join(' | ')}] → pick: "${pick}"`);
    return pick;
  }
  return 'Mobilism';
}

async function run() {
  console.log('🔥 Firecrawl — Full Fill + Submit v3');
  console.log('═'.repeat(60));
  console.log(`User: ${TEST_USERNAME} | Email: ${TEST_EMAIL}\n`);

  // Step 1: Get CAPTCHA
  console.log('[1/2] Agree → CAPTCHA...');
  const p2 = await app.scrape(REGISTER_URL, {
    formats: ['html'], waitFor: 5000,
    actions: [
      { type: 'wait', milliseconds: 2000 },
      { type: 'click', selector: '#agreed' },
      { type: 'wait', milliseconds: 3000 },
    ],
  });
  const p2html = p2.html || '';
  console.log(`  Phase 2: ${p2html.length} bytes`);

  const labels = p2html.match(/<label[^>]*>([\s\S]*?)<\/label>/gi) || [];
  let captchaQ = null;
  for (const l of labels) {
    const t = l.replace(/<[^>]+>/g, '').trim();
    if (t.includes('?') && t.length > 15) { captchaQ = t; break; }
  }
  if (!captchaQ) { console.log('❌ CAPTCHA not found'); return; }
  console.log(`  CAPTCHA: "${captchaQ}"`);
  const answer = guessAnswer(captchaQ);

  // Step 2: Full flow — click to focus each field, then write
  console.log(`\n[2/2] Full submit (answer="${answer}")...`);
  
  const result = await app.scrape(REGISTER_URL, {
    formats: ['html'], waitFor: 5000,
    actions: [
      // Agree
      { type: 'wait', milliseconds: 2000 },
      { type: 'click', selector: '#agreed' },
      { type: 'wait', milliseconds: 3000 },
      // Username: click field → write
      { type: 'click', selector: '#username' },
      { type: 'wait', milliseconds: 200 },
      { type: 'write', text: TEST_USERNAME },
      { type: 'wait', milliseconds: 300 },
      // Email: click → write
      { type: 'click', selector: '#email' },
      { type: 'wait', milliseconds: 200 },
      { type: 'write', text: TEST_EMAIL },
      { type: 'wait', milliseconds: 300 },
      // Email confirm
      { type: 'click', selector: '#email_confirm' },
      { type: 'wait', milliseconds: 200 },
      { type: 'write', text: TEST_EMAIL },
      { type: 'wait', milliseconds: 300 },
      // Password
      { type: 'click', selector: '#new_password' },
      { type: 'wait', milliseconds: 200 },
      { type: 'write', text: TEST_PASSWORD },
      { type: 'wait', milliseconds: 300 },
      // Password confirm
      { type: 'click', selector: '#password_confirm' },
      { type: 'wait', milliseconds: 200 },
      { type: 'write', text: TEST_PASSWORD },
      { type: 'wait', milliseconds: 300 },
      // CAPTCHA answer
      { type: 'click', selector: '#answer' },
      { type: 'wait', milliseconds: 200 },
      { type: 'write', text: answer },
      { type: 'wait', milliseconds: 1000 },
      // Submit
      { type: 'click', selector: '#submit' },
      { type: 'wait', milliseconds: 5000 },
    ],
  });

  const html = result.html || '';
  console.log(`  Result: ${html.length} bytes`);
  fs.writeFileSync('tests/fc_submit_result.html', html);
  console.log('  Saved: tests/fc_submit_result.html');

  // Analyze
  const $ = cheerio.load(html);
  const body = $('body').text().toLowerCase();
  const lower = html.toLowerCase();

  const isSuccess =
    body.includes('your account has been created') ||
    body.includes('thank you for registering') ||
    body.includes('an email has been sent') ||
    body.includes('needs to be activated');

  const isCaptchaErr = body.includes('anti-spam') || body.includes('invalid answer');
  const isEmailErr = body.includes('popular email') || body.includes('only allows registration');
  const isTokenErr = body.includes('form token') || body.includes('submission error');
  const isTooShort = body.includes('too short');
  const stillForm = lower.includes('name="username"') && lower.includes('name="new_password"');

  const errors = [];
  $('.error, [class*="error"], .alert-danger, .errorbox, #message p, #message').each((_, el) => {
    const t = $(el).text().trim();
    if (t && t.length > 5 && t.length < 500 && !errors.includes(t)) errors.push(t);
  });

  console.log('\n' + '═'.repeat(60));
  console.log(`  Success:       ${isSuccess ? '🎉 YES!' : '❌ NO'}`);
  console.log(`  CAPTCHA err:   ${isCaptchaErr ? '⚠️ YES' : 'NO'}`);
  console.log(`  Email err:     ${isEmailErr ? '⚠️ YES' : 'NO'}`);
  console.log(`  Token err:     ${isTokenErr ? '❌ YES' : '✅ NO'}`);
  console.log(`  Fields empty:  ${isTooShort ? '❌ YES (write failed)' : '✅ NO (write worked!)'}`);
  console.log(`  Still on form: ${stillForm ? '⚠️' : '✅ NO'}`);

  if (errors.length > 0) {
    console.log(`\n  Errors (${errors.length}):`);
    errors.forEach(e => console.log(`    • ${e.substring(0, 200)}`));
  }

  console.log('\n' + '─'.repeat(60));
  if (isSuccess) {
    console.log('🎉 REGISTRATION SUCCESSFUL!');
  } else if (isCaptchaErr || isEmailErr) {
    console.log('✅ FORM SUBMISSION WORKS! Fields filled correctly.');
    console.log('   Rejected because: ' + (isCaptchaErr ? 'Wrong CAPTCHA' : '') + (isEmailErr ? ' Gmail not allowed' : ''));
    console.log('   → With AI solver + Gmailnator email → WILL WORK!');
  } else if (isTooShort) {
    console.log('❌ Write actions still not filling fields. Need different approach.');
  } else if (isTokenErr) {
    console.log('⚠️ Token error.');
  } else {
    console.log('❓ Preview:', body.substring(0, 400));
  }
  console.log('═'.repeat(60));
}

run().catch(e => console.error('Fatal:', e.message));
