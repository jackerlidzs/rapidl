/**
 * @module fingerprint
 * @description Client-side browser fingerprinting for anti-abuse.
 *
 * Combines multiple signals to create a stable fingerprint hash:
 *   - Canvas 2D rendering (GPU/driver/OS specific)
 *   - WebGL renderer info
 *   - Screen resolution + color depth
 *   - Timezone offset
 *   - Installed fonts probe
 *   - Audio context fingerprint
 *   - Platform + language + hardware concurrency
 *
 * API:
 *   window.getFingerprint() → Promise<string>   // 'fp_<hex16>'
 *   window.getRawFingerprint() → Promise<string> // full hash for debug
 *
 * Cache: localStorage 'rdl_fp' with 7-day TTL
 */

(function () {
  'use strict';

  const CACHE_KEY = 'rdl_fp';
  const CACHE_TTL = 7 * 24 * 60 * 60 * 1000; // 7 days

  // ─── Utility: SHA-256 hash via SubtleCrypto ─────────────
  async function sha256(str) {
    const buf = new TextEncoder().encode(str);
    const hash = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(hash))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
  }

  // ─── Signal 1: Canvas 2D Rendering ─────────────────────
  function getCanvasFingerprint() {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 280;
      canvas.height = 60;
      const ctx = canvas.getContext('2d');
      if (!ctx) return 'no-canvas';

      // Text rendering (different fonts produce unique pixels)
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = '#f60';
      ctx.fillRect(100, 1, 62, 20);

      ctx.fillStyle = '#069';
      ctx.font = '14px "Arial"';
      ctx.fillText('RapidDL fp 🏴‍☠️', 2, 15);

      ctx.fillStyle = 'rgba(102, 204, 0, 0.7)';
      ctx.font = '18px "Times New Roman"';
      ctx.fillText('RapidDL fp 🏴‍☠️', 4, 45);

      // Gradient
      const gradient = ctx.createLinearGradient(0, 0, 280, 0);
      gradient.addColorStop(0, '#ff0000');
      gradient.addColorStop(0.5, '#00ff00');
      gradient.addColorStop(1, '#0000ff');
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 50, 280, 10);

      // Arc
      ctx.beginPath();
      ctx.arc(50, 30, 15, 0, Math.PI * 2);
      ctx.closePath();
      ctx.fill();

      return canvas.toDataURL();
    } catch {
      return 'canvas-error';
    }
  }

  // ─── Signal 2: WebGL Renderer Info ──────────────────────
  function getWebGLFingerprint() {
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
      if (!gl) return 'no-webgl';

      const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
      if (!debugInfo) return 'no-debug-info';

      const vendor = gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) || '';
      const renderer = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) || '';

      return `${vendor}|${renderer}`;
    } catch {
      return 'webgl-error';
    }
  }

  // ─── Signal 3: Screen + Hardware ────────────────────────
  function getScreenFingerprint() {
    const s = window.screen || {};
    return [
      s.width || 0,
      s.height || 0,
      s.colorDepth || 0,
      s.pixelDepth || 0,
      window.devicePixelRatio || 1,
      navigator.hardwareConcurrency || 0,
      navigator.maxTouchPoints || 0,
    ].join('|');
  }

  // ─── Signal 4: Timezone ─────────────────────────────────
  function getTimezoneFingerprint() {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || String(new Date().getTimezoneOffset());
    } catch {
      return String(new Date().getTimezoneOffset());
    }
  }

  // ─── Signal 5: Platform + Language ──────────────────────
  function getPlatformFingerprint() {
    return [
      navigator.platform || '',
      navigator.language || '',
      (navigator.languages || []).join(','),
    ].join('|');
  }

  // ─── Signal 6: Font Detection ──────────────────────────
  function getFontFingerprint() {
    try {
      const baseFonts = ['monospace', 'sans-serif', 'serif'];
      const testFonts = [
        'Arial', 'Verdana', 'Helvetica', 'Times New Roman', 'Courier New',
        'Georgia', 'Palatino', 'Garamond', 'Comic Sans MS', 'Impact',
        'Trebuchet MS', 'Lucida Console', 'Tahoma', 'Lucida Sans Unicode',
        'Segoe UI', 'Consolas', 'Calibri', 'Cambria',
      ];

      const span = document.createElement('span');
      span.style.cssText = 'position:absolute;left:-9999px;font-size:72px;visibility:hidden';
      span.textContent = 'mmmmmmmmmmlli';
      document.body.appendChild(span);

      // Get base widths
      const baseWidths = {};
      for (const base of baseFonts) {
        span.style.fontFamily = base;
        baseWidths[base] = span.offsetWidth;
      }

      // Check which test fonts differ from base
      const detected = [];
      for (const font of testFonts) {
        for (const base of baseFonts) {
          span.style.fontFamily = `"${font}", ${base}`;
          if (span.offsetWidth !== baseWidths[base]) {
            detected.push(font);
            break;
          }
        }
      }

      document.body.removeChild(span);
      return detected.join(',');
    } catch {
      return 'font-error';
    }
  }

  // ─── Signal 7: Audio Context ────────────────────────────
  function getAudioFingerprint() {
    return new Promise(resolve => {
      try {
        const AudioCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
        if (!AudioCtx) return resolve('no-audio');

        const ctx = new AudioCtx(1, 5000, 44100);
        const oscillator = ctx.createOscillator();
        oscillator.type = 'triangle';
        oscillator.frequency.setValueAtTime(10000, ctx.currentTime);

        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.setValueAtTime(-50, ctx.currentTime);
        compressor.knee.setValueAtTime(40, ctx.currentTime);
        compressor.ratio.setValueAtTime(12, ctx.currentTime);
        compressor.attack.setValueAtTime(0, ctx.currentTime);
        compressor.release.setValueAtTime(0.25, ctx.currentTime);

        oscillator.connect(compressor);
        compressor.connect(ctx.destination);
        oscillator.start(0);

        ctx.startRendering().then(buffer => {
          const data = buffer.getChannelData(0);
          // Sum a portion of the buffer as fingerprint
          let sum = 0;
          for (let i = 4500; i < 5000; i++) {
            sum += Math.abs(data[i]);
          }
          resolve(sum.toString());
        }).catch(() => resolve('audio-render-error'));

        // Timeout fallback
        setTimeout(() => resolve('audio-timeout'), 3000);
      } catch {
        resolve('audio-error');
      }
    });
  }

  // ─── Main: Collect All Signals & Hash ───────────────────
  async function generateFingerprint() {
    const signals = [];

    // Synchronous signals
    signals.push(getCanvasFingerprint());
    signals.push(getWebGLFingerprint());
    signals.push(getScreenFingerprint());
    signals.push(getTimezoneFingerprint());
    signals.push(getPlatformFingerprint());
    signals.push(getFontFingerprint());

    // Async signals
    const audioFp = await getAudioFingerprint();
    signals.push(audioFp);

    // Combine all signals
    const raw = signals.join('|||');
    const hash = await sha256(raw);

    return { hash, raw };
  }

  // ─── Public API ─────────────────────────────────────────

  /**
   * Get cached or fresh fingerprint.
   * @returns {Promise<string>} 'fp_<16-char hex>'
   */
  window.getFingerprint = async function () {
    // Check cache
    try {
      const cached = localStorage.getItem(CACHE_KEY);
      if (cached) {
        const { fp, ts } = JSON.parse(cached);
        if (Date.now() - ts < CACHE_TTL && fp) {
          return fp;
        }
      }
    } catch { /* ignore corrupt cache */ }

    // Generate fresh
    const { hash } = await generateFingerprint();
    const fp = 'fp_' + hash.substring(0, 16);

    // Cache
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ fp, ts: Date.now() }));
    } catch { /* storage full, continue without cache */ }

    return fp;
  };

  /**
   * Get full hash (for debug / admin view).
   * @returns {Promise<string>} full SHA-256 hex
   */
  window.getRawFingerprint = async function () {
    const { hash } = await generateFingerprint();
    return hash;
  };

  // Auto-generate on load (warm cache)
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => window.getFingerprint());
  } else {
    window.getFingerprint();
  }
})();
