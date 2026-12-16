#!/usr/bin/env node
/**
 * ═══════════════════════════════════════════════════════════════════
 *  Gemini API Key Diagnostic Script
 * ═══════════════════════════════════════════════════════════════════
 *
 *  Tests a Google AI Studio API key against the official
 *  generativelanguage.googleapis.com endpoint with detailed
 *  error logging to isolate the root cause of 403 errors.
 *
 *  Usage:
 *    node tests/test_gemini_api.js
 *    node tests/test_gemini_api.js YOUR_API_KEY_HERE
 *    GEMINI_API_KEY=xxx node tests/test_gemini_api.js
 *
 *  Checks performed:
 *    1. API Key format validation
 *    2. List available models (GET /v1beta/models)
 *    3. generateContent call (POST)
 *    4. Geoblocking / regional restriction detection
 * ═══════════════════════════════════════════════════════════════════
 */

require('dotenv').config();

const API_BASE = 'https://generativelanguage.googleapis.com';
const MODEL = 'gemini-2.5-flash';

// ─── Resolve API key ────────────────────────────────────
const API_KEY = process.argv[2] || process.env.GEMINI_API_KEY || '';

// ─── Helpers ────────────────────────────────────────────
function separator(title) {
  console.log(`\n${'─'.repeat(60)}`);
  console.log(`  ${title}`);
  console.log('─'.repeat(60));
}

async function safeFetch(url, options = {}) {
  const res = await fetch(url, options);
  const contentType = res.headers.get('content-type') || '';
  let body;
  if (contentType.includes('application/json')) {
    body = await res.json();
  } else {
    body = await res.text();
  }
  return { status: res.status, ok: res.ok, body, headers: res.headers };
}

function printGoogleError(body) {
  if (typeof body === 'string') {
    console.log('  Raw response:', body.substring(0, 500));
    return;
  }
  const err = body?.error;
  if (!err) {
    console.log('  Response body:', JSON.stringify(body, null, 2).substring(0, 1000));
    return;
  }
  console.log(`  error.code:    ${err.code}`);
  console.log(`  error.status:  ${err.status}`);
  console.log(`  error.message: ${err.message}`);
  if (err.details && err.details.length > 0) {
    console.log('  error.details:');
    err.details.forEach((d, i) => {
      console.log(`    [${i}] ${JSON.stringify(d)}`);
    });
  }
}

function diagnose403(body) {
  const msg = (body?.error?.message || '').toLowerCase();
  const status = (body?.error?.status || '').toUpperCase();

  console.log('\n  ╔══════════════════════════════════════════════════════╗');
  console.log('  ║  🔍  403 ROOT CAUSE ANALYSIS                        ║');
  console.log('  ╚══════════════════════════════════════════════════════╝\n');

  if (msg.includes('api key not valid') || msg.includes('invalid')) {
    console.log('  ❌ CAUSE: API Key is INVALID or REVOKED.');
    console.log('     → Go to https://aistudio.google.com/apikey');
    console.log('     → Generate a new key or check if this one was deleted.');
    console.log('     → Valid keys typically start with "AIzaSy..."');
  } else if (msg.includes('denied') || msg.includes('permission')) {
    console.log('  ❌ CAUSE: PROJECT ACCESS DENIED.');
    console.log('     This usually means one of:');
    console.log('');
    console.log('     1. 🌍 GEOBLOCKING (most likely for Vietnam/VN users):');
    console.log('        Google Gemini API is NOT available in all countries.');
    console.log('        Vietnam (your timezone: UTC+7) is NOT in the');
    console.log('        supported regions list as of 2024.');
    console.log('        → FIX: Use a VPN/proxy to a supported region (US, JP, etc.)');
    console.log('        → Or use Google Cloud with a billing-enabled project');
    console.log('');
    console.log('     2. 🔑 API Key is linked to a GCP project that has the');
    console.log('        "Generative Language API" DISABLED.');
    console.log('        → Go to: https://console.cloud.google.com/apis/library');
    console.log('        → Search for "Generative Language API" and ENABLE it.');
    console.log('');
    console.log('     3. 🚫 API Key restrictions (HTTP referrer, IP whitelist)');
    console.log('        → Check: https://console.cloud.google.com/apis/credentials');
  } else if (msg.includes('quota') || msg.includes('rate') || status === 'RESOURCE_EXHAUSTED') {
    console.log('  ⚠️  CAUSE: QUOTA EXHAUSTED or RATE LIMITED.');
    console.log('     → Wait a few minutes and retry.');
    console.log('     → Check quota: https://console.cloud.google.com/apis/api/generativelanguage.googleapis.com/quotas');
  } else if (msg.includes('billing') || msg.includes('payment')) {
    console.log('  💳 CAUSE: Billing not enabled on the GCP project.');
    console.log('     → Enable billing: https://console.cloud.google.com/billing');
  } else {
    console.log('  ❓ CAUSE: Unknown. Full error details above.');
    console.log('     Common causes for 403:');
    console.log('     • Geoblocking (Vietnam, China, EU restrictions)');
    console.log('     • Invalid/revoked API key');
    console.log('     • API not enabled on GCP project');
    console.log('     • API key IP/referrer restrictions');
  }

  console.log('\n  ──────────────────────────────────────────────────────');
  console.log('  🌐 GEOBLOCKING REMINDER:');
  console.log('  Your local time is UTC+7 (likely Vietnam).');
  console.log('  Google AI Studio / Gemini API has regional restrictions.');
  console.log('  If all else fails, try running this script through a');
  console.log('  US/Japan VPN or from a Google Cloud Shell instance:');
  console.log('  → https://shell.cloud.google.com');
  console.log('  ──────────────────────────────────────────────────────');
}

// ═══════════════════════════════════════════════════════════
//  TEST 1: API Key Format Validation
// ═══════════════════════════════════════════════════════════
function test1_keyFormat() {
  separator('TEST 1: API Key Format Validation');

  if (!API_KEY) {
    console.log('  ❌ No API key provided!');
    console.log('     Usage: node tests/test_gemini_api.js YOUR_KEY');
    console.log('     Or set GEMINI_API_KEY in .env');
    process.exit(1);
  }

  console.log(`  Key length:  ${API_KEY.length} chars`);
  console.log(`  Key prefix:  ${API_KEY.substring(0, 8)}...`);
  console.log(`  Key suffix:  ...${API_KEY.substring(API_KEY.length - 4)}`);

  // Standard Google AI Studio keys start with AIzaSy and are 39 chars
  if (API_KEY.startsWith('AIzaSy') && API_KEY.length === 39) {
    console.log('  ✅ Format: Standard Google AI Studio key (AIzaSy...)');
  } else if (API_KEY.startsWith('AQ.') || API_KEY.startsWith('AQ ')) {
    console.log('  ⚠️  Format: UNUSUAL — starts with "AQ." prefix.');
    console.log('     Standard AI Studio keys start with "AIzaSy" (39 chars).');
    console.log('     This might be a Cloud API key or an OAuth token, NOT an AI Studio key.');
    console.log('     → Double-check at: https://aistudio.google.com/apikey');
  } else if (API_KEY.length < 20) {
    console.log('  ❌ Format: Key seems too short. Likely truncated or wrong.');
  } else {
    console.log(`  ⚠️  Format: Non-standard key format (not AIzaSy prefix).`);
    console.log('     Might still work, but verify at https://aistudio.google.com/apikey');
  }

  return true;
}

// ═══════════════════════════════════════════════════════════
//  TEST 2: List Models (lightweight auth check)
// ═══════════════════════════════════════════════════════════
async function test2_listModels() {
  separator('TEST 2: List Available Models (auth check)');

  const url = `${API_BASE}/v1beta/models?key=${API_KEY}`;
  console.log(`  GET ${API_BASE}/v1beta/models?key=***`);

  try {
    const { status, ok, body } = await safeFetch(url);
    console.log(`  HTTP Status: ${status}`);

    if (ok) {
      const models = body?.models || [];
      const geminiModels = models
        .filter(m => m.name?.includes('gemini'))
        .map(m => m.name)
        .slice(0, 10);
      console.log(`  ✅ Auth OK — ${models.length} models available`);
      console.log(`  Gemini models: ${geminiModels.join(', ') || 'none found'}`);

      // Check if our target model exists
      const hasTarget = models.some(m => m.name?.includes(MODEL));
      if (hasTarget) {
        console.log(`  ✅ Target model "${MODEL}" is available`);
      } else {
        console.log(`  ⚠️  Target model "${MODEL}" NOT found in model list`);
        console.log(`     Available gemini models: ${geminiModels.join(', ')}`);
      }
      return true;
    } else {
      console.log('  ❌ FAILED');
      printGoogleError(body);
      if (status === 403) diagnose403(body);
      return false;
    }
  } catch (err) {
    console.log(`  ❌ Network error: ${err.message}`);
    return false;
  }
}

// ═══════════════════════════════════════════════════════════
//  TEST 3: generateContent (actual API call)
// ═══════════════════════════════════════════════════════════
async function test3_generateContent() {
  separator(`TEST 3: generateContent (${MODEL})`);

  const url = `${API_BASE}/v1beta/models/${MODEL}:generateContent?key=${API_KEY}`;
  console.log(`  POST ${API_BASE}/v1beta/models/${MODEL}:generateContent?key=***`);

  // Strict Google Generative Language API schema
  const payload = {
    contents: [
      {
        parts: [
          {
            text: 'What is the capital of France? Reply with one word only.',
          },
        ],
      },
    ],
    generationConfig: {
      temperature: 0,
      maxOutputTokens: 20,
    },
  };

  console.log('  Payload schema: Google GenAI (contents/parts/text) ✓');

  try {
    const { status, ok, body } = await safeFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    console.log(`  HTTP Status: ${status}`);

    if (ok) {
      const answer = body?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      console.log(`  ✅ SUCCESS!`);
      console.log(`  Model response: "${answer.trim()}"`);
      console.log(`  Usage: ${JSON.stringify(body?.usageMetadata || {})}`);
      return true;
    } else {
      console.log('  ❌ FAILED');
      printGoogleError(body);
      if (status === 403) diagnose403(body);
      if (status === 400) {
        console.log('\n  💡 400 = Bad Request. Payload might be malformed.');
        console.log('     Or the model name is incorrect.');
      }
      if (status === 429) {
        console.log('\n  ⚠️  429 = Rate limited. Wait and retry.');
      }
      return false;
    }
  } catch (err) {
    console.log(`  ❌ Network error: ${err.message}`);
    return false;
  }
}

// ═══════════════════════════════════════════════════════════
//  TEST 4: IP Geolocation Check
// ═══════════════════════════════════════════════════════════
async function test4_geoCheck() {
  separator('TEST 4: Your IP Geolocation');

  try {
    const { ok, body } = await safeFetch('https://ipinfo.io/json');
    if (ok) {
      console.log(`  IP:      ${body.ip}`);
      console.log(`  City:    ${body.city}`);
      console.log(`  Region:  ${body.region}`);
      console.log(`  Country: ${body.country}`);
      console.log(`  Org:     ${body.org}`);

      const blocked = ['VN', 'CN', 'RU', 'IR', 'KP', 'CU', 'SY'];
      if (blocked.includes(body.country)) {
        console.log(`\n  🚨 WARNING: Country "${body.country}" is likely GEOBLOCKED`);
        console.log('     by Google AI Studio / Gemini API.');
        console.log('     → Use a VPN to US, Japan, Singapore, or another supported region.');
        console.log('     → Or use Google Cloud Shell: https://shell.cloud.google.com');
      } else {
        console.log(`\n  ✅ Country "${body.country}" should be supported.`);
      }
    }
  } catch (err) {
    console.log(`  ⚠️  Could not check geolocation: ${err.message}`);
  }
}

// ═══════════════════════════════════════════════════════════
//  MAIN
// ═══════════════════════════════════════════════════════════
(async () => {
  console.log('╔══════════════════════════════════════════════════════════╗');
  console.log('║        Gemini API Key Diagnostic Tool v1.0              ║');
  console.log('║        Tests: Format → Auth → Generate → GeoIP         ║');
  console.log('╚══════════════════════════════════════════════════════════╝');

  test1_keyFormat();
  const authOk = await test2_listModels();
  if (authOk) {
    await test3_generateContent();
  }
  await test4_geoCheck();

  separator('SUMMARY');
  if (!authOk) {
    console.log('  ❌ API Key authentication FAILED at the model-list step.');
    console.log('     Fix the key or connectivity issue before testing generateContent.');
  }
  console.log('  Done.\n');
})();
