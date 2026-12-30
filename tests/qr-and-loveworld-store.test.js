const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const ts = require('typescript');

const OFFICIAL_URL = 'https://web.lwappstore.com/share/lW-APP-Y26-HI5752';

function loadTs(relPath, mocks = {}) {
  const fullPath = path.resolve(__dirname, '..', relPath);
  const src = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
    fileName: fullPath,
  }).outputText;

  const mod = { exports: {} };
  const dirname = path.dirname(fullPath);
  const customRequire = (req) => {
    if (Object.prototype.hasOwnProperty.call(mocks, req)) return mocks[req];
    if (req.startsWith('.')) {
      const resolved = path.resolve(dirname, req);
      const tsPath = `${resolved}.ts`;
      if (fs.existsSync(tsPath)) {
        return loadTs(path.relative(path.resolve(__dirname, '..'), tsPath), mocks);
      }
    }
    return Module.createRequire(fullPath)(req);
  };

  const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', transpiled);
  fn(mod.exports, customRequire, mod, fullPath, dirname);
  return mod.exports;
}

test('Prompt 2: Official LoveWorld App Store URL and invite helpers', () => {
  const cfg = loadTs('constants/config.ts');
  assert.equal(cfg.APP_DOWNLOAD_URL, OFFICIAL_URL);
  assert.ok(cfg.SMARTSTOCK_DOWNLOAD_INVITE.includes(OFFICIAL_URL));
  assert.ok(cfg.buildSmartStockDownloadInvite('Hello').includes('Hello'));
  assert.ok(cfg.buildSmartStockDownloadInvite('Hello').includes(OFFICIAL_URL));
});

test('Prompt 2: Existing SmartStock QR parsing preserved + App Download QR recognized', () => {
  const scanSvc = loadTs('services/scanService.ts', {
    '@react-native-async-storage/async-storage': { getItem: async () => null, setItem: async () => {} },
    'firebase/firestore': { doc: () => ({}), setDoc: async () => {} },
    '../firebaseConfig': { db: {} },
    './inventoryService': { BACKEND_URL: 'https://example.com', getAuthSession: async () => ({ token: 't', user: { org_id: 'ORG1' } }) },
    './lpoService': { getLpos: async () => [] },
  });

  // 1. Existing user QR still works
  const userQr = scanSvc.buildUserQrPayload('SS-ABC234', 'Touchstone Store');
  const parsedUser = scanSvc.parseSmartStockQr(userQr);
  assert.deepEqual(parsedUser, {
    v: 1,
    type: 'smartstock_user',
    smartId: 'SS-ABC234',
    companyName: 'Touchstone Store',
  });

  // 2. Existing LPO QR still works
  const parsedLpo = scanSvc.parseSmartStockQr(JSON.stringify({
    v: 1,
    type: 'smartstock_lpo',
    shareId: 'sh-1',
    token: 'tok-1',
  }));
  assert.equal(parsedLpo.type, 'smartstock_lpo');

  // 3. Official LoveWorld App Store QR recognized without breaking parseSmartStockQr
  assert.equal(scanSvc.isSmartStockAppDownloadQr(OFFICIAL_URL), true);
  assert.equal(scanSvc.isSmartStockAppDownloadQr('smartstock://scan'), true);
  assert.equal(scanSvc.isSmartStockAppDownloadQr('https://evil.example.com'), false);
  assert.equal(scanSvc.parseSmartStockQr(OFFICIAL_URL), null);
});

test('Prompt 2: LPO share text preserves document and supports optional download invitation', () => {
  const lpoSvc = loadTs('services/lpoService.ts', {
    '@react-native-async-storage/async-storage': { getItem: async () => null, setItem: async () => {} },
    './inventoryService': { getAuthSession: async () => ({ token: 't', user: { org_id: 'ORG1' } }) },
  });

  const sampleLpo = {
    lpoNumber: 'LPO-2026-001',
    buyerName: 'Alpha Mart',
    supplierName: 'Nestle',
    currencySymbol: '₦',
    items: [{ name: 'Milo 400g', quantity: 10, unitPrice: 2500, total: 25000 }],
    grandTotal: 25000,
    deliveryDate: '2026-12-30',
    deliveryLocation: 'Main Warehouse',
    paymentTerms: 'Payment on delivery',
    approvedByName: 'Alice Owner',
  };

  const defaultText = lpoSvc.buildShareText(sampleLpo);
  assert.ok(defaultText.includes('LPO-2026-001'));
  assert.ok(defaultText.includes('Milo 400g'));
  assert.equal(defaultText.includes(OFFICIAL_URL), false);

  const invitedText = lpoSvc.buildShareText(sampleLpo, { includeDownloadInvite: true });
  assert.ok(invitedText.includes('LPO-2026-001'));
  assert.ok(invitedText.includes('Milo 400g'));
  assert.ok(invitedText.includes(OFFICIAL_URL));
});

test('Prompt 2: backend/fileShares.js defaults appDownloadUrl to official LoveWorld URL and Agent prompt includes it', () => {
  const origEnv = process.env.SMARTSTOCK_APP_DOWNLOAD_URL;
  delete process.env.SMARTSTOCK_APP_DOWNLOAD_URL;
  try {
    const fileSharesPath = path.resolve(__dirname, '../backend/fileShares.js');
    delete require.cache[fileSharesPath];
    const { createFileShareService } = require(fileSharesPath);
    const svc = createFileShareService({
      getDb: () => null,
      getAdmin: () => ({}),
      getBucket: () => null,
      notificationService: {},
      safeClientDocId: (a, b) => `${a}_${b}`,
    });
    assert.equal(svc.getAppDownloadUrl(), OFFICIAL_URL);
  } finally {
    if (origEnv !== undefined) process.env.SMARTSTOCK_APP_DOWNLOAD_URL = origEnv;
  }

  const serverSrc = fs.readFileSync(path.resolve(__dirname, '../backend/server.js'), 'utf8');
  assert.ok(serverSrc.includes(OFFICIAL_URL), 'backend/server.js Agent prompt must include official LoveWorld URL');

  const scanSrc = fs.readFileSync(path.resolve(__dirname, '../app/scan.tsx'), 'utf8');
  assert.ok(scanSrc.includes('APP_DOWNLOAD_URL'), 'app/scan.tsx must use APP_DOWNLOAD_URL for App Download QR');
  assert.ok(scanSrc.includes('SmartStock App Download QR'), 'app/scan.tsx must render separate App Download QR');

  const modalSrc = fs.readFileSync(path.resolve(__dirname, '../components/ShareDocumentModal.tsx'), 'utf8');
  assert.ok(modalSrc.includes('includeDownloadInvite'), 'ShareDocumentModal must support optional download invitation');
});
