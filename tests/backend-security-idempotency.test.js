const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

// In-memory stateful Firestore + Auth mock to test backend/server.js HTTP routes end-to-end
function createMockFirebaseAdmin() {
  const store = {
    users: new Map([
      ['uid-owner-a', { org_id: 'ORG-ALPHA', role: 'Owner', fullName: 'Alpha Owner', org_name: 'Alpha Store' }],
      ['uid-staff-a1', { org_id: 'ORG-ALPHA', role: 'Staff', branch: 'Main Warehouse', fullName: 'Alpha Staff 1' }],
      ['uid-owner-b', { org_id: 'ORG-BETA', role: 'Owner', fullName: 'Beta Owner', org_name: 'Beta Store' }],
    ]),
    products: new Map([
      ['prod-1', { sku: 'MILO-1234', name: 'Milo 400g', org_id: 'ORG-ALPHA', price: 2500, cost: 2000, safety_stock: 5, sales_count: 2 }],
    ]),
    inventory: new Map([
      ['ORG-ALPHA_MILO-1234_Main_Warehouse', { org_id: 'ORG-ALPHA', sku: 'MILO-1234', branch: 'Main Warehouse', quantity: 20 }],
      ['ORG-ALPHA_MILO-1234_Branch_Two', { org_id: 'ORG-ALPHA', sku: 'MILO-1234', branch: 'Branch Two', quantity: 5 }],
    ]),
    activity_logs: new Map(),
    product_history: new Map(),
    expiry_history: new Map(),
    purchase_orders: new Map([
      ['po-alpha-1', { org_id: 'ORG-ALPHA', sku: 'MILO-1234', branch: 'Main Warehouse', quantity: 15, status: 'Requested' }],
      ['po-beta-1', { org_id: 'ORG-BETA', sku: 'OTHER-1', branch: 'Main Warehouse', quantity: 10, status: 'Requested' }],
    ]),
    redistributions: new Map(),
    supplies: new Map([
      ['sup-1', {
        supplier_org_id: 'ORG-BETA',
        buyer_org_id: 'ORG-ALPHA',
        shareCode: 'SS-RCPT-9999',
        status: 'Sent',
        items: [{ sku: 'MILO-1234', name: 'Milo 400g', qtySupplied: 10, price: 2500, cost: 2000 }],
      }],
    ]),
    market_checklist: new Map(),
  };

  let autoCounter = 1;
  function makeDocRef(colName, id) {
    const colMap = store[colName] || (store[colName] = new Map());
    const docId = id || `${colName}-auto-${autoCounter++}`;
    return {
      id: docId,
      _col: colMap,
      async get() {
        const data = colMap.get(docId);
        return {
          id: docId,
          exists: data !== undefined,
          data: () => (data ? structuredClone(data) : undefined),
          ref: this,
        };
      },
      async set(val, opts) {
        const prev = colMap.get(docId);
        if (opts && opts.merge && prev) {
          colMap.set(docId, { ...prev, ...structuredClone(val) });
        } else {
          colMap.set(docId, structuredClone(val));
        }
      },
      async update(val) {
        const prev = colMap.get(docId);
        if (!prev) throw new Error('NOT_FOUND');
        colMap.set(docId, { ...prev, ...structuredClone(val) });
      },
      async delete() {
        colMap.delete(docId);
      },
    };
  }

  function makeQuery(colName, filters = [], limitVal = null) {
    return {
      where(field, op, value) {
        return makeQuery(colName, [...filters, { field, op, value }], limitVal);
      },
      orderBy() {
        return this;
      },
      limit(n) {
        return makeQuery(colName, filters, n);
      },
      async get() {
        const colMap = store[colName] || new Map();
        const docs = [];
        for (const [id, data] of colMap.entries()) {
          const matches = filters.every((f) => {
            if (f.op === '==') return data[f.field] === f.value;
            return true;
          });
          if (matches) {
            const ref = makeDocRef(colName, id);
            docs.push({ id, ref, data: () => structuredClone(data) });
          }
        }
        const sliced = limitVal ? docs.slice(0, limitVal) : docs;
        return {
          empty: sliced.length === 0,
          size: sliced.length,
          docs: sliced,
          forEach(cb) { sliced.forEach(cb); },
        };
      },
    };
  }

  const firestoreInstance = {
    collection(colName) {
      if (!store[colName]) store[colName] = new Map();
      return {
        doc(id) { return makeDocRef(colName, id); },
        async add(data) {
          const ref = makeDocRef(colName);
          await ref.set(data);
          return ref;
        },
        where(field, op, value) { return makeQuery(colName, [{ field, op, value }]); },
        async get() { return makeQuery(colName, []).get(); },
      };
    },
    batch() {
      const ops = [];
      return {
        set(ref, val, opts) { ops.push(() => ref.set(val, opts)); },
        delete(ref) { ops.push(() => ref.delete()); },
        async commit() { for (const op of ops) await op(); },
      };
    },
    async runTransaction(fn) {
      const postOps = [];
      const tx = {
        async get(refOrQuery) { return refOrQuery.get(); },
        set(ref, val, opts) { postOps.push(() => ref.set(val, opts)); },
        update(ref, val) { postOps.push(() => ref.update(val)); },
        delete(ref) { postOps.push(() => ref.delete()); },
      };
      const res = await fn(tx);
      for (const op of postOps) await op();
      return res;
    },
  };

  const mockAdmin = {
    apps: [{ name: '[DEFAULT]' }],
    firestore: () => firestoreInstance,
    auth: () => ({
      async verifyIdToken(token) {
        if (token === 'token-owner-a') return { uid: 'uid-owner-a', email: 'owner@alpha.com' };
        if (token === 'token-staff-a1') return { uid: 'uid-staff-a1', email: 'staff1@alpha.com' };
        if (token === 'token-owner-b') return { uid: 'uid-owner-b', email: 'owner@beta.com' };
        if (token === 'token-no-profile') return { uid: 'uid-missing', email: 'none@test.com' };
        const err = new Error('Invalid Firebase ID token');
        err.code = 'auth/invalid-id-token';
        throw err;
      },
    }),
  };

  return { mockAdmin, store };
}

function loadServerWithMock() {
  const { mockAdmin, store } = createMockFirebaseAdmin();
  const originalLoad = Module._load;
  process.env.VERCEL = '1';
  const serverPath = require.resolve('../backend/server.js');
  delete require.cache[serverPath];
  Module._load = function (request, parent, isMain) {
    if (request === 'firebase-admin') return mockAdmin;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    const app = require('../backend/server.js');
    return { app, store };
  } finally {
    Module._load = originalLoad;
  }
}

async function callRoute(app, method, urlPath, body, token) {
  const sock = new EventEmitter();
  sock.remoteAddress = '127.0.0.1';
  sock.destroyed = false;
  const req = new http.IncomingMessage(sock);
  req.method = method;
  req.url = urlPath;
  req.originalUrl = urlPath;
  req.headers = {
    'content-type': 'application/json',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  req.body = body || {};
  req._body = true;
  req.ip = '127.0.0.1';

  return await new Promise((resolve, reject) => {
    const res = new EventEmitter();
    res.statusCode = 200;
    res._headers = {};
    const chunks = [];
    res.setHeader = (k, v) => { res._headers[String(k).toLowerCase()] = v; };
    res.getHeader = (k) => res._headers[String(k).toLowerCase()];
    res.removeHeader = (k) => { delete res._headers[String(k).toLowerCase()]; };
    res.writeHead = (code, hdrs) => {
      res.statusCode = code;
      if (hdrs) Object.entries(hdrs).forEach(([k, v]) => res.setHeader(k, v));
      return res;
    };
    res.write = (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      return true;
    };
    res.end = (chunk) => {
      if (chunk) res.write(chunk);
      const raw = Buffer.concat(chunks).toString('utf8');
      let data = {};
      try { data = raw ? JSON.parse(raw) : {}; } catch { data = { raw }; }
      resolve({ status: res.statusCode, data });
    };
    app.handle(req, res, (err) => {
      if (err) reject(err);
      else resolve({ status: 404, data: {} });
    });
  });
}

test('backend/server.js does not import mobile SQLite localDb', () => {
  const src = fs.readFileSync(path.join(__dirname, '../backend/server.js'), 'utf8');
  assert.equal(src.includes('localDb'), false);
  assert.equal(src.includes('expo-sqlite'), false);
});

test('Agent needsWebSearch separates internal store queries from external market/news queries', () => {
  const { app } = loadServerWithMock();
  const { needsWebSearch, ean13CheckDigit } = app._helpers;
  assert.equal(needsWebSearch('How many units of Milo are in my stock?'), false);
  assert.equal(needsWebSearch('What is our low stock count today?'), false);
  assert.equal(needsWebSearch('What is the current market price of Milo in Lagos Nigeria?'), true);
  assert.equal(needsWebSearch('Dollar to Naira exchange rate today'), true);
  assert.equal(ean13CheckDigit('520261130123').length, 1);
});

test('Authentication, org isolation, branch isolation, idempotency, and atomic transactions', async () => {
  const { app, store } = loadServerWithMock();
  const server = app;
  {
    // 1. Missing token -> 401
    const noAuth = await callRoute(server, 'POST', '/api/inventory/add', { name: 'Sugar', price: 500, org_id: 'ORG-ALPHA' });
    assert.equal(noAuth.status, 401);
    assert.equal(noAuth.data.error, 'NO_TOKEN');

    // 2. Invalid token -> 401
    const badAuth = await callRoute(server, 'POST', '/api/inventory/sale', { sku: 'MILO-1234', qty: 1, org_id: 'ORG-ALPHA' }, 'bad-jwt');
    assert.equal(badAuth.status, 401);

    // 3. Authenticated user without Firestore profile -> 403 NO_PROFILE
    const noProf = await callRoute(server, 'POST', '/api/inventory/list', { org_id: 'ORG-ALPHA' }, 'token-no-profile');
    assert.equal(noProf.status, 403);
    assert.equal(noProf.data.error, 'NO_PROFILE');

    // 4. Cross-organisation mutation blocked -> 403 WRONG_ORG
    const crossOrg = await callRoute(server, 'POST', '/api/inventory/sale', { sku: 'MILO-1234', qty: 1, org_id: 'ORG-ALPHA' }, 'token-owner-b');
    assert.equal(crossOrg.status, 403);
    assert.equal(crossOrg.data.error, 'WRONG_ORG');

    // 5. Branch-restricted staff blocked from mutating another branch -> 403 WRONG_BRANCH
    const wrongBranch = await callRoute(server, 'POST', '/api/inventory/sale', { sku: 'MILO-1234', qty: 1, branch: 'Branch Two', org_id: 'ORG-ALPHA' }, 'token-staff-a1');
    assert.equal(wrongBranch.status, 403);
    assert.equal(wrongBranch.data.error, 'WRONG_BRANCH');

    // 6. Idempotent offline sale retry: first succeeds (-3 -> 17), duplicate clientId does NOT decrement again!
    const sale1 = await callRoute(server, 'POST', '/api/inventory/sale', { sku: 'MILO-1234', qty: 3, branch: 'Main Warehouse', org_id: 'ORG-ALPHA', clientId: 'sale-c-1' }, 'token-staff-a1');
    assert.equal(sale1.status, 200);
    assert.equal(sale1.data.deduped, false);
    assert.equal(store.inventory.get('ORG-ALPHA_MILO-1234_Main_Warehouse').quantity, 17);

    const sale2 = await callRoute(server, 'POST', '/api/inventory/sale', { sku: 'MILO-1234', qty: 3, branch: 'Main Warehouse', org_id: 'ORG-ALPHA', clientId: 'sale-c-1' }, 'token-staff-a1');
    assert.equal(sale2.status, 200);
    assert.equal(sale2.data.deduped, true);
    assert.equal(store.inventory.get('ORG-ALPHA_MILO-1234_Main_Warehouse').quantity, 17);

    // 7. Missing approved_by_name rejected -> 400 APPROVAL_NAME_REQUIRED
    const addNoApproval = await callRoute(server, 'POST', '/api/inventory/add', {
      name: 'Peak Milk 400g',
      price: 3200,
      quantity: 12,
      org_id: 'ORG-ALPHA',
      clientId: 'add-no-approval',
    }, 'token-owner-a');
    assert.equal(addNoApproval.status, 400);
    assert.equal(addNoApproval.data.error, 'APPROVAL_NAME_REQUIRED');

    // 8. Idempotent product add (multi-photo preserved)
    const add1 = await callRoute(server, 'POST', '/api/inventory/add', {
      name: 'Peak Milk 400g',
      price: 3200,
      quantity: 12,
      org_id: 'ORG-ALPHA',
      approved_by_name: 'Alice Owner',
      images: ['file:///front.jpg', 'file:///expiry.jpg'],
      clientId: 'add-c-1',
    }, 'token-owner-a');
    assert.equal(add1.status, 200);
    assert.equal(add1.data.deduped, false);
    const createdProd = Array.from(store.products.values()).find((p) => p.name === 'Peak Milk 400g');
    assert.deepEqual(createdProd.images, ['file:///front.jpg', 'file:///expiry.jpg']);

    const addDup = await callRoute(server, 'POST', '/api/inventory/add', {
      name: 'Peak Milk 400g',
      price: 3200,
      quantity: 12,
      org_id: 'ORG-ALPHA',
      approved_by_name: 'Alice Owner',
      clientId: 'add-c-1',
    }, 'token-owner-a');
    assert.equal(addDup.status, 200);
    assert.equal(addDup.data.deduped, true);

    // 9. PO ownership check + idempotency
    const foreignPo = await callRoute(server, 'POST', '/api/inventory/approve-po', { poId: 'po-beta-1', org_id: 'ORG-ALPHA', approved_by_name: 'Alice Owner', clientId: 'po-c-1' }, 'token-owner-a');
    assert.equal(foreignPo.status, 403);
    assert.equal(foreignPo.data.error, 'NOT_YOUR_PO');

    const ownPo = await callRoute(server, 'POST', '/api/inventory/approve-po', { poId: 'po-alpha-1', org_id: 'ORG-ALPHA', approved_by_name: 'Alice Owner', clientId: 'po-c-2' }, 'token-owner-a');
    assert.equal(ownPo.status, 200);
    assert.equal(store.inventory.get('ORG-ALPHA_MILO-1234_Main_Warehouse').quantity, 32);
    const ownPoRetry = await callRoute(server, 'POST', '/api/inventory/approve-po', { poId: 'po-alpha-1', org_id: 'ORG-ALPHA', approved_by_name: 'Alice Owner', clientId: 'po-c-2' }, 'token-owner-a');
    assert.equal(ownPoRetry.status, 200);
    assert.equal(ownPoRetry.data.deduped, true);
    assert.equal(store.inventory.get('ORG-ALPHA_MILO-1234_Main_Warehouse').quantity, 32);

    // 10. Supply receive validation + supplier cannot receive own supply
    const selfReceive = await callRoute(server, 'POST', '/api/supply/receive', {
      supplyId: 'sup-1',
      approved_by_name: 'Bob Owner',
      receivedItems: [{ sku: 'MILO-1234', qtySupplied: 10, qtyReceived: 10, qtyDamaged: 0, qtyShort: 0 }],
    }, 'token-owner-b');
    assert.equal(selfReceive.status, 403);
    assert.equal(selfReceive.data.error, 'SUPPLIER_CANNOT_RECEIVE_OWN_SUPPLY');

    const mismatchReceive = await callRoute(server, 'POST', '/api/supply/receive', {
      supplyId: 'sup-1',
      approved_by_name: 'Alice Owner',
      receivedItems: [{ sku: 'MILO-1234', qtySupplied: 10, qtyReceived: 7, qtyDamaged: 1, qtyShort: 0 }],
    }, 'token-owner-a');
    assert.equal(mismatchReceive.status, 400);

    const validReceive = await callRoute(server, 'POST', '/api/supply/receive', {
      supplyId: 'sup-1',
      clientId: 'rcv-1',
      approved_by_name: 'Alice Owner',
      receivedItems: [{ sku: 'MILO-1234', qtySupplied: 10, qtyReceived: 9, qtyDamaged: 1, qtyShort: 0 }],
    }, 'token-owner-a');
    assert.equal(validReceive.status, 200);
    assert.equal(validReceive.data.supply.status, 'Disputed');
    assert.equal(store.inventory.get('ORG-ALPHA_MILO-1234_Main_Warehouse').quantity, 41);

    // 10. Market Shopping Checklist toggle + list + idempotency
    const chk1 = await callRoute(server, 'POST', '/api/market/checklist/toggle', {
      org_id: 'ORG-ALPHA',
      itemKey: 'MILO-1234__2026-12-05',
      sku: 'MILO-1234',
      productName: 'Milo 400g',
      marketDate: '2026-12-05',
      checked: true,
      clientId: 'chk-1',
    }, 'token-owner-a');
    assert.equal(chk1.status, 200);
    assert.equal(chk1.data.checked, true);

    const chkList = await callRoute(server, 'POST', '/api/market/checklist/list', { org_id: 'ORG-ALPHA' }, 'token-owner-a');
    assert.equal(chkList.status, 200);
    assert.equal(chkList.data.items.length, 1);
    assert.equal(chkList.data.items[0].checked, true);
  }
});
