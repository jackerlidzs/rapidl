/**
 * Test deep health check
 */
require('dotenv').config();
const { initDatabase } = require('../src/db/database');
initDatabase();

const { deepHealthCheck } = require('../src/provider/pool/poolMonitor');

deepHealthCheck().then(result => {
  console.log('\n=== SUMMARY ===');
  console.log(JSON.stringify(result.summary, null, 2));

  console.log('\n=== PER ACCOUNT ===');
  for (const a of result.accounts) {
    console.log([
      a.username,
      'mbl=' + a.mblservices.status,
      'dl=' + a.dl_mobilism.status + ' (' + a.dl_mobilism.detail + ')',
      'DB: premium=' + a.db_updated.premium,
      'exp=' + a.db_updated.expires_at,
    ].join(' | '));
  }

  // Verify DB was updated
  const { getDb } = require('../src/db/database');
  const db = getDb();
  const accounts = db.prepare('SELECT id, username, premium, is_active, expires_at, last_check FROM provider_accounts ORDER BY id').all();
  console.log('\n=== DB STATE (after update) ===');
  accounts.forEach(a => {
    console.log('  #' + a.id + ' ' + a.username + ': premium=' + a.premium + ' active=' + a.is_active + ' exp=' + a.expires_at + ' checked=' + a.last_check);
  });
}).catch(console.error);
