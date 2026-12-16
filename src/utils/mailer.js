/**
 * @module mailer
 * @description Outgoing email transport (SMTP via nodemailer) for
 *   email verification (B2) and password reset (B1).
 *
 * Configuration via environment variables:
 *   SMTP_HOST       — SMTP server hostname (e.g. smtp.gmail.com)
 *   SMTP_PORT       — Port (default 587 for STARTTLS, 465 for TLS)
 *   SMTP_SECURE     — '1' or 'true' to use TLS on connect (port 465)
 *   SMTP_USER       — Auth username
 *   SMTP_PASS       — Auth password / app-specific password
 *   SMTP_FROM       — From address (default: 'RapidDL <noreply@rapiddl.local>')
 *   APP_BASE_URL    — Public URL for building links in emails (e.g. https://rapiddl.com)
 *
 * If SMTP_HOST is not set, sendMail() logs the email body to console
 * instead of sending — useful for development.
 */

const { logStep, logger } = require('./logger');

let transporter = null;
let smtpConfigured = false;

function init() {
  const host = process.env.SMTP_HOST;
  if (!host) {
    logStep('MAILER', 'SMTP not configured (SMTP_HOST missing) — emails will be logged to console');
    return;
  }
  try {
    const nodemailer = require('nodemailer');
    transporter = nodemailer.createTransport({
      host,
      port: parseInt(process.env.SMTP_PORT || '587', 10),
      secure: /^(1|true)$/i.test(process.env.SMTP_SECURE || ''),
      auth: process.env.SMTP_USER ? {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
      } : undefined,
    });
    smtpConfigured = true;
    logStep('MAILER', `✓ SMTP configured: ${host}:${process.env.SMTP_PORT || '587'}`);
  } catch (err) {
    logStep('MAILER', `⚠️ SMTP init failed: ${err.message}`);
  }
}

init();

/**
 * Send an email. In dev mode (no SMTP_HOST), logs to console instead.
 *
 * @param {object} opts
 * @param {string} opts.to       — Recipient email
 * @param {string} opts.subject  — Subject line
 * @param {string} opts.html     — HTML body
 * @param {string} [opts.text]   — Plain-text body (auto-derived if omitted)
 * @returns {Promise<{ ok: boolean, dev?: boolean, error?: string }>}
 */
async function sendMail({ to, subject, html, text }) {
  const from = process.env.SMTP_FROM || 'RapidDL <noreply@rapiddl.local>';
  const plainText = text || html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

  if (!smtpConfigured) {
    // Dev mode: log to console so developer can copy verification/reset links
    logger.info(`[DEV-EMAIL] to=${to} subject="${subject}"\n${plainText}`);
    return { ok: true, dev: true };
  }

  try {
    await transporter.sendMail({ from, to, subject, html, text: plainText });
    logStep('MAILER', `✓ Sent to ${to}: ${subject}`);
    return { ok: true };
  } catch (err) {
    logStep('MAILER', `✗ Send failed to ${to}: ${err.message}`);
    return { ok: false, error: err.message };
  }
}

/**
 * Get base URL for building links in emails.
 * Falls back to '' which produces relative URLs (works if user clicks while on site).
 */
function baseUrl() {
  return (process.env.APP_BASE_URL || '').replace(/\/+$/, '');
}

/**
 * Standard email layout — consistent dark theme matching the app.
 */
function wrap(title, body) {
  return `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><title>${title}</title></head>
<body style="margin:0;padding:0;background:#0a0a0f;font-family:Arial,sans-serif;color:#e8e8ed">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px">
    <h1 style="font-size:24px;color:#93c5fd;margin:0 0 16px">⚡ RapidDL</h1>
    <div style="background:#12121e;border:1px solid rgba(255,255,255,.08);border-radius:14px;padding:24px">
      <h2 style="font-size:18px;color:#e8e8ed;margin:0 0 12px">${title}</h2>
      ${body}
    </div>
    <p style="margin:24px 0 0;font-size:12px;color:#7a7a90;text-align:center">
      &copy; 2026 RapidDL · <a href="${baseUrl()}" style="color:#93c5fd;text-decoration:none">rapiddl.com</a>
    </p>
  </div>
</body></html>`;
}

/**
 * Send email verification link.
 * @param {string} to        — User email
 * @param {string} username  — Display name
 * @param {string} token     — Verification token
 */
async function sendVerificationEmail(to, username, token) {
  const url = `${baseUrl()}/verify-email.html?token=${encodeURIComponent(token)}`;
  return sendMail({
    to,
    subject: 'Xác thực email tài khoản RapidDL',
    html: wrap('Xác thực email của bạn', `
      <p style="color:#9d9db0;line-height:1.6;font-size:14px">Xin chào <strong style="color:#e8e8ed">${username}</strong>,</p>
      <p style="color:#9d9db0;line-height:1.6;font-size:14px">Cảm ơn bạn đã đăng ký RapidDL. Vui lòng xác thực email bằng cách click vào nút bên dưới:</p>
      <p style="text-align:center;margin:24px 0">
        <a href="${url}" style="display:inline-block;padding:12px 28px;background:linear-gradient(135deg,#3b82f6,#60a5fa);color:#fff;text-decoration:none;border-radius:8px;font-weight:600">Xác thực email</a>
      </p>
      <p style="color:#7a7a90;font-size:12px;line-height:1.6">Hoặc copy link này vào trình duyệt:<br><span style="word-break:break-all;color:#93c5fd">${url}</span></p>
      <p style="color:#7a7a90;font-size:12px;line-height:1.6;margin-top:16px">Link sẽ hết hạn sau 24 giờ. Nếu bạn không yêu cầu, vui lòng bỏ qua email này.</p>
    `),
  });
}

/**
 * Send password reset link.
 * @param {string} to        — User email
 * @param {string} username  — Display name
 * @param {string} token     — Reset token
 */
async function sendPasswordResetEmail(to, username, token) {
  const url = `${baseUrl()}/reset-password.html?token=${encodeURIComponent(token)}`;
  return sendMail({
    to,
    subject: 'Đặt lại mật khẩu RapidDL',
    html: wrap('Đặt lại mật khẩu', `
      <p style="color:#9d9db0;line-height:1.6;font-size:14px">Xin chào <strong style="color:#e8e8ed">${username}</strong>,</p>
      <p style="color:#9d9db0;line-height:1.6;font-size:14px">Bạn vừa yêu cầu đặt lại mật khẩu. Click vào nút bên dưới để tạo mật khẩu mới:</p>
      <p style="text-align:center;margin:24px 0">
        <a href="${url}" style="display:inline-block;padding:12px 28px;background:linear-gradient(135deg,#3b82f6,#60a5fa);color:#fff;text-decoration:none;border-radius:8px;font-weight:600">Đặt lại mật khẩu</a>
      </p>
      <p style="color:#7a7a90;font-size:12px;line-height:1.6">Hoặc copy link này vào trình duyệt:<br><span style="word-break:break-all;color:#93c5fd">${url}</span></p>
      <p style="color:#7a7a90;font-size:12px;line-height:1.6;margin-top:16px">Link sẽ hết hạn sau 1 giờ. Nếu bạn không yêu cầu, vui lòng bỏ qua email này — mật khẩu hiện tại vẫn an toàn.</p>
    `),
  });
}

module.exports = {
  sendMail,
  sendVerificationEmail,
  sendPasswordResetEmail,
  isConfigured: () => smtpConfigured,
};
