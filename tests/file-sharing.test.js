const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const Module = require('node:module');

function createShareMockEnv() {
  const authUsers = new Map([
    ['uid-sup-a', { uid: 'uid-sup-a', email: 'sup@alpha.com', emailVerified: true }],
    ['uid-buy-b', { uid: 'uid-buy-b', email: 'buyer@beta.com', emailVerified: true }],
    ['uid-other-c', { uid: 'uid-other-c', email: 'other@gamma.com', emailVerified: true }],
  ]);

  const store = {
    users: new Map([
      ['uid-sup-a', { uid: 'uid-sup-a', org_id: 'ORG-ALPHA', org_name: 'Alpha Distributors', role: 'Owner', fullName: 'Alpha Supplier', email: 'sup@alpha.com', phone: '+2348011111111' }],
      ['uid-buy-b', { uid: 'uid-buy-b', org_id: 'ORG-BETA', org_name: 'Beta Supermarket', role: 'Owner', fullName: 'Beta Buyer', email: 'buyer@beta.com', phone: '+2348022222222' }],
      ['uid-other-c', { uid: 'uid-other-c', org_id: 'ORG-GAMMA', org_name: 'Gamma Store', role: 'Owner', fullName: 'Gamma User', email: 'other@gamma.com', phone: '+2348033333333' }],
    ]),
    file_shares: new Map(),
    file_share_events: new Map(),
    notifications: new Map(),
    notification_deliveries: new Map(),
    notification_preferences: new Map(),
    push_tokens: new Map([
      ['uid-buy-b_t1', { uid: 'uid-buy-b', org_id: 'ORG-BETA', token: 'ExponentPushToken[buyer-b-token]', platform: 'android' }],
    ]),
  };

  let autoCounter = 1;
  function makeDocRef(colName, id) {
    const colMap = store[colName] || (store[colName] = new Map());
    const docId = id || `${colName}-auto-${autoCounter++}`;
    return {
      id: docId,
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
        if (opts && opts.merge && prev) colMap.set(docId, { ...prev, ...structuredClone(val) });
        else colMap.set(docId, structuredClone(val));
      },
      async update(val) {
        const prev = colMap.get(docId);
        if (!prev) throw new Error('NOT_FOUND');
        colMap.set(docId, { ...prev, ...structuredClone(val) });
      },
      async delete() { colMap.delete(docId); },
    };
  }

  function makeQuery(colName, filters = [], limitVal = null) {
    return {
      where(field, op, value) { return makeQuery(colName, [...filters, { field, op, value }], limitVal); },
      orderBy() { return this; },
      limit(n) { return makeQuery(colName, filters, n); },
      async get() {
        const colMap = store[colName] || new Map();
        const docs = [];
        for (const [id, data] of colMap.entries()) {
          const matches = filters.every((f) => (f.op === '==' ? data[f.field] === f.value : true));
          if (matches) {
            const ref = makeDocRef(colName, id);
            docs.push({ id, ref, data: () => structuredClone(data) });
          }
        }
        const sliced = limitVal ? docs.slice(0, limitVal) : docs;
        return { empty: sliced.length === 0, size: sliced.length, docs: sliced, forEach(cb) { sliced.forEach(cb); } };
      },
    };
  }

  const firestoreInstance = {
    collection(colName) {
      if (!store[colName]) store[colName] = new Map();
      return {
        doc(id) { return makeDocRef(colName, id); },
        async add(data) { const ref = makeDocRef(colName); await ref.set(data); return ref; },
        where(field, op, value) { return makeQuery(colName, [{ field, op, value }]); },
        async get() { return makeQuery(colName, []).get(); },
      };
    },
    batch() {
      const ops = [];
      return {
        set(ref, val, opts) { ops.push(() => ref.set(val, opts)); },
        update(ref, val) { ops.push(() => ref.update(val)); },
        delete(ref) { ops.push(() => ref.delete()); },
        async commit() { for (const op of ops) await op(); },
      };
    },
    async runTransaction(fn) {
      const postOps = [];
      const tx = {
        async get(r) { return r.get(); },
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
        if (token === 'token-sup-a') return { uid: 'uid-sup-a', email: 'sup@alpha.com' };
        if (token === 'token-buy-b') return { uid: 'uid-buy-b', email: 'buyer@beta.com' };
        if (token === 'token-other-c') return { uid: 'uid-other-c', email: 'other@gamma.com' };
        const err = new Error('Invalid Firebase ID token');
        err.code = 'auth/invalid-id-token';
        throw err;
      },
      async getUser(uid) {
        const u = authUsers.get(uid);
        if (!u) throw new Error('auth/user-not-found');
        return u;
      },
    }),
  };

  const originalLoad = Module._load;
  process.env.VERCEL = '1';
  const serverPath = require.resolve('../backend/server.js');
  delete require.cache[serverPath];
  Module._load = function (request, parent, isMain) {
    if (request === 'firebase-admin') return mockAdmin;
    return originalLoad.call(this, request, parent, isMain);
  };
  let app;
  try {
    app = require('../backend/server.js');
  } finally {
    Module._load = originalLoad;
  }
  app._notificationDelayScale = 0;

  return { app, store };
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
  req.rawBody = Buffer.from(body ? JSON.stringify(body) : '');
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
    res.writeHead = (code, hdrs) => { res.statusCode = code; if (hdrs) Object.entries(hdrs).forEach(([k, v]) => res.setHeader(k, v)); return res; };
    res.write = (chunk) => { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); return true; };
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

function clearShareEnv() {
  for (const k of [
    'RESEND_API_KEY', 'RESEND_FROM_EMAIL',
    'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER',
    'WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_BUSINESS_ACCOUNT_ID',
    'SMARTSTOCK_APP_DOWNLOAD_URL', 'FILE_SHARE_EXPIRY_DAYS',
  ]) {
    delete process.env[k];
  }
}

test('Supplier -> Buyer (both on app) with Cloudinary URL: Buyer sees file in inbox, receives notification, views URL directly, and cross-org leak is blocked', async () => {
  clearShareEnv();
  const { app, store } = createShareMockEnv();

  const pushPayloads = [];
  app._notificationFetch = async (url, init) => {
    if (String(url).includes('exp.host')) {
      pushPayloads.push(JSON.parse(init.body));
      return { ok: true, status: 200, async json() { return { data: { status: 'ok', id: 'push-share-1' } }; } };
    }
    return { ok: false, status: 500, async json() { return {}; } };
  };

  // Search recipient by email
  const searchRes = await callRoute(app, 'POST', '/api/share/recipients/search', { org_id: 'ORG-ALPHA', query: 'beta.com' }, 'token-sup-a');
  assert.equal(searchRes.status, 200);
  assert.equal(searchRes.data.users.length, 1);
  assert.equal(searchRes.data.users[0].uid, 'uid-buy-b');

  const cloudUrl = 'https://res.cloudinary.com/rv1pz3by/image/upload/v1700000000/smartstock_shares/ORG-ALPHA/INV-101.pdf';

  // Send Invoice PDF via Cloudinary URL to SmartStock Buyer
  const sendRes = await callRoute(app, 'POST', '/api/share/send', {
    org_id: 'ORG-ALPHA',
    recipient_uid: 'uid-buy-b',
    storage_path: cloudUrl,
    file_url: cloudUrl,
    file_name: 'INV-101.pdf',
    file_type: 'application/pdf',
    file_size: 4096,
    doc_type: 'Invoice',
    invoice_id: 'INV-101',
    amount: 50000,
    note: 'Invoice for 20 cartons - due 20 Dec',
    clientId: 'share-c-1',
  }, 'token-sup-a');
  assert.equal(sendRes.status, 200);
  assert.equal(sendRes.data.deduped, false);
  assert.equal(pushPayloads.length, 1);
  assert.equal(pushPayloads[0].data.screen, '/shared-files');

  // Verify stored doc has Cloudinary storage_path and file_url
  const savedShare = store.file_shares.get(sendRes.data.share.id);
  assert.equal(savedShare.storage_path, cloudUrl);
  assert.equal(savedShare.file_url, cloudUrl);

  // Duplicate clientId does NOT duplicate share or re-send push
  const dupRes = await callRoute(app, 'POST', '/api/share/send', {
    org_id: 'ORG-ALPHA',
    recipient_uid: 'uid-buy-b',
    storage_path: cloudUrl,
    file_url: cloudUrl,
    file_name: 'INV-101.pdf',
    file_type: 'application/pdf',
    file_size: 4096,
    clientId: 'share-c-1',
  }, 'token-sup-a');
  assert.equal(dupRes.status, 200);
  assert.equal(dupRes.data.deduped, true);
  assert.equal(pushPayloads.length, 1);

  // Buyer sees file in inbox (POST /api/share/inbox)
  const buyerInbox = await callRoute(app, 'POST', '/api/share/inbox', { org_id: 'ORG-BETA' }, 'token-buy-b');
  assert.equal(buyerInbox.status, 200);
  assert.equal(buyerInbox.data.received.length, 1);
  assert.equal(buyerInbox.data.received[0].file_name, 'INV-101.pdf');
  assert.equal(buyerInbox.data.received[0].status, 'New');
  assert.equal(buyerInbox.data.received[0].shareToken, undefined);

  // Buyer views file -> returns Cloudinary URL directly with NO STORAGE_NOT_CONFIGURED error
  const shareId = buyerInbox.data.received[0].id;
  const viewRes = await callRoute(app, 'POST', '/api/share/mark-viewed', {
    org_id: 'ORG-BETA',
    shareId,
    action: 'VIEWED',
    includeSignedUrl: true,
  }, 'token-buy-b');
  assert.equal(viewRes.status, 200);
  assert.equal(viewRes.data.status, 'Viewed');
  assert.equal(viewRes.data.signedUrl, cloudUrl);

  // Cross-org leak test: Org C user sees 0 received shares and cannot access Org A/B share
  const otherInbox = await callRoute(app, 'POST', '/api/share/inbox', { org_id: 'ORG-GAMMA' }, 'token-other-c');
  assert.equal(otherInbox.status, 200);
  assert.equal(otherInbox.data.received.length, 0);
  assert.equal(otherInbox.data.sent.length, 0);

  const crossView = await callRoute(app, 'POST', '/api/share/mark-viewed', {
    org_id: 'ORG-GAMMA',
    shareId,
    action: 'VIEWED',
    includeSignedUrl: true,
  }, 'token-other-c');
  assert.equal(crossView.status, 403);
  assert.equal(crossView.data.error, 'WRONG_ORG');
});

test('Supplier -> External buyer via WhatsApp Cloud API: public link opens, returns Cloudinary downloadUrl, expires & revokes cleanly', async () => {
  clearShareEnv();
  process.env.WHATSAPP_TOKEN = 'wa-tok';
  process.env.WHATSAPP_PHONE_NUMBER_ID = '111222';
  process.env.WHATSAPP_BUSINESS_ACCOUNT_ID = '333444';
  process.env.SMARTSTOCK_APP_DOWNLOAD_URL = 'https://play.google.com/store/apps/details?id=com.smartstock.app';

  const { app, store } = createShareMockEnv();
  const waPayloads = [];
  app._notificationFetch = async (url, init) => {
    const u = String(url);
    if (u.includes('message_templates')) {
      return { ok: true, status: 200, async json() { return { data: [{ name: 'smartstock_file_shared', status: 'APPROVED' }] }; } };
    }
    if (u.includes('/messages')) {
      waPayloads.push(JSON.parse(init.body));
      return { ok: true, status: 200, async json() { return { messages: [{ id: 'wamid.share.1' }] }; } };
    }
    return { ok: false, status: 500, async json() { return {}; } };
  };

  const cloudUrl = 'https://res.cloudinary.com/rv1pz3by/image/upload/v1700000000/smartstock_shares/ORG-ALPHA/INV-202.pdf';

  // Send to external buyer via WhatsApp
  const sendExt = await callRoute(app, 'POST', '/api/share/send', {
    org_id: 'ORG-ALPHA',
    recipient_name: 'Chidi External Buyer',
    recipient_phone: '08055556666',
    channel: 'whatsapp',
    storage_path: cloudUrl,
    file_url: cloudUrl,
    file_name: 'INV-202.pdf',
    file_type: 'application/pdf',
    file_size: 2048,
    doc_type: 'Invoice',
    invoice_id: 'INV-202',
    amount: 75000,
    note: 'Pay within 7 days',
    clientId: 'ext-wa-1',
  }, 'token-sup-a');
  assert.equal(sendExt.status, 200);
  assert.equal(waPayloads.length, 1);
  assert.equal(waPayloads[0].template.name, 'smartstock_file_shared');
  assert.equal(waPayloads[0].to, '2348055556666');

  const shareUrl = sendExt.data.shareUrl;
  const shareToken = shareUrl.split('/share/')[1];
  assert.equal(shareToken.length, 32);

  // Public link opens without auth, returns Cloudinary downloadUrl directly and configured appDownloadUrl
  const pubRes = await callRoute(app, 'GET', `/api/share/${shareToken}`, null, null);
  assert.equal(pubRes.status, 200);
  assert.equal(pubRes.data.share.sender_org_name, 'Alpha Distributors');
  assert.equal(pubRes.data.share.amount, 75000);
  assert.equal(pubRes.data.downloadUrl, cloudUrl);
  assert.equal(pubRes.data.appDownloadUrl, 'https://play.google.com/store/apps/details?id=com.smartstock.app');

  // Expired link -> 410 SHARE_EXPIRED
  const shareId = sendExt.data.share.id;
  const docRef = store.file_shares.get(shareId);
  docRef.expires_at = new Date(Date.now() - 60000).toISOString();
  const expRes = await callRoute(app, 'GET', `/api/share/${shareToken}`, null, null);
  assert.equal(expRes.status, 410);
  assert.equal(expRes.data.error, 'SHARE_EXPIRED');

  // Restore expiry, then revoke -> 410 SHARE_REVOKED
  docRef.expires_at = new Date(Date.now() + 86400000).toISOString();
  const revRes = await callRoute(app, 'POST', '/api/share/revoke', { org_id: 'ORG-ALPHA', shareId }, 'token-sup-a');
  assert.equal(revRes.status, 200);
  const afterRev = await callRoute(app, 'GET', `/api/share/${shareToken}`, null, null);
  assert.equal(afterRev.status, 410);
  assert.equal(afterRev.data.error, 'SHARE_REVOKED');
});

test('Oversize file, invalid file type, and unconfigured external provider fail cleanly without creating fake share doc', async () => {
  clearShareEnv();
  const { app, store } = createShareMockEnv();
  const cloudUrl = 'https://res.cloudinary.com/rv1pz3by/image/upload/v1700000000/smartstock_shares/ORG-ALPHA/file.pdf';

  // Wrong file type rejected
  const badType = await callRoute(app, 'POST', '/api/share/send', {
    org_id: 'ORG-ALPHA',
    recipient_uid: 'uid-buy-b',
    storage_path: cloudUrl,
    file_name: 'malware.exe',
    file_type: 'application/x-msdownload',
    file_size: 1200,
  }, 'token-sup-a');
  assert.equal(badType.status, 400);
  assert.ok(badType.data.error.includes('INVALID_FILE_TYPE'));

  // Oversize file (>10MB) rejected
  const bigRes = await callRoute(app, 'POST', '/api/share/send', {
    org_id: 'ORG-ALPHA',
    recipient_uid: 'uid-buy-b',
    storage_path: cloudUrl,
    file_name: 'huge.pdf',
    file_type: 'application/pdf',
    file_size: 10 * 1024 * 1024 + 10,
  }, 'token-sup-a');
  assert.equal(bigRes.status, 400);
  assert.ok(bigRes.data.error.includes('FILE_TOO_LARGE'));

  // External buyer when Twilio env is missing -> fails visibly (503), creates NO file_shares doc
  const noProv = await callRoute(app, 'POST', '/api/share/send', {
    org_id: 'ORG-ALPHA',
    recipient_name: 'External Buyer',
    recipient_phone: '08055556666',
    channel: 'sms',
    storage_path: cloudUrl,
    file_url: cloudUrl,
    file_name: 'INV-303.pdf',
    file_type: 'application/pdf',
    file_size: 2048,
  }, 'token-sup-a');
  assert.equal(noProv.status, 503);
  assert.ok(noProv.data.missing.includes('TWILIO_ACCOUNT_SID'));
  assert.equal(store.file_shares.size, 0);
});

test('Self-send JPG via Cloudinary URL appears in Sent and Received and strips _host.exp.exponent / cache paths', async () => {
  clearShareEnv();
  const { app } = createShareMockEnv();

  app._notificationFetch = async () => ({
    ok: true,
    status: 200,
    async json() { return { data: { status: 'ok', id: 'push-self-1' } }; },
  });

  // Search own email -> returns self
  const selfSearch = await callRoute(app, 'POST', '/api/share/recipients/search', {
    org_id: 'ORG-ALPHA',
    query: 'sup@alpha.com',
  }, 'token-sup-a');
  assert.equal(selfSearch.status, 200);
  assert.equal(selfSearch.data.users.length, 1);
  assert.equal(selfSearch.data.users[0].uid, 'uid-sup-a');

  const cloudJpg = 'https://res.cloudinary.com/rv1pz3by/image/upload/v1700000000/smartstock_shares/ORG-ALPHA/Screenshot_20261216.jpg';
  const sendSelf = await callRoute(app, 'POST', '/api/share/send', {
    org_id: 'ORG-ALPHA',
    recipient_uid: 'uid-sup-a',
    storage_path: cloudJpg,
    file_url: cloudJpg,
    file_name: '/data/user/0/cache/Screenshot_20261216_host.exp.exponent.jpg',
    file_type: 'image/jpeg',
    file_size: 4096,
    doc_type: 'Document',
    note: 'Self test JPG',
    clientId: 'self-jpg-1',
  }, 'token-sup-a');
  assert.equal(sendSelf.status, 200);
  assert.equal(sendSelf.data.share.file_name, 'Screenshot_20261216.jpg');

  const inbox = await callRoute(app, 'POST', '/api/share/inbox', { org_id: 'ORG-ALPHA' }, 'token-sup-a');
  assert.equal(inbox.status, 200);
  assert.equal(inbox.data.sent.length, 1);
  assert.equal(inbox.data.sent[0].file_name, 'Screenshot_20261216.jpg');
  assert.equal(inbox.data.received.length, 1);
});
