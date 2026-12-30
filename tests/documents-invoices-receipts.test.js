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

function createDocumentsAppWithMock() {
  const store = {
    users: new Map([
      ['uid-owner-a', { uid: 'uid-owner-a', org_id: 'ORG-ALPHA', role: 'Owner', fullName: 'Alice Owner', currency_symbol: '₦', assigned_branch: 'Main Warehouse' }],
      ['uid-owner-b', { uid: 'uid-owner-b', org_id: 'ORG-BETA', role: 'Owner', fullName: 'Bob Owner', currency_symbol: '₦' }],
    ]),
    invoices: new Map(),
    payment_receipts: new Map(),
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
  const { createDocumentsRouter } = require(path.resolve(__dirname, '../backend/documents.js'));
  const app = express();
  app.use(express.json());
  app.use('/api/documents', createDocumentsRouter({
    getDb: () => mockDb,
    verifyUser: async (req) => {
      const hdr = req.headers.authorization || '';
      const tok = hdr.startsWith('Bearer ') ? hdr.slice(7) : '';
      if (tok === 'tok-a') return { uid: 'uid-owner-a', org_id: 'ORG-ALPHA', role: 'Owner', profile: store.users.get('uid-owner-a') };
      if (tok === 'tok-b') return { uid: 'uid-owner-b', org_id: 'ORG-BETA', role: 'Owner', profile: store.users.get('uid-owner-b') };
      throw new Error('NO_TOKEN');
    },
    assertOrgMatch: (user, reqOrg) => {
      if (reqOrg && reqOrg !== user.org_id) throw new Error('WRONG_ORG');
      return user.org_id;
    },
    handleRouteError: (res, e) => res.status(e.message === 'WRONG_ORG' ? 403 : e.message === 'NO_TOKEN' ? 401 : 500).json({ ok: false, error: e.message }),
    safeClientDocId: (org, cid) => `${org}_${cid}`,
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

test('Prompt 3: Invoices lifecycle (draft, edit, issue, numbering, calculations, corrections, idempotency, org isolation)', async () => {
  const { app } = createDocumentsAppWithMock();

  // 1. Save draft with multiple line items, discount, tax
  const draft1 = await callApi(app, '/api/documents/invoices/save-draft', {
    org_id: 'ORG-ALPHA',
    customerName: 'Chidi Ventures',
    invoiceDate: '2026-12-28',
    dueDate: '2027-01-05',
    discount: 500,
    taxRate: 7.5,
    items: [
      { description: 'Milo 400g', quantity: 2, unitPrice: 2500 },
      { description: 'Peak Milk', quantity: 3, unitPrice: 1000 },
    ],
    clientId: 'draft-1',
  }, 'tok-a');
  assert.equal(draft1.status, 200);
  assert.equal(draft1.data.invoice.status, 'Draft');
  assert.ok(draft1.data.invoice.invoiceNumber.startsWith('INV-DRAFT-'));
  // Subtotal = 8000, discount = 500, taxable = 7500, tax 7.5% = 562.5, total = 8062.5
  assert.equal(draft1.data.invoice.subtotal, 8000);
  assert.equal(draft1.data.invoice.taxAmount, 562.5);
  assert.equal(draft1.data.invoice.total, 8062.5);

  // 2. Edit draft
  const draftEdit = await callApi(app, '/api/documents/invoices/save-draft', {
    id: draft1.data.invoice.id,
    org_id: 'ORG-ALPHA',
    customerName: 'Chidi Ventures Ltd',
    discount: 0,
    taxRate: 0,
    items: [{ description: 'Milo 400g', quantity: 4, unitPrice: 2500 }],
  }, 'tok-a');
  assert.equal(draftEdit.status, 200);
  assert.equal(draftEdit.data.invoice.customerName, 'Chidi Ventures Ltd');
  assert.equal(draftEdit.data.invoice.total, 10000);

  // 3. Issue invoice + unique INV- numbering + idempotent retry
  const issued = await callApi(app, '/api/documents/invoices/issue', {
    id: draft1.data.invoice.id,
    org_id: 'ORG-ALPHA',
    customerName: 'Chidi Ventures Ltd',
    issuedByName: 'Alice Owner',
    items: [{ description: 'Milo 400g', quantity: 4, unitPrice: 2500 }],
    clientId: 'issue-1',
  }, 'tok-a');
  assert.equal(issued.status, 200);
  assert.equal(issued.data.invoice.status, 'Issued');
  assert.equal(issued.data.invoice.isLocked, true);
  assert.match(issued.data.invoice.invoiceNumber, /^INV-\d{6}-[A-F0-9]{6}$/);

  const issuedDup = await callApi(app, '/api/documents/invoices/issue', {
    id: draft1.data.invoice.id,
    org_id: 'ORG-ALPHA',
    customerName: 'Chidi Ventures Ltd',
    issuedByName: 'Alice Owner',
    items: [{ description: 'Milo 400g', quantity: 4, unitPrice: 2500 }],
    clientId: 'issue-1',
  }, 'tok-a');
  assert.equal(issuedDup.status, 200);
  assert.equal(issuedDup.data.deduped, true);

  // 4. Cannot silently edit issued invoice via save-draft (409)
  const silentEdit = await callApi(app, '/api/documents/invoices/save-draft', {
    id: draft1.data.invoice.id,
    org_id: 'ORG-ALPHA',
    customerName: 'Tampered',
    items: [{ description: 'Milo 400g', quantity: 1, unitPrice: 1 }],
  }, 'tok-a');
  assert.equal(silentEdit.status, 409);

  // 5. Formal correction preserves audit log
  const corrected = await callApi(app, '/api/documents/invoices/correct', {
    id: draft1.data.invoice.id,
    org_id: 'ORG-ALPHA',
    reason: 'Customer agreed 1000 discount',
    correctedByName: 'Alice Owner',
    discount: 1000,
    taxRate: 0,
    items: [{ description: 'Milo 400g', quantity: 4, unitPrice: 2500 }],
  }, 'tok-a');
  assert.equal(corrected.status, 200);
  assert.equal(corrected.data.invoice.total, 9000);
  assert.equal(corrected.data.invoice.corrections.length, 1);

  // 6. Cross-org isolation on list & issue
  const listB = await callApi(app, '/api/documents/invoices/list', { org_id: 'ORG-BETA' }, 'tok-b');
  assert.equal(listB.status, 200);
  assert.equal(listB.data.invoices.length, 0);

  const crossOrg = await callApi(app, '/api/documents/invoices/list', { org_id: 'ORG-ALPHA' }, 'tok-b');
  assert.equal(crossOrg.status, 403);
});

test('Prompt 3: Receipts require real recorded payment, support partial payment & balance, and enforce idempotency', async () => {
  const { app } = createDocumentsAppWithMock();

  const inv = await callApi(app, '/api/documents/invoices/issue', {
    org_id: 'ORG-ALPHA',
    customerName: 'Grace Foods',
    issuedByName: 'Alice Owner',
    items: [{ description: 'Rice 50kg', quantity: 2, unitPrice: 50000 }],
    clientId: 'inv-grace',
  }, 'tok-a');
  assert.equal(inv.status, 200);
  const invId = inv.data.invoice.id;

  // 1. Zero-amount receipt rejected
  const zeroRcpt = await callApi(app, '/api/documents/receipts/create', {
    org_id: 'ORG-ALPHA',
    invoiceId: invId,
    payerName: 'Grace Foods',
    amountReceived: 0,
    paymentMethod: 'Cash',
    recordedByName: 'Alice Owner',
  }, 'tok-a');
  assert.equal(zeroRcpt.status, 400);

  // 2. Partial payment (40,000 of 100,000) -> PartiallyPaid, balance 60,000
  const part1 = await callApi(app, '/api/documents/receipts/create', {
    org_id: 'ORG-ALPHA',
    invoiceId: invId,
    payerName: 'Grace Foods',
    amountReceived: 40000,
    paymentMethod: 'Bank Transfer',
    recordedByName: 'Alice Owner',
    clientId: 'rcpt-1',
  }, 'tok-a');
  assert.equal(part1.status, 200);
  assert.match(part1.data.receipt.receiptNumber, /^RCPT-\d{6}-[A-F0-9]{6}$/);
  assert.equal(part1.data.receipt.remainingBalance, 60000);
  assert.equal(part1.data.invoice.status, 'PartiallyPaid');

  // 3. Duplicate tap with same clientId does NOT double-credit
  const part1Dup = await callApi(app, '/api/documents/receipts/create', {
    org_id: 'ORG-ALPHA',
    invoiceId: invId,
    payerName: 'Grace Foods',
    amountReceived: 40000,
    paymentMethod: 'Bank Transfer',
    recordedByName: 'Alice Owner',
    clientId: 'rcpt-1',
  }, 'tok-a');
  assert.equal(part1Dup.status, 200);
  assert.equal(part1Dup.data.deduped, true);

  // 4. Overpayment (> 60,000) rejected
  const overpay = await callApi(app, '/api/documents/receipts/create', {
    org_id: 'ORG-ALPHA',
    invoiceId: invId,
    payerName: 'Grace Foods',
    amountReceived: 70000,
    paymentMethod: 'Cash',
    recordedByName: 'Alice Owner',
    clientId: 'rcpt-over',
  }, 'tok-a');
  assert.equal(overpay.status, 400);

  // 5. Final balance payment (60,000) -> Paid, remainingBalance 0
  const part2 = await callApi(app, '/api/documents/receipts/create', {
    org_id: 'ORG-ALPHA',
    invoiceId: invId,
    payerName: 'Grace Foods',
    amountReceived: 60000,
    paymentMethod: 'POS / Card',
    recordedByName: 'Alice Owner',
    clientId: 'rcpt-2',
  }, 'tok-a');
  assert.equal(part2.status, 200);
  assert.equal(part2.data.receipt.remainingBalance, 0);
  assert.equal(part2.data.invoice.status, 'Paid');

  // 6. Receipt history retrieval
  const listA = await callApi(app, '/api/documents/receipts/list', { org_id: 'ORG-ALPHA' }, 'tok-a');
  assert.equal(listA.status, 200);
  assert.equal(listA.data.receipts.length, 2);
});

test('Prompt 3: Offline invoice draft vs official issue + PDF/DOCX/XLSX export', async () => {
  const storage = new Map();
  const docSvc = loadTs('services/documentService.ts', {
    '@react-native-async-storage/async-storage': {
      getItem: async (k) => storage.get(k) || null,
      setItem: async (k, v) => { storage.set(k, v); },
    },
    './inventoryService': {
      BACKEND_URL: 'https://example.com',
      getAuthSession: async () => ({ token: 'tok-1', user: { org_id: 'ORG-ALPHA', currency_symbol: '₦' } }),
    },
  });

  const origFetch = global.fetch;
  global.fetch = async () => { throw new Error('Network unreachable'); };
  try {
    // Offline save draft succeeds honestly as local_draft
    const draft = await docSvc.saveInvoiceDraft({
      customerName: 'Offline Buyer',
      items: [{ description: 'Sugar', quantity: 2, unitPrice: 1500 }],
    });
    assert.equal(draft.success, true);
    assert.equal(draft.offline, true);
    assert.equal(draft.invoice.syncStatus, 'local_draft');

    // Offline issue does NOT falsely report Issued
    const offlineIssue = await docSvc.issueInvoice({
      customerName: 'Offline Buyer',
      issuedByName: 'Alice',
      items: [{ description: 'Sugar', quantity: 2, unitPrice: 1500 }],
    });
    assert.equal(offlineIssue.success, false);
    assert.equal(offlineIssue.offline, true);
    assert.equal(offlineIssue.invoice.status, 'Draft');
    assert.equal(offlineIssue.invoice.syncStatus, 'pending_sync');
  } finally {
    global.fetch = origFetch;
  }

  // PDF/DOCX/XLSX export generation
  const written = new Map();
  const expSvc = loadTs('services/documentExportService.ts', {
    'expo-print': { printToFileAsync: async () => ({ uri: 'file:///tmp/print.pdf' }), printAsync: async () => {} },
    'expo-file-system/legacy': {
      documentDirectory: 'file:///docs/',
      cacheDirectory: 'file:///cache/',
      deleteAsync: async () => {},
      copyAsync: async ({ to }) => { written.set(to, 'PDF'); },
      writeAsStringAsync: async (uri, b64) => { written.set(uri, b64); },
      getInfoAsync: async () => ({ exists: true }),
    },
    'expo-sharing': { isAvailableAsync: async () => true, shareAsync: async () => {} },
    'react-native': { Platform: { OS: 'android' } },
  });

  const sampleInv = {
    id: 'i1',
    org_id: 'ORG-ALPHA',
    invoiceNumber: 'INV-202612-ABCDEF',
    status: 'Issued',
    isLocked: true,
    branch: 'Main Warehouse',
    customerName: 'Grace Foods',
    invoiceDate: '2026-12-28',
    dueDate: '2027-01-04',
    currencySymbol: '₦',
    items: [{ id: '1', description: 'Milo', quantity: 2, unitPrice: 2500, total: 5000 }],
    subtotal: 5000,
    discount: 0,
    taxRate: 0,
    taxAmount: 0,
    total: 5000,
    amountPaid: 0,
    outstandingBalance: 5000,
    createdAt: '2026-12-28T00:00:00Z',
    updatedAt: '2026-12-28T00:00:00Z',
  };

  const biz = { businessName: 'Alpha Mart', branch: 'Main Warehouse', phone: '+2348000000000' };
  const pdf = await expSvc.exportBusinessDocument(sampleInv, 'invoice', 'pdf', biz);
  const docx = await expSvc.exportBusinessDocument(sampleInv, 'invoice', 'docx', biz);
  const xlsx = await expSvc.exportBusinessDocument(sampleInv, 'invoice', 'xlsx', biz);
  assert.equal(pdf.format, 'pdf');
  assert.equal(docx.format, 'docx');
  assert.equal(xlsx.format, 'xlsx');
  assert.ok(Buffer.from(docx.base64, 'base64').toString('binary').startsWith('PK'));
  assert.ok(Buffer.from(xlsx.base64, 'base64').toString('binary').startsWith('PK'));
});
