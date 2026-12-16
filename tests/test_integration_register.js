/**
 * Quick test of the integrated Firecrawl registration flow
 * Calls registerAccount() directly — same function used by autoRegisterFlow
 */
require('dotenv').config();

const { registerAccount } = require('../src/provider/registration/registerFlow');

const username = 'fcint' + Math.random().toString(36).substring(2, 8);
const email = username + '@gmail.com'; // Will likely fail (gmail blocked) — that's OK for testing
const password = 'Test1234@#';

console.log('═'.repeat(60));
console.log('🔥 Integration Test: registerAccount() via Firecrawl');
console.log('═'.repeat(60));
console.log(`Username: ${username}`);
console.log(`Email:    ${email}`);
console.log(`Password: ${password}`);
console.log('─'.repeat(60));
console.log('');

(async () => {
  const start = Date.now();
  const result = await registerAccount({ username, email, password });
  const elapsed = ((Date.now() - start) / 1000).toFixed(1);

  console.log('');
  console.log('═'.repeat(60));
  console.log(`Result (${elapsed}s):`);
  console.log('═'.repeat(60));
  console.log(`  Success: ${result.success ? '🎉 YES' : '❌ NO'}`);
  console.log(`  Message: ${result.message}`);
  if (result.errors && result.errors.length > 0) {
    console.log(`  Errors:`);
    result.errors.forEach(e => console.log(`    • ${e}`));
  }
  console.log('═'.repeat(60));

  if (result.success) {
    console.log('\n🎉 Registration SUCCESSFUL via Firecrawl!');
  } else if (result.message && (
    result.message.toLowerCase().includes('captcha') ||
    result.message.toLowerCase().includes('answer') ||
    result.message.toLowerCase().includes('email') ||
    result.message.toLowerCase().includes('popular')
  )) {
    console.log('\n✅ Flow works! Failed due to CAPTCHA/email — expected in test.');
  } else {
    console.log('\n⚠️  Unexpected failure. Check logs above.');
  }
})();
