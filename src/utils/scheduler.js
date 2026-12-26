/**
 * @module scheduler
 * @description Cron jobs for automated maintenance tasks.
 * 7 jobs: quota reset, provider expiry, pool monitor, subscription expiry,
 *         bandwidth reset, download cleanup, guest anti-abuse reset.
 */

const cron = require('node-cron');
const fs = require('fs');
const path = require('path');
const { logStep } = require('./logger');
const { DOWNLOAD_DIR } = require('../shared/paths');

const DOWNLOADS_DIR = DOWNLOAD_DIR;
const DOWNLOAD_TTL_HOURS = parseInt(process.env.DOWNLOAD_TTL_HOURS || '24', 10);
const MAX_STORAGE_BYTES = parseFloat(process.env.DOWNLOAD_MAX_STORAGE_GB || '10') * 1024 * 1024 * 1024;

/**
 * Get total size and file list of DOWNLOADS_DIR.
 * @returns {{ totalSize: number, files: Array<{ name: string, path: string, size: number, mtimeMs: number }> }}
 */
function getDiskUsage() {
  if (!fs.existsSync(DOWNLOADS_DIR)) return { totalSize: 0, files: [] };

  const entries = fs.readdirSync(DOWNLOADS_DIR);
  const files = [];
  let totalSize = 0;

  for (const name of entries) {
    if (name.startsWith('.')) continue;
    const filePath = path.join(DOWNLOADS_DIR, name);

    try {
      const stat = fs.statSync(filePath);
      if (stat.isDirectory()) continue;
      files.push({ name, path: filePath, size: stat.size, mtimeMs: stat.mtimeMs });
      totalSize += stat.size;
    } catch { /* file may have been deleted, skip */ }
  }

  // Sort by modification time (oldest first)
  files.sort((a, b) => a.mtimeMs - b.mtimeMs);

  return { totalSize, files };
}

/**
 * Format bytes to human-readable string.
 * @param {number} bytes
 * @returns {string}
 */
function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

/**
 * Initialize all scheduled tasks
 * @param {import('better-sqlite3').Database} db
 */
function initScheduler(db) {
  // ─── Job 1: Cleanup old daily quota records (midnight)
  cron.schedule('0 0 * * *', () => {
    try {
      const result = db.prepare("DELETE FROM daily_quota WHERE date < date('now')").run();
      logStep('CRON', `✓ Daily quota cleanup: ${result.changes} old records removed`);
    } catch (err) {
      logStep('CRON', `✗ Quota cleanup error: ${err.message}`);
    }
  });

  // ─── Job 2: Check provider account expiry (every 6 hours)
  cron.schedule('0 */6 * * *', () => {
    try {
      const result = db.prepare(`
        UPDATE provider_accounts SET premium = 0
        WHERE expires_at IS NOT NULL AND expires_at < datetime('now') AND premium = 1
      `).run();
      logStep('CRON', `✓ Provider expiry checked: ${result.changes} marked expired`);
    } catch (err) {
      logStep('CRON', `✗ Provider expiry error: ${err.message}`);
    }
  });

  // ─── Job 3: Pool health monitor (every 30 minutes)
  cron.schedule('*/30 * * * *', () => {
    try {
      const minActive = parseInt(
        db.prepare("SELECT value FROM settings WHERE key = 'pool_min_active'").get()?.value || '2'
      );
      const activeCount = db.prepare(
        'SELECT COUNT(*) as count FROM provider_accounts WHERE is_active = 1 AND premium = 1'
      ).get().count;

      if (activeCount < minActive) {
        logStep('POOL', `⚠️ Pool thấp: ${activeCount}/${minActive} active accounts`);
      } else {
        logStep('POOL', `✓ Pool healthy: ${activeCount}/${minActive} active accounts`);
      }
    } catch (err) {
      logStep('CRON', `✗ Pool monitor error: ${err.message}`);
    }
  });

  // ─── Job 4: Subscription expiry check (midnight)
  cron.schedule('1 0 * * *', () => {
    try {
      // Find expired active subscriptions
      const expired = db.prepare(`
        SELECT s.id, s.user_id, s.plan, u.username
        FROM subscriptions s
        JOIN users u ON u.id = s.user_id
        WHERE s.status = 'active' AND s.expires_at < datetime('now')
      `).all();

      for (const sub of expired) {
        // Mark subscription as expired
        db.prepare("UPDATE subscriptions SET status = 'expired' WHERE id = ?").run(sub.id);

        // Revert user to free role
        db.prepare(`
          UPDATE users SET role = 'free', daily_limit = 5, bandwidth_limit = 1610612736 WHERE id = ?
        `).run(sub.user_id);

        logStep('CRON', `⚠️ Subscription expired: ${sub.username} (${sub.plan}) → reverted to free`);
      }

      if (expired.length === 0) {
        logStep('CRON', '✓ Subscription expiry check: no expired subscriptions');
      }
    } catch (err) {
      logStep('CRON', `✗ Subscription expiry error: ${err.message}`);
    }
  });

  // ─── Job 5: Reset daily bandwidth usage (midnight)
  cron.schedule('2 0 * * *', () => {
    try {
      const result = db.prepare('UPDATE users SET bandwidth_used = 0 WHERE bandwidth_used > 0').run();
      logStep('CRON', `✓ Bandwidth reset: ${result.changes} users reset`);
    } catch (err) {
      logStep('CRON', `✗ Bandwidth reset error: ${err.message}`);
    }
  });

  // ─── Job 6: Auto-cleanup old cloud downloads (every hour)
  cron.schedule('15 * * * *', () => {
    cleanupOldDownloads();
  });

  // ─── Job 7: Reset guest anti-abuse tracking (midnight)
  cron.schedule('3 0 * * *', () => {
    try {
      const state = require('../shared/state');
      const fpCount = state.guestFingerprints.size;
      const quotaCount = state.guestQuota.size;
      const fpQuotaCount = state.guestFpQuota.size;
      const bwCount = state.guestBandwidth.size;

      state.guestQuota.clear();
      state.guestFpQuota.clear();
      state.guestBandwidth.clear();
      // Drop the entire fingerprint map at midnight reset to prevent unbounded
      // growth. Fresh fingerprints repopulate on next request naturally.
      state.guestFingerprints.clear();

      logStep('CRON', `✓ Guest anti-abuse reset: ${fpCount} fingerprints, ${quotaCount} quotas, ${fpQuotaCount} fp-quotas, ${bwCount} bandwidth entries cleared`);
    } catch (err) {
      logStep('CRON', `✗ Guest reset error: ${err.message}`);
    }
  });

  // ─── Job 8: In-memory state cleanup (every 10 minutes) ───
  cron.schedule('*/10 * * * *', () => {
    try {
      const state = require('../shared/state');
      const now = Date.now();
      let cleaned = { downloadMap: 0, fileSizeCache: 0, pendingClaims: 0, activeDownloads: 0 };

      // Clean expired downloadMap entries
      for (const [filename, entry] of state._downloadMapRaw) {
        if (now - entry.createdAt > state.DOWNLOAD_MAP_TTL) {
          state._downloadMapRaw.delete(filename);
          cleaned.downloadMap++;
        }
      }

      // Clean stale fileSizeCache entries (>1 hour)
      for (const [url, entry] of state.fileSizeCache) {
        if (now - entry.cachedAt > state.FILE_SIZE_CACHE_TTL) {
          state.fileSizeCache.delete(url);
          cleaned.fileSizeCache++;
        }
      }

      // Clean expired pendingClaims (>10 minutes)
      for (const [claimId, claim] of state.pendingClaims) {
        if (now - claim.createdAt > state.PENDING_CLAIMS_TTL) {
          state.pendingClaims.delete(claimId);
          cleaned.pendingClaims++;
        }
      }

      // Clean stale activeDownloads (>2 hours — likely zombie entries)
      for (const [dlId, dl] of state.activeDownloads) {
        if (now - dl.started > 2 * 60 * 60 * 1000) {
          state.activeDownloads.delete(dlId);
          cleaned.activeDownloads++;
        }
      }

      const total = cleaned.downloadMap + cleaned.fileSizeCache + cleaned.pendingClaims + cleaned.activeDownloads;
      if (total > 0) {
        logStep('CRON', `✓ Memory cleanup: ${cleaned.downloadMap} links, ${cleaned.fileSizeCache} cache, ${cleaned.pendingClaims} claims, ${cleaned.activeDownloads} stale DLs removed`);
      }

      // Keep the WAL small and the main .db file up to date without blocking
      const { checkpointDb } = require('../db/database');
      checkpointDb('PASSIVE');
    } catch (err) {
      logStep('CRON', `✗ Memory cleanup error: ${err.message}`);
    }
  });

  // ─── Job 9: Auto-ban abuse detection (every 5 minutes) ───
  // Migrated to use blacklist table instead of legacy ip_blacklist setting
  cron.schedule('*/5 * * * *', () => {
    try {
      const state = require('../shared/state');
      const { invalidateBlacklistCache } = require('../auth/middleware');
      const enabled = db.prepare("SELECT value FROM settings WHERE key = 'autoban_enabled'").get()?.value;
      if (enabled !== '1') return;

      const ipThreshold = parseInt(db.prepare("SELECT value FROM settings WHERE key = 'autoban_guest_ip_threshold'").get()?.value || '5');
      let newBans = 0;

      // Check fingerprints with too many IPs (VPN switching abuse)
      for (const [fp, ipSet] of state.guestFingerprints) {
        if (ipSet.size >= ipThreshold) {
          for (const ip of ipSet) {
            if (!ip.startsWith('127.') && ip !== '::1') {
              try {
                db.prepare(
                  "INSERT OR IGNORE INTO blacklist (type, value, reason, source) VALUES ('ip', ?, ?, 'auto')"
                ).run(ip, `VPN abuse: fingerprint ${fp} used ${ipSet.size} IPs`);
                newBans++;
              } catch {}
            }
          }
          logStep('AUTOBAN', `⚠️ Fingerprint ${fp} used ${ipSet.size} IPs → blacklisted`);
        }
      }

      if (newBans > 0) {
        invalidateBlacklistCache();
        logStep('AUTOBAN', `✓ Auto-banned ${newBans} new IPs`);
      }
    } catch (err) {
      logStep('CRON', `✗ Auto-ban error: ${err.message}`);
    }
  });

  // ─── Job 10: Cleanup expired blacklist entries (every 15 minutes) ───
  cron.schedule('*/15 * * * *', () => {
    try {
      const { invalidateBlacklistCache } = require('../auth/middleware');
      const result = db.prepare(
        "DELETE FROM blacklist WHERE expires_at IS NOT NULL AND expires_at < datetime('now')"
      ).run();
      if (result.changes > 0) {
        invalidateBlacklistCache();
        logStep('CRON', `✓ Blacklist cleanup: ${result.changes} expired entries removed`);
      }
    } catch (err) {
      logStep('CRON', `✗ Blacklist cleanup error: ${err.message}`);
    }
  });

  // ─── Job 11: Cleanup rate-limit counters (every 10 minutes) ───
  cron.schedule('*/10 * * * *', () => {
    try {
      const state = require('../shared/state');
      const now = Date.now();
      let cleaned = 0;
      for (const [ip, entry] of state.requestRateMap) {
        // Remove entries older than 5 minutes (well past any window)
        if (now - entry.windowStart > 5 * 60 * 1000) {
          state.requestRateMap.delete(ip);
          cleaned++;
        }
      }
      if (cleaned > 0) {
        logStep('CRON', `✓ Rate-limit cleanup: ${cleaned} stale counters removed`);
      }
    } catch (err) {
      logStep('CRON', `✗ Rate-limit cleanup error: ${err.message}`);
    }
  });

  // ─── Job 12: Payment webhook retry — check pending orders (every 5 minutes) ───
  // If PayOS webhook fails, this job proactively checks with PayOS API
  cron.schedule('*/5 * * * *', async () => {
    try {
      // Only run if PayOS is configured
      let PayOS, payos;
      try {
        PayOS = require('@payos/node');
        const clientId = process.env.PAYOS_CLIENT_ID;
        const apiKey = process.env.PAYOS_API_KEY;
        const checksumKey = process.env.PAYOS_CHECKSUM_KEY;
        if (clientId && apiKey && checksumKey) {
          payos = new PayOS(clientId, apiKey, checksumKey);
        }
      } catch { /* PayOS not available */ }

      if (!payos) return;

      // Find pending orders older than 3 minutes (give webhook a chance first)
      const pendingOrders = db.prepare(`
        SELECT id, order_code, user_id, type, credits, amount, status
        FROM payment_orders
        WHERE status = 'pending'
        AND created_at < datetime('now', '-3 minutes')
        AND created_at > datetime('now', '-24 hours')
        ORDER BY created_at ASC
        LIMIT 10
      `).all();

      if (pendingOrders.length === 0) return;

      let processed = 0;
      let expired = 0;

      for (const order of pendingOrders) {
        try {
          const payosOrder = await payos.getPaymentLinkInformation(parseInt(order.order_code));

          if (payosOrder.status === 'PAID') {
            // Double-check idempotency
            const current = db.prepare('SELECT status FROM payment_orders WHERE order_code = ?').get(order.order_code);
            if (current && current.status === 'paid') continue; // Already processed

            // Process payment (replicate processPayment logic inline)
            const txn = db.transaction(() => {
              db.prepare("UPDATE payment_orders SET status = 'paid', paid_at = datetime('now') WHERE order_code = ?")
                .run(order.order_code);

              if (order.type === 'credits') {
                db.prepare('INSERT OR IGNORE INTO credits (user_id, balance) VALUES (?, 0)').run(order.user_id);
                const current = db.prepare('SELECT balance FROM credits WHERE user_id = ?').get(order.user_id);
                const newBalance = (current?.balance || 0) + order.credits;
                db.prepare("UPDATE credits SET balance = ?, updated_at = datetime('now') WHERE user_id = ?")
                  .run(newBalance, order.user_id);
                db.prepare(`INSERT INTO credit_transactions (user_id, amount, type, ref_id, description, balance_after)
                  VALUES (?, ?, 'topup', ?, ?, ?)`).run(
                  order.user_id, order.credits, order.order_code,
                  `Webhook retry: ${order.amount}đ → ${order.credits} credits`, newBalance
                );
                const user = db.prepare('SELECT role FROM users WHERE id = ?').get(order.user_id);
                if (user && user.role === 'free') {
                  db.prepare("UPDATE users SET role = 'credits', daily_limit = 0, bandwidth_limit = 0 WHERE id = ?")
                    .run(order.user_id);
                }
              } else if (order.type === 'vip' || order.type === 'pro') {
                const now = new Date();
                const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
                db.prepare("UPDATE subscriptions SET status = 'expired' WHERE user_id = ? AND status = 'active'")
                  .run(order.user_id);
                db.prepare(`INSERT INTO subscriptions (user_id, plan, price, starts_at, expires_at, status, order_code)
                  VALUES (?, ?, ?, datetime('now'), ?, 'active', ?)`).run(
                  order.user_id, order.type, order.amount, expiresAt.toISOString(), order.order_code
                );
                const roleConfig = { vip: { dl: 0, bw: 21474836480 }, pro: { dl: 0, bw: 53687091200 } };
                const cfg = roleConfig[order.type];
                db.prepare("UPDATE users SET role = ?, daily_limit = ?, bandwidth_limit = ?, updated_at = datetime('now') WHERE id = ?")
                  .run(order.type, cfg.dl, cfg.bw, order.user_id);
              }
            });
            txn();
            processed++;
            logStep('CRON', `✓ Webhook retry: order #${order.order_code} processed as PAID`);

          } else if (payosOrder.status === 'CANCELLED' || payosOrder.status === 'EXPIRED') {
            db.prepare("UPDATE payment_orders SET status = 'expired' WHERE order_code = ?").run(order.order_code);
            expired++;
          }
        } catch (err) {
          // PayOS API error for this order — skip, will retry next cycle
          logStep('CRON', `⚠️ Webhook retry error for order #${order.order_code}: ${err.message}`);
        }
      }

      if (processed > 0 || expired > 0) {
        logStep('CRON', `✓ Webhook retry: ${processed} paid, ${expired} expired out of ${pendingOrders.length} pending`);
      }
    } catch (err) {
      logStep('CRON', `✗ Webhook retry error: ${err.message}`);
    }
  });
  // ─── Job 13: Deep provider health check (every 6 hours) ───
  // Login to mblservices.org + dl.mobilism.org to verify premium status
  cron.schedule('30 */6 * * *', async () => {
    try {
      const { deepHealthCheck } = require('../provider/pool/poolMonitor');
      logStep('CRON', '🔍 Starting scheduled deep health check...');
      const { summary } = await deepHealthCheck();
      logStep('CRON', `✓ Deep health check: mbl=${summary.mbl_ok}✓/${summary.mbl_fail}✕ dl=${summary.dl_ok}✓/${summary.dl_fail}✕ RG=${summary.rg_available ? 'up' : 'down'}`);
    } catch (err) {
      logStep('CRON', `✗ Deep health check error: ${err.message}`);
    }
  });

  logStep('CRON', `✓ Scheduler initialized (13 jobs, download TTL: ${DOWNLOAD_TTL_HOURS}h, max storage: ${formatBytes(MAX_STORAGE_BYTES)})`);
}

/**
 * Delete files in DOWNLOADS_DIR older than DOWNLOAD_TTL_HOURS.
 * Also triggers emergency cleanup if total disk usage exceeds MAX_STORAGE_BYTES.
 */
function cleanupOldDownloads() {
  try {
    if (!fs.existsSync(DOWNLOADS_DIR)) return;

    const { totalSize, files } = getDiskUsage();
    const now = Date.now();
    const ttlMs = DOWNLOAD_TTL_HOURS * 60 * 60 * 1000;

    let deletedCount = 0;
    let freedBytes = 0;

    // ─── Phase 1: Delete files older than TTL ───
    for (const file of files) {
      const ageMs = now - file.mtimeMs;
      if (ageMs > ttlMs) {
        try {
          fs.unlinkSync(file.path);
          deletedCount++;
          freedBytes += file.size;
        } catch { /* file may have been deleted by another process */ }
      }
    }

    // ─── Phase 2: Emergency cleanup if still over max storage ───
    let currentSize = totalSize - freedBytes;
    if (MAX_STORAGE_BYTES > 0 && currentSize > MAX_STORAGE_BYTES) {
      logStep('CRON', `⚠️ Emergency cleanup: ${formatBytes(currentSize)} exceeds limit ${formatBytes(MAX_STORAGE_BYTES)}`);

      // Re-scan to get remaining files (sorted oldest first)
      const remaining = getDiskUsage();
      for (const file of remaining.files) {
        if (currentSize <= MAX_STORAGE_BYTES * 0.8) break; // Stop at 80% capacity
        try {
          fs.unlinkSync(file.path);
          deletedCount++;
          freedBytes += file.size;
          currentSize -= file.size;
        } catch { /* skip */ }
      }
    }

    // ─── Keep cloud_files table in sync with files removed from disk ───
    syncCloudFileRows();

    // ─── Log results ───
    const finalUsage = getDiskUsage();
    if (deletedCount > 0) {
      logStep('CRON', `✓ Download cleanup: ${deletedCount} file(s) deleted, ${formatBytes(freedBytes)} freed | Disk: ${formatBytes(finalUsage.totalSize)} / ${formatBytes(MAX_STORAGE_BYTES)} (${finalUsage.files.length} files)`);
    } else if (finalUsage.files.length > 0) {
      logStep('CRON', `✓ Download cleanup: no expired files | Disk: ${formatBytes(finalUsage.totalSize)} / ${formatBytes(MAX_STORAGE_BYTES)} (${finalUsage.files.length} files)`);
    }
  } catch (err) {
    logStep('CRON', `✗ Download cleanup error: ${err.message}`);
  }
}

/**
 * Delete cloud_files rows whose physical file no longer exists on disk.
 * Keeps the saved-files list accurate after cleanup/emergency deletion.
 */
function syncCloudFileRows() {
  try {
    const { getDb } = require('../db/database');
    const db = getDb();
    const rows = db.prepare('SELECT id, stored_name FROM cloud_files').all();
    const del = db.prepare('DELETE FROM cloud_files WHERE id = ?');
    let removed = 0;
    for (const row of rows) {
      const storedName = row.stored_name ? path.basename(row.stored_name) : '';
      const filePath = storedName ? path.join(DOWNLOADS_DIR, storedName) : '';
      if (!filePath || !fs.existsSync(filePath)) {
        try { del.run(row.id); removed++; } catch { /* ignore */ }
      }
    }
    if (removed > 0) {
      logStep('CRON', `✓ Cloud file records pruned: ${removed}`);
    }
  } catch {
    // Database may not be initialized (e.g. isolated cleanup tests) — ignore
  }
}

/**
 * Run cleanup on server startup — delete any files older than TTL.
 * Also checks disk usage and logs warning if high.
 */
function startupCleanup() {
  logStep('CLEANUP', 'Running startup cleanup...');
  cleanupOldDownloads();

  const { totalSize, files } = getDiskUsage();
  if (MAX_STORAGE_BYTES > 0 && totalSize > MAX_STORAGE_BYTES * 0.8) {
    logStep('CLEANUP', `⚠️ Disk usage high on startup: ${formatBytes(totalSize)} / ${formatBytes(MAX_STORAGE_BYTES)}`);
  } else {
    logStep('CLEANUP', `✓ Disk OK: ${formatBytes(totalSize)} / ${formatBytes(MAX_STORAGE_BYTES)} (${files.length} files)`);
  }
}

/**
 * Check if there's enough disk space for a new download.
 * @param {number} [estimatedSize=0] - Estimated size of the new file in bytes
 * @returns {{ ok: boolean, currentSize: number, maxSize: number, available: number }}
 */
function checkDiskSpace(estimatedSize = 0) {
  if (MAX_STORAGE_BYTES <= 0) return { ok: true, currentSize: 0, maxSize: 0, available: Infinity };

  const { totalSize } = getDiskUsage();
  const available = Math.max(0, MAX_STORAGE_BYTES - totalSize);
  const ok = (totalSize + estimatedSize) <= MAX_STORAGE_BYTES;

  return { ok, currentSize: totalSize, maxSize: MAX_STORAGE_BYTES, available };
}

module.exports = { initScheduler, cleanupOldDownloads, startupCleanup, checkDiskSpace, getDiskUsage, formatBytes };


