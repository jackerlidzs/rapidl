/**
 * RapidDL v2.0 — Public App (Landing Page)
 * JWT auth flow, real API calls, host status, quota UI.
 */

// ══════════════════════════════════════
// STATE
// ══════════════════════════════════════
let accessToken = null;
let currentUser = null;
let authMode = 'login';

// ══════════════════════════════════════
// API HELPER
// ══════════════════════════════════════
async function api(method, path, body, raw) {
  const headers = { 'Content-Type': 'application/json' };
  if (accessToken) headers['Authorization'] = 'Bearer ' + accessToken;
  // Attach Canvas Fingerprint header for anti-abuse tracking
  if (window.getFingerprint) {
    try { headers['X-Fingerprint'] = await window.getFingerprint(); } catch {}
  }
  const opts = { method, headers, credentials: 'include' };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(path, opts);

  // Maintenance mode detection
  if (res.status === 503) {
    try {
      const data = await res.clone().json();
      if (data.error === 'maintenance') {
        showMaintenanceNotice(data.message);
        throw new Error('maintenance');
      }
    } catch (e) {
      if (e.message === 'maintenance') throw e;
    }
  }

  if (res.status === 401 && path !== '/api/auth/refresh') {
    const refreshed = await refreshToken();
    if (refreshed) {
      headers['Authorization'] = 'Bearer ' + accessToken;
      opts.headers = headers;
      const retry = await fetch(path, opts);
      return raw ? retry : retry.json();
    }
  }
  return raw ? res : res.json();
}

function showMaintenanceNotice(message) {
  const banner = document.getElementById('maintBanner');
  if (banner) {
    document.getElementById('maintMsg').textContent = message || 'Site is under maintenance. Please check back later.';
    banner.style.display = 'flex';
  }
}

async function refreshToken() {
  try {
    const res = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'include' });
    if (res.ok) {
      const data = await res.json();
      accessToken = data.accessToken;
      return true;
    }
  } catch {}
  accessToken = null;
  currentUser = null;
  return false;
}

// Auto-refresh token every 14 minutes
setInterval(refreshToken, 14 * 60 * 1000);

// ══════════════════════════════════════
// INIT
// ══════════════════════════════════════
document.addEventListener('DOMContentLoaded', async () => {
  // Check maintenance mode on load
  try {
    const res = await fetch('/api/links/health');
    if (res.status === 503) {
      const d = await res.json();
      if (d.error === 'maintenance') showMaintenanceNotice(d.message);
    }
  } catch {}

  // Try to restore session via refresh token
  const refreshed = await refreshToken();
  if (refreshed) {
    try {
      const me = await api('GET', '/api/auth/me');
      if (me && me.user) {
        currentUser = me.user;
        applyLoggedInUI();
      }
    } catch {}
  }
  updateHostStatus();
  loadPricing();

  // Enter key on modal
  document.getElementById('mPass').addEventListener('keydown', e => {
    if (e.key === 'Enter') submitAuth();
  });
});

// ══════════════════════════════════════
// PRICING (B8 — dynamic from settings)
// ══════════════════════════════════════
async function loadPricing() {
  try {
    const data = await fetch('/api/payment/pricing').then(r => r.json());
    document.querySelectorAll('[data-pricing]').forEach(el => {
      const path = el.dataset.pricing.split('.');
      let v = data;
      for (const k of path) v = v?.[k];
      if (v != null) el.textContent = v;
    });
  } catch { /* keep static fallback values */ }
}

// ══════════════════════════════════════
// HOST STATUS
// ══════════════════════════════════════
async function updateHostStatus() {
  let hosts;
  try {
    const data = await fetch('/api/links/hosts').then(r => r.json());
    hosts = (data.hosts || []).map(h => ({ name: h.name, status: h.status, detail: h.detail }));
  } catch {
    // Network error — show unknown state instead of fake data
    hosts = [{ name: 'rapidgator.net', status: 'offline', detail: 'Status unavailable' }];
  }

  // Hosts bar chips
  const bar = document.getElementById('hostsBar');
  bar.innerHTML = '<span>Hosts</span>';
  hosts.forEach(h => {
    const dot = h.status === 'online' ? 'on' : h.status === 'limited' ? 'lim' : 'dead';
    const label = h.status === 'online' ? 'Ready' : h.status;
    bar.innerHTML += `<div class="host-chip" onclick="toggleHostPanel()"><i class="${dot}"></i><span class="chip-name">${h.name}</span><span class="chip-stat">${label}</span></div>`;
  });

  // Panel content
  const panelContent = document.getElementById('hostPanelContent');
  panelContent.innerHTML = hosts.map(h => `
    <div class="host-row">
      <div class="host-dot ${h.status}"></div>
      <div class="host-info">
        <div class="host-name">${h.name}</div>
        <div class="host-detail">${h.detail || ''}</div>
      </div>
      <span class="host-badge b-${h.status}">${h.status}</span>
    </div>
  `).join('');

  // Global status dot
  const online = hosts.filter(h => h.status === 'online').length;
  const limited = hosts.filter(h => h.status === 'limited').length;
  const dot = document.getElementById('globalDot');
  dot.className = online > 0 ? '' : limited > 0 ? 'warn' : 'off';
  const total = online + limited;
  document.getElementById('statusText').textContent = total > 0 ? `${total} Online` : 'Offline';
}

function toggleHostPanel() {
  document.getElementById('hostPanel').classList.toggle('show');
}
document.addEventListener('click', e => {
  if (!e.target.closest('.status-pill') && !e.target.closest('.host-chip')) {
    document.getElementById('hostPanel').classList.remove('show');
  }
});

// ══════════════════════════════════════
// AUTH MODAL
// ══════════════════════════════════════
function openModal(title) {
  document.getElementById('authModal').classList.add('show');
  document.getElementById('modalTitle').textContent = title || 'Welcome to RapidDL';
  document.getElementById('authError').style.display = 'none';
  document.getElementById('mUser').value = '';
  document.getElementById('mPass').value = '';
  document.getElementById('mEmail').value = '';
  setTimeout(() => document.getElementById('mUser').focus(), 100);
}
function closeModal() {
  document.getElementById('authModal').classList.remove('show');
}

function switchTab(mode) {
  authMode = mode;
  // Highlight tabs (forgot mode = no tab highlighted, treated as a sub-state of login)
  document.querySelectorAll('.m-tab').forEach((t, i) => {
    t.classList.toggle('active', mode === 'register' ? i === 1 : i === 0);
  });
  const btn = document.getElementById('authSubmit');
  const msg = document.getElementById('authMsg');
  const forgotMsg = document.getElementById('forgotMsg');
  const userField = document.getElementById('usernameField');
  const passField = document.getElementById('passwordField');
  const emailField = document.getElementById('emailField');

  if (mode === 'register') {
    userField.style.display = 'block';
    passField.style.display = 'block';
    emailField.style.display = 'block';
    btn.textContent = 'Create Account';
    msg.innerHTML = 'Already have an account? <a onclick="switchTab(\'login\')">Login here</a>';
    msg.style.display = 'block';
    forgotMsg.style.display = 'none';
  } else if (mode === 'forgot') {
    userField.style.display = 'none';
    passField.style.display = 'none';
    emailField.style.display = 'block';
    btn.textContent = 'Send Reset Link';
    msg.innerHTML = '<a onclick="switchTab(\'login\')">← Back to login</a>';
    msg.style.display = 'block';
    forgotMsg.style.display = 'none';
  } else { // login
    userField.style.display = 'block';
    passField.style.display = 'block';
    emailField.style.display = 'none';
    btn.textContent = 'Login';
    msg.innerHTML = "Don't have an account? <a onclick=\"switchTab('register')\">Register here</a>";
    msg.style.display = 'block';
    forgotMsg.style.display = 'block';
  }
  document.getElementById('authError').style.display = 'none';
}

async function submitAuth() {
  const user = document.getElementById('mUser').value.trim();
  const pass = document.getElementById('mPass').value;
  const email = document.getElementById('mEmail').value.trim();
  const errEl = document.getElementById('authError');
  const btn = document.getElementById('authSubmit');

  // Forgot password mode — only email required
  if (authMode === 'forgot') {
    if (!email) { errEl.textContent = 'Email is required'; errEl.style.display = 'block'; return; }
    btn.disabled = true;
    btn.textContent = '⏳ Sending...';
    errEl.style.display = 'none';
    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        closeModal();
        toast('success', data.message || 'If that email is registered, you will receive a reset link shortly.');
      } else {
        errEl.textContent = data.error || 'Request failed';
        errEl.style.display = 'block';
      }
    } catch {
      errEl.textContent = 'Network error. Please try again.';
      errEl.style.display = 'block';
    } finally {
      btn.disabled = false;
      btn.textContent = 'Send Reset Link';
    }
    return;
  }

  if (!user || !pass) { errEl.textContent = 'Username and password are required'; errEl.style.display = 'block'; return; }
  if (authMode === 'register' && !email) { errEl.textContent = 'Email is required'; errEl.style.display = 'block'; return; }

  btn.disabled = true;
  btn.textContent = '⏳ Please wait...';
  errEl.style.display = 'none';

  try {
    let res;
    if (authMode === 'login') {
      res = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: user, password: pass }), credentials: 'include' });
    } else {
      res = await fetch('/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: user, email, password: pass }), credentials: 'include' });
    }
    const data = await res.json();

    if (res.status === 503 && data.error === 'maintenance') {
      errEl.textContent = data.message || 'Site is under maintenance. Registration is temporarily disabled.';
      errEl.style.display = 'block';
      showMaintenanceNotice(data.message);
      return;
    }

    if (!res.ok) {
      errEl.textContent = data.error || 'Something went wrong';
      errEl.style.display = 'block';
      return;
    }

    accessToken = data.accessToken;
    currentUser = data.user;
    closeModal();
    applyLoggedInUI();
    if (authMode === 'register') {
      toast('success', 'Welcome, ' + user + '! Vui lòng kiểm tra email để xác thực.');
    } else {
      toast('success', 'Welcome back, ' + user);
    }
  } catch (err) {
    if (err.message === 'maintenance') { errEl.textContent = 'Site is under maintenance. Please try again later.'; }
    else { errEl.textContent = 'Network error. Please try again.'; }
    errEl.style.display = 'block';
  } finally {
    btn.disabled = false;
    btn.textContent = authMode === 'register' ? 'Create Account' : 'Login';
  }
}

// ══════════════════════════════════════
// EMAIL VERIFICATION (B2)
// ══════════════════════════════════════
async function resendVerification(e) {
  if (e) e.preventDefault();
  if (!accessToken) { toast('error', 'Please login first'); return; }
  try {
    const res = await fetch('/api/auth/resend-verification', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
    });
    const data = await res.json();
    if (res.ok && data.success) {
      toast('success', data.dev
        ? 'Email gửi lại (dev mode — check server console).'
        : 'Đã gửi lại email xác thực. Vui lòng kiểm tra hộp thư.');
    } else {
      toast('error', data.error || 'Failed to send verification email');
    }
  } catch {
    toast('error', 'Network error');
  }
}

// ══════════════════════════════════════
// LOGGED-IN UI
// ══════════════════════════════════════
function applyLoggedInUI() {
  if (!currentUser) return;

  document.getElementById('loginBtn').style.display = 'none';
  const up = document.getElementById('userPill');
  up.style.display = 'flex';
  document.getElementById('userName').textContent = currentUser.username;
  const rTag = document.getElementById('userRole');
  rTag.textContent = currentUser.role.charAt(0).toUpperCase() + currentUser.role.slice(1);
  rTag.className = 'role ' + currentUser.role;

  // Premium pill
  if (['vip', 'pro', 'admin'].includes(currentUser.role)) {
    const pp = document.getElementById('premPill');
    pp.style.display = 'flex';
    pp.classList.add('active');
    document.getElementById('premText').textContent = currentUser.role === 'admin' ? 'Admin' : currentUser.role.toUpperCase();
  }

  // Inspect button for admin
  document.getElementById('inspectBtn').style.display = currentUser.role === 'admin' ? '' : 'none';

  // History and Cloud Files stay hidden by default; each section is only
  // revealed after it has data (see loadHistory / loadCloudFiles).
  loadHistory();

  // Cloud files section (VIP / PRO / Admin)
  if (canUseCloud()) {
    loadCloudFiles();
  } else {
    document.getElementById('cloudFilesCard').style.display = 'none';
  }

  // Quota bar for limited users only (guest/free)
  if (['free'].includes(currentUser.role)) {
    updateQuota();
  } else {
    // Hide quota bar for unlimited roles (credits, vip, pro, admin)
    document.getElementById('quotaBar').style.display = 'none';
  }

  // Bandwidth bar — hidden on login, only shown after first generate
  document.getElementById('bwBar').style.display = 'none';
  document.getElementById('bwAlert').style.display = 'none';

  // Force password change
  if (currentUser.force_pw_change) {
    document.getElementById('pwBanner').style.display = 'flex';
  }

  // Email verification banner (B2) — show if user not verified (skip for admin/seeded accounts)
  if (currentUser.email_verified === 0 && currentUser.role !== 'admin') {
    document.getElementById('emailVerifyBanner').style.display = 'flex';
  } else {
    document.getElementById('emailVerifyBanner').style.display = 'none';
  }
}

function doLogout(e) {
  if (e) { e.preventDefault(); e.stopPropagation(); }
  api('POST', '/api/auth/logout').catch(() => {});
  accessToken = null;
  currentUser = null;
  document.getElementById('loginBtn').style.display = 'flex';
  document.getElementById('userPill').style.display = 'none';
  document.getElementById('premPill').style.display = 'none';
  document.getElementById('inspectBtn').style.display = 'none';
  document.getElementById('historyCard').style.display = 'none';
  const cloudCard = document.getElementById('cloudFilesCard');
  if (cloudCard) cloudCard.style.display = 'none';
  const cloudContainer = document.getElementById('cloudFilesContainer');
  if (cloudContainer) cloudContainer.innerHTML = '';
  _cloudFiles = [];
  document.getElementById('resultsSection').style.display = 'none';
  document.getElementById('quotaBar').style.display = 'none';
  document.getElementById('pwBanner').style.display = 'none';
  document.getElementById('emailVerifyBanner').style.display = 'none';
  document.getElementById('userDD').classList.remove('show');
  document.getElementById('bwBar').style.display = 'none';
  document.getElementById('bwAlert').style.display = 'none';
  toast('info', 'Logged out');
}

function toggleDD() { document.getElementById('userDD').classList.toggle('show'); }
document.addEventListener('click', e => {
  if (!e.target.closest('.user-pill')) document.getElementById('userDD').classList.remove('show');
});

async function refreshUserStatus() {
  try {
    const me = await api('GET', '/api/auth/me');
    if (me && me.user) { currentUser = me.user; applyLoggedInUI(); toast('info', 'Status refreshed'); }
  } catch {}
}

function showChangePassword(e) {
  if (e) { e.preventDefault(); e.stopPropagation(); }
  document.getElementById('userDD').classList.remove('show');
  toast('info', 'Change password in My Account → Profile');
  window.location.href = 'myaccount.html';
}

// ══════════════════════════════════════
// QUOTA
// ══════════════════════════════════════
async function updateQuota() {
  try {
    const data = await api('GET', '/api/user/quota');
    if (data && data.limit > 0) {
      document.getElementById('quotaBar').style.display = '';
      document.getElementById('quotaText').textContent = `${data.used}/${data.limit} links used today`;
      document.getElementById('quotaRemain').textContent = `${data.remaining} remaining`;
      const pct = Math.min(100, (data.used / data.limit) * 100);
      document.getElementById('quotaFill').style.width = pct + '%';
    }
  } catch {}
}

// ══════════════════════════════════════
// BANDWIDTH BAR
// ══════════════════════════════════════
/**
 * Update the bandwidth progress bar below the textarea.
 * @param {number} used - bytes used
 * @param {number} limit - bytes limit (0 = unlimited)
 */
function updateBandwidthBar(used, limit) {
  const bar = document.getElementById('bwBar');
  const fill = document.getElementById('bwFill');
  const text = document.getElementById('bwText');
  const alert = document.getElementById('bwAlert');

  if (!limit || limit <= 0) {
    bar.style.display = 'none';
    alert.style.display = 'none';
    return;
  }

  bar.style.display = 'block';
  const pct = Math.min(100, (used / limit) * 100);
  fill.style.width = pct + '%';

  // Color coding
  fill.className = 'bw-fill';
  bar.className = 'bw-bar';
  if (pct >= 100) {
    fill.classList.add('danger');
    bar.classList.add('danger');
  } else if (pct >= 75) {
    fill.classList.add('warn');
    bar.classList.add('warn');
  }

  // Text
  const usedFmt = formatBytes(used);
  const limitFmt = formatBytes(limit);
  const remainFmt = formatBytes(Math.max(0, limit - used));

  if (pct >= 100) {
    text.textContent = `Bandwidth: ${usedFmt} / ${limitFmt} — Đã hết!`;
  } else {
    text.textContent = `Bandwidth: ${usedFmt} / ${limitFmt} (còn ${remainFmt})`;
  }
}

/**
 * Show bandwidth exceeded alert with upgrade CTA.
 * @param {object} data - error response data from server
 */
function showBandwidthExceeded(data) {
  const alertEl = document.getElementById('bwAlert');
  const alertText = document.getElementById('bwAlertText');
  const alertAction = document.getElementById('bwAlertAction');

  // Update bandwidth bar
  updateBandwidthBar(data.used || 0, data.limit || 0);

  // Format alert text
  const usedFmt = data.usedFormatted || formatBytes(data.used || 0);
  const limitFmt = data.limitFormatted || formatBytes(data.limit || 0);
  alertText.textContent = `Đã dùng hết bandwidth hôm nay: ${usedFmt} / ${limitFmt}. Quota sẽ reset lúc 00:00.`;

  // Upgrade CTA based on role
  const role = currentUser?.role || 'guest';
  alertAction.style.background = '';  // reset
  if (!currentUser) {
    alertAction.textContent = 'Đăng ký miễn phí';
    alertAction.href = 'javascript:void(0)';
    alertAction.onclick = function () { switchTab('register'); document.getElementById('authModal').classList.add('show'); };
  } else if (role === 'free') {
    alertAction.textContent = 'Nâng cấp VIP/PRO';
    alertAction.href = 'myaccount.html#billing';
    alertAction.onclick = null;
  } else if (role === 'vip') {
    alertAction.textContent = 'Nâng cấp PRO';
    alertAction.href = 'myaccount.html#billing';
    alertAction.onclick = null;
  } else if (role === 'pro') {
    alertAction.textContent = 'Reset lúc 00:00';
    alertAction.href = 'javascript:void(0)';
    alertAction.onclick = null;
    alertAction.style.background = 'rgba(255,255,255,.06)';
  } else {
    alertAction.textContent = 'Xem gói';
    alertAction.href = 'myaccount.html#billing';
    alertAction.onclick = null;
  }

  alertEl.style.display = 'flex';
  alertEl.classList.add('show');
}

// ══════════════════════════════════════
// GENERATE LINKS
// ══════════════════════════════════════
async function handleGenerate() {
  const input = document.getElementById('linksInput').value.trim();
  if (!input) { toast('error', 'Paste at least one link'); return; }

  const urls = input.split('\n').map(l => l.trim()).filter(Boolean);

  const btn = document.getElementById('getLinksBtn');
  const origText = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="btn-spinner"></span> Generating...';

  try {
    // Build request body — include turnstile_token for guest captcha
    const reqBody = { urls };
    if (!accessToken && window._turnstileToken) {
      reqBody.turnstile_token = window._turnstileToken;
    }
    const data = await api('POST', '/api/links/generate', reqBody);

    if (data.error) {
      if (data.error === 'Daily quota exceeded') {
        const role = currentUser?.role || 'guest';
        const upgradeHint = (role === 'guest' || role === 'free') ? ' Register or upgrade to VIP for more links!' : '';
        // Show exact time user can use service again (Vietnam timezone)
        let resetInfo = '';
        if (data.resets_at) {
          const resetTime = new Date(data.resets_at);
          const resetLocal = resetTime.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Ho_Chi_Minh' });
          resetInfo = ` Resets at ${resetLocal}.`;
        }
        toast('error', `Daily quota exceeded: ${data.used}/${data.limit} links used.${resetInfo}${upgradeHint}`);
      } else if (data.error === 'Captcha verification failed') {
        toast('error', 'Captcha verification failed. Please complete the captcha and try again.');
        // Reset Turnstile widget for retry
        if (window.turnstile) { try { turnstile.reset(); } catch {} }
        window._turnstileToken = null;
      } else if (data.error === 'Daily bandwidth limit exceeded') {
        showBandwidthExceeded(data);
        toast('warn', `Bandwidth hết rồi: ${data.usedFormatted || formatBytes(data.used)} / ${data.limitFormatted || formatBytes(data.limit)}`);
      } else if (data.error === 'Insufficient credits') {
        toast('error', `Not enough credits: ${data.balance} left, need ${data.required}. Top up in Billing.`);
      } else {
        toast('error', data.error);
      }
      return;
    }

    renderResults(data.results || [], data.wait_time || 0);

    // Update quota (only show for limited roles)
    if (data.quota) {
      const role = currentUser?.role || 'guest';
      const isLimited = ['guest', 'free'].includes(role) || (!currentUser);
      if (isLimited && data.quota.limit > 0) {
        document.getElementById('quotaBar').style.display = '';
        document.getElementById('quotaText').textContent = `${data.quota.used}/${data.quota.limit} links used today`;
        const remain = data.quota.remaining === 'unlimited' ? '∞' : data.quota.remaining;
        document.getElementById('quotaRemain').textContent = `${remain} remaining`;
        const pct = Math.min(100, (data.quota.used / data.quota.limit) * 100);
        document.getElementById('quotaFill').style.width = pct + '%';
      }
    }

    // Update bandwidth bar from response (bandwidth deducted at generate time)
    if (data.bandwidth) {
      updateBandwidthBar(data.bandwidth.used, data.bandwidth.limit);
      // Update currentUser cache
      if (currentUser) {
        currentUser.bandwidth_used = data.bandwidth.used;
      }
      // Show deducted info
      if (data.bandwidth.deducted > 0) {
        toast('info', `Bandwidth: -${data.bandwidth.deductedFormatted} (còn ${data.bandwidth.remaining === 'unlimited' ? '∞' : formatBytes(data.bandwidth.remaining)})`);
      }
      // Hide alert if still has bandwidth
      if (data.bandwidth.remaining > 0 || data.bandwidth.remaining === 'unlimited') {
        document.getElementById('bwAlert').style.display = 'none';
      }
    }

    // Show credits info
    if (data.credits) {
      toast('info', `Credits: -${data.credits.deducted} (balance: ${data.credits.balance})`);
    }

    const success = (data.results || []).filter(r => r.success).length;
    if (success > 0) toast('success', `${success} link(s) generated`);

  } catch (err) {
    if (err.message === 'maintenance') toast('warn', 'Site is under maintenance. Please try again later.');
    else toast('error', 'Network error: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = origText;
  }
}

// Store results data for event delegation
let _lastResults = [];

// ══════════════════════════════════════
// MEDIA HELPERS (video player)
// ══════════════════════════════════════
const PLAYABLE_VIDEO_EXTENSIONS = ['mp4', 'm4v', 'webm', 'mov', 'ogv'];
const PLAYABLE_AUDIO_EXTENSIONS = ['mp3', 'm4a', 'wav', 'flac', 'aac', 'ogg'];
const CLOUD_PLAYABLE_EXTENSIONS = {
  mp4: 'video', m4v: 'video', webm: 'video', mov: 'video', ogv: 'video', mkv: 'video',
  mp3: 'audio', m4a: 'audio', wav: 'audio', flac: 'audio', aac: 'audio', ogg: 'audio',
};

function isVideoFile(name) {
  if (!name) return false;
  const clean = String(name).split(/[?#]/)[0];
  const m = /\.([a-z0-9]+)$/i.exec(clean);
  return !!m && PLAYABLE_VIDEO_EXTENSIONS.includes(m[1].toLowerCase());
}

/**
 * Media kind for files saved on our server (video/audio) or null.
 * Mirrors the server whitelist in src/shared/mediaStream.js.
 */
function getPlayableMediaKind(name) {
  if (!name) return null;
  const clean = String(name).split(/[?#]/)[0];
  const m = /\.([a-z0-9]+)$/i.exec(clean);
  return m ? (CLOUD_PLAYABLE_EXTENSIONS[m[1].toLowerCase()] || null) : null;
}

/**
 * Resolve the inline stream URL for a link result.
 * Server returns `streamUrl`; fall back to rewriting the proxy URL (/dl/ → /dl/stream/).
 */
function buildStreamUrl(r) {
  if (!r) return null;
  if (r.streamUrl) return r.streamUrl;
  if (r.proxyUrl) {
    try {
      const u = new URL(r.proxyUrl, location.origin);
      if (!/\/dl\/stream\//.test(u.pathname)) {
        u.pathname = u.pathname.replace(/^(\/dl\/)/, '$1stream/');
      }
      return u.toString();
    } catch {
      return r.proxyUrl.replace('/dl/', '/dl/stream/');
    }
  }
  return null;
}

/**
 * Button label with a compact variant for narrow screens.
 */
function btnLabel(full, short) {
  return `<span class="lbl-full">${full}</span><span class="lbl-short">${short || full}</span>`;
}

/**
 * Cloud download source for a link result.
 * Admins receive the direct origin URL; VIP/PRO only have their signed proxy
 * URL, so we pass its download token and let the server resolve the origin.
 */
function getCloudSource(r) {
  if (r.directUrl) return { url: r.directUrl };
  if (r.proxyUrl) {
    try {
      const token = new URL(r.proxyUrl, location.origin).searchParams.get('token');
      if (token) return { sourceToken: token };
    } catch {}
  }
  return null;
}

/**
 * "Watch Video" button for .mp4/etc results.
 */
function getWatchButtonHtml(r, idx) {
  if (!isVideoFile(r.filename)) return '';
  if (!buildStreamUrl(r)) return '';
  return `<button class="act-btn act-btn-play" data-action="play" data-idx="${idx}" title="Play video in browser">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="15" height="15"><circle cx="12" cy="12" r="10"/><polygon points="10 8 16 12 10 16 10 8" fill="currentColor" stroke="none"/></svg>
    ${btnLabel('Watch Video', 'Watch')}</button>`;
}

function renderResults(results, waitTime) {
  waitTime = waitTime || 0;
  const container = document.getElementById('resultsContainer');
  container.innerHTML = '';
  _lastResults = results;

  const role = currentUser ? currentUser.role : 'guest';
  const isAdmin = role === 'admin';
  const canProxy = ['admin', 'vip', 'pro'].includes(role);
  const canCloud = ['admin', 'vip', 'pro'].includes(role);

  results.forEach((r, idx) => {
    if (r.success) {
      // Filename (already decoded by backend)
      const displayName = escHtml(r.filename || 'unknown');
      // File size
      const sizeDisplay = r.fileSizeFormatted || r.fileSize || '';
      // Host label
      const hostLabel = escHtml(r.hostLabel || 'Rapidgator');
      // Provider (admin only)
      const providerInfo = isAdmin && r.provider ? `<span style="color:var(--tx3)">·</span> <span class="badge" style="color:var(--tx3)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="12" height="12"><circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/></svg> ${escHtml(r.provider)}</span>` : '';
      // Display URL (admin sees direct mblservices link, others see decoded proxy URL)
      // When wait_time > 0, proxyUrl is NOT in response (anti-IDM). Use downloadToken + downloadPath instead.
      const hasProxyUrl = !!r.proxyUrl;
      const hasDeferred = !!r.claimId;
      let displayUrl;
      if (isAdmin && r.directUrl) {
        displayUrl = r.directUrl;
      } else if (hasProxyUrl) {
        try { displayUrl = decodeURIComponent(r.proxyUrl); } catch { displayUrl = r.proxyUrl; }
      } else if (hasDeferred) {
        displayUrl = ''; // Will be fetched after countdown via /api/links/claim
      } else {
        displayUrl = r.url;
      }

      // Build action buttons based on role
      let actionsHtml = '';

      // Direct Link button (admin only — copies raw mblservices URL)
      if (isAdmin && r.directUrl) {
        actionsHtml += `<button class="act-btn" onclick="copyText('${escAttr(r.directUrl)}')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="15" height="15"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
          ${btnLabel('Direct Link', 'Direct')}</button>`;
      }

      if (hasProxyUrl) {
        // No wait time — show buttons immediately
        // Watch Video button (only for playable video files)
        actionsHtml += getWatchButtonHtml(r, idx);
        // Copy Link button
        actionsHtml += `<button class="act-btn" onclick="copyText('${escAttr(r.proxyUrl)}')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="15" height="15"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
          ${btnLabel('Copy Link', 'Copy')}</button>`;
        // Download button
        actionsHtml += `<a class="act-btn act-btn-primary" href="${escHtml(r.proxyUrl)}" target="_blank" rel="noopener">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="15" height="15"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          ${btnLabel('Download', 'Download')}</a>`;
      }
      // If deferred (wait_time > 0), buttons will be injected AFTER countdown

      // Save to Cloud (VIP / PRO / Admin)
      if (canCloud && getCloudSource(r)) {
        actionsHtml += `<button class="act-btn" data-action="cloud" data-idx="${idx}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="15" height="15"><path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"/><path d="M12 12v9"/><path d="m8 17 4 4 4-4"/></svg>
          ${btnLabel('Save to Cloud', 'Cloud')}</button>`;
      }

      container.innerHTML += `
        <div class="result-item" id="result-${idx}">
          <div class="r-head">
            <svg class="file-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" width="22" height="22"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
            <div>
              <div class="r-fname">${displayName}</div>
              <div class="r-meta">
                <span class="badge badge-host"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="13" height="13"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg> ${hostLabel}</span>
                <span style="color:var(--tx3)">·</span>
                ${sizeDisplay ? `<span class="badge badge-size"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="13" height="13"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg> ${escHtml(sizeDisplay)}</span><span style="color:var(--tx3)">·</span>` : ''}
                <span class="badge badge-ok"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="13" height="13"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg> Available</span>
                ${providerInfo}
              </div>
            </div>
          </div>
          <div class="r-actions" id="actions-${idx}" ${waitTime > 0 ? 'style="display:none"' : ''}>${actionsHtml}</div>
          ${waitTime > 0 ? `<div class="r-wait" id="wait-${idx}" style="padding:6px 14px;background:rgba(251,191,36,.08);border:1px solid rgba(251,191,36,.2);border-radius:8px;font-size:.82rem;color:#fbbf24;display:flex;align-items:center;gap:8px"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg> <span id="wait-text-${idx}">Please wait <strong>${waitTime}s</strong> before downloading...</span></div>` : ''}
          <div class="r-url" id="url-${idx}" ${waitTime > 0 ? 'style="display:none"' : ''}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>
            <span>${displayUrl ? escHtml(displayUrl) : ''}</span>
          </div>
        </div>`;
    } else {
      // Error/dead result
      const statusLabel = r.status === 'dead' ? '✕ Dead Link'
        : r.status === 'bandwidth' ? `✕ ${escHtml(r.error || 'Bandwidth limit exceeded')}`
        : r.status === 'filesize' ? `✕ ${escHtml(r.error || 'File too large')}`
        : `✕ ${escHtml(r.error || 'Failed')}`;

      // Build upgrade CTA based on user state
      let upgradeHtml = '';
      if (r.upgrade) {
        let ctaLink = '', ctaText = '';
        if (!currentUser) {
          ctaLink = 'javascript:void(0)" onclick="switchTab(\'register\');document.getElementById(\'authModal\').classList.add(\'show\')';
          ctaText = 'Register Free Account';
        } else if (currentUser.role === 'free' || currentUser.role === 'credits') {
          ctaLink = '/myaccount#billing';
          ctaText = 'Upgrade to VIP/PRO';
        } else if (currentUser.role === 'vip') {
          ctaLink = '/myaccount#billing';
          ctaText = 'Upgrade to PRO';
        } else {
          ctaLink = '/myaccount#billing';
          ctaText = 'View Plans';
        }
        upgradeHtml = `<div style="margin-top:8px;padding:10px 14px;background:rgba(59,130,246,.08);border:1px solid rgba(59,130,246,.2);border-radius:8px;display:flex;align-items:center;justify-content:space-between;gap:10px">
          <span style="font-size:.8rem;color:var(--ac2)">${escHtml(r.upgrade)}</span>
          <a href="${ctaLink}" style="display:inline-flex;align-items:center;gap:5px;padding:5px 14px;background:var(--ac);color:#fff;border-radius:6px;font-size:.78rem;font-weight:600;text-decoration:none;white-space:nowrap;transition:.2s">
            ${ctaText}
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" width="12" height="12"><polyline points="9 18 15 12 9 6"/></svg>
          </a>
        </div>`;
      }

      // Size badge (hide for bandwidth/filesize errors since info is already in status label)
      const sizeInfo = (r.fileSizeFormatted && r.status !== 'bandwidth' && r.status !== 'filesize') ? `<span class="badge badge-size" style="color:var(--tx3)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="13" height="13"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg> ${escHtml(r.fileSizeFormatted)}</span>` : '';
      container.innerHTML += `
        <div class="result-item error">
          <div class="r-head">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="18" height="18"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>
            <div>
              <div class="r-fname">${escHtml(r.filename || r.url)}</div>
              <div class="r-meta">
                <span class="badge badge-err">${statusLabel}</span>
                ${sizeInfo}
              </div>
            </div>
          </div>
          ${upgradeHtml}
        </div>`;
    }
  });

  document.getElementById('resultsSection').style.display = results.length ? 'block' : 'none';

  // ── Start countdown timer if waitTime > 0 ──
  // NOTE: Even if user bypasses this client-side timer, the server-side
  // claim endpoint enforces wait time and will reject early claims.
  if (waitTime > 0) {
    const successResults = results.map((r, i) => r.success ? i : -1).filter(i => i >= 0);
    if (successResults.length === 0) return;

    // Countdown — PAUSES when tab is hidden, RESUMES only when user returns
    // Uses timestamp-based tracking to prevent browser interval tricks
    let accumulatedMs = 0;          // total milliseconds counted while visible
    let visibleSince = null;        // timestamp when tab became visible
    let timerInterval = null;
    const waitTimeMs = waitTime * 1000;

    function getElapsedMs() {
      let total = accumulatedMs;
      if (visibleSince !== null) {
        total += performance.now() - visibleSince;
      }
      return total;
    }

    // Update the UI text
    function updateCountdownUI() {
      const elapsed = getElapsedMs();
      const remaining = Math.max(0, Math.ceil((waitTimeMs - elapsed) / 1000));
      successResults.forEach(idx => {
        const txt = document.getElementById(`wait-text-${idx}`);
        if (txt) txt.innerHTML = remaining > 0
          ? `Please wait <strong>${remaining}s</strong> before downloading...`
          : '✓ Ready to download!';
      });
      return remaining;
    }

    // One tick = one visible second
    async function onCountdownComplete() {
      // Reveal actions and URL — fetch download URL from server
      for (const idx of successResults) {
        const r = results[idx];

        // Fetch proxyUrl from server via claim endpoint (anti-IDM)
        let proxyUrl = r.proxyUrl || null;
        if (!proxyUrl && r.claimId) {
          // Retry up to 3 times with delay (handles transient network issues)
          for (let attempt = 1; attempt <= 3; attempt++) {
            try {
              const headers = { 'Content-Type': 'application/json' };
              // Include auth token if user is logged in
              if (accessToken) headers['Authorization'] = 'Bearer ' + accessToken;

              const resp = await fetch('/api/links/claim', {
                method: 'POST',
                headers,
                body: JSON.stringify({ claimId: r.claimId }),
              });
              const claimRes = await resp.json();
              if (claimRes.proxyUrl) {
                proxyUrl = claimRes.proxyUrl;
                r.proxyUrl = proxyUrl;
                if (claimRes.streamUrl) r.streamUrl = claimRes.streamUrl;
                break; // Success — stop retrying
              }
              // If wait_remaining is returned, server says we need to wait more
              if (claimRes.wait_remaining) {
                await new Promise(resolve => setTimeout(resolve, (claimRes.wait_remaining + 1) * 1000));
                continue;
              }
              // Claim not found — no point retrying
              if (resp.status === 404) {
                console.error(`Claim not found (attempt ${attempt}):`, claimRes.error);
                break;
              }
            } catch (e) {
              console.error(`Claim attempt ${attempt} failed:`, e);
              if (attempt < 3) await new Promise(resolve => setTimeout(resolve, 1000));
            }
          }
        }

        // Inject download buttons into empty actions container
        const actionsEl = document.getElementById(`actions-${idx}`);
        if (actionsEl && !actionsEl.dataset.ready) {
          actionsEl.dataset.ready = '1';
          if (proxyUrl) {
            let btns = '';
            btns += getWatchButtonHtml(r, idx);
            btns += `<button class="act-btn" onclick="copyText('${escAttr(proxyUrl)}')">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="15" height="15"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
              ${btnLabel('Copy Link', 'Copy')}</button>`;
            btns += `<a class="act-btn act-btn-primary" href="${escHtml(proxyUrl)}" target="_blank" rel="noopener">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="15" height="15"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
              ${btnLabel('Download', 'Download')}</a>`;
            if (canCloud && getCloudSource(r)) {
              btns += `<button class="act-btn" data-action="cloud" data-idx="${idx}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="15" height="15"><path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"/><path d="M12 12v9"/><path d="m8 17 4 4 4-4"/></svg>
                ${btnLabel('Save to Cloud', 'Cloud')}</button>`;
            }
            actionsEl.innerHTML = btns;
          } else {
            // Claim failed — show error with option to regenerate
            actionsEl.innerHTML = `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <span style="color:var(--red,#ef4444);font-size:.82rem">✕ Link expired — please generate again</span>
              <button class="act-btn" onclick="document.getElementById('urlInput').value='${escAttr(r.url)}';generateLinks()">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
                Generate Again</button>
            </div>`;
          }
        }
        if (actionsEl) actionsEl.style.display = '';

        // Inject URL display
        const urlEl = document.getElementById(`url-${idx}`);
        if (urlEl && proxyUrl) {
          const urlSpan = urlEl.querySelector('span');
          if (urlSpan && !urlSpan.textContent) {
            try { urlSpan.textContent = decodeURIComponent(proxyUrl); } catch { urlSpan.textContent = proxyUrl; }
          }
          urlEl.style.display = '';
        }

        const waitEl = document.getElementById(`wait-${idx}`);
        if (waitEl) {
          if (proxyUrl) {
            waitEl.style.background = 'rgba(45,212,191,.08)';
            waitEl.style.borderColor = 'rgba(45,212,191,.2)';
            waitEl.style.color = '#2dd4bf';
          } else {
            waitEl.style.background = 'rgba(239,68,68,.08)';
            waitEl.style.borderColor = 'rgba(239,68,68,.2)';
            waitEl.style.color = '#ef4444';
            const txt = document.getElementById(`wait-text-${idx}`);
            if (txt) txt.innerHTML = '✕ Link expired — please generate again';
          }
        }
      }
    }

    function startTicking() {
      if (timerInterval) return;
      visibleSince = performance.now();
      timerInterval = setInterval(() => {
        const remaining = updateCountdownUI();
        if (remaining <= 0) {
          stopTicking();
          document.removeEventListener('visibilitychange', onVisChange);
          onCountdownComplete();
        }
      }, 250); // check 4x/sec for smoother updates
    }

    function stopTicking() {
      if (timerInterval) {
        clearInterval(timerInterval);
        timerInterval = null;
      }
      // Save accumulated visible time
      if (visibleSince !== null) {
        accumulatedMs += performance.now() - visibleSince;
        visibleSince = null;
      }
    }

    // Track tab visibility — pause/resume countdown
    const onVisChange = () => {
      if (document.hidden) {
        stopTicking();
      } else {
        startTicking();
      }
    };
    document.addEventListener('visibilitychange', onVisChange);

    // Show initial countdown & start if tab is visible
    updateCountdownUI();
    if (!document.hidden) {
      startTicking();
    }
  }
}

// Event delegation for result card buttons (play video + cloud)
document.addEventListener('click', (e) => {
  const playBtn = e.target.closest('[data-action="play"]');
  if (playBtn) {
    const idx = parseInt(playBtn.dataset.idx, 10);
    const r = _lastResults[idx];
    if (!r) return;
    const streamUrl = buildStreamUrl(r);
    if (!streamUrl) { toast('error', 'Video stream link is not ready yet'); return; }
    const downloadUrl = r.proxyUrl || streamUrl;
    openVideoModal(streamUrl, r.filename || 'Video', downloadUrl);
    return;
  }

  const btn = e.target.closest('[data-action="cloud"]');
  if (!btn) return;
  const idx = parseInt(btn.dataset.idx, 10);
  const r = _lastResults[idx];
  if (!r) return;
  const source = getCloudSource(r);
  if (!source) { toast('error', 'Cloud download is not available for this link'); return; }
  startCloudDownload(source, r.filename, r.fileSizeBytes || 0, btn.closest('.result-item'), idx);
});

// ══════════════════════════════════════
// VIDEO PLAYER (modal + custom controls)
// Redesign v3, studied from high-star web players:
//   Video.js 10 (~40k★), Plyr (~30k★), flv.js (~23k★), hls.js (~17k★),
//   DPlayer (~16.5k★), xgplayer (~9.3k★), Shaka Player (~8.3k★),
//   MediaElement (~8.3k★), Clappr (~7.5k★), ArtPlayer (~4.2k★),
//   Media Chrome (~2.8k★), NPlayer (~1.4k★).
// Features:
//   - Glass control dock over the video with gradient scrims + auto-hide
//   - Seek bar: buffered ranges, clamped hover time tooltip, drag scrubbing, slider ARIA
//   - Settings popover (speed grid, loop, shortcut help) + speed badge when ≠ 1×
//   - Center state machine: loading / paused / ended-replay / error
//   - Keyboard map (Plyr/Video.js) with on-screen feedback + focus trap
//   - Touch: single tap toggles controls, double-tap left/right seeks ±10s
//   - Prefs persisted (volume, speed, loop) + Media Session integration
// ══════════════════════════════════════
let vpBound = false;
let vpHideTimer = null;
let vpToastTimer = null;
let vpDragging = false;
let vpDragPct = 0;
let vpCurrentUrl = null;
let vpCurrentFilename = 'Video';
let vpShowRemaining = false;
let vpLastVolume = 1;
let vpReturnFocus = null;
let vpTapTimer = null;
let vpLastTouchTap = { time: 0, side: null };
let vpPointerType = 'mouse';
let vpUserHidden = false;   // controls were hidden by the user (or by auto-hide) while playing

const VP_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const VP_PREFS_KEY = 'rdl_video_prefs';
const VP_AUTO_HIDE_MS = 3000;

const VP_ICONS = {
  play: '<polygon points="6 4 20 12 6 20 6 4"/>',
  pause: '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>',
  volLow: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>',
  volHigh: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
  mute: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/>',
  fs: '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>',
  exitfs: '<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/>',
};

function formatMediaTime(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const s = Math.floor(sec % 60);
  const m = Math.floor((sec / 60) % 60);
  const h = Math.floor(sec / 3600);
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
}

// ── User preferences (volume, speed, loop) persisted like Plyr's storage option ──
function vpLoadPrefs() {
  try {
    const raw = localStorage.getItem(VP_PREFS_KEY);
    const p = raw ? JSON.parse(raw) : {};
    return p && typeof p === 'object' ? p : {};
  } catch { return {}; }
}

function vpSavePrefs(patch) {
  try {
    localStorage.setItem(VP_PREFS_KEY, JSON.stringify({ ...vpLoadPrefs(), ...patch }));
  } catch {}
}

function showVpToast(message) {
  const el = document.getElementById('vpToast');
  if (!el) return;
  el.textContent = message;
  el.classList.add('show');
  if (vpToastTimer) clearTimeout(vpToastTimer);
  vpToastTimer = setTimeout(() => el.classList.remove('show'), 900);
}

function setVpOverlay(mode) {
  const overlay = document.getElementById('vpOverlay');
  if (!overlay) return;
  overlay.classList.remove('vp-show-loading', 'vp-show-paused', 'vp-show-ended', 'vp-show-error');
  if (mode === 'loading') overlay.classList.add('vp-show-loading');
  else if (mode === 'paused') overlay.classList.add('vp-show-paused');
  else if (mode === 'ended') overlay.classList.add('vp-show-ended');
  else if (mode === 'error') overlay.classList.add('vp-show-error');
}

function overlayModeForVideo(video) {
  if (!video) return 'paused';
  if (video.error) return 'error';
  if (video.ended) return 'ended';
  return video.paused ? 'paused' : 'playing';
}

function updateProgressUI(forcePct) {
  const video = document.getElementById('vpVideo');
  const played = document.getElementById('vpPlayed');
  const thumb = document.getElementById('vpThumb');
  const cur = document.getElementById('vpCur');
  const dur = document.getElementById('vpDur');
  const seek = document.getElementById('vpSeek');
  if (!video || !played || !thumb || !cur) return;
  if (!video.duration || !isFinite(video.duration)) return;

  const pct = forcePct !== undefined
    ? Math.min(100, Math.max(0, forcePct * 100))
    : Math.min(100, Math.max(0, (video.currentTime / video.duration) * 100));

  played.style.width = pct + '%';
  thumb.style.left = pct + '%';

  const t = forcePct !== undefined ? forcePct * video.duration : video.currentTime;
  cur.textContent = formatMediaTime(t);
  if (dur) {
    dur.textContent = vpShowRemaining
      ? '-' + formatMediaTime(Math.max(0, video.duration - t))
      : formatMediaTime(video.duration);
  }
  if (seek) {
    seek.setAttribute('aria-valuenow', String(Math.round(pct)));
    seek.setAttribute('aria-valuetext', `${formatMediaTime(t)} of ${formatMediaTime(video.duration)}`);
  }
}

function updateBufferedUI() {
  const video = document.getElementById('vpVideo');
  const buf = document.getElementById('vpBuffer');
  if (!video || !buf || !video.duration || !isFinite(video.duration)) return;
  const dur = video.duration;
  let html = '';
  for (let i = 0; i < video.buffered.length; i++) {
    const start = Math.max(0, (video.buffered.start(i) / dur) * 100);
    const end = Math.min(100, (video.buffered.end(i) / dur) * 100);
    const width = end - start;
    if (width <= 0) continue;
    html += `<span style="left:${start}%;width:${width}%"></span>`;
  }
  buf.innerHTML = html;
}

function syncPlayButton() {
  const video = document.getElementById('vpVideo');
  const icon = document.getElementById('vpPlayIcon');
  const btn = document.getElementById('vpPlayBtn');
  if (!video || !icon || !btn) return;
  const ended = video.ended;
  icon.innerHTML = video.paused ? VP_ICONS.play : VP_ICONS.pause;
  const label = ended ? 'Replay (Space)' : video.paused ? 'Play (Space)' : 'Pause (Space)';
  btn.title = label;
  btn.setAttribute('aria-label', ended ? 'Replay' : video.paused ? 'Play' : 'Pause');
}

function syncVolumeUI() {
  const video = document.getElementById('vpVideo');
  const slider = document.getElementById('vpVolume');
  const icon = document.getElementById('vpVolIcon');
  const btn = document.getElementById('vpMuteBtn');
  if (!video || !slider || !icon) return;
  const muted = video.muted || video.volume === 0;
  const shown = muted ? 0 : video.volume;
  slider.value = String(shown);
  slider.style.setProperty('--vol', `${Math.round(shown * 100)}%`);
  icon.innerHTML = muted ? VP_ICONS.mute : (shown < 0.5 ? VP_ICONS.volLow : VP_ICONS.volHigh);
  if (btn) {
    btn.title = muted ? 'Unmute (M)' : 'Mute (M)';
    btn.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
  }
}

function syncSpeedUI() {
  const video = document.getElementById('vpVideo');
  const rate = video ? (video.playbackRate || 1) : 1;
  document.querySelectorAll('#vpSpeedList .vp-speed-item').forEach((btn) => {
    const active = Math.abs(parseFloat(btn.dataset.speed) - rate) < 0.001;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-checked', active ? 'true' : 'false');
  });
  const chip = document.getElementById('vpSpeedChip');
  if (chip) {
    const custom = Math.abs(rate - 1) > 0.001;
    chip.hidden = !custom;
    chip.textContent = `${rate}×`;
  }
}

function syncLoopUI() {
  const video = document.getElementById('vpVideo');
  const item = document.getElementById('vpLoopItem');
  if (item) item.setAttribute('aria-checked', video && video.loop ? 'true' : 'false');
}

function isVpMenuOpen() {
  const menu = document.getElementById('vpMenu');
  return !!menu && !menu.hidden;
}

function isVpShortcutsOpen() {
  const el = document.getElementById('vpShortcuts');
  return !!el && !el.hidden;
}

function showControls() {
  const modal = document.getElementById('vpModal');
  const video = document.getElementById('vpVideo');
  if (!modal) return;
  vpUserHidden = false;
  modal.classList.remove('controls-hidden');
  if (vpHideTimer) { clearTimeout(vpHideTimer); vpHideTimer = null; }
  if (video && !video.paused && !video.error && !isVpMenuOpen() && !isVpShortcutsOpen()) {
    vpHideTimer = setTimeout(() => {
      vpHideTimer = null;
      const v = document.getElementById('vpVideo');
      if (v && !v.paused && !v.error && !vpDragging && !isVpMenuOpen() && !isVpShortcutsOpen()) {
        vpUserHidden = true;
        modal.classList.add('controls-hidden');
      }
    }, VP_AUTO_HIDE_MS);
  }
}

function hideControlsNow() {
  const modal = document.getElementById('vpModal');
  if (!modal) return;
  if (vpHideTimer) { clearTimeout(vpHideTimer); vpHideTimer = null; }
  vpUserHidden = true;
  modal.classList.add('controls-hidden');
}

function togglePlay() {
  const video = document.getElementById('vpVideo');
  if (!video || video.error) return;
  if (video.paused) {
    if (video.ended) {
      try { video.currentTime = 0; } catch {}
    }
    const p = video.play();
    if (p && p.catch) p.catch(() => {});
  } else {
    video.pause();
  }
}

function replayVideo() {
  const video = document.getElementById('vpVideo');
  if (!video) return;
  try { video.currentTime = 0; } catch {}
  const p = video.play();
  if (p && p.catch) p.catch(() => {
    if (!video.error) setVpOverlay('paused');
    syncPlayButton();
  });
  updateProgressUI();
  showControls();
}

function seekBy(seconds, opts) {
  const video = document.getElementById('vpVideo');
  if (!video || !isFinite(video.duration) || video.duration <= 0) return;
  const target = Math.min(Math.max(0, video.currentTime + seconds), Math.max(0, video.duration - 0.05));
  video.currentTime = target;
  updateProgressUI();
  if (opts && opts.announce) {
    showVpToast(`${seconds > 0 ? '+' : ''}${seconds}s`);
  }
  showControls();
}

function seekToPct(pct, announce) {
  const video = document.getElementById('vpVideo');
  if (!video || !isFinite(video.duration) || video.duration <= 0) return;
  const clamped = Math.min(1, Math.max(0, pct));
  video.currentTime = clamped * video.duration;
  updateProgressUI();
  if (announce) showVpToast(`${Math.round(clamped * 100)}%`);
  showControls();
}

function changeVolume(delta, announce) {
  const video = document.getElementById('vpVideo');
  if (!video) return;
  const base = video.muted ? 0 : video.volume;
  const v = Math.min(1, Math.max(0, base + delta));
  video.volume = v;
  video.muted = v === 0;
  if (v > 0) vpLastVolume = v;
  vpSavePrefs({ volume: v, muted: v === 0 });
  syncVolumeUI();
  if (announce) showVpToast(v === 0 ? 'Muted' : `Volume ${Math.round(v * 100)}%`);
  showControls();
}

function toggleMute(announce) {
  const video = document.getElementById('vpVideo');
  if (!video) return;
  const willUnmute = video.muted || video.volume === 0;
  if (willUnmute) {
    video.muted = false;
    if (video.volume === 0) video.volume = vpLastVolume || 1;
  } else {
    vpLastVolume = video.volume || vpLastVolume;
    video.muted = true;
  }
  vpSavePrefs({ volume: video.volume, muted: video.muted });
  syncVolumeUI();
  if (announce) showVpToast(video.muted ? 'Muted' : 'Unmuted');
  showControls();
}

function getFullscreenElement() {
  return document.fullscreenElement || document.webkitFullscreenElement || null;
}

function syncFullscreenUI() {
  const icon = document.getElementById('vpFsIcon');
  const btn = document.getElementById('vpFsBtn');
  const active = !!getFullscreenElement();
  if (icon) icon.innerHTML = active ? VP_ICONS.exitfs : VP_ICONS.fs;
  if (btn) {
    btn.title = active ? 'Exit fullscreen (F)' : 'Fullscreen (F)';
    btn.setAttribute('aria-label', active ? 'Exit fullscreen' : 'Fullscreen');
  }
}

function toggleVideoFullscreen(announce) {
  const modal = document.getElementById('vpModal');
  const video = document.getElementById('vpVideo');
  if (!modal) return;
  const wasFullscreen = !!getFullscreenElement();
  if (wasFullscreen) {
    if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
    else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
  } else if (modal.requestFullscreen) {
    modal.requestFullscreen().catch(() => {
      if (video && video.webkitEnterFullscreen) video.webkitEnterFullscreen();
    });
  } else if (modal.webkitRequestFullscreen) {
    modal.webkitRequestFullscreen();
  } else if (video && video.webkitEnterFullscreen) {
    video.webkitEnterFullscreen();
  }
  if (announce) showVpToast(wasFullscreen ? 'Exit fullscreen' : 'Fullscreen');
  showControls();
}

function toggleVideoPip() {
  const video = document.getElementById('vpVideo');
  if (!video) return;
  if (document.pictureInPictureElement) {
    document.exitPictureInPicture().catch(() => {});
  } else if (document.pictureInPictureEnabled && video.requestPictureInPicture) {
    video.requestPictureInPicture().then(() => showVpToast('Picture-in-Picture')).catch(() => {
      toast('error', 'Picture-in-Picture is not available for this video');
    });
  }
  showControls();
}

function openVpMenu() {
  const menu = document.getElementById('vpMenu');
  const btn = document.getElementById('vpSettingsBtn');
  if (!menu) return;
  menu.hidden = false;
  if (btn) btn.setAttribute('aria-expanded', 'true');
}

function closeVpMenu() {
  const menu = document.getElementById('vpMenu');
  const btn = document.getElementById('vpSettingsBtn');
  if (!menu) return;
  menu.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function toggleVpMenu() {
  if (isVpMenuOpen()) closeVpMenu(); else openVpMenu();
  showControls();
}

function toggleVpShortcuts(force) {
  const el = document.getElementById('vpShortcuts');
  if (!el) return;
  const open = typeof force === 'boolean' ? force : el.hidden;
  el.hidden = !open;
  if (open) closeVpMenu();
  showControls();
}

function setPlaybackRate(rate, announce) {
  const video = document.getElementById('vpVideo');
  if (!video) return;
  const r = VP_SPEEDS.includes(rate) ? rate : 1;
  // defaultPlaybackRate is what the media element resets to on load()/new src
  video.defaultPlaybackRate = r;
  video.playbackRate = r;
  vpSavePrefs({ speed: r });
  syncSpeedUI();
  if (announce) showVpToast(`Speed ${r}×`);
  showControls();
}

function stepPlaybackRate(direction) {
  const video = document.getElementById('vpVideo');
  if (!video) return;
  const cur = video.playbackRate || 1;
  let idx = VP_SPEEDS.findIndex((s) => Math.abs(s - cur) < 0.001);
  if (idx === -1) {
    idx = VP_SPEEDS.reduce((best, s, i) => Math.abs(s - cur) < Math.abs(VP_SPEEDS[best] - cur) ? i : best, 0);
  }
  const next = Math.min(VP_SPEEDS.length - 1, Math.max(0, idx + direction));
  setPlaybackRate(VP_SPEEDS[next], true);
}

function setLoop(on, announce) {
  const video = document.getElementById('vpVideo');
  if (video) video.loop = !!on;
  vpSavePrefs({ loop: !!on });
  syncLoopUI();
  if (announce) showVpToast(on ? 'Loop on' : 'Loop off');
  showControls();
}

function updateSeekTip(pct) {
  const tip = document.getElementById('vpSeekTip');
  const seek = document.getElementById('vpSeek');
  const video = document.getElementById('vpVideo');
  if (!tip || !video) return;
  const clamped = Math.min(1, Math.max(0, pct));
  tip.textContent = formatMediaTime(clamped * (isFinite(video.duration) ? video.duration : 0));
  // Clamp in pixels so the pill never overflows the seek bar's edges
  const width = seek ? seek.clientWidth : 0;
  const tipWidth = tip.offsetWidth || 52;
  if (width > 0) {
    const x = Math.min(width - tipWidth / 2, Math.max(tipWidth / 2, clamped * width));
    tip.style.left = x + 'px';
  } else {
    tip.style.left = (Math.min(0.96, Math.max(0.04, clamped)) * 100) + '%';
  }
}

function flashVpRipple(side) {
  const el = document.getElementById(side === 'left' ? 'vpRippleLeft' : 'vpRippleRight');
  if (!el) return;
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
}

function handleVideoError() {
  const video = document.getElementById('vpVideo');
  const err = video && video.error;
  const messages = {
    1: 'Playback was aborted.',
    2: 'Network error while loading the video. Check your connection and try again.',
    3: 'The video could not be decoded (unsupported codec or corrupted file).',
    4: 'This video format is not supported or the stream link has expired. Generate the link again.',
  };
  const msg = (err && messages[err.code]) || 'Unable to play this video.';
  const textEl = document.getElementById('vpErrorText');
  if (textEl) textEl.textContent = msg;
  setVpOverlay('error');
  syncPlayButton();
}

function retryVideo() {
  const video = document.getElementById('vpVideo');
  if (!video || !vpCurrentUrl) return;
  setVpOverlay('loading');
  video.src = vpCurrentUrl;
  video.load();
  const p = video.play();
  if (p && p.catch) p.catch(() => {
    if (!video.error) setVpOverlay('paused');
    syncPlayButton();
  });
  showControls();
}

function updateMediaSession() {
  if (!('mediaSession' in navigator)) return;
  try {
    if (typeof MediaMetadata !== 'undefined') {
      navigator.mediaSession.metadata = new MediaMetadata({ title: vpCurrentFilename || 'Video' });
    }
    navigator.mediaSession.setActionHandler('play', () => togglePlay());
    navigator.mediaSession.setActionHandler('pause', () => togglePlay());
    navigator.mediaSession.setActionHandler('seekbackward', () => seekBy(-10));
    navigator.mediaSession.setActionHandler('seekforward', () => seekBy(10));
    navigator.mediaSession.setActionHandler('seekto', (details) => {
      const video = document.getElementById('vpVideo');
      if (video && details && details.seekTime != null) video.currentTime = details.seekTime;
    });
  } catch {}
}

function clearMediaSession() {
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.metadata = null;
    navigator.mediaSession.setActionHandler('play', null);
    navigator.mediaSession.setActionHandler('pause', null);
    navigator.mediaSession.setActionHandler('seekbackward', null);
    navigator.mediaSession.setActionHandler('seekforward', null);
    navigator.mediaSession.setActionHandler('seekto', null);
  } catch {}
}

/**
 * Touch tap handling on the video surface (Video.js 10 / YouTube mobile pattern):
 *   - single tap: toggle the controls overlay
 *   - double tap on left/right third: seek -10s / +10s with ripple feedback
 */
function handleStageTap(e) {
  const stage = document.getElementById('vpStage');
  const video = document.getElementById('vpVideo');
  if (!stage || !video) return;

  if (isVpMenuOpen() || isVpShortcutsOpen()) {
    closeVpMenu();
    toggleVpShortcuts(false);
    return;
  }

  const rect = stage.getBoundingClientRect();
  const rel = rect.width ? (e.clientX - rect.left) / rect.width : 0.5;
  const side = rel < 0.4 ? 'left' : rel > 0.6 ? 'right' : 'center';
  const now = Date.now();

  if (side !== 'center' && vpLastTouchTap.side === side && now - vpLastTouchTap.time < 320) {
    if (vpTapTimer) { clearTimeout(vpTapTimer); vpTapTimer = null; }
    vpLastTouchTap = { time: 0, side: null };
    flashVpRipple(side);
    seekBy(side === 'left' ? -10 : 10);
    showControls();
    return;
  }

  vpLastTouchTap = { time: now, side };
  if (vpTapTimer) clearTimeout(vpTapTimer);
  vpTapTimer = setTimeout(() => {
    vpTapTimer = null;
    const modal = document.getElementById('vpModal');
    if (!modal) return;
    if (modal.classList.contains('controls-hidden')) {
      showControls();
    } else if (!video.paused) {
      hideControlsNow();
    } else {
      showControls();
    }
  }, 300);
}

function initVideoPlayer() {
  if (vpBound) return;
  const $id = (id) => document.getElementById(id);
  const video = $id('vpVideo');
  const modal = $id('vpModal');
  const seek = $id('vpSeek');
  if (!video || !modal || !seek) return;
  vpBound = true;

  const stage = $id('vpStage');

  // ── Video element events ──
  video.addEventListener('loadedmetadata', () => {
    updateProgressUI();
    updateBufferedUI();
  });
  video.addEventListener('durationchange', () => updateProgressUI());
  video.addEventListener('timeupdate', () => updateProgressUI());
  video.addEventListener('progress', updateBufferedUI);
  video.addEventListener('ratechange', syncSpeedUI);
  video.addEventListener('loadeddata', () => {
    if (!video.error) setVpOverlay(overlayModeForVideo(video));
    syncPlayButton();
  });
  video.addEventListener('canplay', () => {
    if (!video.error) setVpOverlay(overlayModeForVideo(video));
  });
  video.addEventListener('waiting', () => {
    if (!video.error) setVpOverlay('loading');
  });
  video.addEventListener('playing', () => {
    setVpOverlay('playing');
    syncPlayButton();
    updateBufferedUI();
    if (!vpUserHidden) showControls();
  });
  video.addEventListener('play', () => {
    syncPlayButton();
    if (!vpUserHidden) showControls();
  });
  video.addEventListener('pause', () => {
    syncPlayButton();
    if (!video.ended && !video.error) setVpOverlay('paused');
    vpUserHidden = false;
    showControls();
  });
  video.addEventListener('ended', () => {
    syncPlayButton();
    setVpOverlay('ended');
    vpUserHidden = false;
    showControls();
  });
  video.addEventListener('seeked', () => {
    updateProgressUI();
    updateBufferedUI();
    if (!video.error) setVpOverlay(overlayModeForVideo(video));
  });
  video.addEventListener('error', handleVideoError);
  video.addEventListener('volumechange', syncVolumeUI);

  // ── Click / double-click on video (mouse) vs tap (touch) ──
  if (stage) {
    stage.addEventListener('pointerdown', (e) => { vpPointerType = e.pointerType || 'mouse'; });
  }
  video.addEventListener('click', (e) => {
    if (vpPointerType === 'touch') {
      handleStageTap(e);
      return;
    }
    togglePlay();
  });
  video.addEventListener('dblclick', () => {
    if (vpPointerType === 'touch') return;
    toggleVideoFullscreen();
  });

  // ── Control bar buttons ──
  $id('vpPlayBtn').addEventListener('click', togglePlay);
  $id('vpBigPlay').addEventListener('click', togglePlay);
  if ($id('vpReplay')) $id('vpReplay').addEventListener('click', replayVideo);
  $id('vpBackBtn').addEventListener('click', () => seekBy(-10, { announce: true }));
  $id('vpFwdBtn').addEventListener('click', () => seekBy(10, { announce: true }));
  $id('vpMuteBtn').addEventListener('click', () => toggleMute(true));
  $id('vpPipBtn').addEventListener('click', toggleVideoPip);
  $id('vpFsBtn').addEventListener('click', () => toggleVideoFullscreen(true));
  $id('vpCloseBtn').addEventListener('click', closeVideoModal);
  $id('vpSettingsBtn').addEventListener('click', toggleVpMenu);
  $id('vpRetryBtn').addEventListener('click', retryVideo);
  $id('vpShortcutsClose').addEventListener('click', () => {
    toggleVpShortcuts(false);
    if ($id('vpSettingsBtn')) {
      try { $id('vpSettingsBtn').focus({ preventScroll: true }); } catch {}
    }
  });

  $id('vpLoopItem').addEventListener('click', () => {
    const v = $id('vpVideo');
    setLoop(v ? !v.loop : false, true);
  });

  const shortcutsItem = $id('vpShortcutsItem');
  if (shortcutsItem) {
    shortcutsItem.addEventListener('click', () => {
      closeVpMenu();
      toggleVpShortcuts(true);
    });
  }

  const speedChip = $id('vpSpeedChip');
  if (speedChip) {
    speedChip.addEventListener('click', () => {
      openVpMenu();
      showControls();
      const active = document.querySelector('#vpSpeedList .vp-speed-item.active');
      if (active) {
        try { active.focus({ preventScroll: true }); } catch {}
      }
    });
  }

  document.querySelectorAll('#vpSpeedList .vp-speed-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      setPlaybackRate(parseFloat(btn.dataset.speed), true);
      closeVpMenu();
      showControls();
    });
  });

  // Roving arrow-key navigation inside the speed grid (WAI-ARIA radio group pattern)
  const speedList = $id('vpSpeedList');
  if (speedList) {
    speedList.addEventListener('keydown', (e) => {
      const items = Array.from(speedList.querySelectorAll('.vp-speed-item'));
      const idx = items.indexOf(document.activeElement);
      if (idx === -1) return;
      let next = -1;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = Math.min(items.length - 1, idx + 1);
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = Math.max(0, idx - 1);
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = items.length - 1;
      if (next >= 0) {
        e.preventDefault();
        e.stopPropagation();
        items[next].focus();
      }
    });
  }

  $id('vpTime').addEventListener('click', () => {
    vpShowRemaining = !vpShowRemaining;
    updateProgressUI();
    showVpToast(vpShowRemaining ? 'Time remaining' : 'Total duration');
    showControls();
  });

  $id('vpVolume').addEventListener('input', (e) => {
    const v = Math.min(1, Math.max(0, parseFloat(e.target.value) || 0));
    video.volume = v;
    video.muted = v === 0;
    if (v > 0) vpLastVolume = v;
    vpSavePrefs({ volume: v, muted: v === 0 });
    syncVolumeUI();
  });

  // ── Seek bar: hover tooltip + click/drag scrubbing ──
  const pctFromEvent = (e) => {
    const rect = seek.getBoundingClientRect();
    if (!rect.width) return 0;
    return Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  };
  seek.addEventListener('pointerdown', (e) => {
    if (!video.duration || !isFinite(video.duration)) return;
    vpDragging = true;
    seek.classList.add('vp-dragging');
    try { seek.setPointerCapture(e.pointerId); } catch {}
    vpDragPct = pctFromEvent(e);
    updateSeekTip(vpDragPct);
    updateProgressUI(vpDragPct);
  });
  seek.addEventListener('pointermove', (e) => {
    const pct = pctFromEvent(e);
    if (vpDragging) {
      vpDragPct = pct;
      updateSeekTip(pct);
      updateProgressUI(pct);
    } else {
      seek.classList.add('vp-hovering');
      updateSeekTip(pct);
    }
  });
  seek.addEventListener('pointerleave', () => {
    if (!vpDragging) seek.classList.remove('vp-hovering');
  });
  const endSeekDrag = (e) => {
    if (!vpDragging) return;
    vpDragging = false;
    seek.classList.remove('vp-dragging');
    try { seek.releasePointerCapture(e.pointerId); } catch {}
    if (video.duration && isFinite(video.duration)) {
      video.currentTime = vpDragPct * video.duration;
      updateProgressUI();
    }
    showControls();
  };
  seek.addEventListener('pointerup', endSeekDrag);
  seek.addEventListener('pointercancel', endSeekDrag);

  // ── Auto-hide controls while playing ──
  const onPointerMove = (e) => {
    if (e.pointerType === 'touch') return;
    showControls();
  };
  // pointermove covers mouse, pen and touch; a plain 'mousemove' listener is
  // avoided because browsers emit a synthetic mousemove right after a touch tap,
  // which would immediately undo the tap-to-hide behaviour.
  modal.addEventListener('pointermove', onPointerMove);
  const controls = $id('vpControls');
  if (controls) {
    controls.addEventListener('mouseenter', () => {
      if (vpPointerType === 'touch') return;
      if (vpHideTimer) { clearTimeout(vpHideTimer); vpHideTimer = null; }
      modal.classList.remove('controls-hidden');
    });
    controls.addEventListener('mouseleave', () => {
      // Ignore the mouseleave fired when hiding the controls moves them away
      // from under the cursor (and synthetic mouse events after a touch tap).
      if (vpPointerType === 'touch') return;
      if (modal.classList.contains('controls-hidden')) return;
      if (!isVpMenuOpen() && !isVpShortcutsOpen()) showControls();
    });
  }

  // ── Click outside the settings menu closes it ──
  document.addEventListener('click', (e) => {
    const menu = $id('vpMenu');
    const settingsBtn = $id('vpSettingsBtn');
    if (!menu || menu.hidden) return;
    if (menu.contains(e.target) || (settingsBtn && settingsBtn.contains(e.target))) return;
    closeVpMenu();
    showControls();
  });

  // ── Fullscreen icon sync ──
  const onFsChange = () => { syncFullscreenUI(); showControls(); };
  document.addEventListener('fullscreenchange', onFsChange);
  document.addEventListener('webkitfullscreenchange', onFsChange);

  // Hide PiP button when unsupported
  if (!document.pictureInPictureEnabled) {
    const pipBtn = $id('vpPipBtn');
    if (pipBtn) pipBtn.style.display = 'none';
  }

  // ── Keyboard shortcuts (only while the player modal is open) ──
  document.addEventListener('keydown', (e) => {
    const modalEl = document.getElementById('videoModal');
    if (!modalEl || !modalEl.classList.contains('show')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const target = e.target;
    const tag = ((target && target.tagName) || '').toLowerCase();
    const isTextEntry = tag === 'textarea'
      || tag === 'select'
      || (tag === 'input' && target.type !== 'range' && target.type !== 'checkbox')
      || (target && target.isContentEditable);
    if (isTextEntry) return;

    // Let focused native controls handle their own activation / slider arrows
    if ((tag === 'button' || tag === 'a') && (e.key === ' ' || e.key === 'Enter')) return;
    if (tag === 'input' && target.type === 'range'
      && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) return;
    if (tag === 'input' && target.type === 'checkbox' && e.key === ' ') return;

    // Focus trap (WAI-ARIA dialog pattern) while the player is open
    if (e.key === 'Tab') {
      const focusables = Array.from(modalEl.querySelectorAll(
        'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )).filter((el) => el.getClientRects().length > 0);
      if (!focusables.length) { e.preventDefault(); return; }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey) {
        if (active === first || !modalEl.contains(active)) { e.preventDefault(); last.focus(); }
      } else if (active === last || !modalEl.contains(active)) {
        e.preventDefault();
        first.focus();
      }
      return;
    }

    const isToggleKey = [' ', 'Spacebar', 'k', 'K', 'm', 'M', 'f', 'F', 'i', 'I', 'p', 'P', '?', 'Escape'].includes(e.key);
    if (e.repeat && isToggleKey) return;

    const key = e.key;
    switch (key) {
      case ' ':
      case 'Spacebar':
      case 'k':
      case 'K':
        e.preventDefault();
        togglePlay();
        break;
      case 'ArrowLeft':
        e.preventDefault();
        seekBy(-5, { announce: true });
        break;
      case 'ArrowRight':
        e.preventDefault();
        seekBy(5, { announce: true });
        break;
      case 'j':
      case 'J':
        seekBy(-10, { announce: true });
        break;
      case 'l':
      case 'L':
        seekBy(10, { announce: true });
        break;
      case 'ArrowUp':
        e.preventDefault();
        changeVolume(0.05, true);
        break;
      case 'ArrowDown':
        e.preventDefault();
        changeVolume(-0.05, true);
        break;
      case 'm':
      case 'M':
        toggleMute(true);
        break;
      case 'f':
      case 'F':
        toggleVideoFullscreen(true);
        break;
      case 'i':
      case 'I':
      case 'p':
      case 'P':
        toggleVideoPip();
        break;
      case '<':
      case ',':
        stepPlaybackRate(-1);
        break;
      case '>':
      case '.':
        stepPlaybackRate(1);
        break;
      case 'Home':
        e.preventDefault();
        seekToPct(0, true);
        break;
      case 'End':
        e.preventDefault();
        seekToPct(1, true);
        break;
      case '?':
        toggleVpShortcuts();
        break;
      case 'Escape':
        if (isVpShortcutsOpen()) {
          toggleVpShortcuts(false);
        } else if (isVpMenuOpen()) {
          closeVpMenu();
          showControls();
        } else if (getFullscreenElement()) {
          toggleVideoFullscreen(false);
        } else {
          closeVideoModal();
        }
        break;
      default:
        if (key >= '0' && key <= '9') {
          e.preventDefault();
          seekToPct(parseInt(key, 10) / 10, true);
        }
    }
    showControls();
  });
}

function openVideoModal(url, filename, downloadUrl) {
  initVideoPlayer();
  const modal = document.getElementById('videoModal');
  const video = document.getElementById('vpVideo');
  if (!modal || !video) return;

  vpCurrentUrl = url;
  vpCurrentFilename = filename || 'Video';
  vpUserHidden = false;
  vpLastTouchTap = { time: 0, side: null };
  if (vpTapTimer) { clearTimeout(vpTapTimer); vpTapTimer = null; }

  const titleEl = document.getElementById('vpTitle');
  if (titleEl) {
    titleEl.textContent = vpCurrentFilename;
    titleEl.title = vpCurrentFilename;
  }

  const dlUrl = downloadUrl || url;
  const dl = document.getElementById('vpDownloadLink');
  if (dl) dl.href = dlUrl;
  const dlBtn = document.getElementById('vpDownloadBtn');
  if (dlBtn) dlBtn.href = dlUrl;

  vpReturnFocus = document.activeElement;

  // Reset UI state
  vpShowRemaining = false;
  closeVpMenu();
  toggleVpShortcuts(false);
  const toastEl = document.getElementById('vpToast');
  if (toastEl) toastEl.classList.remove('show');

  // Restore saved preferences (speed / volume / loop)
  const prefs = vpLoadPrefs();
  const savedRate = VP_SPEEDS.includes(prefs.speed) ? prefs.speed : 1;
  // defaultPlaybackRate is applied again by load(); playbackRate alone gets reset to 1
  video.defaultPlaybackRate = savedRate;
  video.playbackRate = savedRate;
  const savedVol = typeof prefs.volume === 'number' && isFinite(prefs.volume)
    ? Math.min(1, Math.max(0, prefs.volume))
    : 1;
  video.volume = savedVol;
  video.muted = prefs.muted === true || savedVol === 0;
  vpLastVolume = savedVol > 0 ? savedVol : 1;
  video.loop = prefs.loop === true;

  syncVolumeUI();
  syncPlayButton();
  syncSpeedUI();
  syncLoopUI();
  syncFullscreenUI();

  const curEl = document.getElementById('vpCur');
  const durEl = document.getElementById('vpDur');
  if (curEl) curEl.textContent = '0:00';
  if (durEl) durEl.textContent = '0:00';
  const playedEl = document.getElementById('vpPlayed');
  const bufEl = document.getElementById('vpBuffer');
  const thumbEl = document.getElementById('vpThumb');
  if (playedEl) playedEl.style.width = '0%';
  if (bufEl) bufEl.innerHTML = '';
  if (thumbEl) thumbEl.style.left = '0%';

  setVpOverlay('loading');
  video.src = url;
  video.load();

  modal.classList.add('show');
  modal.classList.remove('controls-hidden');
  document.body.style.overflow = 'hidden';

  updateMediaSession();

  // Focus the dialog itself so keyboard shortcuts work right away without a visible ring
  const dialog = document.getElementById('vpModal');
  if (dialog && typeof dialog.focus === 'function') {
    try { dialog.focus({ preventScroll: true }); } catch {}
  }

  const playPromise = video.play();
  if (playPromise && playPromise.catch) {
    playPromise.catch(() => {
      if (!video.error) setVpOverlay('paused');
      syncPlayButton();
    });
  }
  showControls();
}

function closeVideoModal() {
  const modal = document.getElementById('videoModal');
  const video = document.getElementById('vpVideo');
  if (!modal || !video) return;

  if (getFullscreenElement()) {
    if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
    else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
  }
  if (document.pictureInPictureElement) {
    document.exitPictureInPicture().catch(() => {});
  }

  try { video.pause(); } catch {}
  // Remove src so the browser aborts any in-flight range request immediately
  video.removeAttribute('src');
  try { video.load(); } catch {}

  closeVpMenu();
  toggleVpShortcuts(false);
  clearMediaSession();
  vpUserHidden = false;
  if (vpTapTimer) { clearTimeout(vpTapTimer); vpTapTimer = null; }
  if (vpHideTimer) { clearTimeout(vpHideTimer); vpHideTimer = null; }
  if (vpToastTimer) { clearTimeout(vpToastTimer); vpToastTimer = null; }
  const toastEl = document.getElementById('vpToast');
  if (toastEl) toastEl.classList.remove('show');

  modal.classList.remove('show');
  document.body.style.overflow = '';

  if (vpReturnFocus && typeof vpReturnFocus.focus === 'function') {
    try { vpReturnFocus.focus({ preventScroll: true }); } catch {}
  }
  vpReturnFocus = null;
  vpCurrentUrl = null;
}

// ══════════════════════════════════════
// PROXY & CLOUD
// ══════════════════════════════════════
function copyText(text) {
  navigator.clipboard.writeText(text).then(() => {
    toast('success', 'Copied to clipboard!');
  }).catch(() => {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    toast('success', 'Copied to clipboard!');
  });
}

function startProxy(filename) {
  window.open('/dl/' + encodeURIComponent(filename), '_blank');
}

// ══════════════════════════════════════
// CLOUD DOWNLOAD (Admin Only)
// ══════════════════════════════════════
function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return (bytes / Math.pow(1024, i)).toFixed(2) + ' ' + units[i];
}

function formatTime(seconds) {
  if (seconds <= 0) return '—';
  if (seconds < 60) return `${Math.round(seconds)}s`;
  if (seconds < 3600) { const m = Math.floor(seconds / 60); const s = Math.round(seconds % 60); return `${m}m ${s}s`; }
  const h = Math.floor(seconds / 3600); const m = Math.round((seconds % 3600) / 60);
  return `${h}h ${m}m`;
}

async function startCloudDownload(source, filename, totalSizeHint, cardEl, idx) {
  try {
    const data = await api('POST', '/api/cloud/start', { ...source, filename, totalSize: totalSizeHint || 0 });
    if (data.error) { toast('error', data.error); return; }

    const sessionId = data.id;
    const serverTotalSize = data.totalSize || totalSizeHint || 0;

    // Transform card into downloading state
    cardEl._filename = data.filename;
    cardEl._fileToken = data.fileToken || null;
    renderCloudCard(cardEl, { sessionId, filename: data.filename, totalSize: serverTotalSize, status: data.status, queuePosition: data.queuePosition || 0 });

    // Subscribe to SSE progress (pass token as query param since EventSource can't send headers)
    const sseUrl = `/api/cloud/${sessionId}/progress?token=${encodeURIComponent(accessToken)}`;
    const evtSource = new EventSource(sseUrl);
    cardEl._evtSource = evtSource;
    cardEl._sessionId = sessionId;

    evtSource.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.type === 'progress') {
        updateCloudCard(cardEl, msg);
      } else if (msg.type === 'complete') {
        evtSource.close();
        cardEl._fileToken = msg.fileToken || cardEl._fileToken;
        renderCloudComplete(cardEl, msg);
        loadCloudFiles();
        toast('success', `✅ Saved: ${msg.filename} (${formatBytes(msg.bytes)})`);
      } else if (msg.type === 'error') {
        evtSource.close();
        toast('error', `❌ Download failed: ${msg.message}`);
        renderCloudError(cardEl, msg.message || msg.status);
      }
    };

    evtSource.onerror = () => { evtSource.close(); };

    toast('success', `Cloud download started: ${data.filename}`);
  } catch (err) {
    toast('error', 'Cloud download failed: ' + err.message);
  }
}

function renderCloudCard(card, state) {
  card.className = 'result-item downloading';
  card.innerHTML = `
    <div class="r-head">
      <svg class="file-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" width="22" height="22"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
      <div>
        <div class="r-fname">${escHtml(state.filename)}</div>
        <div class="r-meta">
          <span>${state.totalSize ? formatBytes(state.totalSize) : '—'} · rapidgator.net</span>
        </div>
      </div>
      <span class="badge ${state.status === 'queued' ? 'badge-warn' : 'badge-dl'}" id="cbadge-${state.sessionId}">
        ${state.status === 'queued' ? 'QUEUED #' + state.queuePosition : 'DOWNLOADING'}
      </span>
    </div>
    <div class="dl-progress">
      <div class="dl-labels">
        <span id="cpct-${state.sessionId}">0%</span>
        <span id="csize-${state.sessionId}">0 B / ${state.totalSize ? formatBytes(state.totalSize) : '—'}</span>
      </div>
      <div class="dl-track"><div class="dl-fill" id="cbar-${state.sessionId}" style="width:0%"></div></div>
    </div>
    <div class="dl-stats">
      <span>Speed: <strong id="cspeed-${state.sessionId}">—</strong> · ETA: <strong id="ceta-${state.sessionId}">—</strong></span>
      <div class="dl-ctrls">
        <button class="dl-ctrl" title="Pause" onclick="cloudControl('${state.sessionId}','pause')">⏸</button>
        <button class="dl-ctrl dl-cancel" title="Cancel" onclick="cloudControl('${state.sessionId}','cancel')">✕</button>
      </div>
    </div>`;
}

function updateCloudCard(card, data) {
  const id = card._sessionId;
  const pct = document.getElementById(`cpct-${id}`);
  const size = document.getElementById(`csize-${id}`);
  const bar = document.getElementById(`cbar-${id}`);
  const speed = document.getElementById(`cspeed-${id}`);
  const eta = document.getElementById(`ceta-${id}`);
  const badge = document.getElementById(`cbadge-${id}`);

  if (pct) pct.textContent = `${Math.round(data.progress)}%`;
  if (size) size.textContent = `${data.formattedDownloaded || formatBytes(data.downloadedSize)} / ${data.formattedTotal || formatBytes(data.totalSize)}`;
  if (bar) bar.style.width = `${data.progress}%`;
  if (speed) speed.textContent = data.formattedSpeed || (data.speed > 0 ? formatBytes(data.speed) + '/s' : '—');
  if (eta) eta.textContent = data.formattedEta || (data.eta > 0 ? formatTime(data.eta) : '—');
  if (badge) {
    badge.textContent = data.status === 'paused' ? 'PAUSED' : 'DOWNLOADING';
    badge.className = data.status === 'paused' ? 'badge badge-warn' : 'badge badge-dl';
  }
}

function renderCloudComplete(card, data) {
  card.className = 'result-item complete';
  const badge = card.querySelector('.badge');
  if (badge) { badge.textContent = 'SAVED'; badge.className = 'badge badge-ok'; }

  const bar = card.querySelector('.dl-fill');
  if (bar) bar.style.width = '100%';

  const pct = card.querySelector('[id^="cpct-"]');
  if (pct) pct.textContent = '100%';

  const sessionId = card._sessionId;
  const filename = (data && data.filename) || card._filename || '';
  const fileToken = (data && data.fileToken) || card._fileToken || null;
  const downloadUrl = cloudFileBaseUrl(sessionId, fileToken);
  const mediaKind = getPlayableMediaKind(filename);
  const statsRow = card.querySelector('.dl-stats');
  if (statsRow) {
    const playLabel = mediaKind === 'audio' ? 'Listen from Server' : 'Watch from Server';
    const playShort = mediaKind === 'audio' ? 'Listen' : 'Watch';
    const watchBtn = mediaKind
      ? `<button class="act-btn act-btn-play" title="${mediaKind === 'audio' ? 'Play audio from server' : 'Play video from server'}"
          onclick="openVideoModal('${escAttr(downloadUrl + '&inline=1')}', '${escAttr(filename)}', '${escAttr(downloadUrl)}')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="15" height="15"><circle cx="12" cy="12" r="10"/><polygon points="10 8 16 12 10 16 10 8" fill="currentColor" stroke="none"/></svg>
          ${btnLabel(playLabel, playShort)}</button>`
      : '';
    statsRow.innerHTML = `
      <div class="cloud-actions">
        ${watchBtn}
        <a class="act-btn act-btn-primary" href="${escAttr(downloadUrl)}" target="_blank" rel="noopener" style="text-decoration:none">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="15" height="15"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          ${btnLabel('Download from Server', 'Download')}
        </a>
        <button class="act-btn" onclick="copyText('${escAttr(downloadUrl)}')">${btnLabel('Copy Link', 'Copy')}</button>
      </div>`;
  }
}

function renderCloudError(card, message) {
  card.className = 'result-item error';
  const badge = card.querySelector('.badge');
  if (badge) { badge.textContent = 'FAILED'; badge.className = 'badge badge-err'; }

  const statsRow = card.querySelector('.dl-stats');
  if (statsRow) {
    statsRow.innerHTML = `<span style="color:var(--red,#ef4444)">${escHtml(message)}</span>`;
  }
}

async function cloudControl(sessionId, action) {
  try {
    const data = await api('POST', `/api/cloud/${sessionId}/control`, { action });
    if (action === 'cancel') {
      toast('info', 'Download cancelled');
      // Remove card after animation
      const cards = document.querySelectorAll('.result-item');
      cards.forEach(card => {
        if (card._sessionId === sessionId) {
          card.style.transition = 'opacity .3s, max-height .3s';
          card.style.opacity = '0';
          card.style.maxHeight = '0';
          card.style.overflow = 'hidden';
          setTimeout(() => card.remove(), 350);
        }
      });
    } else if (action === 'pause') {
      toast('info', 'Download paused');
    } else if (action === 'resume') {
      toast('info', 'Download resumed');
    }
  } catch (err) {
    toast('error', 'Control error: ' + err.message);
  }
}

async function startCloud(url, filename) {
  try {
    const data = await api('POST', '/api/cloud/start', { url, filename });
    if (data.error) { toast('error', data.error); return; }
    toast('success', `Cloud download started: ${data.filename}`);
  } catch (err) {
    toast('error', 'Cloud download failed: ' + err.message);
  }
}

// ══════════════════════════════════════
// INSPECT (admin only)
// ══════════════════════════════════════
async function handleInspect() {
  const input = document.getElementById('linksInput').value.trim();
  if (!input) { toast('error', 'Paste a link to inspect'); return; }

  const url = input.split('\n')[0].trim();
  showLoading('Inspecting...');

  try {
    const data = await api('POST', '/api/links/inspect', { url });
    document.getElementById('inspectMeta').innerHTML = `
      <strong>URL:</strong> ${escHtml(url)}<br>
      <strong>File:</strong> ${escHtml(data.fileInfo?.filename || '?')} · <strong>Size:</strong> ${escHtml(data.fileInfo?.size || '?')}<br>
      <strong>Best Link:</strong> ${escHtml(data.extractedLinks?.bestGuess || 'None')}<br>
      <strong>Provider:</strong> ${escHtml(data.provider || '?')}
    `;
    document.getElementById('inspectHtml').textContent = data.rawHtml || data.error || 'No response';
    document.getElementById('inspectModal').classList.add('show');
  } catch (err) {
    toast('error', 'Inspect failed: ' + err.message);
  } finally {
    hideLoading();
  }
}

// ══════════════════════════════════════
// HISTORY
// ══════════════════════════════════════
async function loadHistory() {
  const card = document.getElementById('historyCard');
  try {
    const el = document.getElementById('historyContainer');
    el.innerHTML = '<div class="skeleton" style="height:40px;margin:8px 0"></div><div class="skeleton" style="height:40px;margin:8px 0"></div>';
    const data = await api('GET', '/api/links/history');
    if (!data || !data.history) {
      if (card) card.style.display = 'none';
      return;
    }

    document.getElementById('histCount').textContent = data.history.length;
    if (data.history.length === 0) {
      // Nothing to show: keep the History section hidden instead of showing
      // an empty-state box on Home.
      if (card) card.style.display = 'none';
      el.innerHTML = '';
      return;
    }
    if (card) card.style.display = '';
    el.innerHTML = data.history.map(h => `
      <div class="h-item">
        <div class="left">
          <span class="fname">${escHtml(h.filename)}</span>
          <span class="fsize">${escHtml(h.file_size || '')}</span>
        </div>
        <span class="ftime">${new Date(h.created_at).toLocaleString()}</span>
      </div>`).join('');
  } catch {
    if (card) card.style.display = 'none';
  }
}

async function clearHistory() {
  if (!confirm('Clear all link history? This cannot be undone.')) return;
  try {
    const data = await api('DELETE', '/api/links/history');
    if (!data || !data.success) {
      toast('error', (data && data.error) || 'Failed to clear history');
      return;
    }
    toast('success', `Cleared ${data.deleted ?? 0} entries`);
    await loadHistory();
    // Cloud files only appear while their history exists, so refresh them too.
    if (canUseCloud()) await loadCloudFiles();
  } catch (err) {
    toast('error', 'Failed to clear history: ' + err.message);
  }
}

// ══════════════════════════════════════
// UTILITIES
// ══════════════════════════════════════
function toast(type, msg) {
  const box = document.getElementById('toastBox');
  const t = document.createElement('div');
  const icons = { success: '✓', error: '✕', warn: '⚠' };
  t.className = 'toast ' + type;
  t.textContent = (icons[type] || 'ℹ') + ' ' + msg;
  box.appendChild(t);
  setTimeout(() => t.remove(), 3200);
}

function showLoading(text) {
  document.getElementById('loadingText').textContent = text || 'Processing...';
  document.getElementById('loadingOverlay').classList.add('show');
}
function hideLoading() {
  document.getElementById('loadingOverlay').classList.remove('show');
}

function escHtml(str) {
  if (!str) return '';
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function escAttr(str) {
  if (!str) return '';
  return String(str).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '\\"');
}

// ══════════════════════════════════════
// CLOUD FILES (persisted on server)
// ══════════════════════════════════════
let _cloudFiles = [];
const CLOUD_ROLES = ['admin', 'vip', 'pro'];

function canUseCloud() {
  return !!currentUser && CLOUD_ROLES.includes(currentUser.role);
}

/**
 * Build the base URL for a saved cloud file.
 * Uses the long-lived signed file token when available; falls back to the
 * current access token for older responses.
 */
function cloudFileBaseUrl(id, fileToken) {
  const safeId = encodeURIComponent(id);
  if (fileToken) {
    return `${location.origin}/api/cloud/${safeId}/file?ftoken=${encodeURIComponent(fileToken)}`;
  }
  return `${location.origin}/api/cloud/${safeId}/file?token=${encodeURIComponent(accessToken || '')}`;
}

function findCloudFile(id) {
  return _cloudFiles.find(f => f.id === id) || null;
}

function renderCloudFileRow(f) {
  const mediaKind = f.mediaKind || getPlayableMediaKind(f.filename);
  const downloadUrl = cloudFileBaseUrl(f.id, f.fileToken);
  const playLabel = mediaKind === 'audio' ? 'Listen' : 'Watch';
  const typeBadge = mediaKind
    ? `<span class="badge badge-ok">${mediaKind === 'audio' ? 'Audio' : 'Video'}</span>`
    : '';
  const created = f.createdAt ? new Date(f.createdAt).toLocaleString() : '';

  return `<div class="cf-item" id="cf-${escHtml(f.id)}">
    <div class="cf-info">
      <div class="cf-name" id="cf-name-${escHtml(f.id)}">${escHtml(f.filename)}</div>
      <div class="cf-meta">
        <span>${escHtml(f.formattedSize || formatBytes(f.fileSize || 0))}</span>
        ${created ? `<span>·</span><span>${escHtml(created)}</span>` : ''}
        ${f.username ? `<span>·</span><span>${escHtml(f.username)}</span>` : ''}
        ${typeBadge}
      </div>
    </div>
    <div class="cf-actions">
      ${mediaKind ? `<button class="act-btn act-btn-play" onclick="playCloudFile('${escAttr(f.id)}')" title="${mediaKind === 'audio' ? 'Listen from server' : 'Watch from server'}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><circle cx="12" cy="12" r="10"/><polygon points="10 8 16 12 10 16 10 8" fill="currentColor" stroke="none"/></svg>
        ${btnLabel(playLabel, playLabel)}</button>` : ''}
      <a class="act-btn act-btn-primary" href="${escAttr(downloadUrl)}" target="_blank" rel="noopener" style="text-decoration:none">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
        ${btnLabel('Download', 'Download')}</a>
      <button class="act-btn" onclick="editCloudFile('${escAttr(f.id)}')" title="Rename file">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
        ${btnLabel('Rename', 'Rename')}</button>
      <button class="act-btn act-btn-danger" onclick="deleteCloudFile('${escAttr(f.id)}')" title="Delete file from server">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
        ${btnLabel('Delete', 'Delete')}</button>
    </div>
  </div>`;
}

function renderCloudFiles() {
  const container = document.getElementById('cloudFilesContainer');
  const countEl = document.getElementById('cloudFileCount');
  if (!container) return;
  if (countEl) countEl.textContent = String(_cloudFiles.length);

  if (_cloudFiles.length === 0) {
    container.innerHTML = `<div class="empty-state">
      <svg viewBox="0 0 24 24" fill="currentColor"><path d="M19.35 10.04A7.49 7.49 0 0 0 12 4C9.11 4 6.6 5.64 5.35 8.04A5.994 5.994 0 0 0 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z"/></svg>
      <p>No cloud files yet</p>
      <small>Saved downloads will appear here — playable straight from the server</small>
    </div>`;
    return;
  }

  container.innerHTML = _cloudFiles.map(renderCloudFileRow).join('');
}

async function loadCloudFiles() {
  const card = document.getElementById('cloudFilesCard');
  if (!card) return;
  if (!canUseCloud()) {
    card.style.display = 'none';
    return;
  }

  const container = document.getElementById('cloudFilesContainer');
  const countEl = document.getElementById('cloudFileCount');
  if (container && !container.innerHTML) {
    container.innerHTML = '<div class="skeleton" style="height:42px;margin:8px 0"></div><div class="skeleton" style="height:42px;margin:8px 0"></div>';
  }

  try {
    const data = await api('GET', '/api/cloud/files');
    if (!data || data.error) {
      // Keep the section hidden by default when there is nothing to list.
      card.style.display = 'none';
      if (container) container.innerHTML = '';
      return;
    }
    _cloudFiles = data.files || [];
    if (_cloudFiles.length === 0) {
      if (countEl) countEl.textContent = '0';
      if (container) container.innerHTML = '';
      card.style.display = 'none';
      return;
    }
    card.style.display = '';
    renderCloudFiles();
  } catch (err) {
    card.style.display = 'none';
    if (container) container.innerHTML = '';
  }
}

function playCloudFile(id) {
  const f = findCloudFile(id);
  if (!f) return;
  const mediaKind = f.mediaKind || getPlayableMediaKind(f.filename);
  if (!mediaKind) { toast('error', 'This file type cannot be played in the browser'); return; }
  const base = cloudFileBaseUrl(f.id, f.fileToken);
  openVideoModal(base + '&inline=1', f.filename, base);
}

function editCloudFile(id) {
  const f = findCloudFile(id);
  if (!f) return;
  const nameEl = document.getElementById(`cf-name-${id}`);
  if (!nameEl) return;
  nameEl.innerHTML = `<div class="cf-edit-row">
    <input class="cf-rename-input" id="cf-input-${escAttr(id)}" value="${escAttr(f.filename)}" maxlength="200"
      placeholder="New filename"
      onkeydown="if(event.key==='Enter'){event.preventDefault();saveCloudFileRename('${escAttr(id)}')}else if(event.key==='Escape'){event.preventDefault();cancelCloudFileRename()}">
    <button class="act-btn act-btn-primary" onclick="saveCloudFileRename('${escAttr(id)}')">Save</button>
    <button class="act-btn" onclick="cancelCloudFileRename()">Cancel</button>
  </div>`;
  const input = document.getElementById(`cf-input-${id}`);
  if (input) {
    input.focus();
    const dot = input.value.lastIndexOf('.');
    try { input.setSelectionRange(0, dot > 0 ? dot : input.value.length); } catch {}
  }
}

function cancelCloudFileRename() {
  renderCloudFiles();
}

async function saveCloudFileRename(id) {
  const input = document.getElementById(`cf-input-${id}`);
  if (!input) return;
  const newName = input.value.trim();
  if (!newName) { toast('error', 'Filename is required'); input.focus(); return; }
  if (/[\\/]/.test(newName)) { toast('error', 'Filename must not contain / or \\'); input.focus(); return; }

  try {
    const data = await api('PATCH', `/api/cloud/files/${encodeURIComponent(id)}`, { filename: newName });
    if (data.error) { toast('error', data.error); return; }
    toast('success', `Renamed to ${data.file?.filename || newName}`);
    await loadCloudFiles();
    document.querySelectorAll('.result-item').forEach(card => {
      if (card._sessionId === id) {
        card._filename = data.file?.filename || newName;
        const nameEl = card.querySelector('.r-fname');
        if (nameEl) nameEl.textContent = data.file?.filename || newName;
      }
    });
  } catch (err) {
    toast('error', 'Rename failed: ' + err.message);
  }
}

async function deleteCloudFile(id) {
  const f = findCloudFile(id);
  if (!f) return;
  if (!confirm(`Delete "${f.filename}" from server? This cannot be undone.`)) return;

  try {
    const data = await api('DELETE', `/api/cloud/files/${encodeURIComponent(id)}`);
    if (data.error) { toast('error', data.error); return; }
    toast('success', `Deleted: ${f.filename}`);
    document.querySelectorAll('.result-item').forEach(card => {
      if (card._sessionId === id) card.remove();
    });
    await loadCloudFiles();
  } catch (err) {
    toast('error', 'Delete failed: ' + err.message);
  }
}

// ══════════════════════════════════════
// RECONNECT ACTIVE CLOUD DOWNLOADS
// ══════════════════════════════════════
async function reconnectActiveDownloads() {
  try {
    const data = await api('GET', '/api/cloud/list');
    if (!data.sessions || data.sessions.length === 0) return;

    const active = data.sessions.filter(s => s.status !== 'cancelled' && s.status !== 'complete' && s.status !== 'failed');
    if (active.length === 0) return;

    document.getElementById('resultsSection').style.display = 'block';
    const container = document.getElementById('resultsContainer');

    active.forEach(s => {
      const div = document.createElement('div');
      div.className = 'result-item downloading';
      container.appendChild(div);
      div._filename = s.filename;

      renderCloudCard(div, {
        sessionId: s.id,
        filename: s.filename,
        status: s.status,
        totalSize: s.totalSize,
        queuePosition: 0,
      });

      const sseUrl = `/api/cloud/${s.id}/progress?token=${encodeURIComponent(accessToken)}`;
      const evtSource = new EventSource(sseUrl);
      div._evtSource = evtSource;
      div._sessionId = s.id;

      evtSource.onmessage = (event) => {
        const msg = JSON.parse(event.data);
        if (msg.type === 'progress') {
          updateCloudCard(div, msg);
        } else if (msg.type === 'complete') {
          evtSource.close();
          div._fileToken = msg.fileToken || div._fileToken;
          renderCloudComplete(div, msg);
          loadCloudFiles();
          toast('success', `✅ Saved: ${msg.filename} (${formatBytes(msg.bytes)})`);
        } else if (msg.type === 'error') {
          evtSource.close();
          renderCloudError(div, msg.message || msg.status);
        }
      };

      evtSource.onerror = () => { evtSource.close(); };
    });
  } catch {
    // Server might not be reachable or user not authorized
  }
}

// Auto-reconnect on page load (after auth is restored)
setTimeout(() => {
  if (currentUser && ['admin', 'vip', 'pro'].includes(currentUser.role)) {
    reconnectActiveDownloads();
  }
}, 2000);
