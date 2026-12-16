/**
 * @module routes/payment
 * @description Payment routes for PayOS QR bank transfer integration.
 *
 * POST /api/payment/create-order   [authRequired] — Create a PayOS payment link
 * GET  /api/payment/order/:code    [authRequired] — Check payment status
 * POST /api/payment/webhook                       — PayOS callback (verify signature)
 * GET  /api/payment/packages                      — List available packages
 * GET  /api/payment/history        [authRequired] — User's payment history
 */

const express = require('express');
const crypto = require('crypto');
const router = express.Router();

const { authRequired } = require('../auth/middleware');
const { getDb } = require('../db/database');
const { logStep, logger } = require('../utils/logger');

// PayOS SDK — graceful fallback if not configured
let PayOS = null;
let payos = null;
try {
  PayOS = require('@payos/node');
  const clientId = process.env.PAYOS_CLIENT_ID;
  const apiKey = process.env.PAYOS_API_KEY;
  const checksumKey = process.env.PAYOS_CHECKSUM_KEY;

  if (clientId && apiKey && checksumKey) {
    payos = new PayOS(clientId, apiKey, checksumKey);
    logStep('PAYMENT', '✓ PayOS initialized');
  } else {
    logStep('PAYMENT', 'PayOS not configured, payment features disabled');
  }
} catch (err) {
  logStep('PAYMENT', `⚠️ PayOS SDK unavailable: ${err.message}`);
}

// ─── Package definitions ─────────────────────────────
function getPackages(db) {
  const creditsPerLink = parseInt(db.prepare("SELECT value FROM settings WHERE key = 'credits_per_link'").get()?.value || '1');
  const creditRate = parseInt(db.prepare("SELECT value FROM settings WHERE key = 'credits_price'").get()?.value || '1000');
  const vipPrice = parseInt(db.prepare("SELECT value FROM settings WHERE key = 'vip_price'").get()?.value || '59000');
  const proPrice = parseInt(db.prepare("SELECT value FROM settings WHERE key = 'pro_price'").get()?.value || '129000');

  return {
    credits: [
      { id: 'credits_5', type: 'credits', credits: 5, amount: 5 * creditRate, label: '5 GB', description: '5 GB dung lượng tải' },
      { id: 'credits_15', type: 'credits', credits: 15, amount: 15 * creditRate, label: '15 GB', description: '15 GB dung lượng tải' },
      { id: 'credits_30', type: 'credits', credits: 30, amount: 30 * creditRate, label: '30 GB', description: '30 GB dung lượng tải' },
      { id: 'credits_50', type: 'credits', credits: 50, amount: 50 * creditRate, label: '50 GB', description: '50 GB dung lượng tải' },
    ],
    subscriptions: [
      {
        id: 'vip_monthly', type: 'vip', amount: vipPrice, label: 'VIP Monthly',
        description: '20 GB/day, Unlimited links, 8 MB/s, Cloud Download 15GB',
        features: ['20 GB bandwidth/day', 'Unlimited links', '8 MB/s speed', 'Cloud Download 15GB', '5 concurrent downloads', 'Full history'],
      },
      {
        id: 'pro_monthly', type: 'pro', amount: proPrice, label: 'Pro Monthly',
        description: '50 GB/day, Unlimited links, Max speed, All features',
        features: ['50 GB bandwidth/day', 'Unlimited links', 'Max speed', 'Cloud Download 30GB', 'Unlimited concurrent downloads', 'Full history', 'Priority support'],
      },
    ],
    meta: { credits_price: creditRate },
  };
}

// ================================================================
// GET /api/payment/packages
// ================================================================
router.get('/packages', (req, res) => {
  const db = getDb();
  return res.json(getPackages(db));
});

// ================================================================
// GET /api/payment/pricing — Public pricing settings for landing page
// Drives dynamic prices/limits in pricing cards (B8)
// ================================================================
router.get('/pricing', (req, res) => {
  try {
    const db = getDb();
    const get = (key, fallback) => {
      const v = db.prepare("SELECT value FROM settings WHERE key = ?").get(key)?.value;
      return v != null ? parseInt(v, 10) : fallback;
    };
    const fmtBW = (b) => {
      if (b >= 1073741824) {
        const gb = b / 1073741824;
        return (gb % 1 === 0 ? gb.toFixed(0) : gb.toFixed(1).replace(/\.0$/, '')) + ' GB';
      }
      if (b >= 1048576) return Math.round(b / 1048576) + ' MB';
      return b + ' B';
    };
    const fmtVND = (n) => n.toLocaleString('vi-VN') + '\u20AB';

    const guestBW = get('guest_bandwidth', 524288000);
    const freeBW  = get('free_bandwidth', 1610612736);
    const vipBW   = get('vip_bandwidth', 21474836480);
    const proBW   = get('pro_bandwidth', 53687091200);
    const creditsPrice = get('credits_price', 1000);
    const vipPrice = get('vip_price', 59000);
    const proPrice = get('pro_price', 129000);

    return res.json({
      guest: {
        links: get('guest_daily_limit', 2),
        bandwidth: fmtBW(guestBW),
      },
      free: {
        links: get('free_daily_limit', 5),
        bandwidth: fmtBW(freeBW),
      },
      credits: {
        price_per_gb: fmtVND(creditsPrice),
      },
      vip: {
        price: fmtVND(vipPrice),
        bandwidth: fmtBW(vipBW),
      },
      pro: {
        price: fmtVND(proPrice),
        bandwidth: fmtBW(proBW),
      },
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load pricing' });
  }
});

// ================================================================
// POST /api/payment/create-order
// ================================================================
router.post('/create-order', authRequired, async (req, res) => {
  if (!payos) {
    return res.status(503).json({ error: 'Payment system not configured' });
  }

  const db = getDb();
  const { package_id } = req.body;

  if (!package_id) {
    return res.status(400).json({ error: 'package_id is required' });
  }

  // Look up package
  const packages = getPackages(db);
  const allPackages = [...packages.credits, ...packages.subscriptions];
  const pkg = allPackages.find(p => p.id === package_id);

  if (!pkg) {
    return res.status(400).json({ error: 'Invalid package_id' });
  }

  // Check for pending orders (prevent duplicate)
  const pendingOrder = db.prepare(`
    SELECT id, order_code, checkout_url FROM payment_orders
    WHERE user_id = ? AND status = 'pending' AND type = ?
    AND created_at > datetime('now', '-15 minutes')
  `).get(req.user.id, pkg.type);

  if (pendingOrder && pendingOrder.checkout_url) {
    return res.json({
      order_code: pendingOrder.order_code,
      checkout_url: pendingOrder.checkout_url,
      existing: true,
    });
  }

  try {
    // Generate unique order code (timestamp-based + random to prevent collisions)
    // PayOS requires a positive integer that fits in a safe JS number
    let orderCode;
    let attempts = 0;
    do {
      orderCode = (Date.now() % 100000000) * 10 + Math.floor(Math.random() * 10);
      attempts++;
    } while (
      attempts < 5 &&
      db.prepare('SELECT id FROM payment_orders WHERE order_code = ?').get(String(orderCode))
    );

    const orderDescription = pkg.type === 'credits'
      ? `RapidDL: ${pkg.credits} Credits`
      : `RapidDL: ${pkg.label}`;

    const paymentData = {
      orderCode,
      amount: pkg.amount,
      description: orderDescription.substring(0, 25), // PayOS max 25 chars
      returnUrl: `${req.protocol}://${req.get('host')}/myaccount#billing`,
      cancelUrl: `${req.protocol}://${req.get('host')}/myaccount#billing`,
    };

    const payosResponse = await payos.createPaymentLink(paymentData);

    // Store order in DB
    db.prepare(`
      INSERT INTO payment_orders (order_code, user_id, type, credits, amount, status, payos_id, checkout_url, qr_code)
      VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)
    `).run(
      String(orderCode),
      req.user.id,
      pkg.type,
      pkg.credits || 0,
      pkg.amount,
      payosResponse.paymentLinkId || null,
      payosResponse.checkoutUrl || null,
      payosResponse.qrCode || null
    );

    logStep('PAYMENT', `Order created: #${orderCode} (${pkg.label}, ${pkg.amount}đ) for user #${req.user.id}`);

    return res.json({
      order_code: String(orderCode),
      checkout_url: payosResponse.checkoutUrl,
      qr_code: payosResponse.qrCode,
      amount: pkg.amount,
      type: pkg.type,
      credits: pkg.credits || 0,
      expires_in: 900, // 15 minutes
    });
  } catch (err) {
    logger.error(`PayOS create order error: ${err.message}`);
    return res.status(500).json({ error: 'Failed to create payment order' });
  }
});

// ================================================================
// GET /api/payment/order/:code  — Check payment status
// ================================================================
router.get('/order/:code', authRequired, async (req, res) => {
  const db = getDb();
  const orderCode = req.params.code;

  const order = db.prepare(`
    SELECT id, order_code, user_id, type, credits, amount, status, checkout_url, qr_code, paid_at, created_at
    FROM payment_orders WHERE order_code = ?
  `).get(orderCode);

  if (!order) {
    return res.status(404).json({ error: 'Order not found' });
  }

  // Only owner or admin can view
  if (order.user_id !== req.user.id && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Access denied' });
  }

  // If still pending, check with PayOS
  if (order.status === 'pending' && payos) {
    try {
      const payosOrder = await payos.getPaymentLinkInformation(parseInt(orderCode));

      if (payosOrder.status === 'PAID') {
        // Process payment
        processPayment(db, order);
        order.status = 'paid';
        order.paid_at = new Date().toISOString();
      } else if (payosOrder.status === 'CANCELLED' || payosOrder.status === 'EXPIRED') {
        db.prepare("UPDATE payment_orders SET status = 'expired' WHERE order_code = ?").run(orderCode);
        order.status = 'expired';
      }
    } catch (err) {
      logger.warn(`PayOS status check error: ${err.message}`);
    }
  }

  return res.json({ order });
});

// ================================================================
// POST /api/payment/webhook — PayOS callback
// ================================================================
router.post('/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  const db = getDb();

  try {
    // Parse body
    let webhookData;
    if (Buffer.isBuffer(req.body)) {
      webhookData = JSON.parse(req.body.toString());
    } else {
      webhookData = req.body;
    }

    const { code, data, signature } = webhookData;

    // Verify signature — ALWAYS required. Without checksumKey, anyone can POST
    // a fake "paid" webhook and grant themselves credits / VIP / PRO.
    const checksumKey = process.env.PAYOS_CHECKSUM_KEY;
    if (!checksumKey) {
      logStep('PAYMENT', `⚠️ Webhook rejected: PAYOS_CHECKSUM_KEY not configured`);
      return res.status(503).json({ error: 'Webhook signature verification not configured' });
    }
    if (!signature) {
      logStep('PAYMENT', `⚠️ Webhook rejected: missing signature`);
      return res.status(400).json({ error: 'Signature required' });
    }

    const sortedData = sortObjectKeys(data || {});
    const dataStr = Object.entries(sortedData)
      .map(([k, v]) => `${k}=${v}`)
      .join('&');
    const expectedSig = crypto
      .createHmac('sha256', checksumKey)
      .update(dataStr)
      .digest('hex');

    if (signature !== expectedSig) {
      logStep('PAYMENT', `⚠️ Webhook signature mismatch`);
      return res.status(400).json({ error: 'Invalid signature' });
    }

    // code "00" = success
    if (code === '00' && data) {
      const orderCode = String(data.orderCode);

      const order = db.prepare(`
        SELECT id, order_code, user_id, type, credits, amount, status
        FROM payment_orders WHERE order_code = ?
      `).get(orderCode);

      if (!order) {
        logStep('PAYMENT', `⚠️ Webhook for unknown order: ${orderCode}`);
        return res.json({ success: true }); // Still return 200 to PayOS
      }

      if (order.status === 'paid') {
        // Already processed — idempotent
        return res.json({ success: true });
      }

      // Process the payment
      processPayment(db, order);
      logStep('PAYMENT', `✓ Webhook processed: order #${orderCode}`);
    }

    return res.json({ success: true });
  } catch (err) {
    logger.error(`Webhook error: ${err.message}`);
    return res.status(500).json({ error: 'Webhook processing failed' });
  }
});

/**
 * Process a successful payment: add credits or activate subscription.
 * @param {import('better-sqlite3').Database} db
 * @param {Object} order - payment_orders row
 */
function processPayment(db, order) {
  const txn = db.transaction(() => {
    // Mark as paid
    db.prepare("UPDATE payment_orders SET status = 'paid', paid_at = datetime('now') WHERE order_code = ?")
      .run(order.order_code);

    if (order.type === 'credits') {
      // ─── Add credits ───
      db.prepare('INSERT OR IGNORE INTO credits (user_id, balance) VALUES (?, 0)').run(order.user_id);

      const current = db.prepare('SELECT balance FROM credits WHERE user_id = ?').get(order.user_id);
      const newBalance = (current?.balance || 0) + order.credits;

      db.prepare("UPDATE credits SET balance = ?, updated_at = datetime('now') WHERE user_id = ?")
        .run(newBalance, order.user_id);

      // Log transaction
      db.prepare(`
        INSERT INTO credit_transactions (user_id, amount, type, ref_id, description, balance_after)
        VALUES (?, ?, 'topup', ?, ?, ?)
      `).run(order.user_id, order.credits, order.order_code, `Payment: ${order.amount}đ → ${order.credits} credits`, newBalance);

      // If user is 'free', upgrade to 'credits' role
      const user = db.prepare('SELECT role FROM users WHERE id = ?').get(order.user_id);
      if (user && user.role === 'free') {
        db.prepare(`
          UPDATE users SET role = 'credits', daily_limit = 0, bandwidth_limit = 0
          WHERE id = ?
        `).run(order.user_id);
      }

      logStep('PAYMENT', `✓ Credits added: +${order.credits} for user #${order.user_id} (balance: ${newBalance})`);

    } else if (order.type === 'vip' || order.type === 'pro') {
      // ─── Activate subscription ───
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000); // +30 days

      // Expire any existing active subscription
      db.prepare("UPDATE subscriptions SET status = 'expired' WHERE user_id = ? AND status = 'active'")
        .run(order.user_id);

      // Create new subscription
      db.prepare(`
        INSERT INTO subscriptions (user_id, plan, price, starts_at, expires_at, status, order_code)
        VALUES (?, ?, ?, datetime('now'), ?, 'active', ?)
      `).run(order.user_id, order.type, order.amount, expiresAt.toISOString(), order.order_code);

      // Upgrade user role
      const roleConfig = {
        vip: { daily_limit: 0, bandwidth_limit: 21474836480 },
        pro: { daily_limit: 0, bandwidth_limit: 53687091200 },
      };
      const config = roleConfig[order.type];

      db.prepare(`
        UPDATE users SET role = ?, daily_limit = ?, bandwidth_limit = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(order.type, config.daily_limit, config.bandwidth_limit, order.user_id);

      logStep('PAYMENT', `✓ Subscription activated: ${order.type} for user #${order.user_id} (expires: ${expiresAt.toISOString()})`);
    }
  });

  txn();
}

/**
 * Sort object keys alphabetically (for PayOS signature verification).
 */
function sortObjectKeys(obj) {
  return Object.keys(obj).sort().reduce((sorted, key) => {
    sorted[key] = obj[key];
    return sorted;
  }, {});
}

// ================================================================
// GET /api/payment/history  — User's payment history
// ================================================================
router.get('/history', authRequired, (req, res) => {
  const db = getDb();
  const limit = Math.min(100, parseInt(req.query.limit) || 50);

  const orders = db.prepare(`
    SELECT id, order_code, type, credits, amount, status, paid_at, created_at
    FROM payment_orders
    WHERE user_id = ?
    ORDER BY created_at DESC
    LIMIT ?
  `).all(req.user.id, limit);

  return res.json({ orders });
});

module.exports = router;
