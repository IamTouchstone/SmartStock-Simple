const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const Module = require('node:module');

function loadTsModule(relPath, mocks = {}) {
  const fullPath = path.join(__dirname, '..', relPath);
  const src = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;

  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(mocks, request)) return mocks[request];
    return originalLoad.call(this, request, parent, isMain);
  };
  const mod = { exports: {} };
  try {
    const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', transpiled);
    fn((id) => {
      if (Object.prototype.hasOwnProperty.call(mocks, id)) return mocks[id];
      return require(require.resolve(id, { paths: [path.dirname(fullPath)] }));
    }, mod, mod.exports, fullPath, path.dirname(fullPath));
    return mod.exports;
  } finally {
    Module._load = originalLoad;
  }
}

test('Expiry disposal queues into Outbox and adjusts local inventory when offline', async () => {
  const queued = [];
  const adjusted = [];
  const originalFetch = global.fetch;
  global.fetch = async () => { throw new Error('Network unreachable'); };

  try {
    const expirySvc = loadTsModule('services/expiryHistoryService.ts', {
      './inventoryService': {
        getAuthSession: async () => ({ token: 'tok-1', user: { org_id: 'ORG-ALPHA' } }),
      },
      './localDb': {
        addToOutbox: async (orgId, endpoint, payload, clientId) => {
          queued.push({ orgId, endpoint, payload, clientId });
          return clientId;
        },
        adjustInventoryLocal: async (orgId, sku, branch, delta) => {
          adjusted.push({ orgId, sku, branch, delta });
        },
      },
    });

    // Missing approval name must fail cleanly without queuing
    const noApproval = await expirySvc.recordExpiry({
      productId: 'p1',
      productName: 'Milo 400g',
      sku: 'MILO-1234',
      barcode: '5202611301234',
      supplier: 'Nestle',
      qty_sold: 5,
      qty_expired: 3,
      unit_cost: 2000,
      unit_price: 2500,
      expiry_date: '2026-10-01',
      disposed_at: '2026-12-01',
      action: 'thrown_away',
      branches: [{ branch: 'Main Warehouse', quantity: 10 }],
    });
    assert.equal(noApproval.success, false);
    assert.equal(queued.length, 0);

    // Offline with approval name queues into Outbox and adjusts local inventory
    const res = await expirySvc.recordExpiry({
      productId: 'p1',
      productName: 'Milo 400g',
      sku: 'MILO-1234',
      barcode: '5202611301234',
      supplier: 'Nestle',
      qty_sold: 5,
      qty_expired: 3,
      unit_cost: 2000,
      unit_price: 2500,
      expiry_date: '2026-10-01',
      disposed_at: '2026-12-01',
      action: 'thrown_away',
      approved_by_name: 'Chidi Manager',
      branches: [{ branch: 'Main Warehouse', quantity: 10 }],
    });

    assert.equal(res.success, true);
    assert.equal(queued.length, 1);
    assert.equal(queued[0].endpoint, '/api/history/disposal');
    assert.equal(queued[0].payload.approved_by_name, 'Chidi Manager');
    assert.equal(adjusted.length, 1);
    assert.equal(adjusted[0].delta, -3);

    // Online with approval name posts directly to backend without queuing to Outbox
    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, success: true }),
    });
    const onlineRes = await expirySvc.recordExpiry({
      productId: 'p1',
      productName: 'Milo 400g',
      sku: 'MILO-1234',
      barcode: '5202611301234',
      supplier: 'Nestle',
      qty_sold: 5,
      qty_expired: 2,
      unit_cost: 2000,
      unit_price: 2500,
      expiry_date: '2026-10-01',
      disposed_at: '2026-12-01',
      action: 'exchanged',
      approved_by_name: 'Chidi Manager',
      branches: [{ branch: 'Main Warehouse', quantity: 7 }],
    });
    assert.equal(onlineRes.success, true);
    assert.equal(queued.length, 1); // still 1 from offline test above

    const totals = expirySvc.calcTotals([
      { action: 'exchanged', qty_expired: 2, total_value: 1000 },
      { action: 'thrown_away', qty_expired: 3, total_value: 3000 },
    ]);
    assert.equal(totals.totalExpiredValue, 4000);
    assert.equal(totals.totalRecoveredValue, 1000);
    assert.equal(totals.netLoss, 3000);
  } finally {
    global.fetch = originalFetch;
  }
});

test('Multi-photo registration, Market Shopping Checklist, and AutoSync wiring are present', () => {
  const addItemSrc = fs.readFileSync(path.join(__dirname, '../app/(tabs)/add-item.tsx'), 'utf8');
  const agentSrc = fs.readFileSync(path.join(__dirname, '../app/(tabs)/agent.tsx'), 'utf8');
  const marketSrc = fs.readFileSync(path.join(__dirname, '../app/(tabs)/market.tsx'), 'utf8');
  const rootLayoutSrc = fs.readFileSync(path.join(__dirname, '../app/_layout.tsx'), 'utf8');
  const themeSrc = fs.readFileSync(path.join(__dirname, '../styles/theme.ts'), 'utf8');

  assert.equal(addItemSrc.includes('productImages'), true);
  assert.equal(addItemSrc.includes('images, customer_requested'), true);
  assert.equal(agentSrc.includes('Snap Back/Expiry Side'), true);
  assert.equal(agentSrc.includes('appendMode'), true);
  assert.equal(marketSrc.includes('Market Shopping Checklist'), true);
  assert.equal(marketSrc.includes('toggleMarketChecklist'), true);
  assert.equal(marketSrc.includes('updateMarketDates'), true);
  assert.equal(rootLayoutSrc.includes('startAutoSync'), true);
  assert.equal(themeSrc.includes('SMARTSTOCK_THEME'), true);
});
