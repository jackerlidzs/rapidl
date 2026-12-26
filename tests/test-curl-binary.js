/**
 * Verifies the curl-impersonate binary resolved for this deployment.
 * Exit code 0 = binary works and supports --impersonate <target>.
 *
 * Usage:
 *   node tests/test-curl-binary.js
 */
require('dotenv').config();

const {
  CURL_PATH,
  CURL_SOURCE,
  IMPERSONATE_TARGET,
  getProxyArgs,
  validateCurlBinary,
} = require('../src/shared/curlBinary');

(async () => {
  console.log(`Resolved binary: ${CURL_PATH}`);
  console.log(`Source:          ${CURL_SOURCE}`);
  console.log(`Impersonate:   --impersonate ${IMPERSONATE_TARGET}`);
  console.log(`Proxy args:    ${getProxyArgs().join(' ') || '(none)'}`);

  const result = await validateCurlBinary();
  console.log(`OK:              ${result.ok}`);
  console.log(`Version:         ${result.version || '-'}`);
  console.log(`Error:           ${result.error || '-'}`);

  process.exit(result.ok ? 0 : 1);
})();
