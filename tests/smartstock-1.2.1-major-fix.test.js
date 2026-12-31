const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('../backend/node_modules/express');
const { createMarketplaceRouter } = require('../backend/marketplace');

function createMockDb() {
  const storeData = new Map();
  function col(name) {
    if (!storeData.has(name)) storeData.set(name, new Map());
    return storeData.get(name);
  }
  let idSeq = 1;
  return {
    _raw: storeData,
    collection(name) {
      const m = col(name);
      return {
        doc(id) {
          const docId = id || `${name}-${idSeq++}`;
          return {
            id: docId,
            async get() {
              const val = m.get(docId);
              return { id: docId, exists: val !== undefined, data: () => val };
            },
            async set(data, opts) {
              if (opts?.merge && m.has(docId)) {
                m.set(docId, { ...m.get(docId), ...data });
              } else {
                m.set(docId, { ...data });
              }
            },
            async delete() {
              m.delete(docId);
            },
          };
        },
        where(field, op, val) {
          const filters = [{ field, op, val }];
          const q = {
            where(f2, o2, v2) {
              filters.push({ field: f2, op: o2, val: v2 });
              return q;
            },
            limit() {
              return q;
            },
            async get() {
              const docs = [];
              for (const [id, data] of m.entries()) {
                const match = filters.every((f) => (f.op === '==' ? data[f.field] === f.val : true));
                if (match) docs.push({ id, data: () => data });
              }
              return { empty: docs.length === 0, docs };
            },
          };
          return q;
        },
        limit() {
          return {
            async get() {
              const docs = Array.from(m.entries()).map(([id, data]) => ({ id, data: () => data }));
              return { empty: docs.length === 0, docs };
            },
          };
        },
        async get() {
          const docs = Array.from(m.entries()).map(([id, data]) => ({ id, data: () => data }));
          return { empty: docs.length === 0, docs };
        },
      };
    },
    async runTransaction(fn) {
      const tx = {
        async get(ref) {
          return ref.get();
        },
        set(ref, data, opts) {
          return ref.set(data, opts);
        },
      };
      return fn(tx);
    },
  };
}

function createTestApp(db, usersByToken) {
  const app = express();
  app.use(express.json());
  const verifyUser = async (req) => {
    const auth = String(req.headers.authorization || '');
    const tok = auth.replace(/^Bearer\s+/i, '').trim();
    const u = usersByToken[tok];
    if (!u) {
      const err = new Error('NO_TOKEN');
      err.statusCode = 401;
      throw err;
    }
    return u;
  };
  const handleRouteError = (res, err, code = 'INTERNAL_ERROR') =>
    res.status(err?.statusCode || 500).json({ ok: false, success: false, code, error: err?.message || code, message: err?.message || code });

  app.use('/api/marketplace', createMarketplaceRouter({
    getDb: () => db,
    verifyUser,
    handleRouteError,
  }));
  return app;
}

async function callApi(app, urlPath, body, token) {
  const srv = app.listen(0);
  const { port } = srv.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body || {}),
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  } finally {
    srv.close();
  }
}

test('SmartStock 1.2.1 Major Fix: Direct Payment Setup, Selling Options, Dual Acknowledgement, Reports & Appeals', async () => {
  const db = createMockDb();
  const users = {
    'tok-seller': { uid: 'seller-1', org_id: 'ORG-SELLER', email: 'seller@shop.com', role: 'Owner', profile: { fullName: 'Seller One' } },
    'tok-buyer': { uid: 'buyer-1', org_id: 'ORG-BUYER', email: 'buyer@shop.com', role: 'Owner', profile: { fullName: 'Buyer One' } },
    'tok-admin': { uid: 'admin-1', org_id: 'ORG-ADMIN', email: 'admin@smartstock.app', role: 'SuperAdmin', isAdmin: true },
  };
  const app = createTestApp(db, users);

  // 1. Store Save with Seller Selling Options
  const saveStore = await callApi(app, '/api/marketplace/store/save', {
    name: 'TM Supermarket',
    category: 'Supermarket',
    city: 'Ikeja',
    area: 'Omole',
    whatsapp: '08068850871',
    deliveryOption: 'Both',
    deliveryFee: 1500,
    freeDeliveryThreshold: 20000,
    minimumOrder: 1000,
    dispatchTime: 'Same day',
    returnPolicy: '48 hours unopened',
    paymentMethods: ['Direct Bank Transfer', 'Pay on Pickup'],
    fulfilmentOptions: ['Pickup only', 'Seller delivery'],
    currency: 'NGN',
  }, 'tok-seller');
  assert.equal(saveStore.status, 200);
  assert.equal(saveStore.data.store.dispatchTime, 'Same day');
  assert.deepEqual(saveStore.data.store.paymentMethods, ['Direct Bank Transfer', 'Pay on Pickup']);

  // 2. Payment Setup validation + direct transfer save + masked /store/me + delete
  const badAcct = await callApi(app, '/api/marketplace/store/payment-setup', {
    bankName: 'GTBank',
    accountNumber: '123',
    accountName: 'TM Supermarket',
    mode: 'direct',
  }, 'tok-seller');
  assert.equal(badAcct.status, 400);
  assert.equal(badAcct.data.code, 'VALIDATION_ACCOUNT_NUMBER_INVALID');

  const paySetup = await callApi(app, '/api/marketplace/store/payment-setup', {
    bankName: 'GTBank',
    accountNumber: '0123456789',
    accountName: 'TM Supermarket',
    providerType: 'bank',
    mode: 'direct',
    settlementCurrency: 'NGN',
  }, 'tok-seller');
  assert.equal(paySetup.status, 200);
  assert.equal(paySetup.data.store.accountLast4, '6789');
  assert.equal(paySetup.data.store.payoutAccountNumber, undefined);

  // Create published listing
  const listing = await callApi(app, '/api/marketplace/listings/save-manual', {
    type: 'Product',
    title: 'HDMI Splitter',
    publicPrice: 5000,
    category: 'Gadgets',
    isPublished: true,
    currency: 'NGN',
  }, 'tok-seller');
  assert.equal(listing.status, 200);
  const listingId = listing.data.listing.id;

  // Public shop MUST NOT expose payoutAccountNumber and scamAlertConfirmed MUST be false
  const shopRes = await callApi(app, '/api/marketplace/shop/listings', {});
  assert.equal(shopRes.status, 200);
  assert.equal(shopRes.data.listings.length, 1);
  assert.equal(shopRes.data.listings[0].payoutAccountNumber, undefined);
  assert.equal(shopRes.data.listings[0].storeScamAlertConfirmed, false);

  // 3. Protected Payment is blocked with Coming Soon
  const prot = await callApi(app, '/api/marketplace/orders/create', {
    storeId: 'ORG-SELLER',
    items: [{ listingId, quantity: 1 }],
    deliveryOption: 'Pickup',
    paymentMethod: 'PROTECTED_PAYMENT',
    buyerName: 'Buyer One',
    buyerPhone: '08099998888',
    buyerEmail: 'buyer@shop.com',
  }, 'tok-buyer');
  assert.equal(prot.status, 400);
  assert.equal(prot.data.code, 'PROTECTED_PAYMENT_COMING_SOON');

  // 4. Direct Bank Transfer Order -> AWAITING_PAYMENT with sellerBankDetails & escrow-ready fields
  const ord = await callApi(app, '/api/marketplace/orders/create', {
    storeId: 'ORG-SELLER',
    items: [{ listingId, quantity: 2 }],
    deliveryOption: 'Pickup',
    paymentMethod: 'DIRECT_BANK_TRANSFER',
    buyerName: 'Buyer One',
    buyerPhone: '08099998888',
    buyerEmail: 'buyer@shop.com',
    idempotencyKey: 'idem-direct-1',
  }, 'tok-buyer');
  assert.equal(ord.status, 200);
  assert.equal(ord.data.order.status, 'AWAITING_PAYMENT');
  assert.equal(ord.data.order.payment_method, 'DIRECT_BANK_TRANSFER');
  assert.equal(ord.data.order.escrow_status, 'NONE');
  assert.equal(ord.data.order.sellerBankDetails.accountNumber, '0123456789');
  const orderId = ord.data.order.id;

  // 5. Dual Acknowledgement permissions
  const sellerFakeSubmit = await callApi(app, '/api/marketplace/orders/submit-payment-proof', { orderId }, 'tok-seller');
  assert.equal(sellerFakeSubmit.status, 403);
  assert.equal(sellerFakeSubmit.data.code, 'BUYER_ONLY_ACTION');

  const buyerSubmit = await callApi(app, '/api/marketplace/orders/submit-payment-proof', {
    orderId,
    transferNote: 'Sent via GTBank mobile',
  }, 'tok-buyer');
  assert.equal(buyerSubmit.status, 200);
  assert.equal(buyerSubmit.data.order.status, 'PAYMENT_SUBMITTED');

  const buyerSelfConfirm = await callApi(app, '/api/marketplace/orders/confirm-payment-received', {
    orderId,
    decision: 'RECEIVED',
  }, 'tok-buyer');
  assert.equal(buyerSelfConfirm.status, 403);
  assert.equal(buyerSelfConfirm.data.code, 'SELLER_ONLY_ACTION');

  // Seller rejects without reason -> 400
  const noReason = await callApi(app, '/api/marketplace/orders/confirm-payment-received', {
    orderId,
    decision: 'NOT_RECEIVED',
    reason: '',
  }, 'tok-seller');
  assert.equal(noReason.status, 400);

  // Seller rejects with reason -> PAYMENT_REJECTED
  const rejected = await callApi(app, '/api/marketplace/orders/confirm-payment-received', {
    orderId,
    decision: 'NOT_RECEIVED',
    reason: 'Alert not received yet',
  }, 'tok-seller');
  assert.equal(rejected.status, 200);
  assert.equal(rejected.data.order.status, 'PAYMENT_REJECTED');

  // Buyer re-submits -> Seller confirms RECEIVED -> PAID -> PREPARING -> DISPATCHED
  await callApi(app, '/api/marketplace/orders/submit-payment-proof', { orderId }, 'tok-buyer');
  const paid = await callApi(app, '/api/marketplace/orders/confirm-payment-received', { orderId, decision: 'RECEIVED' }, 'tok-seller');
  assert.equal(paid.status, 200);
  assert.equal(paid.data.order.status, 'PAID');

  // Rating locked before completion
  const earlyRate = await callApi(app, '/api/marketplace/orders/rate', { orderId, rating: 5 }, 'tok-buyer');
  assert.equal(earlyRate.status, 400);
  assert.equal(earlyRate.data.code, 'RATING_LOCKED');

  await callApi(app, '/api/marketplace/orders/update-status', { orderId, status: 'PREPARING' }, 'tok-seller');
  await callApi(app, '/api/marketplace/orders/update-status', { orderId, status: 'DISPATCHED' }, 'tok-seller');

  // Buyer confirms Item Received -> COMPLETED
  const completed = await callApi(app, '/api/marketplace/orders/confirm-delivery', { orderId }, 'tok-buyer');
  assert.equal(completed.status, 200);
  assert.equal(completed.data.order.status, 'COMPLETED');

  // Rating now succeeds
  const rated = await callApi(app, '/api/marketplace/orders/rate', { orderId, rating: 5, comment: 'Fast pickup' }, 'tok-buyer');
  assert.equal(rated.status, 200);
  assert.equal(rated.data.order.buyerRating, 5);

  // 6. Reports, Appeals & Admin Scam Alert gating
  const rep = await callApi(app, '/api/marketplace/reports/create', {
    storeId: 'ORG-SELLER',
    category: 'fraud',
    description: 'Test report for appeal and admin review',
  }, 'tok-buyer');
  assert.equal(rep.status, 200);
  const reportId = rep.data.report.id;

  const nonTargetAppeal = await callApi(app, '/api/marketplace/reports/appeal', {
    reportId,
    appealText: 'Unauthorized appeal',
  }, 'tok-buyer');
  assert.equal(nonTargetAppeal.status, 403);

  const sellerAppeal = await callApi(app, '/api/marketplace/reports/appeal', {
    reportId,
    appealText: 'Here is our dispatch proof.',
  }, 'tok-seller');
  assert.equal(sellerAppeal.status, 200);
  assert.equal(sellerAppeal.data.report.appealStatus, 'SUBMITTED');

  const nonAdminReview = await callApi(app, '/api/marketplace/admin/reports/review', {
    reportId,
    status: 'Action Taken',
    action: 'CONFIRM_SCAM_ALERT',
  }, 'tok-buyer');
  assert.equal(nonAdminReview.status, 403);

  const adminConfirm = await callApi(app, '/api/marketplace/admin/reports/review', {
    reportId,
    status: 'Action Taken',
    action: 'CONFIRM_SCAM_ALERT',
    adminNote: 'Confirmed test fraud',
  }, 'tok-admin');
  assert.equal(adminConfirm.status, 200);

  // Delete payment setup
  const delPay = await callApi(app, '/api/marketplace/store/payment-delete', {}, 'tok-seller');
  assert.equal(delPay.status, 200);
  assert.equal(delPay.data.store.paymentSetupComplete, false);
});

test('SmartStock 1.2.1 UI & Offline Login Contracts: Safe-Area Sheets, 24-Step Tour, Offline Verifier, Clean Server Export', () => {
  const docsSrc = fs.readFileSync(path.join(__dirname, '..', 'app', 'documents.tsx'), 'utf8');
  assert.ok(docsSrc.includes('Math.max(insets.bottom, 16)'), 'documents.tsx modal sheets must use safe-area bottom padding');

  const tourSrc = fs.readFileSync(path.join(__dirname, '..', 'components', 'OnboardingWalkthrough.tsx'), 'utf8');
  assert.ok(tourSrc.includes('Step {stepIndex + 1} of {STEPS.length}'), 'Tour must display Step X of Y');
  assert.ok(tourSrc.includes('Open This Screen'), 'Tour must include Open This Screen button');
  assert.ok(tourSrc.includes('24. Profile & User Guide'), 'Tour must include all 24 steps');

  const invSrc = fs.readFileSync(path.join(__dirname, '..', 'services', 'inventoryService.ts'), 'utf8');
  assert.ok(invSrc.includes('saveOfflineCredentialVerifier') && invSrc.includes('verifyOfflineCredentials'));
  assert.ok(invSrc.includes('clearUserScopedCaches'), 'Account switching/logout must clear user-scoped caches');

  const srvApp = require('../backend/server');
  assert.equal(typeof srvApp, 'function');
});

test('Security Audit Hardening: Owner-only payment setup/delete, Staff blocked from company/store settings, Firestore anti-escalation & security headers', async () => {
  const db = createMockDb();
  const users = {
    'tok-owner': { uid: 'owner-1', org_id: 'ORG-SEC', email: 'owner@sec.com', role: 'Owner', profile: { fullName: 'Owner Sec' } },
    'tok-staff': { uid: 'staff-1', org_id: 'ORG-SEC', email: 'staff@sec.com', role: 'Staff', profile: { fullName: 'Staff Sec' } },
  };
  const app = createTestApp(db, users);

  // Staff cannot create store
  const staffStore = await callApi(app, '/api/marketplace/store/save', {
    name: 'Sec Shop',
    category: 'Supermarket',
    city: 'Lagos',
    area: 'Ikeja',
    whatsapp: '08068850871',
    deliveryOption: 'Pickup only',
  }, 'tok-staff');
  assert.equal(staffStore.status, 403);
  assert.equal(staffStore.data.code, 'OWNER_OR_ADMIN_REQUIRED');

  // Owner creates store
  const ownerStore = await callApi(app, '/api/marketplace/store/save', {
    name: 'Sec Shop',
    category: 'Supermarket',
    city: 'Lagos',
    area: 'Ikeja',
    whatsapp: '08068850871',
    deliveryOption: 'Pickup only',
  }, 'tok-owner');
  assert.equal(ownerStore.status, 200);

  // Staff cannot modify or delete payment setup
  const staffPay = await callApi(app, '/api/marketplace/store/payment-setup', {
    bankName: 'OPay',
    accountNumber: '8012345678',
    accountName: 'Staff Hijack',
    mode: 'direct',
  }, 'tok-staff');
  assert.equal(staffPay.status, 403);
  assert.equal(staffPay.data.code, 'OWNER_ONLY_ACTION');

  const staffDel = await callApi(app, '/api/marketplace/store/payment-delete', {}, 'tok-staff');
  assert.equal(staffDel.status, 403);
  assert.equal(staffDel.data.code, 'OWNER_ONLY_ACTION');

  // Firestore rules & server security headers check
  const rulesSrc = fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8');
  assert.ok(rulesSrc.includes("request.resource.data.role == 'Owner'"), 'firestore.rules must lock self-create role to Owner');
  assert.ok(rulesSrc.includes('isOwnerOrAdmin()'), 'firestore.rules must enforce Owner/Admin on company_settings');

  const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'backend', 'server.js'), 'utf8');
  assert.ok(serverSrc.includes('X-Content-Type-Options'), 'server.js must set security headers');
  assert.ok(serverSrc.includes('OWNER_OR_ADMIN_REQUIRED'), 'server.js /api/company/settings must block Staff');

  const mktSrc = fs.readFileSync(path.join(__dirname, '..', 'backend', 'marketplace.js'), 'utf8');
  assert.ok(!mktSrc.includes('[Marketplace Checkout Debug]'), 'Temporary checkout debug log must be removed');
});
