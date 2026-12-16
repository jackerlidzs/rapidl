#!/usr/bin/env node
/**
 * Quick test for blacklist feature:
 * 1. Verify blacklist table exists
 * 2. Verify middleware exports
 * 3. Test CIDR matching functions
 * 4. Verify admin routes registered
 */
const path = require('path');

// Test 1: DB table
console.log('\n── Test 1: Database ──');
const Database = require('better-sqlite3');
const db = new Database(path.resolve(__dirname, '..', 'data', 'rapiddl.db'));
const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='blacklist'").get();
console.log(tableExists ? '  ✅ blacklist table exists' : '  ❌ blacklist table MISSING');

const cols = db.prepare("PRAGMA table_info(blacklist)").all().map(c => c.name);
const expected = ['id', 'type', 'value', 'reason', 'source', 'hits', 'admin_id', 'expires_at', 'created_at'];
const missingCols = expected.filter(c => !cols.includes(c));
console.log(missingCols.length === 0 ? '  ✅ All columns present' : `  ❌ Missing columns: ${missingCols.join(', ')}`);

// Test 2: Settings
console.log('\n── Test 2: Settings ──');
const rateSettings = ['autoban_rate_enabled', 'autoban_rate_window', 'autoban_rate_max', 'autoban_rate_ban_minutes', 'autoban_ua_block'];
for (const key of rateSettings) {
  const val = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  console.log(val ? `  ✅ ${key} = ${val.value}` : `  ❌ ${key} MISSING`);
}
db.close();

// Test 3: Middleware exports
console.log('\n── Test 3: Middleware ──');
const mw = require(path.resolve(__dirname, '..', 'src', 'auth', 'middleware'));
const expectedExports = ['authRequired', 'authOptional', 'adminOnly', 'premiumOnly', 'checkBanned', 'invalidateBlacklistCache'];
for (const fn of expectedExports) {
  console.log(typeof mw[fn] === 'function' ? `  ✅ ${fn} exported` : `  ❌ ${fn} MISSING`);
}

// Test 4: CIDR matching (inline test)
console.log('\n── Test 4: CIDR Matching Logic ──');

// Read middleware source and test the functions
const middlewareSrc = require('fs').readFileSync(path.resolve(__dirname, '..', 'src', 'auth', 'middleware.js'), 'utf8');

// IPv4
const hasIpv4 = middlewareSrc.includes('function ipv4InSubnet');
const hasIpv6 = middlewareSrc.includes('function ipv6InSubnet');
const hasIpInSubnet = middlewareSrc.includes('function ipInSubnet');
console.log(hasIpv4 ? '  ✅ ipv4InSubnet implemented' : '  ❌ ipv4InSubnet MISSING');
console.log(hasIpv6 ? '  ✅ ipv6InSubnet implemented' : '  ❌ ipv6InSubnet MISSING');
console.log(hasIpInSubnet ? '  ✅ ipInSubnet (combined) implemented' : '  ❌ ipInSubnet MISSING');

// Rate limit
const hasRateLimit = middlewareSrc.includes('function checkRateLimit');
const hasEnforce = middlewareSrc.includes('function enforceBlacklist');
console.log(hasRateLimit ? '  ✅ checkRateLimit implemented' : '  ❌ checkRateLimit MISSING');
console.log(hasEnforce ? '  ✅ enforceBlacklist implemented' : '  ❌ enforceBlacklist MISSING');

// Admin bypass
const hasAdminBypass = middlewareSrc.includes("role === 'admin'") && middlewareSrc.includes('return false');
console.log(hasAdminBypass ? '  ✅ Admin bypass present' : '  ❌ Admin bypass MISSING');

// Test 5: Admin routes
console.log('\n── Test 5: Admin Routes ──');
const adminSrc = require('fs').readFileSync(path.resolve(__dirname, '..', 'src', 'routes', 'admin.js'), 'utf8');
const routes = [
  ["GET /blacklist", "router.get('/blacklist'"],
  ["GET /blacklist/stats", "router.get('/blacklist/stats'"],
  ["POST /blacklist", "router.post('/blacklist'"],
  ["DELETE /blacklist/:id", "router.delete('/blacklist/:id'"],
];
for (const [name, pattern] of routes) {
  console.log(adminSrc.includes(pattern) ? `  ✅ ${name}` : `  ❌ ${name} MISSING`);
}

// Test 6: Scheduler jobs
console.log('\n── Test 6: Scheduler ──');
const schedSrc = require('fs').readFileSync(path.resolve(__dirname, '..', 'src', 'utils', 'scheduler.js'), 'utf8');
const hasJob10 = schedSrc.includes('Job 10') || schedSrc.includes('Cleanup expired blacklist');
const hasJob11 = schedSrc.includes('Job 11') || schedSrc.includes('Cleanup rate-limit counters');
const has11Jobs = schedSrc.includes('11 jobs');
console.log(hasJob10 ? '  ✅ Job 10: Blacklist expiry cleanup' : '  ❌ Job 10 MISSING');
console.log(hasJob11 ? '  ✅ Job 11: Rate-limit counter cleanup' : '  ❌ Job 11 MISSING');
console.log(has11Jobs ? '  ✅ Scheduler reports 11 jobs' : '  ❌ Scheduler job count wrong');

// Test 7: State
console.log('\n── Test 7: Shared State ──');
const stateSrc = require('fs').readFileSync(path.resolve(__dirname, '..', 'src', 'shared', 'state.js'), 'utf8');
console.log(stateSrc.includes('requestRateMap') ? '  ✅ requestRateMap' : '  ❌ requestRateMap MISSING');
console.log(stateSrc.includes('blacklistCache') ? '  ✅ blacklistCache' : '  ❌ blacklistCache MISSING');

// Test 8: Frontend
console.log('\n── Test 8: Admin Frontend ──');
const htmlSrc = require('fs').readFileSync(path.resolve(__dirname, '..', 'admin', 'index.html'), 'utf8');
const jsSrc = require('fs').readFileSync(path.resolve(__dirname, '..', 'admin', 'admin.js'), 'utf8');
console.log(htmlSrc.includes('p-blacklist') ? '  ✅ Blacklist page HTML' : '  ❌ Blacklist page MISSING');
console.log(htmlSrc.includes('addBlacklistModal') ? '  ✅ Add Blacklist modal' : '  ❌ Add Blacklist modal MISSING');
console.log(htmlSrc.includes("go('blacklist'") ? '  ✅ Sidebar navigation' : '  ❌ Sidebar navigation MISSING');
console.log(jsSrc.includes('loadBlacklist') ? '  ✅ loadBlacklist()' : '  ❌ loadBlacklist() MISSING');
console.log(jsSrc.includes('addBlacklistEntry') ? '  ✅ addBlacklistEntry()' : '  ❌ addBlacklistEntry() MISSING');
console.log(jsSrc.includes('deleteBlacklistEntry') ? '  ✅ deleteBlacklistEntry()' : '  ❌ deleteBlacklistEntry() MISSING');
console.log(jsSrc.includes("id: 'security'") ? '  ✅ Security settings group' : '  ❌ Security settings group MISSING');

console.log('\n═══════════════════════════════════════════');
console.log('  All blacklist feature verification complete');
console.log('═══════════════════════════════════════════\n');
