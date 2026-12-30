const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

function createFullMarketplaceAppWithMock() {
  const store = {
    users: new Map([
      ['uid-seller-a', { uid: 'uid-seller-a', org_id: 'ORG-A', role: 'Owner', fullName: 'Seller A' }],
      ['uid-seller-b', { uid: 'uid-seller-b', org_id: 'ORG-B', role: 'Owner', fullName: 'Seller B' }],
      ['uid-buyer-1', { uid: 'uid-buyer-1', org_id: 'ORG-BUYER-1', role: 'Owner', fullName: 'Buyer One' }],
      ['uid-buyer-2', { uid: 'uid-buyer-2', org_id: 'ORG-BUYER-2', role: 'Owner', fullName: 'Buyer Two' }],
    ]),
    products: new Map([
      ['prod-a1', { id: 'prod-a1', sku: 'SKU-A1', name: 'Milo 400g', org_id: 'ORG-A', price: 3500, cost: 2200, profit: 1300, supplier: 'Nestle', total_stock: 10, safety_stock: 2, sales_count: 0, category: 'Food' }],
    ]),
    inventory: new Map([
      ['ORG-A_SKU-A1_Main_Warehouse', { org_id: 'ORG-A', sku: 'SKU-A1', branch: 'Main Warehouse', quantity: 10 }],
    ]),
    stores: new Map([
      ['ORG-A', {
        id: 'ORG-A',
        ownerId: 'uid-seller-a',
        org_id: 'ORG-A',
        name: 'Alpha Shop',
        category: 'Supermarket',
        city: 'Lagos',
        area: 'Ikeja',
        whatsapp: '+2348011111111',
        deliveryOption: 'Both',
        deliveryFee: 1500,
        hasDeliveryFeeSet: true,
        paymentSetupComplete: true,
        paystackSubaccountCode: 'ACCT_sub_alpha',
        bankName: 'GTBank',
        bankCode: '058',
        accountLast4: '5678',
        accountName: 'Alpha Shop Ltd',
      }],
      ['ORG-B', {
        id: 'ORG-B',
        ownerId: 'uid-seller-b',
        org_id: 'ORG-B',
        name: 'Beta Shop',
        category: 'Gadgets',
        city: 'Lagos',
        area: 'Lekki',
        whatsapp: '+2348022222222',
        deliveryOption: 'Pickup only',
        paymentSetupComplete: false,
      }],
    ]),
    listings: new Map([
      ['inv_ORG-A_SKU-A1', {
        id: 'inv_ORG-A_SKU-A1',
        storeId: 'ORG-A',
        org_id: 'ORG-A',
        ownerId: 'uid-seller-a',
        inventoryItemId: 'SKU-A1',
        title: 'Milo 400g',
        photoUrl: null,
        publicPrice: 3500,
        priceOnRequest: false,
        category: 'Food',
        type: 'Product',
        description: 'Chocolate drink',
        city: 'Lagos',
        area: 'Ikeja',
        stockStatus: 'In Stock',
        isPublished: true,
        cost: 2200,
        profit: 1300,
        supplier: 'Secret Supplier',
        quantity: 10,
      }],
      ['man_ORG-B_1', {
        id: 'man_ORG-B_1',
        storeId: 'ORG-B',
        org_id: 'ORG-B',
        ownerId: 'uid-seller-b',
        inventoryItemId: null,
        title: 'USB-C Cable',
        photoUrl: null,
        publicPrice: 5000,
        priceOnRequest: false,
        category: 'Gadgets',
        type: 'Product',
        city: 'Lagos',
        area: 'Lekki',
        stockStatus: 'In Stock',
        isPublished: true,
      }],
      ['man_ORG-A_DRAFT', {
        id: 'man_ORG-A_DRAFT',
        storeId: 'ORG-A',
        org_id: 'ORG-A',
        ownerId: 'uid-seller-a',
        inventoryItemId: null,
        title: 'Hidden Draft Item',
        publicPrice: 9999,
        priceOnRequest: false,
        category: 'Food',
        type: 'Product',
        city: 'Lagos',
        area: 'Ikeja',
        stockStatus: 'In Stock',
        isPublished: false,
      }],
    ]),
    marketplace_orders: new Map(),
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
            async delete() {
              map.delete(docId);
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

  let nextVerifyResponse = null;
  const paystackCalls = [];
  const paystackFetchImpl = async (url, opts) => {
    paystackCalls.push({ url, method: opts.method, body: opts.body ? JSON.parse(opts.body) : null });
    if (url.endsWith('/transaction/initialize')) {
      const parsed = JSON.parse(opts.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: true,
          data: { authorization_url: `https://checkout.paystack.com/test/${parsed.reference}` },
        }),
      };
    }
    if (url.includes('/transaction/verify/')) {
      return {
        ok: true,
        status: 200,
        json: async () => nextVerifyResponse,
      };
    }
    return { ok: true, status: 200, json: async () => ({ status: true, data: {} }) };
  };

  const express = require(path.resolve(__dirname, '../backend/node_modules/express'));
  const { createMarketplaceRouter } = require(path.resolve(__dirname, '../backend/marketplace.js'));
  const app = express();
  app.use(express.json({
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  }));
  app.use('/api/marketplace', createMarketplaceRouter({
    getDb: () => mockDb,
    verifyUser: async (req) => {
      const hdr = req.headers.authorization || '';
      const tok = hdr.startsWith('Bearer ') ? hdr.slice(7) : '';
      if (tok === 'tok-seller-a') return { uid: 'uid-seller-a', org_id: 'ORG-A', role: 'Owner', profile: store.users.get('uid-seller-a') };
      if (tok === 'tok-seller-b') return { uid: 'uid-seller-b', org_id: 'ORG-B', role: 'Owner', profile: store.users.get('uid-seller-b') };
      if (tok === 'tok-buyer-1') return { uid: 'uid-buyer-1', org_id: 'ORG-BUYER-1', role: 'Owner', profile: store.users.get('uid-buyer-1') };
      if (tok === 'tok-buyer-2') return { uid: 'uid-buyer-2', org_id: 'ORG-BUYER-2', role: 'Owner', profile: store.users.get('uid-buyer-2') };
      throw new Error('NO_TOKEN');
    },
    handleRouteError: (res, e) => res.status(e.message === 'WRONG_ORG' ? 403 : e.message === 'NO_TOKEN' ? 401 : 500).json({ ok: false, error: e.message }),
    buildHistoryEntry: (_u, data) => data,
    paystackFetchImpl,
  }));

  return {
    app,
    store,
    paystackCalls,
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

test('Marketplace Buyer + Paystack Upgrade (12 required checks)', async () => {
  const prevSecret = process.env.PAYSTACK_SECRET_KEY;
  const prevComm = process.env.MARKETPLACE_COMMISSION_PERCENT;
  process.env.PAYSTACK_SECRET_KEY = 'sk_test_mock_secret';
  process.env.MARKETPLACE_COMMISSION_PERCENT = '5';

  try {
    const { app, store, paystackCalls, setNextVerifyResponse } = createFullMarketplaceAppWithMock();

    // 1. Marketplace Quick Action exists, standalone card removed
    const dashSrc = fs.readFileSync(path.resolve(__dirname, '../app/(tabs)/dashboard.tsx'), 'utf8');
    assert.ok(dashSrc.includes("router.push('/marketplace'"));
    assert.ok(dashSrc.includes('#E91E63'));
    assert.equal(dashSrc.includes('Sell on Marketplace'), false);

    // 2. Shop endpoint returns only published listings, no cost/profit/supplier/exact quantity
    const shopRes = await callApi(app, '/api/marketplace/shop/listings', {});
    assert.equal(shopRes.status, 200);
    assert.equal(shopRes.data.listings.length, 2);
    assert.equal(shopRes.data.listings.some((l) => l.id === 'man_ORG-A_DRAFT'), false);
    for (const l of shopRes.data.listings) {
      assert.equal('cost' in l, false);
      assert.equal('profit' in l, false);
      assert.equal('supplier' in l, false);
      assert.equal('quantity' in l, false);
    }

    // 3. Cart one-store rule enforced in marketplaceService & marketplace.tsx
    const svcSrc = fs.readFileSync(path.resolve(__dirname, '../services/marketplaceService.ts'), 'utf8');
    const hubSrc = fs.readFileSync(path.resolve(__dirname, '../app/marketplace.tsx'), 'utf8');
    assert.ok(svcSrc.includes('currentCart.storeId !== listing.storeId'));
    assert.ok(hubSrc.includes('Start new cart for'));

    // 4. Backend recalculates total and ignores wrong frontend price
    const createRes = await callApi(app, '/api/marketplace/orders/create', {
      storeId: 'ORG-A',
      items: [{ listingId: 'inv_ORG-A_SKU-A1', quantity: 2, unitPrice: 1, price: 1 }],
      total: 2,
      deliveryOption: 'Delivery',
      buyerName: 'Buyer One',
      buyerPhone: '08012345678',
      buyerEmail: 'buyer1@example.com',
      buyerAddress: '12 Allen Ave',
    }, 'tok-buyer-1');
    assert.equal(createRes.status, 200);
    // 2 * 3500 + 1500 = 8500 NGN = 850000 kobo
    assert.equal(createRes.data.order.subtotal, 7000);
    assert.equal(createRes.data.order.deliveryFee, 1500);
    assert.equal(createRes.data.order.total, 8500);
    assert.equal(createRes.data.order.amountKobo, 850000);
    const initCall = paystackCalls.find((c) => c.url.endsWith('/transaction/initialize'));
    assert.equal(initCall.body.amount, 850000);
    assert.equal(initCall.body.subaccount, 'ACCT_sub_alpha');

    // 5. Seller without payment setup cannot checkout
    const noPayRes = await callApi(app, '/api/marketplace/orders/create', {
      storeId: 'ORG-B',
      items: [{ listingId: 'man_ORG-B_1', quantity: 1 }],
      deliveryOption: 'Pickup',
      buyerName: 'Buyer One',
      buyerPhone: '08012345678',
      buyerEmail: 'buyer1@example.com',
    }, 'tok-buyer-1');
    assert.equal(noPayRes.status, 400);
    assert.equal(noPayRes.data.code, 'SELLER_PAYMENT_NOT_CONFIGURED');

    // 6. Order created PENDING_PAYMENT before payment
    const orderId = createRes.data.order.id;
    const reference = createRes.data.reference;
    assert.equal(createRes.data.order.status, 'PENDING_PAYMENT');
    assert.equal(store.marketplace_orders.get(orderId).status, 'PENDING_PAYMENT');

    // 7. Failed payment does not deduct stock
    setNextVerifyResponse({
      status: true,
      data: { status: 'failed', reference, amount: 850000, subaccount: 'ACCT_sub_alpha' },
    });
    const failVerify = await callApi(app, '/api/marketplace/orders/verify', { orderId, reference }, 'tok-buyer-1');
    assert.equal(failVerify.status, 400);
    assert.equal(store.marketplace_orders.get(orderId).status, 'PAYMENT_FAILED');
    assert.equal(store.inventory.get('ORG-A_SKU-A1_Main_Warehouse').quantity, 10);

    // 9. Amount mismatch does not mark PAID
    setNextVerifyResponse({
      status: true,
      data: { status: 'success', reference, amount: 100, subaccount: 'ACCT_sub_alpha' },
    });
    const mismatchVerify = await callApi(app, '/api/marketplace/orders/verify', { orderId, reference }, 'tok-buyer-1');
    assert.equal(mismatchVerify.status, 400);
    assert.equal(mismatchVerify.data.code, 'AMOUNT_MISMATCH');
    assert.equal(store.inventory.get('ORG-A_SKU-A1_Main_Warehouse').quantity, 10);

    // 8. Verified payment marks PAID and deducts stock once only, duplicate verify/webhook safe
    setNextVerifyResponse({
      status: true,
      data: { status: 'success', reference, amount: 850000, subaccount: 'ACCT_sub_alpha' },
    });
    const okVerify1 = await callApi(app, '/api/marketplace/orders/verify', { orderId, reference }, 'tok-buyer-1');
    assert.equal(okVerify1.status, 200);
    assert.equal(okVerify1.data.order.status, 'PAID');
    assert.equal(store.inventory.get('ORG-A_SKU-A1_Main_Warehouse').quantity, 8);

    // Duplicate verify
    const okVerify2 = await callApi(app, '/api/marketplace/orders/verify', { orderId, reference }, 'tok-buyer-1');
    assert.equal(okVerify2.status, 200);
    assert.equal(okVerify2.data.deduped, true);
    assert.equal(store.inventory.get('ORG-A_SKU-A1_Main_Warehouse').quantity, 8);

    // Duplicate webhook with valid HMAC SHA-512 signature
    const webhookPayload = {
      event: 'charge.success',
      data: { status: 'success', reference, amount: 850000, subaccount: 'ACCT_sub_alpha' },
    };
    const sig = crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(JSON.stringify(webhookPayload)).digest('hex');
    const hookRes = await callApi(app, '/api/marketplace/paystack/webhook', webhookPayload, null, { 'x-paystack-signature': sig });
    assert.equal(hookRes.status, 200);
    assert.equal(store.inventory.get('ORG-A_SKU-A1_Main_Warehouse').quantity, 8);

    // 10. Buyer cannot see another buyer's orders; Seller cannot see another seller's orders
    const b1Orders = await callApi(app, '/api/marketplace/orders/buyer', {}, 'tok-buyer-1');
    const b2Orders = await callApi(app, '/api/marketplace/orders/buyer', {}, 'tok-buyer-2');
    assert.equal(b1Orders.data.orders.length, 1);
    assert.equal(b2Orders.data.orders.length, 0);

    const sAOrders = await callApi(app, '/api/marketplace/orders/seller', {}, 'tok-seller-a');
    const sBOrders = await callApi(app, '/api/marketplace/orders/seller', {}, 'tok-seller-b');
    assert.equal(sAOrders.data.orders.length, 1);
    assert.equal(sBOrders.data.orders.length, 0);

    const crossStatus = await callApi(app, '/api/marketplace/orders/update-status', { orderId, status: 'PREPARING' }, 'tok-seller-b');
    assert.equal(crossStatus.status, 403);

    // 11. My Store separators use • not emoji
    const myStoreSrc = fs.readFileSync(path.resolve(__dirname, '../app/marketplace-store.tsx'), 'utf8');
    assert.ok(myStoreSrc.includes('{store.category} • {store.city}, {store.area}'));
    assert.ok(myStoreSrc.includes('WhatsApp: {store.whatsapp} • {store.deliveryOption}'));

    // 12. Existing invoice, receipt, marketplace store save routes still exist & unknown route returns JSON 404
    const serverSrc = fs.readFileSync(path.resolve(__dirname, '../backend/server.js'), 'utf8');
    const docsSrc = fs.readFileSync(path.resolve(__dirname, '../backend/documents.js'), 'utf8');
    const mktSrc = fs.readFileSync(path.resolve(__dirname, '../backend/marketplace.js'), 'utf8');
    assert.ok(docsSrc.includes("'/invoices/save-draft'"));
    assert.ok(docsSrc.includes("'/invoices/issue'"));
    assert.ok(docsSrc.includes("'/receipts/create'"));
    assert.ok(mktSrc.includes("'/store/save'"));
    assert.ok(serverSrc.includes("code: 'ROUTE_NOT_FOUND'"));
  } finally {
    if (prevSecret === undefined) delete process.env.PAYSTACK_SECRET_KEY;
    else process.env.PAYSTACK_SECRET_KEY = prevSecret;
    if (prevComm === undefined) delete process.env.MARKETPLACE_COMMISSION_PERCENT;
    else process.env.MARKETPLACE_COMMISSION_PERCENT = prevComm;
  }
});
