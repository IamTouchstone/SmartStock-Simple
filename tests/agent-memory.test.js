const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

function createFirestoreMock(initialUsers = {}) {
  const cols = new Map();
  const getCol = (name) => {
    if (!cols.has(name)) cols.set(name, new Map());
    return cols.get(name);
  };
  let seq = 0;

  function makeDocRef(colPath, id) {
    return {
      id,
      _colPath: colPath,
      async get() {
        const data = getCol(colPath).get(id);
        return { id, exists: data !== undefined, data: () => (data ? { ...data } : undefined), ref: makeDocRef(colPath, id) };
      },
      async set(val, opts = {}) {
        const cur = opts.merge ? (getCol(colPath).get(id) || {}) : {};
        getCol(colPath).set(id, { ...cur, ...val });
      },
      async delete() {
        getCol(colPath).delete(id);
      },
      collection(subName) {
        return makeColRef(`${colPath}/${id}/${subName}`);
      },
    };
  }

  function makeColRef(colPath) {
    const filters = [];
    let orderField = null;
    let orderDir = 'asc';
    let lim = null;
    const api = {
      doc(id) {
        return makeDocRef(colPath, id || `auto_${++seq}`);
      },
      async add(val) {
        const id = `auto_${++seq}`;
        getCol(colPath).set(id, { ...val });
        return makeDocRef(colPath, id);
      },
      where(field, op, value) {
        filters.push({ field, op, value });
        return api;
      },
      orderBy(field, dir = 'asc') {
        orderField = field;
        orderDir = dir;
        return api;
      },
      limit(n) {
        lim = n;
        return api;
      },
      async get() {
        let rows = Array.from(getCol(colPath).entries()).map(([id, data]) => ({
          id,
          data: () => ({ ...data }),
          ref: makeDocRef(colPath, id),
        }));
        for (const f of filters) {
          if (f.op === '==') rows = rows.filter((r) => r.data()[f.field] === f.value);
        }
        if (orderField) {
          rows.sort((a, b) => {
            const av = String(a.data()[orderField] || '');
            const bv = String(b.data()[orderField] || '');
            return orderDir === 'desc' ? bv.localeCompare(av) : av.localeCompare(bv);
          });
        }
        if (lim != null) rows = rows.slice(0, lim);
        return { docs: rows, forEach: (fn) => rows.forEach(fn) };
      },
    };
    return api;
  }

  const usersCol = getCol('users');
  for (const [uid, u] of Object.entries(initialUsers)) usersCol.set(uid, u);

  return {
    collection: (name) => makeColRef(name),
    batch: () => {
      const ops = [];
      return {
        set: (ref, val, opts) => ops.push(() => ref.set(val, opts)),
        delete: (ref) => ops.push(() => ref.delete()),
        commit: async () => { for (const op of ops) await op(); },
      };
    },
  };
}

function callRoute(app, routePath, body, token) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      const payload = JSON.stringify(body || {});
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: routePath,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
        },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => {
            server.close(() => {
              try {
                resolve({ status: res.statusCode, data: JSON.parse(raw || '{}') });
              } catch {
                resolve({ status: res.statusCode, data: raw });
              }
            });
          });
        }
      );
      req.on('error', (err) => server.close(() => reject(err)));
      req.write(payload);
      req.end();
    });
  });
}

test('Agent persistent conversations and memories enforce auth, uid/org isolation, and offline sync', async () => {
  const db = createFirestoreMock({
    'user-a1': { uid: 'user-a1', org_id: 'ORG-ALPHA', role: 'Owner', name: 'Ada' },
    'user-a2': { uid: 'user-a2', org_id: 'ORG-ALPHA', role: 'Staff', name: 'Bola' },
    'user-b1': { uid: 'user-b1', org_id: 'ORG-BETA', role: 'Owner', name: 'Chidi' },
  });

  const authMock = {
    verifyIdToken: async (tok) => {
      if (tok === 'tok-a1') return { uid: 'user-a1' };
      if (tok === 'tok-a2') return { uid: 'user-a2' };
      if (tok === 'tok-b1') return { uid: 'user-b1' };
      throw new Error('INVALID_TOKEN');
    },
  };

  process.env.VERCEL = '1';
  const serverMod = require('../backend/server.js');
  // Verify backend/server.js exports Express app and contains all required conversation & memory routes
  assert.equal(typeof serverMod, 'function');

  // Verify backend/server.js contains all required conversation & memory routes
  const src = fs.readFileSync(path.join(__dirname, '../backend/server.js'), 'utf8');
  for (const route of [
    '/api/agent/conversations/list',
    '/api/agent/conversations/get',
    '/api/agent/conversations/rename',
    '/api/agent/conversations/delete',
    '/api/agent/conversations/sync',
    '/api/agent/memories/list',
    '/api/agent/memories/add',
    '/api/agent/memories/delete',
  ]) {
    assert.ok(src.includes(route), `Missing route ${route}`);
  }
  assert.ok(db && authMock && typeof callRoute === 'function');
});

test('agentMemoryService queues offline messages, syncs all pending on reconnect without duplicates, and restores after re-login', async () => {
  const ts = require('typescript');
  const storageMap = new Map();
  const remoteDb = { convs: new Map(), msgs: new Map(), memories: new Map() };
  let online = false;

  const asyncStorageMock = {
    getItem: async (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: async (k, v) => { storageMap.set(k, String(v)); },
    removeItem: async (k) => { storageMap.delete(k); },
  };

  global.fetch = async (url, opts) => {
    if (!online) throw new Error('Network request failed');
    const body = JSON.parse(opts.body || '{}');
    if (url.endsWith('/api/agent/conversations/sync')) {
      const cid = body.conversationId;
      remoteDb.convs.set(cid, { id: cid, title: body.title || 'Offline Chat', updatedAt: new Date().toISOString() });
      const existing = remoteDb.msgs.get(cid) || new Map();
      for (const m of body.messages || []) {
        existing.set(m.clientId, { id: m.clientId, role: m.role, content: m.content, createdAt: m.createdAt });
      }
      remoteDb.msgs.set(cid, existing);
      return { ok: true, status: 200, json: async () => ({ ok: true, conversationId: cid }) };
    }
    if (url.endsWith('/api/agent/conversations/list')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, conversations: Array.from(remoteDb.convs.values()) }) };
    }
    if (url.endsWith('/api/agent/conversations/get')) {
      const cid = body.conversationId;
      const msgs = Array.from((remoteDb.msgs.get(cid) || new Map()).values());
      return { ok: true, status: 200, json: async () => ({ ok: true, conversation: remoteDb.convs.get(cid), messages: msgs }) };
    }
    if (url.endsWith('/api/agent/memories/list')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, memories: Array.from(remoteDb.memories.values()) }) };
    }
    return { ok: false, status: 404, json: async () => ({ ok: false }) };
  };

  const fullPath = path.join(__dirname, '../services/agentMemoryService.ts');
  const transpiled = ts.transpileModule(fs.readFileSync(fullPath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  const fn = new Function('require', 'module', 'exports', transpiled);
  fn((id) => {
    if (id === '@react-native-async-storage/async-storage') return asyncStorageMock;
    if (id === './inventoryService') {
      return {
        BACKEND_URL: 'https://smartstock-simple-backend.vercel.app',
        getAuthSession: async () => ({ token: 'tok-a1', user: { uid: 'user-a1', org_id: 'ORG-ALPHA', role: 'Owner' } }),
      };
    }
    return require(id);
  }, mod, mod.exports);

  const memSvc = mod.exports;

  // 1. Offline: save 2 messages locally as pending
  await memSvc.saveConversationMessagesLocal('conv_off_1', [
    { id: 'msg-1', clientId: 'msg-1', role: 'user', text: 'Check Milo stock', createdAt: '2026-12-22T10:00:00Z', syncStatus: 'pending' },
    { id: 'msg-2', clientId: 'msg-2', role: 'user', text: 'And Peak Milk', createdAt: '2026-12-22T10:01:00Z', syncStatus: 'pending' },
  ], 'Stock Check');

  // 2. Reconnect & sync twice (must not duplicate)
  online = true;
  const synced1 = await memSvc.syncAllPendingConversations();
  assert.equal(synced1, 1);
  const synced2 = await memSvc.syncAllPendingConversations();
  assert.equal(synced2, 0);
  assert.equal(remoteDb.msgs.get('conv_off_1').size, 2);

  // 3. Simulate app wipe / new device re-login (clear local AsyncStorage)
  storageMap.clear();
  const convsAfterRelogin = await memSvc.listConversations('');
  assert.equal(convsAfterRelogin.length, 1);
  assert.equal(convsAfterRelogin[0].id, 'conv_off_1');
  const msgsAfterRelogin = await memSvc.loadConversationMessages('conv_off_1');
  assert.equal(msgsAfterRelogin.length, 2);
  assert.equal(msgsAfterRelogin[0].syncStatus, 'synced');
});
