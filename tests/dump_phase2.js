// Dump Phase 2 HTML to file for inspection
const { FirecrawlClient } = require('@mendable/firecrawl-js');
const fs = require('fs');
const app = new FirecrawlClient({ apiKey: process.env.FIRECRAWL_API_KEY });

(async () => {
  const result = await app.scrape('https://forum.mobilism.me/ucp.php?mode=register', {
    formats: ['html'],
    waitFor: 5000,
    actions: [
      { type: 'wait', milliseconds: 2000 },
      { type: 'click', selector: '#agreed' },
      { type: 'wait', milliseconds: 3000 },
    ],
  });

  const html = result.html || '';
  fs.writeFileSync('tests/mobilism_phase2_dump.html', html);
  console.log('Saved', html.length, 'bytes to tests/mobilism_phase2_dump.html');

  // Search for hidden inputs
  const hiddenInputs = html.match(/<input[^>]*type=["']hidden["'][^>]*>/gi) || [];
  console.log('\n=== Hidden inputs ===');
  hiddenInputs.forEach(h => console.log(h));

  // Search for all inputs with name
  const namedInputs = html.match(/<input[^>]*name=["'][^"']+["'][^>]*>/gi) || [];
  console.log('\n=== All named inputs ===');
  namedInputs.forEach(h => console.log(h));

  // Search for label with "answer" or captcha
  const labels = html.match(/<label[^>]*>([\s\S]*?)<\/label>/gi) || [];
  console.log('\n=== Labels ===');
  labels.forEach(l => {
    const text = l.replace(/<[^>]+>/g, '').trim();
    if (text.length > 0 && text.length < 200) console.log(text);
  });

  // Search for select/textarea
  const selects = html.match(/<select[^>]*name=["'][^"']+["'][^>]*>/gi) || [];
  console.log('\n=== Selects ===');
  selects.forEach(s => console.log(s));
})().catch(e => console.error('Error:', e.message));
