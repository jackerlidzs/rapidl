const { curlImpersonate } = require('../src/shared/helpers');
const fs = require('fs');

process.env.CURLIMPERSONATE_PATH = process.env.CURLIMPERSONATE_PATH || 'C:\\Users\\jacke\\.cuimp\\binaries\\bin\\curl-impersonate.exe';

async function test() {
  const accounts = [
    { username: 'dtp03tmo3xbs', password: '123123@#' },
    { username: '8c8c3ho449k8', password: '123123@#' },
  ];
  
  for (const account of accounts) {
    console.log('\n=== Testing account:', account.username, '===');
    
    const cookieFile = './cookies/test_' + account.username + '.txt';
    try { fs.unlinkSync(cookieFile); } catch(e) {}
    
    const mblPassword = 'mobilism0000';
    const loginBody = `amember_login=${encodeURIComponent(account.username)}&amember_pass=${encodeURIComponent(mblPassword)}&login_attempt_id=1`;
    
    console.log('Login body:', loginBody);
    
    // Step 1: Login
    const loginResp = await curlImpersonate([
      '-s', '--compressed', '-L',
      '--connect-timeout', '15', '--max-time', '30',
      '-X', 'POST',
      '-H', 'Content-Type: application/x-www-form-urlencoded',
      '-H', 'Origin: https://mblservices.org',
      '-H', 'Referer: https://mblservices.org/amember/login',
      '-c', cookieFile, '-b', cookieFile,
      '-d', loginBody,
      '-w', '\n---HTTP_CODE:%{http_code}---',
      'https://mblservices.org/amember/login',
    ]);
    
    console.log('Login response length:', loginResp.stdout?.length);
    // Check if login page returned (means login failed)
    const loginHtml = loginResp.stdout || '';
    console.log('Login page has amember_login form:', loginHtml.includes('amember_login'));
    console.log('Login page has error:', loginHtml.includes('error') || loginHtml.includes('Error'));
    
    // Step 2: Get member page
    const memberResp = await curlImpersonate([
      '-s', '--compressed', '-L',
      '--connect-timeout', '15', '--max-time', '30',
      '-H', 'Referer: https://mblservices.org/amember/login',
      '-c', cookieFile, '-b', cookieFile,
      'https://mblservices.org/amember/member',
    ]);
    
    const memberHtml = memberResp.stdout || '';
    console.log('Member page length:', memberHtml.length);
    
    const isLoggedIn = memberHtml.includes(account.username) || memberHtml.includes('Logout');
    console.log('Is logged in:', isLoggedIn);
    
    // Check for login form (means NOT logged in - redirected back to login)
    const hasLoginForm = memberHtml.includes('amember_login');
    console.log('Redirected to login form (NOT logged in):', hasLoginForm);
    
    // Check for subscriptions
    const hasNoSubs = memberHtml.toLowerCase().includes('no active subscriptions');
    console.log('No active subscriptions:', hasNoSubs);
    
    // Check expiry pattern
    const expiryMatch = memberHtml.match(/<strong>([^<]+)<\/strong>\s*-\s*expires\s+(\d{1,2})\/(\d{1,2})\/(\d{2,4})/i);
    console.log('Expiry match:', expiryMatch ? expiryMatch[0] : 'NOT FOUND');
    
    // Show snippet of page content (text only, strip tags)
    const textContent = memberHtml.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    console.log('Page text (first 500 chars):', textContent.substring(0, 500));
    
    try { fs.unlinkSync(cookieFile); } catch(e) {}
  }
}
test().catch(console.error);
