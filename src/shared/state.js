/**
 * @module state
 * @description Singleton shared in-memory state used across route modules.
 * All mutable server state lives here to avoid circular dependencies.
 */

// TTL constants (milliseconds)
const DOWNLOAD_MAP_TTL = 30 * 60 * 1000;      // 30 minutes
const FILE_SIZE_CACHE_TTL = 60 * 60 * 1000;    // 1 hour
const PENDING_CLAIMS_TTL = 10 * 60 * 1000;     // 10 minutes

// Internal raw map for downloadMap (stores { url, createdAt })
const _downloadMapRaw = new Map();

module.exports = {
  // ─── cf_clearance cookie for Mobilism/Cloudflare bypass
  cfClearance: '',
  setCfClearance(val) { this.cfClearance = val; },
  getCfClearance() { return this.cfClearance; },

  // ─── Download map with lazy TTL expiry ───
  // Wraps a plain Map with automatic TTL checking on .get()
  _downloadMapRaw,
  downloadMap: {
    get(filename) {
      const entry = _downloadMapRaw.get(filename);
      if (!entry) return undefined;
      if (Date.now() - entry.createdAt > DOWNLOAD_MAP_TTL) {
        _downloadMapRaw.delete(filename);
        return undefined;
      }
      return entry.url;
    },
    set(filename, url) {
      _downloadMapRaw.set(filename, { url, createdAt: Date.now() });
    },
    has(filename) {
      const entry = _downloadMapRaw.get(filename);
      if (!entry) return false;
      if (Date.now() - entry.createdAt > DOWNLOAD_MAP_TTL) {
        _downloadMapRaw.delete(filename);
        return false;
      }
      return true;
    },
    delete(filename) {
      _downloadMapRaw.delete(filename);
    },
    get size() {
      return _downloadMapRaw.size;
    },
  },
  fileSizeCache: new Map(),        // url → { size, cachedAt }

  // ─── Provider premium cache
  premiumCache: {
    premium: false,
    daysLeft: null,
    expiry: null,
    plan: null,
    checkedAt: 0,
  },

  // ─── Cloud download state
  cloudSessions: new Map(),        // sessionId → session object
  downloadQueue: [],               // queue of session IDs waiting to start
  activeCloudDownloads: 0,         // current count of active cloud downloads
  MAX_CONCURRENT: parseInt(process.env.MAX_CONCURRENT_DL || '3', 10),

  // ─── Active proxy downloads (for tracking)
  activeDownloads: new Map(),      // downloadId → { filename, bytes, started }

  // ─── Active inline media streams (video/audio preview, Range requests)
  activeStreams: new Map(),        // streamId → { filename, userId, userRole, started, process }

  // ─── Guest quota tracking (in-memory, resets on restart)
  guestQuota: new Map(),           // 'guest_hash:YYYY-MM-DD' → links_used

  // ─── Guest anti-abuse: fingerprint-based tracking ───
  guestFingerprints: new Map(),    // fingerprint → Set<ip> (detect VPN switching)
  guestBandwidth: new Map(),       // 'bw_guest_hash' → bytes used today
  guestFpQuota: new Map(),         // 'fp_hash:YYYY-MM-DD' → links_used (fingerprint-level)

  // ─── Deferred download claims (anti-IDM: token not sent until wait time expires)
  pendingClaims: new Map(),        // claimId → { proxyUrl, waitUntil, createdAt }

  // ─── Rate limiting: request counter per IP (for auto-ban) ───
  requestRateMap: new Map(),       // ip → { count, windowStart }

  // ─── Blacklist cache (refreshed every 30s from DB) ───
  blacklistCache: {
    entries: [],            // array of { id, type, value, expires_at }
    lastFetch: 0,           // timestamp of last DB fetch
    TTL: 30 * 1000,         // 30 seconds cache TTL
  },

  // ─── TTL constants (exported for scheduler)
  DOWNLOAD_MAP_TTL,
  FILE_SIZE_CACHE_TTL,
  PENDING_CLAIMS_TTL,
};
