/**
 * @module accountPool
 * @description Provider account pool management.
 * Manages active premium accounts for link generation.
 */

const { getDb } = require('../../db/database');
const { logStep } = require('../../utils/logger');

/**
 * Get the current active provider account.
 * Must be premium and not expired.
 *
 * @returns {{ id: number, username: string, password: string, email: string, expires_at: string }}
 * @throws {Error} If no active provider account is available
 */
function getActiveAccount() {
  const db = getDb();
  const account = db.prepare(`
    SELECT * FROM provider_accounts
    WHERE is_active = 1 AND premium = 1
    AND (expires_at IS NULL OR expires_at > datetime('now'))
  `).get();

  if (!account) {
    throw new Error('No active provider account available');
  }

  return account;
}

/**
 * Get all premium accounts (for round-robin retry).
 *
 * @returns {Array<Object>}
 */
function getAllPremiumAccounts() {
  const db = getDb();
  return db.prepare(`
    SELECT * FROM provider_accounts
    WHERE premium = 1
    AND (expires_at IS NULL OR expires_at > datetime('now'))
    ORDER BY created_at ASC
  `).all();
}

/**
 * Mark a provider account as expired.
 *
 * @param {number} id - Account ID
 */
function markExpired(id) {
  const db = getDb();
  db.prepare('UPDATE provider_accounts SET premium = 0 WHERE id = ?').run(id);
  logStep('POOL', `Account #${id} marked as expired`);
}

/**
 * Set a specific account as the active one (deactivate all others first).
 *
 * @param {number} id - Account ID to activate
 */
function setActive(id) {
  const db = getDb();
  db.prepare('UPDATE provider_accounts SET is_active = 0').run();
  db.prepare('UPDATE provider_accounts SET is_active = 1 WHERE id = ?').run(id);
  logStep('POOL', `Account #${id} set as active`);
}

module.exports = { getActiveAccount, getAllPremiumAccounts, markExpired, setActive };
