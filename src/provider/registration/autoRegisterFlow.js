/**
 * @module autoRegisterFlow
 * @description Fully automated Mobilism account registration + activation + premium.
 *
 * Flow:
 *   1. Generate temp email via Gmailnator
 *   2. Register account on Mobilism with generated email
 *   3. Poll Gmailnator inbox for activation email
 *   4. Extract activation link from email content
 *   5. Visit activation link to activate account
 *   6. Login and activate Premium trial
 *
 * Added per plan.md: onStep callback parameter + INSERT into SQLite after completion.
 */

const crypto = require('crypto');
const { generateEmail, waitForEmail, getMessage } = require('../email/gmailnator');
const { registerAccount } = require('../registration/registerFlow');
const { activatePremiumTrial } = require('../premium/premiumFlow');
const { scrapeUrl } = require('../http/firecrawlClient');
const { randomDelay } = require('../../utils/delay');
const { logger, logStep } = require('../../utils/logger');
const cheerio = require('cheerio');
const fs = require('fs');
const path = require('path');
const { COOKIE_DIR, resolveCookieFile } = require('../../shared/paths');

/** Maximum retries when username/email is already taken */
const MAX_REGISTER_RETRIES = 3;

/**
 * Generate a random alphanumeric username.
 * @param {number} [length=12]
 * @returns {string}
 */
function generateUsername(length = 12) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.randomBytes(length);
  let name = '';
  for (let i = 0; i < length; i++) {
    name += chars[bytes[i] % chars.length];
  }
  return name;
}

/**
 * Extract the activation link from a Mobilism activation email.
 *
 * @param {string} htmlContent - Email HTML content
 * @returns {string|null} Activation URL or null
 */
function extractActivationLink(htmlContent) {
  const $ = cheerio.load(htmlContent);
  let activationLink = null;

  $('a').each(function () {
    const href = $(this).attr('href') || '';
    if (href.includes('mode=activate') || href.includes('act_key') || href.includes('activation')) {
      activationLink = href;
    }
  });

  if (!activationLink) {
    const patterns = [
      /https?:\/\/[^\s"'<>]*mode=activate[^\s"'<>]*/gi,
      /https?:\/\/[^\s"'<>]*act_key=[^\s"'<>]*/gi,
      /https?:\/\/forum\.mobilism\.[^\s"'<>]*activate[^\s"'<>]*/gi,
      /https?:\/\/forum\.mobilism\.[^\s"'<>]*ucp\.php[^\s"'<>]*key=[^\s"'<>]*/gi,
    ];

    for (const pattern of patterns) {
      const match = htmlContent.match(pattern);
      if (match) {
        activationLink = match[0].replace(/&amp;/g, '&');
        break;
      }
    }
  }

  if (activationLink) {
    activationLink = activationLink.replace(/&amp;/g, '&');
  }

  return activationLink;
}

/**
 * Run the complete automated registration + activation + premium flow.
 *
 * @param {Object} params
 * @param {string} params.username - Desired username
 * @param {string} params.password - Desired password
 * @param {string} [params.email] - Optional: provide own email (skip Gmailnator)
 * @param {Function} [params.onStep] - Callback (stage, msg) called at each step
 * @returns {Promise<{ success: boolean, message: string, details: Object }>}
 */
async function autoRegisterFull({ username, password, email: providedEmail, onStep = () => {}, skipPremium = false }) {
  const details = {
    email: null,
    registration: null,
    activation: null,
    premium: null,
  };

  try {
    const totalSteps = skipPremium ? 5 : 7;
    const step = (n, stage, msg) => onStep(stage, `[${n}/${totalSteps}] ${msg}`);

    step(1, 'START', `Starting ${skipPremium ? 'register-only' : 'auto-register'} for ${username}`);
    logStep('REGISTER', `${skipPremium ? 'REGISTER-ONLY' : 'AUTO-REGISTER'}: ${username}`);

    const cookiePath = resolveCookieFile();
    let email;
    let regResult;

    // Registration with retry on username/email collision
    for (let attempt = 0; attempt <= MAX_REGISTER_RETRIES; attempt++) {
      if (attempt > 0) {
        logger.warn(`Registration retry #${attempt}/${MAX_REGISTER_RETRIES} — regenerating username + email`);
        username = generateUsername(12);
        onStep('RETRY', `New username: ${username}`);
      }

      // Step 1: Generate or use provided email
      if (providedEmail) {
        email = providedEmail;
        step(1, 'EMAIL', `Using provided: ${email}`);
      } else {
        email = await generateEmail();
        step(1, 'EMAIL', `Generated: ${email}`);
      }
      details.email = email;

      await randomDelay(1000, 2000);

      // Step 2: Clear cookies for fresh session
      try { fs.unlinkSync(cookiePath); } catch (e) {}

      // Step 3: Register account
      step(2, 'REGISTER', `Registering (attempt ${attempt + 1})...`);
      regResult = await registerAccount({ username, email, password });
      details.registration = regResult;

      if (regResult.success) {
        step(2, 'REGISTERED', 'Account created');
        break;
      }

      const errMsg = (regResult.message || '').toLowerCase();
      const isCollision =
        errMsg.includes('username') ||
        errMsg.includes('already') ||
        errMsg.includes('taken') ||
        errMsg.includes('exists') ||
        errMsg.includes('e-mail') ||
        errMsg.includes('email') ||
        errMsg.includes('registered') ||
        errMsg.includes('in use');

      if (isCollision && attempt < MAX_REGISTER_RETRIES) {
        logger.warn(`Username/email collision: ${regResult.message}`);
        await randomDelay(2000, 4000);
        continue;
      }

      onStep('ERROR', `Registration failed: ${regResult.message}`);
      return {
        success: false,
        message: `Registration failed: ${regResult.message}`,
        details,
      };
    }

    details.username = username;

    // Step 4: Wait for activation email (skip if using own email)
    if (providedEmail) {
      onStep('ACTIVATED', 'Using provided email — please activate manually');
      details.activation = { skipped: true, reason: 'Provided own email' };
      return {
        success: true,
        message: `Registration successful! Please check ${email} for activation link.`,
        details: { ...details, username, password, email },
      };
    }

    step(3, 'WAITING', `Waiting for activation email at ${email}...`);
    let pollCount = 0;
    const usernameLower = String(username).toLowerCase();
    const contentCache = new Map();
    let matchedContent = null;

    const matchingMsg = await waitForEmail(email, async (msg) => {
      const subject = (msg.subject || msg.title || '').toLowerCase();
      const from = (msg.from || msg.sender || '').toLowerCase();
      // The public Gmail mailbox is shared and receives unrelated mail, so only
      // accept messages that clearly come from Mobilism or look like activation mail.
      const isFromMobilism =
        from.includes('mobilism') ||
        from.includes('mbl') ||
        subject.includes('mobilism');
      const isActivationSubject =
        subject.includes('activation') ||
        subject.includes('activate');
      if (!isFromMobilism && !isActivationSubject) return false;

      // The activation email contains "Username: <name>" — verify it belongs to
      // this registration before accepting it from the shared public inbox.
      const messageId = msg.messageId || msg.id || msg.message_id;
      if (!messageId) return false;

      let content = contentCache.get(messageId);
      if (content === undefined) {
        try {
          const fullMsg = await getMessage(messageId);
          content = fullMsg.content || fullMsg.body || fullMsg.html || JSON.stringify(fullMsg);
        } catch (err) {
          logger.warn(`Could not read email candidate ${messageId}: ${err.message}`);
          return false;
        }
        contentCache.set(messageId, content);
      }

      if (!content.toLowerCase().includes(usernameLower)) return false;

      matchedContent = content;
      return true;
    }, {
      maxWaitMs: 180000,
      intervalMs: 10000,
      onPoll: (elapsed, msgCount, info) => {
        pollCount++;
        if (info && info.error) {
          onStep('WAITING', `[3/${totalSteps}] Polling inbox... (${Math.round(elapsed / 1000)}s elapsed, poll #${pollCount}) — ${info.error.message}`);
        } else {
          onStep('WAITING', `[3/${totalSteps}] Polling inbox... (${Math.round(elapsed / 1000)}s elapsed, ${msgCount} msg${msgCount !== 1 ? 's' : ''} found, poll #${pollCount})`);
        }
      },
    });

    step(3, 'EMAIL_FOUND', `Activation email: "${matchingMsg.subject || matchingMsg.title}"`);
    details.activation = { emailFound: true, subject: matchingMsg.subject || matchingMsg.title };

    await randomDelay(1000, 2000);

    // Step 5: Read email and extract activation link
    const emailContent = matchedContent;

    const activationLink = extractActivationLink(emailContent);
    if (!activationLink) {
      onStep('ERROR', 'Could not find activation link in email');
      details.activation.linkFound = false;
      return {
        success: false,
        message: 'Found activation email but could not extract activation link.',
        details,
      };
    }

    details.activation.link = activationLink;
    details.activation.linkFound = true;

    await randomDelay(2000, 4000);

    // Step 6: Visit activation link
    step(4, 'ACTIVATING', 'Visiting activation link (via Firecrawl)...');
    const activateHtml = await scrapeUrl(activationLink, { waitFor: 5000 });

    const $act = cheerio.load(activateHtml);
    const bodyText = $act('body').text().toLowerCase();
    const isActivated =
      bodyText.includes('your account is now active') ||
      bodyText.includes('has been activated') ||
      bodyText.includes('account activation successful') ||
      bodyText.includes('activation successful') ||
      bodyText.includes('thank you for registering') ||
      bodyText.includes('successfully activated');

    if (isActivated) {
      step(4, 'ACTIVATED', 'Email activated');
      details.activation.activated = true;
    } else {
      step(4, 'ACTIVATED', 'Activation status unclear — proceeding');
      details.activation.activated = 'unclear';
    }

    await randomDelay(3000, 5000);

    // Step 7: Activate Premium Trial (skip if registerOnly)
    if (skipPremium) {
      // Save as non-premium account
      try {
        const { getDb } = require('../../db/database');
        const db = getDb();
        db.prepare(`
          INSERT OR IGNORE INTO provider_accounts (username, email, password, premium, is_active)
          VALUES (?, ?, ?, 0, 0)
        `).run(username, email, password);
        logStep('REGISTER', `✓ Saved (register-only) to provider_accounts: ${username}`);
      } catch (dbErr) {
        logger.error(`Failed to save provider account: ${dbErr.message}`);
      }

      step(5, 'DONE', `Register-only complete: ${username}`);
      logStep('REGISTER', `✓ REGISTER-ONLY COMPLETE: ${username}`);

      return {
        success: true,
        message: `Registration complete (no premium). Username: ${username}, Email: ${email}`,
        details: { ...details, username, password, email },
      };
    }

    step(5, 'LOGIN', 'Logging in for Premium...');
    try { fs.unlinkSync(cookiePath); } catch (e) {}
    
    const premiumResult = await activatePremiumTrial({ username, password });
    details.premium = premiumResult;

    if (premiumResult.success) {
      step(6, 'PREMIUM', 'Premium trial activated');

      // Check real expiry from mblservices.org
      let expiryStr = null;
      let daysLeft = null;
      let planName = null;
      try {
        const { curlImpersonate } = require('../../shared/helpers');
        const ckFile = path.join(COOKIE_DIR, `check_${username}.txt`);
        try { fs.unlinkSync(ckFile); } catch (e) {}

        await curlImpersonate([
          '-s', '--compressed', '-L', '--connect-timeout', '15', '--max-time', '30',
          '-X', 'POST',
          '-H', 'Content-Type: application/x-www-form-urlencoded',
          '-H', 'Origin: https://mblservices.org',
          '-H', 'Referer: https://mblservices.org/amember/login',
          '-c', ckFile, '-b', ckFile,
          '-d', `amember_login=${encodeURIComponent(username)}&amember_pass=${encodeURIComponent('mobilism0000')}&login_attempt_id=1`,
          'https://mblservices.org/amember/login',
        ]);

        const { stdout: html } = await curlImpersonate([
          '-s', '--compressed', '-L', '--connect-timeout', '15', '--max-time', '30',
          '-H', 'Referer: https://mblservices.org/amember/login',
          '-c', ckFile, '-b', ckFile,
          'https://mblservices.org/amember/member',
        ]);
        try { fs.unlinkSync(ckFile); } catch (e) {}

        const m = html && html.match(/<strong>([^<]+)<\/strong>\s*-\s*expires\s+(\d{1,2})\/(\d{1,2})\/(\d{2,4})/i);
        if (m) {
          planName = m[1].trim();
          let yr = parseInt(m[4], 10); if (yr < 100) yr += 2000;
          const expDate = new Date(yr, parseInt(m[2], 10) - 1, parseInt(m[3], 10));
          expiryStr = expDate.toISOString().substring(0, 10);
          daysLeft = Math.ceil((expDate - new Date()) / (1000 * 60 * 60 * 24));
          step(6, 'ACTIVATED', `Premium verified: ${planName}, expires ${expiryStr} (${daysLeft}d left)`);
        }
      } catch (ckErr) {
        logger.warn(`Expiry check failed: ${ckErr.message}`);
      }

      // Fallback if check didn't get expiry
      if (!expiryStr) {
        const expiryDate = new Date();
        expiryDate.setDate(expiryDate.getDate() + 7);
        expiryStr = expiryDate.toISOString().replace('T', ' ').substring(0, 19);
        daysLeft = 7;

      }

      // INSERT into provider_accounts table
      try {
        const { getDb } = require('../../db/database');
        const db = getDb();

        db.prepare(`
          INSERT OR IGNORE INTO provider_accounts (username, email, password, premium, is_active, expires_at)
          VALUES (?, ?, ?, 1, 0, ?)
        `).run(username, email, password, expiryStr);

        logStep('REGISTER', `✓ Saved to provider_accounts: ${username}`);
      } catch (dbErr) {
        logger.error(`Failed to save provider account: ${dbErr.message}`);
      }

      step(7, 'DONE', `Auto-register complete: ${username}`);

      logStep('REGISTER', `✓ AUTO-REGISTER COMPLETE: ${username}`);
      logStep('REGISTER', '───────────────────────────────────');

      return {
        success: true,
        message: `Full auto-registration complete! Username: ${username}, Email: ${email}, Premium: activated`,
        details: { ...details, username, password, email },
      };
    }

    onStep('ERROR', `Premium activation failed: ${premiumResult.message}`);
    return {
      success: false,
      message: `Registration done, but Premium failed: ${premiumResult.message}`,
      details,
    };

  } catch (err) {
    logger.error(`Auto-register flow error: ${err.message}`);
    onStep('ERROR', err.message);
    return {
      success: false,
      message: `Auto-register error: ${err.message}`,
      details,
    };
  }
}

module.exports = { autoRegisterFull, generateUsername };
