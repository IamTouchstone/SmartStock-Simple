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

function loadFullBackendServer() {
  const store = {
    users: new Map([
      ['uid-owner-a', { uid: 'uid-owner-a', org_id: 'ORG-ALPHA', role: 'Owner', fullName: 'Alice Owner', currency_symbol: '₦' }],
      ['uid-staff-a', { uid: 'uid-staff-a', org_id: 'ORG-ALPHA', role: 'Staff', fullName: 'Sam Staff', currency_symbol: '₦' }],
      ['uid-owner-b', { uid: 'uid-owner-b', org_id: 'ORG-BETA', role: 'Owner', fullName: 'Bob Owner', currency_symbol: '₦' }],
    ]),
    stores: new Map(),
    listings: new Map(),
    invoices: new Map(),
    payment_receipts: new Map(),
    activity_logs: new Map(),
  };

  let autoId = 1;
  const mockAdmin = {
    apps: [{}],
    initializeApp() {},
    credential: { cert: (c) => c },
    auth() {
      return {
        async verifyIdToken(tok) {
          if (tok === 'tok-owner-a') return { uid: 'uid-owner-a', email: 'alice@alpha.com' };
          if (tok === 'tok-staff-a') return { uid: 'uid-staff-a', email: 'sam@alpha.com' };
          if (tok === 'tok-owner-b') return { uid: 'uid-owner-b', email: 'bob@beta.com' };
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
    },
  };

  const origLoad = Module._load;
  const origEnv = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const origVercel = process.env.VERCEL;
  process.env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify({
    project_id: 'smartstock-424c3',
    private_key: '-----BEGIN PRIVATE KEY-----\nMOCK\n-----END PRIVATE KEY-----\n',
    client_email: 'mock@smartstock-424c3.iam.gserviceaccount.com',
  });
  process.env.VERCEL = '1';

  const serverPath = require.resolve('../backend/server.js');
  delete require.cache[serverPath];
  Module._load = function (request) {
    if (request === 'firebase-admin') return mockAdmin;
    return origLoad.apply(this, arguments);
  };
  try {
    const app = require('../backend/server.js');
    return { app, store };
  } finally {
    Module._load = origLoad;
    if (origEnv === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    else process.env.FIREBASE_SERVICE_ACCOUNT_JSON = origEnv;
    if (origVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = origVercel;
  }
}

async function callServer(app, method, urlPath, body, token) {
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
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch { data = { raw: text }; }
    return { status: res.status, data, contentType: res.headers.get('content-type') || '' };
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('Audit Proof 1: Unknown API route returns JSON 404 with code (never HTML)', async () => {
  const { app } = loadFullBackendServer();
  const res = await callServer(app, 'POST', '/api/does-not-exist', {});
  assert.equal(res.status, 404);
  assert.ok(res.contentType.includes('application/json'));
  assert.equal(res.data.code, 'ROUTE_NOT_FOUND');
  assert.equal(res.data.ok, false);
});

test('Audit Proof 2: Store save validation returns exact field error, accepts 08068850871, and enforces 1 store per org', async () => {
  const { app, store } = loadFullBackendServer();

  const missingCity = await callServer(app, 'POST', '/api/marketplace/store/save', {
    name: 'Test Store',
    category: 'Other',
    city: '',
    area: 'Ikeja',
    whatsapp: '08068850871',
    deliveryOption: 'Both',
  }, 'tok-owner-a');
  assert.equal(missingCity.status, 400);
  assert.equal(missingCity.data.code, 'VALIDATION_CITY_REQUIRED');
  assert.equal(missingCity.data.message, 'City is required.');

  const saveOk = await callServer(app, 'POST', '/api/marketplace/store/save', {
    name: 'Test Store',
    category: 'Other',
    city: 'Lagos',
    area: 'Ikeja',
    whatsapp: '08068850871',
    deliveryOption: 'Both',
  }, 'tok-owner-a');
  assert.equal(saveOk.status, 200);
  assert.equal(saveOk.data.store.whatsapp, '+2348068850871');
  assert.equal(saveOk.data.store.id, 'ORG-ALPHA');

  // Staff in same ORG-ALPHA can view store, but cannot overwrite store settings (Owner/Admin only)
  const staffFetch = await callServer(app, 'POST', '/api/marketplace/store/me', {}, 'tok-staff-a');
  assert.equal(staffFetch.status, 200);
  assert.equal(staffFetch.data.store.id, 'ORG-ALPHA');

  const staffEdit = await callServer(app, 'POST', '/api/marketplace/store/save', {
    name: 'Test Store Updated',
    category: 'Other',
    city: 'Lagos',
    area: 'Ikeja',
    whatsapp: '08068850871',
    deliveryOption: 'Both',
  }, 'tok-staff-a');
  assert.equal(staffEdit.status, 403);
  assert.equal(staffEdit.data.code, 'OWNER_OR_ADMIN_REQUIRED');

  const ownerEdit = await callServer(app, 'POST', '/api/marketplace/store/save', {
    name: 'Test Store Updated',
    category: 'Other',
    city: 'Lagos',
    area: 'Ikeja',
    whatsapp: '08068850871',
    deliveryOption: 'Both',
  }, 'tok-owner-a');
  assert.equal(ownerEdit.status, 200);
  assert.equal(store.stores.size, 1);
});

test('Audit Proof 3: Frontend paths match actual mounted backend routes for Store Save, Invoice Draft, Invoice Issue, Receipt Create', async () => {
  const { app } = loadFullBackendServer();

  // Extract mounted paths from live Express app + read frontend service sources
  const mktSrc = fs.readFileSync(path.resolve(__dirname, '../services/marketplaceService.ts'), 'utf8');
  const docSrc = fs.readFileSync(path.resolve(__dirname, '../services/documentService.ts'), 'utf8');

  const expectedFlows = [
    { src: mktSrc, path: '/api/marketplace/store/save', payload: { name: 'A', category: 'Other', city: 'Lagos', area: 'Ikeja', whatsapp: '08068850871', deliveryOption: 'Both' } },
    { src: docSrc, path: '/api/documents/invoices/save-draft', payload: { customerName: 'Buyer', items: [{ description: 'Item', quantity: 1, unitPrice: 100 }] } },
    { src: docSrc, path: '/api/documents/invoices/issue', payload: { customerName: 'Buyer', issuedByName: 'Alice', items: [{ description: 'Item', quantity: 1, unitPrice: 100 }] } },
    { src: docSrc, path: '/api/documents/receipts/create', payload: { payerName: 'Buyer', amountReceived: 100, paymentMethod: 'Cash', recordedByName: 'Alice' } },
  ];

  for (const flow of expectedFlows) {
    assert.ok(flow.src.includes(flow.path), `Frontend must call exact path ${flow.path}`);
    const res = await callServer(app, 'POST', flow.path, flow.payload, 'tok-owner-a');
    assert.notEqual(res.status, 404, `Mounted backend route ${flow.path} must not 404`);
    assert.equal(res.status, 200, `Mounted backend route ${flow.path} should succeed with valid payload`);
  }
});

test('Audit Proof 4: Cache isolation between two user IDs & QR code rejected as store logo', async () => {
  const asyncStore = new Map();
  let currentUser = { uid: 'uid-user-a', org_id: 'ORG-ALPHA' };

  const mktSvc = loadTs('services/marketplaceService.ts', {
    '@react-native-async-storage/async-storage': {
      getItem: async (k) => asyncStore.get(k) || null,
      setItem: async (k, v) => { asyncStore.set(k, v); },
      removeItem: async (k) => { asyncStore.delete(k); },
    },
    './inventoryService': {
      BACKEND_URL: 'https://example.com',
      getAuthSession: async () => ({ token: 'tok', user: currentUser }),
      uploadProductImagesToStorage: async (_o, _p, uris) => uris,
    },
  });

  // QR code rejection
  assert.equal(mktSvc.isQrImageUri('file:///cache/smartstock-qr-SS-ABC234.png'), true);
  assert.equal(mktSvc.isQrImageUri('file:///photos/my-shop-logo.png'), false);

  // Cache isolation between user A and user B
  const origFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      success: true,
      store: { id: 'ORG-ALPHA', ownerId: 'uid-user-a', org_id: 'ORG-ALPHA', name: 'Store A', logoUrl: 'file:///smartstock-qr-1.png' },
      listings: [],
    }),
  });
  const resA = await mktSvc.getMyStoreAndListings();
  assert.equal(resA.store.logoUrl, null); // QR logo stripped even if present

  // Switch to user B offline -> must NOT see User A's cached store
  currentUser = { uid: 'uid-user-b', org_id: 'ORG-BETA' };
  global.fetch = async () => { throw new Error('Offline'); };
  try {
    const resB = await mktSvc.getMyStoreAndListings();
    assert.equal(resB.store, null);
    assert.deepEqual(resB.listings, []);
  } finally {
    global.fetch = origFetch;
  }
});

test('Attachment Proof 5: Invoice draft/issue & Receipt with optional attachment, validation, base64 block, and org isolation', async () => {
  const { app } = loadFullBackendServer();

  // 1. Invoice draft without attachment still saves
  const noAtt = await callServer(app, 'POST', '/api/documents/invoices/save-draft', {
    org_id: 'ORG-ALPHA',
    customerName: 'Buyer One',
    items: [{ description: 'Item A', quantity: 1, unitPrice: 500 }],
    clientId: 'att-draft-0',
  }, 'tok-owner-a');
  assert.equal(noAtt.status, 200);
  assert.equal(noAtt.data.invoice.attachmentUrl, undefined);

  // 2. Invoice draft with valid attachment saves attachment fields
  const draftAtt = await callServer(app, 'POST', '/api/documents/invoices/save-draft', {
    org_id: 'ORG-ALPHA',
    customerName: 'Buyer Two',
    items: [{ description: 'Item B', quantity: 2, unitPrice: 1000 }],
    attachmentUrl: 'https://res.cloudinary.com/rv1pz3by/image/upload/inv.pdf',
    attachmentName: 'old_invoice.pdf',
    attachmentType: 'application/pdf',
    attachmentSize: 204800,
    clientId: 'att-draft-1',
  }, 'tok-owner-a');
  assert.equal(draftAtt.status, 200);
  assert.equal(draftAtt.data.invoice.attachmentUrl, 'https://res.cloudinary.com/rv1pz3by/image/upload/inv.pdf');
  assert.equal(draftAtt.data.invoice.attachmentName, 'old_invoice.pdf');
  assert.equal(draftAtt.data.invoice.attachmentType, 'application/pdf');
  assert.equal(draftAtt.data.invoice.attachmentSize, 204800);

  // 3. Invoice issue with valid attachment saves attachment fields
  const issueAtt = await callServer(app, 'POST', '/api/documents/invoices/issue', {
    org_id: 'ORG-ALPHA',
    customerName: 'Buyer Three',
    issuedByName: 'Alice Owner',
    items: [{ description: 'Item C', quantity: 1, unitPrice: 3000 }],
    attachmentUrl: 'https://res.cloudinary.com/rv1pz3by/image/upload/inv3.png',
    attachmentName: 'inv3.png',
    attachmentType: 'image/png',
    attachmentSize: 102400,
    clientId: 'att-issue-1',
  }, 'tok-owner-a');
  assert.equal(issueAtt.status, 200);
  assert.equal(issueAtt.data.invoice.attachmentUrl, 'https://res.cloudinary.com/rv1pz3by/image/upload/inv3.png');

  // 4. Receipt with valid attachment saves attachment fields
  const rcptAtt = await callServer(app, 'POST', '/api/documents/receipts/create', {
    org_id: 'ORG-ALPHA',
    payerName: 'Buyer Three',
    amountReceived: 3000,
    paymentMethod: 'Bank Transfer',
    recordedByName: 'Alice Owner',
    attachmentUrl: 'https://res.cloudinary.com/rv1pz3by/image/upload/rcpt.webp',
    attachmentName: 'teller.webp',
    attachmentType: 'image/webp',
    attachmentSize: 55000,
    clientId: 'att-rcpt-1',
  }, 'tok-owner-a');
  assert.equal(rcptAtt.status, 200);
  assert.equal(rcptAtt.data.receipt.attachmentUrl, 'https://res.cloudinary.com/rv1pz3by/image/upload/rcpt.webp');
  assert.equal(rcptAtt.data.receipt.attachmentType, 'image/webp');

  // 5. Invalid attachment type rejected with exact code
  const badType = await callServer(app, 'POST', '/api/documents/invoices/save-draft', {
    org_id: 'ORG-ALPHA',
    customerName: 'Buyer X',
    items: [{ description: 'Item', quantity: 1, unitPrice: 100 }],
    attachmentUrl: 'https://res.cloudinary.com/demo/raw/upload/script.exe',
    attachmentName: 'script.exe',
    attachmentType: 'application/x-msdownload',
    attachmentSize: 1000,
  }, 'tok-owner-a');
  assert.equal(badType.status, 400);
  assert.equal(badType.data.code, 'VALIDATION_ATTACHMENT_TYPE_INVALID');

  // 6. Attachment above 10MB rejected with exact code
  const tooBig = await callServer(app, 'POST', '/api/documents/receipts/create', {
    org_id: 'ORG-ALPHA',
    payerName: 'Buyer X',
    amountReceived: 100,
    paymentMethod: 'Cash',
    recordedByName: 'Alice Owner',
    attachmentUrl: 'https://res.cloudinary.com/demo/image/upload/huge.jpg',
    attachmentName: 'huge.jpg',
    attachmentType: 'image/jpeg',
    attachmentSize: 11 * 1024 * 1024,
  }, 'tok-owner-a');
  assert.equal(tooBig.status, 400);
  assert.equal(tooBig.data.code, 'VALIDATION_ATTACHMENT_TOO_LARGE');

  // 7. Base64 attachment data rejected
  const base64Attempt = await callServer(app, 'POST', '/api/documents/invoices/save-draft', {
    org_id: 'ORG-ALPHA',
    customerName: 'Buyer X',
    items: [{ description: 'Item', quantity: 1, unitPrice: 100 }],
    attachmentBase64: 'data:image/png;base64,iVBORw0KGgo=',
  }, 'tok-owner-a');
  assert.equal(base64Attempt.status, 400);
  assert.equal(base64Attempt.data.code, 'VALIDATION_ATTACHMENT_BASE64_FORBIDDEN');

  // 8. Another org user cannot access or modify document with attachment
  const crossCorrect = await callServer(app, 'POST', '/api/documents/invoices/correct', {
    id: issueAtt.data.invoice.id,
    org_id: 'ORG-BETA',
    reason: 'Hijack',
    correctedByName: 'Bob Owner',
    items: [{ description: 'Item C', quantity: 1, unitPrice: 3000 }],
  }, 'tok-owner-b');
  assert.equal(crossCorrect.status, 403);
});
