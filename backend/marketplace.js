// backend/marketplace.js - SmartStock Marketplace (Buyer + Seller + Paystack TEST MODE)
const express = require('express');
const crypto = require('crypto');
const { normalizeE164Phone: defaultNormalizePhone } = require('./notifications');
const { recordActivity, assertCleanString, validateUploadUrlOrData } = require('./activity');
const { validateCloudinaryMediaUrl, queueOrDeleteCloudinaryAsset } = require('./uploads');
const {
  PAYSTACK_COUNTRIES,
  normalizeCurrencyCode,
  toSubunits,
  isPaystackCurrencySupported,
} = require('./currency');

const STORE_CATEGORIES = new Set([
  'Supermarket',
  'Pharmacy',
  'Fashion',
  'Gadgets',
  'Beauty',
  'Food',
  'Services',
  'Other',
]);

const DELIVERY_OPTIONS = new Set([
  'Pickup only',
  'I deliver',
  'Both',
  'Seller delivery',
  'Buyer-arranged pickup',
]);

const ALLOWED_SELLER_PAYMENT_METHODS = new Set([
  'Direct Bank Transfer',
  'Pay on Pickup',
  'Pay on Delivery',
]);

const ALLOWED_FULFILMENT_OPTIONS = new Set([
  'Pickup only',
  'Seller delivery',
  'Buyer-arranged pickup',
]);

const ALLOWED_REPORT_CATEGORIES = new Set([
  'fraud',
  'fake_payment_proof',
  'item_not_received',
  'wrong_item',
  'damaged_item',
  'abusive',
  'other',
]);

const ALLOWED_ADMIN_REPORT_STATES = new Set([
  'Open',
  'Under Review',
  'Resolved',
  'Dismissed',
  'Action Taken',
]);

const ORDER_TRANSITIONS = {
  AWAITING_PAYMENT: ['PAYMENT_SUBMITTED', 'CANCELLED'],
  PAYMENT_SUBMITTED: ['PAID', 'PAYMENT_REJECTED', 'DISPUTED'],
  PAYMENT_REJECTED: ['PAYMENT_SUBMITTED', 'CANCELLED'],
  PAID: ['PREPARING', 'DISPUTED', 'REFUNDED'],
  PREPARING: ['READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'DISPATCHED', 'DISPUTED'],
  READY_FOR_PICKUP: ['DISPUTED'], // Requires buyer delivery code or buyer Item Received
  OUT_FOR_DELIVERY: ['DISPUTED'], // Requires buyer delivery code or buyer Item Received
  DISPATCHED: ['DISPUTED'], // Requires buyer delivery code or buyer Item Received
  DELIVERED: ['COMPLETED', 'DISPUTED'],
  DISPUTED: ['COMPLETED', 'REFUNDED'],
};

const ORDER_EXPIRY_MS = 30 * 60 * 1000; // 30 minutes
const MAX_DELIVERY_CODE_ATTEMPTS = 5;

function getDeliveryCodeSecret() {
  return String(
    process.env.DELIVERY_CODE_SECRET ||
    process.env.PAYSTACK_SECRET_KEY ||
    'smartstock-marketplace-delivery-secret'
  );
}

function deriveDeliveryCode(orderId, nonce, version = 1) {
  const digest = crypto
    .createHmac('sha256', getDeliveryCodeSecret())
    .update(`${orderId}:${nonce}:${version}`)
    .digest();
  const num = digest.readUInt32BE(0) % 1000000;
  return String(num).padStart(6, '0');
}

function hashDeliveryCode(code, nonce) {
  return crypto
    .createHash('sha256')
    .update(`${String(code || '').trim()}:${String(nonce || '')}`)
    .digest('hex');
}

function sanitizeOrderForSeller(order) {
  if (!order) return null;
  const { deliveryCodeHash, deliveryCodeNonce, sellerBankDetails, ...rest } = order;
  const paidOrBeyond = new Set([
    'PAID',
    'PREPARING',
    'READY_FOR_PICKUP',
    'OUT_FOR_DELIVERY',
    'DISPATCHED',
    'DELIVERED',
    'COMPLETED',
    'DISPUTED',
    'REFUND_REQUIRED',
    'REFUNDED',
    'CHARGEBACK',
  ]);
  if (!paidOrBeyond.has(order.status)) {
    rest.buyerAddress = '';
    rest.buyerPhone = '';
    rest.buyerEmail = '';
  }
  return rest;
}

function decorateOrderForBuyer(order) {
  if (!order) return null;
  const { deliveryCodeHash, deliveryCodeNonce, ...rest } = order;
  const activeStatuses = new Set(['PAID', 'PREPARING', 'READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'DISPATCHED']);
  if (activeStatuses.has(order.status) && deliveryCodeNonce) {
    rest.deliveryCode = deriveDeliveryCode(order.id, deliveryCodeNonce, order.deliveryCodeVersion || 1);
  }
  return rest;
}

// Simple in-memory sliding-window rate limiter (per user & per IP; note: per-instance on serverless)
function createRateLimiter(maxRequests = 15, windowMs = 60 * 1000) {
  const buckets = new Map();
  return function checkLimit(key) {
    if (!key) return true;
    const now = Date.now();
    const list = (buckets.get(key) || []).filter((ts) => now - ts < windowMs);
    if (list.length >= maxRequests) {
      buckets.set(key, list);
      return false;
    }
    list.push(now);
    buckets.set(key, list);
    return true;
  };
}

async function writeAuditLog(db, entry) {
  try {
    await db.collection('marketplace_audit_logs').doc().set({
      actorUid: String(entry.actorUid || ''),
      orderId: String(entry.orderId || ''),
      action: String(entry.action || ''),
      oldStatus: entry.oldStatus || null,
      newStatus: entry.newStatus || null,
      note: entry.note ? String(entry.note).slice(0, 300) : '',
      timestamp: new Date().toISOString(),
    });
  } catch {
    // Non-fatal audit write
  }
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function getCommissionPercent() {
  const raw = process.env.MARKETPLACE_COMMISSION_PERCENT;
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 50 ? n : null;
}

function computeStockStatus(quantity, lowStockThreshold) {
  const qty = Number(quantity) || 0;
  if (qty <= 0) return 'Out of Stock';
  const threshold = Number(lowStockThreshold);
  if (Number.isFinite(threshold) && threshold > 0 && qty <= threshold) {
    return 'Low Stock';
  }
  return 'In Stock';
}

function safeDocSegment(raw) {
  return String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 100);
}

function isQrImageUri(uri) {
  const s = String(uri || '').trim().toLowerCase();
  if (!s) return false;
  return (
    s.includes('smartstock-qr') ||
    s.includes('qrcode') ||
    s.includes('qr-code') ||
    s.includes('qr_code') ||
    s.startsWith('data:image/svg')
  );
}

// Strict privacy sanitizer: never expose cost, profit, supplier, purchase history, private notes, exact quantity, or private owner/bank secrets
function sanitizePublicListingOutput(doc, { stripInternalIds = false } = {}) {
  if (!doc) return null;
  const {
    cost,
    profit,
    supplier,
    purchaseHistory,
    privateNotes,
    quantity,
    total_stock,
    safety_stock,
    org_id,
    ownerId,
    ...rest
  } = doc;
  const imageUrls = Array.isArray(rest.imageUrls) && rest.imageUrls.length > 0
    ? rest.imageUrls.filter(Boolean).slice(0, 6)
    : (rest.photoUrl ? [rest.photoUrl] : (rest.imageUrl ? [rest.imageUrl] : []));
  const cover = imageUrls[0] || rest.imageUrl || rest.photoUrl || null;
  const normalized = {
    ...rest,
    currency: normalizeCurrencyCode(rest.currency || 'NGN'),
    photoUrl: cover,
    imageUrl: cover,
    imageUrls,
  };
  if (!stripInternalIds) {
    return { ...normalized, org_id, ownerId };
  }
  return normalized;
}

function sanitizePublicStoreOutput(store) {
  if (!store) return null;
  const currency = normalizeCurrencyCode(store.currency || 'NGN');
  const paymentMethods = Array.isArray(store.paymentMethods) && store.paymentMethods.length > 0
    ? store.paymentMethods.filter((m) => ALLOWED_SELLER_PAYMENT_METHODS.has(m))
    : ['Direct Bank Transfer', 'Pay on Pickup'];
  const fulfilmentOptions = Array.isArray(store.fulfilmentOptions) && store.fulfilmentOptions.length > 0
    ? store.fulfilmentOptions.filter((f) => ALLOWED_FULFILMENT_OPTIONS.has(f))
    : [store.deliveryOption === 'I deliver' || store.deliveryOption === 'Both' ? 'Seller delivery' : 'Pickup only'];
  return {
    id: store.id,
    name: store.name,
    category: store.category,
    city: store.city,
    area: store.area,
    whatsapp: store.whatsapp,
    deliveryOption: store.deliveryOption,
    deliveryFee: Number(store.deliveryFee) || 0,
    hasDeliveryFeeSet: store.deliveryFee !== undefined && store.deliveryFee !== null && Number.isFinite(Number(store.deliveryFee)),
    freeDeliveryThreshold: store.freeDeliveryThreshold !== undefined && store.freeDeliveryThreshold !== null ? Number(store.freeDeliveryThreshold) : null,
    dispatchTime: String(store.dispatchTime || ''),
    returnPolicy: String(store.returnPolicy || ''),
    minimumOrder: store.minimumOrder !== undefined && store.minimumOrder !== null ? Number(store.minimumOrder) : null,
    paymentMethods,
    fulfilmentOptions,
    currency,
    settlementCurrency: normalizeCurrencyCode(store.settlementCurrency || currency),
    logoUrl: store.logoUrl || null,
    isSuspended: Boolean(store.isSuspended),
    accountRestricted: Boolean(store.accountRestricted),
    paymentSetupComplete: Boolean(store.paymentSetupComplete && (store.paystackSubaccountCode || store.payoutAccountNumber)),
    verifiedStore: Boolean(store.verifiedStore || (store.paymentSetupComplete && (store.paystackSubaccountCode || store.payoutAccountNumber))),
    completedOrders: Number(store.completedOrders) || 0,
    ratingAverage: Number(store.ratingAverage) || 0,
    ratingCount: Number(store.ratingCount) || 0,
    memberSince: store.createdAt || null,
    scamAlertConfirmed: Boolean(store.scamAlertConfirmed),
    scamAlertNote: store.scamAlertConfirmed ? String(store.scamAlertNote || 'Confirmed Fraud Alert') : '',
  };
}

function sanitizeStoreForOwner(store) {
  if (!store) return null;
  const { payoutAccountNumber, ...safe } = store;
  return safe;
}

async function isAdminUser(db, user) {
  if (!user) return false;
  if (user.isAdmin === true || user.admin === true) return true;
  const envAdmins = String(process.env.ADMIN_UIDS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (envAdmins.includes(user.uid)) return true;
  if (String(user.role || '').trim().toLowerCase() === 'superadmin') return true;
  try {
    if (db && user.uid) {
      const aSnap = await db.collection('admins').doc(user.uid).get();
      if (aSnap.exists && aSnap.data()?.active !== false) return true;
      const uSnap = await db.collection('users').doc(user.uid).get();
      if (uSnap.exists && (uSnap.data()?.isAdmin === true || String(uSnap.data()?.role || '').toLowerCase() === 'superadmin')) {
        return true;
      }
    }
  } catch {}
  return false;
}

function validateListingImageUrls(rawUrls, fallbackSingleUrl) {
  const inputList = Array.isArray(rawUrls)
    ? rawUrls
    : (fallbackSingleUrl ? [fallbackSingleUrl] : []);
  if (inputList.length > 6) {
    return { ok: false, code: 'VALIDATION_MAX_6_PHOTOS', error: 'Maximum 6 photos allowed per listing.' };
  }
  const cleanUrls = [];
  for (const u of inputList) {
    if (!u) continue;
    const chk = validateCloudinaryMediaUrl(u, { allowPdf: false });
    if (!chk.ok) return chk;
    if (chk.url) cleanUrls.push(chk.url);
  }
  return { ok: true, imageUrls: cleanUrls, coverUrl: cleanUrls[0] || null };
}

function sendErr(res, status, code, message) {
  return res.status(status).json({
    ok: false,
    success: false,
    code,
    error: message,
    message,
  });
}

function getStoreKeyForUser(user) {
  const org = String(user?.org_id || '').trim();
  if (org) return safeDocSegment(org);
  return safeDocSegment(user?.uid || '');
}

function canAccessStoreOrListing(user, doc) {
  if (!doc) return false;
  const userOrg = String(user?.org_id || '').trim().toUpperCase();
  const docOrg = String(doc.org_id || '').trim().toUpperCase();
  if (userOrg && docOrg) return userOrg === docOrg;
  return String(doc.ownerId || '') === String(user?.uid || '');
}

function isStoreOwner(user, store) {
  if (!user || !store) return false;
  if (store.ownerId && String(store.ownerId) === String(user.uid)) return true;
  if (!canAccessStoreOrListing(user, store)) return false;
  return String(user.role || '').trim().toLowerCase() === 'owner';
}

function isStoreOwnerOrAdmin(user, store) {
  if (isStoreOwner(user, store)) return true;
  if (!canAccessStoreOrListing(user, store)) return false;
  return String(user.role || '').trim().toLowerCase() === 'admin';
}

function createMarketplaceRouter({
  getDb,
  verifyUser,
  handleRouteError,
  normalizeE164Phone,
  buildHistoryEntry,
  paystackFetchImpl,
}) {
  const router = express.Router();
  const normalizePhone = typeof normalizeE164Phone === 'function' ? normalizeE164Phone : defaultNormalizePhone;
  const doFetch = (...args) => (typeof paystackFetchImpl === 'function' ? paystackFetchImpl(...args) : fetch(...args));
  const checkOrderRateLimit = createRateLimiter(15, 60 * 1000);
  const checkPaymentSetupRateLimit = createRateLimiter(10, 60 * 1000);
  const checkProofRateLimit = createRateLimiter(15, 60 * 1000);
  const checkReportRateLimit = createRateLimiter(10, 60 * 1000);

  async function callPaystack(method, path, body) {
    const secret = String(process.env.PAYSTACK_SECRET_KEY || '').trim();
    if (!secret) {
      const err = new Error('Online payment is not configured on the server yet.');
      err.code = 'PAYMENT_NOT_CONFIGURED';
      err.statusCode = 503;
      throw err;
    }
    const res = await doFetch(`https://api.paystack.co${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${secret}`,
        'Content-Type': 'application/json',
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.status === false) {
      const err = new Error(data?.message || `Paystack error (${res.status})`);
      err.code = 'PAYSTACK_ERROR';
      err.statusCode = res.status >= 400 && res.status < 500 ? 400 : 502;
      throw err;
    }
    return data;
  }

  // Finalize a verified Paystack payment atomically and idempotently
  async function finalizeVerifiedOrder(db, orderRef, paystackData, actorUid = 'system') {
    const now = new Date().toISOString();
    const psStatus = String(paystackData?.status || '').toLowerCase();
    const psRef = String(paystackData?.reference || '').trim();
    const psAmount = Number(paystackData?.amount);
    const psCurrency = String(paystackData?.currency || 'NGN').trim().toUpperCase();
    const psSubaccount = String(
      (typeof paystackData?.subaccount === 'string'
        ? paystackData.subaccount
        : paystackData?.subaccount?.subaccount_code) || ''
    ).trim();
    const psMeta = paystackData?.metadata && typeof paystackData.metadata === 'object' ? paystackData.metadata : null;

    const txResult = await db.runTransaction(async (t) => {
      const orderSnap = await t.get(orderRef);
      if (!orderSnap.exists) {
        const err = new Error('Order not found.');
        err.code = 'ORDER_NOT_FOUND';
        err.statusCode = 404;
        throw err;
      }
      const order = { id: orderSnap.id, ...orderSnap.data() };

      // Idempotency: duplicate webhook or duplicate verify never deducts stock twice
      if (order.status === 'PAID' || order.stockDeducted === true) {
        return { deduped: true, verified: true, order };
      }

      if (psStatus !== 'success') {
        const isExpired = order.expiresAt && Date.now() > Date.parse(order.expiresAt);
        const failStatus = isExpired ? 'PAYMENT_EXPIRED' : 'PAYMENT_FAILED';
        t.set(orderRef, { status: failStatus, updatedAt: now }, { merge: true });
        return { deduped: false, verified: false, reason: isExpired ? 'PAYMENT_EXPIRED' : 'PAYMENT_NOT_SUCCESS', order: { ...order, status: failStatus }, oldStatus: order.status };
      }
      if (!psRef || psRef !== order.reference) {
        return { deduped: false, verified: false, reason: 'REFERENCE_MISMATCH', order };
      }
      const orderCurrency = normalizeCurrencyCode(order.currency || 'NGN');
      if (psCurrency !== orderCurrency) {
        t.set(orderRef, { status: 'PAYMENT_MISMATCH', paymentError: 'CURRENCY_MISMATCH', updatedAt: now }, { merge: true });
        return { deduped: false, verified: false, reason: 'CURRENCY_MISMATCH', order: { ...order, status: 'PAYMENT_MISMATCH' }, oldStatus: order.status, isMismatch: true };
      }
      if (psMeta) {
        if (psMeta.orderId && String(psMeta.orderId) !== order.id) {
          return { deduped: false, verified: false, reason: 'METADATA_ORDER_MISMATCH', order, isMismatch: true };
        }
        if (psMeta.buyerId && String(psMeta.buyerId) !== order.buyerId) {
          return { deduped: false, verified: false, reason: 'METADATA_BUYER_MISMATCH', order, isMismatch: true };
        }
        if (psMeta.storeId && String(psMeta.storeId) !== order.storeId) {
          return { deduped: false, verified: false, reason: 'METADATA_STORE_MISMATCH', order, isMismatch: true };
        }
      }
      const expectedSubunits = Number(order.amountSubunits ?? order.amountKobo);
      if (!Number.isFinite(psAmount) || psAmount !== expectedSubunits) {
        console.warn(`[Marketplace Payment Alert] PAYMENT_MISMATCH order=${order.id} expected=${order.amountKobo} got=${psAmount}`);
        t.set(orderRef, { status: 'PAYMENT_MISMATCH', paymentError: 'AMOUNT_MISMATCH', paidAmountKobo: Number.isFinite(psAmount) ? psAmount : 0, updatedAt: now }, { merge: true });
        return { deduped: false, verified: false, reason: 'AMOUNT_MISMATCH', order: { ...order, status: 'PAYMENT_MISMATCH' }, oldStatus: order.status, isMismatch: true };
      }
      if (psSubaccount && order.paystackSubaccountCode && psSubaccount !== order.paystackSubaccountCode) {
        return { deduped: false, verified: false, reason: 'SUBACCOUNT_MISMATCH', order, isMismatch: true };
      }

      // Read all inventory & product docs before any writes
      const invReads = [];
      const orgId = String(order.sellerOrgId || '').trim();
      const cleanBranch = String(order.branch || 'Main Warehouse').replace(/\s+/g, '_');

      for (const it of Array.isArray(order.items) ? order.items : []) {
        if (!it.inventoryItemId || !orgId) continue;
        const sku = String(it.inventoryItemId).trim().toUpperCase();
        const invRef = db.collection('inventory').doc(`${orgId}_${sku}_${cleanBranch}`);
        const invSnap = await t.get(invRef);
        const prodQuery = await db.collection('products').where('org_id', '==', orgId).where('sku', '==', sku).limit(1).get();
        const prodRef = prodQuery.empty ? null : prodQuery.docs[0].ref;
        const prodSnap = prodRef ? await t.get(prodRef) : null;
        invReads.push({ item: it, sku, invRef, invSnap, prodRef, prodSnap });
      }

      for (const r of invReads) {
        const qty = Number(r.item.quantity) || 0;
        if (r.invSnap.exists) {
          const curQty = Number(r.invSnap.data().quantity) || 0;
          const nextQty = Math.max(0, curQty - qty);
          t.update(r.invRef, { quantity: nextQty, updated_at: now });
          // Keep listing stockStatus in sync if inventory listing exists
          const listingRef = db.collection('listings').doc(`inv_${safeDocSegment(order.storeId)}_${safeDocSegment(r.sku)}`);
          t.set(listingRef, { stockStatus: computeStockStatus(nextQty, 5), updatedAt: now }, { merge: true });
        }
        if (r.prodRef && r.prodSnap && r.prodSnap.exists) {
          const curSales = Number(r.prodSnap.data().sales_count) || 0;
          t.update(r.prodRef, { sales_count: curSales + qty, last_sold_date: now, updated_at: now });
        }
        if (typeof buildHistoryEntry === 'function') {
          const histRef = db.collection('product_history').doc();
          t.set(histRef, buildHistoryEntry({ uid: order.buyerId, email: order.buyerEmail, profile: { fullName: order.buyerName } }, {
            org_id: orgId,
            action: 'SOLD',
            productName: r.item.title,
            sku: r.sku,
            quantity: qty,
            branch: order.branch || 'Main Warehouse',
            approved_by_name: 'Marketplace Checkout',
            created_at: now,
            details: `Marketplace Order ${order.reference}: Sold ${qty} x ${r.item.title}.`,
          }));
        }
      }

      const deliveryCodeNonce = crypto.randomBytes(16).toString('hex');
      const deliveryCodeVersion = 1;
      const plainDeliveryCode = deriveDeliveryCode(order.id, deliveryCodeNonce, deliveryCodeVersion);
      const deliveryCodeHash = hashDeliveryCode(plainDeliveryCode, deliveryCodeNonce);

      const paidOrder = {
        ...order,
        status: 'PAID',
        stockDeducted: true,
        deliveryCodeNonce,
        deliveryCodeVersion,
        deliveryCodeHash,
        deliveryCodeAttempts: 0,
        deliveryCodeLocked: false,
        paidAt: now,
        updatedAt: now,
      };
      t.set(orderRef, {
        status: 'PAID',
        stockDeducted: true,
        deliveryCodeNonce,
        deliveryCodeVersion,
        deliveryCodeHash,
        deliveryCodeAttempts: 0,
        deliveryCodeLocked: false,
        paidAt: now,
        updatedAt: now,
      }, { merge: true });

      if (orgId) {
        t.set(db.collection('activity_logs').doc(), {
          org_id: orgId,
          action: `Marketplace Sale ${order.reference}: ${order.total}`,
          timestamp: now,
          uid: order.sellerId || '',
        });
      }

      return { deduped: false, verified: true, order: paidOrder, oldStatus: order.status };
    });

    if (!txResult.deduped) {
      if (txResult.verified) {
        await writeAuditLog(db, {
          actorUid,
          orderId: txResult.order.id,
          action: 'payment_verified',
          oldStatus: txResult.oldStatus,
          newStatus: 'PAID',
          note: `ref=${txResult.order.reference}`,
        });
        await recordActivity(db, { uid: actorUid, org_id: txResult.order.sellerOrgId || '' }, {
          orgId: txResult.order.sellerOrgId || txResult.order.storeId || '',
          buyerUid: txResult.order.buyerId,
          sellerUid: txResult.order.sellerId,
          module: 'Orders',
          action: 'PAYMENT_VERIFIED',
          entityType: 'order',
          entityId: txResult.order.id,
          entityTitle: txResult.order.reference,
          summary: `Payment verified for order ${txResult.order.reference} (${txResult.order.total})`,
          changes: [{ field: 'status', oldValue: txResult.oldStatus, newValue: 'PAID' }],
          visibility: 'org',
        });
      } else if (txResult.isMismatch) {
        await writeAuditLog(db, {
          actorUid,
          orderId: txResult.order.id,
          action: 'payment_mismatch',
          oldStatus: txResult.oldStatus || txResult.order.status,
          newStatus: txResult.order.status,
          note: txResult.reason,
        });
      }
    }
    return txResult;
  }

  // ==================== BUYER SHOP / DISCOVER ====================
  async function handleShopListings(req, res) {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const b = req.method === 'GET' ? (req.query || {}) : (req.body || {});
      const search = String(b.search || '').trim().toLowerCase();
      const category = String(b.category || '').trim();
      const city = String(b.city || '').trim().toLowerCase();
      const area = String(b.area || '').trim().toLowerCase();
      const storeIdFilter = String(b.storeId || '').trim();

      const [listSnap, storeSnap] = await Promise.all([
        db.collection('listings').where('isPublished', '==', true).limit(400).get(),
        db.collection('stores').limit(300).get(),
      ]);

      const storeMap = new Map();
      for (const s of storeSnap.docs) {
        const sData = { id: s.id, ...s.data() };
        storeMap.set(s.id, sanitizePublicStoreOutput(sData));
      }

      let listings = listSnap.docs
        .map((d) => sanitizePublicListingOutput({ id: d.id, ...d.data() }, { stripInternalIds: true }))
        .filter((l) => l && l.isPublished === true)
        .filter((l) => {
          const st = storeMap.get(l.storeId);
          return !st || st.isSuspended !== true;
        })
        .map((l) => {
          const st = storeMap.get(l.storeId) || null;
          return {
            ...l,
            storeName: st?.name || 'SmartStock Store',
            storeWhatsapp: st?.whatsapp || '',
            storeDeliveryOption: st?.deliveryOption || 'Pickup only',
            storeDeliveryFee: st?.deliveryFee || 0,
            hasDeliveryFeeSet: Boolean(st?.hasDeliveryFeeSet),
            storeFreeDeliveryThreshold: st?.freeDeliveryThreshold ?? null,
            storeDispatchTime: st?.dispatchTime || '',
            storeReturnPolicy: st?.returnPolicy || '',
            storeMinimumOrder: st?.minimumOrder ?? null,
            storePaymentMethods: st?.paymentMethods || ['Direct Bank Transfer', 'Pay on Pickup'],
            storeFulfilmentOptions: st?.fulfilmentOptions || ['Pickup only'],
            storePaymentEnabled: Boolean(st?.paymentSetupComplete),
            storeVerified: Boolean(st?.verifiedStore),
            storeCompletedOrders: Number(st?.completedOrders) || 0,
            storeRatingAverage: Number(st?.ratingAverage) || 0,
            storeRatingCount: Number(st?.ratingCount) || 0,
            storeMemberSince: st?.memberSince || null,
            storeScamAlertConfirmed: Boolean(st?.scamAlertConfirmed),
            storeScamAlertNote: st?.scamAlertNote || '',
            storeLogoUrl: st?.logoUrl || null,
          };
        })
        .sort((a, b2) => String(b2.updatedAt || b2.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));

      if (storeIdFilter) {
        listings = listings.filter((l) => l.storeId === storeIdFilter);
      }
      if (category && category !== 'All') {
        listings = listings.filter((l) => String(l.category || '').toLowerCase() === category.toLowerCase());
      }
      if (city) {
        listings = listings.filter((l) => String(l.city || '').toLowerCase() === city);
      }
      if (area) {
        listings = listings.filter((l) => String(l.area || '').toLowerCase() === area);
      }
      if (search) {
        listings = listings.filter((l) =>
          [l.title, l.category, l.storeName, l.area, l.city]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
            .includes(search)
        );
      }

      return res.json({ ok: true, success: true, listings });
    } catch (e) {
      return handleRouteError(res, e, 'SHOP_LISTINGS_FAILED');
    }
  }

  router.post('/shop/listings', handleShopListings);
  router.get('/shop/listings', handleShopListings);

  // ==================== SELLER STORE & PAYMENT SETUP ====================
  router.post('/store/me', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const storeKey = getStoreKeyForUser(user);

      let storeSnap = await db.collection('stores').doc(storeKey).get();
      if (!storeSnap.exists && user.uid && storeKey !== safeDocSegment(user.uid)) {
        storeSnap = await db.collection('stores').doc(safeDocSegment(user.uid)).get();
      }
      if (!storeSnap.exists) {
        return res.json({ ok: true, success: true, store: null, listings: [] });
      }
      const store = sanitizeStoreForOwner({ id: storeSnap.id, ...storeSnap.data() });
      const listSnap = await db.collection('listings').where('storeId', '==', store.id).limit(300).get();
      const listings = listSnap.docs
        .map((d) => sanitizePublicListingOutput({ id: d.id, ...d.data() }))
        .sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
      return res.json({ ok: true, success: true, store, listings });
    } catch (e) {
      return handleRouteError(res, e, 'STORE_FETCH_FAILED');
    }
  });

  router.post('/store/save', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const b = req.body || {};

      const name = assertCleanString(b.name, 'Store name', { required: true, maxLen: 120 });
      const category = assertCleanString(b.category, 'Store category', { required: true, maxLen: 60 });
      const city = assertCleanString(b.city, 'City', { required: true, maxLen: 80 });
      const area = assertCleanString(b.area, 'Area', { required: true, maxLen: 80 });
      const rawWhatsapp = assertCleanString(b.whatsapp, 'WhatsApp number', { required: true, maxLen: 30 });
      const deliveryOption = assertCleanString(b.deliveryOption, 'Delivery option', { required: true, maxLen: 40 });
      const uploadCheck = b.logoUrl ? validateCloudinaryMediaUrl(b.logoUrl, { allowPdf: false }) : { ok: true, url: null };
      if (!uploadCheck.ok) return sendErr(res, 400, uploadCheck.code, uploadCheck.error);
      const rawLogo = uploadCheck.url;
      const logoPublicId = b.logoPublicId ? String(b.logoPublicId).trim().slice(0, 200) : null;
      const logoUrl = rawLogo && !isQrImageUri(rawLogo) ? rawLogo : null;
      const hasDeliveryFee = b.deliveryFee !== undefined && b.deliveryFee !== null && String(b.deliveryFee).trim() !== '';
      const deliveryFee = hasDeliveryFee ? round2(Math.max(0, Number(b.deliveryFee) || 0)) : undefined;

      if (!name) return sendErr(res, 400, 'VALIDATION_NAME_REQUIRED', 'Store name is required.');
      if (!STORE_CATEGORIES.has(category)) return sendErr(res, 400, 'VALIDATION_CATEGORY_INVALID', 'Store category is required.');
      if (!city) return sendErr(res, 400, 'VALIDATION_CITY_REQUIRED', 'City is required.');
      if (!area) return sendErr(res, 400, 'VALIDATION_AREA_REQUIRED', 'Area is required.');
      if (!rawWhatsapp) return sendErr(res, 400, 'VALIDATION_WHATSAPP_REQUIRED', 'WhatsApp number is required.');
      const normalizedWhatsapp = normalizePhone(rawWhatsapp);
      if (!normalizedWhatsapp) {
        return sendErr(res, 400, 'VALIDATION_WHATSAPP_INVALID', 'WhatsApp number is invalid. Enter e.g. 08068850871 or +2348068850871.');
      }
      if (!DELIVERY_OPTIONS.has(deliveryOption)) {
        return sendErr(res, 400, 'VALIDATION_DELIVERY_INVALID', 'Delivery option is required.');
      }

      const now = new Date().toISOString();
      const storeKey = getStoreKeyForUser(user);
      const storeRef = db.collection('stores').doc(storeKey);
      const store = await db.runTransaction(async (t) => {
        const snap = await t.get(storeRef);
        const existing = snap.exists ? (snap.data() || {}) : {};
        if (snap.exists && !isStoreOwnerOrAdmin(user, existing)) {
          const err = new Error('Only the store Owner or Admin can edit store settings.');
          err.statusCode = 403;
          err.code = 'OWNER_OR_ADMIN_REQUIRED';
          throw err;
        }
        if (!snap.exists) {
          const rLower = String(user.role || '').trim().toLowerCase();
          if (rLower && rLower !== 'owner' && rLower !== 'admin') {
            const err = new Error('Only the business Owner or Admin can create a store.');
            err.statusCode = 403;
            err.code = 'OWNER_OR_ADMIN_REQUIRED';
            throw err;
          }
        }
        const rawPaymentMethods = Array.isArray(b.paymentMethods)
          ? b.paymentMethods.map((x) => String(x || '').trim()).filter((x) => ALLOWED_SELLER_PAYMENT_METHODS.has(x))
          : (Array.isArray(existing.paymentMethods) ? existing.paymentMethods : ['Direct Bank Transfer', 'Pay on Pickup']);
        const rawFulfilment = Array.isArray(b.fulfilmentOptions)
          ? b.fulfilmentOptions.map((x) => String(x || '').trim()).filter((x) => ALLOWED_FULFILMENT_OPTIONS.has(x))
          : (Array.isArray(existing.fulfilmentOptions) ? existing.fulfilmentOptions : undefined);
        const freeDeliveryThreshold = b.freeDeliveryThreshold !== undefined && b.freeDeliveryThreshold !== null && String(b.freeDeliveryThreshold).trim() !== ''
          ? round2(Math.max(0, Number(b.freeDeliveryThreshold) || 0))
          : (b.freeDeliveryThreshold === null ? null : (existing.freeDeliveryThreshold ?? null));
        const minimumOrder = b.minimumOrder !== undefined && b.minimumOrder !== null && String(b.minimumOrder).trim() !== ''
          ? round2(Math.max(0, Number(b.minimumOrder) || 0))
          : (b.minimumOrder === null ? null : (existing.minimumOrder ?? null));
        const dispatchTime = b.dispatchTime !== undefined
          ? String(b.dispatchTime || '').trim().slice(0, 100)
          : String(existing.dispatchTime || '');
        const returnPolicy = b.returnPolicy !== undefined
          ? String(b.returnPolicy || '').trim().slice(0, 300)
          : String(existing.returnPolicy || '');

        const nextStore = {
          id: storeKey,
          ownerId: existing.ownerId || user.uid,
          ownerEmail: String(user.email || existing.ownerEmail || '').trim().toLowerCase(),
          updatedByUid: user.uid,
          org_id: user.org_id || '',
          isSuspended: Boolean(existing.isSuspended),
          name,
          category,
          city,
          area,
          whatsapp: normalizedWhatsapp,
          deliveryOption,
          currency: normalizeCurrencyCode(b.currency || existing.currency || 'NGN'),
          ...(deliveryFee !== undefined ? { deliveryFee } : (existing.deliveryFee !== undefined ? { deliveryFee: existing.deliveryFee } : {})),
          paymentMethods: rawPaymentMethods.length > 0 ? rawPaymentMethods : ['Direct Bank Transfer', 'Pay on Pickup'],
          ...(rawFulfilment ? { fulfilmentOptions: rawFulfilment } : {}),
          freeDeliveryThreshold,
          minimumOrder,
          dispatchTime,
          returnPolicy,
          logoUrl: rawLogo !== null ? logoUrl : (existing.logoUrl && !isQrImageUri(existing.logoUrl) ? existing.logoUrl : null),
          createdAt: existing.createdAt || now,
          updatedAt: now,
        };
        t.set(storeRef, nextStore, { merge: true });
        return nextStore;
      });

      await recordActivity(db, user, {
        orgId: store.org_id || store.id,
        module: 'Marketplace',
        action: store.createdAt === store.updatedAt ? 'STORE_CREATED' : 'STORE_EDITED',
        entityType: 'store',
        entityId: store.id,
        entityTitle: store.name,
        summary: `${store.createdAt === store.updatedAt ? 'Created' : 'Updated'} store "${store.name}"`,
        visibility: 'org',
      });

      return res.json({ ok: true, success: true, store: sanitizeStoreForOwner(store) });
    } catch (e) {
      if (e?.statusCode) return sendErr(res, e.statusCode, e.code || 'VALIDATION_ERROR', e.message);
      return handleRouteError(res, e, 'STORE_SAVE_FAILED');
    }
  });

  // Fetch banks from Paystack for supported settlement country/currency
  router.post('/banks', async (req, res) => {
    try {
      await verifyUser(req);
      const b = req.body || {};
      const curr = normalizeCurrencyCode(b.currency || b.settlementCurrency || 'NGN');
      const countryCfg = PAYSTACK_COUNTRIES[curr];
      const countryParam = String(b.country || countryCfg?.country || 'nigeria').trim().toLowerCase();
      const data = await callPaystack('GET', `/bank?country=${encodeURIComponent(countryParam)}`);
      const banks = (Array.isArray(data?.data) ? data.data : []).map((bk) => ({
        name: String(bk.name || ''),
        code: String(bk.code || ''),
        currency: String(bk.currency || curr),
      }));
      return res.json({ ok: true, success: true, banks });
    } catch (e) {
      if (e?.code === 'PAYMENT_NOT_CONFIGURED' || e?.code === 'PAYSTACK_ERROR') {
        return sendErr(res, e.statusCode || 400, e.code, e.message);
      }
      return handleRouteError(res, e, 'BANKS_FETCH_FAILED');
    }
  });

  // Seller Payment Setup: verify bank account via Paystack & create/update live subaccount
  router.post('/store/payment-setup', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      if (!checkPaymentSetupRateLimit(`uid:${user.uid}`)) {
        return sendErr(res, 429, 'RATE_LIMITED', 'Too many payment setup attempts. Please wait a minute and try again.');
      }
      const b = req.body || {};

      const storeKey = getStoreKeyForUser(user);
      const storeRef = db.collection('stores').doc(storeKey);
      const storeSnap = await storeRef.get();
      if (!storeSnap.exists) {
        return sendErr(res, 400, 'NO_STORE', 'Create your store first before setting up payment.');
      }
      const store = { id: storeSnap.id, ...storeSnap.data() };
      if (!canAccessStoreOrListing(user, store)) {
        return sendErr(res, 403, 'WRONG_ORG', 'Access denied.');
      }
      if (!isStoreOwner(user, store)) {
        return sendErr(res, 403, 'OWNER_ONLY_ACTION', 'Only the store Owner can configure or change payout details.');
      }

      const settlementCurrency = normalizeCurrencyCode(b.settlementCurrency || b.currency || store.currency || 'NGN');
      const settlementCountry = String(b.country || PAYSTACK_COUNTRIES[settlementCurrency]?.code || 'NG').trim().toUpperCase();
      const bankCode = String(b.bankCode || '').trim();
      const bankName = String(b.bankName || '').trim();
      const accountNumber = String(b.accountNumber || '').replace(/\s+/g, '');
      const accountNameInput = String(b.accountName || '').trim();
      const providerType = String(b.providerType || 'bank').trim().toLowerCase() === 'wallet' ? 'wallet' : 'bank';
      const wantsPaystackSubaccount = String(b.mode || '').trim().toLowerCase() !== 'direct'
        && Boolean(bankCode)
        && isPaystackCurrencySupported(settlementCurrency);

      if (!bankName || bankName.length < 2) return sendErr(res, 400, 'VALIDATION_BANK_REQUIRED', 'Enter or select a bank / wallet provider.');
      if (!/^\d{6,16}$/.test(accountNumber)) return sendErr(res, 400, 'VALIDATION_ACCOUNT_NUMBER_INVALID', 'Account number must be 6 to 16 digits.');

      let subaccountCode = String(store.paystackSubaccountCode || '').trim();
      let verifiedAccountName = accountNameInput;
      let commissionPercent = getCommissionPercent() ?? 0;
      let paymentNameMismatch = false;
      let payoutMode = 'direct_transfer';

      if (wantsPaystackSubaccount) {
        if (!isPaystackCurrencySupported(settlementCurrency)) {
          return sendErr(res, 400, 'UNSUPPORTED_PAYMENT_CURRENCY', `Online payout via Paystack is not supported for ${settlementCurrency} yet.`);
        }
        const cfgCommission = getCommissionPercent();
        if (cfgCommission === null) {
          return sendErr(res, 503, 'PAYMENT_NOT_CONFIGURED', 'MARKETPLACE_COMMISSION_PERCENT is not configured on the server.');
        }
        commissionPercent = cfgCommission;

        // 1. Verify bank account via Paystack bank resolve
        const resolved = await callPaystack(
          'GET',
          `/bank/resolve?account_number=${encodeURIComponent(accountNumber)}&bank_code=${encodeURIComponent(bankCode)}`
        );
        verifiedAccountName = String(resolved?.data?.account_name || accountNameInput || '').trim();
        if (!verifiedAccountName) {
          return sendErr(res, 400, 'BANK_RESOLVE_FAILED', 'Could not verify bank account name.');
        }

        // 2. LIVE PAYSTACK SUBACCOUNT CALL
        if (subaccountCode) {
          await callPaystack('PUT', `/subaccount/${encodeURIComponent(subaccountCode)}`, {
            business_name: store.name,
            settlement_bank: bankCode,
            account_number: accountNumber,
            percentage_charge: commissionPercent,
          });
        } else {
          const createdSub = await callPaystack('POST', '/subaccount', {
            business_name: store.name,
            settlement_bank: bankCode,
            account_number: accountNumber,
            percentage_charge: commissionPercent,
            ...(store.ownerEmail || user.email ? { primary_contact_email: store.ownerEmail || user.email } : {}),
          });
          subaccountCode = String(createdSub?.data?.subaccount_code || '').trim();
        }

        if (!subaccountCode) {
          return sendErr(res, 502, 'PAYSTACK_SUBACCOUNT_FAILED', 'Paystack did not return a subaccount code.');
        }

        const normalizeTokens = (s) =>
          String(s || '')
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, ' ')
            .split(/\s+/)
            .filter((t) => t.length >= 3);
        const acctTokens = new Set(normalizeTokens(verifiedAccountName));
        const refTokens = [
          ...normalizeTokens(store.name),
          ...normalizeTokens(user.profile?.fullName || ''),
        ];
        paymentNameMismatch = !refTokens.some((t) => acctTokens.has(t));
        payoutMode = 'paystack_and_direct';
      } else {
        if (!verifiedAccountName || verifiedAccountName.length < 2) {
          return sendErr(res, 400, 'VALIDATION_ACCOUNT_NAME_REQUIRED', 'Account name is required.');
        }
      }

      const now = new Date().toISOString();
      const paymentPatch = {
        ...(subaccountCode ? { paystackSubaccountCode: subaccountCode } : {}),
        settlementCurrency,
        settlementCountry,
        providerType,
        payoutMode,
        bankName,
        bankCode,
        payoutAccountNumber: accountNumber,
        accountLast4: accountNumber.slice(-4),
        accountName: verifiedAccountName,
        paymentSetupComplete: true,
        paymentNameMismatch,
        commissionPercent,
        updatedAt: now,
      };
      await storeRef.set(paymentPatch, { merge: true });
      await writeAuditLog(db, {
        actorUid: user.uid,
        orderId: store.id,
        action: 'payment_setup_updated',
        oldStatus: store.accountLast4 || 'none',
        newStatus: accountNumber.slice(-4),
        note: `${bankName} (${payoutMode})`,
      });

      await recordActivity(db, user, {
        orgId: store.org_id || store.id,
        module: 'Marketplace',
        action: 'PAYMENT_SETUP_UPDATED',
        entityType: 'store',
        entityId: store.id,
        entityTitle: store.name,
        summary: `Payment setup saved (${bankName} • ****${accountNumber.slice(-4)})`,
        visibility: 'org',
      });

      return res.json({
        ok: true,
        success: true,
        store: sanitizeStoreForOwner({ ...store, ...paymentPatch }),
      });
    } catch (e) {
      if (e?.code === 'PAYMENT_NOT_CONFIGURED' || e?.code === 'PAYSTACK_ERROR') {
        return sendErr(res, e.statusCode || 400, e.code, e.message);
      }
      return handleRouteError(res, e, 'PAYMENT_SETUP_FAILED');
    }
  });

  // Delete Seller Payment Setup
  router.post('/store/payment-delete', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const storeKey = getStoreKeyForUser(user);
      const storeRef = db.collection('stores').doc(storeKey);
      const storeSnap = await storeRef.get();
      if (!storeSnap.exists) return sendErr(res, 404, 'NO_STORE', 'Store not found.');
      const store = { id: storeSnap.id, ...storeSnap.data() };
      if (!canAccessStoreOrListing(user, store)) return sendErr(res, 403, 'WRONG_ORG', 'Access denied.');
      if (!isStoreOwner(user, store)) {
        return sendErr(res, 403, 'OWNER_ONLY_ACTION', 'Only the store Owner can remove payout details.');
      }

      const now = new Date().toISOString();
      const clearPatch = {
        bankName: '',
        bankCode: '',
        accountLast4: '',
        accountName: '',
        payoutAccountNumber: '',
        paystackSubaccountCode: '',
        payoutMode: '',
        paymentSetupComplete: false,
        updatedAt: now,
      };
      await storeRef.set(clearPatch, { merge: true });

      await recordActivity(db, user, {
        orgId: store.org_id || store.id,
        module: 'Marketplace',
        action: 'PAYMENT_SETUP_DELETED',
        entityType: 'store',
        entityId: store.id,
        entityTitle: store.name,
        summary: 'Removed seller payout account',
        visibility: 'org',
      });

      return res.json({
        ok: true,
        success: true,
        store: sanitizeStoreForOwner({ ...store, ...clearPatch }),
      });
    } catch (e) {
      return handleRouteError(res, e, 'PAYMENT_DELETE_FAILED');
    }
  });

  // ==================== LISTINGS MANAGEMENT ====================
  router.post('/listings/publish-inventory', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const b = req.body || {};

      const storeKey = getStoreKeyForUser(user);
      const storeSnap = await db.collection('stores').doc(storeKey).get();
      if (!storeSnap.exists) return sendErr(res, 400, 'NO_STORE', 'NO_STORE');
      const store = { id: storeSnap.id, ...storeSnap.data() };

      const inventoryItemId = String(b.inventoryItemId || '').trim();
      const title = String(b.title || '').trim();
      if (!inventoryItemId) return sendErr(res, 400, 'VALIDATION_INVENTORY_ID_REQUIRED', 'Inventory item ID is required.');
      if (!title) return sendErr(res, 400, 'VALIDATION_TITLE_REQUIRED', 'Product title is required.');

      const isPublished = Boolean(b.isPublished);
      const publicPrice = Number(b.publicPrice);
      if (isPublished && (!Number.isFinite(publicPrice) || publicPrice < 0)) {
        return sendErr(res, 400, 'VALIDATION_PRICE_INVALID', 'Valid public price is required.');
      }

      const category = String(b.category || store.category || 'Other').trim();
      const photoUrl = b.photoUrl ? String(b.photoUrl).trim() : null;
      const stockStatus = computeStockStatus(b.quantity, b.lowStockThreshold);

      const docId = `inv_${safeDocSegment(store.id)}_${safeDocSegment(inventoryItemId)}`;
      const listingRef = db.collection('listings').doc(docId);
      const now = new Date().toISOString();

      const listing = await db.runTransaction(async (t) => {
        const snap = await t.get(listingRef);
        const existing = snap.exists ? (snap.data() || {}) : {};
        if (snap.exists && !canAccessStoreOrListing(user, existing)) throw new Error('WRONG_ORG');
        const invUrls = Array.isArray(b.imageUrls) && b.imageUrls.length
          ? b.imageUrls.filter(Boolean).slice(0, 6)
          : (photoUrl ? [photoUrl] : (Array.isArray(existing.imageUrls) ? existing.imageUrls : (existing.photoUrl ? [existing.photoUrl] : [])));
        const invCover = invUrls[0] || null;
        const nextListing = {
          id: docId,
          storeId: store.id,
          org_id: user.org_id || '',
          ownerId: existing.ownerId || user.uid,
          inventoryItemId,
          title,
          photoUrl: invCover,
          imageUrl: invCover,
          imageUrls: invUrls,
          currency: existing.currency || normalizeCurrencyCode(b.currency || store.currency || 'NGN'),
          publicPrice: Number.isFinite(publicPrice) && publicPrice >= 0 ? publicPrice : (Number(existing.publicPrice) || 0),
          priceOnRequest: false,
          category,
          type: 'Product',
          description: String(b.description || existing.description || '').trim().slice(0, 500),
          city: store.city,
          area: store.area,
          stockStatus,
          isPublished,
          views: Number(existing.views) || 0,
          whatsappClicks: Number(existing.whatsappClicks) || 0,
          createdAt: existing.createdAt || now,
          updatedAt: now,
        };
        t.set(listingRef, nextListing, { merge: true });
        return nextListing;
      });

      return res.json({ ok: true, success: true, listing: sanitizePublicListingOutput(listing) });
    } catch (e) {
      return handleRouteError(res, e, 'PUBLISH_INVENTORY_FAILED');
    }
  });

  router.post('/listings/bulk-publish', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const b = req.body || {};

      const storeKey = getStoreKeyForUser(user);
      const storeSnap = await db.collection('stores').doc(storeKey).get();
      if (!storeSnap.exists) return sendErr(res, 400, 'NO_STORE', 'NO_STORE');
      const store = { id: storeSnap.id, ...storeSnap.data() };

      const items = Array.isArray(b.items) ? b.items : [];
      if (items.length === 0) return sendErr(res, 400, 'VALIDATION_ITEMS_REQUIRED', 'Select at least one inventory item.');

      const now = new Date().toISOString();
      let publishedCount = 0;
      let failedCount = 0;
      const publishedListings = [];

      for (const item of items) {
        try {
          const inventoryItemId = String(item?.inventoryItemId || item?.sku || item?.id || '').trim();
          const title = String(item?.title || item?.name || '').trim();
          const publicPrice = Number(item?.publicPrice ?? item?.price);
          if (!inventoryItemId || !title || !Number.isFinite(publicPrice) || publicPrice < 0) {
            failedCount++;
            continue;
          }
          const stockStatus = computeStockStatus(item?.quantity ?? item?.total_stock, item?.lowStockThreshold ?? item?.safety_stock);
          const docId = `inv_${safeDocSegment(store.id)}_${safeDocSegment(inventoryItemId)}`;
          const listingRef = db.collection('listings').doc(docId);
          const saved = await db.runTransaction(async (t) => {
            const snap = await t.get(listingRef);
            const existing = snap.exists ? (snap.data() || {}) : {};
            const bUrls = Array.isArray(item?.imageUrls) && item.imageUrls.length
              ? item.imageUrls.filter(Boolean).slice(0, 6)
              : (item?.photoUrl ? [item.photoUrl] : (Array.isArray(existing.imageUrls) ? existing.imageUrls : (existing.photoUrl ? [existing.photoUrl] : [])));
            const bCover = bUrls[0] || null;
            const nextListing = {
              id: docId,
              storeId: store.id,
              org_id: user.org_id || '',
              ownerId: existing.ownerId || user.uid,
              inventoryItemId,
              title,
              photoUrl: bCover,
              imageUrl: bCover,
              imageUrls: bUrls,
              currency: existing.currency || normalizeCurrencyCode(item?.currency || store.currency || 'NGN'),
              publicPrice,
              priceOnRequest: false,
              category: String(item?.category || store.category || 'Other').trim(),
              type: 'Product',
              description: String(existing.description || '').trim().slice(0, 500),
              city: store.city,
              area: store.area,
              stockStatus,
              isPublished: true,
              views: Number(existing.views) || 0,
              whatsappClicks: Number(existing.whatsappClicks) || 0,
              createdAt: existing.createdAt || now,
              updatedAt: now,
            };
            t.set(listingRef, nextListing, { merge: true });
            return nextListing;
          });
          publishedCount++;
          publishedListings.push(sanitizePublicListingOutput(saved));
        } catch {
          failedCount++;
        }
      }

      return res.json({ ok: true, success: true, publishedCount, failedCount, listings: publishedListings });
    } catch (e) {
      return handleRouteError(res, e, 'BULK_PUBLISH_FAILED');
    }
  });

  router.post('/listings/save-manual', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const b = req.body || {};

      const storeKey = getStoreKeyForUser(user);
      const storeSnap = await db.collection('stores').doc(storeKey).get();
      if (!storeSnap.exists) return sendErr(res, 400, 'NO_STORE', 'NO_STORE');
      const store = { id: storeSnap.id, ...storeSnap.data() };

      const type = b.type === 'Service' ? 'Service' : (b.type === 'Product' ? 'Product' : '');
      const title = String(b.title || '').trim();
      const priceOnRequest = Boolean(b.priceOnRequest);
      const publicPrice = priceOnRequest ? 0 : Number(b.publicPrice);
      const category = String(b.category || store.category || '').trim();
      const description = String(b.description || '').trim().slice(0, 500);
      const city = String(b.city || store.city || '').trim();
      const area = String(b.area || store.area || '').trim();
      const imgCheck = validateListingImageUrls(b.imageUrls, b.imageUrl || b.photoUrl);
      if (!imgCheck.ok) return sendErr(res, 400, imgCheck.code, imgCheck.error);
      const listingCurrency = normalizeCurrencyCode(b.currency || store.currency || 'NGN');
      const isPublished = b.isPublished !== false;

      if (!type) return sendErr(res, 400, 'VALIDATION_TYPE_REQUIRED', 'Type (Product or Service) is required.');
      if (!title) return sendErr(res, 400, 'VALIDATION_TITLE_REQUIRED', 'Title is required.');
      if (!priceOnRequest && (!Number.isFinite(publicPrice) || publicPrice < 0)) {
        return sendErr(res, 400, 'VALIDATION_PRICE_INVALID', 'Price is required unless Price on Request is selected.');
      }
      if (!category) return sendErr(res, 400, 'VALIDATION_CATEGORY_REQUIRED', 'Category is required.');
      if (!city) return sendErr(res, 400, 'VALIDATION_CITY_REQUIRED', 'City is required.');
      if (!area) return sendErr(res, 400, 'VALIDATION_AREA_REQUIRED', 'Area is required.');

      const now = new Date().toISOString();
      const requestedId = b.id ? String(b.id).trim() : null;
      const clientId = b.clientId ? String(b.clientId).trim() : null;
      const docId = requestedId || (clientId ? `man_${safeDocSegment(store.id)}_${safeDocSegment(clientId)}` : db.collection('listings').doc().id);
      const listingRef = db.collection('listings').doc(docId);

      const listing = await db.runTransaction(async (t) => {
        const snap = await t.get(listingRef);
        const existing = snap.exists ? (snap.data() || {}) : {};
        if (snap.exists && !canAccessStoreOrListing(user, existing)) throw new Error('WRONG_ORG');
        const finalUrls = imgCheck.imageUrls.length > 0 ? imgCheck.imageUrls : (Array.isArray(existing.imageUrls) ? existing.imageUrls : (existing.photoUrl ? [existing.photoUrl] : []));
        const finalCover = finalUrls[0] || null;
        const nextListing = {
          id: docId,
          storeId: store.id,
          org_id: user.org_id || '',
          ownerId: existing.ownerId || user.uid,
          inventoryItemId: null,
          title,
          photoUrl: finalCover,
          imageUrl: finalCover,
          imageUrls: finalUrls,
          currency: existing.currency || listingCurrency,
          publicPrice: priceOnRequest ? 0 : publicPrice,
          priceOnRequest,
          category,
          type,
          description,
          city,
          area,
          stockStatus: type === 'Service' ? 'Available' : 'In Stock',
          isPublished,
          views: Number(existing.views) || 0,
          whatsappClicks: Number(existing.whatsappClicks) || 0,
          createdAt: existing.createdAt || now,
          updatedAt: now,
        };
        t.set(listingRef, nextListing, { merge: true });
        return nextListing;
      });

      await recordActivity(db, user, {
        orgId: listing.org_id || store.id,
        module: 'Marketplace',
        action: listing.createdAt === listing.updatedAt ? 'LISTING_CREATED' : 'LISTING_EDITED',
        entityType: 'listing',
        entityId: listing.id,
        entityTitle: listing.title,
        summary: `${listing.createdAt === listing.updatedAt ? 'Created' : 'Edited'} listing "${listing.title}"`,
        visibility: 'org',
      });

      return res.json({ ok: true, success: true, listing: sanitizePublicListingOutput(listing) });
    } catch (e) {
      return handleRouteError(res, e, 'SAVE_MANUAL_LISTING_FAILED');
    }
  });

  // Dedicated Edit Listing route (supports both Manual and Inventory-linked listings)
  // Syncs title, photoUrl, and publicPrice back to inventory product when linked, NEVER touches cost/quantity/supplier/expiry
  router.post('/listings/edit', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const b = req.body || {};

      const listingId = assertCleanString(b.id || b.listingId, 'Listing ID', { required: true, maxLen: 140 });
      const title = assertCleanString(b.title, 'Title', { required: true, maxLen: 140 });
      const category = assertCleanString(b.category, 'Category', { required: true, maxLen: 60 });
      const description = assertCleanString(b.description, 'Description', { maxLen: 500 });

      const listingRef = db.collection('listings').doc(listingId);
      const snap = await listingRef.get();
      if (!snap.exists) return sendErr(res, 404, 'LISTING_NOT_FOUND', 'Listing not found.');
      const existing = { id: listingId, ...snap.data() };
      if (!canAccessStoreOrListing(user, existing)) {
        return sendErr(res, 403, 'WRONG_ORG', 'Access denied for this listing.');
      }

      const priceOnRequest = Boolean(b.priceOnRequest);
      const publicPrice = priceOnRequest ? 0 : round2(Number(b.publicPrice));
      if (!priceOnRequest && (!Number.isFinite(publicPrice) || publicPrice <= 0)) {
        return sendErr(res, 400, 'VALIDATION_PRICE_INVALID', 'Public price must be greater than 0.');
      }

      let nextPhotoUrl = existing.photoUrl || null;
      let nextImageUrls = Array.isArray(existing.imageUrls) && existing.imageUrls.length
        ? existing.imageUrls
        : (existing.photoUrl ? [existing.photoUrl] : []);
      let nextPhotoPublicId = existing.photoPublicId || null;
      let oldPhotoPublicIdToDelete = null;

      if (Array.isArray(b.imageUrls)) {
        const multiCheck = validateListingImageUrls(b.imageUrls);
        if (!multiCheck.ok) return sendErr(res, 400, multiCheck.code, multiCheck.error);
        nextImageUrls = multiCheck.imageUrls;
        nextPhotoUrl = multiCheck.coverUrl;
        if (existing.photoPublicId && nextPhotoUrl !== existing.photoUrl) {
          oldPhotoPublicIdToDelete = existing.photoPublicId;
        }
      } else if (b.removePhoto === true || b.photoUrl === null) {
        if (existing.photoPublicId) oldPhotoPublicIdToDelete = existing.photoPublicId;
        nextPhotoUrl = null;
        nextImageUrls = [];
        nextPhotoPublicId = null;
      } else if (b.photoUrl !== undefined && b.photoUrl !== '') {
        const uploadCheck = validateCloudinaryMediaUrl(b.photoUrl, { allowPdf: false });
        if (!uploadCheck.ok) return sendErr(res, 400, uploadCheck.code, uploadCheck.error);
        if (existing.photoPublicId && uploadCheck.url !== existing.photoUrl) {
          oldPhotoPublicIdToDelete = existing.photoPublicId;
        }
        nextPhotoUrl = uploadCheck.url;
        nextImageUrls = [uploadCheck.url, ...nextImageUrls.filter((u) => u !== uploadCheck.url)].slice(0, 6);
        nextPhotoPublicId = b.photoPublicId ? String(b.photoPublicId).trim().slice(0, 200) : existing.photoPublicId || null;
      }

      const now = new Date().toISOString();
      const patch = {
        title,
        category,
        description,
        publicPrice,
        ...(b.currency ? { currency: normalizeCurrencyCode(b.currency) } : {}),
        priceOnRequest: existing.inventoryItemId ? false : priceOnRequest,
        photoUrl: nextPhotoUrl,
        imageUrl: nextPhotoUrl,
        imageUrls: nextImageUrls,
        ...(nextPhotoPublicId ? { photoPublicId: nextPhotoPublicId } : { photoPublicId: null }),
        updatedAt: now,
      };

      if (!existing.inventoryItemId) {
        if (b.type === 'Product' || b.type === 'Service') patch.type = b.type;
        if (b.city !== undefined) patch.city = assertCleanString(b.city, 'City', { maxLen: 80 });
        if (b.area !== undefined) patch.area = assertCleanString(b.area, 'Area', { maxLen: 80 });
      }

      await listingRef.set(patch, { merge: true });
      if (oldPhotoPublicIdToDelete) {
        await queueOrDeleteCloudinaryAsset(db, oldPhotoPublicIdToDelete);
      }

      // Sync title, photoUrl, and selling price back to inventory product (never cost/quantity/supplier/expiry)
      if (existing.inventoryItemId && existing.org_id) {
        const sku = String(existing.inventoryItemId).trim().toUpperCase();
        const prodQ = await db.collection('products').where('org_id', '==', existing.org_id).where('sku', '==', sku).limit(1).get();
        if (!prodQ.empty) {
          await prodQ.docs[0].ref.set({
            name: title,
            price: publicPrice,
            ...(nextPhotoUrl !== undefined ? { image_url: nextPhotoUrl || '' } : {}),
            updated_at: now,
          }, { merge: true });
        }
      }

      const changes = [];
      if (existing.title !== title) changes.push({ field: 'title', oldValue: existing.title, newValue: title });
      if (Number(existing.publicPrice) !== publicPrice) changes.push({ field: 'publicPrice', oldValue: existing.publicPrice, newValue: publicPrice });
      if (existing.category !== category) changes.push({ field: 'category', oldValue: existing.category, newValue: category });
      if ((existing.description || '') !== description) changes.push({ field: 'description', oldValue: existing.description || '', newValue: description });
      if ((existing.photoUrl || null) !== nextPhotoUrl) changes.push({ field: 'photoUrl', oldValue: existing.photoUrl ? 'set' : 'none', newValue: nextPhotoUrl ? 'set' : 'none' });

      await recordActivity(db, user, {
        orgId: existing.org_id || existing.storeId,
        module: 'Marketplace',
        action: 'LISTING_EDITED',
        entityType: 'listing',
        entityId: listingId,
        entityTitle: title,
        summary: `Edited listing "${title}"${existing.inventoryItemId ? ' (synced to inventory)' : ''}`,
        changes,
        visibility: 'org',
      });

      return res.json({
        ok: true,
        success: true,
        listing: sanitizePublicListingOutput({ ...existing, ...patch }),
      });
    } catch (e) {
      if (e?.statusCode) return sendErr(res, e.statusCode, e.code || 'VALIDATION_ERROR', e.message);
      return handleRouteError(res, e, 'EDIT_LISTING_FAILED');
    }
  });

  router.post('/listings/toggle-publish', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const listingId = String(req.body?.id || '').trim();
      if (!listingId) return sendErr(res, 400, 'VALIDATION_ID_REQUIRED', 'Listing ID is required.');

      const listingRef = db.collection('listings').doc(listingId);
      const snap = await listingRef.get();
      if (!snap.exists) return sendErr(res, 404, 'LISTING_NOT_FOUND', 'Listing not found.');
      const existing = snap.data() || {};
      if (!canAccessStoreOrListing(user, existing)) return sendErr(res, 403, 'WRONG_ORG', 'Access denied for this listing.');

      const isPublished = Boolean(req.body?.isPublished);
      const updatedAt = new Date().toISOString();
      await listingRef.set({ isPublished, updatedAt }, { merge: true });

      await recordActivity(db, user, {
        orgId: existing.org_id || existing.storeId,
        module: 'Marketplace',
        action: isPublished ? 'LISTING_PUBLISHED' : 'LISTING_UNPUBLISHED',
        entityType: 'listing',
        entityId: listingId,
        entityTitle: existing.title || listingId,
        summary: `${isPublished ? 'Published' : 'Unpublished'} listing "${existing.title || listingId}"`,
        changes: [{ field: 'isPublished', oldValue: Boolean(existing.isPublished), newValue: isPublished }],
        visibility: 'org',
      });

      return res.json({ ok: true, success: true, listing: sanitizePublicListingOutput({ ...existing, id: listingId, isPublished, updatedAt }) });
    } catch (e) {
      return handleRouteError(res, e, 'TOGGLE_PUBLISH_FAILED');
    }
  });

  router.post('/listings/delete', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const listingId = String(req.body?.id || '').trim();
      if (!listingId) return sendErr(res, 400, 'VALIDATION_ID_REQUIRED', 'Listing ID is required.');

      const listingRef = db.collection('listings').doc(listingId);
      const snap = await listingRef.get();
      if (!snap.exists) return sendErr(res, 404, 'LISTING_NOT_FOUND', 'Listing not found.');
      const existing = snap.data() || {};
      if (!canAccessStoreOrListing(user, existing)) return sendErr(res, 403, 'WRONG_ORG', 'Access denied for this listing.');
      if (existing.inventoryItemId) return sendErr(res, 400, 'USE_UNPUBLISH_FOR_INVENTORY_LISTING', 'Use Unpublish for inventory-linked listings.');
      await listingRef.delete();
      return res.json({ ok: true, success: true, deletedId: listingId });
    } catch (e) {
      return handleRouteError(res, e, 'DELETE_LISTING_FAILED');
    }
  });

  // ==================== ORDERS & PAYSTACK CHECKOUT ====================
  router.post('/orders/create', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const b = req.body || {};

      // Rate limit per user and per IP
      const clientIp = String(req.headers['x-forwarded-for'] || req.ip || 'unknown').split(',')[0].trim();
      if (!checkOrderRateLimit(`uid:${user.uid}`) || !checkOrderRateLimit(`ip:${clientIp}`)) {
        return sendErr(res, 429, 'RATE_LIMITED', 'Too many checkout attempts. Please wait a minute and try again.');
      }

      // Checkout Idempotency Key
      const idempotencyKey = String(b.idempotencyKey || '').trim().slice(0, 120);
      if (idempotencyKey) {
        const existingIdem = await db.collection('marketplace_orders').where('idempotencyKey', '==', `${user.uid}:${idempotencyKey}`).limit(1).get();
        if (!existingIdem.empty) {
          const existingOrder = { id: existingIdem.docs[0].id, ...existingIdem.docs[0].data() };
          return res.json({
            ok: true,
            success: true,
            deduped: true,
            order: decorateOrderForBuyer(existingOrder),
            authorizationUrl: existingOrder.authorizationUrl || '',
            reference: existingOrder.reference,
          });
        }
      }

      const buyerName = String(b.buyerName || '').trim();
      const buyerPhone = String(b.buyerPhone || '').trim();
      const buyerEmail = String(b.buyerEmail || '').trim();
      const rawDelivery = String(b.deliveryOption || '').trim();
      const deliveryOption = rawDelivery === 'Delivery'
        ? 'Delivery'
        : rawDelivery === 'Buyer-arranged pickup'
        ? 'Buyer-arranged pickup'
        : rawDelivery === 'Pickup'
        ? 'Pickup'
        : '';
      const rawPaymentMethod = String(b.paymentMethod || 'PAYSTACK').trim().toUpperCase();
      const paymentMethod = rawPaymentMethod === 'DIRECT BANK TRANSFER'
        ? 'DIRECT_BANK_TRANSFER'
        : rawPaymentMethod === 'PAY ON PICKUP'
        ? 'PAY_ON_PICKUP'
        : rawPaymentMethod === 'PAY ON DELIVERY'
        ? 'PAY_ON_DELIVERY'
        : rawPaymentMethod === 'PROTECTED PAYMENT' || rawPaymentMethod === 'PROTECTED_PAYMENT'
        ? 'PROTECTED_PAYMENT'
        : rawPaymentMethod;
      const buyerAddress = String(b.buyerAddress || '').trim();
      const buyerArea = String(b.buyerArea || '').trim();
      const buyerCity = String(b.buyerCity || '').trim();

      if (paymentMethod === 'PROTECTED_PAYMENT') {
        return sendErr(res, 400, 'PROTECTED_PAYMENT_COMING_SOON', 'Protected Payment (Escrow) is coming soon. Please choose Direct Bank Transfer, Pay on Pickup, or Pay on Delivery.');
      }
      if (!['PAYSTACK', 'DIRECT_BANK_TRANSFER', 'PAY_ON_PICKUP', 'PAY_ON_DELIVERY'].includes(paymentMethod)) {
        return sendErr(res, 400, 'VALIDATION_PAYMENT_METHOD_INVALID', 'Select a valid payment method.');
      }
      if (!buyerName) return sendErr(res, 400, 'VALIDATION_BUYER_NAME_REQUIRED', 'Full name is required.');
      if (!buyerPhone) return sendErr(res, 400, 'VALIDATION_BUYER_PHONE_REQUIRED', 'Phone number is required.');
      if (paymentMethod === 'PAYSTACK' && (!buyerEmail || !buyerEmail.includes('@'))) {
        return sendErr(res, 400, 'VALIDATION_BUYER_EMAIL_REQUIRED', 'Valid email is required for Paystack.');
      }
      if (!deliveryOption) return sendErr(res, 400, 'VALIDATION_DELIVERY_OPTION_REQUIRED', 'Select Pickup or Delivery.');
      if (deliveryOption === 'Delivery' && !buyerAddress) {
        return sendErr(res, 400, 'VALIDATION_ADDRESS_REQUIRED', 'Delivery address is required.');
      }

      const reqItems = Array.isArray(b.items) ? b.items : [];
      if (reqItems.length === 0) return sendErr(res, 400, 'VALIDATION_CART_EMPTY', 'Cart is empty.');

      // Reload listings from DB & verify single store, single currency, published, price, and stock
      const resolvedItems = [];
      let storeId = null;
      let orderCurrency = null;
      let totalQuantity = 0;

      for (const reqIt of reqItems) {
        const listingId = String(reqIt?.listingId || reqIt?.id || '').trim();
        const rawQty = Number(reqIt?.quantity);
        if (!listingId || !Number.isInteger(rawQty) || rawQty < 1 || rawQty > 1000) {
          return sendErr(res, 400, 'VALIDATION_ITEM_INVALID', 'Each cart item must have a valid listingId and integer quantity between 1 and 1000.');
        }
        const qty = rawQty;
        totalQuantity += qty;

        const lSnap = await db.collection('listings').doc(listingId).get();
        if (!lSnap.exists) {
          return sendErr(res, 404, 'LISTING_NOT_FOUND', 'One or more products are no longer available.');
        }
        const lData = lSnap.data() || {};
        if (!lData.isPublished) {
          return sendErr(res, 400, 'LISTING_UNPUBLISHED', `"${lData.title}" is no longer published.`);
        }
        if (lData.stockStatus === 'Out of Stock') {
          return sendErr(res, 400, 'OUT_OF_STOCK', `"${lData.title}" is out of stock.`);
        }
        if (lData.priceOnRequest) {
          return sendErr(res, 400, 'PRICE_ON_REQUEST_CHAT_ONLY', `"${lData.title}" is Price on Request. Chat with seller on WhatsApp.`);
        }
        if (!storeId) storeId = lData.storeId;
        if (storeId !== lData.storeId) {
          return sendErr(res, 400, 'MULTI_STORE_CART_NOT_ALLOWED', 'Cart can only contain items from one store.');
        }
        const itemCurrency = normalizeCurrencyCode(lData.currency || 'NGN');
        if (!orderCurrency) orderCurrency = itemCurrency;
        if (orderCurrency !== itemCurrency) {
          return sendErr(res, 400, 'MULTI_CURRENCY_CART_NOT_ALLOWED', 'Cart items must use the same currency.');
        }
        const unitPrice = round2(Number(lData.publicPrice) || 0);
        if (unitPrice <= 0) {
          return sendErr(res, 400, 'INVALID_LISTING_PRICE', `"${lData.title}" has an invalid price.`);
        }

        // Check backend exact stock if inventory-linked
        if (lData.inventoryItemId && lData.org_id) {
          const sku = String(lData.inventoryItemId).trim().toUpperCase();
          const invSnap = await db.collection('inventory').doc(`${lData.org_id}_${sku}_Main_Warehouse`).get();
          if (invSnap.exists) {
            const avail = Number(invSnap.data()?.quantity) || 0;
            if (qty > avail) {
              return sendErr(res, 400, 'INSUFFICIENT_STOCK', `Only ${avail} unit(s) of "${lData.title}" available.`);
            }
          }
        }

        resolvedItems.push({
          listingId,
          inventoryItemId: lData.inventoryItemId || null,
          title: lData.title,
          photoUrl: lData.photoUrl || null,
          unitPrice,
          quantity: qty,
          lineTotal: round2(unitPrice * qty),
        });
      }

      const storeSnap = await db.collection('stores').doc(storeId).get();
      if (!storeSnap.exists) return sendErr(res, 404, 'STORE_NOT_FOUND', 'Seller store not found.');
      const store = { id: storeSnap.id, ...storeSnap.data() };

      if (store.isSuspended === true) {
        return sendErr(res, 403, 'STORE_SUSPENDED', 'This store is currently suspended and cannot accept orders.');
      }

      // STRICT ANTI-SELF-PURCHASE CHECKS (backend enforced)
      const sellerUid = String(store.ownerId || '').trim();
      const sellerOrg = String(store.org_id || '').trim().toUpperCase();
      const buyerUid = String(user.uid || '').trim();
      const buyerOrg = String(user.org_id || '').trim().toUpperCase();
      const authEmail = String(user.email || '').trim().toLowerCase();
      const staffUids = Array.isArray(store.staffUids) ? store.staffUids.map(String) : [];

      let businessOwnerUserId = '';
      try {
        if (sellerOrg) {
          const csSnap = await db.collection('company_settings').doc(sellerOrg).get();
          if (csSnap.exists) {
            businessOwnerUserId = String(csSnap.data()?.ownerId || csSnap.data()?.owner_uid || csSnap.data()?.uid || '').trim();
          }
        }
      } catch {}

      const isOwner = Boolean(sellerUid && buyerUid && buyerUid === sellerUid);
      const isTeamMember = Boolean(
        !isOwner && (
          staffUids.includes(buyerUid) ||
          (sellerOrg && buyerOrg && buyerOrg === sellerOrg)
        )
      );

      if (isOwner) {
        return sendErr(res, 403, 'SELF_PURCHASE_NOT_ALLOWED', 'You cannot purchase from your own store.');
      }
      if (isTeamMember) {
        return sendErr(res, 403, 'SELF_PURCHASE_NOT_ALLOWED', 'Team members cannot purchase from their own business store.');
      }

      if (store.accountRestricted === true) {
        return sendErr(res, 403, 'STORE_RESTRICTED', 'This store is currently restricted from receiving new orders.');
      }

      if (paymentMethod === 'PAYSTACK') {
        if (!isPaystackCurrencySupported(orderCurrency)) {
          return sendErr(res, 400, 'UNSUPPORTED_PAYMENT_CURRENCY', `Online checkout is not available for ${orderCurrency} yet.`);
        }
        if (!store.paymentSetupComplete || !store.paystackSubaccountCode) {
          return sendErr(res, 400, 'SELLER_PAYMENT_NOT_CONFIGURED', 'Seller has not enabled online payment yet.');
        }
        const sellerSettlementCurrency = normalizeCurrencyCode(store.settlementCurrency || store.currency || 'NGN');
        if (sellerSettlementCurrency !== orderCurrency) {
          return sendErr(res, 400, 'SELLER_CURRENCY_MISMATCH', `Seller payout currency (${sellerSettlementCurrency}) does not match listing currency (${orderCurrency}).`);
        }
      } else if (paymentMethod === 'DIRECT_BANK_TRANSFER') {
        if (!store.paymentSetupComplete || !store.payoutAccountNumber || !store.bankName) {
          return sendErr(res, 400, 'SELLER_PAYMENT_NOT_CONFIGURED', 'Seller has not configured a bank/wallet account for direct transfer yet.');
        }
      }

      const subtotal = round2(resolvedItems.reduce((s, it) => s + it.lineTotal, 0));
      if (store.minimumOrder && Number(store.minimumOrder) > 0 && subtotal < Number(store.minimumOrder)) {
        return sendErr(res, 400, 'MINIMUM_ORDER_NOT_MET', `Minimum order for this store is ${store.minimumOrder} ${orderCurrency}.`);
      }

      let deliveryFee = 0;
      if (deliveryOption === 'Delivery') {
        if (store.deliveryOption === 'Pickup only') {
          return sendErr(res, 400, 'DELIVERY_NOT_SUPPORTED', 'This seller supports Pickup only.');
        }
        if (store.deliveryFee === undefined || store.deliveryFee === null || !Number.isFinite(Number(store.deliveryFee))) {
          return sendErr(res, 400, 'DELIVERY_FEE_NOT_SET', 'Seller has not set a delivery fee yet. Choose Pickup or contact seller.');
        }
        deliveryFee = round2(Math.max(0, Number(store.deliveryFee)));
        if (store.freeDeliveryThreshold && Number(store.freeDeliveryThreshold) > 0 && subtotal >= Number(store.freeDeliveryThreshold)) {
          deliveryFee = 0;
        }
      }

      if (b.expectedDeliveryFee !== undefined && round2(Number(b.expectedDeliveryFee)) !== deliveryFee) {
        return sendErr(res, 400, 'DELIVERY_FEE_MISMATCH', 'Delivery fee changed. Please refresh your cart.');
      }

      // Server-side authoritative total (ignores tampered frontend item prices/totals)
      const total = round2(subtotal + deliveryFee);
      if (b.expectedTotal !== undefined && round2(Number(b.expectedTotal)) !== total) {
        return sendErr(res, 400, 'TOTAL_MISMATCH', 'Order total changed. Please review your cart and try again.');
      }

      const amountSubunits = toSubunits(total, orderCurrency);
      const commissionPercent = getCommissionPercent() ?? 0;
      const commissionAmount = round2((total * commissionPercent) / 100);
      const sellerAmount = round2(Math.max(0, total - commissionAmount));
      const commissionSubunits = toSubunits(commissionAmount, orderCurrency);

      // Suspicious pattern flags (for review only)
      const suspiciousFlags = [];
      if (totalQuantity >= 20) suspiciousFlags.push('HIGH_QUANTITY_ORDER');
      try {
        const prevBuyerOrders = await db.collection('marketplace_orders').where('buyerId', '==', user.uid).limit(50).get();
        const failedCount = prevBuyerOrders.docs.filter((d) => d.data()?.status === 'PAYMENT_FAILED').length;
        const cancelledPaidCount = prevBuyerOrders.docs.filter((d) => d.data()?.status === 'REFUND_REQUIRED').length;
        if (failedCount >= 3) suspiciousFlags.push('REPEATED_FAILED_PAYMENTS');
        if (cancelledPaidCount >= 2) suspiciousFlags.push('REPEATED_CANCELLED_PAID_ORDERS');
      } catch {}

      const orderId = db.collection('marketplace_orders').doc().id;
      const clientRef = String(b.clientReference || '').trim().slice(0, 64);
      const reference = clientRef || `MKT-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const nowMs = Date.now();
      const now = new Date(nowMs).toISOString();
      const expiresAt = new Date(nowMs + ORDER_EXPIRY_MS).toISOString();
      const isDirectOrManual = paymentMethod !== 'PAYSTACK';
      const initialStatus = isDirectOrManual ? 'AWAITING_PAYMENT' : 'PENDING_PAYMENT';
      const paymentProvider = paymentMethod === 'DIRECT_BANK_TRANSFER'
        ? 'direct_transfer'
        : paymentMethod === 'PAY_ON_PICKUP'
        ? 'cash_on_pickup'
        : paymentMethod === 'PAY_ON_DELIVERY'
        ? 'cash_on_delivery'
        : 'paystack';
      const sellerBankDetails = paymentMethod === 'DIRECT_BANK_TRANSFER'
        ? {
            bankName: store.bankName || '',
            accountName: store.accountName || '',
            accountNumber: store.payoutAccountNumber || '',
            settlementCurrency: normalizeCurrencyCode(store.settlementCurrency || orderCurrency),
          }
        : null;

      const orderDoc = {
        id: orderId,
        reference,
        ...(idempotencyKey ? { idempotencyKey: `${user.uid}:${idempotencyKey}` } : {}),
        status: initialStatus,
        payment_method: paymentMethod,
        payment_provider: paymentProvider,
        provider_reference: reference,
        escrow_status: 'NONE',
        release_status: isDirectOrManual ? 'DIRECT_TO_SELLER' : 'PAYSTACK_SPLIT',
        dispute_status: 'NONE',
        ...(sellerBankDetails ? { sellerBankDetails } : {}),
        buyerId: user.uid,
        buyerOrgId: user.org_id || '',
        sellerId: store.ownerId || '',
        sellerOrgId: store.org_id || '',
        storeId: store.id,
        storeName: store.name,
        storeWhatsapp: store.whatsapp || '',
        branch: 'Main Warehouse',
        paystackSubaccountCode: store.paystackSubaccountCode || '',
        commissionPercent: isDirectOrManual ? 0 : commissionPercent,
        commissionAmount: isDirectOrManual ? 0 : commissionAmount,
        sellerAmount: isDirectOrManual ? total : sellerAmount,
        currency: orderCurrency,
        items: resolvedItems,
        subtotal,
        deliveryFee,
        total,
        amountSubunits,
        amountKobo: amountSubunits,
        deliveryOption,
        buyerName,
        buyerPhone,
        buyerEmail,
        buyerAddress,
        buyerArea,
        buyerCity,
        stockDeducted: false,
        suspiciousFlags,
        expiresAt,
        createdAt: now,
        updatedAt: now,
      };

      const orderRef = db.collection('marketplace_orders').doc(orderId);
      await orderRef.set(orderDoc);
      await writeAuditLog(db, {
        actorUid: user.uid,
        orderId,
        action: 'order_created',
        oldStatus: null,
        newStatus: initialStatus,
        note: `method=${paymentMethod},total=${total},flags=${suspiciousFlags.join(',')}`,
      });
      await recordActivity(db, user, {
        orgId: store.org_id || store.id,
        buyerUid: user.uid,
        sellerUid: store.ownerId || '',
        module: 'Orders',
        action: 'ORDER_CREATED',
        entityType: 'order',
        entityId: orderId,
        entityTitle: reference,
        summary: `Order ${reference} created (${total} ${orderCurrency}) via ${paymentMethod}`,
        visibility: 'org',
      });

      if (isDirectOrManual) {
        return res.json({
          ok: true,
          success: true,
          order: decorateOrderForBuyer(orderDoc),
          authorizationUrl: '',
          reference,
        });
      }

      const callbackUrl = String(b.callbackUrl || process.env.APP_BASE_URL || 'https://smartstock-simple-backend.vercel.app').trim();
      // LIVE PAYSTACK CHECKOUT INITIALIZATION (charges real card/bank when production keys are active)
      const psInit = await callPaystack('POST', '/transaction/initialize', {
        email: buyerEmail,
        amount: amountSubunits,
        currency: orderCurrency,
        reference,
        subaccount: store.paystackSubaccountCode,
        ...(commissionSubunits > 0 ? { transaction_charge: commissionSubunits } : {}),
        bearer: 'subaccount',
        callback_url: callbackUrl,
        metadata: {
          orderId,
          reference,
          storeId: store.id,
          buyerId: user.uid,
          currency: orderCurrency,
        },
      });

      const authorizationUrl = String(psInit?.data?.authorization_url || '').trim();
      if (!authorizationUrl) {
        return sendErr(res, 502, 'PAYSTACK_INIT_FAILED', 'Could not obtain Paystack checkout URL.');
      }

      await orderRef.set({ authorizationUrl, updatedAt: new Date().toISOString() }, { merge: true });

      return res.json({
        ok: true,
        success: true,
        order: { ...orderDoc, authorizationUrl },
        authorizationUrl,
        reference,
      });
    } catch (e) {
      if (e?.code === 'PAYMENT_NOT_CONFIGURED' || e?.code === 'PAYSTACK_ERROR') {
        return sendErr(res, e.statusCode || 400, e.code, e.message);
      }
      return handleRouteError(res, e, 'ORDER_CREATE_FAILED');
    }
  });

  router.post('/orders/verify', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const orderId = String(req.body?.orderId || '').trim();
      const reference = String(req.body?.reference || '').trim();
      if (!orderId && !reference) return sendErr(res, 400, 'ORDER_OR_REFERENCE_REQUIRED', 'orderId or reference is required.');

      let orderSnap = orderId ? await db.collection('marketplace_orders').doc(orderId).get() : null;
      if ((!orderSnap || !orderSnap.exists) && reference) {
        const q = await db.collection('marketplace_orders').where('reference', '==', reference).limit(1).get();
        orderSnap = q.empty ? null : q.docs[0];
      }
      if (!orderSnap || !orderSnap.exists) {
        return sendErr(res, 404, 'ORDER_NOT_FOUND', 'Order not found.');
      }
      const existing = orderSnap.data() || {};
      const isBuyer = existing.buyerId === user.uid;
      const isSeller = Boolean(user.org_id && existing.sellerOrgId === user.org_id) || existing.sellerId === user.uid;
      if (!isBuyer && !isSeller) {
        return sendErr(res, 403, 'WRONG_ORG', 'Access denied for this order.');
      }
      if (reference && existing.reference && reference !== existing.reference) {
        return sendErr(res, 400, 'REFERENCE_MISMATCH', 'Payment reference does not match this order.');
      }

      const refToVerify = existing.reference || reference;
      const psVerify = await callPaystack('GET', `/transaction/verify/${encodeURIComponent(refToVerify)}`);
      const result = await finalizeVerifiedOrder(db, db.collection('marketplace_orders').doc(orderSnap.id), psVerify?.data || {}, user.uid);

      if (!result.verified) {
        return sendErr(res, 400, result.reason || 'PAYMENT_NOT_VERIFIED', `Payment not verified (${result.reason || 'failed'}).`);
      }
      const safeOrder = isBuyer ? decorateOrderForBuyer(result.order) : sanitizeOrderForSeller(result.order);
      return res.json({ ok: true, success: true, deduped: result.deduped, order: safeOrder });
    } catch (e) {
      if (e?.code === 'PAYMENT_NOT_CONFIGURED' || e?.code === 'PAYSTACK_ERROR') {
        return sendErr(res, e.statusCode || 400, e.code, e.message);
      }
      return handleRouteError(res, e, 'ORDER_VERIFY_FAILED');
    }
  });

  // Paystack Webhook (verifies x-paystack-signature HMAC SHA-512)
  router.post('/paystack/webhook', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const secret = String(process.env.PAYSTACK_SECRET_KEY || '').trim();
      if (!secret) return sendErr(res, 503, 'PAYMENT_NOT_CONFIGURED', 'Paystack secret key not configured.');

      const sig = String(req.headers['x-paystack-signature'] || '').trim();
      const rawBuf = Buffer.isBuffer(req.rawBody) ? req.rawBody : Buffer.from(JSON.stringify(req.body || {}));
      const expectedSig = crypto.createHmac('sha512', secret).update(rawBuf).digest('hex');

      if (!sig || sig.length !== expectedSig.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) {
        return sendErr(res, 401, 'INVALID_WEBHOOK_SIGNATURE', 'Invalid Paystack signature.');
      }

      const event = req.body || {};
      const eventName = String(event.event || '');
      const ref = String(event.data?.reference || event.data?.transaction?.reference || '').trim();

      if (eventName === 'charge.success' && ref) {
        const q = await db.collection('marketplace_orders').where('reference', '==', ref).limit(1).get();
        if (!q.empty) {
          await finalizeVerifiedOrder(db, db.collection('marketplace_orders').doc(q.docs[0].id), event.data, 'paystack_webhook');
        }
      } else if ((eventName === 'refund.processed' || eventName === 'refund.pending') && ref) {
        const q = await db.collection('marketplace_orders').where('reference', '==', ref).limit(1).get();
        if (!q.empty) {
          const ordDoc = q.docs[0];
          const oldStatus = ordDoc.data()?.status || null;
          await db.collection('marketplace_orders').doc(ordDoc.id).set({
            status: 'REFUNDED',
            paymentStatus: 'REFUNDED',
            updatedAt: new Date().toISOString(),
          }, { merge: true });
          await writeAuditLog(db, { actorUid: 'paystack_webhook', orderId: ordDoc.id, action: 'payment_refunded', oldStatus, newStatus: 'REFUNDED', note: eventName });
        }
      } else if (eventName.startsWith('charge.dispute') && ref) {
        const q = await db.collection('marketplace_orders').where('reference', '==', ref).limit(1).get();
        if (!q.empty) {
          const ordDoc = q.docs[0];
          const oldStatus = ordDoc.data()?.status || null;
          await db.collection('marketplace_orders').doc(ordDoc.id).set({
            status: 'CHARGEBACK',
            paymentStatus: 'CHARGEBACK',
            updatedAt: new Date().toISOString(),
          }, { merge: true });
          await writeAuditLog(db, { actorUid: 'paystack_webhook', orderId: ordDoc.id, action: 'payment_chargeback', oldStatus, newStatus: 'CHARGEBACK', note: eventName });
        }
      }
      return res.json({ ok: true, received: true });
    } catch (e) {
      return handleRouteError(res, e, 'WEBHOOK_FAILED');
    }
  });

  router.post('/orders/buyer', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const snap = await db.collection('marketplace_orders').where('buyerId', '==', user.uid).limit(200).get();
      const orders = snap.docs
        .map((d) => decorateOrderForBuyer({ id: d.id, ...d.data() }))
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      return res.json({ ok: true, success: true, orders });
    } catch (e) {
      return handleRouteError(res, e, 'BUYER_ORDERS_FAILED');
    }
  });

  router.post('/orders/seller', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const storeKey = getStoreKeyForUser(user);
      const snap = await db.collection('marketplace_orders').where('storeId', '==', storeKey).limit(200).get();
      const orders = snap.docs
        .map((d) => sanitizeOrderForSeller({ id: d.id, ...d.data() }))
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      return res.json({ ok: true, success: true, orders });
    } catch (e) {
      return handleRouteError(res, e, 'SELLER_ORDERS_FAILED');
    }
  });

  router.post('/orders/update-status', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const orderId = String(req.body?.orderId || '').trim();
      const nextStatus = String(req.body?.status || '').trim();
      if (!orderId || !nextStatus) return sendErr(res, 400, 'VALIDATION_STATUS_REQUIRED', 'orderId and status are required.');

      const orderRef = db.collection('marketplace_orders').doc(orderId);
      const snap = await orderRef.get();
      if (!snap.exists) return sendErr(res, 404, 'ORDER_NOT_FOUND', 'Order not found.');
      const existing = { id: orderId, ...snap.data() };
      const isSeller = (user.org_id && existing.sellerOrgId === user.org_id) || existing.sellerId === user.uid;
      if (!isSeller) return sendErr(res, 403, 'WRONG_ORG', 'Only the seller can update this order.');

      if (existing.status === 'REFUNDED' || existing.status === 'CHARGEBACK' || existing.status === 'REFUND_REQUIRED') {
        return sendErr(res, 403, 'ORDER_FROZEN_REFUND_OR_DISPUTE', 'Order cannot be fulfilled after refund or dispute.');
      }

      if (nextStatus === 'DELIVERED') {
        return sendErr(res, 403, 'DELIVERY_CONFIRMATION_REQUIRED', 'Delivery requires the buyer 6-digit delivery code or buyer receipt confirmation.');
      }

      const allowed = ORDER_TRANSITIONS[existing.status] || [];
      if (!allowed.includes(nextStatus)) {
        return sendErr(res, 400, 'INVALID_STATUS_TRANSITION', `Cannot move order from ${existing.status} to ${nextStatus}.`);
      }

      const now = new Date().toISOString();
      await orderRef.set({ status: nextStatus, updatedAt: now }, { merge: true });
      await writeAuditLog(db, {
        actorUid: user.uid,
        orderId,
        action: 'status_changed',
        oldStatus: existing.status,
        newStatus: nextStatus,
      });
      await recordActivity(db, user, {
        orgId: existing.sellerOrgId || existing.storeId || '',
        buyerUid: existing.buyerId,
        sellerUid: existing.sellerId,
        module: 'Orders',
        action: 'ORDER_STATUS_CHANGED',
        entityType: 'order',
        entityId: orderId,
        entityTitle: existing.reference || orderId,
        summary: `Order ${existing.reference || orderId}: ${existing.status} -> ${nextStatus}`,
        changes: [{ field: 'status', oldValue: existing.status, newValue: nextStatus }],
        visibility: 'org',
      });
      return res.json({ ok: true, success: true, order: sanitizeOrderForSeller({ ...existing, status: nextStatus, updatedAt: now }) });
    } catch (e) {
      return handleRouteError(res, e, 'ORDER_STATUS_UPDATE_FAILED');
    }
  });

  // Delivery Confirmation: Buyer confirms receipt OR Seller submits buyer's 6-digit delivery code
  router.post('/orders/confirm-delivery', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const orderId = String(req.body?.orderId || '').trim();
      const deliveryCode = String(req.body?.deliveryCode || '').trim();
      if (!orderId) return sendErr(res, 400, 'VALIDATION_ORDER_ID_REQUIRED', 'orderId is required.');

      const orderRef = db.collection('marketplace_orders').doc(orderId);
      const snap = await orderRef.get();
      if (!snap.exists) return sendErr(res, 404, 'ORDER_NOT_FOUND', 'Order not found.');
      const existing = { id: orderId, ...snap.data() };

      const isBuyer = existing.buyerId === user.uid;
      const isSeller = Boolean(user.org_id && existing.sellerOrgId === user.org_id) || existing.sellerId === user.uid;
      if (!isBuyer && !isSeller) return sendErr(res, 403, 'WRONG_ORG', 'Access denied for this order.');

      if (existing.status === 'REFUNDED' || existing.status === 'CHARGEBACK' || existing.status === 'REFUND_REQUIRED') {
        return sendErr(res, 403, 'ORDER_FROZEN_REFUND_OR_DISPUTE', 'Order cannot be delivered after refund or dispute.');
      }

      const now = new Date().toISOString();

      // Buyer self-confirm receipt
      if (isBuyer && !deliveryCode) {
        if (!['READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'DISPATCHED', 'DELIVERED'].includes(existing.status)) {
          return sendErr(res, 400, 'INVALID_STATUS_TRANSITION', `Order in status ${existing.status} cannot be confirmed as received yet.`);
        }
        const nextStatus = existing.status === 'DELIVERED' || existing.status === 'DISPATCHED' ? 'COMPLETED' : 'DELIVERED';
        await orderRef.set({ status: nextStatus, deliveryConfirmedBy: 'BUYER', deliveredAt: existing.deliveredAt || now, ...(nextStatus === 'COMPLETED' ? { completedAt: now } : {}), updatedAt: now }, { merge: true });
        if (nextStatus === 'COMPLETED' && existing.storeId && existing.status !== 'COMPLETED') {
          try {
            const stRef = db.collection('stores').doc(existing.storeId);
            const stSnap = await stRef.get();
            if (stSnap.exists) {
              await stRef.set({ completedOrders: (Number(stSnap.data()?.completedOrders) || 0) + 1 }, { merge: true });
            }
          } catch {}
        }
        await writeAuditLog(db, { actorUid: user.uid, orderId, action: 'status_changed', oldStatus: existing.status, newStatus: nextStatus, note: 'buyer_confirm' });
        return res.json({ ok: true, success: true, order: decorateOrderForBuyer({ ...existing, status: nextStatus, updatedAt: now }) });
      }

      if (!isSeller) {
        return sendErr(res, 403, 'SELLER_ONLY_ACTION', 'Only the seller can submit the buyer delivery code.');
      }

      // Seller entering 6-digit buyer delivery code
      if (!['READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'DISPATCHED'].includes(existing.status)) {
        return sendErr(res, 400, 'INVALID_STATUS_TRANSITION', `Order must be READY_FOR_PICKUP, OUT_FOR_DELIVERY, or DISPATCHED before delivery code confirmation.`);
      }
      if (existing.deliveryCodeLocked) {
        return sendErr(res, 429, 'DELIVERY_CODE_LOCKED', 'Delivery code locked after 5 failed attempts. Ask buyer to regenerate code.');
      }
      if (!/^\d{6}$/.test(deliveryCode)) {
        return sendErr(res, 400, 'VALIDATION_DELIVERY_CODE_INVALID', 'Enter the 6-digit delivery code from the buyer.');
      }

      const submittedHash = hashDeliveryCode(deliveryCode, existing.deliveryCodeNonce);
      if (!existing.deliveryCodeHash || submittedHash !== existing.deliveryCodeHash) {
        const nextAttempts = (Number(existing.deliveryCodeAttempts) || 0) + 1;
        const locked = nextAttempts >= MAX_DELIVERY_CODE_ATTEMPTS;
        await orderRef.set({
          deliveryCodeAttempts: nextAttempts,
          deliveryCodeLocked: locked,
          updatedAt: now,
        }, { merge: true });
        await writeAuditLog(db, {
          actorUid: user.uid,
          orderId,
          action: 'delivery_code_attempt',
          oldStatus: existing.status,
          newStatus: existing.status,
          note: `failed_attempt=${nextAttempts},locked=${locked}`,
        });
        if (locked) {
          return sendErr(res, 429, 'DELIVERY_CODE_LOCKED', 'Too many wrong delivery code attempts. Code is now locked; buyer must regenerate.');
        }
        return sendErr(res, 400, 'INVALID_DELIVERY_CODE', `Incorrect delivery code. ${MAX_DELIVERY_CODE_ATTEMPTS - nextAttempts} attempt(s) remaining.`);
      }

      await orderRef.set({
        status: 'DELIVERED',
        deliveryConfirmedBy: 'DELIVERY_CODE',
        deliveredAt: now,
        updatedAt: now,
      }, { merge: true });
      await writeAuditLog(db, {
        actorUid: user.uid,
        orderId,
        action: 'delivery_code_attempt',
        oldStatus: existing.status,
        newStatus: 'DELIVERED',
        note: 'code_verified',
      });
      await recordActivity(db, user, {
        orgId: existing.sellerOrgId || existing.storeId || '',
        buyerUid: existing.buyerId,
        sellerUid: existing.sellerId,
        module: 'Orders',
        action: 'DELIVERY_CONFIRMED',
        entityType: 'order',
        entityId: orderId,
        entityTitle: existing.reference || orderId,
        summary: `Delivery confirmed for ${existing.reference || orderId}`,
        changes: [{ field: 'status', oldValue: existing.status, newValue: 'DELIVERED' }],
        visibility: 'org',
      });
      return res.json({
        ok: true,
        success: true,
        order: sanitizeOrderForSeller({ ...existing, status: 'DELIVERED', deliveryConfirmedBy: 'DELIVERY_CODE', deliveredAt: now, updatedAt: now }),
      });
    } catch (e) {
      return handleRouteError(res, e, 'DELIVERY_CONFIRM_FAILED');
    }
  });

  router.post('/orders/regenerate-delivery-code', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const orderId = String(req.body?.orderId || '').trim();
      if (!orderId) return sendErr(res, 400, 'VALIDATION_ORDER_ID_REQUIRED', 'orderId is required.');

      const orderRef = db.collection('marketplace_orders').doc(orderId);
      const snap = await orderRef.get();
      if (!snap.exists) return sendErr(res, 404, 'ORDER_NOT_FOUND', 'Order not found.');
      const existing = { id: orderId, ...snap.data() };
      if (existing.buyerId !== user.uid) return sendErr(res, 403, 'WRONG_ORG', 'Only the buyer can regenerate the delivery code.');

      const nextVersion = (Number(existing.deliveryCodeVersion) || 1) + 1;
      const nonce = existing.deliveryCodeNonce || crypto.randomBytes(16).toString('hex');
      const plainCode = deriveDeliveryCode(orderId, nonce, nextVersion);
      const nextHash = hashDeliveryCode(plainCode, nonce);
      const now = new Date().toISOString();

      await orderRef.set({
        deliveryCodeNonce: nonce,
        deliveryCodeVersion: nextVersion,
        deliveryCodeHash: nextHash,
        deliveryCodeAttempts: 0,
        deliveryCodeLocked: false,
        updatedAt: now,
      }, { merge: true });

      return res.json({
        ok: true,
        success: true,
        order: decorateOrderForBuyer({
          ...existing,
          deliveryCodeNonce: nonce,
          deliveryCodeVersion: nextVersion,
          deliveryCodeAttempts: 0,
          deliveryCodeLocked: false,
          updatedAt: now,
        }),
      });
    } catch (e) {
      return handleRouteError(res, e, 'REGENERATE_CODE_FAILED');
    }
  });

  router.post('/orders/cancel', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const orderId = String(req.body?.orderId || '').trim();
      const reason = String(req.body?.reason || '').trim();
      if (!orderId) return sendErr(res, 400, 'VALIDATION_ORDER_ID_REQUIRED', 'orderId is required.');

      const orderRef = db.collection('marketplace_orders').doc(orderId);
      const snap = await orderRef.get();
      if (!snap.exists) return sendErr(res, 404, 'ORDER_NOT_FOUND', 'Order not found.');
      const existing = { id: orderId, ...snap.data() };

      const isBuyer = existing.buyerId === user.uid;
      const isSeller = Boolean(user.org_id && existing.sellerOrgId === user.org_id) || existing.sellerId === user.uid;
      if (!isBuyer && !isSeller) return sendErr(res, 403, 'WRONG_ORG', 'Access denied.');

      const now = new Date().toISOString();
      if (isBuyer && !isSeller) {
        if (!['AWAITING_PAYMENT', 'PAYMENT_REJECTED', 'PENDING_PAYMENT', 'PAYMENT_FAILED', 'PAYMENT_EXPIRED'].includes(existing.status)) {
          return sendErr(res, 400, 'BUYER_CANCEL_NOT_ALLOWED', 'Paid orders cannot be cancelled directly by buyer. Contact seller or report a problem.');
        }
        await orderRef.set({ status: 'CANCELLED', cancelReason: reason || 'Cancelled by buyer', cancelledBy: user.uid, updatedAt: now }, { merge: true });
        await writeAuditLog(db, { actorUid: user.uid, orderId, action: 'order_cancelled', oldStatus: existing.status, newStatus: 'CANCELLED', note: reason });
        return res.json({ ok: true, success: true, order: decorateOrderForBuyer({ ...existing, status: 'CANCELLED', updatedAt: now }) });
      }

      // Seller cancelling an order
      if (['AWAITING_PAYMENT', 'PAYMENT_REJECTED', 'PENDING_PAYMENT'].includes(existing.status)) {
        await orderRef.set({
          status: 'CANCELLED',
          cancelReason: reason || 'Cancelled by seller',
          cancelledBy: user.uid,
          updatedAt: now,
        }, { merge: true });
        await writeAuditLog(db, { actorUid: user.uid, orderId, action: 'order_cancelled', oldStatus: existing.status, newStatus: 'CANCELLED', note: reason });
        return res.json({
          ok: true,
          success: true,
          order: sanitizeOrderForSeller({ ...existing, status: 'CANCELLED', cancelReason: reason, updatedAt: now }),
        });
      }
      if (['PAID', 'PREPARING', 'READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'DISPATCHED'].includes(existing.status)) {
        if (!reason) {
          return sendErr(res, 400, 'VALIDATION_CANCEL_REASON_REQUIRED', 'A cancellation reason is required to cancel a paid order.');
        }
        await orderRef.set({
          status: 'REFUND_REQUIRED',
          refundRequired: true,
          cancelReason: reason,
          cancelledBy: user.uid,
          updatedAt: now,
        }, { merge: true });
        await writeAuditLog(db, { actorUid: user.uid, orderId, action: 'refund_required', oldStatus: existing.status, newStatus: 'REFUND_REQUIRED', note: reason });
        return res.json({
          ok: true,
          success: true,
          order: sanitizeOrderForSeller({ ...existing, status: 'REFUND_REQUIRED', refundRequired: true, cancelReason: reason, updatedAt: now }),
        });
      }

      return sendErr(res, 400, 'CANNOT_CANCEL_ORDER', `Order in status ${existing.status} cannot be cancelled.`);
    } catch (e) {
      return handleRouteError(res, e, 'ORDER_CANCEL_FAILED');
    }
  });

  // Buyer Report Listing / Store (24h dedupe per reporter + listing)
  router.post('/listings/report', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const listingId = String(req.body?.listingId || '').trim();
      const reason = String(req.body?.reason || '').trim();
      if (!listingId) return sendErr(res, 400, 'VALIDATION_LISTING_REQUIRED', 'listingId is required.');
      if (!reason || reason.length < 3) return sendErr(res, 400, 'VALIDATION_REASON_REQUIRED', 'Please provide a reason for reporting.');

      const lSnap = await db.collection('listings').doc(listingId).get();
      if (!lSnap.exists) return sendErr(res, 404, 'LISTING_NOT_FOUND', 'Listing not found.');
      const storeId = String(lSnap.data()?.storeId || '');

      const prevReports = await db.collection('marketplace_reports').where('reporterUid', '==', user.uid).limit(100).get();
      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      const dup = prevReports.docs.find((d) => {
        const data = d.data() || {};
        return data.listingId === listingId && Date.parse(data.createdAt || '') > cutoff;
      });
      if (dup) {
        return sendErr(res, 429, 'REPORT_DUPLICATE_24H', 'You have already reported this listing within the last 24 hours.');
      }

      const now = new Date().toISOString();
      const reportRef = db.collection('marketplace_reports').doc();
      const report = {
        id: reportRef.id,
        reporterUid: user.uid,
        listingId,
        storeId,
        reason: reason.slice(0, 500),
        createdAt: now,
      };
      await reportRef.set(report);
      return res.json({ ok: true, success: true, report });
    } catch (e) {
      return handleRouteError(res, e, 'REPORT_FAILED');
    }
  });

  // ==================== DUAL ACKNOWLEDGEMENT, DISPUTES, RATINGS, REPORTS & ADMIN ====================

  // Buyer ONLY: I Have Paid (+ optional proof photo) -> PAYMENT_SUBMITTED
  router.post('/orders/submit-payment-proof', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      if (!checkProofRateLimit(`uid:${user.uid}`)) {
        return sendErr(res, 429, 'RATE_LIMITED', 'Too many payment confirmation attempts. Please wait a minute.');
      }
      const b = req.body || {};
      const orderId = String(b.orderId || '').trim();
      if (!orderId) return sendErr(res, 400, 'VALIDATION_ORDER_ID_REQUIRED', 'orderId is required.');

      const orderRef = db.collection('marketplace_orders').doc(orderId);
      const snap = await orderRef.get();
      if (!snap.exists) return sendErr(res, 404, 'ORDER_NOT_FOUND', 'Order not found.');
      const existing = { id: orderId, ...snap.data() };

      if (existing.buyerId !== user.uid) {
        return sendErr(res, 403, 'BUYER_ONLY_ACTION', 'Only the buyer can submit payment confirmation for this order.');
      }
      if (!['AWAITING_PAYMENT', 'PAYMENT_REJECTED'].includes(existing.status)) {
        return sendErr(res, 400, 'INVALID_STATUS_TRANSITION', `Cannot submit payment proof when order is ${existing.status}.`);
      }

      let proofUrl = null;
      if (b.proofUrl) {
        const chk = validateCloudinaryMediaUrl(b.proofUrl, { allowPdf: false });
        if (!chk.ok) return sendErr(res, 400, chk.code, chk.error);
        proofUrl = chk.url;
      }
      const transferNote = String(b.transferNote || b.senderName || '').trim().slice(0, 200);
      const now = new Date().toISOString();

      const patch = {
        status: 'PAYMENT_SUBMITTED',
        paymentSubmittedAt: now,
        paymentSubmittedBy: user.uid,
        ...(proofUrl ? { paymentProofUrl: proofUrl } : {}),
        ...(transferNote ? { paymentTransferNote: transferNote } : {}),
        paymentRejectedReason: '',
        updatedAt: now,
      };
      await orderRef.set(patch, { merge: true });
      await writeAuditLog(db, {
        actorUid: user.uid,
        orderId,
        action: 'payment_submitted',
        oldStatus: existing.status,
        newStatus: 'PAYMENT_SUBMITTED',
        note: transferNote || (proofUrl ? 'proof_uploaded' : 'buyer_marked_paid'),
      });
      await recordActivity(db, user, {
        orgId: existing.sellerOrgId || existing.storeId || '',
        buyerUid: existing.buyerId,
        sellerUid: existing.sellerId,
        module: 'Orders',
        action: 'PAYMENT_SUBMITTED',
        entityType: 'order',
        entityId: orderId,
        entityTitle: existing.reference || orderId,
        summary: `Buyer marked order ${existing.reference || orderId} as paid`,
        visibility: 'org',
      });

      return res.json({
        ok: true,
        success: true,
        order: decorateOrderForBuyer({ ...existing, ...patch }),
      });
    } catch (e) {
      return handleRouteError(res, e, 'SUBMIT_PAYMENT_PROOF_FAILED');
    }
  });

  // Seller ONLY: Confirm Payment Received -> PAID, OR Payment Not Received (requires reason) -> PAYMENT_REJECTED
  router.post('/orders/confirm-payment-received', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const b = req.body || {};
      const orderId = String(b.orderId || '').trim();
      const decision = String(b.decision || '').trim().toUpperCase();
      const reason = String(b.reason || '').trim().slice(0, 300);

      if (!orderId) return sendErr(res, 400, 'VALIDATION_ORDER_ID_REQUIRED', 'orderId is required.');
      if (!['RECEIVED', 'NOT_RECEIVED'].includes(decision)) {
        return sendErr(res, 400, 'VALIDATION_DECISION_INVALID', 'decision must be RECEIVED or NOT_RECEIVED.');
      }
      if (decision === 'NOT_RECEIVED' && reason.length < 3) {
        return sendErr(res, 400, 'VALIDATION_REASON_REQUIRED', 'Please enter why payment was not received.');
      }

      const orderRef = db.collection('marketplace_orders').doc(orderId);
      const snap = await orderRef.get();
      if (!snap.exists) return sendErr(res, 404, 'ORDER_NOT_FOUND', 'Order not found.');
      const existing = { id: orderId, ...snap.data() };

      const isSeller = Boolean(user.org_id && existing.sellerOrgId === user.org_id) || existing.sellerId === user.uid;
      if (!isSeller || existing.buyerId === user.uid) {
        return sendErr(res, 403, 'SELLER_ONLY_ACTION', 'Only the seller can confirm or reject payment receipt.');
      }

      if (!['PAYMENT_SUBMITTED', 'AWAITING_PAYMENT'].includes(existing.status)) {
        return sendErr(res, 400, 'INVALID_STATUS_TRANSITION', `Cannot confirm payment when order is ${existing.status}.`);
      }

      const now = new Date().toISOString();
      if (decision === 'NOT_RECEIVED') {
        const patch = {
          status: 'PAYMENT_REJECTED',
          paymentRejectedReason: reason,
          paymentRejectedAt: now,
          paymentRejectedBy: user.uid,
          updatedAt: now,
        };
        await orderRef.set(patch, { merge: true });
        await writeAuditLog(db, {
          actorUid: user.uid,
          orderId,
          action: 'payment_not_received',
          oldStatus: existing.status,
          newStatus: 'PAYMENT_REJECTED',
          note: reason,
        });
        return res.json({
          ok: true,
          success: true,
          order: sanitizeOrderForSeller({ ...existing, ...patch }),
        });
      }

      // RECEIVED -> PAID (atomic stock deduction + delivery code generation)
      const nonce = existing.deliveryCodeNonce || crypto.randomBytes(16).toString('hex');
      const plainCode = deriveDeliveryCode(orderId, nonce, existing.deliveryCodeVersion || 1);
      const codeHash = existing.deliveryCodeHash || hashDeliveryCode(plainCode, nonce);

      const updatedOrder = await db.runTransaction(async (t) => {
        const freshSnap = await t.get(orderRef);
        const fresh = { id: orderId, ...freshSnap.data() };
        if (!fresh.stockDeducted) {
          for (const it of fresh.items || []) {
            if (it.inventoryItemId && fresh.sellerOrgId) {
              const sku = String(it.inventoryItemId).trim().toUpperCase();
              const invRef = db.collection('inventory').doc(`${fresh.sellerOrgId}_${sku}_Main_Warehouse`);
              const invSnap = await t.get(invRef);
              if (invSnap.exists) {
                const curQty = Number(invSnap.data()?.quantity) || 0;
                const nextQty = Math.max(0, curQty - (Number(it.quantity) || 0));
                t.set(invRef, { quantity: nextQty, updated_at: now }, { merge: true });
              }
            }
          }
        }
        const patch = {
          status: 'PAID',
          paymentStatus: 'PAID',
          paymentConfirmedAt: now,
          paymentConfirmedBy: user.uid,
          paidAt: fresh.paidAt || now,
          stockDeducted: true,
          deliveryCodeNonce: nonce,
          deliveryCodeHash: codeHash,
          deliveryCodeVersion: fresh.deliveryCodeVersion || 1,
          deliveryCodeAttempts: 0,
          deliveryCodeLocked: false,
          updatedAt: now,
        };
        t.set(orderRef, patch, { merge: true });
        return { ...fresh, ...patch };
      });

      await writeAuditLog(db, {
        actorUid: user.uid,
        orderId,
        action: 'seller_confirmed_payment',
        oldStatus: existing.status,
        newStatus: 'PAID',
      });
      await recordActivity(db, user, {
        orgId: existing.sellerOrgId || existing.storeId || '',
        buyerUid: existing.buyerId,
        sellerUid: existing.sellerId,
        module: 'Orders',
        action: 'PAYMENT_CONFIRMED',
        entityType: 'order',
        entityId: orderId,
        entityTitle: existing.reference || orderId,
        summary: `Seller confirmed payment received for ${existing.reference || orderId}`,
        visibility: 'org',
      });

      return res.json({
        ok: true,
        success: true,
        order: sanitizeOrderForSeller(updatedOrder),
      });
    } catch (e) {
      return handleRouteError(res, e, 'CONFIRM_PAYMENT_FAILED');
    }
  });

  // Seller or Admin: Manual refund confirmation for direct transfer -> REFUNDED
  router.post('/orders/mark-refunded', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const orderId = String(req.body?.orderId || '').trim();
      const note = String(req.body?.note || '').trim().slice(0, 300);
      if (!orderId) return sendErr(res, 400, 'VALIDATION_ORDER_ID_REQUIRED', 'orderId is required.');

      const orderRef = db.collection('marketplace_orders').doc(orderId);
      const snap = await orderRef.get();
      if (!snap.exists) return sendErr(res, 404, 'ORDER_NOT_FOUND', 'Order not found.');
      const existing = { id: orderId, ...snap.data() };

      const isSeller = Boolean(user.org_id && existing.sellerOrgId === user.org_id) || existing.sellerId === user.uid;
      const isAdm = await isAdminUser(db, user);
      if (!isSeller && !isAdm) return sendErr(res, 403, 'WRONG_ORG', 'Only the seller or admin can mark refund completed.');

      if (!['PAID', 'REFUND_REQUIRED', 'DISPUTED', 'PREPARING'].includes(existing.status)) {
        return sendErr(res, 400, 'INVALID_STATUS_TRANSITION', `Order in status ${existing.status} cannot be marked refunded.`);
      }

      const now = new Date().toISOString();
      const patch = {
        status: 'REFUNDED',
        paymentStatus: 'REFUNDED',
        refundedAt: now,
        refundedBy: user.uid,
        refundNote: note || 'Manual refund confirmed',
        updatedAt: now,
      };
      await orderRef.set(patch, { merge: true });
      await writeAuditLog(db, {
        actorUid: user.uid,
        orderId,
        action: 'order_refunded',
        oldStatus: existing.status,
        newStatus: 'REFUNDED',
        note,
      });

      return res.json({
        ok: true,
        success: true,
        order: sanitizeOrderForSeller({ ...existing, ...patch }),
      });
    } catch (e) {
      return handleRouteError(res, e, 'MARK_REFUNDED_FAILED');
    }
  });

  // Buyer or Seller: Report Problem on Order -> DISPUTED + linked report
  router.post('/orders/report-problem', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const b = req.body || {};
      const orderId = String(b.orderId || '').trim();
      const category = String(b.category || '').trim().toLowerCase();
      const description = String(b.description || '').trim();
      const evidenceUrls = Array.isArray(b.evidenceUrls) ? b.evidenceUrls.slice(0, 4) : [];

      if (!orderId) return sendErr(res, 400, 'VALIDATION_ORDER_ID_REQUIRED', 'orderId is required.');
      if (!ALLOWED_REPORT_CATEGORIES.has(category)) {
        return sendErr(res, 400, 'VALIDATION_CATEGORY_INVALID', 'Select a valid problem category.');
      }
      if (description.length < 5) {
        return sendErr(res, 400, 'VALIDATION_DESCRIPTION_REQUIRED', 'Please describe the problem (at least 5 characters).');
      }

      const cleanEvidence = [];
      for (const u of evidenceUrls) {
        const chk = validateCloudinaryMediaUrl(u, { allowPdf: false });
        if (!chk.ok) return sendErr(res, 400, chk.code, chk.error);
        if (chk.url) cleanEvidence.push(chk.url);
      }

      const orderRef = db.collection('marketplace_orders').doc(orderId);
      const snap = await orderRef.get();
      if (!snap.exists) return sendErr(res, 404, 'ORDER_NOT_FOUND', 'Order not found.');
      const existing = { id: orderId, ...snap.data() };

      const isBuyer = existing.buyerId === user.uid;
      const isSeller = Boolean(user.org_id && existing.sellerOrgId === user.org_id) || existing.sellerId === user.uid;
      if (!isBuyer && !isSeller) return sendErr(res, 403, 'WRONG_ORG', 'Access denied.');

      const now = new Date().toISOString();
      const reportRef = db.collection('marketplace_reports').doc();
      const targetUid = isBuyer ? existing.sellerId : existing.buyerId;
      const report = {
        id: reportRef.id,
        orderId,
        orderReference: existing.reference || '',
        storeId: existing.storeId || '',
        reporterUid: user.uid,
        reporterRole: isBuyer ? 'buyer' : 'seller',
        targetUid: targetUid || '',
        targetOrgId: isBuyer ? (existing.sellerOrgId || '') : (existing.buyerOrgId || ''),
        category,
        description: description.slice(0, 1000),
        evidenceUrls: cleanEvidence,
        status: 'Open',
        appealStatus: 'NONE',
        createdAt: now,
        updatedAt: now,
      };
      await reportRef.set(report);

      const patch = {
        status: 'DISPUTED',
        dispute_status: 'OPEN',
        disputeId: report.id,
        disputeCategory: category,
        disputedAt: now,
        disputedBy: user.uid,
        updatedAt: now,
      };
      await orderRef.set(patch, { merge: true });
      await writeAuditLog(db, {
        actorUid: user.uid,
        orderId,
        action: 'order_disputed',
        oldStatus: existing.status,
        newStatus: 'DISPUTED',
        note: category,
      });

      return res.json({
        ok: true,
        success: true,
        order: isBuyer ? decorateOrderForBuyer({ ...existing, ...patch }) : sanitizeOrderForSeller({ ...existing, ...patch }),
        report,
      });
    } catch (e) {
      return handleRouteError(res, e, 'REPORT_PROBLEM_FAILED');
    }
  });

  // Buyer ONLY: Rate Order (unlocked only after COMPLETED or resolved dispute)
  router.post('/orders/rate', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const b = req.body || {};
      const orderId = String(b.orderId || '').trim();
      const rating = Number(b.rating);
      const comment = String(b.comment || '').trim().slice(0, 400);

      if (!orderId) return sendErr(res, 400, 'VALIDATION_ORDER_ID_REQUIRED', 'orderId is required.');
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
        return sendErr(res, 400, 'VALIDATION_RATING_INVALID', 'Rating must be between 1 and 5.');
      }

      const orderRef = db.collection('marketplace_orders').doc(orderId);
      const snap = await orderRef.get();
      if (!snap.exists) return sendErr(res, 404, 'ORDER_NOT_FOUND', 'Order not found.');
      const existing = { id: orderId, ...snap.data() };

      if (existing.buyerId !== user.uid) {
        return sendErr(res, 403, 'BUYER_ONLY_ACTION', 'Only the buyer can rate this order.');
      }
      const canRate = existing.status === 'COMPLETED' || existing.dispute_status === 'RESOLVED';
      if (!canRate) {
        return sendErr(res, 400, 'RATING_LOCKED', 'Ratings are unlocked only after the order is Completed or a dispute is resolved.');
      }
      if (existing.buyerRating) {
        return sendErr(res, 400, 'ALREADY_RATED', 'You have already rated this order.');
      }

      const now = new Date().toISOString();
      await orderRef.set({
        buyerRating: rating,
        buyerRatingComment: comment,
        ratedAt: now,
        updatedAt: now,
      }, { merge: true });

      if (existing.storeId) {
        const stRef = db.collection('stores').doc(existing.storeId);
        const stSnap = await stRef.get();
        if (stSnap.exists) {
          const sData = stSnap.data() || {};
          const prevCount = Number(sData.ratingCount) || 0;
          const prevAvg = Number(sData.ratingAverage) || 0;
          const nextCount = prevCount + 1;
          const nextAvg = Math.round((((prevAvg * prevCount) + rating) / nextCount) * 100) / 100;
          await stRef.set({ ratingAverage: nextAvg, ratingCount: nextCount, updatedAt: now }, { merge: true });
        }
      }

      return res.json({
        ok: true,
        success: true,
        order: decorateOrderForBuyer({ ...existing, buyerRating: rating, buyerRatingComment: comment, ratedAt: now, updatedAt: now }),
      });
    } catch (e) {
      return handleRouteError(res, e, 'ORDER_RATE_FAILED');
    }
  });

  // General Report (Seller, Buyer, Store, or Listing)
  router.post('/reports/create', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      if (!checkReportRateLimit(`uid:${user.uid}`)) {
        return sendErr(res, 429, 'RATE_LIMITED', 'Too many report submissions. Please wait a minute.');
      }
      const b = req.body || {};
      const storeId = String(b.storeId || '').trim();
      const listingId = String(b.listingId || '').trim();
      const orderId = String(b.orderId || '').trim();
      const targetUid = String(b.targetUid || '').trim();
      const category = String(b.category || 'other').trim().toLowerCase();
      const description = String(b.description || b.reason || '').trim();
      const evidenceUrls = Array.isArray(b.evidenceUrls) ? b.evidenceUrls.slice(0, 4) : [];

      if (!ALLOWED_REPORT_CATEGORIES.has(category)) {
        return sendErr(res, 400, 'VALIDATION_CATEGORY_INVALID', 'Select a valid report category.');
      }
      if (description.length < 5) {
        return sendErr(res, 400, 'VALIDATION_DESCRIPTION_REQUIRED', 'Describe the issue (at least 5 characters).');
      }
      if (!storeId && !listingId && !orderId && !targetUid) {
        return sendErr(res, 400, 'VALIDATION_TARGET_REQUIRED', 'Specify a store, listing, order, or user to report.');
      }

      const cleanEvidence = [];
      for (const u of evidenceUrls) {
        const chk = validateCloudinaryMediaUrl(u, { allowPdf: false });
        if (!chk.ok) return sendErr(res, 400, chk.code, chk.error);
        if (chk.url) cleanEvidence.push(chk.url);
      }

      let resolvedTargetUid = targetUid;
      let resolvedTargetOrgId = '';
      if (storeId && !resolvedTargetUid) {
        const stSnap = await db.collection('stores').doc(storeId).get();
        if (stSnap.exists) {
          resolvedTargetUid = String(stSnap.data()?.ownerId || '');
          resolvedTargetOrgId = String(stSnap.data()?.org_id || '');
        }
      }

      const now = new Date().toISOString();
      const reportRef = db.collection('marketplace_reports').doc();
      const report = {
        id: reportRef.id,
        reporterUid: user.uid,
        storeId,
        listingId,
        orderId,
        targetUid: resolvedTargetUid,
        targetOrgId: resolvedTargetOrgId,
        category,
        description: description.slice(0, 1000),
        evidenceUrls: cleanEvidence,
        status: 'Open',
        appealStatus: 'NONE',
        createdAt: now,
        updatedAt: now,
      };
      await reportRef.set(report);
      return res.json({ ok: true, success: true, report });
    } catch (e) {
      return handleRouteError(res, e, 'REPORT_CREATE_FAILED');
    }
  });

  // Reports filed by or against the current user
  router.post('/reports/mine', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const [filedSnap, againstSnap] = await Promise.all([
        db.collection('marketplace_reports').where('reporterUid', '==', user.uid).limit(100).get(),
        db.collection('marketplace_reports').where('targetUid', '==', user.uid).limit(100).get(),
      ]);
      const filed = filedSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const againstMe = againstSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      return res.json({ ok: true, success: true, filed, againstMe });
    } catch (e) {
      return handleRouteError(res, e, 'REPORTS_LIST_FAILED');
    }
  });

  // Reported user appeal / response with evidence
  router.post('/reports/appeal', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const b = req.body || {};
      const reportId = String(b.reportId || '').trim();
      const appealText = String(b.appealText || '').trim();
      const evidenceUrls = Array.isArray(b.evidenceUrls) ? b.evidenceUrls.slice(0, 4) : [];

      if (!reportId) return sendErr(res, 400, 'VALIDATION_REPORT_ID_REQUIRED', 'reportId is required.');
      if (appealText.length < 5) {
        return sendErr(res, 400, 'VALIDATION_APPEAL_REQUIRED', 'Enter your appeal explanation (at least 5 characters).');
      }

      const cleanEvidence = [];
      for (const u of evidenceUrls) {
        const chk = validateCloudinaryMediaUrl(u, { allowPdf: false });
        if (!chk.ok) return sendErr(res, 400, chk.code, chk.error);
        if (chk.url) cleanEvidence.push(chk.url);
      }

      const repRef = db.collection('marketplace_reports').doc(reportId);
      const snap = await repRef.get();
      if (!snap.exists) return sendErr(res, 404, 'REPORT_NOT_FOUND', 'Report not found.');
      const existing = { id: reportId, ...snap.data() };

      const isTarget = existing.targetUid === user.uid || (user.org_id && existing.targetOrgId === user.org_id);
      if (!isTarget) {
        return sendErr(res, 403, 'NOT_REPORT_TARGET', 'Only the reported user can submit an appeal.');
      }

      const now = new Date().toISOString();
      const patch = {
        appealStatus: 'SUBMITTED',
        appealText: appealText.slice(0, 1000),
        appealEvidenceUrls: cleanEvidence,
        appealedAt: now,
        appealedBy: user.uid,
        status: existing.status === 'Open' ? 'Under Review' : existing.status,
        updatedAt: now,
      };
      await repRef.set(patch, { merge: true });
      return res.json({ ok: true, success: true, report: { ...existing, ...patch } });
    } catch (e) {
      return handleRouteError(res, e, 'APPEAL_FAILED');
    }
  });

  // Admin-only: list all reports
  router.post('/admin/reports/list', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      if (!(await isAdminUser(db, user))) {
        return sendErr(res, 403, 'ADMIN_REQUIRED', 'Admin privileges required.');
      }
      const snap = await db.collection('marketplace_reports').limit(200).get();
      const reports = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      return res.json({ ok: true, success: true, reports });
    } catch (e) {
      return handleRouteError(res, e, 'ADMIN_REPORTS_LIST_FAILED');
    }
  });

  // Admin-only: review report, apply warning/restriction/suspension, or confirm/clear Scam Alert
  router.post('/admin/reports/review', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      if (!(await isAdminUser(db, user))) {
        return sendErr(res, 403, 'ADMIN_REQUIRED', 'Admin privileges required.');
      }
      const b = req.body || {};
      const reportId = String(b.reportId || '').trim();
      const status = String(b.status || '').trim();
      const action = String(b.action || 'NONE').trim().toUpperCase();
      const adminNote = String(b.adminNote || '').trim().slice(0, 500);

      if (!reportId) return sendErr(res, 400, 'VALIDATION_REPORT_ID_REQUIRED', 'reportId is required.');
      if (!ALLOWED_ADMIN_REPORT_STATES.has(status)) {
        return sendErr(res, 400, 'VALIDATION_STATUS_INVALID', 'Invalid admin review state.');
      }

      const repRef = db.collection('marketplace_reports').doc(reportId);
      const snap = await repRef.get();
      if (!snap.exists) return sendErr(res, 404, 'REPORT_NOT_FOUND', 'Report not found.');
      const existing = { id: reportId, ...snap.data() };

      const now = new Date().toISOString();
      const patch = {
        status,
        adminAction: action,
        adminNote,
        reviewedBy: user.uid,
        reviewedAt: now,
        updatedAt: now,
      };
      await repRef.set(patch, { merge: true });

      if (existing.storeId) {
        const stRef = db.collection('stores').doc(existing.storeId);
        if (action === 'SUSPEND_STORE') {
          await stRef.set({ isSuspended: true, updatedAt: now }, { merge: true });
        } else if (action === 'RESTRICT_SELLING') {
          await stRef.set({ accountRestricted: true, updatedAt: now }, { merge: true });
        } else if (action === 'CONFIRM_SCAM_ALERT') {
          await stRef.set({
            scamAlertConfirmed: true,
            scamAlertNote: adminNote || 'Confirmed Fraud Alert by SmartStock Admin',
            isSuspended: true,
            updatedAt: now,
          }, { merge: true });
        } else if (action === 'CLEAR_SCAM_ALERT') {
          await stRef.set({
            scamAlertConfirmed: false,
            scamAlertNote: '',
            isSuspended: false,
            accountRestricted: false,
            updatedAt: now,
          }, { merge: true });
        }
      }

      if (existing.orderId && ['Resolved', 'Dismissed', 'Action Taken'].includes(status)) {
        await db.collection('marketplace_orders').doc(existing.orderId).set({
          dispute_status: 'RESOLVED',
          updatedAt: now,
        }, { merge: true });
      }

      await writeAuditLog(db, {
        actorUid: user.uid,
        orderId: existing.orderId || reportId,
        action: `admin_report_${action.toLowerCase()}`,
        oldStatus: existing.status,
        newStatus: status,
        note: adminNote,
      });

      return res.json({ ok: true, success: true, report: { ...existing, ...patch } });
    } catch (e) {
      return handleRouteError(res, e, 'ADMIN_REPORT_REVIEW_FAILED');
    }
  });

  return router;
}

module.exports = {
  createMarketplaceRouter,
  computeStockStatus,
  sanitizePublicListingOutput,
  sanitizePublicStoreOutput,
  isQrImageUri,
};
