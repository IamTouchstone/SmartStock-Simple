const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const http = require('node:http');

function loadLpoAppWithMock() {
  const store = {
    users: new Map([
      ['uid-owner-a', { uid: 'uid-owner-a', org_id: 'ORG-ALPHA', role: 'Owner', fullName: 'Alice Owner' }],
      ['uid-owner-b', { uid: 'uid-owner-b', org_id: 'ORG-BETA', role: 'Owner', fullName: 'Bob Owner' }],
    ]),
    lpos: new Map([
      ['LPO-ALPHA-001', {
        id: 'lpo-1',
        orgId: 'ORG-ALPHA',
        lpoNumber: 'LPO-ALPHA-001',
        shareToken: 'tok-valid-alpha-1',
        status: 'Sent',
        supplierName: 'Nestle Distributors',
        items: [{ id: '1', name: 'Milo 400g', quantity: 10, unitPrice: 2000, total: 20000 }],
        subtotal: 20000,
        deliveryFee: 0,
        discount: 0,
        grandTotal: 20000,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        history: [{ at: new Date().toISOString(), status: 'Sent', byName: 'Alice Owner', note: 'Sent' }],
      }],
      ['LPO-ALPHA-LEGACY', {
        id: 'lpo-legacy',
        orgId: 'ORG-ALPHA',
        lpoNumber: 'LPO-ALPHA-LEGACY',
        shareToken: 'tok-legacy-alpha-1',
        status: 'Sent',
        supplierName: 'Legacy Supplier',
        items: [{ id: '1', name: 'Rice', quantity: 5, unitPrice: 1000, total: 5000 }],
        subtotal: 5000,
        deliveryFee: 0,
        discount: 0,
        grandTotal: 5000,
        createdAt: '2025-01-01T00:00:00.000Z',
        updatedAt: '2025-01-01T00:00:00.000Z',
        history: [],
      }],
      ['LPO-ALPHA-EXPIRED', {
        id: 'lpo-2',
        orgId: 'ORG-ALPHA',
        lpoNumber: 'LPO-ALPHA-EXPIRED',
        shareToken: 'tok-expired-1',
        status: 'Sent',
        supplierName: 'Old Supplier',
        items: [{ id: '1', name: 'Sugar', quantity: 5, unitPrice: 1000, total: 5000 }],
        subtotal: 5000,
        deliveryFee: 0,
        discount: 0,
        grandTotal: 5000,
        shareExpiresAt: '2020-01-01T00:00:00.000Z',
        createdAt: '2019-12-01T00:00:00.000Z',
        updatedAt: '2019-12-01T00:00:00.000Z',
        history: [],
      }],
    ]),
  };

  const mockAdmin = {
    apps: [{}],
    initializeApp() {},
    credential: { cert: (c) => c },
    auth() {
      return {
        async verifyIdToken(token) {
          if (token === 'token-owner-a') return { uid: 'uid-owner-a', email: 'alice@alpha.com' };
          if (token === 'token-owner-b') return { uid: 'uid-owner-b', email: 'bob@beta.com' };
          const err = new Error('Invalid Firebase ID token');
          err.code = 'auth/invalid-id-token';
          throw err;
        },
      };
    },
    firestore() {
      return {
        collection(name) {
          const map = store[name] || (store[name] = new Map());
          return {
            doc(id) {
              return {
                id,
                async get() {
                  const data = map.get(id);
                  return { exists: !!data, id, data: () => (data ? { ...data } : undefined) };
                },
                async set(val, opts) {
                  const prev = opts?.merge ? (map.get(id) || {}) : {};
                  map.set(id, { ...prev, ...val });
                },
              };
            },
          };
        },
      };
    },
  };

  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'firebase-admin') return mockAdmin;
    return originalLoad.apply(this, arguments);
  };

  const lpoPath = path.resolve(__dirname, '../backend/lpo.js');
  delete require.cache[lpoPath];
  const lpoHandler = require(lpoPath);
  Module._load = originalLoad;

  const express = require(path.resolve(__dirname, '../backend/node_modules/express'));
  const app = express();
  app.use(express.json());
  app.use('/api/lpo', lpoHandler);

  return { app, store };
}

async function callLpo(app, method, urlPath, body, token) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('LPO endpoints enforce auth, org isolation, token expiry, and strict public supplier transitions', async () => {
  const { app, store } = loadLpoAppWithMock();

  // 1. Unauthenticated POST /api/lpo -> 401 NO_TOKEN
  const noAuthPost = await callLpo(app, 'POST', '/api/lpo', {
    lpoNumber: 'LPO-NEW-1',
    orgId: 'ORG-ALPHA',
    shareToken: 'tok-1',
    supplierName: 'Supplier X',
    items: [{ name: 'Item', quantity: 1, unitPrice: 100 }],
  });
  assert.equal(noAuthPost.status, 401);
  assert.equal(noAuthPost.data.error, 'NO_TOKEN');

  // 2. Invalid token POST /api/lpo -> 401 INVALID_TOKEN
  const badAuthPost = await callLpo(app, 'POST', '/api/lpo', {
    lpoNumber: 'LPO-NEW-1',
    orgId: 'ORG-ALPHA',
    shareToken: 'tok-1',
    supplierName: 'Supplier X',
    items: [{ name: 'Item', quantity: 1, unitPrice: 100 }],
  }, 'bad-jwt');
  assert.equal(badAuthPost.status, 401);
  assert.equal(badAuthPost.data.error, 'INVALID_TOKEN');

  // 3. Cross-org overwrite via POST /api/lpo -> 403 WRONG_ORG
  const crossOrgOverwrite = await callLpo(app, 'POST', '/api/lpo', {
    lpoNumber: 'LPO-ALPHA-001',
    orgId: 'ORG-BETA',
    shareToken: 'tok-hijack',
    supplierName: 'Hijacker',
    items: [{ name: 'Item', quantity: 1, unitPrice: 1 }],
  }, 'token-owner-b');
  assert.equal(crossOrgOverwrite.status, 403);
  assert.equal(crossOrgOverwrite.data.error, 'WRONG_ORG');
  assert.equal(store.lpos.get('LPO-ALPHA-001').shareToken, 'tok-valid-alpha-1');

  // 4. Fake Authorization header on PATCH /api/lpo -> 401 INVALID_TOKEN (cannot bypass PUBLIC_ALLOWED)
  const fakeAuthPatch = await callLpo(app, 'PATCH', '/api/lpo', {
    lpoNumber: 'LPO-ALPHA-001',
    shareToken: 'tok-valid-alpha-1',
    to: 'Paid',
    byName: 'Attacker',
  }, 'fake-bearer-token');
  assert.equal(fakeAuthPatch.status, 401);
  assert.equal(fakeAuthPatch.data.error, 'INVALID_TOKEN');

  // 5. Cross-org authenticated PATCH /api/lpo -> 403 WRONG_ORG
  const crossOrgPatch = await callLpo(app, 'PATCH', '/api/lpo', {
    lpoNumber: 'LPO-ALPHA-001',
    to: 'Accepted',
    byName: 'Bob Owner',
  }, 'token-owner-b');
  assert.equal(crossOrgPatch.status, 403);
  assert.equal(crossOrgPatch.data.error, 'WRONG_ORG');

  // 6a. Legacy valid link (>30 days old without shareExpiresAt) remains valid
  const legacyGet = await callLpo(app, 'GET', '/api/lpo?lpoNumber=LPO-ALPHA-LEGACY&token=tok-legacy-alpha-1');
  assert.equal(legacyGet.status, 200);
  assert.equal(legacyGet.data.lpo.lpoNumber, 'LPO-ALPHA-LEGACY');

  // 6b. Expired share token GET /api/lpo -> 404
  const expiredGet = await callLpo(app, 'GET', '/api/lpo?lpoNumber=LPO-ALPHA-EXPIRED&token=tok-expired-1');
  assert.equal(expiredGet.status, 404);

  // 7. Invalid share token GET /api/lpo -> 404
  const wrongTokenGet = await callLpo(app, 'GET', '/api/lpo?lpoNumber=LPO-ALPHA-001&token=wrong-token');
  assert.equal(wrongTokenGet.status, 404);

  // 8. Valid public GET /api/lpo -> 200
  const validGet = await callLpo(app, 'GET', '/api/lpo?lpoNumber=LPO-ALPHA-001&token=tok-valid-alpha-1');
  assert.equal(validGet.status, 200);
  assert.equal(validGet.data.lpo.lpoNumber, 'LPO-ALPHA-001');

  // 9. Valid public supplier acceptance (Sent -> Accepted) ignores injected invoice/payment fields
  const acceptRes = await callLpo(app, 'PATCH', '/api/lpo', {
    lpoNumber: 'LPO-ALPHA-001',
    shareToken: 'tok-valid-alpha-1',
    to: 'Accepted',
    byName: 'Supplier Rep',
    note: 'Confirmed stock available',
    invoiceAmount: 9999999,
    paymentReference: 'FAKE-PAID',
  });
  assert.equal(acceptRes.status, 200);
  assert.equal(acceptRes.data.lpo.status, 'Accepted');
  assert.equal(acceptRes.data.lpo.invoiceAmount, undefined);
  assert.equal(acceptRes.data.lpo.paymentReference, undefined);

  // 10. Public supplier cannot transition Accepted -> Delivered -> 400
  const nonPublicTransition = await callLpo(app, 'PATCH', '/api/lpo', {
    lpoNumber: 'LPO-ALPHA-001',
    shareToken: 'tok-valid-alpha-1',
    to: 'Delivered',
    byName: 'Supplier Rep',
  });
  assert.equal(nonPublicTransition.status, 400);

  // 11. Valid public supplier rejection on another Sent LPO (Sent -> Declined) -> 200
  const createRes = await callLpo(app, 'POST', '/api/lpo', {
    lpoNumber: 'LPO-ALPHA-002',
    orgId: 'ORG-ALPHA',
    shareToken: 'tok-valid-alpha-2',
    status: 'Sent',
    supplierName: 'Dangote',
    items: [{ name: 'Flour', quantity: 2, unitPrice: 15000 }],
    createdAt: new Date().toISOString(),
  }, 'token-owner-a');
  assert.equal(createRes.status, 200);
  assert.equal(createRes.data.lpo.grandTotal, 30000);
  assert.ok(createRes.data.lpo.shareExpiresAt, 'New LPO must get explicit shareExpiresAt');

  const declineRes = await callLpo(app, 'PATCH', '/api/lpo', {
    lpoNumber: 'LPO-ALPHA-002',
    shareToken: 'tok-valid-alpha-2',
    to: 'Declined',
    byName: 'Dangote Sales',
    note: 'Out of stock',
  });
  assert.equal(declineRes.status, 200);
  assert.equal(declineRes.data.lpo.status, 'Declined');
});
