/**
 * @module premiumFlow
 * @description Orchestrates the Mobilism Premium Trial activation flow.
 *
 * Uses Firecrawl Cloud API to bypass Cloudflare.
 * Everything happens in ONE scrape chain with ZERO native click actions.
 *
 * All page navigation is done via window.location.href inside executeJavascript.
 * This avoids the "Element not found" abort that kills the entire chain when
 * native Firecrawl click actions can't find the target element.
 *
 * Flow (5 JS steps, all via executeJavascript):
 *   1. Load login page → JS dismisses overlays, fills form, submits
 *   2. Wait → JS force-navigates to PM inbox (don't rely on phpBB redirect)
 *   3. Wait → JS finds Premium PM link on inbox, navigates to PM view
 *   4. Wait → JS finds donate.php link in PM, navigates to activation page
 *   5. Wait → JS checks activation page, submits confirm form if needed
 */

const { logger, logStep } = require('../../utils/logger');

const LOGIN_URL = 'https://forum.mobilism.me/ucp.php?mode=login';
const INBOX_URL = 'https://forum.mobilism.me/ucp.php?i=pm&folder=inbox';

/** Lazy-init Firecrawl client singleton */
let _client = null;
function getClient() {
  if (!_client) {
    const { FirecrawlClient } = require('@mendable/firecrawl-js');
    const apiKey = process.env.FIRECRAWL_API_KEY;
    if (!apiKey) {
      throw new Error('FIRECRAWL_API_KEY not set in environment');
    }
    _client = new FirecrawlClient({ apiKey });
    logger.debug('Premium: Firecrawl client initialized');
  }
  return _client;
}

// ─────────────────────────────────────────────────────
//  Step 1: Fill login form + Submit
// ─────────────────────────────────────────────────────
function buildFillAndSubmitLoginScript(username, password) {
  const userJson = JSON.stringify(username);
  const pwdJson = JSON.stringify(password);

  return `
    (function() {
      // Dismiss any promotional overlay / interstitial
      var dismissSelectors = [
        '.popup-close', '.modal-close', '.close-btn', '.dismiss',
        '[class*="close"]', '[class*="dismiss"]',
        'a[href*="close"]', 'button[class*="close"]',
        '.overlay-close', '#close', '.btn-close',
        '.notice .close', '.announcement .close'
      ];
      for (var d = 0; d < dismissSelectors.length; d++) {
        try {
          var dismissEl = document.querySelector(dismissSelectors[d]);
          if (dismissEl && dismissEl.offsetParent !== null) dismissEl.click();
        } catch(e) {}
      }
      var overlays = document.querySelectorAll('[class*="overlay"], [class*="modal"], [class*="popup"], [id*="overlay"], [id*="modal"]');
      for (var o = 0; o < overlays.length; o++) {
        try {
          var style = window.getComputedStyle(overlays[o]);
          if (style.position === 'fixed' || style.position === 'absolute') overlays[o].style.display = 'none';
        } catch(e) {}
      }

      var form = document.querySelector('form#login');
      if (!form) form = document.querySelector('form[action*="login"]');
      if (!form) {
        var allForms = document.querySelectorAll('form');
        for (var f = 0; f < allForms.length; f++) {
          if (allForms[f].querySelector('input[name="username"]') && allForms[f].querySelector('input[name="password"]')) {
            form = allForms[f]; break;
          }
        }
      }
      if (!form) {
        return JSON.stringify({ step: 'fill_login', status: 'no_form', preview: (document.body ? document.body.textContent.substring(0, 500) : 'empty'), url: window.location.href });
      }

      var u = form.querySelector('input[name="username"]');
      var p = form.querySelector('input[name="password"]');
      if (u) { u.focus(); u.value = ${userJson}; u.dispatchEvent(new Event('input', {bubbles:true})); }
      if (p) { p.focus(); p.value = ${pwdJson}; p.dispatchEvent(new Event('input', {bubbles:true})); }

      var autologin = form.querySelector('input[name="autologin"]');
      if (autologin) autologin.checked = true;

      var btn = form.querySelector('input[name="login"]');
      if (!btn) btn = form.querySelector('input[type="submit"]');
      if (!btn) btn = form.querySelector('button[type="submit"]');
      if (btn) { btn.click(); } else { form.submit(); }

      return JSON.stringify({ step: 'fill_login', status: 'submitted', url: window.location.href });
    })();
  `;
}

// ─────────────────────────────────────────────────────
//  Step 2: Check login status + Force navigate to inbox
//  (phpBB redirect to inbox is unreliable)
// ─────────────────────────────────────────────────────
function buildNavigateToInboxScript() {
  return `
    (function() {
      var body = document.body ? document.body.textContent : '';
      var bodyLower = body.toLowerCase();

      // Check if we're logged in
      var loggedIn = document.querySelector('a[href*="mode=logout"]') !== null
                  || bodyLower.indexOf('logout') !== -1;

      // Check for login errors
      var errEl = document.querySelector('.error');
      var errMsg = errEl ? errEl.textContent.trim() : '';
      var hasLoginError = (errMsg.toLowerCase().indexOf('incorrect') !== -1
                       || errMsg.toLowerCase().indexOf('invalid') !== -1
                       || errMsg.toLowerCase().indexOf('wrong') !== -1);

      if (hasLoginError) {
        return JSON.stringify({ step: 'navigate_inbox', status: 'login_error', error: errMsg });
      }

      if (!loggedIn) {
        return JSON.stringify({ step: 'navigate_inbox', status: 'not_logged_in', url: window.location.href, preview: body.substring(0, 500) });
      }

      // Force navigate to inbox regardless of where we landed
      window.location.href = '${INBOX_URL}';
      return JSON.stringify({ step: 'navigate_inbox', status: 'navigating', url: window.location.href });
    })();
  `;
}

// ─────────────────────────────────────────────────────
//  Step 3: Find Premium PM on inbox + Navigate to PM view
// ─────────────────────────────────────────────────────
function buildFindPmAndNavigateScript() {
  return `
    (function() {
      var body = document.body ? document.body.textContent : '';
      var bodyLower = body.toLowerCase();
      var url = window.location.href;

      // phpBB PM inbox: message links have class "topictitle" (unread) or "nothing" (read)
      // Structure: <a href="./ucp.php?i=pm&mode=view&f=0&p=XXXXX" class="topictitle|nothing">Subject</a>
      var pmLink = null;

      // Strategy 1: Find "Mobilism Premium Trial" PM by subject text
      var msgLinks = document.querySelectorAll('a.topictitle, a.nothing');
      for (var i = 0; i < msgLinks.length; i++) {
        var text = msgLinks[i].textContent.trim().toLowerCase();
        var href = msgLinks[i].getAttribute('href') || '';
        if (text.indexOf('premium') !== -1 && href.indexOf('mode=view') !== -1) {
          pmLink = href;
          break;
        }
      }

      // Strategy 2: Any PM view link with class topictitle/nothing (take the Premium one first)
      if (!pmLink) {
        for (var j = 0; j < msgLinks.length; j++) {
          var h2 = msgLinks[j].getAttribute('href') || '';
          if (h2.indexOf('mode=view') !== -1 && h2.indexOf('i=pm') !== -1) {
            pmLink = h2;
            break;
          }
        }
      }

      // Strategy 3: Any link containing mode=view in the PM inbox table
      if (!pmLink) {
        var tableLinks = document.querySelectorAll('.footable a, table a');
        for (var k = 0; k < tableLinks.length; k++) {
          var h3 = tableLinks[k].getAttribute('href') || '';
          if (h3.indexOf('mode=view') !== -1 && h3.indexOf('i=pm') !== -1) {
            pmLink = h3;
            break;
          }
        }
      }

      // Strategy 4: Generic search across all links
      if (!pmLink) {
        var allAnchors = document.querySelectorAll('a');
        for (var m = 0; m < allAnchors.length; m++) {
          var t4 = allAnchors[m].textContent.trim().toLowerCase();
          var h4 = allAnchors[m].getAttribute('href') || '';
          if ((t4.indexOf('premium trial') !== -1 || t4.indexOf('mobilism premium') !== -1)
              && h4.indexOf('mode=view') !== -1) {
            pmLink = h4;
            break;
          }
        }
      }

      if (!pmLink) {
        // Debug: collect all links for troubleshooting
        var debug = [];
        var all = document.querySelectorAll('a');
        for (var d = 0; d < all.length; d++) {
          var dh = all[d].getAttribute('href') || '';
          var dt = all[d].textContent.trim().substring(0, 80);
          var dc = all[d].className || '';
          if (dt.length > 0 && (dh.indexOf('pm') !== -1 || dh.indexOf('view') !== -1 || dc.indexOf('topic') !== -1)) {
            debug.push({ t: dt, h: dh, c: dc });
          }
        }
        return JSON.stringify({ step: 'find_pm', status: 'not_found', url: url, links: debug.slice(0, 25), preview: body.substring(0, 500) });
      }

      // Normalize URL (handle &amp; encoding and relative paths)
      pmLink = pmLink.replace(/&amp;/g, '&');
      if (pmLink.indexOf('http') !== 0) {
        if (pmLink.indexOf('./') === 0) pmLink = 'https://forum.mobilism.me/' + pmLink.substring(2);
        else if (pmLink.charAt(0) === '/') pmLink = 'https://forum.mobilism.me' + pmLink;
        else pmLink = 'https://forum.mobilism.me/' + pmLink;
      }

      // Navigate to PM view
      window.location.href = pmLink;
      return JSON.stringify({ step: 'find_pm', status: 'found', pmHref: pmLink });
    })();
  `;
}

// ─────────────────────────────────────────────────────
//  Step 4: Find donate.php link in PM body + Navigate
// ─────────────────────────────────────────────────────
function buildFindActivationAndNavigateScript() {
  return `
    (function() {
      var activationLink = null;

      // Strategy 1: Look in PM body div first (most specific)
      // The donate.php link is inside .content-pmbody as an <a class="postlink"> wrapping an <img>
      var pmBody = document.querySelector('.content-pmbody');
      if (pmBody) {
        var pmLinks = pmBody.querySelectorAll('a');
        for (var i = 0; i < pmLinks.length; i++) {
          var href = pmLinks[i].getAttribute('href') || '';
          if (href.indexOf('donate.php') !== -1) {
            activationLink = href;
            break;
          }
        }
      }

      // Strategy 2: Search all <a class="postlink"> links
      if (!activationLink) {
        var postLinks = document.querySelectorAll('a.postlink');
        for (var j = 0; j < postLinks.length; j++) {
          var href2 = postLinks[j].getAttribute('href') || '';
          if (href2.indexOf('donate.php') !== -1) {
            activationLink = href2;
            break;
          }
        }
      }

      // Strategy 3: Search ALL links on page
      if (!activationLink) {
        var allLinks = document.querySelectorAll('a');
        for (var k = 0; k < allLinks.length; k++) {
          var href3 = allLinks[k].getAttribute('href') || '';
          if (href3.indexOf('donate.php') !== -1) {
            activationLink = href3;
            break;
          }
        }
      }

      // Strategy 4: Regex fallback on raw HTML
      if (!activationLink) {
        var html = document.documentElement.outerHTML;
        var match = html.match(/href=["']([^"']*donate[.]php[^"']*)["']/i);
        if (match) activationLink = match[1];
      }

      if (!activationLink) {
        // Debug: collect links from PM body and postlinks
        var debug = [];
        var debugSrc = pmBody ? pmBody.querySelectorAll('a') : document.querySelectorAll('a.postlink, .content-pmbody a');
        for (var d = 0; d < debugSrc.length; d++) {
          var dh = debugSrc[d].getAttribute('href') || '';
          var dt = debugSrc[d].textContent.trim().substring(0, 60);
          var dc = debugSrc[d].className || '';
          if (dh.length > 5) debug.push({ text: dt, href: dh, cls: dc });
        }
        return JSON.stringify({ step: 'find_activation', status: 'not_found', url: window.location.href, links: debug.slice(0, 20) });
      }

      // Normalize URL:
      // 1. Decode HTML entities (&amp; → &)
      activationLink = activationLink.replace(/&amp;/g, '&');
      // 2. Replace .org domain with .me
      activationLink = activationLink.replace('forum.mobilism.org', 'forum.mobilism.me');
      // 3. Upgrade http to https
      activationLink = activationLink.replace(/^http:/, 'https:');
      // 4. Handle relative paths
      if (activationLink.indexOf('http') !== 0) {
        if (activationLink.indexOf('./') === 0) activationLink = 'https://forum.mobilism.me/' + activationLink.substring(2);
        else if (activationLink.charAt(0) === '/') activationLink = 'https://forum.mobilism.me' + activationLink;
        else activationLink = 'https://forum.mobilism.me/' + activationLink;
      }

      window.location.href = activationLink;
      return JSON.stringify({ step: 'find_activation', status: 'found', href: activationLink });
    })();
  `;
}

// ─────────────────────────────────────────────────────
//  Step 5: Check activation result + Submit confirm form
// ─────────────────────────────────────────────────────
function buildCheckResultScript() {
  return `
    (function() {
      var body = document.body ? document.body.textContent.toLowerCase() : '';
      var url = window.location.href.toLowerCase();

      // Submit confirm form if present
      var form = document.querySelector('form');
      var submitted = false;
      if (form) {
        var action = form.getAttribute('action') || '';
        if (action.indexOf('donate') !== -1 || body.indexOf('confirm') !== -1) {
          var submitBtn = form.querySelector('input[type="submit"]') || form.querySelector('button[type="submit"]');
          if (submitBtn) { submitBtn.click(); submitted = true; }
        }
      }

      var indicators = ['premium', 'trial', 'activated', 'success', 'thank you',
                        'subscription', 'enjoy', 'congratulations', 'has been activated'];
      var matched = [];
      for (var i = 0; i < indicators.length; i++) {
        if (body.indexOf(indicators[i]) !== -1) matched.push(indicators[i]);
      }

      var errorIndicators = ['error', 'denied', 'expired', 'invalid'];
      var errors = [];
      for (var j = 0; j < errorIndicators.length; j++) {
        if (body.indexOf(errorIndicators[j]) !== -1) errors.push(errorIndicators[j]);
      }

      return JSON.stringify({
        step: 'check_result',
        status: matched.length >= 2 ? 'activated' : (submitted ? 'confirm_submitted' : 'unclear'),
        matched: matched,
        errors: errors,
        submitted: submitted,
        url: url,
        preview: body.substring(0, 500)
      });
    })();
  `;
}

// ─────────────────────────────────────────────────────
//  Result Parser
// ─────────────────────────────────────────────────────

function parseAllJsResults(result) {
  const candidates = [];

  if (result.actions) {
    if (Array.isArray(result.actions.javascriptReturns)) {
      candidates.push(...result.actions.javascriptReturns);
    }
    if (Array.isArray(result.actions.results)) {
      candidates.push(...result.actions.results);
    }
  }

  const parsed = [];
  for (const c of candidates) {
    try {
      if (c && typeof c === 'object' && c.type === 'string' && typeof c.value === 'string') {
        const obj = JSON.parse(c.value);
        if (obj && obj.step) parsed.push(obj);
      } else if (typeof c === 'string') {
        let obj = JSON.parse(c);
        if (typeof obj === 'string') obj = JSON.parse(obj);
        if (obj && obj.step) parsed.push(obj);
      }
    } catch (_) {}
  }

  return parsed;
}

function findStepResult(results, stepName) {
  return results.find(r => r.step === stepName) || null;
}

// ─────────────────────────────────────────────────────
//  Main Orchestrator
// ─────────────────────────────────────────────────────

/**
 * Main premium activation orchestrator.
 *
 * Uses ONLY executeJavascript + wait. ZERO native Firecrawl clicks.
 *
 * 5-step flow:
 *   1. Fill login + submit                    → POST redirect
 *   2. Check login + force navigate to inbox   → page load
 *   3. Find Premium PM + navigate to PM view   → page load
 *   4. Find donate.php + navigate              → page load
 *   5. Check result + submit confirm form
 */
async function activatePremiumTrial({ username, password, onStep }) {
  const steps = {};
  // emit: sends to both server log AND SSE stream
  const emit = (stage, msg) => {
    logStep('PREMIUM', msg);
    if (typeof onStep === 'function') {
      try { onStep(stage, msg); } catch (_) {}
    }
  };
  // log: server log only (no SSE noise)
  const log = (msg) => logStep('PREMIUM', msg);

  try {
    emit('PREMIUM', `Activating Premium for: ${username}`);

    const client = getClient();

    const fillScript = buildFillAndSubmitLoginScript(username, password);
    const navInboxScript = buildNavigateToInboxScript();
    const findPmScript = buildFindPmAndNavigateScript();
    const findActivationScript = buildFindActivationAndNavigateScript();
    const checkResultScript = buildCheckResultScript();

    emit('LOGIN', `Logging in to Mobilism as ${username}...`);

    const result = await client.scrape(LOGIN_URL, {
      formats: ['html'],
      waitFor: 5000,
      timeout: 120000,
      actions: [
        // Step 1: CF bypass wait
        { type: 'wait', milliseconds: 3000 },

        // Step 2: Fill login + submit
        { type: 'executeJavascript', script: fillScript },
        { type: 'wait', milliseconds: 5000 },

        // Step 3: Check login + force navigate to inbox
        { type: 'executeJavascript', script: navInboxScript },
        { type: 'wait', milliseconds: 8000 },

        // Step 4: Find Premium PM + navigate to PM view
        { type: 'executeJavascript', script: findPmScript },
        { type: 'wait', milliseconds: 8000 },

        // Step 5: Find donate.php + navigate to activation
        { type: 'executeJavascript', script: findActivationScript },
        { type: 'wait', milliseconds: 8000 },

        // Step 6: Check result + submit confirm
        { type: 'executeJavascript', script: checkResultScript },
        { type: 'wait', milliseconds: 3000 },
      ],
    });

    const jsResults = parseAllJsResults(result);

    // Log step details to server only (not SSE)
    for (const r of jsResults) {
      steps[r.step] = r;
      log(`Step "${r.step}": ${r.status}${r.error ? ' -- ' + r.error : ''}`);
    }

    // ── Check: login form ──
    const fillLogin = findStepResult(jsResults, 'fill_login');
    if (fillLogin?.status === 'no_form') {
      emit('ERROR', `Login form not found: ${fillLogin.preview?.substring(0, 200)}`);
      return {
        success: false,
        message: 'Login page did not load (Cloudflare block). Try again later.',
        steps,
      };
    }

    // ── Check: login status ──
    const navInbox = findStepResult(jsResults, 'navigate_inbox');
    if (navInbox?.status === 'login_error') {
      emit('ERROR', `Login error: ${navInbox.error}`);
      return {
        success: false,
        message: `Login failed: ${navInbox.error}`,
        steps,
      };
    }
    if (navInbox?.status === 'not_logged_in') {
      emit('ERROR', `Not logged in. URL: ${navInbox.url}`);
      return {
        success: false,
        message: 'Login failed: session was not created after form submission',
        steps,
      };
    }

    // ── Check: PM found ──
    const findPm = findStepResult(jsResults, 'find_pm');
    if (findPm?.status === 'not_found') {
      emit('ERROR', 'Premium PM not found in inbox');
      logger.warn(`Inbox links: ${JSON.stringify(findPm.links?.slice(0, 10))}`);
      return {
        success: false,
        message: 'Could not find Premium message in inbox',
        steps,
      };
    }

    // ── Check: activation link ──
    const findActivation = findStepResult(jsResults, 'find_activation');
    if (findActivation?.status === 'not_found') {
      emit('ERROR', 'Activation link (donate.php) not found in PM');
      return {
        success: false,
        message: 'Could not find premium activation link (donate.php) in the PM',
        steps,
      };
    }

    // ── Check: final result ──
    const checkResult = findStepResult(jsResults, 'check_result');

    if (checkResult?.status === 'activated') {
      emit('ACTIVATED', `✓ Activated for: ${username} (${(checkResult.matched || []).join(', ')})`);
      return {
        success: true,
        message: 'Premium trial activated successfully!',
        steps,
      };
    }

    if (checkResult?.status === 'confirm_submitted') {
      emit('ACTIVATED', `✓ Confirmation form submitted for: ${username}`);
      return {
        success: true,
        message: 'Premium confirmation submitted — trial should be activated.',
        steps,
      };
    }

    // Premium-related content without errors = likely activated
    if (checkResult?.matched?.includes('premium') &&
        (!checkResult.errors || checkResult.errors.length === 0)) {
      emit('ACTIVATED', `Premium page loaded for ${username} -- may be activated`);
      return {
        success: true,
        message: 'Premium page loaded — trial may be activated.',
        steps,
      };
    }

    // Unclear
    emit('ERROR', `Activation result unclear for: ${username}`);
    logger.warn(`Result: ${JSON.stringify(checkResult)}`);

    return {
      success: false,
      message: `Activation unclear. ${checkResult?.preview?.substring(0, 200) || 'No result data'}`,
      steps,
    };

  } catch (err) {
    logger.error(`Premium activation error: ${err.message}`);
    if (typeof onStep === 'function') {
      try { onStep('ERROR', `Premium activation error: ${err.message}`); } catch (_) {}
    }
    return {
      success: false,
      message: `Premium activation error: ${err.message}`,
      steps,
    };
  }
}

module.exports = { activatePremiumTrial };
