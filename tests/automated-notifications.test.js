const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const Module = require('node:module');

function addDaysYmd(baseDate, offsetDays) {
  const d = new Date(baseDate);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function createNotificationMockEnv() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const authUsers = new Map([
    ['uid-owner-a', { uid: 'uid-owner-a', email: 'owner@alpha.com', emailVerified: true }],
    ['uid-mgr-a', { uid: 'uid-mgr-a', email: 'mgr@alpha.com', emailVerified: false }],
    ['uid-staff-a1', { uid: 'uid-staff-a1', email: 'staff1@alpha.com', emailVerified: true }],
    ['uid-staff-a2', { uid: 'uid-staff-a2', email: 'staff2@alpha.com', emailVerified: true }],
    ['uid-owner-b', { uid: 'uid-owner-b', email: 'owner@beta.com', emailVerified: true }],
  ]);

  const store = {
    users: new Map([
      ['uid-owner-a', { uid: 'uid-owner-a', org_id: 'ORG-ALPHA', org_name: 'Alpha Mart', role: 'Owner', email: 'owner@alpha.com', phone: '08012345678', whatsapp: '08012345678' }],
      ['uid-mgr-a', { uid: 'uid-mgr-a', org_id: 'ORG-ALPHA', org_name: 'Alpha Mart', role: 'Manager', email: 'mgr@alpha.com', phone: '+2348099999999' }],
      ['uid-staff-a1', { uid: 'uid-staff-a1', org_id: 'ORG-ALPHA', org_name: 'Alpha Mart', role: 'Staff', assigned_branch: 'Main Warehouse', email: 'staff1@alpha.com', phone: '+2348011111111' }],
      ['uid-staff-a2', { uid: 'uid-staff-a2', org_id: 'ORG-ALPHA', org_name: 'Alpha Mart', role: 'Staff', assigned_branch: 'Branch Two', email: 'staff2@alpha.com', phone: '+2348022222222' }],
      ['uid-owner-b', { uid: 'uid-owner-b', org_id: 'ORG-BETA', org_name: 'Beta Mart', role: 'Owner', email: 'owner@beta.com', phone: '+2348033333333' }],
    ]),
    company_settings: new Map([
      ['ORG-ALPHA', { org_id: 'ORG-ALPHA', companyName: 'Alpha Mart' }],
      ['ORG-BETA', { org_id: 'ORG-BETA', companyName: 'Beta Mart' }],
    ]),
    products: new Map([
      ['p-low', { sku: 'LOW-1', name: 'Low Stock Sugar', org_id: 'ORG-ALPHA', price: 500, cost: 400, safety_stock: 10, expiry_date: null }],
      ['p-exp', { sku: 'EXP-1', name: 'Expired Milk', org_id: 'ORG-ALPHA', price: 1200, cost: 900, safety_stock: 5, expiry_date: addDaysYmd(today, -2) }],
      ['p-7d', { sku: 'EXP-7D', name: 'Bread 7d', org_id: 'ORG-ALPHA', price: 800, cost: 600, safety_stock: 5, expiry_date: addDaysYmd(today, 7) }],
      ['p-30d', { sku: 'EXP-30D', name: 'Juice 30d', org_id: 'ORG-ALPHA', price: 1000, cost: 700, safety_stock: 5, expiry_date: addDaysYmd(today, 30) }],
      ['p-90d', { sku: 'EXP-90D', name: 'Cereal 90d', org_id: 'ORG-ALPHA', price: 2000, cost: 1500, safety_stock: 5, expiry_date: addDaysYmd(today, 90) }],
      ['p-1d', { sku: 'EXP-1D', name: 'Yogurt 1d', org_id: 'ORG-ALPHA', price: 600, cost: 400, safety_stock: 5, expiry_date: addDaysYmd(today, 1) }],
      ['p-beta', { sku: 'BETA-1', name: 'Beta Rice', org_id: 'ORG-BETA', price: 3000, cost: 2500, safety_stock: 10, expiry_date: null }],
    ]),
    inventory: new Map([
      ['ORG-ALPHA_LOW-1_Main_Warehouse', { org_id: 'ORG-ALPHA', sku: 'LOW-1', branch: 'Main Warehouse', quantity: 4 }],
      ['ORG-ALPHA_EXP-1_Main_Warehouse', { org_id: 'ORG-ALPHA', sku: 'EXP-1', branch: 'Main Warehouse', quantity: 12 }],
      ['ORG-ALPHA_EXP-7D_Main_Warehouse', { org_id: 'ORG-ALPHA', sku: 'EXP-7D', branch: 'Main Warehouse', quantity: 20 }],
      ['ORG-ALPHA_EXP-30D_Main_Warehouse', { org_id: 'ORG-ALPHA', sku: 'EXP-30D', branch: 'Main Warehouse', quantity: 20 }],
      ['ORG-ALPHA_EXP-90D_Main_Warehouse', { org_id: 'ORG-ALPHA', sku: 'EXP-90D', branch: 'Main Warehouse', quantity: 20 }],
      ['ORG-ALPHA_EXP-1D_Main_Warehouse', { org_id: 'ORG-ALPHA', sku: 'EXP-1D', branch: 'Main Warehouse', quantity: 20 }],
      ['ORG-BETA_BETA-1_Main_Warehouse', { org_id: 'ORG-BETA', sku: 'BETA-1', branch: 'Main Warehouse', quantity: 2 }],
    ]),
    notifications: new Map(),
    notification_deliveries: new Map(),
    notification_preferences: new Map(),
    push_tokens: new Map([
      ['uid-owner-a_t1', { uid: 'uid-owner-a', org_id: 'ORG-ALPHA', token: 'ExponentPushToken[valid-owner-a]', platform: 'android' }],
      ['uid-owner-b_t1', { uid: 'uid-owner-b', org_id: 'ORG-BETA', token: 'ExponentPushToken[valid-owner-b]', platform: 'ios' }],
    ]),
    activity_logs: new Map(),
    product_history: new Map(),
    expiry_history: new Map(),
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
        update(ref, val) { ops.push(() => ref.update(val)); },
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
        if (token === 'token-staff-a2') return { uid: 'uid-staff-a2', email: 'staff2@alpha.com' };
        if (token === 'token-owner-b') return { uid: 'uid-owner-b', email: 'owner@beta.com' };
        const err = new Error('Invalid Firebase ID token');
        err.code = 'auth/invalid-id-token';
        throw err;
      },
      async getUser(uid) {
        const rec = authUsers.get(uid);
        if (!rec) throw new Error('auth/user-not-found');
        return rec;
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

  return { app, store, authUsers, today };
}

async function callRoute(app, method, urlPath, body, token, extraHeaders = {}) {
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
    ...Object.fromEntries(Object.entries(extraHeaders).map(([k, v]) => [k.toLowerCase(), v])),
  };
  const rawStr = body ? JSON.stringify(body) : '';
  req.body = body || {};
  req.rawBody = Buffer.from(rawStr);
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

function clearProviderEnv() {
  const keys = [
    'RESEND_API_KEY', 'RESEND_FROM_EMAIL',
    'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER',
    'WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_BUSINESS_ACCOUNT_ID',
    'WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN', 'CRON_SECRET',
  ];
  for (const k of keys) delete process.env[k];
}

test('E.164 phone normalization and unconfigured test endpoint never fake sent status', async () => {
  clearProviderEnv();
  const { app } = createNotificationMockEnv();
  const { normalizeE164Phone } = app._notificationService;

  assert.equal(normalizeE164Phone('08012345678'), '+2348012345678');
  assert.equal(normalizeE164Phone('+234 801-234-5678'), '+2348012345678');
  assert.equal(normalizeE164Phone('invalid-phone'), null);

  // Test email channel when RESEND_API_KEY is missing -> 503 configured: false
  const testRes = await callRoute(app, 'POST', '/api/notifications/test', { org_id: 'ORG-ALPHA', channel: 'email' }, 'token-owner-a');
  assert.equal(testRes.status, 503);
  assert.equal(testRes.data.configured, false);
  assert.ok(testRes.data.missing.includes('RESEND_API_KEY'));
});

test('Low-stock, expired, expiring 90/30/7/1d detection, dedupe, and replenishment/disposal resolution', async () => {
  clearProviderEnv();
  process.env.CRON_SECRET = 'cron-secret-123';
  process.env.RESEND_API_KEY = 're_test_key';
  process.env.RESEND_FROM_EMAIL = 'SmartStock <noreply@smartstock.test>';

  const { app, store } = createNotificationMockEnv();
  const calls = [];
  app._notificationFetch = async (url, init) => {
    calls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
    return { ok: true, status: 200, async json() { return { id: `resend-${calls.length}` }; } };
  };

  // Unauthorized cron rejected
  const badCron = await callRoute(app, 'GET', '/api/cron/check-notifications', null, null);
  assert.equal(badCron.status, 401);

  // First cron run creates 6 ORG-ALPHA + 1 ORG-BETA = 7 notifications
  const run1 = await callRoute(app, 'POST', '/api/notifications/run-check', {}, null, { 'X-Cron-Secret': 'cron-secret-123' });
  assert.equal(run1.status, 200);
  assert.equal(run1.data.created, 7);
  assert.equal(run1.data.deduped, 0);

  const types = Array.from(store.notifications.values()).map((n) => n.type);
  for (const expected of ['LOW_STOCK', 'EXPIRED', 'EXPIRING_7D', 'EXPIRING_30D', 'EXPIRING_90D', 'EXPIRING_1D']) {
    assert.ok(types.includes(expected), `Missing notification type ${expected}`);
  }

  // Verify unverified manager (uid-mgr-a) did NOT receive email, while verified owner & staff1 did (staff2 excluded by branch)
  const alphaLowNotif = Array.from(store.notifications.values()).find((n) => n.org_id === 'ORG-ALPHA' && n.sku === 'LOW-1');
  const emailDeliveriesForLow = Array.from(store.notification_deliveries.values())
    .filter((d) => d.notification_id === alphaLowNotif.id && d.channel === 'email');
  const emailUids = emailDeliveriesForLow.map((d) => d.recipient_uid).sort();
  assert.deepEqual(emailUids, ['uid-owner-a', 'uid-staff-a1']);

  // Second cron run: duplicate prevention -> 0 created, 7 deduped
  const callsBeforeSecondRun = calls.length;
  const run2 = await callRoute(app, 'POST', '/api/notifications/run-check', {}, null, { 'X-Cron-Secret': 'cron-secret-123' });
  assert.equal(run2.status, 200);
  assert.equal(run2.data.created, 0);
  assert.equal(run2.data.deduped, 7);
  assert.equal(calls.length, callsBeforeSecondRun);

  // Replenish LOW-1 above safety_stock (4 + 20 = 24 > 10) -> LOW_STOCK marked RESOLVED
  const intakeRes = await callRoute(app, 'POST', '/api/inventory/intake', {
    org_id: 'ORG-ALPHA',
    sku: 'LOW-1',
    quantity: 20,
    branch: 'Main Warehouse',
    approved_by_name: 'Alpha Owner',
    clientId: 'intake-resolve-1',
  }, 'token-owner-a');
  assert.equal(intakeRes.status, 200);
  assert.equal(store.notifications.get(alphaLowNotif.id).status, 'RESOLVED');

  // Dispose Expired Milk (EXP-1) -> EXPIRED notification marked RESOLVED
  const expNotif = Array.from(store.notifications.values()).find((n) => n.org_id === 'ORG-ALPHA' && n.sku === 'EXP-1');
  const dispRes = await callRoute(app, 'POST', '/api/history/disposal', {
    org_id: 'ORG-ALPHA',
    sku: 'EXP-1',
    qty_expired: 12,
    supplier: 'Dairy Co',
    action: 'thrown_away',
    approved_by_name: 'Alpha Owner',
    clientId: 'disp-resolve-1',
  }, 'token-owner-a');
  assert.equal(dispRes.status, 200);
  assert.equal(store.notifications.get(expNotif.id).status, 'RESOLVED');
});

test('Cross-org isolation, branch filtering, disabled channels, and unverified phone opt-in enforcement', async () => {
  clearProviderEnv();
  process.env.CRON_SECRET = 'cron-secret-123';
  process.env.TWILIO_ACCOUNT_SID = 'AC123';
  process.env.TWILIO_AUTH_TOKEN = 'tok123';
  process.env.TWILIO_PHONE_NUMBER = '+15550001111';

  const { app, store } = createNotificationMockEnv();
  const twilioCalls = [];
  app._notificationFetch = async (url) => {
    if (String(url).includes('twilio.com')) twilioCalls.push(url);
    return { ok: true, status: 200, async json() { return { sid: 'SM123', data: { status: 'ok', id: 'push-1' } }; } };
  };

  // Run cron with SMS disabled by default (phone unverified -> default false)
  await callRoute(app, 'POST', '/api/notifications/run-check', { org_id: 'ORG-ALPHA' }, null, { 'X-Cron-Secret': 'cron-secret-123' });
  assert.equal(twilioCalls.length, 0);

  // Attempting to enable SMS without opt-in fails with 400 PHONE_OPT_IN_REQUIRED
  const noOptIn = await callRoute(app, 'POST', '/api/notifications/preferences/save', {
    org_id: 'ORG-ALPHA',
    sms: true,
    sms_opt_in: false,
  }, 'token-owner-a');
  assert.equal(noOptIn.status, 400);
  assert.equal(noOptIn.data.error, 'PHONE_OPT_IN_REQUIRED');

  // Explicit opt-in with local phone 08012345678 normalizes to +2348012345678
  const optInOk = await callRoute(app, 'POST', '/api/notifications/preferences/save', {
    org_id: 'ORG-ALPHA',
    sms: true,
    sms_opt_in: true,
    phone: '08012345678',
  }, 'token-owner-a');
  assert.equal(optInOk.status, 200);
  assert.equal(optInOk.data.phone, '+2348012345678');

  // Cross-org: ORG-BETA owner cannot list ORG-ALPHA notifications (403 WRONG_ORG)
  const crossList = await callRoute(app, 'POST', '/api/notifications/list', { org_id: 'ORG-ALPHA' }, 'token-owner-b');
  assert.equal(crossList.status, 403);
  assert.equal(crossList.data.error, 'WRONG_ORG');

  // Cross-org: ORG-BETA owner cannot mark ORG-ALPHA notification read
  const alphaNotif = Array.from(store.notifications.values()).find((n) => n.org_id === 'ORG-ALPHA');
  const crossRead = await callRoute(app, 'POST', '/api/notifications/mark-read', {
    org_id: 'ORG-BETA',
    notificationId: alphaNotif.id,
  }, 'token-owner-b');
  assert.equal(crossRead.status, 403);
  assert.equal(crossRead.data.error, 'WRONG_ORG');

  // Staff in Branch Two should NOT see Main Warehouse notifications
  const staff2List = await callRoute(app, 'POST', '/api/notifications/list', { org_id: 'ORG-ALPHA' }, 'token-staff-a2');
  assert.equal(staff2List.status, 200);
  assert.equal(staff2List.data.notifications.length, 0);

  // Staff in Main Warehouse sees them
  const staff1List = await callRoute(app, 'POST', '/api/notifications/list', { org_id: 'ORG-ALPHA' }, 'token-staff-a1');
  assert.equal(staff1List.status, 200);
  assert.ok(staff1List.data.notifications.length > 0);
});

test('Provider failure retry (max 3 attempts), DeviceNotRegistered cleanup, WhatsApp template block & webhook verification', async () => {
  clearProviderEnv();
  process.env.CRON_SECRET = 'cron-secret-123';
  process.env.RESEND_API_KEY = 're_test_key';
  process.env.WHATSAPP_TOKEN = 'wa_tok';
  process.env.WHATSAPP_PHONE_NUMBER_ID = '111222';
  process.env.WHATSAPP_BUSINESS_ACCOUNT_ID = '333444';
  process.env.WHATSAPP_APP_SECRET = 'wa_secret_xyz';
  process.env.WHATSAPP_VERIFY_TOKEN = 'verify_me';

  const { app, store } = createNotificationMockEnv();
  // Keep only 1 product in ORG-ALPHA to isolate retry counts cleanly
  for (const [k, v] of Array.from(store.products.entries())) {
    if (v.sku !== 'LOW-1') store.products.delete(k);
  }
  store.users.delete('uid-staff-a1');
  store.users.delete('uid-staff-a2');
  store.users.delete('uid-mgr-a');
  store.notification_preferences.set('uid-owner-a', {
    uid: 'uid-owner-a',
    org_id: 'ORG-ALPHA',
    email: true,
    sms: false,
    whatsapp: true,
    whatsapp_opt_in: true,
    push: true,
    low_stock: true,
    expired: true,
    expiring: true,
  });

  let resendAttempts = 0;
  app._notificationFetch = async (url) => {
    const u = String(url);
    if (u.includes('api.resend.com')) {
      resendAttempts++;
      return { ok: false, status: 503, async json() { return { message: 'Resend 503 transient' }; } };
    }
    if (u.includes('exp.host')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { data: { status: 'error', message: 'Not registered', details: { error: 'DeviceNotRegistered' } } };
        },
      };
    }
    if (u.includes('message_templates')) {
      // Template NOT approved -> should return BLOCKED_MISSING_TEMPLATE and never POST /messages
      return { ok: true, status: 200, async json() { return { data: [{ name: 'smartstock_low_stock', status: 'PENDING' }] }; } };
    }
    if (u.includes('/messages')) {
      throw new Error('WhatsApp /messages must NOT be called when template is not approved');
    }
    return { ok: false, status: 500, async json() { return {}; } };
  };

  const run = await callRoute(app, 'POST', '/api/notifications/run-check', { org_id: 'ORG-ALPHA' }, null, { 'X-Cron-Secret': 'cron-secret-123' });
  assert.equal(run.status, 200);
  assert.equal(resendAttempts, 3);

  const deliveries = Array.from(store.notification_deliveries.values());
  const emailDel = deliveries.find((d) => d.channel === 'email');
  assert.equal(emailDel.attempts, 3);
  assert.equal(emailDel.status, 'FAILED');

  const waDel = deliveries.find((d) => d.channel === 'whatsapp');
  assert.equal(waDel.status, 'BLOCKED_MISSING_TEMPLATE');

  // Push DeviceNotRegistered deleted invalid token
  assert.equal(store.push_tokens.has('uid-owner-a_t1'), false);

  // WhatsApp webhook signature verification + status update
  store.notification_deliveries.set('wa-del-1', {
    notification_id: 'n-1',
    org_id: 'ORG-ALPHA',
    channel: 'whatsapp',
    provider_id: 'wamid.HBgM123',
    status: 'SENT',
  });
  const webhookBody = {
    entry: [{
      changes: [{
        value: {
          statuses: [{ id: 'wamid.HBgM123', status: 'delivered' }],
        },
      }],
    }],
  };
  const badSig = await callRoute(app, 'POST', '/api/webhooks/whatsapp', webhookBody, null, { 'X-Hub-Signature-256': 'sha256=bad' });
  assert.equal(badSig.status, 401);

  const rawPayload = JSON.stringify(webhookBody);
  const validSig = 'sha256=' + crypto.createHmac('sha256', 'wa_secret_xyz').update(rawPayload).digest('hex');
  const goodHook = await callRoute(app, 'POST', '/api/webhooks/whatsapp', webhookBody, null, { 'X-Hub-Signature-256': validSig });
  assert.equal(goodHook.status, 200);
  assert.equal(goodHook.data.updated, 1);
  assert.equal(store.notification_deliveries.get('wa-del-1').status, 'DELIVERED');
});
