/**
 * @module mediaStream
 * @description Helpers for inline media (video/audio) streaming with HTTP Range support.
 *
 * Used by:
 *   - GET /dl/stream/:filename      (proxy stream via curl-impersonate)
 *   - GET /api/cloud/:id/file?inline=1  (local cloud file)
 *
 * Security note: Content-Type is derived ONLY from a fixed whitelist of media
 * extensions (never from the upstream server's header), so proxied content can
 * never be served as text/html and execute in our origin.
 */

const MEDIA_MIME_TYPES = {
  // Video
  mp4: { mime: 'video/mp4', kind: 'video' },
  m4v: { mime: 'video/mp4', kind: 'video' },
  webm: { mime: 'video/webm', kind: 'video' },
  mov: { mime: 'video/quicktime', kind: 'video' },
  ogv: { mime: 'video/ogg', kind: 'video' },
  mkv: { mime: 'video/x-matroska', kind: 'video' },
  // Audio
  mp3: { mime: 'audio/mpeg', kind: 'audio' },
  m4a: { mime: 'audio/mp4', kind: 'audio' },
  wav: { mime: 'audio/wav', kind: 'audio' },
  flac: { mime: 'audio/flac', kind: 'audio' },
  aac: { mime: 'audio/aac', kind: 'audio' },
  ogg: { mime: 'audio/ogg', kind: 'audio' },
};

/**
 * Strip query string / fragment and return the lowercase file extension.
 * @param {string} filenameOrUrl
 * @returns {string}
 */
function getExtension(filenameOrUrl) {
  const clean = String(filenameOrUrl || '').split(/[?#]/)[0];
  const match = /\.([a-z0-9]+)$/i.exec(clean);
  return match ? match[1].toLowerCase() : '';
}

/**
 * Resolve the media info for a filename/URL.
 * @param {string} filenameOrUrl
 * @returns {{ mime: string, kind: 'video'|'audio', ext: string } | null}
 */
function getMediaType(filenameOrUrl) {
  const ext = getExtension(filenameOrUrl);
  const info = MEDIA_MIME_TYPES[ext];
  if (!info) return null;
  return { mime: info.mime, kind: info.kind, ext };
}

/**
 * True when the filename has an extension the in-browser player can handle.
 * @param {string} filenameOrUrl
 * @returns {boolean}
 */
function isPlayableMedia(filenameOrUrl) {
  return getMediaType(filenameOrUrl) !== null;
}

/**
 * Parse an HTTP Range request header against a known total size.
 *
 * Supported forms:
 *   bytes=START-END   → { start, end }
 *   bytes=START-      → { start, end: totalSize - 1 } (end = null if totalSize unknown)
 *   bytes=-SUFFIX     → last SUFFIX bytes (requires totalSize)
 *   Multiple ranges    → first range only (browsers send a single range for media)
 *
 * @param {string} header  Value of the client's Range header
 * @param {number} totalSize  Total entity size in bytes (0 = unknown)
 * @returns {null | { start: number, end: number|null } | { unsatisfiable: true }}
 *          null = no usable Range header (serve full file)
 */
function parseRangeHeader(header, totalSize) {
  if (!header) return null;
  const total = Number.isFinite(totalSize) && totalSize > 0 ? totalSize : 0;

  // Only the first range is served (RFC 7233 allows ignoring extra ranges)
  const first = String(header).split(',')[0].trim();
  const match = /^bytes=(\d*)-(\d*)$/i.exec(first);
  if (!match) return null; // Unrecognised unit → ignore Range, serve 200

  const [, startStr, endStr] = match;
  if (startStr === '' && endStr === '') return { unsatisfiable: true };

  let start;
  let end;

  if (startStr === '') {
    // Suffix range: last N bytes (needs total size)
    const suffix = parseInt(endStr, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return { unsatisfiable: true };
    if (!total) return null; // Cannot resolve without size → serve full file
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = parseInt(startStr, 10);
    if (!Number.isFinite(start) || start < 0) return { unsatisfiable: true };
    if (total && start >= total) return { unsatisfiable: true };

    if (endStr === '') {
      end = total ? total - 1 : null;
    } else {
      end = parseInt(endStr, 10);
      if (!Number.isFinite(end) || end < start) return { unsatisfiable: true };
      if (total && end >= total) end = total - 1;
    }
  }

  return { start, end };
}

/**
 * Parse a Content-Range header value, e.g. "bytes 0-1023/5000000".
 * @param {string} value
 * @returns {{ start: number, end: number, total: number } | null}
 */
function parseContentRange(value) {
  if (!value) return null;
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(String(value).trim());
  if (!match) return null;
  return {
    start: parseInt(match[1], 10),
    end: parseInt(match[2], 10),
    total: match[3] === '*' ? 0 : parseInt(match[3], 10),
  };
}

/**
 * Parse the raw header dump written by `curl -D <file>`.
 * With redirects (-L) the dump contains several blocks; the LAST complete
 * status block wins.
 *
 * @param {string} raw
 * @returns {{ status: number, headers: Record<string,string> }}
 */
function parseUpstreamHeaders(raw) {
  const text = String(raw || '');
  const blocks = text.split(/\r?\n\r?\n/);
  let status = 0;
  let headers = {};

  for (const block of blocks) {
    const lines = block.split(/\r?\n/);
    const statusMatch = /^HTTP\/[\d.]+\s+(\d{3})/.exec(lines[0] || '');
    if (!statusMatch) continue;

    status = parseInt(statusMatch[1], 10);
    headers = {};
    for (let i = 1; i < lines.length; i++) {
      const idx = lines[i].indexOf(':');
      if (idx <= 0) continue;
      const key = lines[i].slice(0, idx).trim().toLowerCase();
      const value = lines[i].slice(idx + 1).trim();
      headers[key] = value;
    }
  }

  return { status, headers };
}

/**
 * True when the curl header dump has a complete final header block.
 * @param {string} raw
 * @returns {boolean}
 */
function isHeaderDumpComplete(raw) {
  return /\r?\n\r?\n\s*$/.test(String(raw || ''));
}

/**
 * Build a safe Content-Disposition header for inline playback.
 * @param {string} filename
 * @returns {string}
 */
function buildInlineDisposition(filename) {
  const name = String(filename || 'media');
  const safeName = name.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  const encodedName = encodeURIComponent(name).replace(/'/g, '%27');
  return `inline; filename="${safeName}"; filename*=UTF-8''${encodedName}`;
}

module.exports = {
  MEDIA_MIME_TYPES,
  getExtension,
  getMediaType,
  isPlayableMedia,
  parseRangeHeader,
  parseContentRange,
  parseUpstreamHeaders,
  isHeaderDumpComplete,
  buildInlineDisposition,
};
