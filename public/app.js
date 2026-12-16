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

  // Show history
  document.getElementById('historyCard').style.display = '';
  loadHistory();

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
          Direct Link</button>`;
      }

      if (hasProxyUrl) {
        // No wait time — show buttons immediately
        // Copy Link button
        actionsHtml += `<button class="act-btn" onclick="copyText('${escAttr(r.proxyUrl)}')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="15" height="15"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
          Copy Link</button>`;
        // Download button
        actionsHtml += `<a class="act-btn act-btn-primary" href="${escHtml(r.proxyUrl)}" target="_blank" rel="noopener">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="15" height="15"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          Download</a>`;
      }
      // If deferred (wait_time > 0), buttons will be injected AFTER countdown

      // Save to Cloud (admin only)
      if (canCloud && (r.directUrl || r.proxyUrl)) {
        const cloudUrl = r.directUrl || '';
        actionsHtml += `<button class="act-btn" data-action="cloud" data-idx="${idx}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="15" height="15"><path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"/><path d="M12 12v9"/><path d="m8 17 4 4 4-4"/></svg>
          Save to Cloud</button>`;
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
            btns += `<button class="act-btn" onclick="copyText('${escAttr(proxyUrl)}')">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="15" height="15"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
              Copy Link</button>`;
            btns += `<a class="act-btn act-btn-primary" href="${escHtml(proxyUrl)}" target="_blank" rel="noopener">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="15" height="15"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
              Download</a>`;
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

// Event delegation for result card buttons (cloud)
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action="cloud"]');
  if (!btn) return;
  const idx = parseInt(btn.dataset.idx, 10);
  const r = _lastResults[idx];
  if (!r) return;
  startCloudDownload(r.directUrl, r.filename, r.fileSizeBytes || 0, btn.closest('.result-item'), idx);
});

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

async function startCloudDownload(directUrl, filename, totalSizeHint, cardEl, idx) {
  try {
    const data = await api('POST', '/api/cloud/start', { url: directUrl, filename, totalSize: totalSizeHint || 0 });
    if (data.error) { toast('error', data.error); return; }

    const sessionId = data.id;
    const serverTotalSize = data.totalSize || totalSizeHint || 0;

    // Transform card into downloading state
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
        renderCloudComplete(cardEl, msg);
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
  const downloadUrl = `${location.origin}/api/cloud/${sessionId}/file?token=${encodeURIComponent(accessToken)}`;
  const statsRow = card.querySelector('.dl-stats');
  if (statsRow) {
    statsRow.innerHTML = `
      <div style="display:flex;gap:8px;align-items:center;flex:1">
        <a class="act-btn act-btn-primary" href="${escAttr(downloadUrl)}" target="_blank" rel="noopener" style="text-decoration:none">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="15" height="15"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          Download from Server
        </a>
        <button class="act-btn" onclick="copyText('${escAttr(downloadUrl)}')">Copy Link</button>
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
  try {
    const el = document.getElementById('historyContainer');
    el.innerHTML = '<div class="skeleton" style="height:40px;margin:8px 0"></div><div class="skeleton" style="height:40px;margin:8px 0"></div>';
    const data = await api('GET', '/api/links/history');
    if (!data || !data.history) return;

    document.getElementById('histCount').textContent = data.history.length;
    if (data.history.length === 0) {
      el.innerHTML = '<div class="empty-state"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M13 3a9 9 0 00-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.954 8.954 0 0013 21a9 9 0 000-18zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z"/></svg><p>No link history yet</p><small>Generated links will appear here</small></div>';
      return;
    }
    el.innerHTML = data.history.map(h => `
      <div class="h-item">
        <div class="left">
          <span class="fname">${escHtml(h.filename)}</span>
          <span class="fsize">${escHtml(h.file_size || '')}</span>
        </div>
        <span class="ftime">${new Date(h.created_at).toLocaleString()}</span>
      </div>`).join('');
  } catch {}
}

function clearHistory() {
  document.getElementById('historyContainer').innerHTML = '';
  document.getElementById('histCount').textContent = '0';
  toast('info', 'History cleared');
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
          renderCloudComplete(div, msg);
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
