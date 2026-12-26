/**
 * RapidDL v2.0 — Admin Dashboard JS
 * Real API integration with JWT auth.
 */

let accessToken = null;
let currentUser = null;

// ══════════════════════════════════════
// API
// ══════════════════════════════════════
async function api(method, path, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (accessToken) headers['Authorization'] = 'Bearer ' + accessToken;
  const opts = { method, headers, credentials: 'include' };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(path, opts);
  if (res.status === 401 && path !== '/api/auth/refresh') {
    const ok = await refreshToken();
    if (ok) {
      headers['Authorization'] = 'Bearer ' + accessToken;
      opts.headers = headers;
      return (await fetch(path, opts)).json();
    }
    window.location.href = '/?login=admin';
    return {};
  }
  return res.json();
}

async function refreshToken() {
  try {
    const res = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'include' });
    if (res.ok) { accessToken = (await res.json()).accessToken; return true; }
  } catch {}
  return false;
}

// Auto-refresh token every 14 minutes
setInterval(refreshToken, 14 * 60 * 1000);

// ══════════════════════════════════════
// INIT
// ══════════════════════════════════════
function showAdminUI() {
  document.getElementById('adminLoginScreen').style.display = 'none';
  document.getElementById('adminSidebar').style.display = '';
  document.getElementById('adminMain').style.display = '';
}

document.addEventListener('DOMContentLoaded', async () => {
  if (!await refreshToken()) return; // stay on login screen
  try {
    const me = await api('GET', '/api/auth/me');
    if (!me.user || me.user.role !== 'admin') return; // stay on login screen
    currentUser = me.user;
    document.getElementById('sbUsername').textContent = currentUser.username;
    document.getElementById('sbAvatar').textContent = currentUser.username.charAt(0).toUpperCase();
    showAdminUI();
  } catch { return; }

  initFromHash();
  loadDashboard();
});

// ══════════════════════════════════════
// NAVIGATION
// ══════════════════════════════════════
const titles = {
  dashboard: 'Dashboard', users: 'Users', accounts: 'Providers',
  payments: 'Payments', logs: 'Logs', settings: 'Settings',
  links: 'Get Links', downloads: 'Downloads', system: 'System Tools',
  blacklist: 'Blacklist'
};

function go(page, evt) {
  history.replaceState(null, '', '#' + page);
  document.querySelectorAll('.sb-item').forEach(b => b.classList.remove('active'));
  if (evt?.currentTarget) evt.currentTarget.classList.add('active');
  else document.querySelectorAll('.sb-item').forEach(b => {
    if (b.getAttribute('onclick')?.includes("'" + page + "'")) b.classList.add('active');
  });
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  const t = document.getElementById('p-' + page);
  if (t) t.classList.add('active');
  document.getElementById('pageTitle').textContent = titles[page] || page;

  // Close mobile sidebar on navigate
  document.getElementById('adminSidebar')?.classList.remove('mobile-open');

  // Load data per page
  if (page === 'dashboard') loadDashboard();
  else if (page === 'users') loadUsers();
  else if (page === 'accounts') loadProviders();
  else if (page === 'payments') loadPayments();
  else if (page === 'logs') loadLogs();
  else if (page === 'settings') loadSettings();
  else if (page === 'downloads') startDownloadPolling();
  else if (page === 'system') loadSystemTools();
  else if (page === 'blacklist') loadBlacklist();

  // Stop download polling when leaving that page
  if (page !== 'downloads' && _dlPollInterval) {
    clearInterval(_dlPollInterval);
    _dlPollInterval = null;
  }
}

function initFromHash() {
  const h = location.hash.replace('#', '');
  if (h && titles[h]) go(h); else go('dashboard');
}
window.addEventListener('hashchange', initFromHash);

// ══════════════════════════════════════
// DASHBOARD
// ══════════════════════════════════════
async function loadDashboard() {
  // Show loading skeleton for stats
  ['s-users','s-links','s-prov','s-uptime'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = '<div class="skeleton skeleton-val"></div>';
  });
  try {
    const s = await api('GET', '/api/admin/stats');
    document.getElementById('s-users').textContent = s.users.total;
    document.getElementById('s-users-sub').innerHTML = `<span style="color:var(--ac2)">${s.users.premium} premium</span><span>${s.users.free} free</span><span style="color:var(--red)">${s.users.banned} banned</span>`;
    document.getElementById('s-links').textContent = s.links.today;
    document.getElementById('s-links-sub').innerHTML = `<span>Total: ${s.links.total.toLocaleString()}</span>`;
    document.getElementById('s-prov').textContent = s.provider.total;
    document.getElementById('s-prov-sub').innerHTML = `<span style="color:var(--green)">${s.provider.active} active</span><span style="color:var(--red)">${s.provider.expired} expired</span>`;
    const h = Math.floor(s.system.uptime / 3600);
    const m = Math.floor((s.system.uptime % 3600) / 60);
    document.getElementById('s-uptime').textContent = h > 0 ? `${h}h${m}m` : `${m}m`;
    document.getElementById('s-uptime-sub').innerHTML = `<span>${s.system.node_version}</span><span>${s.system.memory_mb}MB RAM</span>`;
  } catch {}

  // Providers table
  try {
    const p = await api('GET', '/api/provider/accounts');
    const arr = p.accounts || [];
    document.getElementById('dashProviders').innerHTML = arr.length === 0 ? '<span style="color:var(--tx3)">No providers</span>' :
      `<table><tr><th>Account</th><th>Status</th><th>Expiry</th></tr>${arr.map(a => `<tr><td class="mono">${esc(a.username)}</td><td><span class="badge ${a.premium ? 'b-ok' : 'b-expired'}">${a.premium ? 'Active' : 'Expired'}</span></td><td>${a.expires_at ? fmtDate(a.expires_at) : '—'}</td></tr>`).join('')}</table>`;
  } catch {}

  // Logs
  try {
    const l = await api('GET', '/api/admin/logs?lines=15');
    document.getElementById('dashLogs').textContent = (l.lines || []).join('\n') || 'No logs';
  } catch {}

  // System info
  loadSystemInfo();
}


// ══════════════════════════════════════
// USERS
// ══════════════════════════════════════
async function loadUsers() {
  const search = document.getElementById('userSearch')?.value || '';
  const role = document.getElementById('userRoleFilter')?.value || '';
  const status = document.getElementById('userStatusFilter')?.value || '';
  try {
    const d = await api('GET', `/api/admin/users?limit=100&search=${encodeURIComponent(search)}&role=${role}&status=${status}`);
    const tb = document.getElementById('usersTable');
    tb.innerHTML = (d.users || []).map(u => {
      const bwPct = u.bandwidth_limit > 0 ? Math.min(100, Math.round(u.bandwidth_used / u.bandwidth_limit * 100)) : 0;
      const bwColor = bwPct > 80 ? 'var(--red)' : bwPct > 50 ? 'var(--amber)' : 'var(--green)';
      const bwText = u.bandwidth_limit === 0 ? 'Unlimited' : `${formatBytes(u.bandwidth_used)}/${formatBytes(u.bandwidth_limit)}`;
      const creditText = ['credits','free','vip','pro'].includes(u.role) ? u.credit_balance : '\u2014';

      return `<tr>
      <td>${u.role !== 'admin' ? `<input type="checkbox" class="user-cb" data-id="${u.id}" data-name="${esc(u.username)}" onchange="updateBulkBtn()">` : ''}</td>
      <td class="cell-truncate">
        <div class="mono" style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(u.username)}</div>
        <div style="font-size:.65rem;color:var(--tx3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(u.email)}</div>
      </td>
      <td><span class="badge b-${u.role}">${u.role}</span></td>
      <td style="font-size:.75rem;font-family:'JetBrains Mono',monospace">${creditText}</td>
      <td>
        <div style="font-size:.65rem;color:${u.bandwidth_limit === 0 ? 'var(--green)' : 'var(--tx3)'};margin-bottom:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${bwText}</div>
        ${u.bandwidth_limit > 0 ? `<div style="height:3px;background:rgba(255,255,255,.06);border-radius:2px;overflow:hidden"><div style="height:100%;width:${bwPct}%;background:${bwColor};border-radius:2px"></div></div>` : ''}
      </td>
      <td><span class="badge b-${u.status}">${u.status}</span></td>
      <td style="color:var(--tx3);font-size:.65rem">${u.last_login ? new Date(u.last_login).toLocaleDateString() : '\u2014'}</td>
      <td>
        <div class="act-row">
          <button class="btn-sm" onclick="viewUserDetail(${u.id})" title="Detail"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M19 3H5a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2V5a2 2 0 00-2-2zM9 17H7v-7h2v7zm4 0h-2V7h2v10zm4 0h-2v-4h2v4z"/></svg></button>
          <button class="btn-sm" onclick="adjustCredits(${u.id},'${esc(u.username)}')" title="Credits"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M11.8 10.9c-2.27-.59-3-1.2-3-2.15 0-1.09 1.01-1.85 2.7-1.85 1.78 0 2.44.85 2.5 2.1h2.21c-.07-1.72-1.12-3.3-3.21-3.81V3h-3v2.16c-1.94.42-3.5 1.68-3.5 3.61 0 2.31 1.91 3.46 4.7 4.13 2.5.6 3 1.48 3 2.41 0 .69-.49 1.79-2.7 1.79-2.06 0-2.87-.92-2.98-2.1h-2.2c.12 2.19 1.76 3.42 3.68 3.83V21h3v-2.15c1.95-.37 3.5-1.5 3.5-3.55 0-2.84-2.43-3.81-4.7-4.4z"/></svg></button>
          <button class="btn-sm" onclick="changeRole(${u.id},'${u.role}','${esc(u.username)}')" title="Role"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 6v3l4-4-4-4v3c-4.42 0-8 3.58-8 8 0 1.57.46 3.03 1.24 4.26L6.7 14.8A5.87 5.87 0 016 12c0-3.31 2.69-6 6-6zm6.76 1.74L17.3 9.2c.44.84.7 1.79.7 2.8 0 3.31-2.69 6-6 6v-3l-4 4 4 4v-3c4.42 0 8-3.58 8-8 0-1.57-.46-3.03-1.24-4.26z"/></svg></button>
          <div class="kebab-wrap">
            <button class="btn-sm kebab-btn" onclick="toggleKebab(this)" title="More"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg></button>
            <div class="kebab-menu">
              <button onclick="editUser(${u.id},'${esc(u.username)}','${esc(u.email)}',${u.daily_limit})"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 000-1.41l-2.34-2.34a1 1 0 00-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg> Edit Info</button>
              <button onclick="resetBandwidth(${u.id},'${esc(u.username)}')"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M1 9l2 2c4.97-4.97 13.03-4.97 18 0l2-2C16.93 2.93 7.08 2.93 1 9zm8 8l3 3 3-3a4.237 4.237 0 00-6 0zm-4-4l2 2a7.074 7.074 0 0110 0l2-2C15.14 9.14 8.87 9.14 5 13z"/></svg> Reset Bandwidth</button>
              <button onclick="resetQuota(${u.id},'${esc(u.username)}')"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M5 10h2v7H5v-7zm6-4h2v11h-2V6zm6 8h2v3h-2v-3zM2 2v20h20V2H2zm18 18H4V4h16v16z"/></svg> Reset Quota</button>
              <button onclick="resetPassword(${u.id},'${esc(u.username)}')"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12.65 10A5.99 5.99 0 007 6c-3.31 0-6 2.69-6 6s2.69 6 6 6a5.99 5.99 0 005.65-4H17v4h4v-4h2v-4H12.65zM7 14c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2z"/></svg> Reset Password</button>
              <button onclick="forceLogout(${u.id},'${esc(u.username)}')"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M10.09 15.59L11.5 17l5-5-5-5-1.41 1.41L12.67 11H3v2h9.67l-2.58 2.59zM19 3H5a2 2 0 00-2 2v4h2V5h14v14H5v-4H3v4a2 2 0 002 2h14a2 2 0 002-2V5a2 2 0 00-2-2z"/></svg> Force Logout</button>
              <div class="kebab-sep"></div>
              <button onclick="toggleBan(${u.id})" class="${u.status !== 'banned' ? 'danger' : ''}">${u.status === 'banned' ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17z"/></svg> Unban' : '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zM4 12c0-4.42 3.58-8 8-8 1.85 0 3.55.63 4.9 1.69L5.69 16.9A7.902 7.902 0 014 12zm8 8c-1.85 0-3.55-.63-4.9-1.69L18.31 7.1A7.902 7.902 0 0120 12c0 4.42-3.58 8-8 8z"/></svg> Ban'}</button>
              ${u.role !== 'admin' ? `<button onclick="deleteUser(${u.id},'${esc(u.username)}')" class="danger"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg> Delete User</button>` : ''}
            </div>
          </div>
        </div>
      </td>
    </tr>`;
    }).join('') || '<tr><td colspan="8"><div class="empty-state"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5C6.34 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z"/></svg><p>No users found</p><small>Try adjusting your search or filters</small></div></td></tr>';
    // Reset bulk selection
    document.getElementById('selectAllUsers').checked = false;
    updateBulkBtn();
  } catch {}
}


function toggleKebab(btn) {
  const menu = btn.nextElementSibling;
  const isOpen = menu.classList.contains('show');
  // Close all open menus first
  document.querySelectorAll('.kebab-menu.show').forEach(m => m.classList.remove('show'));
  if (!isOpen) {
    menu.classList.add('show');
    // Position fixed menu below the button
    const rect = btn.getBoundingClientRect();
    const menuH = menu.offsetHeight || 280;
    const flipUp = (rect.bottom + menuH) > window.innerHeight;
    menu.style.left = (rect.right - menu.offsetWidth) + 'px';
    menu.style.top = flipUp ? (rect.top - menuH) + 'px' : rect.bottom + 4 + 'px';
  }
}
// Close kebab menus when clicking outside or scrolling
document.addEventListener('click', (e) => {
  if (!e.target.closest('.kebab-wrap')) {
    document.querySelectorAll('.kebab-menu.show').forEach(m => m.classList.remove('show'));
  }
});
document.addEventListener('scroll', () => {
  document.querySelectorAll('.kebab-menu.show').forEach(m => m.classList.remove('show'));
}, true);

async function toggleBan(id) {
  try {
    const d = await api('PATCH', `/api/admin/users/${id}/ban`);
    toast(d.success ? 'success' : 'error', d.success ? `User ${d.status}` : d.error);
    loadUsers();
  } catch { toast('error', 'Failed'); }
}

const ROLE_DEFS = [
  { value: 'free',    label: 'FREE',    desc: '3 links/day · 1GB bandwidth' },
  { value: 'credits', label: 'CREDITS', desc: 'Pay-per-GB · 1,000₫/GB' },
  { value: 'vip',     label: 'VIP',     desc: 'Unlimited links · 10GB bandwidth' },
  { value: 'pro',     label: 'PRO',     desc: 'Unlimited links · 50GB · No speed cap' },
  { value: 'admin',   label: 'ADMIN',   desc: 'Full access · Proxy · Cloud · Settings' },
];

let selectedRole = null;

function changeRole(id, current, username) {
  document.getElementById('roleModalUserId').value = id;
  document.getElementById('roleModalUser').textContent = username || '#' + id;
  selectedRole = current;

  const container = document.getElementById('roleOptions');
  container.innerHTML = ROLE_DEFS.map(r => `
    <div class="role-option ${r.value === current ? 'selected' : ''}" onclick="selectRole('${r.value}')">
      <div class="ro-radio"></div>
      <div class="ro-info">
        <div class="ro-name">${r.label}</div>
        <div class="ro-desc">${r.desc}</div>
      </div>
      ${r.value === current ? '<span class="badge b-ok" style="font-size:.65rem">Current</span>' : ''}
    </div>
  `).join('');

  document.getElementById('roleModal').classList.add('show');
}

function selectRole(role) {
  selectedRole = role;
  document.querySelectorAll('#roleOptions .role-option').forEach(el => {
    const isSelected = el.getAttribute('onclick').includes(`'${role}'`);
    el.classList.toggle('selected', isSelected);
  });
}

async function confirmRoleChange() {
  const id = document.getElementById('roleModalUserId').value;
  if (!selectedRole) { toast('error', 'Select a role'); return; }
  try {
    const d = await api('PATCH', `/api/admin/users/${id}/role`, { role: selectedRole });
    toast(d.success ? 'success' : 'error', d.success ? `Role → ${selectedRole.toUpperCase()}` : d.error);
    document.getElementById('roleModal').classList.remove('show');
    loadUsers();
  } catch { toast('error', 'Failed'); }
}

async function resetPassword(id, username) {
  const newPw = await showPrompt(`Reset password for "${username}"`, 'Enter new password (min 6 chars):', { placeholder: 'New password...', type: 'password' });
  if (newPw === null) return;
  if (newPw.length < 6) { toast('error', 'Password must be at least 6 characters'); return; }
  try {
    const d = await api('POST', `/api/admin/users/${id}/reset-password`, { new_password: newPw });
    toast(d.success ? 'success' : 'error', d.success ? `Password reset for ${username}. Force change on next login.` : (d.error || 'Failed'));
    loadUsers();
  } catch { toast('error', 'Failed'); }
}

async function deleteUser(id, username) {
  const ok = await showConfirm(`Delete user "${username}"?`, 'This action cannot be undone. All user data will be permanently removed.', { okText: 'Delete', danger: true });
  if (!ok) return;
  try {
    const d = await api('DELETE', `/api/admin/users/${id}`);
    toast(d.success ? 'success' : 'error', d.success ? `User ${username} deleted` : (d.error || 'Failed'));
    loadUsers();
  } catch { toast('error', 'Failed'); }
}

// Bulk selection
function toggleSelectAll(el) {
  document.querySelectorAll('.user-cb').forEach(cb => { cb.checked = el.checked; });
  updateBulkBtn();
}

function updateBulkBtn() {
  const checked = document.querySelectorAll('.user-cb:checked');
  const btn = document.getElementById('bulkDeleteBtn');
  const count = document.getElementById('bulkCount');
  if (checked.length > 0) {
    btn.style.display = '';
    count.textContent = checked.length;
  } else {
    btn.style.display = 'none';
  }
}

async function bulkDeleteUsers() {
  const checked = document.querySelectorAll('.user-cb:checked');
  const ids = Array.from(checked).map(cb => parseInt(cb.dataset.id));
  const names = Array.from(checked).map(cb => cb.dataset.name).slice(0, 5).join(', ');
  const more = ids.length > 5 ? ` and ${ids.length - 5} more` : '';

  const ok = await showConfirm(`Delete ${ids.length} users?`, `Users: ${names}${more}\n\nAll data will be permanently removed.`, { okText: `Delete ${ids.length} Users`, danger: true });
  if (!ok) return;

  try {
    const d = await api('POST', '/api/admin/users/bulk-delete', { ids });
    if (d.success) {
      toast('success', `Deleted ${d.deleted} user(s)${d.failed > 0 ? `, ${d.failed} failed` : ''}`);
    } else {
      toast('error', d.error || 'Failed');
    }
    loadUsers();
  } catch { toast('error', 'Bulk delete failed'); }
}

function showAddUser() { document.getElementById('addUserModal').classList.add('show'); }
async function createUser() {
  const u = document.getElementById('newUsername').value.trim();
  const e = document.getElementById('newEmail').value.trim();
  const p = document.getElementById('newPassword').value;
  const r = document.getElementById('newRole').value;
  const err = document.getElementById('addUserError');
  if (!u || !e || !p) { err.textContent = 'All fields required'; err.style.display = 'block'; return; }
  try {
    const d = await api('POST', '/api/admin/users', { username: u, email: e, password: p, role: r });
    if (d.success) {
      document.getElementById('addUserModal').classList.remove('show');
      toast('success', `User ${u} created`);
      loadUsers();
    } else { err.textContent = d.error; err.style.display = 'block'; }
  } catch { err.textContent = 'Network error'; err.style.display = 'block'; }
}

// ══════════════════════════════════════
// USER MANAGEMENT — NEW FEATURES
// ══════════════════════════════════════
async function adjustCredits(id, username) {
  const amount = await showPrompt(`Adjust Credits for "${username}"`, 'Enter amount (positive to ADD, negative to DEDUCT):', { placeholder: 'e.g. 10 or -5', type: 'number' });
  if (amount === null || amount === '') return;
  const num = parseInt(amount);
  if (isNaN(num) || num === 0) { toast('error', 'Invalid amount'); return; }

  const reason = await showPrompt('Reason (optional)', 'Why are you adjusting credits?', { placeholder: 'e.g. Bonus, Refund, Correction...' });
  if (reason === null) return;

  try {
    const d = await api('POST', `/api/admin/credits/${id}/adjust`, { amount: num, description: reason || `Admin adjustment` });
    if (d.success) {
      toast('success', `Credits ${num > 0 ? '+' : ''}${num} → Balance: ${d.balance}`);
      loadUsers();
    } else { toast('error', d.error || 'Failed'); }
  } catch { toast('error', 'Failed to adjust credits'); }
}

async function viewUserDetail(id) {
  document.getElementById('userDetailModal').classList.add('show');
  document.getElementById('udBody').innerHTML = '<div style="text-align:center;padding:20px;color:var(--tx3)">Loading...</div>';
  try {
    const d = await api('GET', `/api/admin/users/${id}/detail`);
    const u = d.user;
    const c = d.credits;
    const sub = d.subscription;
    const s = d.stats;
    const q = d.quota;

    const bwPct = u.bandwidth_limit > 0 ? Math.min(100, Math.round(u.bandwidth_used / u.bandwidth_limit * 100)) : 0;
    const bwColor = bwPct > 80 ? '#ef4444' : bwPct > 50 ? '#f59e0b' : '#22c55e';

    let html = `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:16px">
        <div class="ud-card">
          <div class="ud-label">Profile</div>
          <div><strong>${esc(u.username)}</strong> <span class="badge b-${u.role}" style="font-size:.65rem">${u.role}</span> <span class="badge b-${u.status}" style="font-size:.65rem">${u.status}</span></div>
          <div style="font-size:.75rem;color:var(--tx3);margin-top:4px">${esc(u.email)}</div>
          <div style="font-size:.72rem;color:var(--tx3);margin-top:4px">Created: ${fmtDate(u.created_at)} · Last login: ${u.last_login ? fmtDate(u.last_login) : '—'}</div>
          <div style="font-size:.72rem;color:var(--tx3)">Sessions: ${s.activeSessions} active</div>
        </div>
        <div class="ud-card">
          <div class="ud-label">Stats</div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;font-size:.78rem">
            <div>Links: <strong>${s.totalLinks}</strong></div>
            <div>Downloads: <strong>${s.totalDownloads}</strong></div>
            <div>Payments: <strong>${s.totalPayments}</strong></div>
            <div>Spent: <strong>${s.totalSpent?.toLocaleString() || 0}đ</strong></div>
            <div>Quota today: <strong>${q.links_used}</strong>/${u.daily_limit === 0 ? '∞' : u.daily_limit}</div>
          </div>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:16px">
        <div class="ud-card">
          <div class="ud-label">Credits</div>
          <div style="font-size:1.1rem;font-weight:700">${c.balance} <span style="font-size:.7rem;font-weight:400;color:var(--tx3)">credits</span></div>
          <div style="font-size:.72rem;color:var(--tx3)">Total spent: ${c.total_spent}</div>
          <div style="margin-top:8px;display:flex;gap:6px">
            <button class="btn-sm" onclick="adjustCredits(${u.id},'${esc(u.username)}')">+ Add</button>
            <button class="btn-sm" onclick="adjustCredits(${u.id},'${esc(u.username)}')">− Deduct</button>
          </div>
        </div>
        <div class="ud-card">
          <div class="ud-label">Bandwidth (Today)</div>
          <div style="font-size:.82rem">${u.bandwidth_limit === 0 ? '<span style="color:var(--green)">Unlimited</span>' : `${formatBytes(u.bandwidth_used)} / ${formatBytes(u.bandwidth_limit)}`}</div>
          ${u.bandwidth_limit > 0 ? `<div style="height:6px;background:rgba(255,255,255,.06);border-radius:4px;overflow:hidden;margin:6px 0"><div style="height:100%;width:${bwPct}%;background:${bwColor};border-radius:4px"></div></div>` : ''}
          <button class="btn-sm" style="margin-top:4px" onclick="resetBandwidth(${u.id},'${esc(u.username)}')"><svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M12 6v3l4-4-4-4v3c-4.42 0-8 3.58-8 8 0 1.57.46 3.03 1.24 4.26L6.7 14.8A5.87 5.87 0 016 12c0-3.31 2.69-6 6-6zm6.76 1.74L17.3 9.2c.44.84.7 1.79.7 2.8 0 3.31-2.69 6-6 6v-3l-4 4 4 4v-3c4.42 0 8-3.58 8-8 0-1.57-.46-3.03-1.24-4.26z"/></svg> Reset</button>
        </div>
      </div>`;

    // Subscription
    if (sub) {
      const daysLeft = Math.max(0, Math.ceil((new Date(sub.expires_at) - Date.now()) / 86400000));
      html += `<div class="ud-card" style="margin-bottom:16px">
        <div class="ud-label">Subscription</div>
        <div style="font-size:.85rem"><span class="badge b-${sub.plan}">${sub.plan.toUpperCase()}</span> · ${sub.price?.toLocaleString()}đ/mo · <strong>${daysLeft}d</strong> left</div>
        <div style="font-size:.72rem;color:var(--tx3)">Expires: ${fmtDate(sub.expires_at)} · Order: ${sub.order_code || '—'}</div>
        <div style="margin-top:8px;display:flex;gap:6px">
          <button class="btn-sm" onclick="extendSub(${sub.id},30)">+30 days</button>
          <button class="btn-sm red" onclick="cancelSub(${sub.id})">Cancel</button>
        </div>
      </div>`;
    }

    // Recent links
    if (d.recentLinks && d.recentLinks.length > 0) {
      html += `<div class="ud-card" style="margin-bottom:16px">
        <div class="ud-label">Recent Links (${d.recentLinks.length})</div>
        <div style="max-height:180px;overflow-y:auto">
        ${d.recentLinks.map(l => `<div style="display:flex;align-items:center;gap:8px;padding:4px 0;border-bottom:1px solid rgba(255,255,255,.04);font-size:.72rem">
          <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--tx)">${esc(l.filename || l.url)}</span>
          <span style="color:var(--tx3)">${l.file_size ? formatBytes(l.file_size) : ''}</span>
          <span class="badge b-${l.status === 'success' ? 'active' : 'banned'}" style="font-size:.6rem">${l.status}</span>
        </div>`).join('')}
        </div>
      </div>`;
    }

    // Credit transactions
    if (d.creditTxns && d.creditTxns.length > 0) {
      html += `<div class="ud-card" style="margin-bottom:16px">
        <div class="ud-label">Credit Transactions (last ${d.creditTxns.length})</div>
        <div style="max-height:150px;overflow-y:auto">
        ${d.creditTxns.map(t => `<div style="display:flex;align-items:center;gap:8px;padding:4px 0;border-bottom:1px solid rgba(255,255,255,.04);font-size:.72rem">
          <span style="color:${t.amount > 0 ? 'var(--green)' : 'var(--red)'}; font-weight:600;min-width:50px">${t.amount > 0 ? '+' : ''}${t.amount}</span>
          <span style="flex:1;color:var(--tx3)">${esc(t.description || t.type)}</span>
          <span style="color:var(--tx3)">${fmtDate(t.created_at)}</span>
        </div>`).join('')}
        </div>
      </div>`;
    }

    // Action buttons
    html += `<div style="display:flex;gap:8px;flex-wrap:wrap;padding-top:12px;border-top:1px solid rgba(255,255,255,.06)">
      <button class="btn-sm" onclick="resetPassword(${u.id},'${esc(u.username)}')"><svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M12.65 10A5.99 5.99 0 007 6c-3.31 0-6 2.69-6 6s2.69 6 6 6a5.99 5.99 0 005.65-4H17v4h4v-4h2v-4H12.65zM7 14c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2z"/></svg> Reset Password</button>
      <button class="btn-sm" onclick="forceLogout(${u.id},'${esc(u.username)}')"><svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M10.09 15.59L11.5 17l5-5-5-5-1.41 1.41L12.67 11H3v2h9.67l-2.58 2.59zM19 3H5a2 2 0 00-2 2v4h2V5h14v14H5v-4H3v4a2 2 0 002 2h14a2 2 0 002-2V5a2 2 0 00-2-2z"/></svg> Force Logout</button>
      <button class="btn-sm" onclick="resetQuota(${u.id},'${esc(u.username)}')"><svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M12 6v3l4-4-4-4v3c-4.42 0-8 3.58-8 8 0 1.57.46 3.03 1.24 4.26L6.7 14.8A5.87 5.87 0 016 12c0-3.31 2.69-6 6-6zm6.76 1.74L17.3 9.2c.44.84.7 1.79.7 2.8 0 3.31-2.69 6-6 6v-3l-4 4 4 4v-3c4.42 0 8-3.58 8-8 0-1.57-.46-3.03-1.24-4.26z"/></svg> Reset Quota</button>
      <button class="btn-sm" onclick="editUser(${u.id},'${esc(u.username)}','${esc(u.email)}',${u.daily_limit})"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 000-1.41l-2.34-2.34a1 1 0 00-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg> Edit Info</button>
    </div>`;

    document.getElementById('udTitle').textContent = u.username;
    document.getElementById('udBody').innerHTML = html;
  } catch (e) {
    document.getElementById('udBody').innerHTML = `<div style="color:var(--red)">Failed to load user details</div>`;
  }
}

async function editUser(id, username, email, dailyLimit) {
  const newEmail = await showPrompt(`Edit "${username}" — Email`, 'Enter new email:', { value: email });
  if (newEmail === null) return;

  const newLimit = await showPrompt(`Edit "${username}" — Daily Limit`, 'Enter daily link limit (0 = unlimited):', { value: String(dailyLimit), type: 'number' });
  if (newLimit === null) return;

  try {
    const body = {};
    if (newEmail !== email) body.email = newEmail;
    if (parseInt(newLimit) !== dailyLimit) body.daily_limit = parseInt(newLimit);
    if (Object.keys(body).length === 0) { toast('info', 'No changes'); return; }

    const d = await api('PUT', `/api/admin/users/${id}`, body);
    toast(d.success ? 'success' : 'error', d.success ? `User ${username} updated` : (d.error || 'Failed'));
    loadUsers();
  } catch { toast('error', 'Failed'); }
}

async function forceLogout(id, username) {
  const ok = await showConfirm('Force Logout', `Kick all active sessions for "${username}"?\nUser will need to log in again.`, { okText: 'Logout' });
  if (!ok) return;
  try {
    const d = await api('POST', `/api/admin/users/${id}/force-logout`);
    toast(d.success ? 'success' : 'error', d.success ? `${d.sessions_killed} session(s) killed` : (d.error || 'Failed'));
  } catch { toast('error', 'Failed'); }
}

async function resetBandwidth(id, username) {
  const ok = await showConfirm('Reset Bandwidth', `Reset daily bandwidth usage to 0 for "${username}"?`);
  if (!ok) return;
  try {
    const d = await api('POST', `/api/admin/users/${id}/reset-bandwidth`);
    toast(d.success ? 'success' : 'error', d.success ? `Bandwidth reset (was ${formatBytes(d.old_usage)})` : (d.error || 'Failed'));
    loadUsers();
  } catch { toast('error', 'Failed'); }
}

async function resetQuota(id, username) {
  const ok = await showConfirm('Reset Quota', `Reset today's link quota for "${username}"? They can generate links again today.`);
  if (!ok) return;
  try {
    const d = await api('POST', `/api/admin/users/${id}/reset-quota`);
    toast(d.success ? 'success' : 'error', d.success ? 'Daily quota reset' : (d.error || 'Failed'));
    loadUsers();
  } catch { toast('error', 'Failed'); }
}

async function extendSub(subId, days) {
  try {
    const d = await api('PUT', `/api/admin/subscriptions/${subId}`, { action: 'extend', days });
    toast(d.success ? 'success' : 'error', d.success ? `Subscription extended +${days} days` : (d.error || 'Failed'));
  } catch { toast('error', 'Failed'); }
}

async function cancelSub(subId) {
  const ok = await showConfirm('Cancel Subscription', 'Cancel this subscription? User will be reverted to FREE role.', { okText: 'Cancel Sub', danger: true });
  if (!ok) return;
  try {
    const d = await api('PUT', `/api/admin/subscriptions/${subId}`, { action: 'cancel' });
    toast(d.success ? 'success' : 'error', d.success ? 'Subscription cancelled' : (d.error || 'Failed'));
  } catch { toast('error', 'Failed'); }
}

async function loadSystemInfo() {
  try {
    const d = await api('GET', '/api/admin/system/info');
    const el = document.getElementById('systemInfoBody');
    el.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px">
        <div class="ud-card">
          <div class="ud-label">Memory</div>
          <div>RSS: <strong>${d.memory.rss_mb} MB</strong></div>
          <div>Heap: ${d.memory.heap_used_mb} / ${d.memory.heap_total_mb} MB</div>
        </div>
        <div class="ud-card">
          <div class="ud-label">Disk (Downloads)</div>
          <div>${d.disk.total_size_fmt} · <strong>${d.disk.file_count}</strong> files</div>
        </div>
        <div class="ud-card">
          <div class="ud-label">In-Memory State</div>
          <div>Guest quotas: ${d.state.guest_quotas} · FPs: ${d.state.guest_fingerprints}</div>
          <div>Claims: ${d.state.pending_claims} · DL map: ${d.state.download_map}</div>
          <div>Cloud: ${d.state.cloud_sessions} · Cache: ${d.state.file_size_cache}</div>
        </div>
        <div class="ud-card">
          <div class="ud-label">Runtime</div>
          <div>Uptime: <strong>${Math.floor(d.uptime / 3600)}h ${Math.floor(d.uptime % 3600 / 60)}m</strong></div>
          <div>Node: ${d.node_version}</div>
        </div>
      </div>`;
  } catch { document.getElementById('systemInfoBody').textContent = 'Failed to load'; }
}

// ══════════════════════════════════════
// PROVIDERS
// ══════════════════════════════════════
function openAddProviderModal() {
  ['provUsername','provEmail','provPassword','provExpires'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  document.getElementById('provPremium').checked = false;
  document.getElementById('provSetActive').checked = false;
  document.getElementById('provVerify').checked = true;
  const err = document.getElementById('addProviderError');
  err.textContent = '';
  err.style.display = 'none';
  document.getElementById('addProviderModal').classList.add('show');
  setTimeout(() => document.getElementById('provUsername').focus(), 100);
}

async function addProviderAccount() {
  const username = document.getElementById('provUsername').value.trim();
  const email = document.getElementById('provEmail').value.trim();
  const password = document.getElementById('provPassword').value;
  const expires_at = document.getElementById('provExpires').value;
  const premium = document.getElementById('provPremium').checked;
  const set_active = document.getElementById('provSetActive').checked;
  const check = document.getElementById('provVerify').checked;
  const err = document.getElementById('addProviderError');
  const btn = document.getElementById('addProviderSubmit');
  const showError = (msg) => { err.textContent = msg; err.style.display = 'block'; };

  err.style.display = 'none';
  if (!username) return showError('Username is required');
  if (/\s/.test(username)) return showError('Username must not contain spaces');

  btn.disabled = true;
  btn.textContent = check ? 'Adding & verifying…' : 'Adding…';
  try {
    const payload = { username, premium, set_active, check };
    if (email) payload.email = email;
    if (password) payload.password = password;
    if (expires_at) payload.expires_at = expires_at;

    const d = await api('POST', '/api/provider/accounts', payload);
    if (!d || !d.success) {
      showError((d && d.error) || 'Failed to add account');
      return;
    }

    document.getElementById('addProviderModal').classList.remove('show');
    toast('success', `Account ${username} added${set_active ? ' (active)' : ''}`);

    if (d.check) {
      if (d.check.ok) {
        const c = d.check;
        const exp = c.expires_at
          ? `, expires ${fmtDate(c.expires_at)}${c.days_left != null ? ` (${c.days_left}d left)` : ''}`
          : '';
        toast(c.premium ? 'success' : 'info', `Mobilism verify: ${c.premium ? 'Premium' : 'Not premium'}${c.plan ? ` — ${c.plan}` : ''}${exp}`);
      } else {
        toast('error', `Verify failed: ${d.check.error || 'unknown error'}`);
      }
    }

    loadProviders();
  } catch {
    showError('Network error');
  } finally {
    btn.disabled = false;
    btn.textContent = '+ Add Account';
  }
}

async function loadProviders() {
  try {
    const d = await api('GET', '/api/provider/accounts');
    const tb = document.getElementById('providersTable');
    tb.innerHTML = (d.accounts || []).map(a => {
      // Calculate days left
      let expiryDisplay = '—';
      if (a.expires_at) {
        const exp = new Date(a.expires_at);
        const daysLeft = Math.ceil((exp - new Date()) / (1000*60*60*24));
        const color = daysLeft <= 1 ? 'var(--red)' : daysLeft <= 3 ? 'var(--orange, #f59e0b)' : 'var(--green)';
        expiryDisplay = `${fmtDate(a.expires_at)} <span style="color:${color};font-size:.72rem">(${daysLeft}d)</span>`;
      }
      return `<tr${a.is_active ? ' style="border-left:3px solid var(--ac)"' : ''}>
      <td>${a.is_active ? '<span style="color:var(--ac)">●</span>' : '<span style="color:var(--tx3)">○</span>'}</td>
      <td class="mono">${esc(a.username)}</td>
      <td class="mono" style="font-size:.72rem">${esc(a.email || '—')}</td>
      <td><span class="badge ${a.premium ? 'b-ok' : 'b-expired'}">${a.premium ? 'Active' : 'Expired'}</span></td>
      <td>${expiryDisplay}</td>
      <td style="white-space:nowrap">
        ${!a.is_active ? `<button class="btn-sm" onclick="setActive(${a.id})">Set Active</button>` : '<span class="badge b-ok">Active</span>'}
        <button class="btn-sm" onclick="healthCheck(${a.id})">Check</button>
        ${!a.premium ? `<button class="btn-sm" style="background:var(--ac);color:white" onclick="activatePremium(${a.id},'${esc(a.username)}')">Premium</button>` : ''}
        <button class="btn-sm red" onclick="deleteProvider(${a.id})">Del</button>
      </td>
    </tr>`}).join('') || '<tr><td colspan="6"><div class="empty-state"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 1h16a2 2 0 012 2v18a2 2 0 01-2 2H4a2 2 0 01-2-2V3a2 2 0 012-2zm1 4v2h14V5H5zm0 4v2h14V9H5zm0 4v2h6v-2H5z"/></svg><p>No providers registered</p><small>Use Add Account or Auto Register to add providers</small></div></td></tr>';
  } catch {}
}

async function setActive(id) {
  try {
    const d = await api('PATCH', `/api/provider/accounts/${id}/set-active`);
    toast(d.success ? 'success' : 'error', d.success ? `Active provider set to ${d.active_account || '#' + id}` : (d.error || 'Failed'));
    loadProviders();
  } catch { toast('error', 'Failed'); }
}

async function healthCheck(id) {
  toast('info', 'Checking premium status...');
  try {
    const d = await api('POST', `/api/provider/accounts/${id}/check`);
    if (d.error && !d.premium && d.premium !== false) {
      toast('error', d.error);
    } else {
      const status = d.premium ? 'Premium' : 'Not premium';
      const expiry = d.expires_at ? ` — Expires: ${fmtDate(d.expires_at)}` : '';
      const days = d.days_left != null ? ` (${d.days_left}d left)` : '';
      toast(d.premium ? 'success' : 'error', `${status}${expiry}${days}`);
    }
    loadProviders();
   } catch { toast('error', 'Check failed'); }
}

async function healthCheckAll() {
  const card = document.getElementById('hcResultCard');
  const body = document.getElementById('hcResultBody');
  card.style.display = '';
  body.innerHTML = '<div style="text-align:center;padding:16px;color:var(--tx3)"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="animation:spin .8s linear infinite;vertical-align:-4px"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="8"/></svg> Deep checking all accounts (mblservices + dl.mobilism)...</div>';
  toast('info', 'Deep checking all providers...');
  try {
    const d = await api('POST', '/api/provider/accounts/health-check');
    const accounts = d.accounts || [];
    const s = d.summary || {};

    const checkedAt = s.checked_at ? fmtDateTime(s.checked_at) : '—';

    const curlWarning = s.curl && s.curl.ok === false
      ? `<div style="margin-bottom:12px;padding:10px 12px;border:1px solid var(--red);border-radius:8px;color:var(--red);font-size:.8rem">
          ✕ curl-impersonate not usable: ${esc(s.curl.error || 'unknown error')}
          <div style="color:var(--tx3);margin-top:4px">Binary: ${esc(s.curl.path || '?')} (source: ${esc(s.curl.source || '?')}) · target: ${esc(s.curl.target || '?')}</div>
        </div>`
      : '';

    let html = `${curlWarning}<div style="display:flex;flex-wrap:wrap;gap:12px;margin-bottom:14px;align-items:center">
      <div style="display:flex;gap:16px;flex:1;flex-wrap:wrap">
        <span><strong style="color:var(--green)">${s.mbl_ok || 0}✓</strong> / <strong style="color:var(--red)">${s.mbl_fail || 0}✕</strong> <span style="color:var(--tx3)">mblservices</span></span>
        <span><strong style="color:var(--green)">${s.dl_ok || 0}✓</strong> / <strong style="color:var(--red)">${s.dl_fail || 0}✕</strong> <span style="color:var(--tx3)">dl.mobilism</span></span>
        <span style="color:${s.rg_available ? 'var(--green)' : 'var(--red)'}">RG: ${s.rg_available ? '● Available' : '● Down'}</span>
      </div>
      <span style="font-size:.72rem;color:var(--tx3)">Checked: ${checkedAt}</span>
    </div>`;

    html += `<div style="overflow-x:auto"><table style="width:100%"><thead><tr>
      <th>Account</th><th>mblservices.org</th><th>dl.mobilism.org</th><th>Premium</th><th>Expiry</th><th>Days</th>
    </tr></thead><tbody>`;

    accounts.forEach(a => {
      const mbl = a.mblservices || {};
      const dl = a.dl_mobilism || {};
      const dbU = a.db_updated || {};

      const mblBadge = mbl.status === 'premium'
        ? '<span class="badge b-ok">✓ Premium</span>'
        : mbl.status === 'error'
        ? `<span class="badge b-expired">✕ ${esc(mbl.error)}</span>`
        : '<span class="badge b-expired">✕ Expired</span>';

      const dlBadge = dl.status === 'ok'
        ? `<span class="badge b-ok">✓ Auth OK</span>${dl.rg_available === false ? ' <span style="color:var(--amber);font-size:.7rem">(RG down)</span>' : ''}`
        : `<span class="badge b-expired">✕ ${esc(dl.detail || 'Fail')}</span>`;

      const premBadge = dbU.premium
        ? '<span class="badge b-ok">Active</span>'
        : '<span class="badge b-expired">Expired</span>';

      const expiry = dbU.expires_at ? fmtDate(dbU.expires_at) : '—';
      const daysLeft = mbl.days_left != null ? mbl.days_left : '—';
      const daysColor = typeof daysLeft === 'number' ? (daysLeft <= 1 ? 'var(--red)' : daysLeft <= 3 ? 'var(--amber)' : 'var(--green)') : 'var(--tx3)';

      html += `<tr${a.is_active ? ' style="border-left:3px solid var(--ac)"' : ''}>
        <td class="mono" style="font-weight:600">${a.is_active ? '<span style="color:var(--ac)">●</span> ' : ''}${esc(a.username)}</td>
        <td>${mblBadge}${mbl.plan ? `<div style="font-size:.68rem;color:var(--tx3);margin-top:2px">${esc(mbl.plan)}</div>` : ''}</td>
        <td>${dlBadge}</td>
        <td>${premBadge}</td>
        <td style="font-size:.78rem">${expiry}</td>
        <td style="font-weight:600;color:${daysColor}">${daysLeft}${typeof daysLeft === 'number' ? 'd' : ''}</td>
      </tr>`;
    });

    html += '</tbody></table></div>';
    body.innerHTML = html;

    const okCount = accounts.filter(a => a.mblservices?.status === 'premium' && a.dl_mobilism?.status === 'ok').length;
    toast('success', `Deep check done: ${okCount}/${accounts.length} fully OK`);
    loadProviders();
  } catch (e) {
    body.innerHTML = `<div style="color:var(--red);padding:12px">✕ Health check failed: ${esc(e.message || 'Unknown error')}</div>`;
    toast('error', 'Health check failed');
  }
}

// SSE Auto-Register
const SSE_STAGE_COLORS = {
  INIT: '#94a3b8', START: '#94a3b8',
  EMAIL: '#60a5fa', WAITING: '#60a5fa',
  REGISTER: '#f59e0b', RETRY: '#f59e0b',
  CAPTCHA: '#f59e0b', ANSWER: '#f59e0b',
  REGISTERED: '#22c55e', ACTIVATING: '#22c55e',
  ACTIVATED: '#22c55e', EMAIL_FOUND: '#22c55e',
  LOGIN: '#a78bfa', PREMIUM: '#a78bfa',
  DONE: '#22c55e',
  ERROR: '#ef4444',
};

const SSE_STAGE_ICONS = {
  INIT: '▶', START: '▶', EMAIL: '✉', WAITING: '…',
  REGISTER: '✎', RETRY: '↻', CAPTCHA: '⊞', ANSWER: '✦',
  REGISTERED: '✓', ACTIVATING: '⚡', ACTIVATED: '✓',
  EMAIL_FOUND: '✉', LOGIN: '⊙', PREMIUM: '★',
  DONE: '✓', ERROR: '✕',
};

function addSSELine(stage, msg) {
  const box = document.getElementById('sseLogBox');
  const color = SSE_STAGE_COLORS[stage] || '#8b8b9e';
  const icon = SSE_STAGE_ICONS[stage] || '•';
  const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  box.innerHTML += `<div style="display:flex;gap:8px;align-items:flex-start;padding:2px 0">
    <span style="min-width:55px;font-size:.7rem;color:var(--tx3)">${time}</span>
    <span style="min-width:22px;text-align:center">${icon}</span>
    <span style="min-width:90px;font-weight:600;color:${color}">${esc(stage)}</span>
    <span style="color:var(--tx2)">${esc(msg)}</span>
  </div>`;
  box.scrollTop = box.scrollHeight;
}

function clearSSELog() {
  document.getElementById('sseLogBox').innerHTML = '';
  document.getElementById('sseLogCard').style.display = 'none';
}

async function autoRegister() {
  const ok = await showConfirm('Auto Registration', 'This will create a new Mobilism account with Premium trial.\nThe process may take 1–3 minutes.', { okText: 'Start' });
  if (!ok) return;

  const logCard = document.getElementById('sseLogCard');
  logCard.style.display = '';
  document.getElementById('sseLogBox').innerHTML = '';
  addSSELine('START', 'Connecting to auto-register stream...');

  // Try SSE first, fallback to POST
  try {
    const es = new EventSource(`/api/provider/auto-register/stream?token=${encodeURIComponent(accessToken)}`);

    es.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data);
        addSSELine(data.stage || 'INFO', data.msg || data.message || JSON.stringify(data));
        if (data.stage === 'DONE' || data.stage === 'ERROR') {
          es.close();
          loadProviders();
          if (data.stage === 'DONE') toast('success', 'Account created successfully!');
          else toast('error', data.msg || 'Auto-register failed');
        }
      } catch { addSSELine('INFO', e.data); }
    };

    es.onerror = () => {
      es.close();
      // Fallback to POST
      addSSELine('INFO', 'SSE unavailable, using POST fallback...');
      autoRegisterPost();
    };
  } catch {
    autoRegisterPost();
  }
}

async function autoRegisterPost() {
  try {
    const d = await api('POST', '/api/provider/auto-register');
    if (d.success) {
      addSSELine('DONE', `Account created: ${d.username || 'unknown'} — Premium activated!`);
      toast('success', `Account created: ${d.username || 'unknown'}`);
    } else {
      addSSELine('ERROR', d.message || d.error || 'Auto-register failed');
      toast('error', d.message || d.error || 'Auto-register failed');
    }
    loadProviders();
  } catch {
    addSSELine('ERROR', 'Network/timeout error');
    toast('error', 'Auto-register failed');
  }
}

async function deleteProvider(id) {
  const ok = await showConfirm('Delete Provider', 'Remove this provider account from the pool?', { okText: 'Delete', danger: true });
  if (!ok) return;
  try {
    const d = await api('DELETE', `/api/provider/accounts/${id}`);
    toast(d.success ? 'success' : 'error', d.success ? 'Deleted' : d.error);
    loadProviders();
  } catch { toast('error', 'Failed'); }
}

async function activatePremium(id, username) {
  const ok = await showConfirm('Activate Premium', `Activate premium trial for "${username}"?\nThis will login to Mobilism and activate the premium trial.`, { okText: 'Activate' });
  if (!ok) return;

  const logCard = document.getElementById('sseLogCard');
  logCard.style.display = '';
  document.getElementById('sseLogBox').innerHTML = '';
  addSSELine('START', `Starting premium activation for ${username}...`);

  try {
    const es = new EventSource(`/api/provider/activate-premium/stream?id=${id}&token=${encodeURIComponent(accessToken)}`);

    es.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data);
        addSSELine(data.stage || 'INFO', data.msg || data.message || JSON.stringify(data));
        if (data.stage === 'DONE' || data.stage === 'ERROR') {
          es.close();
          loadProviders();
          if (data.stage === 'DONE') toast('success', `Premium activated for ${username}!`);
          else toast('error', data.msg || 'Premium activation failed');
        }
      } catch { addSSELine('INFO', e.data); }
    };

    es.onerror = () => {
      es.close();
      // Fallback to POST
      addSSELine('INFO', 'SSE unavailable, using POST fallback...');
      activatePremiumPost(id, username);
    };
  } catch {
    activatePremiumPost(id, username);
  }
}

async function activatePremiumPost(id, username) {
  try {
    const d = await api('POST', '/api/provider/activate-premium', { id });
    if (d.success) {
      addSSELine('DONE', `Premium activated for ${username}!`);
      toast('success', `Premium activated for ${username}!`);
    } else {
      addSSELine('ERROR', d.message || d.error || 'Premium activation failed');
      toast('error', d.message || d.error || 'Premium activation failed');
    }
    loadProviders();
  } catch {
    addSSELine('ERROR', 'Network/timeout error');
    toast('error', 'Premium activation failed');
  }
}

async function registerOnly() {
  const ok = await showConfirm('Register Only', 'This will create a new Mobilism account WITHOUT activating premium.\nYou can activate premium later using the Premium button.', { okText: 'Register' });
  if (!ok) return;

  const logCard = document.getElementById('sseLogCard');
  logCard.style.display = '';
  document.getElementById('sseLogBox').innerHTML = '';
  addSSELine('START', 'Starting register-only flow...');

  try {
    const es = new EventSource(`/api/provider/auto-register/stream?token=${encodeURIComponent(accessToken)}&mode=register_only`);

    es.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data);
        addSSELine(data.stage || 'INFO', data.msg || data.message || JSON.stringify(data));
        if (data.stage === 'DONE' || data.stage === 'ERROR') {
          es.close();
          loadProviders();
          if (data.stage === 'DONE') toast('success', 'Account registered successfully!');
          else toast('error', data.msg || 'Registration failed');
        }
      } catch { addSSELine('INFO', e.data); }
    };

    es.onerror = () => {
      es.close();
      addSSELine('ERROR', 'SSE connection failed');
      toast('error', 'Registration failed');
    };
  } catch {
    addSSELine('ERROR', 'Failed to start registration');
    toast('error', 'Registration failed');
  }
}

// ══════════════════════════════════════
// DOWNLOADS
// ══════════════════════════════════════
async function loadDownloads() {
  // Active downloads
  try {
    const d = await api('GET', '/api/cloud/list');
    const sessions = d.sessions || [];
    const active = sessions.filter(s => s.status === 'downloading').length;
    const paused = sessions.filter(s => s.status === 'paused').length;
    const completed = sessions.filter(s => s.status === 'complete').length;

    document.getElementById('dl-active').textContent = active;
    document.getElementById('dl-paused').textContent = paused;
    document.getElementById('dl-completed').textContent = completed;

    const tb = document.getElementById('downloadsTable');
    tb.innerHTML = sessions.map(s => {
      const pct = s.totalSize > 0 ? Math.round((s.downloadedSize / s.totalSize) * 100) : 0;
      const sizeStr = formatBytes(s.downloadedSize || 0) + ' / ' + formatBytes(s.totalSize || 0);
      const speedStr = s.speed ? formatBytes(s.speed) + '/s' : '—';
      const statusClass = s.status === 'downloading' ? 'b-ok' : s.status === 'paused' ? 'b-pending' : s.status === 'complete' ? 'b-paid' : 'b-expired';
      return `<tr>
        <td class="mono" style="font-size:.72rem">${esc(s.username || '#' + (s.userId || '?'))}</td>
        <td class="mono" style="font-size:.72rem;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(s.filename)}">${esc(s.filename)}</td>
        <td style="font-size:.75rem">${sizeStr}</td>
        <td style="min-width:120px">
          <div style="display:flex;align-items:center;gap:8px">
            <div style="flex:1;height:6px;background:rgba(255,255,255,.06);border-radius:4px;overflow:hidden">
              <div style="height:100%;width:${pct}%;background:var(--acg);border-radius:4px;transition:width .3s"></div>
            </div>
            <span style="font-size:.7rem;color:var(--tx3);min-width:30px">${pct}%</span>
          </div>
        </td>
        <td style="font-size:.75rem">${speedStr}</td>
        <td><span class="badge ${statusClass}">${s.status}</span></td>
        <td style="white-space:nowrap">
          ${s.status === 'downloading' ? `<button class="btn-sm" onclick="controlDL('${s.id}','pause')">⏸</button>` : ''}
          ${s.status === 'paused' ? `<button class="btn-sm" onclick="controlDL('${s.id}','resume')">▶</button>` : ''}
          ${s.status !== 'complete' ? `<button class="btn-sm red" onclick="controlDL('${s.id}','cancel')">✕</button>` : ''}
        </td>
      </tr>`;
    }).join('') || '<tr><td colspan="7"><div class="empty-state"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a1 1 0 011 1v10.586l3.293-3.293a1 1 0 111.414 1.414l-5 5a1 1 0 01-1.414 0l-5-5a1 1 0 111.414-1.414L11 13.586V3a1 1 0 011-1zM5 20a1 1 0 100 2h14a1 1 0 100-2H5z"/></svg><p>No active downloads</p><small>Cloud downloads will appear here</small></div></td></tr>';
  } catch {}

  // Download history
  try {
    const h = await api('GET', '/api/admin/downloads/history');
    const tb = document.getElementById('dlHistoryTable');
    const totalSize = (h.history || []).reduce((s, r) => s + (r.file_size || 0), 0);
    document.getElementById('dl-total-size').textContent = formatBytes(totalSize);

    tb.innerHTML = (h.history || []).map(r => `<tr>
      <td class="mono" style="font-size:.72rem">${esc(r.username || '—')}</td>
      <td class="mono" style="font-size:.72rem;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.filename)}</td>
      <td style="font-size:.75rem">${formatBytes(r.file_size || 0)}</td>
      <td style="font-size:.75rem">${r.duration_ms ? (r.duration_ms / 1000).toFixed(1) + 's' : '—'}</td>
      <td><span class="badge ${r.status === 'complete' ? 'b-ok' : 'b-expired'}">${r.status || '?'}</span></td>
      <td style="color:var(--tx3);font-size:.72rem">${r.created_at ? new Date(r.created_at).toLocaleString() : '—'}</td>
    </tr>`).join('') || '<tr><td colspan="6"><div class="empty-state"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M13 3a9 9 0 00-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.954 8.954 0 0013 21a9 9 0 000-18zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z"/></svg><p>No download history</p><small>Completed downloads will be logged here</small></div></td></tr>';
  } catch {}
}

async function clearDownloadHistory() {
  const ok = await showConfirm('Clear Download History', 'Are you sure you want to delete ALL download history records? This action cannot be undone.', 'Delete All');
  if (!ok) return;
  try {
    await api('DELETE', '/api/admin/downloads/history');
    toast('Download history cleared', 'success');
    loadDownloads();
  } catch (e) { toast('Failed to clear history: ' + e.message, 'error'); }
}

let _dlPollInterval = null;

function startDownloadPolling() {
  // Load immediately
  loadDownloads();
  // Clear any existing interval
  if (_dlPollInterval) clearInterval(_dlPollInterval);
  // Poll every 2 seconds for real-time updates
  _dlPollInterval = setInterval(loadDownloads, 2000);
}

async function controlDL(id, action) {
  try {
    const d = await api('POST', `/api/cloud/${id}/control`, { action });
    toast(d.id ? 'success' : 'error', d.id ? `Download ${action === 'cancel' ? 'cancelled' : action + 'd'}` : (d.error || 'Failed'));
    // Reload immediately after action
    loadDownloads();
  } catch { toast('error', 'Failed'); }
}

// ══════════════════════════════════════
// PAYMENTS
// ══════════════════════════════════════
async function loadPayments() {
  try {
    const d = await api('GET', '/api/admin/payments');
    document.getElementById('s-revenue').textContent = (d.revenue?.total || 0).toLocaleString() + 'đ';
    document.getElementById('s-revenue-today').textContent = (d.revenue?.today || 0).toLocaleString() + 'đ';
    const tb = document.getElementById('paymentsTable');
    tb.innerHTML = (d.orders || []).map(o => `<tr>
      <td class="mono">${o.order_code}</td>
      <td class="mono">${esc(o.username || '#' + o.user_id)}</td>
      <td>${o.type}</td>
      <td>${o.amount?.toLocaleString()}đ</td>
      <td><span class="badge b-${o.status}">${o.status}</span></td>
      <td style="color:var(--tx3);font-size:.75rem">${new Date(o.created_at).toLocaleString()}</td>
      <td style="white-space:nowrap">${o.status === 'pending' ? `
        <button class="btn-sm" onclick="updatePaymentStatus('${o.order_code}','paid')" title="Mark Paid"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17z"/></svg></button>
        <button class="btn-sm red" onclick="updatePaymentStatus('${o.order_code}','cancelled')" title="Cancel"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12 19 6.41z"/></svg></button>
      ` : ''}</td>
    </tr>`).join('') || '<tr><td colspan="7"><div class="empty-state"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M20 4H4a2 2 0 00-2 2v12a2 2 0 002 2h16a2 2 0 002-2V6a2 2 0 00-2-2zm0 4H4V6h16v2z"/></svg><p>No orders yet</p><small>Payment orders will appear here</small></div></td></tr>';
  } catch {}

  // Load subscriptions
  try {
    const d = await api('GET', '/api/admin/subscriptions');
    document.getElementById('s-subs-active').textContent = d.active || 0;
    const tb = document.getElementById('subsTable');
    tb.innerHTML = (d.subscriptions || []).map(s => {
      const daysLeft = s.status === 'active' ? Math.max(0, Math.ceil((new Date(s.expires_at) - Date.now()) / 86400000)) : 0;
      return `<tr>
      <td class="mono">${esc(s.username || '#' + s.user_id)}</td>
      <td><span class="badge b-${s.plan}">${s.plan.toUpperCase()}</span></td>
      <td>${s.price?.toLocaleString()}đ</td>
      <td style="font-size:.75rem;color:var(--tx3)">${fmtDate(s.starts_at)}</td>
      <td style="font-size:.75rem">${fmtDate(s.expires_at)} ${s.status === 'active' ? `<span style="color:var(--amber)">(${daysLeft}d)</span>` : ''}</td>
      <td><span class="badge b-${s.status}">${s.status}</span></td>
      <td style="white-space:nowrap">${s.status === 'active' ? `
        <button class="btn-sm" onclick="extendSub(${s.id},30)">+30d</button>
        <button class="btn-sm red" onclick="cancelSub(${s.id})">Cancel</button>
      ` : ''}</td>
    </tr>`;
    }).join('') || '<tr><td colspan="7"><div class="empty-state"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8l-6-6zm-1 2l5 5h-5V4zM8 13h8v2H8v-2zm0 4h8v2H8v-2z"/></svg><p>No active subscriptions</p><small>User subscriptions will be listed here</small></div></td></tr>';
  } catch {}
}

async function updatePaymentStatus(code, status) {
  const label = status === 'paid' ? 'Mark as Paid' : 'Cancel Order';
  const ok = await showConfirm(label, `Change order #${code} to "${status}"?${status === 'paid' ? '\nThis will add credits or activate subscription.' : ''}`, { okText: label, danger: status !== 'paid' });
  if (!ok) return;
  try {
    const d = await api('POST', `/api/admin/payments/${code}/update-status`, { status });
    toast(d.success ? 'success' : 'error', d.success ? `Order ${code} → ${status}` : (d.error || 'Failed'));
    loadPayments();
  } catch { toast('error', 'Failed'); }
}

// ══════════════════════════════════════
// LOGS
// ══════════════════════════════════════
async function loadLogs() {
  try {
    const d = await api('GET', '/api/admin/logs?lines=200');
    document.getElementById('logsContent').textContent = (d.lines || []).join('\n') || 'No logs available';
  } catch { document.getElementById('logsContent').textContent = 'Failed to load logs'; }
}

// ══════════════════════════════════════
// SETTINGS
// ══════════════════════════════════════
let settingsData = {};

// Settings grouped by category for clean UI
const SETTINGS_GROUPS = [
  {
    id: 'general',
    icon: '⚙️',
    title: 'General',
    desc: 'System-wide configuration',
    color: '#94a3b8',
    fields: [
      { key: 'supported_hosts', label: 'Supported Hosts', hint: 'Comma-separated list of file hosts', type: 'text' },
      { key: 'max_concurrent_dl', label: 'Max Concurrent Downloads', hint: 'Per user, 0 = unlimited', type: 'number' },
      { key: 'pool_min_active', label: 'Min Active Pool Accounts', hint: 'Auto-register when pool drops below', type: 'number' },
    ],
  },
  {
    id: 'guest',
    icon: '◉',
    title: 'Guest',
    desc: 'Unauthenticated visitors',
    color: '#64748b',
    fields: [
      { key: 'guest_daily_limit', label: 'Daily Link Limit', hint: 'Max links per day', type: 'number' },
      { key: 'guest_bandwidth', label: 'Daily Bandwidth', hint: 'Bytes/day (524288000 = 500MB)', type: 'number', isBw: true },
      { key: 'guest_speed_limit', label: 'Speed Limit', hint: 'Bytes/sec (307200 = 300KB/s, 0 = unlimited)', type: 'number', isSpeed: true, default: '307200' },
      { key: 'guest_wait_time', label: 'Wait Time (sec)', hint: 'Countdown before download starts', type: 'number' },
    ],
  },
  {
    id: 'free',
    icon: '○',
    title: 'Free',
    desc: 'Registered free-tier users',
    color: '#94a3b8',
    fields: [
      { key: 'free_daily_limit', label: 'Daily Link Limit', hint: 'Max links per day', type: 'number' },
      { key: 'free_bandwidth', label: 'Daily Bandwidth', hint: 'Bytes/day (1073741824 = 1GB)', type: 'number', isBw: true },
      { key: 'free_speed_limit', label: 'Speed Limit', hint: 'Bytes/sec (1572864 = 1.5MB/s, 0 = unlimited)', type: 'number', isSpeed: true, default: '1572864' },
      { key: 'free_wait_time', label: 'Wait Time (sec)', hint: 'Countdown before download starts', type: 'number' },
    ],
  },
  {
    id: 'credits',
    icon: '⬡',
    title: 'Credits',
    desc: 'Pay-per-GB users',
    color: '#22c55e',
    fields: [
      { key: 'credits_per_link', label: 'Credits Per GB', hint: '1 Credit = 1 GB (deducted by file size)', type: 'number' },
      { key: 'credit_rate', label: 'Credit Rate (VND)', hint: 'VND per 1 credit', type: 'number' },
      { key: 'credits_bandwidth', label: 'Daily Bandwidth', hint: 'Bytes/day (5368709120 = 5GB)', type: 'number', isBw: true },
      { key: 'credits_speed_limit', label: 'Speed Limit', hint: 'Bytes/sec (5242880 = 5MB/s, 0 = unlimited)', type: 'number', isSpeed: true, default: '5242880' },
    ],
  },
  {
    id: 'vip',
    icon: '⭐',
    title: 'VIP',
    desc: 'Unlimited links · Premium bandwidth',
    color: '#f59e0b',
    fields: [
      { key: 'vip_price', label: 'Monthly Price (VND)', hint: 'Subscription price', type: 'number' },
      { key: 'premium_daily_limit', label: 'Daily Link Limit', hint: '0 = unlimited', type: 'number' },
      { key: 'vip_bandwidth', label: 'Daily Bandwidth', hint: 'Bytes/day (10737418240 = 10GB)', type: 'number', isBw: true },
      { key: 'vip_speed_limit', label: 'Speed Limit', hint: 'Bytes/sec (8388608 = 8MB/s, 0 = unlimited)', type: 'number', isSpeed: true, default: '8388608' },
    ],
  },
  {
    id: 'pro',
    icon: '⚡',
    title: 'PRO',
    desc: 'Unlimited · No speed cap · Full access',
    color: '#60a5fa',
    fields: [
      { key: 'pro_price', label: 'Monthly Price (VND)', hint: 'Subscription price', type: 'number' },
      { key: 'pro_bandwidth', label: 'Daily Bandwidth', hint: 'Bytes/day (53687091200 = 50GB)', type: 'number', isBw: true },
      { key: 'pro_speed_limit', label: 'Speed Limit', hint: 'Bytes/sec (0 = unlimited)', type: 'number', isSpeed: true, default: '0' },
    ],
  },
  {
    id: 'payment',
    icon: '¤',
    title: 'Payment',
    desc: 'PayOS & payment gateway settings',
    color: '#60a5fa',
    fields: [
      { key: 'payos_bank', label: 'PayOS Bank', hint: 'Bank name for QR payment', type: 'text' },
    ],
  },
  {
    id: 'security',
    icon: '⊘',
    title: 'Security',
    desc: 'Auto-ban & rate limiting configuration',
    color: '#ef4444',
    fields: [
      { key: 'autoban_enabled', label: 'Fingerprint Auto-ban', hint: '1 = enabled, 0 = disabled', type: 'number' },
      { key: 'autoban_guest_ip_threshold', label: 'FP IP Threshold', hint: 'Max IPs per fingerprint before auto-ban', type: 'number' },
      { key: 'autoban_rate_enabled', label: 'Rate-Limit Auto-ban', hint: '1 = enabled, 0 = disabled', type: 'number' },
      { key: 'autoban_rate_window', label: 'Rate Window (sec)', hint: 'Time window for counting requests', type: 'number' },
      { key: 'autoban_rate_max', label: 'Max Requests / Window', hint: 'Auto-ban after this many requests', type: 'number' },
      { key: 'autoban_rate_ban_minutes', label: 'Ban Duration (min)', hint: '0 = permanent', type: 'number' },
      { key: 'autoban_ua_block', label: 'Blocked User-Agents', hint: 'Comma-separated patterns (substring match)', type: 'text' },
    ],
  },
];

function formatBytesHint(val) {
  if (!val || isNaN(val)) return '';
  const n = parseInt(val);
  if (n >= 1073741824) return (n / 1073741824).toFixed(1).replace(/\.0$/, '') + ' GB';
  if (n >= 1048576) return (n / 1048576).toFixed(1).replace(/\.0$/, '') + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
  return n + ' B';
}

function formatSpeedHint(val) {
  if (!val || isNaN(val) || parseInt(val) === 0) return '∞ Unlimited';
  const n = parseInt(val);
  if (n >= 1048576) return (n / 1048576).toFixed(1).replace(/\.0$/, '') + ' MB/s';
  if (n >= 1024) return (n / 1024).toFixed(0) + ' KB/s';
  return n + ' B/s';
}

async function loadSettings() {
  try {
    const d = await api('GET', '/api/admin/settings');
    settingsData = d.settings || {};
    const container = document.getElementById('settingsGrid');

    container.innerHTML = SETTINGS_GROUPS.map(group => {
      const fieldsHtml = group.fields.map(f => {
        const val = settingsData[f.key] ?? '';
        const displayVal = val || f.default || '';
        const isBw = f.isBw || f.key.includes('bandwidth');
        const isSpd = f.isSpeed;

        let badge = '';
        if (isSpd && displayVal) {
          const spdText = formatSpeedHint(displayVal);
          const isUnlimited = parseInt(displayVal) === 0;
          badge = ` <span class="s-speed-display ${isUnlimited ? 'unlimited' : ''}">${spdText}</span>`;
        } else if (isBw && displayVal) {
          badge = ` <span class="s-bw-display">${formatBytesHint(displayVal)}</span>`;
        }

        const inputHandler = isSpd ? `oninput="updateSpeedHint(this,'${f.key}')"` :
                             isBw ? `oninput="updateBwHint(this,'${f.key}')"` : '';

        return `<div class="s-item${isSpd ? ' s-speed' : ''}">
          <label>${esc(f.label)}${badge}</label>
          <input id="set-${f.key}" value="${esc(val)}" placeholder="${val ? '' : esc(f.default || f.hint)}"${f.type === 'number' ? ' inputmode="numeric"' : ''}
            ${inputHandler}>
          <div class="s-hint">${esc(f.hint)}</div>
        </div>`;
      }).join('');

      // Count fields for summary line
      const speedField = group.fields.find(f => f.isSpeed);
      const bwField = group.fields.find(f => f.isBw || f.key.includes('bandwidth'));
      let summaryParts = [];
      if (speedField) {
        const sv = settingsData[speedField.key] || speedField.default || '0';
        summaryParts.push(formatSpeedHint(sv));
      }
      if (bwField) {
        const bv = settingsData[bwField.key] || '';
        if (bv) summaryParts.push(formatBytesHint(bv) + '/day');
      }
      const summaryHtml = summaryParts.length > 0
        ? `<div class="s-group-summary">${summaryParts.join(' · ')}</div>`
        : '';

      return `<div class="s-group" data-group="${group.id}">
        <div class="s-group-header" style="--gc:${group.color}">
          <span class="s-group-icon">${group.icon}</span>
          <div class="s-group-info">
            <div class="s-group-title">${esc(group.title)}</div>
            <div class="s-group-desc">${esc(group.desc)}</div>
          </div>
          ${summaryHtml}
        </div>
        <div class="s-group-fields">${fieldsHtml}</div>
      </div>`;
    }).join('');
  } catch {}
}

function updateBwHint(input, key) {
  const label = input.parentElement.querySelector('label');
  let existing = label.querySelector('.s-bw-display');
  const display = formatBytesHint(input.value);
  if (existing) {
    existing.textContent = display;
  } else if (display) {
    const span = document.createElement('span');
    span.className = 's-bw-display';
    span.textContent = display;
    label.appendChild(span);
  }
}

function updateSpeedHint(input, key) {
  const label = input.parentElement.querySelector('label');
  let existing = label.querySelector('.s-speed-display');
  const display = formatSpeedHint(input.value);
  const isUnlimited = !input.value || parseInt(input.value) === 0;
  if (existing) {
    existing.textContent = display;
    existing.classList.toggle('unlimited', isUnlimited);
  } else {
    const span = document.createElement('span');
    span.className = 's-speed-display' + (isUnlimited ? ' unlimited' : '');
    span.textContent = display;
    label.appendChild(span);
  }
}

async function saveSettings() {
  let saved = 0;
  for (const group of SETTINGS_GROUPS) {
    for (const f of group.fields) {
      const el = document.getElementById('set-' + f.key);
      if (!el) continue;
      const newVal = el.value.trim();
      const oldVal = settingsData[f.key] ?? '';
      if (newVal !== String(oldVal)) {
        await api('PUT', '/api/admin/settings', { key: f.key, value: newVal });
        saved++;
      }
    }
  }
  if (saved > 0) {
    toast('success', `${saved} setting(s) saved`);
    loadSettings(); // Refresh to show updated values
  } else {
    toast('info', 'No changes detected');
  }
}

// ══════════════════════════════════════
// LOGOUT
// ══════════════════════════════════════
async function doLogout() {
  await api('POST', '/api/auth/logout').catch(() => {});
  window.location.href = '/';
}

// ══════════════════════════════════════
// BLACKLIST
// ══════════════════════════════════════
async function loadBlacklist() {
  const search = document.getElementById('blSearch')?.value || '';
  const type = document.getElementById('blTypeFilter')?.value || '';

  // Load stats
  try {
    const s = await api('GET', '/api/admin/blacklist/stats');
    document.getElementById('bl-active').textContent = s.active || 0;
    document.getElementById('bl-hits').textContent = (s.totalHits || 0).toLocaleString();
    const autoCount = (s.bySource || []).find(x => x.source === 'auto')?.count || 0;
    const manualCount = (s.bySource || []).find(x => x.source === 'manual')?.count || 0;
    document.getElementById('bl-auto').textContent = autoCount;
    document.getElementById('bl-manual').textContent = manualCount;
  } catch {}

  // Load entries
  try {
    const d = await api('GET', `/api/admin/blacklist?limit=100&search=${encodeURIComponent(search)}&type=${type}`);
    const tb = document.getElementById('blacklistTable');

    const typeColors = { ip: 'var(--red)', subnet: 'var(--amber)', ua: 'var(--ac2)' };
    const typeBadge = { ip: 'b-banned', subnet: 'b-pending', ua: 'b-pro' };
    const sourceColors = { manual: 'b-ok', auto: 'b-expired', legacy: 'b-free' };

    tb.innerHTML = (d.entries || []).map(e => {
      const isExpired = e.expires_at && new Date(e.expires_at) < new Date();
      const expiryStr = e.expires_at
        ? (isExpired ? '<span style="color:var(--tx3)">Expired</span>' : fmtDate(e.expires_at))
        : '<span style="color:var(--tx3)">Permanent</span>';

      return `<tr${isExpired ? ' style="opacity:.5"' : ''}>
        <td><span class="badge ${typeBadge[e.type] || ''}" style="font-size:.7rem">${e.type.toUpperCase()}</span></td>
        <td class="mono" style="font-size:.78rem;font-weight:600;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(e.value)}">${esc(e.value)}</td>
        <td style="font-size:.75rem;color:var(--tx2);max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(e.reason)}">${esc(e.reason) || '<span style="color:var(--tx3)">—</span>'}</td>
        <td><span class="badge ${sourceColors[e.source] || ''}" style="font-size:.65rem">${e.source}</span></td>
        <td style="font-family:'JetBrains Mono',monospace;font-size:.78rem;color:${e.hits > 0 ? 'var(--amber)' : 'var(--tx3)'}">${e.hits}</td>
        <td style="font-size:.72rem">${expiryStr}</td>
        <td style="font-size:.72rem;color:var(--tx3)">${e.created_at ? fmtDate(e.created_at) : '—'}${e.admin_name ? '<br><span style="font-size:.65rem">by ' + esc(e.admin_name) + '</span>' : ''}</td>
        <td><button class="btn-sm red" onclick="deleteBlacklistEntry(${e.id},'${esc(e.value)}')"><svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg></button></td>
      </tr>`;
    }).join('') || '<tr><td colspan="8"><div class="empty-state"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z"/></svg><p>No blacklist entries</p><small>Your server is currently accepting all connections</small></div></td></tr>';
  } catch {}
}

function showAddBlacklist() {
  document.getElementById('addBlError').style.display = 'none';
  document.getElementById('blNewValue').value = '';
  document.getElementById('blNewReason').value = '';
  document.getElementById('blNewExpires').value = '0';
  document.getElementById('blNewType').value = 'ip';
  updateBlPlaceholder();
  document.getElementById('addBlacklistModal').classList.add('show');
}

function updateBlPlaceholder() {
  const type = document.getElementById('blNewType').value;
  const input = document.getElementById('blNewValue');
  const hint = document.getElementById('blValueHint');
  if (type === 'ip') {
    input.placeholder = 'e.g. 1.2.3.4 or 2001:db8::1';
    hint.textContent = 'IPv4 or IPv6 address';
  } else if (type === 'subnet') {
    input.placeholder = 'e.g. 192.168.1.0/24 or 2001:db8::/32';
    hint.textContent = 'CIDR notation — IPv4 (/8-/32) or IPv6 (/0-/128)';
  } else {
    input.placeholder = 'e.g. python-requests';
    hint.textContent = 'Substring match against User-Agent header (case-insensitive)';
  }
}

async function addBlacklistEntry() {
  const type = document.getElementById('blNewType').value;
  const value = document.getElementById('blNewValue').value.trim();
  const reason = document.getElementById('blNewReason').value.trim();
  const expires = parseInt(document.getElementById('blNewExpires').value) || 0;
  const err = document.getElementById('addBlError');

  if (!value) { err.textContent = 'Value is required'; err.style.display = 'block'; return; }

  try {
    const d = await api('POST', '/api/admin/blacklist', {
      type, value, reason,
      expires_minutes: expires > 0 ? expires : 0
    });
    if (d.success) {
      document.getElementById('addBlacklistModal').classList.remove('show');
      toast('success', `Blocked ${type}: ${value}`);
      loadBlacklist();
    } else {
      err.textContent = d.error || 'Failed';
      err.style.display = 'block';
    }
  } catch {
    err.textContent = 'Network error';
    err.style.display = 'block';
  }
}

async function deleteBlacklistEntry(id, value) {
  const ok = await showConfirm('Remove from Blacklist', `Unblock "${value}"? This IP/pattern will be allowed again.`, { okText: 'Unblock' });
  if (!ok) return;
  try {
    const d = await api('DELETE', `/api/admin/blacklist/${id}`);
    toast(d.success ? 'success' : 'error', d.success ? `Unblocked: ${value}` : (d.error || 'Failed'));
    loadBlacklist();
  } catch { toast('error', 'Failed'); }
}

// ══════════════════════════════════════
// UTILS
// ══════════════════════════════════════
function toast(type, msg) {
  const box = document.getElementById('toastBox');
  const t = document.createElement('div');
  t.className = 'toast ' + type;
  t.textContent = (type === 'success' ? '✓ ' : type === 'error' ? '✕ ' : 'ℹ ') + msg;
  box.appendChild(t);
  setTimeout(() => t.remove(), 3200);
}

function esc(s) {
  if (!s) return '';
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function fmtDate(d) {
  const dt = new Date(d);
  const dd = String(dt.getDate()).padStart(2, '0');
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const yyyy = dt.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function fmtDateTime(d) {
  const dt = new Date(d);
  const dd = String(dt.getDate()).padStart(2, '0');
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const yyyy = dt.getFullYear();
  const hh = String(dt.getHours()).padStart(2, '0');
  const mi = String(dt.getMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} ${hh}:${mi}`;
}

function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

// ══════════════════════════════════════
// CUSTOM DIALOGS (replace browser native)
// ══════════════════════════════════════
let _dialogResolve = null;

function resolveDialog(value) {
  document.getElementById('confirmModal').classList.remove('show');
  document.getElementById('promptModal').classList.remove('show');
  if (_dialogResolve) { _dialogResolve(value); _dialogResolve = null; }
}

/**
 * Custom confirm dialog — returns Promise<boolean>
 * @param {string} title
 * @param {string} message
 * @param {{ okText?: string, danger?: boolean }} opts
 */
function showConfirm(title, message, opts = {}) {
  return new Promise(resolve => {
    _dialogResolve = resolve;
    document.getElementById('confirmTitle').textContent = title || '⚠ Confirm';
    document.getElementById('confirmMsg').innerHTML = esc(message).replace(/\\n|\n/g, '<br>');
    const okBtn = document.getElementById('confirmOk');
    okBtn.textContent = opts.okText || 'Confirm';
    if (opts.danger) {
      okBtn.style.background = 'linear-gradient(135deg,#ef4444,#dc2626)';
    } else {
      okBtn.style.background = '';
    }
    document.getElementById('confirmModal').classList.add('show');
  });
}

/**
 * Custom prompt dialog — returns Promise<string|null>
 * @param {string} title
 * @param {string} message
 * @param {{ placeholder?: string, type?: string, value?: string }} opts
 */
function showPrompt(title, message, opts = {}) {
  return new Promise(resolve => {
    _dialogResolve = resolve;
    document.getElementById('promptTitle').textContent = title || 'Input';
    document.getElementById('promptMsg').innerHTML = esc(message).replace(/\\n|\n/g, '<br>');
    const input = document.getElementById('promptInput');
    input.value = opts.value || '';
    input.placeholder = opts.placeholder || '';
    input.type = opts.type || 'text';
    document.getElementById('promptModal').classList.add('show');
    setTimeout(() => input.focus(), 100);
    // Enter key submits
    input.onkeydown = (e) => { if (e.key === 'Enter') resolveDialog(input.value); };
  });
}

// ══════════════════════════════════════
// SYSTEM TOOLS
// ══════════════════════════════════════
async function loadSystemTools() {
  // Load maintenance state from settings
  try {
    const s = await api('GET', '/api/admin/settings');
    const settings = s.settings || {};
    const isOn = settings['maintenance_mode'] === '1';
    document.getElementById('maintenanceToggle').checked = isOn;
    document.getElementById('maintenanceLabel').textContent = `Maintenance Mode is ${isOn ? 'ON' : 'OFF'}`;
    document.getElementById('maintenanceLabel').style.color = isOn ? 'var(--red)' : '';
    document.getElementById('maintenanceMsg').value = settings['maintenance_message'] || '';
  } catch {}

  // Server health
  try {
    const h = await api('GET', '/api/admin/health');
    const upH = Math.floor(h.uptime / 3600);
    const upM = Math.floor((h.uptime % 3600) / 60);
    document.getElementById('serverHealthInfo').innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px">
        <div><strong>Uptime:</strong> ${upH}h ${upM}m</div>
        <div><strong>Version:</strong> ${h.version}</div>
        <div><strong>Users:</strong> ${h.users}</div>
        <div><strong>Providers:</strong> ${h.activeProviders}</div>
        <div><strong>Memory:</strong> ${h.memory?.rss_mb || '?'} MB RSS</div>
        <div><strong>Heap:</strong> ${h.memory?.heap_used_mb || '?'} / ${h.memory?.heap_total_mb || '?'} MB</div>
        <div><strong>Download Map:</strong> ${h.state?.downloadMap || 0} entries</div>
        <div><strong>Active DLs:</strong> ${h.state?.activeDownloads || 0}</div>
        <div><strong>Guest FPs:</strong> ${h.state?.guestFingerprints || 0}</div>
        <div><strong>Pending Claims:</strong> ${h.state?.pendingClaims || 0}</div>
      </div>`;
  } catch { document.getElementById('serverHealthInfo').innerHTML = '<span style="color:var(--red)">Failed to load</span>'; }
}

async function toggleMaintenance() {
  const enabled = document.getElementById('maintenanceToggle').checked;
  const msg = document.getElementById('maintenanceMsg').value;
  try {
    const r = await api('POST', '/api/admin/maintenance', { enabled, message: msg || undefined });
    if (r.success) {
      const isOn = r.maintenance_mode;
      document.getElementById('maintenanceLabel').textContent = `Maintenance Mode is ${isOn ? 'ON' : 'OFF'}`;
      document.getElementById('maintenanceLabel').style.color = isOn ? 'var(--red)' : '';
    }
  } catch {}
}

async function downloadBackup() {
  const ok = await showConfirm('Download Backup', 'This will download a complete copy of the database. Continue?');
  if (!ok) return;
  try {
    const res = await fetch('/api/admin/backup', {
      headers: { 'Authorization': 'Bearer ' + accessToken },
      credentials: 'include'
    });
    if (!res.ok) { toast('err', 'Backup failed: ' + res.statusText); return; }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const disp = res.headers.get('content-disposition') || '';
    const nameMatch = disp.match(/filename="?([^"]+)"?/);
    a.download = nameMatch ? nameMatch[1] : 'rapiddl-backup.db';
    a.href = url;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast('ok', 'Backup downloaded successfully');
  } catch (e) { toast('err', 'Backup failed: ' + e.message); }
}
