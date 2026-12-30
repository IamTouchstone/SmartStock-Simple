const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

function createMarketplaceAppWithMock() {
  const store = {
    users: new Map([
      ['uid-user-a', { uid: 'uid-user-a', org_id: 'ORG-ALPHA', role: 'Owner', fullName: 'Alice Owner' }],
      ['uid-user-b', { uid: 'uid-user-b', org_id: 'ORG-BETA', role: 'Owner', fullName: 'Bob Owner' }],
    ]),
    products: new Map([
      ['prod-1', { id: 'prod-1', sku: 'MILO-1', name: 'Milo 400g', org_id: 'ORG-ALPHA', price: 3200, cost: 2500, total_stock: 20, safety_stock: 5, category: 'Food' }],
      ['prod-2', { id: 'prod-2', sku: 'PEAK-1', name: 'Peak Milk', org_id: 'ORG-ALPHA', price: 2800, cost: 2100, total_stock: 3, safety_stock: 5, category: 'Food' }],
      ['prod-3', { id: 'prod-3', sku: 'SUGAR-1', name: 'Sugar 1kg', org_id: 'ORG-ALPHA', price: 1500, cost: 1100, total_stock: 0, safety_stock: 5, category: 'Food' }],
      ['prod-4', { id: 'prod-4', sku: 'RICE-1', name: 'Rice 50kg', org_id: 'ORG-ALPHA', price: 65000, cost: 55000, total_stock: 10, safety_stock: 2, category: 'Food' }],
      ['prod-5', { id: 'prod-5', sku: 'OIL-1', name: 'Veg Oil 5L', org_id: 'ORG-ALPHA', price: 12000, cost: 9500, total_stock: 8, safety_stock: 2, category: 'Food' }],
    ]),
    stores: new Map(),
    listings: new Map(),
  };
  let autoId = 1;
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
            async delete() {
              map.delete(docId);
            },
          };
        },
        where(field, _op, val) {
          return {
            limit() {
              return {
                async get() {
                  const docs = [];
                  for (const [k, v] of map.entries()) {
                    if (v && v[field] === val) docs.push({ id: k, data: () => ({ ...v }) });
                  }
                  return { docs };
                },
              };
            },
          };
        },
      };
    },
    async runTransaction(fn) {
      return await fn({
        async get(ref) { return await ref.get(); },
        set(ref, val, opts) { return ref.set(val, opts); },
      });
    },
  };

  const express = require(path.resolve(__dirname, '../backend/node_modules/express'));
  const { createMarketplaceRouter } = require(path.resolve(__dirname, '../backend/marketplace.js'));
  const app = express();
  app.use(express.json());
  app.use('/api/marketplace', createMarketplaceRouter({
    getDb: () => mockDb,
    verifyUser: async (req) => {
      const hdr = req.headers.authorization || '';
      const tok = hdr.startsWith('Bearer ') ? hdr.slice(7) : '';
      if (tok === 'tok-a') return { uid: 'uid-user-a', org_id: 'ORG-ALPHA', role: 'Owner', profile: store.users.get('uid-user-a') };
      if (tok === 'tok-b') return { uid: 'uid-user-b', org_id: 'ORG-BETA', role: 'Owner', profile: store.users.get('uid-user-b') };
      throw new Error('NO_TOKEN');
    },
    handleRouteError: (res, e) => res.status(e.message === 'WRONG_ORG' ? 403 : e.message === 'NO_TOKEN' ? 401 : 500).json({ ok: false, error: e.message }),
  }));
  return { app, store };
}

async function callApi(app, urlPath, body, token) {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('Marketplace MVP Steps 1-3: Store creation/edit, Inventory publish/unpublish, Bulk publish, Manual Service, Privacy & Isolation', async () => {
  const { app, store } = createMarketplaceAppWithMock();

  // Test 10: User with no store tapping Publish gets NO_STORE
  const noStorePub = await callApi(app, '/api/marketplace/listings/publish-inventory', {
    inventoryItemId: 'MILO-1',
    title: 'Milo 400g',
    publicPrice: 3200,
    isPublished: true,
    quantity: 20,
    lowStockThreshold: 5,
  }, 'tok-a');
  assert.equal(noStorePub.status, 400);
  assert.equal(noStorePub.data.error, 'NO_STORE');

  // Test 3: Create store -> persists on reopen
  const createStore = await callApi(app, '/api/marketplace/store/save', {
    name: 'Alpha Mart',
    category: 'Supermarket',
    city: 'Lagos',
    area: 'Ikeja',
    whatsapp: '+2348011112222',
    deliveryOption: 'Both',
  }, 'tok-a');
  assert.equal(createStore.status, 200);
  assert.equal(createStore.data.store.ownerId, 'uid-user-a');
  assert.equal(store.stores.size, 1);

  const reopen = await callApi(app, '/api/marketplace/store/me', {}, 'tok-a');
  assert.equal(reopen.status, 200);
  assert.equal(reopen.data.store.name, 'Alpha Mart');
  assert.equal(reopen.data.listings.length, 0);

  // Test 4: Edit store -> updates same store record, no duplicate store created
  const editStore = await callApi(app, '/api/marketplace/store/save', {
    name: 'Alpha Supermarket',
    category: 'Supermarket',
    city: 'Lagos',
    area: 'Victoria Island',
    whatsapp: '+2348011112222',
    deliveryOption: 'I deliver',
  }, 'tok-a');
  assert.equal(editStore.status, 200);
  assert.equal(editStore.data.store.name, 'Alpha Supermarket');
  assert.equal(store.stores.size, 1);

  // Test 5 & 9: Publish one inventory item -> appears in My Store, no cost/quantity leaked
  const pub1 = await callApi(app, '/api/marketplace/listings/publish-inventory', {
    inventoryItemId: 'MILO-1',
    title: 'Milo 400g',
    publicPrice: 3200,
    category: 'Food',
    quantity: 20,
    lowStockThreshold: 5,
    isPublished: true,
    cost: 2500, // attempt to inject cost -> must be stripped
  }, 'tok-a');
  assert.equal(pub1.status, 200);
  assert.equal(pub1.data.listing.isPublished, true);
  assert.equal(pub1.data.listing.stockStatus, 'In Stock');
  assert.equal(pub1.data.listing.views, 0);
  assert.equal(pub1.data.listing.whatsappClicks, 0);
  assert.equal(pub1.data.listing.cost, undefined);
  assert.equal(pub1.data.listing.quantity, undefined);

  // Test 6: Unpublish it -> inventory item still exists, no duplicates on repeat toggle
  const unpub1 = await callApi(app, '/api/marketplace/listings/publish-inventory', {
    inventoryItemId: 'MILO-1',
    title: 'Milo 400g',
    publicPrice: 3200,
    category: 'Food',
    quantity: 20,
    lowStockThreshold: 5,
    isPublished: false,
  }, 'tok-a');
  assert.equal(unpub1.status, 200);
  assert.equal(unpub1.data.listing.isPublished, false);
  assert.equal(store.products.has('prod-1'), true);
  assert.equal(store.listings.size, 1);

  // Test 7: Bulk publish 5 items -> count is 5, no duplicates on repeat
  const bulkItems = Array.from(store.products.values()).map((p) => ({
    inventoryItemId: p.sku,
    title: p.name,
    publicPrice: p.price,
    category: p.category,
    quantity: p.total_stock,
    lowStockThreshold: p.safety_stock,
  }));
  const bulk1 = await callApi(app, '/api/marketplace/listings/bulk-publish', { items: bulkItems }, 'tok-a');
  assert.equal(bulk1.status, 200);
  assert.equal(bulk1.data.publishedCount, 5);
  assert.equal(bulk1.data.failedCount, 0);

  const bulk2 = await callApi(app, '/api/marketplace/listings/bulk-publish', { items: bulkItems }, 'tok-a');
  assert.equal(bulk2.status, 200);
  assert.equal(bulk2.data.publishedCount, 5);
  assert.equal(store.listings.size, 5); // zero duplicates

  // Verify stockStatus rules: Low Stock (qty 3 <= 5) & Out of Stock (qty 0)
  const lowListing = Array.from(store.listings.values()).find((l) => l.inventoryItemId === 'PEAK-1');
  const outListing = Array.from(store.listings.values()).find((l) => l.inventoryItemId === 'SUGAR-1');
  assert.equal(lowListing.stockStatus, 'Low Stock');
  assert.equal(outListing.stockStatus, 'Out of Stock');

  // Test 8: Add Service listing, edit it, unpublish it, delete manual listing
  const svcCreate = await callApi(app, '/api/marketplace/listings/save-manual', {
    type: 'Service',
    title: 'Home AC Repair',
    priceOnRequest: true,
    category: 'Services',
    description: 'Fast AC servicing in Ikeja',
    city: 'Lagos',
    area: 'Ikeja',
    isPublished: true,
    clientId: 'svc-1',
  }, 'tok-a');
  assert.equal(svcCreate.status, 200);
  assert.equal(svcCreate.data.listing.inventoryItemId, null);
  assert.equal(svcCreate.data.listing.priceOnRequest, true);
  const svcId = svcCreate.data.listing.id;

  const svcEdit = await callApi(app, '/api/marketplace/listings/save-manual', {
    id: svcId,
    type: 'Service',
    title: 'Home & Office AC Repair',
    priceOnRequest: false,
    publicPrice: 15000,
    category: 'Services',
    city: 'Lagos',
    area: 'Ikeja',
    isPublished: true,
  }, 'tok-a');
  assert.equal(svcEdit.status, 200);
  assert.equal(svcEdit.data.listing.title, 'Home & Office AC Repair');
  assert.equal(svcEdit.data.listing.publicPrice, 15000);

  const svcUnpub = await callApi(app, '/api/marketplace/listings/toggle-publish', { id: svcId, isPublished: false }, 'tok-a');
  assert.equal(svcUnpub.status, 200);
  assert.equal(svcUnpub.data.listing.isPublished, false);

  // Cross-user isolation: User B cannot toggle or delete User A's listing
  const crossToggle = await callApi(app, '/api/marketplace/listings/toggle-publish', { id: svcId, isPublished: true }, 'tok-b');
  assert.equal(crossToggle.status, 403);

  const svcDelete = await callApi(app, '/api/marketplace/listings/delete', { id: svcId }, 'tok-a');
  assert.equal(svcDelete.status, 200);
  assert.equal(store.listings.has(svcId), false);

  // Verify privacy in My Store UI file (cost price is never referenced)
  const myStoreUi = fs.readFileSync(path.resolve(__dirname, '../app/marketplace-store.tsx'), 'utf8');
  assert.equal(myStoreUi.includes('.cost'), false);
  const dashUi = fs.readFileSync(path.resolve(__dirname, '../app/(tabs)/dashboard.tsx'), 'utf8');
  assert.ok(dashUi.includes("router.push('/marketplace'"));
  assert.equal(dashUi.includes('Sell on Marketplace'), false);
});
