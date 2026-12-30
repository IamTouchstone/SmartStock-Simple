const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const { toSubunits, fromSubunits, getCurrencyDecimals, isPaystackCurrencySupported } = require(path.resolve(__dirname, '../backend/currency.js'));

function create121App() {
  const store = {
    users: new Map([
      ['uid-seller', { uid: 'uid-seller', org_id: 'ORG-S', role: 'Owner', fullName: 'Seller One', email: 'seller@one.com', preferredCurrency: 'NGN' }],
      ['uid-buyer', { uid: 'uid-buyer', org_id: 'ORG-B', role: 'Owner', fullName: 'Buyer One', email: 'buyer@one.com', preferredCurrency: 'USD' }],
    ]),
    stores: new Map([
      ['ORG-S', {
        id: 'ORG-S',
        ownerId: 'uid-seller',
        ownerEmail: 'seller@one.com',
        org_id: 'ORG-S',
        name: 'Global Store',
        category: 'Supermarket',
        city: 'Accra',
        area: 'Osu',
        whatsapp: '+233201111111',
        deliveryOption: 'Pickup only',
        currency: 'GHS',
        settlementCurrency: 'GHS',
        paymentSetupComplete: true,
        paystackSubaccountCode: 'ACCT_ghs_123',
        bankName: 'GCB Bank',
        accountLast4: '4321',
        accountName: 'Global Store Ltd',
      }],
      ['ORG-JPY', {
        id: 'ORG-JPY',
        ownerId: 'uid-seller-jpy',
        org_id: 'ORG-JPY',
        name: 'Tokyo Store',
        category: 'Gadgets',
        city: 'Tokyo',
        area: 'Shibuya',
        whatsapp: '+819011111111',
        deliveryOption: 'Pickup only',
        currency: 'JPY',
        settlementCurrency: 'JPY',
        paymentSetupComplete: false,
      }],
    ]),
    listings: new Map([
      ['list-ghs-1', {
        id: 'list-ghs-1',
        storeId: 'ORG-S',
        org_id: 'ORG-S',
        ownerId: 'uid-seller',
        inventoryItemId: null,
        title: 'Cocoa Butter',
        photoUrl: 'https://res.cloudinary.com/rv1pz3by/image/upload/v1/c1.jpg',
        imageUrl: 'https://res.cloudinary.com/rv1pz3by/image/upload/v1/c1.jpg',
        imageUrls: [
          'https://res.cloudinary.com/rv1pz3by/image/upload/v1/c1.jpg',
          'https://res.cloudinary.com/rv1pz3by/image/upload/v1/c2.jpg',
        ],
        currency: 'GHS',
        publicPrice: 50,
        priceOnRequest: false,
        category: 'Beauty',
        type: 'Product',
        city: 'Accra',
        area: 'Osu',
        stockStatus: 'In Stock',
        isPublished: true,
        cost: 20,
        profit: 30,
        supplier: 'Secret',
        quantity: 5,
      }],
      ['list-ngn-2', {
        id: 'list-ngn-2',
        storeId: 'ORG-S',
        org_id: 'ORG-S',
        ownerId: 'uid-seller',
        inventoryItemId: null,
        title: 'Legacy Naira Item',
        photoUrl: 'https://res.cloudinary.com/rv1pz3by/image/upload/v1/legacy.jpg',
        currency: 'NGN',
        publicPrice: 5000,
        priceOnRequest: false,
        category: 'Supermarket',
        type: 'Product',
        city: 'Accra',
        area: 'Osu',
        stockStatus: 'In Stock',
        isPublished: true,
      }],
      ['list-jpy-1', {
        id: 'list-jpy-1',
        storeId: 'ORG-JPY',
        org_id: 'ORG-JPY',
        ownerId: 'uid-seller-jpy',
        inventoryItemId: null,
        title: 'Camera Lens',
        currency: 'JPY',
        publicPrice: 15000,
        priceOnRequest: false,
        category: 'Gadgets',
        type: 'Product',
        city: 'Tokyo',
        area: 'Shibuya',
        stockStatus: 'In Stock',
        isPublished: true,
      }],
    ]),
    marketplace_orders: new Map([
      ['ord-hist-1', {
        id: 'ord-hist-1',
        reference: 'MKT-HIST-1',
        status: 'PAID',
        buyerId: 'uid-buyer',
        sellerId: 'uid-seller',
        sellerOrgId: 'ORG-S',
        storeId: 'ORG-S',
        storeName: 'Global Store',
        currency: 'NGN',
        items: [{ listingId: 'list-ngn-2', title: 'Legacy Naira Item', unitPrice: 5000, quantity: 1, lineTotal: 5000 }],
        total: 5000,
        createdAt: '2026-12-20T10:00:00.000Z',
      }],
    ]),
    activity_history: new Map(),
    activity_logs: new Map(),
  };

  let autoId = 1;
  const makeQuery = (map, filters = []) => ({
    where(field, _op, val) { return makeQuery(map, [...filters, { field, val }]); },
    limit() {
      return {
        async get() {
          const docs = [];
          for (const [k, v] of map.entries()) {
            if (filters.every((f) => v && v[f.field] === f.val)) {
              docs.push({ id: k, data: () => ({ ...v }) });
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
          };
        },
        where(f, o, v) { return makeQuery(map, [{ field: f, val: v }]); },
        limit() { return makeQuery(map, []).limit(); },
      };
    },
    async runTransaction(fn) {
      return await fn({
        async get(ref) { return await ref.get(); },
        set(ref, val, opts) { return ref.set(val, opts); },
      });
    },
  };

  const paystackCalls = [];
  const paystackFetchImpl = async (url, opts) => {
    const parsed = opts.body ? JSON.parse(opts.body) : null;
    paystackCalls.push({ url, method: opts.method, body: parsed });
    if (url.endsWith('/transaction/initialize')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ status: true, data: { authorization_url: `https://checkout.paystack.com/test/${parsed.reference}` } }),
      };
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
      if (tok === 'tok-seller') return { uid: 'uid-seller', org_id: 'ORG-S', role: 'Owner', email: 'seller@one.com', profile: store.users.get('uid-seller') };
      if (tok === 'tok-buyer') return { uid: 'uid-buyer', org_id: 'ORG-B', role: 'Owner', email: 'buyer@one.com', profile: store.users.get('uid-buyer') };
      throw new Error('NO_TOKEN');
    },
    handleRouteError: (res, e) => res.status(e.message === 'NO_TOKEN' ? 401 : 500).json({ ok: false, error: e.message }),
    paystackFetchImpl,
  }));

  return { app, store, paystackCalls };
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

test('SmartStock 1.2.1 Global Currency, Direct Seller Split & Multi-Photo (11 checks)', async () => {
  const prevSecret = process.env.PAYSTACK_SECRET_KEY;
  const prevComm = process.env.MARKETPLACE_COMMISSION_PERCENT;
  process.env.PAYSTACK_SECRET_KEY = 'sk_test_121_mock';
  process.env.MARKETPLACE_COMMISSION_PERCENT = '5';

  try {
    const { app, store, paystackCalls } = create121App();

    // 1. Subunit conversion for NGN/GHS/KES/USD vs zero-decimal JPY
    assert.equal(getCurrencyDecimals('NGN'), 2);
    assert.equal(getCurrencyDecimals('GHS'), 2);
    assert.equal(getCurrencyDecimals('JPY'), 0);
    assert.equal(toSubunits(50, 'GHS'), 5000);
    assert.equal(toSubunits(15000, 'JPY'), 15000);
    assert.equal(fromSubunits(15000, 'JPY'), 15000);
    assert.equal(isPaystackCurrencySupported('GHS'), true);
    assert.equal(isPaystackCurrencySupported('USD'), false);
    assert.equal(isPaystackCurrencySupported('JPY'), false);

    // 2. preferredCurrency saved/changed without altering historical orders
    const serverSrc = fs.readFileSync(path.resolve(__dirname, '../backend/server.js'), 'utf8');
    assert.ok(serverSrc.includes("'/api/auth/preferred-currency'"));
    assert.equal(store.marketplace_orders.get('ord-hist-1').currency, 'NGN');

    // 3. Shop currency change warning present in UI
    const storeUiSrc = fs.readFileSync(path.resolve(__dirname, '../app/marketplace-store.tsx'), 'utf8');
    assert.ok(storeUiSrc.includes('Existing listings keep their saved currency'));

    // 4. Listing currency snapshot preserved when creating listing
    const newList = await callApi(app, '/api/marketplace/listings/save-manual', {
      type: 'Product',
      title: 'Shea Butter',
      publicPrice: 80,
      priceOnRequest: false,
      category: 'Beauty',
      city: 'Accra',
      area: 'Osu',
      imageUrls: [
        'https://res.cloudinary.com/rv1pz3by/image/upload/v1/s1.jpg',
        'https://res.cloudinary.com/rv1pz3by/image/upload/v1/s2.jpg',
      ],
    }, 'tok-seller');
    assert.equal(newList.status, 200);
    assert.equal(newList.data.listing.currency, 'GHS');
    assert.equal(newList.data.listing.imageUrl, 'https://res.cloudinary.com/rv1pz3by/image/upload/v1/s1.jpg');
    assert.equal(newList.data.listing.imageUrls.length, 2);

    // 5. Cart rejects mixed currencies (backend & frontend service check)
    const mixedOrder = await callApi(app, '/api/marketplace/orders/create', {
      storeId: 'ORG-S',
      items: [
        { listingId: 'list-ghs-1', quantity: 1 },
        { listingId: 'list-ngn-2', quantity: 1 },
      ],
      deliveryOption: 'Pickup',
      buyerName: 'Buyer One',
      buyerPhone: '0241111111',
      buyerEmail: 'buyer@one.com',
    }, 'tok-buyer');
    assert.equal(mixedOrder.status, 400);
    assert.equal(mixedOrder.data.code, 'MULTI_CURRENCY_CART_NOT_ALLOWED');

    const svcSrc = fs.readFileSync(path.resolve(__dirname, '../services/marketplaceService.ts'), 'utf8');
    assert.ok(svcSrc.includes('currentCart.currency !== listingCurrency'));

    // 6. Checkout rejects unsupported currency (JPY) & seller currency mismatch (NGN listing under GHS subaccount)
    const jpyOrder = await callApi(app, '/api/marketplace/orders/create', {
      storeId: 'ORG-JPY',
      items: [{ listingId: 'list-jpy-1', quantity: 1 }],
      deliveryOption: 'Pickup',
      buyerName: 'Buyer One',
      buyerPhone: '0241111111',
      buyerEmail: 'buyer@one.com',
    }, 'tok-buyer');
    assert.equal(jpyOrder.status, 400);
    assert.equal(jpyOrder.data.code, 'UNSUPPORTED_PAYMENT_CURRENCY');

    const mismatchCurrOrder = await callApi(app, '/api/marketplace/orders/create', {
      storeId: 'ORG-S',
      items: [{ listingId: 'list-ngn-2', quantity: 1 }],
      deliveryOption: 'Pickup',
      buyerName: 'Buyer One',
      buyerPhone: '0241111111',
      buyerEmail: 'buyer@one.com',
    }, 'tok-buyer');
    assert.equal(mismatchCurrOrder.status, 400);
    assert.equal(mismatchCurrOrder.data.code, 'SELLER_CURRENCY_MISMATCH');

    // 7. Subaccount & split payload includes subaccount, currency, subunit amount, transaction_charge
    const okOrder = await callApi(app, '/api/marketplace/orders/create', {
      storeId: 'ORG-S',
      items: [{ listingId: 'list-ghs-1', quantity: 2 }], // 2 * 50 = 100 GHS = 10000 subunits; 5% = 500 subunits
      deliveryOption: 'Pickup',
      buyerName: 'Buyer One',
      buyerPhone: '0241111111',
      buyerEmail: 'buyer@one.com',
    }, 'tok-buyer');
    assert.equal(okOrder.status, 200);
    assert.equal(okOrder.data.order.currency, 'GHS');
    assert.equal(okOrder.data.order.commissionAmount, 5);
    assert.equal(okOrder.data.order.sellerAmount, 95);
    const initCall = paystackCalls.find((c) => c.url.endsWith('/transaction/initialize'));
    assert.equal(initCall.body.subaccount, 'ACCT_ghs_123');
    assert.equal(initCall.body.currency, 'GHS');
    assert.equal(initCall.body.amount, 10000);
    assert.equal(initCall.body.transaction_charge, 500);
    assert.equal(initCall.body.bearer, 'subaccount');

    // Backward compatibility: old 1.2.0 single-photo listing payload still accepted
    const oldListingCreate = await callApi(app, '/api/marketplace/listings/save-manual', {
      type: 'Product',
      title: 'Old 1.2.0 Listing',
      publicPrice: 40,
      priceOnRequest: false,
      category: 'Beauty',
      city: 'Accra',
      area: 'Osu',
      photoUrl: 'https://res.cloudinary.com/rv1pz3by/image/upload/v1/old120.jpg',
    }, 'tok-seller');
    assert.equal(oldListingCreate.status, 200);
    assert.equal(oldListingCreate.data.listing.photoUrl, 'https://res.cloudinary.com/rv1pz3by/image/upload/v1/old120.jpg');
    assert.deepEqual(oldListingCreate.data.listing.imageUrls, ['https://res.cloudinary.com/rv1pz3by/image/upload/v1/old120.jpg']);

    // Backward compatibility: expo-image-manipulator present in package.json
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'));
    assert.ok(pkg.dependencies['expo-image-manipulator']);

    // 8. Webhook wrong currency/amount rejected; duplicate safe
    const badCurrHook = {
      event: 'charge.success',
      data: { status: 'success', reference: okOrder.data.reference, amount: 10000, currency: 'NGN', subaccount: 'ACCT_ghs_123' },
    };
    const sig1 = crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(JSON.stringify(badCurrHook)).digest('hex');
    await callApi(app, '/api/marketplace/paystack/webhook', badCurrHook, null, { 'x-paystack-signature': sig1 });
    assert.equal(store.marketplace_orders.get(okOrder.data.order.id).status, 'PAYMENT_MISMATCH');

    // Reset to PENDING_PAYMENT and send matching GHS webhook twice
    store.marketplace_orders.get(okOrder.data.order.id).status = 'PENDING_PAYMENT';
    const goodHook = {
      event: 'charge.success',
      data: { status: 'success', reference: okOrder.data.reference, amount: 10000, currency: 'GHS', subaccount: 'ACCT_ghs_123' },
    };
    const sig2 = crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(JSON.stringify(goodHook)).digest('hex');
    const w1 = await callApi(app, '/api/marketplace/paystack/webhook', goodHook, null, { 'x-paystack-signature': sig2 });
    const w2 = await callApi(app, '/api/marketplace/paystack/webhook', goodHook, null, { 'x-paystack-signature': sig2 });
    assert.equal(w1.status, 200);
    assert.equal(w2.status, 200);
    assert.equal(store.marketplace_orders.get(okOrder.data.order.id).status, 'PAID');

    // 9. Public shop hides bank/subaccount/cost/profit/supplier/quantity/org_id/ownerId
    const shop = await callApi(app, '/api/marketplace/shop/listings', {});
    assert.equal(shop.status, 200);
    for (const l of shop.data.listings) {
      assert.equal('cost' in l, false);
      assert.equal('profit' in l, false);
      assert.equal('supplier' in l, false);
      assert.equal('quantity' in l, false);
      assert.equal('org_id' in l, false);
      assert.equal('ownerId' in l, false);
      assert.equal('paystackSubaccountCode' in l, false);
    }

    // 10. Multi-photo imageUrl/imageUrls and old single-image compatibility
    const legacy = shop.data.listings.find((l) => l.id === 'list-ngn-2');
    assert.equal(legacy.imageUrl, 'https://res.cloudinary.com/rv1pz3by/image/upload/v1/legacy.jpg');
    assert.deepEqual(legacy.imageUrls, ['https://res.cloudinary.com/rv1pz3by/image/upload/v1/legacy.jpg']);

    // 11. Version 1.2.1 / versionCode 19 / com.smartstock.app
    const appJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../app.json'), 'utf8'));
    assert.equal(appJson.expo.version, '1.2.1');
    assert.equal(appJson.expo.android.versionCode, 19);
    assert.equal(appJson.expo.android.package, 'com.smartstock.app');
  } finally {
    if (prevSecret === undefined) delete process.env.PAYSTACK_SECRET_KEY;
    else process.env.PAYSTACK_SECRET_KEY = prevSecret;
    if (prevComm === undefined) delete process.env.MARKETPLACE_COMMISSION_PERCENT;
    else process.env.MARKETPLACE_COMMISSION_PERCENT = prevComm;
  }
});
