const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const Module = require('node:module');
const ts = require('typescript');

function loadTs(relPath, mocks = {}) {
  const fullPath = path.resolve(__dirname, '..', relPath);
  const src = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    fileName: fullPath,
  }).outputText;

  const mod = { exports: {} };
  const dirname = path.dirname(fullPath);
  const customRequire = (req) => {
    if (Object.prototype.hasOwnProperty.call(mocks, req)) return mocks[req];
    if (req.startsWith('.')) {
      const resolved = path.resolve(dirname, req);
      if (fs.existsSync(`${resolved}.ts`)) return loadTs(path.relative(path.resolve(__dirname, '..'), `${resolved}.ts`), mocks);
    }
    return Module.createRequire(fullPath)(req);
  };
  const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', transpiled);
  fn(mod.exports, customRequire, mod, fullPath, dirname);
  return mod.exports;
}

function createPosAppWithMock() {
  const store = {
    users: new Map([
      ['uid-cashier-a', { uid: 'uid-cashier-a', org_id: 'ORG-ALPHA', role: 'Staff', branch: 'Main Warehouse', fullName: 'Ada Cashier', currency_symbol: '₦' }],
      ['uid-owner-b', { uid: 'uid-owner-b', org_id: 'ORG-BETA', role: 'Owner', fullName: 'Bob Owner', currency_symbol: '₦' }],
    ]),
    products: new Map([
      ['prod-1', { sku: 'MILO-1', name: 'Milo 400g', org_id: 'ORG-ALPHA', price: 2500, sales_count: 2 }],
      ['prod-2', { sku: 'PEAK-1', name: 'Peak Milk', org_id: 'ORG-ALPHA', price: 1500, sales_count: 1 }],
    ]),
    inventory: new Map([
      ['ORG-ALPHA_MILO-1_Main_Warehouse', { org_id: 'ORG-ALPHA', sku: 'MILO-1', branch: 'Main Warehouse', quantity: 10 }],
      ['ORG-ALPHA_PEAK-1_Main_Warehouse', { org_id: 'ORG-ALPHA', sku: 'PEAK-1', branch: 'Main Warehouse', quantity: 5 }],
    ]),
    pos_transactions: new Map(),
    product_history: new Map(),
    activity_logs: new Map(),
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
            async update(val) {
              const prev = map.get(docId) || {};
              map.set(docId, { ...prev, ...val });
            },
          };
        },
        where(field, _op, val) {
          const filters = [{ field, val }];
          const q = {
            where(f2, _op2, v2) { filters.push({ field: f2, val: v2 }); return q; },
            limit() { return q; },
            async get() {
              const docs = [];
              for (const [k, v] of map.entries()) {
                if (filters.every((f) => v && v[f.field] === f.val)) {
                  docs.push({ id: k, ref: mockDb.collection(name).doc(k), data: () => ({ ...v }) });
                }
              }
              return { empty: docs.length === 0, docs };
            },
          };
          return q;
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

  const express = require(path.resolve(__dirname, '../backend/node_modules/express'));
  const { createPosRouter } = require(path.resolve(__dirname, '../backend/pos.js'));
  const app = express();
  app.use(express.json());
  app.use('/api/pos', createPosRouter({
    getDb: () => mockDb,
    verifyUser: async (req) => {
      const hdr = req.headers.authorization || '';
      const tok = hdr.startsWith('Bearer ') ? hdr.slice(7) : '';
      if (tok === 'tok-cashier-a') return { uid: 'uid-cashier-a', org_id: 'ORG-ALPHA', role: 'Staff', profile: store.users.get('uid-cashier-a') };
      if (tok === 'tok-owner-b') return { uid: 'uid-owner-b', org_id: 'ORG-BETA', role: 'Owner', profile: store.users.get('uid-owner-b') };
      throw new Error('NO_TOKEN');
    },
    assertOrgMatch: (user, reqOrg) => {
      if (reqOrg && reqOrg !== user.org_id) throw new Error('WRONG_ORG');
      return user.org_id;
    },
    assertBranchAccess: (user, branch) => {
      if (user.profile?.branch && branch !== user.profile.branch) throw new Error('WRONG_BRANCH');
    },
    handleRouteError: (res, e) => res.status(e.message === 'WRONG_ORG' || e.message === 'WRONG_BRANCH' ? 403 : 401).json({ ok: false, error: e.message }),
    safeClientDocId: (org, cid) => `${org}_${cid}`,
    buildHistoryEntry: (_u, opts) => ({ ...opts }),
    getPerformerName: (u) => u.profile?.fullName || 'Cashier',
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

test('POS POST SALE: multi-product atomic deduction, idempotency, failed payment, history, and reversal', async () => {
  const { app, store } = createPosAppWithMock();

  // 1. Failed payment -> 402, zero stock deducted, zero receipt
  const failedPay = await callApi(app, '/api/pos/post-sale', {
    org_id: 'ORG-ALPHA',
    branch: 'Main Warehouse',
    paymentMethod: 'POS / Card',
    simulatePaymentFailure: true,
    items: [{ sku: 'MILO-1', name: 'Milo 400g', qty: 2, unitPrice: 2500 }],
    clientId: 'pos-fail-1',
  }, 'tok-cashier-a');
  assert.equal(failedPay.status, 402);
  assert.equal(store.inventory.get('ORG-ALPHA_MILO-1_Main_Warehouse').quantity, 10);
  assert.equal(store.pos_transactions.size, 0);

  // 2. Insufficient stock on second item -> atomic rollback, first item NOT deducted
  const insuff = await callApi(app, '/api/pos/post-sale', {
    org_id: 'ORG-ALPHA',
    branch: 'Main Warehouse',
    paymentMethod: 'Cash',
    items: [
      { sku: 'MILO-1', name: 'Milo 400g', qty: 2, unitPrice: 2500 },
      { sku: 'PEAK-1', name: 'Peak Milk', qty: 99, unitPrice: 1500 },
    ],
    clientId: 'pos-insuff-1',
  }, 'tok-cashier-a');
  assert.equal(insuff.status, 400);
  assert.equal(store.inventory.get('ORG-ALPHA_MILO-1_Main_Warehouse').quantity, 10);
  assert.equal(store.inventory.get('ORG-ALPHA_PEAK-1_Main_Warehouse').quantity, 5);

  // 3. Successful multi-product POST SALE with discount, tax, and partial payment
  const sale1 = await callApi(app, '/api/pos/post-sale', {
    org_id: 'ORG-ALPHA',
    branch: 'Main Warehouse',
    paymentMethod: 'Bank Transfer',
    discount: 500,
    taxRate: 10,
    amountPaid: 5000,
    customerName: 'Chidi',
    items: [
      { sku: 'MILO-1', name: 'Milo 400g', qty: 2, unitPrice: 2500 }, // 5000
      { sku: 'PEAK-1', name: 'Peak Milk', qty: 2, unitPrice: 1500 }, // 3000 -> sub=8000, disc=500 -> 7500 + 10% (750) = 8250
    ],
    clientId: 'pos-ok-1',
  }, 'tok-cashier-a');
  assert.equal(sale1.status, 200);
  assert.equal(sale1.data.deduped, false);
  const txn = sale1.data.transaction;
  assert.match(txn.transactionId, /^TXN-\d{6}-[A-F0-9]{6}$/);
  assert.match(txn.receiptNumber, /^RCPT-POS-\d{6}-[A-F0-9]{6}$/);
  assert.equal(txn.subtotal, 8000);
  assert.equal(txn.taxAmount, 750);
  assert.equal(txn.total, 8250);
  assert.equal(txn.amountPaid, 5000);
  assert.equal(txn.outstandingBalance, 3250);
  assert.equal(txn.cashierName, 'Ada Cashier');
  assert.equal(store.inventory.get('ORG-ALPHA_MILO-1_Main_Warehouse').quantity, 8);
  assert.equal(store.inventory.get('ORG-ALPHA_PEAK-1_Main_Warehouse').quantity, 3);
  assert.equal(store.products.get('prod-1').sales_count, 4);

  // 4. Repeated tap with same clientId -> deduped, stock NOT deducted again
  const saleDup = await callApi(app, '/api/pos/post-sale', {
    org_id: 'ORG-ALPHA',
    branch: 'Main Warehouse',
    paymentMethod: 'Bank Transfer',
    items: [{ sku: 'MILO-1', name: 'Milo 400g', qty: 2, unitPrice: 2500 }],
    clientId: 'pos-ok-1',
  }, 'tok-cashier-a');
  assert.equal(saleDup.status, 200);
  assert.equal(saleDup.data.deduped, true);
  assert.equal(store.inventory.get('ORG-ALPHA_MILO-1_Main_Warehouse').quantity, 8);

  // 5. Transaction history retrieval + search + cross-org isolation
  const histSearch = await callApi(app, '/api/pos/transactions/list', { org_id: 'ORG-ALPHA', search: txn.receiptNumber }, 'tok-cashier-a');
  assert.equal(histSearch.status, 200);
  assert.equal(histSearch.data.transactions.length, 1);

  const crossHist = await callApi(app, '/api/pos/transactions/list', { org_id: 'ORG-ALPHA' }, 'tok-owner-b');
  assert.equal(crossHist.status, 403);

  // 6. Formal reversal restores stock and preserves audit record
  const rev = await callApi(app, '/api/pos/transactions/reverse', {
    id: txn.id,
    org_id: 'ORG-ALPHA',
    reason: 'Customer cancelled transfer',
    reversedByName: 'Ada Cashier',
    reversalType: 'Reversed',
  }, 'tok-cashier-a');
  assert.equal(rev.status, 200);
  assert.equal(rev.data.transaction.status, 'Reversed');
  assert.equal(rev.data.transaction.reversals.length, 1);
  assert.equal(store.inventory.get('ORG-ALPHA_MILO-1_Main_Warehouse').quantity, 10);
  assert.equal(store.inventory.get('ORG-ALPHA_PEAK-1_Main_Warehouse').quantity, 5);
});

test('POS offline posting queues into Outbox, marks pending_sync, and exports receipt PDF from saved transaction', async () => {
  const asyncStore = new Map();
  const outbox = [];
  const adjusted = [];

  const posSvc = loadTs('services/posService.ts', {
    '@react-native-async-storage/async-storage': {
      getItem: async (k) => asyncStore.get(k) || null,
      setItem: async (k, v) => { asyncStore.set(k, v); },
    },
    './inventoryService': {
      BACKEND_URL: 'https://example.com',
      getAuthSession: async () => ({ token: 'tok', user: { uid: 'u1', org_id: 'ORG-ALPHA', fullName: 'Ada Cashier', currency_symbol: '₦' } }),
    },
    './localDb': {
      addToOutbox: async (orgId, endpoint, payload, clientId) => { outbox.push({ orgId, endpoint, payload, clientId }); return clientId; },
      adjustInventoryLocal: async (orgId, sku, branch, delta) => { adjusted.push({ orgId, sku, branch, delta }); },
    },
  });

  const offlineRes = await posSvc.postPosSale({
    items: [{ sku: 'MILO-1', name: 'Milo 400g', qty: 3, unitPrice: 2500 }],
    paymentMethod: 'Cash',
    isOnline: false,
  });
  assert.equal(offlineRes.success, true);
  assert.equal(offlineRes.offline, true);
  assert.equal(offlineRes.transaction.syncStatus, 'pending_sync');
  assert.equal(offlineRes.transaction.receiptNumber, 'PENDING SYNC');
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].endpoint, '/api/pos/post-sale');
  assert.equal(adjusted[0].delta, -3);

  // Verify receipt PDF HTML & export from saved transaction
  const expSvc = loadTs('services/documentExportService.ts', {
    'expo-print': { printToFileAsync: async () => ({ uri: 'file:///tmp/rcpt.pdf' }), printAsync: async () => {} },
    'expo-file-system/legacy': {
      documentDirectory: 'file:///docs/',
      cacheDirectory: 'file:///cache/',
      deleteAsync: async () => {},
      copyAsync: async () => {},
      writeAsStringAsync: async () => {},
      getInfoAsync: async () => ({ exists: true }),
    },
    'expo-sharing': { isAvailableAsync: async () => true, shareAsync: async () => {} },
    'react-native': { Platform: { OS: 'android' } },
  });

  const savedTxn = {
    ...offlineRes.transaction,
    transactionId: 'TXN-202612-ABCDEF',
    receiptNumber: 'RCPT-POS-202612-ABCDEF',
    syncStatus: 'server_confirmed',
    status: 'Completed',
  };
  const html = expSvc.buildPosReceiptPdfHtml(savedTxn, { businessName: 'Alpha Mart', branch: 'Main Warehouse' });
  assert.ok(html.includes('RCPT-POS-202612-ABCDEF'));
  assert.ok(html.includes('TXN-202612-ABCDEF'));
  assert.ok(html.includes('Ada Cashier'));
  const pdf = await expSvc.exportPosReceiptPdf(savedTxn, { businessName: 'Alpha Mart' });
  assert.equal(pdf.format, 'pdf');

  // Verify POS screen uses scrollable checkout & safe-area insets
  const posUi = fs.readFileSync(path.resolve(__dirname, '../app/(tabs)/pos.tsx'), 'utf8');
  assert.ok(posUi.includes('useSafeAreaInsets'));
  assert.ok(posUi.includes('POST SALE'));
  assert.ok(posUi.includes('History'));
});
