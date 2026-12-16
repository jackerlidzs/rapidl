const { curlImpersonate, buildCookieString, extractDownloadLink, extractFileInfo } = require('../src/shared/helpers');
const MOBILISM_DL_BASE = 'https://dl.mobilism.org/amember/downloader/downloader/app/bindex3.php';

async function test() {
  const account = { username: 'dtp03tmo3xbs', password: '123123@#' };
  const passwords = [account.password, 'mobilism0000'];
  const testUrl = 'https://rapidgator.net/file/test123';
  
  for (const pass of passwords) {
    console.log('\n--- Trying password:', pass === account.password ? '(account pw: ' + pass + ')' : '(mobilism0000)');
    try {
      const mobilismUrl = `${MOBILISM_DL_BASE}?dl=${testUrl}`;
      const postBody = `username=${encodeURIComponent(account.username)}&password=${encodeURIComponent(pass)}`;
      console.log('POST body:', postBody);
      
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
      
      const { stdout, stderr } = await curlImpersonate(args);
      console.log('Response length:', stdout?.length || 0);
      console.log('Response preview:', stdout?.substring(0, 500));
      
      if (!stdout || stdout.length < 100) {
        console.log('=> Skipped (too short)');
        continue;
      }
      
      const lowerHtml = stdout.toLowerCase();
      const isError =
        lowerHtml.includes('username or password is incorrect') ||
        lowerHtml.includes('not a premium member') ||
        lowerHtml.includes('premium has expired') ||
        lowerHtml.includes('account is not active') ||
        lowerHtml.includes("try 'mobilism0000'") ||
        lowerHtml.includes('try &#39;mobilism0000&#39;');
      
      console.log('isError:', isError);
      
      if (isError) {
        console.log('=> Auth failed, trying next password');
        continue;
      }
      
      const extracted = extractDownloadLink(stdout);
      console.log('bestGuess:', extracted.bestGuess);
      console.log('allLinks:', JSON.stringify(extracted, null, 2));
      
    } catch (err) {
      console.log('Error:', err.message);
    }
  }
  console.log('\n=== Test complete ===');
}
test().catch(console.error);
