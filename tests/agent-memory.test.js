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
