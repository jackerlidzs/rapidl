/**
 * Test Mobilism dl.mobilism.org login & link generation.
 * 
 * Usage: 
 *   $env:CURLIMPERSONATE_PATH = "C:\Users\jacke\.cuimp\binaries\bin\curl-impersonate.exe"
 *   node tests/test_dl_mobilism.js
 */
const { curlImpersonate, buildCookieString, extractDownloadLink, extractFileInfo } = require('../src/shared/helpers');
const MOBILISM_DL_BASE = 'https://dl.mobilism.org/amember/downloader/downloader/app/bindex3.php';

process.env.CURLIMPERSONATE_PATH = process.env.CURLIMPERSONATE_PATH || 'C:\\Users\\jacke\\.cuimp\\binaries\\bin\\curl-impersonate.exe';

async function test() {
  const accounts = [
    { username: 'dtp03tmo3xbs', password: '123123@#' },
    { username: '8c8c3ho449k8', password: '123123@#' },
  ];

  // mobilism0000 = dl.mobilism.org downloader password (always works if account is premium)
  // account.password = forum password (always FAILS on dl.mobilism.org)
  const passwords = ['mobilism0000'];

  const testUrls = [
    'https://rapidgator.net/file/c929b50663c75e403989fab89b2aa98e',
  ];

  for (const account of accounts) {
    console.log(`\n${'='.repeat(60)}`);
    console.log(`Account: ${account.username}`);
    console.log(`${'='.repeat(60)}`);

    for (const testUrl of testUrls) {
      console.log(`\nURL: ${testUrl}`);

      for (const pass of passwords) {
        const label = pass === 'mobilism0000' ? 'mobilism0000' : 'account_pw';
        console.log(`\n--- Password: ${label} ---`);

        // Strip trailing # from URL
        const cleanUrl = testUrl.replace(/#.*$/, '');
        const mobilismUrl = `${MOBILISM_DL_BASE}?dl=${cleanUrl}`;
        const postBody = `username=${encodeURIComponent(account.username)}&password=${encodeURIComponent(pass)}`;

        const cookieStr = buildCookieString();
        const args = [
          '-s', '--compressed', '-L',
          '--connect-timeout', '15',
          '--max-time', '60',
          '-X', 'POST',
          '-H', 'Content-Type: application/x-www-form-urlencoded',
          '-H', `Origin: https://dl.mobilism.org`,
          '-H', `Referer: ${mobilismUrl}`,
          '-d', postBody,
        ];
        if (cookieStr) args.push('-b', cookieStr);
        args.push(mobilismUrl);

        try {
          const { stdout, stderr } = await curlImpersonate(args);
          console.log('Response length:', stdout?.length || 0);

          if (!stdout || stdout.length < 100) {
            console.log('=> Too short, skip');
            continue;
          }

          const lowerHtml = stdout.toLowerCase();

          // Categorize the response
          const checks = {
            'AUTH: incorrect password': lowerHtml.includes('username or password is incorrect'),
            'AUTH: not premium': lowerHtml.includes('not a premium member'),
            'AUTH: expired': lowerHtml.includes('premium has expired'),
            'AUTH: not active': lowerHtml.includes('account is not active'),
            'AUTH: try mobilism0000': lowerHtml.includes("try 'mobilism0000'") || lowerHtml.includes('try &#39;mobilism0000&#39;'),
            'UPSTREAM: download-link not found': lowerHtml.includes('download-link not found'),
            'UPSTREAM: RG not available': lowerHtml.includes('rg temporarily not available') || lowerHtml.includes('temporarily not available'),
            'EXPIRED: account expired': lowerHtml.includes('account expired') || lowerHtml.includes('renew account'),
          };

          const triggered = Object.entries(checks).filter(([, v]) => v).map(([k]) => k);
          console.log('Detected:', triggered.length > 0 ? triggered.join(', ') : 'NONE (might be success)');

          // Try extracting links
          const extracted = extractDownloadLink(stdout);
          const fileInfo = extractFileInfo(stdout);
          console.log('Download link:', extracted.bestGuess || '(none)');
          if (fileInfo.filename) console.log('File info:', JSON.stringify(fileInfo));

          // Show raw response (truncated)
          console.log('Raw (500 chars):', stdout.substring(0, 500));

        } catch (err) {
          console.log('Error:', err.message);
        }
      }
    }
  }
}

test().catch(console.error);
