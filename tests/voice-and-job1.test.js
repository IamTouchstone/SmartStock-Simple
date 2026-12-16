const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { EventEmitter } = require('node:events');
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

function createVoiceSvc() {
  return loadTsModule('services/voiceService.ts', {
    'react': { useEffect: () => {}, useRef: (v) => ({ current: v }) },
    'expo-audio': {
      AudioModule: { setAudioModeAsync: async () => {}, requestRecordingPermissionsAsync: async () => ({ status: 'granted' }) },
      createAudioPlayer: () => ({ play: () => {} }),
      useAudioRecorder: () => null,
      RecordingPresets: { HIGH_QUALITY: {} },
    },
    'expo-file-system/legacy': {
      getInfoAsync: async () => ({ exists: true, size: 2048 }),
      readAsStringAsync: async () => '',
    },
    'expo-speech': {
      speak: () => {},
      stop: async () => {},
    },
    'expo-speech-recognition': {
      ExpoSpeechRecognitionModule: {
        start: () => {},
        stop: () => {},
        abort: () => {},
        isRecognitionAvailable: () => true,
        requestPermissionsAsync: async () => ({ granted: true }),
      },
    },
    './inventoryService': {
      BACKEND_URL: 'https://example.test',
      getAuthSession: async () => ({ token: 't', user: { org_id: 'ORG-1' } }),
    },
  });
}

function loadServerWithMock() {
  const store = {
    users: new Map([
      ['uid-owner-a', { org_id: 'ORG-ALPHA', role: 'Owner', fullName: 'Alpha Owner', org_name: 'Alpha Store', currency: 'NGN', currency_symbol: '₦' }],
      ['uid-owner-b', { org_id: 'ORG-BETA', role: 'Owner', fullName: 'Beta Owner', org_name: 'Beta Store', currency: 'NGN', currency_symbol: '₦' }],
    ]),
    products: new Map([
      ['prod-1', { sku: 'CWAY-1201', name: 'Cway Water 75cl', org_id: 'ORG-ALPHA', price: 200, cost: 150, safety_stock: 10 }],
    ]),
    inventory: new Map([
      ['ORG-ALPHA_CWAY-1201_Main_Warehouse', { org_id: 'ORG-ALPHA', sku: 'CWAY-1201', branch: 'Main Warehouse', quantity: 4 }],
    ]),
    sales: new Map(),
    activity_logs: new Map(),
    company_settings: new Map(),
  };

  let autoCounter = 1;
  function makeDocRef(colName, id) {
    const colMap = store[colName] || (store[colName] = new Map());
    const docId = id || `${colName}-auto-${autoCounter++}`;
    return {
      id: docId,
      async get() {
        const data = colMap.get(docId);
        return { id: docId, exists: data !== undefined, data: () => (data ? structuredClone(data) : undefined), ref: this };
      },
      async set(val, opts) {
        const prev = colMap.get(docId);
        colMap.set(docId, opts && opts.merge && prev ? { ...prev, ...structuredClone(val) } : structuredClone(val));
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
          if (filters.every((f) => (f.op === '==' ? data[f.field] === f.value : true))) {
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
        if (token === 'token-owner-b') return { uid: 'uid-owner-b', email: 'owner@beta.com' };
        const err = new Error('Invalid token');
        err.code = 'auth/invalid-id-token';
        throw err;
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
  try {
    const app = require('../backend/server.js');
    return { app, store };
  } finally {
    Module._load = originalLoad;
  }
}

async function callRoute(app, method, urlPath, body, token) {
  const sock = new EventEmitter();
  sock.remoteAddress = '127.0.0.1';
  sock.destroyed = false;
  const req = new http.IncomingMessage(sock);
  req.method = method;
  req.url = urlPath;
  req.originalUrl = urlPath;
  req.headers = { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) };
  req.body = body || {};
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
    app.handle(req, res, (err) => (err ? reject(err) : resolve({ status: 404, data: {} })));
  });
}

test('Job 1: alertsService migrates legacy permanent DISMISS, expires DISMISS in 24h, and restores via clearAllSnoozedAlerts', async () => {
  const kv = new Map();
  kv.set('smartstock_dismissed_alerts', JSON.stringify(['low-1']));

  const alertsSvc = loadTsModule('services/alertsService.ts', {
    'expo-notifications': {
      setNotificationHandler: () => {},
      requestPermissionsAsync: async () => ({ status: 'granted' }),
      scheduleNotificationAsync: async () => 'id-1',
    },
    '@react-native-async-storage/async-storage': {
      getItem: async (k) => (kv.has(k) ? kv.get(k) : null),
      setItem: async (k, v) => { kv.set(k, v); },
      removeItem: async (k) => { kv.delete(k); },
    },
  });

  const sampleAlerts = [
    { id: 'low-1', type: 'LOW_STOCK', message: '33 items are low on stock' },
    { id: 'exp-1', type: 'EXPIRED', message: '3 items expired' },
    { id: 'exp-3m', type: 'EXPIRING_3_MONTHS', message: '2 items expiring' },
  ];

  const firstVisible = await alertsSvc.filterVisibleAlerts(sampleAlerts);
  assert.equal(firstVisible.length, 3);

  await alertsSvc.snoozeAlert('low-1', 'DISMISS');
  const afterDismiss = await alertsSvc.filterVisibleAlerts(sampleAlerts);
  assert.equal(afterDismiss.length, 2);
  assert.equal(afterDismiss.some((a) => a.id === 'low-1'), false);

  const storedMap = JSON.parse(kv.get('smartstock_dismissed_alerts'));
  assert.equal(typeof storedMap['low-1'], 'number');
  assert.ok(storedMap['low-1'] > Date.now() + 23 * 60 * 60 * 1000);

  await alertsSvc.clearAllSnoozedAlerts();
  const afterReset = await alertsSvc.filterVisibleAlerts(sampleAlerts);
  assert.equal(afterReset.length, 3);
});

test('Job 1: navigation routes, WhatsApp button wrap fix, duplicate keyExtractor, and currency save wiring', () => {
  const dashboardSrc = fs.readFileSync(path.join(__dirname, '../app/(tabs)/dashboard.tsx'), 'utf8');
  const inventorySrc = fs.readFileSync(path.join(__dirname, '../app/(tabs)/inventory.tsx'), 'utf8');
  const posSrc = fs.readFileSync(path.join(__dirname, '../app/(tabs)/pos.tsx'), 'utf8');
  const profileSrc = fs.readFileSync(path.join(__dirname, '../app/(tabs)/profile.tsx'), 'utf8');
  const companySrc = fs.readFileSync(path.join(__dirname, '../app/company-settings.tsx'), 'utf8');
  const agentSrc = fs.readFileSync(path.join(__dirname, '../app/(tabs)/agent.tsx'), 'utf8');

  assert.equal(dashboardSrc.includes("router.push('/add-item'"), true);
  assert.equal(dashboardSrc.includes("router.push('/market'"), true);
  assert.equal(dashboardSrc.includes("router.push('/orders'"), true);
  assert.equal(dashboardSrc.includes("router.push('/requests'"), true);
  assert.equal(dashboardSrc.includes("router.push('/shelf'"), true);
  assert.equal(dashboardSrc.includes("router.push('/company-settings'"), true);
  assert.equal(dashboardSrc.includes("filter: 'expired', open: 'expiry'"), true);
  assert.equal(dashboardSrc.includes("filter: 'all', open: 'activity'"), true);
  assert.equal(dashboardSrc.includes('numberOfLines={1}'), true);
  assert.equal(dashboardSrc.includes('handleResetHiddenAlerts'), true);

  assert.equal(inventorySrc.includes('router.setParams({ open: undefined, openAdd: undefined }'), true);
  assert.equal(inventorySrc.includes('`${item.sku}-${index}`'), true);

  assert.equal(posSrc.includes('`${i.sku}-${index}`'), true);
  assert.equal(posSrc.includes('currencySymbol'), true);

  assert.equal(profileSrc.includes("router.push('/company-settings'"), true);
  assert.equal(profileSrc.includes('/(tabs)/company-settings'), false);
  assert.equal(agentSrc.includes('/(tabs)/stock'), false);
  assert.equal(companySrc.includes('saveCompanySettings('), true);
  assert.equal(companySrc.includes("console.log('SAVE COMPANY'"), false);
});

test('Phase A: formatTextForSpeech removes Markdown/dashes/URLs while preserving technical words, dates, SKUs, and currencies', () => {
  const voiceSvc = createVoiceSvc();

  const markdownInput = [
    '## Inventory Summary',
    '---',
    '**Low Stock** items for your *real-time* sync:',
    '- `CWAY-1201`: 5 units left at ₦1,250 each (expiry 2026-12-15)',
    '- Best-before check: [View Guide](https://example.com/guide/123?ref=abc)',
    '',
    '| Item | Price | Qty |',
    '| :--- | :---: | ---: |',
    '| Milo 400g | ₦2,500 | 12 |',
    '',
    '```json',
    '{"debug": true}',
    '```',
    'See https://smartstock.app/docs/sync for details.',
  ].join('\n');

  const spoken = voiceSvc.formatTextForSpeech(markdownInput);
  assert.equal(spoken.includes('---'), false);
  assert.equal(spoken.includes('##'), false);
  assert.equal(spoken.includes('**'), false);
  assert.equal(spoken.includes('https://'), false);
  assert.equal(spoken.includes('|'), false);
  assert.equal(spoken.includes('```'), false);
  assert.equal(spoken.includes('{"debug": true}'), false);
  assert.equal(spoken.includes('real-time'), true);
  assert.equal(spoken.includes('CWAY-1201'), true);
  assert.equal(spoken.includes('₦1,250'), true);
  assert.equal(spoken.includes('2026-12-15'), true);
  assert.equal(spoken.includes('Best-before'), true);
  assert.equal(spoken.includes('View Guide'), true);
  assert.equal(spoken.includes('Milo 400g, ₦2,500, 12.'), true);

  const longText = Array.from({ length: 12 }, (_, i) => `Sentence number ${i + 1} explains SmartStock offline sync and inventory handling clearly.`).join(' ');
  const chunks = voiceSvc.splitSpeechChunks(longText, 360);
  assert.ok(chunks.length >= 2);
  assert.equal(chunks.join(' ').includes('Sentence number 12'), true);
});

test('Phase B: echo suppression, barge-in interruption detection, and bounded context history', () => {
  const voiceSvc = createVoiceSvc();
  const assistantLine = 'There are three ways to manage your inventory. First, track low stock daily. Second, check expiry dates.';

  // Self-echo from speaker must be ignored
  assert.equal(voiceSvc.isLikelyEcho('three ways to manage your inventory', assistantLine), true);
  assert.equal(voiceSvc.shouldTriggerBargeIn({
    transcript: 'three ways to manage your inventory',
    assistantSpokenText: assistantLine,
    isAssistantSpeaking: true,
    isAssistantProcessing: false,
    volume: 1.0,
    isFinal: false,
  }), false);

  // Explicit barge-in phrases MUST interrupt immediately even if words overlap
  assert.equal(voiceSvc.isLikelyEcho('Wait, explain the second one again', assistantLine), false);
  assert.equal(voiceSvc.shouldTriggerBargeIn({
    transcript: 'Wait, explain the second one again',
    assistantSpokenText: assistantLine,
    isAssistantSpeaking: true,
    isAssistantProcessing: false,
    volume: 1.0,
    isFinal: false,
  }), true);

  // Follow-up interruption during processing
  assert.equal(voiceSvc.shouldTriggerBargeIn({
    transcript: 'Wait what happens when two people update it',
    assistantSpokenText: '',
    isAssistantSpeaking: false,
    isAssistantProcessing: true,
    volume: 2.5,
    isFinal: false,
  }), true);

  // Empty transcript never triggers
  assert.equal(voiceSvc.shouldTriggerBargeIn({
    transcript: '   ',
    assistantSpokenText: assistantLine,
    isAssistantSpeaking: true,
    isAssistantProcessing: false,
    volume: 5.0,
    isFinal: true,
  }), false);

  // Context trimming caps long history safely
  const manyMsgs = Array.from({ length: 20 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'agent',
    text: `Turn ${i}: ${'x'.repeat(500)}`,
  }));
  const trimmed = voiceSvc.trimConversationHistory(manyMsgs, 10, 2200);
  assert.ok(trimmed.length <= 10);
  const totalLen = trimmed.reduce((s, m) => s + m.content.length, 0);
  assert.ok(totalLen <= 2200);
});

test('Phase C: backend /api/agent Groq primary, Gemini fallback, Tavily research isolation, dual written/speech output, and /api/company/settings security', async () => {
  const { app, store } = loadServerWithMock();
  const prevEnv = {
    GROQ_API_KEY: process.env.GROQ_API_KEY,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    TAVILY_API_KEY: process.env.TAVILY_API_KEY,
  };
  const originalFetch = global.fetch;

  process.env.GROQ_API_KEY = 'test-groq-key';
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  process.env.TAVILY_API_KEY = 'test-tavily-key';

  try {
    // 1. Groq primary + dual reply + internal query skips Tavily
    global.fetch = async (url) => {
      if (String(url).includes('api.groq.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{
              message: {
                content: '## Stock Update\n---\n- **Cway Water 75cl** (`CWAY-1201`): 4 units left at ₦200.',
              },
            }],
          }),
        };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const groqRes = await callRoute(app, 'POST', '/api/agent', {
      type: 'chat',
      message: 'What is my CWAY-1201 stock today?',
      voiceMode: true,
      requestId: 'req-1',
    }, 'token-owner-a');
    assert.equal(groqRes.status, 200);
    assert.equal(groqRes.data.provider, 'groq');
    assert.equal(groqRes.data.usedWebSearch, false);
    assert.equal(groqRes.data.reply.includes('## Stock Update'), true);
    assert.equal(groqRes.data.speechReply.includes('---'), false);
    assert.equal(groqRes.data.speechReply.includes('CWAY-1201'), true);
    assert.equal(groqRes.data.speechReply.includes('₦200'), true);
    assert.equal(groqRes.data.requestId, 'req-1');

    // 2. Groq failure -> Gemini fallback + Tavily web research + raw URLs stripped from speechReply
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('api.tavily.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            answer: 'USD to NGN is around 1,600 Naira today.',
            results: [{ title: 'CBN Exchange Rate', url: 'https://cbn.gov.ng/rates/fx', content: 'Official market rate update.' }],
          }),
        };
      }
      if (u.includes('api.groq.com')) {
        return { ok: false, status: 503, json: async () => ({ error: { message: 'Groq overloaded' } }) };
      }
      if (u.includes('generativelanguage.googleapis.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{
              content: {
                parts: [{
                  text: 'According to [CBN Exchange Rate](https://cbn.gov.ng/rates/fx), USD is trading around ₦1,600.',
                }],
              },
            }],
          }),
        };
      }
      throw new Error(`Unexpected fetch: ${u}`);
    };

    const fallbackRes = await callRoute(app, 'POST', '/api/agent', {
      type: 'chat',
      message: 'What is the current USD to NGN exchange rate today?',
      history: [{ role: 'user', content: 'Hello' }, { role: 'assistant', content: 'Hi! How can I help?' }],
    }, 'token-owner-a');
    assert.equal(fallbackRes.status, 200);
    assert.equal(fallbackRes.data.provider, 'gemini');
    assert.equal(fallbackRes.data.usedWebSearch, true);
    assert.equal(fallbackRes.data.sources.length, 1);
    assert.equal(fallbackRes.data.reply.includes('https://cbn.gov.ng/rates/fx'), true);
    assert.equal(fallbackRes.data.speechReply.includes('https://'), false);
    assert.equal(fallbackRes.data.speechReply.includes('CBN Exchange Rate'), true);

    // 3. Tavily failure does NOT break assistant
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('api.tavily.com')) throw new Error('Tavily timeout');
      if (u.includes('api.groq.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: 'Live search is temporarily unavailable, from general knowledge...' } }] }),
        };
      }
      throw new Error(`Unexpected fetch: ${u}`);
    };

    const tavilyFailRes = await callRoute(app, 'POST', '/api/agent', {
      type: 'chat',
      message: 'Latest market news in Nigeria today',
    }, 'token-owner-a');
    assert.equal(tavilyFailRes.status, 200);
    assert.equal(tavilyFailRes.data.usedWebSearch, false);
    assert.equal(tavilyFailRes.data.webStatus, 'failed');

    // 4. Auth & org isolation for /api/agent & /api/company/settings
    const unauth = await callRoute(app, 'POST', '/api/agent', { message: 'Hi' });
    assert.equal(unauth.status, 401);

    const crossOrg = await callRoute(app, 'POST', '/api/company/settings', {
      org_id: 'ORG-ALPHA',
      companyName: 'Hacked',
      currency: 'USD',
      currency_symbol: '$',
    }, 'token-owner-b');
    assert.equal(crossOrg.status, 403);
    assert.equal(crossOrg.data.error, 'WRONG_ORG');

    const saveCompany = await callRoute(app, 'POST', '/api/company/settings', {
      org_id: 'ORG-ALPHA',
      companyName: 'Alpha Superstore',
      currency: 'USD',
      currency_symbol: '$',
    }, 'token-owner-a');
    assert.equal(saveCompany.status, 200);
    assert.equal(store.users.get('uid-owner-a').currency, 'USD');
    assert.equal(store.users.get('uid-owner-a').currency_symbol, '$');
    assert.equal(store.company_settings.get('ORG-ALPHA').currency_symbol, '$');
  } finally {
    global.fetch = originalFetch;
    if (prevEnv.GROQ_API_KEY === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = prevEnv.GROQ_API_KEY;
    if (prevEnv.GEMINI_API_KEY === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = prevEnv.GEMINI_API_KEY;
    if (prevEnv.TAVILY_API_KEY === undefined) delete process.env.TAVILY_API_KEY; else process.env.TAVILY_API_KEY = prevEnv.TAVILY_API_KEY;
  }
});

test('Phase C: agent.tsx wires voice session states, interruption/abort, AppState cleanup, and continuous recognition', () => {
  const agentSrc = fs.readFileSync(path.join(__dirname, '../app/(tabs)/agent.tsx'), 'utf8');
  assert.equal(agentSrc.includes('useSpeechRecognitionEvent'), true);
  assert.equal(agentSrc.includes('interruptAssistant'), true);
  assert.equal(agentSrc.includes('activeAbortControllerRef'), true);
  assert.equal(agentSrc.includes('activeRequestIdRef'), true);
  assert.equal(agentSrc.includes('endVoiceSession'), true);
  assert.equal(agentSrc.includes('toggleVoiceMute'), true);
  assert.equal(agentSrc.includes('AppState.addEventListener'), true);
  assert.equal(agentSrc.includes('Listening...'), true);
  assert.equal(agentSrc.includes('Processing...'), true);
  assert.equal(agentSrc.includes('Interrupted'), true);
  assert.equal(agentSrc.includes('Mic Muted'), true);
});

test('Follow-up Fix 1: Expo Go missing ExpoSpeechRecognition never crashes voiceService or Agent, and hidden tabs stay navigable', async () => {
  const voiceSrc = fs.readFileSync(path.join(__dirname, '../services/voiceService.ts'), 'utf8');
  const agentSrc = fs.readFileSync(path.join(__dirname, '../app/(tabs)/agent.tsx'), 'utf8');
  const layoutSrc = fs.readFileSync(path.join(__dirname, '../app/(tabs)/_layout.tsx'), 'utf8');

  // No static top-level import of expo-speech-recognition
  assert.equal(/^\s*import\s+[^;]*['"]expo-speech-recognition['"]/m.test(voiceSrc), false);
  assert.equal(/^\s*import\s+[^;]*['"]expo-speech-recognition['"]/m.test(agentSrc), false);
  assert.equal(agentSrc.includes('Tap-to-talk'), true);

  // Hidden reachable tabs must not use href: null (Expo Router 58 redirects hidden:true tabs back to dashboard)
  for (const screen of ['orders', 'shelf', 'requests', 'add-item', 'add-request', 'expiry-history', 'market']) {
    const lineMatch = layoutSrc.split(/\r?\n/).find((l) => l.includes(`name="${screen}"`));
    assert.ok(lineMatch, `Expected Tabs.Screen for ${screen}`);
    assert.equal(lineMatch.includes('href: null'), false, `${screen} must not use href: null`);
    assert.equal(lineMatch.includes("display: 'none'"), true, `${screen} must hide via tabBarItemStyle`);
  }

  // Simulate Expo Go where requiring 'expo-speech-recognition' throws requireNativeModule error
  const fullPath = path.join(__dirname, '..', 'services/voiceService.ts');
  const transpiled = ts.transpileModule(voiceSrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  const mocks = {
    'react': { useEffect: () => {}, useRef: (v) => ({ current: v }) },
    'expo-audio': {
      AudioModule: { setAudioModeAsync: async () => {}, requestRecordingPermissionsAsync: async () => ({ status: 'granted' }) },
      createAudioPlayer: () => ({ play: () => {} }),
      useAudioRecorder: () => null,
      RecordingPresets: { HIGH_QUALITY: {} },
    },
    'expo-file-system/legacy': { getInfoAsync: async () => ({ exists: false }), readAsStringAsync: async () => '' },
    'expo-speech': { speak: () => {}, stop: async () => {} },
    './inventoryService': { BACKEND_URL: 'https://example.test', getAuthSession: async () => ({ token: 't', user: { org_id: 'ORG-1' } }) },
  };
  const mod = { exports: {} };
  const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', transpiled);
  fn((id) => {
    if (id === 'expo-speech-recognition') {
      throw new Error("Cannot find native module 'ExpoSpeechRecognition'");
    }
    if (Object.prototype.hasOwnProperty.call(mocks, id)) return mocks[id];
    return require(require.resolve(id, { paths: [path.dirname(fullPath)] }));
  }, mod, mod.exports, fullPath, path.dirname(fullPath));

  const expoGoVoice = mod.exports;
  assert.equal(expoGoVoice.isSpeechRecognitionAvailable(), false);
  assert.equal(expoGoVoice.startNativeSpeechRecognition('en-US'), false);
  assert.doesNotThrow(() => expoGoVoice.stopNativeSpeechRecognition());
  assert.doesNotThrow(() => expoGoVoice.abortNativeSpeechRecognition());
  assert.equal(await expoGoVoice.requestSpeechRecognitionPermissions(), true);
});

test('Fix 2: createSilenceAutoStopTracker respects configured silence pause after speech and falls back when metering is unavailable', () => {
  const voiceSvc = createVoiceSvc();

  // 1. Speech detected for >1s, then pause -> waits for configured silenceDurationMs before auto-stop
  const tracker = voiceSvc.createSilenceAutoStopTracker({ silenceDurationMs: 2500, noSpeechFallbackMs: 8000 }, 0);
  assert.equal(tracker.step(-55, 200).shouldStop, false); // ambient silence before speech
  assert.equal(tracker.step(-20, 400).isSpeechFrame, true); // speech candidate starts
  assert.equal(tracker.step(-18, 900).vadConfirmedSpeech, true); // sustained >400ms confirms speech
  assert.equal(tracker.step(-19, 1600).shouldStop, false); // active speech at 1.6s
  assert.equal(tracker.step(-55, 3000).shouldStop, false); // 1.4s pause - not yet 2.5s
  const stopRes = tracker.step(-55, 4150); // 2.55s pause after 1.2s+ speech
  assert.equal(stopRes.shouldStop, true);
  assert.equal(stopRes.reason, 'silence');

  // 2. Continuous speech past 8s does NOT prematurely trigger fallback timeout
  const longTracker = voiceSvc.createSilenceAutoStopTracker({ noSpeechFallbackMs: 8000 }, 0);
  assert.equal(longTracker.step(-22, 500).isSpeechFrame, true);
  assert.equal(longTracker.step(-20, 1000).vadConfirmedSpeech, true);
  assert.equal(longTracker.step(-20, 8500).shouldStop, false);

  // 3. No metering available -> 8s fallback timeout triggers
  const noMeterTracker = voiceSvc.createSilenceAutoStopTracker({ noSpeechFallbackMs: 8000 }, 0);
  assert.equal(noMeterTracker.step(undefined, 7500).shouldStop, false);
  const fallbackRes = noMeterTracker.step(undefined, 8000);
  assert.equal(fallbackRes.shouldStop, true);
  assert.equal(fallbackRes.reason, 'fallback_timeout');

  // 4. Verify agent.tsx wiring for auto-stop and keyboard avoidance
  const agentSrc = fs.readFileSync(path.join(__dirname, '../app/(tabs)/agent.tsx'), 'utf8');
  assert.equal(agentSrc.includes('KeyboardAvoidingView'), true);
  assert.equal(agentSrc.includes('keyboardVerticalOffset={90}'), true);
  assert.equal(agentSrc.includes('paddingBottom: 120'), true);
  assert.equal(agentSrc.includes('maxHeight: 100'), true);
  assert.equal(agentSrc.includes('multiline'), true);
  assert.equal(agentSrc.includes('Listening... (auto-stop when you pause)'), true);
  assert.equal(agentSrc.includes('startRecordingSilenceMonitor'), true);
});

test('Fix 3: stopSpeaking clears pending speech queue immediately and agent.tsx implements unified Tap/Type/Mic interrupt + stale reply drop', async () => {
  const spokenChunks = [];
  let stopCalled = 0;
  let stoppedHookCalled = 0;

  const voiceSvc = loadTsModule('services/voiceService.ts', {
    'react': { useEffect: () => {}, useRef: (v) => ({ current: v }) },
    'expo-audio': {
      AudioModule: { setAudioModeAsync: async () => {}, requestRecordingPermissionsAsync: async () => ({ status: 'granted' }) },
      createAudioPlayer: () => ({ play: () => {} }),
      useAudioRecorder: () => null,
      RecordingPresets: { HIGH_QUALITY: {} },
    },
    'expo-file-system/legacy': { getInfoAsync: async () => ({ exists: true, size: 100 }), readAsStringAsync: async () => '' },
    'expo-speech': {
      speak: (chunk, opts) => {
        spokenChunks.push({ chunk, opts });
      },
      stop: async () => { stopCalled++; },
    },
    'expo-speech-recognition': {
      ExpoSpeechRecognitionModule: { start: () => {}, stop: () => {}, abort: () => {}, isRecognitionAvailable: () => false },
    },
    './inventoryService': { BACKEND_URL: 'https://example.test', getAuthSession: async () => ({ token: 't', user: { org_id: 'ORG-1' } }) },
  });

  // Start multi-chunk speech
  const longSpeech = Array.from({ length: 8 }, (_, i) => `Chunk sentence ${i + 1} explains SmartStock inventory clearly.`).join(' ');
  const speakPromise = voiceSvc.speakText(longSpeech, {
    alreadyFormatted: true,
    onStopped: () => { stoppedHookCalled++; },
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(spokenChunks.length, 1);
  assert.equal(voiceSvc.isCurrentlySpeaking(), true);

  // Interrupt immediately: Speech.stop() called, queue cleared, next chunk NEVER fires even if old onDone arrives
  await voiceSvc.stopSpeaking();
  await speakPromise;
  assert.ok(stopCalled >= 1);
  assert.equal(voiceSvc.isCurrentlySpeaking(), false);
  assert.equal(stoppedHookCalled, 1);
  spokenChunks[0].opts.onDone?.();
  assert.equal(spokenChunks.length, 1);

  // Verify Agent screen wiring for unified Interrupt, type-to-interrupt, mic-to-interrupt, and stale reply drop
  const agentSrc = fs.readFileSync(path.join(__dirname, '../app/(tabs)/agent.tsx'), 'utf8');
  assert.equal(agentSrc.includes('⏹ Interrupt'), true);
  assert.equal(agentSrc.includes("Interrupted — I'm listening..."), true);
  assert.equal(agentSrc.includes('dropped stale reply after interrupt'), true);
  assert.equal(agentSrc.includes('interruptAssistant({ autoListen: false })'), true);
  assert.equal(agentSrc.includes('interruptAssistant({ autoListen: true })'), true);
  assert.equal(agentSrc.includes('listeningRef.current || legacyStartInFlightRef.current'), true);
});

function synthWaveFrame(freqsAndAmps, sampleRate = 16000, durationMs = 100, offsetPhase = 0) {
  const n = Math.round((sampleRate * durationMs) / 1000);
  const buf = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    let v = 0;
    for (const [freq, amp] of freqsAndAmps) {
      v += amp * Math.sin(2 * Math.PI * freq * t + offsetPhase);
    }
    buf[i] = v;
  }
  return buf;
}

test('v1.1.7 Busy-Road Voice: PCM DSP VAD rejects road rumble/horns, detects human voice >400ms, turns end at 800ms pause, barge-in is gated, and Hold-to-Talk is wired', () => {
  const voiceSvc = createVoiceSvc();
  assert.equal(voiceSvc.VOICE_RECORDING_OPTIONS.sampleRate, 16000);
  assert.equal(voiceSvc.VOICE_RECORDING_OPTIONS.numberOfChannels, 1);
  assert.equal(voiceSvc.VOICE_RECORDING_OPTIONS.android.audioSource, 'voice_communication');

  // 1. Sub-300Hz wind / traffic rumble is REJECTED by analyzePcmFrame
  const roadRumbleFrame = synthWaveFrame([[110, 0.25], [180, 0.18]], 16000, 100);
  const rumbleRes = voiceSvc.analyzePcmFrame(roadRumbleFrame, 16000, -48);
  assert.equal(rumbleRes.isSpeechCandidate, false);
  assert.equal(rumbleRes.classification, 'wind_or_rumble');

  // 2. Single-tone car horn (narrowband 750Hz) is REJECTED as tonal_horn
  const hornFrame = synthWaveFrame([[750, 0.4]], 16000, 100);
  const hornRes = voiceSvc.analyzePcmFrame(hornFrame, 16000, -48);
  assert.equal(hornRes.isSpeechCandidate, false);
  assert.equal(hornRes.classification, 'tonal_horn');

  // 3. Multi-formant human voice over low traffic rumble is ACCEPTED
  const humanVoiceFrame = synthWaveFrame(
    [[140, 0.04], [500, 0.22], [1400, 0.18], [2400, 0.12]],
    16000,
    100
  );
  const speechRes = voiceSvc.analyzePcmFrame(humanVoiceFrame, 16000, -45);
  assert.equal(speechRes.isSpeechCandidate, true);
  assert.equal(speechRes.classification, 'speech');
  assert.ok(speechRes.confidence >= 0.5);

  // 4. Turn detection: wind + horn never trigger confirmed speech or silence auto-stop;
  // real human voice >= 1.0s pauses at 350ms ("You paused...") and stops at 800ms
  const vad = voiceSvc.createRoadNoiseAdaptiveVAD({}, 0);
  for (let t = 100; t <= 900; t += 100) {
    const r = vad.stepPcm(t === 500 ? hornFrame : roadRumbleFrame, 16000, t);
    assert.equal(r.vadConfirmedSpeech, false);
    assert.equal(r.shouldStop, false);
  }
  // Short 300ms speech burst (<400ms onset) is NOT confirmed speech
  assert.equal(vad.stepPcm(humanVoiceFrame, 16000, 1000).vadConfirmedSpeech, false);
  assert.equal(vad.stepPcm(humanVoiceFrame, 16000, 1200).vadConfirmedSpeech, false);
  // Sustained human voice across >= 400ms onset + >= 1.0s duration
  assert.equal(vad.stepPcm(humanVoiceFrame, 16000, 1450).vadConfirmedSpeech, true);
  assert.equal(vad.stepPcm(humanVoiceFrame, 16000, 2100).shouldStop, false);
  // 300ms pause -> does NOT auto-stop
  const pause300 = vad.stepPcm(roadRumbleFrame, 16000, 2400);
  assert.equal(pause300.shouldStop, false);
  // 450ms pause -> enters "You paused..." hint without stopping
  const pause450 = vad.stepPcm(roadRumbleFrame, 16000, 2550);
  assert.equal(pause450.isPaused, true);
  assert.equal(pause450.shouldStop, false);
  // 800ms pause after >= 1.0s real voice -> auto-stops turn
  const pause800 = vad.stepPcm(roadRumbleFrame, 16000, 2900);
  assert.equal(pause800.shouldStop, true);
  assert.equal(pause800.reason, 'silence');

  // 5. Barge-in strict gating: grace period (1.0s), VAD gate even on "wait", confidence >= 0.6, duration >= 800ms, echo < 80%
  const ttsChunk = 'Your low stock list has Milo, Cway Water, and Peak Milk.';
  assert.equal(voiceSvc.shouldTriggerBargeIn({
    transcript: 'Wait stop',
    assistantSpokenText: ttsChunk,
    currentTtsChunk: ttsChunk,
    isAssistantSpeaking: true,
    isAssistantProcessing: false,
    vadConfirmed: true,
    confidence: 0.9,
    speakingStartedAt: 1000,
    now: 1500, // inside 1.0s grace period -> reject
  }), false);

  assert.equal(voiceSvc.shouldTriggerBargeIn({
    transcript: 'Wait',
    assistantSpokenText: ttsChunk,
    currentTtsChunk: ttsChunk,
    isAssistantSpeaking: true,
    isAssistantProcessing: false,
    vadConfirmed: false, // road noise false positive -> REJECT even on "wait"
    confidence: 0.9,
    speakingStartedAt: 1000,
    now: 3000,
  }), false);

  assert.equal(voiceSvc.shouldTriggerBargeIn({
    transcript: 'Check my bread stock now',
    assistantSpokenText: ttsChunk,
    currentTtsChunk: ttsChunk,
    isAssistantSpeaking: true,
    isAssistantProcessing: false,
    vadConfirmed: true,
    speechDurationMs: 500, // < 800ms -> reject
    confidence: 0.85,
    speakingStartedAt: 1000,
    now: 3000,
  }), false);

  assert.equal(voiceSvc.shouldTriggerBargeIn({
    transcript: 'Milo Cway Water Peak Milk', // >= 80% overlap echo -> reject
    assistantSpokenText: ttsChunk,
    currentTtsChunk: ttsChunk,
    isAssistantSpeaking: true,
    isAssistantProcessing: false,
    vadConfirmed: true,
    speechDurationMs: 900,
    confidence: 0.9,
    speakingStartedAt: 1000,
    now: 3000,
  }), false);

  assert.equal(voiceSvc.shouldTriggerBargeIn({
    transcript: 'Explain the second item in detail',
    assistantSpokenText: ttsChunk,
    currentTtsChunk: ttsChunk,
    isAssistantSpeaking: true,
    isAssistantProcessing: false,
    vadConfirmed: true,
    speechDurationMs: 900,
    confidence: 0.8,
    speakingStartedAt: 1000,
    now: 3000,
  }), true);

  // 6. agent.tsx UI wiring for Hold to Talk + You paused...
  const agentSrc = fs.readFileSync(path.join(__dirname, '../app/(tabs)/agent.tsx'), 'utf8');
  assert.equal(agentSrc.includes('Hold to Talk (for noisy road)'), true);
  assert.equal(agentSrc.includes('handleHoldToTalkIn'), true);
  assert.equal(agentSrc.includes('handleHoldToTalkOut'), true);
  assert.equal(agentSrc.includes('You paused...'), true);
});
