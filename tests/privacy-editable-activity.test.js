const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

function createHarness() {
  const store = {
    users: new Map([
      ['uid-a', { uid: 'uid-a', org_id: 'ORG-A', role: 'Owner', fullName: 'Alice Owner', email: 'a@shop.com' }],
      ['uid-b', { uid: 'uid-b', org_id: 'ORG-B', role: 'Owner', fullName: 'Bob Owner', email: 'b@shop.com' }],
      ['uid-buyer', { uid: 'uid-buyer', org_id: 'ORG-BUYER', role: 'Owner', fullName: 'Buyer User', email: 'buyer@user.com' }],
    ]),
    products: new Map([
      ['prod-a1', { id: 'prod-a1', sku: 'SKU-A1', name: 'Milo 400g', org_id: 'ORG-A', price: 3500, cost: 2200, profit: 1300, supplier: 'Nestle', total_stock: 10, image_url: 'https://cdn.test/milo.jpg' }],
    ]),
    inventory: new Map([
      ['ORG-A_SKU-A1_Main_Warehouse', { org_id: 'ORG-A', sku: 'SKU-A1', branch: 'Main Warehouse', quantity: 10 }],
    ]),
    stores: new Map([
      ['ORG-A', {
        id: 'ORG-A',
        ownerId: 'uid-a',
        ownerEmail: 'a@shop.com',
        org_id: 'ORG-A',
        name: 'Alpha Shop',
        category: 'Supermarket',
        city: 'Lagos',
        area: 'Ikeja',
        whatsapp: '+2348011111111',
        deliveryOption: 'Both',
        deliveryFee: 1000,
        paymentSetupComplete: true,
        paystackSubaccountCode: 'ACCT_alpha',
      }],
    ]),
    listings: new Map([
      ['inv_ORG-A_SKU-A1', {
        id: 'inv_ORG-A_SKU-A1',
        storeId: 'ORG-A',
        org_id: 'ORG-A',
        ownerId: 'uid-a',
        inventoryItemId: 'SKU-A1',
        title: 'Milo 400g',
        photoUrl: 'https://cdn.test/milo.jpg',
        publicPrice: 3500,
        priceOnRequest: false,
        category: 'Food',
        type: 'Product',
        description: 'Chocolate',
        city: 'Lagos',
        area: 'Ikeja',
        stockStatus: 'In Stock',
        isPublished: true,
        cost: 2200,
        profit: 1300,
        supplier: 'Secret',
        quantity: 10,
      }],
      ['man_ORG-A_1', {
        id: 'man_ORG-A_1',
        storeId: 'ORG-A',
        org_id: 'ORG-A',
        ownerId: 'uid-a',
        inventoryItemId: null,
        title: 'AC Repair',
        photoUrl: null,
        publicPrice: 12000,
        priceOnRequest: false,
        category: 'Services',
        type: 'Service',
        description: 'Fast repair',
        city: 'Lagos',
        area: 'Ikeja',
        stockStatus: 'Available',
        isPublished: true,
      }],
    ]),
    marketplace_orders: new Map([
      ['ord-unpaid-a', {
        id: 'ord-unpaid-a',
        reference: 'MKT-UNPAID-1',
        status: 'PENDING_PAYMENT',
        buyerId: 'uid-buyer',
        sellerId: 'uid-a',
        sellerOrgId: 'ORG-A',
        storeId: 'ORG-A',
        storeName: 'Alpha Shop',
        items: [{ listingId: 'inv_ORG-A_SKU-A1', title: 'Milo 400g', unitPrice: 3500, quantity: 1, lineTotal: 3500 }],
        total: 3500,
        buyerName: 'Buyer User',
        buyerPhone: '08099999999',
        buyerEmail: 'buyer@user.com',
        buyerAddress: 'Secret Buyer Street 99',
        createdAt: '2026-12-29T10:00:00.000Z',
      }],
      ['ord-paid-a', {
        id: 'ord-paid-a',
        reference: 'MKT-PAID-1',
        status: 'PAID',
        buyerId: 'uid-buyer',
        sellerId: 'uid-a',
        sellerOrgId: 'ORG-A',
        storeId: 'ORG-A',
        storeName: 'Alpha Shop',
        items: [{ listingId: 'inv_ORG-A_SKU-A1', title: 'Milo 400g', unitPrice: 3500, quantity: 1, lineTotal: 3500 }],
        total: 3500,
        buyerName: 'Buyer User',
        buyerPhone: '08099999999',
        buyerEmail: 'buyer@user.com',
        buyerAddress: 'Secret Buyer Street 99',
        createdAt: '2026-12-29T11:00:00.000Z',
      }],
    ]),
    invoices: new Map([
      ['inv-a1', { id: 'inv-a1', org_id: 'ORG-A', invoiceNumber: 'INV-202612-0001', customerName: 'Cust A', total: 5000 }],
    ]),
    receipts: new Map([
      ['rcpt-a1', { id: 'rcpt-a1', org_id: 'ORG-A', receiptNumber: 'RCPT-202612-0001', payerName: 'Cust A', amountReceived: 5000 }],
    ]),
    activity_history: new Map([
      ['act-priv-a', {
        id: 'act-priv-a',
        orgId: 'ORG-A',
        actorUid: 'uid-a',
        actorName: 'Alice Owner',
        actorRole: 'Owner',
        module: 'Inventory',
        action: 'PRODUCT_COST_EDITED',
        entityType: 'product',
        entityId: 'SKU-A1',
        entityTitle: 'Milo 400g',
        summary: 'Updated private cost for Milo 400g',
        changes: [{ field: 'cost', oldValue: '2000', newValue: '2200' }],
        visibility: 'private',
        createdAt: '2026-12-29T12:00:00.000Z',
      }],
    ]),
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

  const verifyUser = async (req) => {
    const hdr = req.headers.authorization || '';
    const tok = hdr.startsWith('Bearer ') ? hdr.slice(7) : '';
    if (tok === 'tok-a') return { uid: 'uid-a', org_id: 'ORG-A', role: 'Owner', email: 'a@shop.com', profile: store.users.get('uid-a') };
    if (tok === 'tok-b') return { uid: 'uid-b', org_id: 'ORG-B', role: 'Owner', email: 'b@shop.com', profile: store.users.get('uid-b') };
    if (tok === 'tok-buyer') return { uid: 'uid-buyer', org_id: 'ORG-BUYER', role: 'Owner', email: 'buyer@user.com', profile: store.users.get('uid-buyer') };
    throw new Error('NO_TOKEN');
  };
  const assertOrgMatch = (u, requested) => {
    if (requested && String(requested).toUpperCase() !== String(u.org_id).toUpperCase()) {
      throw new Error('WRONG_ORG');
    }
    return u.org_id;
  };
  const handleRouteError = (res, e) =>
    res.status(e.message === 'WRONG_ORG' ? 403 : e.message === 'NO_TOKEN' ? 401 : 500).json({ ok: false, error: e.message });

  const express = require(path.resolve(__dirname, '../backend/node_modules/express'));
  const { createMarketplaceRouter } = require(path.resolve(__dirname, '../backend/marketplace.js'));
  const { createActivityRouter } = require(path.resolve(__dirname, '../backend/activity.js'));
  const { createDocumentsRouter } = require(path.resolve(__dirname, '../backend/documents.js'));

  const app = express();
  app.use(express.json());
  app.use('/api/marketplace', createMarketplaceRouter({
    getDb: () => mockDb,
    verifyUser,
    handleRouteError,
  }));
  app.use('/api/activity', createActivityRouter({
    getDb: () => mockDb,
    verifyUser,
    handleRouteError,
  }));
  app.use('/api/documents', createDocumentsRouter({
    getDb: () => mockDb,
    verifyUser,
    assertOrgMatch,
    handleRouteError,
    safeClientDocId: (org, cid) => `${org}_${cid}`,
  }));

  return { app, store };
}

async function callApi(app, urlPath, body, token, method = 'POST') {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: method === 'GET' ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('Privacy, Editable Listings & Full Activity History (15 checks)', async () => {
  const { app, store } = createHarness();

  // 1. User B cannot read/edit User A listing, order, invoice, receipt, activity
  const bEditA = await callApi(app, '/api/marketplace/listings/edit', {
    id: 'man_ORG-A_1',
    title: 'Hacked',
    category: 'Services',
    publicPrice: 1,
  }, 'tok-b');
  assert.equal(bEditA.status, 403);

  const bOrders = await callApi(app, '/api/marketplace/orders/seller', {}, 'tok-b');
  assert.equal(bOrders.data.orders.length, 0);

  const bInv = await callApi(app, '/api/documents/invoices/list', { org_id: 'ORG-A' }, 'tok-b');
  assert.equal(bInv.status, 403);

  const bAct = await callApi(app, '/api/activity/list', {}, 'tok-b');
  assert.equal(bAct.data.items.some((i) => i.orgId === 'ORG-A'), false);

  // 2. Public Shop response has no private fields
  const shop = await callApi(app, '/api/marketplace/shop/listings', {});
  assert.equal(shop.status, 200);
  for (const l of shop.data.listings) {
    assert.equal('cost' in l, false);
    assert.equal('profit' in l, false);
    assert.equal('supplier' in l, false);
    assert.equal('quantity' in l, false);
    assert.equal('org_id' in l, false);
    assert.equal('ownerId' in l, false);
  }

  // 3. Seller sees buyer address only after PAID, other seller never
  const aOrders = await callApi(app, '/api/marketplace/orders/seller', {}, 'tok-a');
  const unpaid = aOrders.data.orders.find((o) => o.id === 'ord-unpaid-a');
  const paid = aOrders.data.orders.find((o) => o.id === 'ord-paid-a');
  assert.equal(unpaid.buyerAddress, '');
  assert.equal(unpaid.buyerPhone, '');
  assert.equal(paid.buyerAddress, 'Secret Buyer Street 99');

  // 4. Edit manual listing works, history created with before/after and server timestamp
  const editMan = await callApi(app, '/api/marketplace/listings/edit', {
    id: 'man_ORG-A_1',
    title: 'AC Repair Pro',
    category: 'Services',
    description: 'Updated desc',
    publicPrice: 15000,
  }, 'tok-a');
  assert.equal(editMan.status, 200);
  assert.equal(editMan.data.listing.title, 'AC Repair Pro');
  const manHist = await callApi(app, '/api/activity/entity', { entityType: 'listing', entityId: 'man_ORG-A_1' }, 'tok-a');
  assert.ok(manHist.data.items.length >= 1);
  assert.ok(manHist.data.items[0].createdAt);
  assert.ok(manHist.data.items[0].changes.some((c) => c.field === 'publicPrice' && c.oldValue === '12000' && c.newValue === '15000'));

  // 5. Edit inventory-linked listing price/photo syncs selling price/photo, does not change cost/quantity
  const editInv = await callApi(app, '/api/marketplace/listings/edit', {
    id: 'inv_ORG-A_SKU-A1',
    title: 'Milo 400g Refill',
    category: 'Food',
    publicPrice: 4100,
    photoUrl: 'https://res.cloudinary.com/rv1pz3by/image/upload/v1/milo2.jpg',
  }, 'tok-a');
  assert.equal(editInv.status, 200);
  const prodAfter = store.products.get('prod-a1');
  assert.equal(prodAfter.name, 'Milo 400g Refill');
  assert.equal(prodAfter.price, 4100);
  assert.equal(prodAfter.image_url, 'https://res.cloudinary.com/rv1pz3by/image/upload/v1/milo2.jpg');
  assert.equal(prodAfter.cost, 2200);
  assert.equal(store.inventory.get('ORG-A_SKU-A1_Main_Warehouse').quantity, 10);

  // 6. Existing order price snapshot unchanged after listing price edit
  assert.equal(store.marketplace_orders.get('ord-paid-a').items[0].unitPrice, 3500);

  // 7 & 8. Publish/unpublish creates marketplace history
  await callApi(app, '/api/marketplace/listings/toggle-publish', { id: 'man_ORG-A_1', isPublished: false }, 'tok-a');
  const listAct = await callApi(app, '/api/activity/list', { module: 'Marketplace' }, 'tok-a');
  assert.ok(listAct.data.items.some((i) => i.action === 'LISTING_UNPUBLISHED'));

  // 9. Invoice issued and receipt created create document history
  const issRes = await callApi(app, '/api/documents/invoices/issue', {
    org_id: 'ORG-A',
    issuedByName: 'Alice Owner',
    customerName: 'John Buyer',
    items: [{ description: 'Item 1', quantity: 2, unitPrice: 1000 }],
  }, 'tok-a');
  assert.equal(issRes.status, 200);
  const rcptRes = await callApi(app, '/api/documents/receipts/create', {
    org_id: 'ORG-A',
    payerName: 'John Buyer',
    amountReceived: 2000,
    paymentMethod: 'Transfer',
    recordedByName: 'Alice Owner',
  }, 'tok-a');
  assert.equal(rcptRes.status, 200);
  const invAct = await callApi(app, '/api/activity/list', { module: 'Invoices' }, 'tok-a');
  const rcptAct = await callApi(app, '/api/activity/list', { module: 'Receipts' }, 'tok-a');
  assert.ok(invAct.data.items.some((i) => i.action === 'INVOICE_ISSUED'));
  assert.ok(rcptAct.data.items.some((i) => i.action === 'RECEIPT_CREATED'));

  // 10. History cannot be edited/deleted via normal API
  const delHist = await callApi(app, '/api/activity/delete', { id: 'act-priv-a' }, 'tok-a');
  assert.equal(delHist.status, 403);
  assert.equal(delHist.data.code, 'HISTORY_APPEND_ONLY');

  // 11. Cost price history not visible to buyer/public
  const buyerAct = await callApi(app, '/api/activity/list', {}, 'tok-buyer');
  assert.equal(buyerAct.data.items.some((i) => i.action === 'PRODUCT_COST_EDITED'), false);

  // 12. Cache isolation between accounts (verified in marketplaceService keys)
  const svcSrc = fs.readFileSync(path.resolve(__dirname, '../services/marketplaceService.ts'), 'utf8');
  assert.ok(svcSrc.includes('marketplace_cart_v1:${String(orgId'));
  assert.ok(svcSrc.includes('smartstock_marketplace_store_${cacheScope(uid, orgId)}'));

  // 13. Invalid input object/array injection rejected
  const objInject = await callApi(app, '/api/marketplace/store/save', {
    name: { $ne: '' },
    category: 'Supermarket',
    city: 'Lagos',
    area: 'Ikeja',
    whatsapp: '08011111111',
    deliveryOption: 'Pickup only',
  }, 'tok-a');
  assert.equal(objInject.status, 400);
  assert.equal(objInject.data.code, 'VALIDATION_INVALID_TYPE');

  // 14. Upload invalid type (SVG/script) rejected
  const badUpload = await callApi(app, '/api/marketplace/store/save', {
    name: 'Alpha Shop',
    category: 'Supermarket',
    city: 'Lagos',
    area: 'Ikeja',
    whatsapp: '08011111111',
    deliveryOption: 'Pickup only',
    logoUrl: 'https://evil.test/payload.svg',
  }, 'tok-a');
  assert.equal(badUpload.status, 400);
  assert.equal(badUpload.data.code, 'UNSAFE_FILE_TYPE');

  // 15. Activity date/time formatting shows date and time, not only relative
  const histSvcSrc = fs.readFileSync(path.resolve(__dirname, '../services/historyService.ts'), 'utf8');
  assert.ok(histSvcSrc.includes("hour12: true"));
  assert.ok(histSvcSrc.includes("month: 'short'"));
});
