/**
 * Quick test: try all available models on cliproxy with a CAPTCHA question.
 */
require('dotenv').config();

const baseUrl = process.env.AI_BASE_URL;
const apiKey = process.env.AI_API_KEY;
const question = 'Which of the following is not a European capital? Paris, Berlin, Washington.';
const models = ['Gemini 2.5 Flash', 'Gemini 2.0 Flash', 'Gemini 3 Flash Preview', 'claude-sonnet-4-6', 'claude-opus-4-6'];

async function testModel(model) {
  const start = Date.now();
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        max_tokens: 50,
        temperature: 0,
        messages: [
          { role: 'system', content: 'Reply with the answer ONLY, one word.' },
          { role: 'user', content: question },
        ],
      }),
    });
    const ms = Date.now() - start;
    if (res.ok) {
      const data = await res.json();
      const answer = (data.choices?.[0]?.message?.content || '').trim();
      console.log(`  ✅ ${model.padEnd(25)} → "${answer}" (${ms}ms)`);
      return true;
    } else {
      const text = await res.text();
      const msg = JSON.parse(text)?.error?.message?.substring(0, 60) || text.substring(0, 60);
      console.log(`  ❌ ${model.padEnd(25)} → ${res.status}: ${msg} (${ms}ms)`);
      return false;
    }
  } catch (e) {
    console.log(`  ❌ ${model.padEnd(25)} → ${e.message.substring(0, 60)}`);
    return false;
  }
}

(async () => {
  console.log('Testing all cliproxy models...');
  console.log(`Question: "${question}"\n`);
  for (const m of models) {
    await testModel(m);
  }
  console.log('\nDone.');
})();
