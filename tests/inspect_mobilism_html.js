// Quick inspect of Mobilism registration HTML via Firecrawl
const { FirecrawlClient } = require('@mendable/firecrawl-js');
const app = new FirecrawlClient({ apiKey: process.env.FIRECRAWL_API_KEY });

(async () => {
  const r = await app.scrape('https://forum.mobilism.me/ucp.php?mode=register', {
    formats: ['html'],
    waitFor: 5000,
  });
  const html = r.html || '';
  console.log('HTML length:', html.length);

  // Find agree/submit elements
  const agreeMatches = html.match(/<(input|button)[^>]*(agree|submit|Accept)[^>]*>/gi) || [];
  console.log('\n=== Agree/Submit elements ===');
  agreeMatches.forEach(m => console.log(m));

  // Find form_token and creation_time
  const ftMatch = html.match(/name=["']form_token["']\s*value=["']([^"']+)["']/i);
  const ctMatch = html.match(/name=["']creation_time["']\s*value=["']([^"']+)["']/i);
  console.log('\nform_token:', ftMatch ? ftMatch[1].substring(0, 20) + '...' : 'NOT FOUND');
  console.log('creation_time:', ctMatch ? ctMatch[1] : 'NOT FOUND');

  // Show context around "agree"
  const idx = html.toLowerCase().indexOf('agree');
  if (idx > 0) {
    console.log('\n=== HTML around "agree" ===');
    console.log(html.substring(Math.max(0, idx - 300), idx + 400));
  }

  // Also show first 2000 chars for overview
  console.log('\n=== Full HTML (first 2000 chars) ===');
  console.log(html.substring(0, 2000));
})().catch(e => console.error('Error:', e.message));
