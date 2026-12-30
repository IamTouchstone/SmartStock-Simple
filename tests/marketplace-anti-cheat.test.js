const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

function createAntiCheatApp() {
  const store = {
    users: new Map([
      ['uid-seller-a', { uid: 'uid-seller-a', org_id: 'ORG-A', role: 'Owner', fullName: 'Alpha Seller', email: 'AlphaOwner@Shop.com', phone: '+2348011111111' }],
      ['uid-staff-a', { uid: 'uid-staff-a', org_id: 'ORG-A', role: 'Staff', fullName: 'Alpha Staff', email: 'staff@shop.com' }],
      ['uid-buyer-1', { uid: 'uid-buyer-1', org_id: 'ORG-BUYER-1', role: 'Owner', fullName: 'Buyer One', email: 'buyer1@example.com', phone: '+2348099999999' }],
    ]),
    products: new Map([
      ['prod-a1', { id: 'prod-a1', sku: 'SKU-A1', name: 'Milo 400g', org_id: 'ORG-A', price: 3500, cost: 2200, profit: 1300, supplier: 'Nestle', total_stock: 10, safety_stock: 2, sales_count: 0 }],
    ]),
    inventory: new Map([
      ['ORG-A_SKU-A1_Main_Warehouse', { org_id: 'ORG-A', sku: 'SKU-A1', branch: 'Main Warehouse', quantity: 10 }],
    ]),
    stores: new Map([
      ['ORG-A', {
        id: 'ORG-A',
        ownerId: 'uid-seller-a',
        ownerEmail: 'alphaowner@shop.com',
        org_id: 'ORG-A',
        staffUids: ['uid-staff-a'],
        name: 'Alpha Shop',
        category: 'Supermarket',
        city: 'Lagos',
        area: 'Ikeja',
        whatsapp: '+2348011111111',
        deliveryOption: 'Both',
        deliveryFee: 1500,
        hasDeliveryFeeSet: true,
        paymentSetupComplete: true,
        paystackSubaccountCode: 'ACCT_alpha',
        isSuspended: false,
      }],
      ['ORG-NO-PAY', {
        id: 'ORG-NO-PAY',
        ownerId: 'uid-seller-b',
        org_id: 'ORG-B',
        name: 'NoPay Shop',
        category: 'Food',
        city: 'Lagos',
        area: 'Yaba',
        whatsapp: '+2348022222222',
        deliveryOption: 'Pickup only',
        paymentSetupComplete: false,
        isSuspended: false,
      }],
    ]),
    listings: new Map([
      ['list-a1', {
        id: 'list-a1',
        storeId: 'ORG-A',
        org_id: 'ORG-A',
        ownerId: 'uid-seller-a',
        inventoryItemId: 'SKU-A1',
        title: 'Milo 400g',
        publicPrice: 3500,
        priceOnRequest: false,
        category: 'Food',
        type: 'Product',
        city: 'Lagos',
        area: 'Ikeja',
        stockStatus: 'In Stock',
        isPublished: true,
        cost: 2200,
        profit: 1300,
        supplier: 'Secret',
        quantity: 10,
      }],
      ['list-unpub', {
        id: 'list-unpub',
        storeId: 'ORG-A',
        org_id: 'ORG-A',
        ownerId: 'uid-seller-a',
        title: 'Draft Item',
        publicPrice: 1000,
        priceOnRequest: false,
        category: 'Food',
        type: 'Product',
        stockStatus: 'In Stock',
        isPublished: false,
      }],
      ['list-oos', {
        id: 'list-oos',
        storeId: 'ORG-A',
        org_id: 'ORG-A',
        ownerId: 'uid-seller-a',
        title: 'OOS Item',
        publicPrice: 1000,
        priceOnRequest: false,
        category: 'Food',
        type: 'Product',
        stockStatus: 'Out of Stock',
        isPublished: true,
      }],
      ['list-nopay', {
        id: 'list-nopay',
        storeId: 'ORG-NO-PAY',
        org_id: 'ORG-B',
        ownerId: 'uid-seller-b',
        title: 'NoPay Item',
        publicPrice: 2000,
        priceOnRequest: false,
        category: 'Food',
        type: 'Product',
        stockStatus: 'In Stock',
        isPublished: true,
      }],
    ]),
    marketplace_orders: new Map(),
    marketplace_audit_logs: new Map(),
    marketplace_reports: new Map(),
    product_history: new Map(),
    activity_logs: new Map(),
  };

  let autoId = 1;
  const makeQuery = (map, filters = []) => ({
    where(field, _op, val) {
      return makeQuery(map, [...filters, { field, val }]);
    },
    limit() {
      return {
        async get() {
          const docs = [];
          for (const [k, v] of map.entries()) {
            const match = filters.every((f) => v && v[f.field] === f.val);
            if (match) {
              docs.push({
                id: k,
                ref: mockDb.collection('__ref__').docWithMap(map, k),
                data: () => ({ ...v }),
              });
            }
          }
          return { empty: docs.length === 0, docs };
        },
      };
    },
  });

  const mockDb = {
    collection(name) {
      const map = store[name] || (store[name] = new Map());
      return {
        doc(id) {
          const docId = id || `${name}-${autoId++}`;
          return {
            id: docId,
            async get() {
              const d = map.get(docId);
              return { exists: !!d, id: docId, data: () => (d ? { ...d } : undefined) };
            },
            async set(val, opts) {
              const prev = opts?.merge ? (map.get(docId) || {}) : {};
              map.set(docId, { ...prev, ...val });
            },
            async update(val) {
              const prev = map.get(docId) || {};
              map.set(docId, { ...prev, ...val });
            },
          };
        },
        docWithMap(targetMap, docId) {
          return {
            id: docId,
            async get() {
              const d = targetMap.get(docId);
              return { exists: !!d, id: docId, data: () => (d ? { ...d } : undefined) };
            },
            async set(val, opts) {
              const prev = opts?.merge ? (targetMap.get(docId) || {}) : {};
              targetMap.set(docId, { ...prev, ...val });
            },
            async update(val) {
              const prev = targetMap.get(docId) || {};
              targetMap.set(docId, { ...prev, ...val });
            },
          };
        },
        where(field, op, val) {
          return makeQuery(map, [{ field, val }]);
        },
        limit() {
          return makeQuery(map, []).limit();
        },
      };
    },
    async runTransaction(fn) {
      return await fn({
        async get(ref) { return await ref.get(); },
        set(ref, val, opts) { return ref.set(val, opts); },
        update(ref, val) { return ref.update(val); },
      });
    },
  };

  let initCount = 0;
  let nextVerifyResponse = null;
  const paystackFetchImpl = async (url, opts) => {
    if (url.endsWith('/transaction/initialize')) {
      initCount++;
      const parsed = JSON.parse(opts.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({ status: true, data: { authorization_url: `https://checkout.paystack.com/test/${parsed.reference}` } }),
      };
    }
    if (url.includes('/transaction/verify/')) {
      return { ok: true, status: 200, json: async () => nextVerifyResponse };
    }
    return { ok: true, status: 200, json: async () => ({ status: true, data: {} }) };
  };

  const express = require(path.resolve(__dirname, '../backend/node_modules/express'));
  const { createMarketplaceRouter } = require(path.resolve(__dirname, '../backend/marketplace.js'));
  const app = express();
  app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));
  app.use('/api/marketplace', createMarketplaceRouter({
    getDb: () => mockDb,
    verifyUser: async (req) => {
      const hdr = req.headers.authorization || '';
      const tok = hdr.startsWith('Bearer ') ? hdr.slice(7) : '';
      if (tok === 'tok-seller-a') return { uid: 'uid-seller-a', org_id: 'ORG-A', email: 'AlphaOwner@Shop.com', profile: store.users.get('uid-seller-a') };
      if (tok === 'tok-staff-a') return { uid: 'uid-staff-a', org_id: 'ORG-A', email: 'staff@shop.com', profile: store.users.get('uid-staff-a') };
      if (tok === 'tok-buyer-1') return { uid: 'uid-buyer-1', org_id: 'ORG-BUYER-1', email: 'buyer1@example.com', profile: store.users.get('uid-buyer-1') };
      if (tok === 'tok-diff-uid-same-org') return { uid: 'uid-other', org_id: 'ORG-A', email: 'other@other.com', profile: { org_id: 'ORG-A' } };
      throw new Error('NO_TOKEN');
    },
    handleRouteError: (res, e) => res.status(e.message === 'WRONG_ORG' ? 403 : e.message === 'NO_TOKEN' ? 401 : 500).json({ ok: false, error: e.message }),
    buildHistoryEntry: (_u, d) => d,
    paystackFetchImpl,
  }));

  return {
    app,
    store,
    getInitCount: () => initCount,
    setNextVerifyResponse: (v) => { nextVerifyResponse = v; },
  };
}

async function callApi(app, urlPath, body, token, extraHeaders = {}) {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...extraHeaders,
      },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('Marketplace Anti-Cheat & Anti-Scam Protection (14 checks)', async () => {
  const prevSecret = process.env.PAYSTACK_SECRET_KEY;
  const prevComm = process.env.MARKETPLACE_COMMISSION_PERCENT;
  process.env.PAYSTACK_SECRET_KEY = 'sk_test_anti_cheat';
  process.env.MARKETPLACE_COMMISSION_PERCENT = '5';

  try {
    const { app, store, getInitCount, setNextVerifyResponse } = createAntiCheatApp();

    const basePayload = {
      storeId: 'ORG-A',
      items: [{ listingId: 'list-a1', quantity: 2 }],
      deliveryOption: 'Delivery',
      buyerName: 'Legit Buyer',
      buyerPhone: '08099999999',
      buyerEmail: 'buyer1@example.com',
      buyerAddress: '10 Allen Ave',
    };

    // 1. Self purchase blocked by uid, org, staff, email, phone
    const selfUid = await callApi(app, '/api/marketplace/orders/create', basePayload, 'tok-seller-a');
    assert.equal(selfUid.status, 403);
    assert.equal(selfUid.data.code, 'SELF_PURCHASE_NOT_ALLOWED');

    const selfOrg = await callApi(app, '/api/marketplace/orders/create', basePayload, 'tok-diff-uid-same-org');
    assert.equal(selfOrg.status, 403);
    assert.equal(selfOrg.data.code, 'SELF_PURCHASE_NOT_ALLOWED');

    const selfStaff = await callApi(app, '/api/marketplace/orders/create', basePayload, 'tok-staff-a');
    assert.equal(selfStaff.status, 403);
    assert.equal(selfStaff.data.code, 'SELF_PURCHASE_NOT_ALLOWED');

    const selfEmail = await callApi(app, '/api/marketplace/orders/create', { ...basePayload, buyerEmail: 'alphaowner@SHOP.COM' }, 'tok-buyer-1');
    assert.equal(selfEmail.status, 403);
    assert.equal(selfEmail.data.code, 'SELF_PURCHASE_NOT_ALLOWED');

    const selfPhone = await callApi(app, '/api/marketplace/orders/create', { ...basePayload, buyerPhone: '08011111111' }, 'tok-buyer-1');
    assert.equal(selfPhone.status, 403);
    assert.equal(selfPhone.data.code, 'SELF_PURCHASE_NOT_ALLOWED');

    // 2. Frontend price tampering ignored, backend total used
    const tampered = await callApi(app, '/api/marketplace/orders/create', {
      ...basePayload,
      items: [{ listingId: 'list-a1', quantity: 2, unitPrice: 1, price: 1 }],
      total: 2,
      idempotencyKey: 'idem-order-1',
    }, 'tok-buyer-1');
    assert.equal(tampered.status, 200);
    assert.equal(tampered.data.order.total, 8500);
    assert.equal(tampered.data.order.amountKobo, 850000);

    // 5. Duplicate checkout idempotency key creates one order & initializes Paystack once
    const dupIdem = await callApi(app, '/api/marketplace/orders/create', {
      ...basePayload,
      idempotencyKey: 'idem-order-1',
    }, 'tok-buyer-1');
    assert.equal(dupIdem.status, 200);
    assert.equal(dupIdem.data.deduped, true);
    assert.equal(dupIdem.data.order.id, tampered.data.order.id);
    assert.equal(getInitCount(), 1);

    // 3. Unpublished and out of stock listing cannot checkout
    const unpub = await callApi(app, '/api/marketplace/orders/create', { ...basePayload, items: [{ listingId: 'list-unpub', quantity: 1 }] }, 'tok-buyer-1');
    assert.equal(unpub.status, 400);
    assert.equal(unpub.data.code, 'LISTING_UNPUBLISHED');

    const oos = await callApi(app, '/api/marketplace/orders/create', { ...basePayload, items: [{ listingId: 'list-oos', quantity: 1 }] }, 'tok-buyer-1');
    assert.equal(oos.status, 400);
    assert.equal(oos.data.code, 'OUT_OF_STOCK');

    // 4. Seller without payment setup cannot checkout
    const nopay = await callApi(app, '/api/marketplace/orders/create', { ...basePayload, deliveryOption: 'Pickup', items: [{ listingId: 'list-nopay', quantity: 1 }] }, 'tok-buyer-1');
    assert.equal(nopay.status, 400);
    assert.equal(nopay.data.code, 'SELLER_PAYMENT_NOT_CONFIGURED');

    const orderId = tampered.data.order.id;
    const reference = tampered.data.reference;

    // 7. Amount mismatch does not mark PAID
    setNextVerifyResponse({
      status: true,
      data: { status: 'success', reference, amount: 500, currency: 'NGN', subaccount: 'ACCT_alpha' },
    });
    const mismatchRes = await callApi(app, '/api/marketplace/orders/verify', { orderId, reference }, 'tok-buyer-1');
    assert.equal(mismatchRes.status, 400);
    assert.equal(mismatchRes.data.code, 'AMOUNT_MISMATCH');
    assert.equal(store.marketplace_orders.get(orderId).status, 'PAYMENT_MISMATCH');
    assert.equal(store.inventory.get('ORG-A_SKU-A1_Main_Warehouse').quantity, 10);

    // 6. Duplicate webhook deducts stock once
    const hookBody = {
      event: 'charge.success',
      data: { status: 'success', reference, amount: 850000, currency: 'NGN', subaccount: 'ACCT_alpha' },
    };
    const sig = crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(JSON.stringify(hookBody)).digest('hex');
    const h1 = await callApi(app, '/api/marketplace/paystack/webhook', hookBody, null, { 'x-paystack-signature': sig });
    const h2 = await callApi(app, '/api/marketplace/paystack/webhook', hookBody, null, { 'x-paystack-signature': sig });
    assert.equal(h1.status, 200);
    assert.equal(h2.status, 200);
    assert.equal(store.inventory.get('ORG-A_SKU-A1_Main_Warehouse').quantity, 8);
    assert.equal(store.marketplace_orders.get(orderId).deliveryCode, undefined); // plain code NEVER stored in Firestore

    // Move order to PREPARING -> OUT_FOR_DELIVERY
    const prep = await callApi(app, '/api/marketplace/orders/update-status', { orderId, status: 'PREPARING' }, 'tok-seller-a');
    assert.equal(prep.status, 200);
    const ofd = await callApi(app, '/api/marketplace/orders/update-status', { orderId, status: 'OUT_FOR_DELIVERY' }, 'tok-seller-a');
    assert.equal(ofd.status, 200);

    // 8. Seller cannot mark delivered without buyer code
    const directDel = await callApi(app, '/api/marketplace/orders/update-status', { orderId, status: 'DELIVERED' }, 'tok-seller-a');
    assert.equal(directDel.status, 403);
    assert.equal(directDel.data.code, 'DELIVERY_CONFIRMATION_REQUIRED');

    // 10 (fetch buyer code first, confirm seller orders don't have it)
    const sellerOrds = await callApi(app, '/api/marketplace/orders/seller', {}, 'tok-seller-a');
    assert.equal(sellerOrds.data.orders[0].deliveryCode, undefined);
    const buyerOrds = await callApi(app, '/api/marketplace/orders/buyer', {}, 'tok-buyer-1');
    const validCode = buyerOrds.data.orders[0].deliveryCode;
    assert.match(validCode, /^\d{6}$/);

    // 9. Wrong delivery code attempts limited to 5
    const wrongCode = validCode === '000000' ? '111111' : '000000';
    for (let i = 1; i <= 4; i++) {
      const bad = await callApi(app, '/api/marketplace/orders/confirm-delivery', { orderId, deliveryCode: wrongCode }, 'tok-seller-a');
      assert.equal(bad.status, 400);
      assert.equal(bad.data.code, 'INVALID_DELIVERY_CODE');
    }
    const locked = await callApi(app, '/api/marketplace/orders/confirm-delivery', { orderId, deliveryCode: wrongCode }, 'tok-seller-a');
    assert.equal(locked.status, 429);
    assert.equal(locked.data.code, 'DELIVERY_CODE_LOCKED');

    // Buyer regenerates code, then seller confirms delivery with new code
    const regen = await callApi(app, '/api/marketplace/orders/regenerate-delivery-code', { orderId }, 'tok-buyer-1');
    assert.equal(regen.status, 200);
    const newCode = regen.data.order.deliveryCode;
    const confirmed = await callApi(app, '/api/marketplace/orders/confirm-delivery', { orderId, deliveryCode: newCode }, 'tok-seller-a');
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.data.order.status, 'DELIVERED');

    // 11. Paid seller cancellation creates REFUND_REQUIRED
    const order2 = await callApi(app, '/api/marketplace/orders/create', { ...basePayload, idempotencyKey: 'idem-order-2' }, 'tok-buyer-1');
    const ord2Id = order2.data.order.id;
    const ref2 = order2.data.reference;
    setNextVerifyResponse({ status: true, data: { status: 'success', reference: ref2, amount: 850000, currency: 'NGN', subaccount: 'ACCT_alpha' } });
    await callApi(app, '/api/marketplace/orders/verify', { orderId: ord2Id, reference: ref2 }, 'tok-buyer-1');
    const cancelNoReason = await callApi(app, '/api/marketplace/orders/cancel', { orderId: ord2Id, reason: '' }, 'tok-seller-a');
    assert.equal(cancelNoReason.status, 400);
    const cancelPaid = await callApi(app, '/api/marketplace/orders/cancel', { orderId: ord2Id, reason: 'Out of stock damaged' }, 'tok-seller-a');
    assert.equal(cancelPaid.status, 200);
    assert.equal(cancelPaid.data.order.status, 'REFUND_REQUIRED');
    assert.equal(cancelPaid.data.order.refundRequired, true);

    // 12. Shop returns published listings, excludes private fields, UI labels Your Store
    const shopRes = await callApi(app, '/api/marketplace/shop/listings', {});
    assert.equal(shopRes.status, 200);
    for (const l of shopRes.data.listings) {
      assert.equal('cost' in l, false);
      assert.equal('profit' in l, false);
      assert.equal('supplier' in l, false);
      assert.equal('quantity' in l, false);
    }
    const hubSrc = fs.readFileSync(path.resolve(__dirname, '../app/marketplace.tsx'), 'utf8');
    assert.ok(hubSrc.includes('Your Store'));

    // 13. Marketplace label and debug toast fixes verified by code search
    const dashSrc = fs.readFileSync(path.resolve(__dirname, '../app/(tabs)/dashboard.tsx'), 'utf8');
    const svcSrc = fs.readFileSync(path.resolve(__dirname, '../services/marketplaceService.ts'), 'utf8');
    assert.ok(dashSrc.includes('numberOfLines={1} adjustsFontSizeToFit'));
    assert.equal(svcSrc.includes('console.error(`[Marketplace API]'), false);

    // 14. Existing store save, invoice draft, invoice issue, receipt create routes still mounted
    const serverSrc = fs.readFileSync(path.resolve(__dirname, '../backend/server.js'), 'utf8');
    const docsSrc = fs.readFileSync(path.resolve(__dirname, '../backend/documents.js'), 'utf8');
    const mktSrc = fs.readFileSync(path.resolve(__dirname, '../backend/marketplace.js'), 'utf8');
    assert.ok(mktSrc.includes("'/store/save'"));
    assert.ok(docsSrc.includes("'/invoices/save-draft'"));
    assert.ok(docsSrc.includes("'/invoices/issue'"));
    assert.ok(docsSrc.includes("'/receipts/create'"));
    assert.ok(serverSrc.includes("code: 'ROUTE_NOT_FOUND'"));
  } finally {
    if (prevSecret === undefined) delete process.env.PAYSTACK_SECRET_KEY;
    else process.env.PAYSTACK_SECRET_KEY = prevSecret;
    if (prevComm === undefined) delete process.env.MARKETPLACE_COMMISSION_PERCENT;
    else process.env.MARKETPLACE_COMMISSION_PERCENT = prevComm;
  }
});
