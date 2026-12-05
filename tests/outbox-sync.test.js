const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const Module = require('node:module');

// Compile TypeScript services on-the-fly for Node unit testing with mocked React Native + SQLite
function loadTsService(relPath, mocks = {}) {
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
    fn((id) => requireFromMock(id, fullPath, mocks), mod, mod.exports, fullPath, path.dirname(fullPath));
    return mod.exports;
  } finally {
    Module._load = originalLoad;
  }
}

function requireFromMock(id, fromFile, mocks) {
  if (Object.prototype.hasOwnProperty.call(mocks, id)) return mocks[id];
  const resolved = require.resolve(id, { paths: [path.dirname(fromFile)] });
  return require(resolved);
}

function createInMemorySqlite() {
  const outbox = new Map();
  const meta = new Map();
  const checklist = new Map();
  return {
    outbox,
    meta,
    checklist,
    async openDatabaseAsync() {
      return {
        async execAsync() {},
        async runAsync(sql, params = []) {
          if (sql.includes('INSERT OR IGNORE INTO outbox')) {
            const [id, clientId, endpoint, payload, org_id, created_at] = params;
            const dup = Array.from(outbox.values()).some((r) => r.id === id || r.clientId === clientId);
            if (!dup) outbox.set(id, { id, clientId, endpoint, payload, org_id, created_at, attempts: 0, last_error: '' });
          } else if (sql.includes('DELETE FROM outbox WHERE id = ?')) {
            outbox.delete(params[0]);
          } else if (sql.includes('UPDATE outbox SET attempts = attempts + 1')) {
            const row = outbox.get(params[1]);
            if (row) { row.attempts += 1; row.last_error = params[0]; }
          } else if (sql.includes('INSERT OR REPLACE INTO sync_meta')) {
            meta.set(params[0], params[1]);
          } else if (sql.includes('INSERT OR REPLACE INTO market_checklist')) {
            checklist.set(params[0], { id: params[0], org_id: params[1], itemKey: params[2], checked: params[3], updated_at: params[4] });
          }
        },
        async getFirstAsync(sql, params = []) {
          if (sql.includes('COUNT(*) as c FROM outbox')) return { c: outbox.size };
          if (sql.includes('FROM sync_meta WHERE key = ?')) return meta.has(params[0]) ? { value: meta.get(params[0]) } : null;
          return null;
        },
        async getAllAsync(sql, params = []) {
          if (sql.includes('FROM outbox')) return Array.from(outbox.values());
          if (sql.includes('FROM market_checklist')) return Array.from(checklist.values()).filter((r) => r.org_id === params[0]);
          return [];
        },
      };
    },
  };
}

test('SQLite Outbox queuing, deduplication, retry, reconnect sync, and duplicate prevention', async () => {
  const sqlite = createInMemorySqlite();
  const localDb = loadTsService('services/localDb.ts', { 'expo-sqlite': sqlite });

  // 1. Duplicate clientId insertion is ignored cleanly
  const c1 = await localDb.addToOutbox('ORG-ALPHA', '/api/inventory/sale', { sku: 'MILO-1234', qty: 2 }, 'cid-dup-1');
  const c2 = await localDb.addToOutbox('ORG-ALPHA', '/api/inventory/sale', { sku: 'MILO-1234', qty: 2 }, 'cid-dup-1');
  assert.equal(c1, 'cid-dup-1');
  assert.equal(c2, 'cid-dup-1');
  assert.equal(await localDb.getOutboxCount(), 1);

  // Add second pending mutation
  await localDb.addToOutbox('ORG-ALPHA', '/api/market/checklist/toggle', { itemKey: 'k1', checked: true }, 'cid-chk-1');
  assert.equal(await localDb.getOutboxCount(), 2);

  // 2. Simulate syncService push with transient 500 failure then reconnection success
  let isConnected = false;
  let fetchCalls = [];
  let failOnce = true;

  const originalFetch = global.fetch;
  global.fetch = async (url, init) => {
    fetchCalls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    if (url.endsWith('/api/inventory/sale') && failOnce) {
      failOnce = false;
      return { ok: false, status: 500, json: async () => ({ error: 'TEMP_OUTAGE' }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, success: true, products: [] }) };
  };

  try {
    const syncService = loadTsService('services/syncService.ts', {
      'react-native': { AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) } },
      '@react-native-community/netinfo': {
        fetch: async () => ({ isConnected, isInternetReachable: isConnected }),
        addEventListener: () => () => {},
      },
      './inventoryService': {
        getAuthSession: async () => ({ token: 'firebase-jwt-123', user: { org_id: 'ORG-ALPHA' } }),
      },
      './localDb': localDb,
    });

    // While offline -> syncAll defers without losing queue
    const offRes = await syncService.syncAll();
    assert.equal(offRes.success, false);
    assert.equal(offRes.offline, true);
    assert.equal(await localDb.getOutboxCount(), 2);

    // Reconnect online -> first item fails 500 (attempts=1), second succeeds (removed)
    isConnected = true;
    const retryRes = await syncService.syncAll();
    assert.equal(retryRes.success, true);
    assert.equal(retryRes.pushed, 1);
    assert.equal(retryRes.failed, 1);
    assert.equal(await localDb.getOutboxCount(), 1);
    const remaining = await localDb.getPendingOutbox();
    assert.equal(remaining[0].attempts, 1);
    assert.equal(remaining[0].last_error, 'TEMP_OUTAGE');

    // Second sync -> remaining item succeeds and sends Authorization Bearer header + original clientId
    const secondRes = await syncService.syncAll();
    assert.equal(secondRes.success, true);
    assert.equal(secondRes.pushed, 1);
    assert.equal(secondRes.failed, 0);
    assert.equal(await localDb.getOutboxCount(), 0);
    assert.equal(fetchCalls[0].headers.Authorization, 'Bearer firebase-jwt-123');
    assert.equal(fetchCalls[0].body.clientId, 'cid-dup-1');
  } finally {
    global.fetch = originalFetch;
  }
});

test('outboxSync.ts delegates through authenticated syncService rather than unauthenticated local fetch', async () => {
  let delegated = false;
  const outboxSync = loadTsService('services/outboxSync.ts', {
    './syncService': {
      syncOutboxOnly: async () => {
        delegated = true;
        return { success: true, pushed: 0, failed: 0 };
      },
    },
  });
  const res = await outboxSync.processOutbox();
  assert.equal(delegated, true);
  assert.equal(res.success, true);
});
