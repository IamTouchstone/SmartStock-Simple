const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const admin = require('firebase-admin');
const { createNotificationService, isValidExpoPushToken, normalizeE164Phone } = require('./notifications');
const { createFileShareService, parseMultipartFormData } = require('./fileShares');
const { createDocumentsRouter } = require('./documents');
const { createMarketplaceRouter } = require('./marketplace');
const { createPosRouter } = require('./pos');
const { createActivityRouter, recordActivity } = require('./activity');
const { createUploadsRouter } = require('./uploads');
const { getPaystackMode, normalizeCurrencyCode } = require('./currency');

const app = express();
const ALLOWED_CORS_ORIGINS = new Set(
  [
    'https://smartstock-simple-backend.vercel.app',
    'https://web.lwappstore.com',
    ...String(process.env.CORS_ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  ]
);
app.use(cors({
  origin(origin, cb) {
    if (!origin) return cb(null, true); // Native mobile / server-to-server
    if (ALLOWED_CORS_ORIGINS.has(origin) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) {
      return cb(null, true);
    }
    return cb(null, false);
  },
}));
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-XSS-Protection', '0');
  next();
});
app.use(express.json({
  limit: '20mb',
  verify: (req, _res, buf) => {
    req.rawBody = buf;
  },
}));
app.use('/api/lpo', require('./lpo'));
app.use('/api/documents', createDocumentsRouter({
  getDb: () => db,
  verifyUser,
  assertOrgMatch,
  handleRouteError,
  safeClientDocId,
}));
app.use('/api/marketplace', createMarketplaceRouter({
  getDb: () => db,
  verifyUser,
  handleRouteError,
  normalizeE164Phone,
  buildHistoryEntry,
}));
app.use('/api/pos', createPosRouter({
  getDb: () => db,
  verifyUser,
  assertOrgMatch,
  assertBranchAccess,
  handleRouteError,
  safeClientDocId,
  buildHistoryEntry,
  getPerformerName,
}));
app.use('/api/activity', createActivityRouter({
  getDb: () => db,
  verifyUser,
  handleRouteError,
}));
app.use('/api/uploads', createUploadsRouter({
  getDb: () => db,
  verifyUser,
  handleRouteError,
}));
// --- Firebase Admin (never crash on startup) ---
let db = null;
try {
  if (!admin.apps.length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '';
    if (!raw) {
      console.warn('[SmartStock] FIREBASE_SERVICE_ACCOUNT_JSON not set - /api/agent will 500, /api/health will still work');
    } else {
      const svc = JSON.parse(raw);
      if (svc.private_key) svc.private_key = svc.private_key.replace(/\\n/g, '\n');
      if (!svc.project_id || !svc.private_key || !svc.client_email) {
        console.warn('[SmartStock] FIREBASE_SERVICE_ACCOUNT_JSON incomplete - missing project_id / private_key / client_email');
      } else {
        admin.initializeApp({ credential: admin.credential.cert(svc) });
        db = admin.firestore();
        console.log('[SmartStock] Firestore connected:', svc.project_id);
      }
    }
  } else {
    db = admin.firestore();
  }
} catch (e) {
  console.error('[SmartStock] Firebase init failed, continuing without DB:', e.message);
  db = null;
}

const notificationService = createNotificationService({
  getDb: () => db,
  getAdmin: () => admin,
  fetchImpl: (...args) => (app._notificationFetch || fetch)(...args),
  delayFn: (ms) => {
    const actualMs = typeof app._notificationDelayScale === 'number' ? Math.round(ms * app._notificationDelayScale) : ms;
    return new Promise((resolve) => setTimeout(resolve, actualMs));
  },
});

const fileShareService = createFileShareService({
  getDb: () => db,
  getAdmin: () => admin,
  getBucket: () => null,
  notificationService,
  safeClientDocId,
});

// --- Helpers ---
async function verifyUser(req) {
  if (!db) throw new Error('SERVER_NOT_CONFIGURED');
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
  if (!token) throw new Error('NO_TOKEN');
  const decoded = await admin.auth().verifyIdToken(token);
  const snap = await db.collection('users').doc(decoded.uid).get();
  if (!snap.exists) throw new Error('NO_PROFILE');
  const profile = snap.data() || {};
  const org_id = String(profile.org_id || '').trim();
  const role = String(profile.role || 'Staff').trim();
  if (!org_id) throw new Error('NO_ORG');
  return { uid: decoded.uid, org_id, role, email: decoded.email || '', profile };
}

function assertOrgMatch(user, requestedOrgId) {
  const target = String(requestedOrgId || user.org_id || '').trim();
  if (!target || target.toUpperCase() !== String(user.org_id || '').trim().toUpperCase()) {
    throw new Error('WRONG_ORG');
  }
  return user.org_id;
}

function assertBranchAccess(user, targetBranch) {
  const assigned = String(user?.profile?.assigned_branch || user?.profile?.branch || '').trim();
  if (!assigned || !targetBranch) return;
  const roleLower = String(user?.role || '').toLowerCase();
  if (roleLower === 'owner' || roleLower === 'admin') return;
  if (String(targetBranch).trim().toLowerCase() !== assigned.toLowerCase()) {
    throw new Error('WRONG_BRANCH');
  }
}

function safeClientDocId(org_id, clientId) {
  return `${String(org_id).replace(/[^a-zA-Z0-9_-]/g, '_')}_${String(clientId).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

// --- HISTORY + APPROVAL (Priority 1) ---
function getApprovalName(body) {
  const b = body || {};
  return String(b.approved_by_name || b.approvedByName || b.approval_name || b.approver_name || '').trim();
}
function requireApprovalName(body) {
  const name = getApprovalName(body);
  if (!name) throw new Error('APPROVAL_NAME_REQUIRED');
  return name;
}
function getPerformerName(user) {
  const p = user?.profile || {};
  return String(p.fullName || p.name || p.displayName || user?.email || '').trim();
}
// FIX: Firestore rejects undefined - never return undefined for any field
function buildHistoryEntry(user, opts) {
  const now = new Date().toISOString();
  const entry = {
    org_id: opts.org_id || '',
    action: opts.action || 'UPDATED',
    productName: opts.productName || opts.product_name || '',
    product_name: opts.productName || opts.product_name || '',
    sku: String(opts.sku || '').toUpperCase(),
    details: opts.details || '',
    quantity: opts.quantity !== undefined && opts.quantity !== null ? Number(opts.quantity) || 0 : 0,
    from_branch: opts.from_branch || opts.fromBranch || '',
    to_branch: opts.to_branch || opts.toBranch || '',
    branch: opts.branch || '',
    supplier: opts.supplier || '',
    receiver_name: opts.receiver_name || opts.receiverName || '',
    receiver_branch: opts.receiver_branch || opts.receiverBranch || '',
    registered_by_name: opts.registered_by_name || opts.registeredByName || '',
    approved_by_name: opts.approved_by_name || '',
    performed_by_uid: user?.uid || '',
    performed_by_name: getPerformerName(user),
    created_by: user?.uid || '',
    created_by_name: getPerformerName(user),
    created_at: opts.created_at || now,
    disposed_at: opts.disposed_at || opts.created_at || now,
    clientId: opts.clientId || null,
  };
  for (const k of Object.keys(entry)) { if (entry[k] === undefined) delete entry[k]; }
  return entry;
}

function handleRouteError(res, e, fallbackCode = 'REQUEST_FAILED') {
  const msg = String(e?.message || '');
  const code = String(e?.code || '');
  if (msg === 'SERVER_NOT_CONFIGURED') return res.status(500).json({ ok: false, success: false, code: 'SERVER_NOT_CONFIGURED', error: 'SERVER_NOT_CONFIGURED', message: 'Backend database is not configured.' });
  if (msg === 'NO_TOKEN' || code.startsWith('auth/')) {
    const errCode = msg === 'NO_TOKEN' ? 'NO_TOKEN' : 'INVALID_TOKEN';
    return res.status(401).json({ ok: false, success: false, code: errCode, error: errCode, message: msg === 'NO_TOKEN' ? 'Session missing. Please log in again.' : 'Session expired. Please log in again.' });
  }
  if (msg === 'APPROVAL_NAME_REQUIRED') return res.status(400).json({ ok: false, success: false, code: 'APPROVAL_NAME_REQUIRED', error: 'APPROVAL_NAME_REQUIRED', message: 'Approval name is required.' });
  if (['NO_PROFILE', 'NO_ORG', 'WRONG_ORG', 'WRONG_BRANCH', 'NOT_YOUR_PO', 'NOT_YOUR_RECEIPT', 'NOT_INTENDED_BUYER', 'SUPPLIER_CANNOT_RECEIVE_OWN_SUPPLY', 'OWNER_ONLY_ACTION', 'OWNER_OR_ADMIN_REQUIRED', 'ADMIN_REQUIRED'].includes(msg)) {
    return res.status(403).json({ ok: false, success: false, code: msg, error: msg, message: msg });
  }
  if (['PRODUCT_NOT_FOUND', 'SUPPLY_NOT_FOUND', 'RECEIPT_NOT_FOUND', 'PO_NOT_FOUND'].includes(msg)) {
    return res.status(404).json({ ok: false, success: false, code: msg, error: msg, message: msg });
  }
  const finalCode = msg || fallbackCode;
  return res.status(500).json({ ok: false, success: false, code: finalCode, error: finalCode, message: msg || fallbackCode });
}

async function checkClientId(collectionName, org_id, clientId) {
  if (!clientId) return null;
  const snap = await db.collection(collectionName).where('org_id', '==', org_id).where('clientId', '==', clientId).limit(1).get();
  if (snap.empty) return null;
  const d = snap.docs[0];
  return { id: d.id, ...d.data() };
}

async function fetchWithTimeout(url, options, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function trimAgentHistory(history, maxTurns = 10, maxChars = 4500) {
  if (!Array.isArray(history)) return [];
  const valid = history
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-maxTurns);
  const kept = [];
  let total = 0;
  for (let i = valid.length - 1; i >= 0; i--) {
    const content = valid[i].content.trim().slice(0, 1200);
    if (total + content.length > maxChars && kept.length > 0) break;
    total += content.length;
    kept.unshift({ role: valid[i].role, content });
  }
  return kept;
}

function buildSearchQuery(message, history) {
  const m = String(message || '').trim();
  if (m.split(/\s+/).length >= 5) return m;
  const lastUser = Array.isArray(history)
    ? [...history].reverse().find((h) => h && h.role === 'user' && typeof h.content === 'string' && h.content.trim() && h.content.trim() !== m)
    : null;
  if (!lastUser) return m;
  return `${lastUser.content.trim().slice(0, 140)} ${m}`.slice(0, 250);
}

async function callGroq(messages, imageBase64) {
  const key = process.env.GROQ_API_KEY || '';
  if (!key) throw new Error('NO_GROQ_KEY');
  if (imageBase64) throw new Error('GROQ_NO_VISION_MODEL');
  const models = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant'];
  let lastErr = null;
  for (const model of models) {
    try {
      const res = await fetchWithTimeout('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, messages, temperature: 0.2, max_tokens: 1200 }),
      }, 16000);
      const data = await res.json().catch(() => ({}));
      if (res.ok) return data.choices?.[0]?.message?.content || '';
      lastErr = new Error(data?.error?.message || `GROQ_FAILED_${res.status}`);
      console.warn(`[SmartStock] Groq model ${model} failed:`, lastErr.message);
    } catch (e) { lastErr = e; console.warn(`[SmartStock] Groq model ${model} error:`, e.message); }
  }
  throw lastErr || new Error('GROQ_FAILED');
}

async function callGemini(messages, imageBase64) {
  const key = process.env.GEMINI_API_KEY || '';
  if (!key) throw new Error('NO_GEMINI_KEY');
  const cleanImage = imageBase64 ? String(imageBase64).replace(/^data:image\/\w+;base64,/, '').trim() : null;
  const prompt = messages.map(m => typeof m.content === 'string' ? `${m.role}: ${m.content}` : `${m.role}: ${JSON.stringify(m.content)}`).join('\n');
  const models = ['gemini-3.5-flash-lite', 'gemini-3-flash-preview', 'gemini-3.5-flash', 'gemini-2.0-flash', 'gemini-2.5-flash'];
  let lastErr = null;
  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`;
      const parts = [{ text: prompt }];
      const body = cleanImage
        ? { contents: [{ parts: [{ text: prompt }, { inlineData: { mimeType: 'image/jpeg', data: cleanImage } }] }] }
        : { contents: [{ parts }] };
      const res = await fetchWithTimeout(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, 18000);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data?.error?.message || `GEMINI_FAILED_${res.status}`;
        console.warn(`[SmartStock] Gemini model ${model} failed:`, msg);
        lastErr = new Error(msg);
        if (res.status === 404 || res.status === 400) continue;
        throw lastErr;
      }
      const text = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
      if (!text) { lastErr = new Error('GEMINI_EMPTY'); continue; }
      return text;
    } catch (e) {
      lastErr = e;
      console.warn(`[SmartStock] Gemini model ${model} error:`, e.message);
      if (String(e.message).includes('no longer available') || String(e.message).includes('not found') || String(e.message).includes('404')) continue;
      continue;
    }
  }
  throw lastErr || new Error('GEMINI_FAILED');
}

async function webSearch(query) {
  const key = process.env.TAVILY_API_KEY || '';
  if (!key) return { text: '', status: 'missing_key', sources: [] };
  try {
    const res = await fetchWithTimeout('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}`, 'x-api-key': key },
      body: JSON.stringify({ api_key: key, query, search_depth: 'advanced', max_results: 5, include_answer: true, include_domains: [], exclude_domains: [] }),
    }, 8000);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { console.warn('[SmartStock] Tavily failed:', data?.detail || data?.error || res.status); return { text: '', status: 'failed', sources: [] }; }
    const parts = [];
    const sources = [];
    if (data.answer) parts.push(`Web Answer: ${data.answer}`);
    if (Array.isArray(data.results)) {
      for (const r of data.results.slice(0, 5)) {
        parts.push(`- ${r.title || ''}: ${r.content || ''} (${r.url || ''})`);
        if (r.url) sources.push({ title: r.title || r.url, url: r.url });
      }
    }
    const text = parts.join('\n').slice(0, 4000);
    return { text, status: text ? 'ok' : 'empty', sources };
  } catch (e) { console.warn('[SmartStock] Tavily error:', e.message); return { text: '', status: 'failed', sources: [] }; }
}

function formatSpeechReply(rawText) {
  if (!rawText) return '';
  let text = String(rawText);
  text = text.replace(/```[\s\S]*?```/g, ' ');
  text = text
    .replace(/<br\s*\/?>/gi, '. ')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '. ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/gi, 'and')
    .replace(/&nbsp;/gi, ' ');
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\((?:https?:\/\/|www\.)[^)]+\)/gi, '$1');
  text = text.replace(/\(\s*(?:https?:\/\/|www\.)[^\s)]+\s*\)/gi, '');
  text = text.replace(/\b(?:https?:\/\/|www\.)\S+/gi, '');
  text = text.replace(/^[ \t]*([-*_=`~•·—–]{2,}[ \t]*)+$/gm, ' ');
  const lines = text.split(/\r?\n/);
  const out = [];
  for (let line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^\|?[\s:]*-{2,}[\s:]*(\|[\s:]*-{2,}[\s:]*)*\|?$/.test(trimmed)) continue;
    if (trimmed.includes('|') && (trimmed.startsWith('|') || (trimmed.match(/\|/g) || []).length >= 2)) {
      const cells = trimmed.split('|').map((c) => c.trim()).filter(Boolean);
      if (cells.length) {
        let s = cells.join(', ');
        if (!/[.!?]$/.test(s)) s += '.';
        out.push(s);
      }
      continue;
    }
    if (/^#{1,6}\s+/.test(trimmed)) {
      line = trimmed.replace(/^#{1,6}\s+/, '');
      if (line && !/[.!?:]$/.test(line)) line += '.';
      out.push(line);
      continue;
    }
    line = line.replace(/^>\s?/, '');
    if (/^[-*+•▪◦‣]\s+/.test(line)) {
      line = line.replace(/^[-*+•▪◦‣]\s+/, '');
      if (line && !/[.!?]$/.test(line)) line += '.';
      out.push(line);
      continue;
    }
    if (/^\d+[.)]\s+/.test(line)) {
      line = line.replace(/^(\d+)[.)]\s+/, '$1. ');
      if (line && !/[.!?]$/.test(line)) line += '.';
      out.push(line);
      continue;
    }
    out.push(line);
  }
  text = out.join(' ');
  text = text
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/(^|\s)_([^_\n]+)_(\s|[.,!?;:]|$)/g, '$1$2$3')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/[*~`]/g, '')
    .replace(/\s+[-–—]{1,}\s+/g, ', ')
    .replace(/[-–—]{2,}/g, ' ')
    .replace(/\band\/or\b/gi, 'and or')
    .replace(/([a-zA-Z]{2,})\/([a-zA-Z]{2,})/g, '$1 or $2')
    .replace(/[⚠️🚨✅❌📋📦🛒💡🔍📌✨👉→←↑↓]/g, '')
    .replace(/\s+([.,!?;:])/g, '$1')
    .replace(/([.,!?;:])\1+/g, '$1')
    .replace(/,\s*\./g, '.')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return text;
}

function needsWebSearch(message) {
  const m = String(message || '').toLowerCase();
  const isInternal = /(my|our|shop|store|stock|inventory|sales|selling price|my price|how many|how much did i sell|what did i sell|expiry|expired|low stock)/.test(m);
  const isStrongExternal = /(market price|wholesale price|exchange rate|dollar rate|naira.*dollar|dollar.*naira|current price of|price of .* in lagos|price of .* in nigeria|price of cement|price of .* in .*|news|trending|supplier.*lagos|supplier.*nigeria|weather|latest|richest|who is|what is the current)/.test(m);
  if (isInternal && !isStrongExternal) return false;
  return /(market price|wholesale price|exchange rate|dollar|naira|news|trending|supplier|lagos|nigeria|online|internet|web|search|google|current|today|latest|what is|who is|where is|how much is|weather|compare|explain|richest|cement)/.test(m);
}

function ean13CheckDigit(code12) {
  let sum = 0;
  for (let i = 0; i < 12; i++) { const n = parseInt(code12[i]); sum += i % 2 === 0 ? n : n * 3; }
  return ((10 - (sum % 10)) % 10).toString();
}
function generateBarcodeNumber() {
  const now = new Date();
  const yy = now.getFullYear().toString().slice(-2);
  const mm = (now.getMonth() + 1).toString().padStart(2, '0');
  const dd = now.getDate().toString().padStart(2, '0');
  const rand = Math.floor(1000 + Math.random() * 9000).toString();
  const code12 = `520${yy}${mm}${dd}${rand}`.slice(0, 12);
  return code12 + ean13CheckDigit(code12);
}
function genReceiptNo() { return `SS-${Date.now().toString().slice(-8)}-${Math.floor(100 + Math.random() * 900)}`; }
function genShareCode() { return `SS-RCPT-${Math.floor(1000 + Math.random() * 9000)}`; }

const shareCodeAttempts = new Map();
function shareCodeRateLimited(ip) {
  const now = Date.now();
  const list = (shareCodeAttempts.get(ip) || []).filter(t => now - t < 5 * 60 * 1000);
  if (list.length >= 10) return true;
  list.push(now);
  shareCodeAttempts.set(ip, list);
  return false;
}

// --- Routes ---
app.get('/', (req, res) => res.json({ ok: true, service: 'smartstock-phase2', time: new Date().toISOString() }));
app.get('/api/health', (req, res) => res.json({
  ok: true,
  hasFirestore: !!db,
  hasGroq: !!process.env.GROQ_API_KEY,
  hasGemini: !!process.env.GEMINI_API_KEY,
  hasTavily: !!process.env.TAVILY_API_KEY,
  paystackMode: getPaystackMode(),
}));

// --- Auth ---
app.post('/api/auth/me', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
    const user = await verifyUser(req);
    const p = user.profile || {};
    const prefCurr = normalizeCurrencyCode(p.preferredCurrency || p.currency || 'NGN');
    const out = {
      uid: user.uid, email: user.email,
      name: p.fullName || p.name || '',
      role: user.role, org_id: String(user.org_id).toUpperCase(), org_name: p.org_name || '',
      phone: p.phone || p.phone_number || p.phoneNumber || '',
      preferredCurrency: prefCurr,
      currency: p.currency || prefCurr, currency_symbol: p.currency_symbol || '₦',
      emailVerified: p.emailVerified || false,
    };
    return res.json({ ok: true, user: out });
  } catch (e) {
    return handleRouteError(res, e, 'AUTH_ME_FAILED');
  }
});

app.post('/api/auth/preferred-currency', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
    const user = await verifyUser(req);
    const b = req.body || {};
    const preferredCurrency = normalizeCurrencyCode(b.preferredCurrency || b.currency, '');
    if (!preferredCurrency) {
      return res.status(400).json({ ok: false, code: 'VALIDATION_CURRENCY_INVALID', error: 'Valid ISO 4217 currency code is required.' });
    }
    const currencySymbol = String(b.currencySymbol || b.currency_symbol || '').trim().slice(0, 8);
    const now = new Date().toISOString();
    // Update user preference only; never rewrite historical sales, orders, expenses, or listings
    await db.collection('users').doc(user.uid).set({
      preferredCurrency,
      ...(currencySymbol ? { preferredCurrencySymbol: currencySymbol } : {}),
      updated_at: now,
    }, { merge: true });
    return res.json({ ok: true, success: true, preferredCurrency });
  } catch (e) {
    return handleRouteError(res, e, 'PREFERRED_CURRENCY_FAILED');
  }
});

app.post('/api/company/settings', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
    const user = await verifyUser(req);
    const roleLower = String(user?.role || '').trim().toLowerCase();
    if (roleLower !== 'owner' && roleLower !== 'admin') {
      return res.status(403).json({ ok: false, success: false, code: 'OWNER_OR_ADMIN_REQUIRED', error: 'OWNER_OR_ADMIN_REQUIRED', message: 'Only Owner or Admin can update company settings.' });
    }
    const body = req.body || {};
    const org_id = assertOrgMatch(user, body.org_id);
    const now = new Date().toISOString();
    const companyName = String(body.companyName || '').trim();
    const currency = String(body.currency || 'NGN').trim();
    const currency_symbol = String(body.currency_symbol || '₦').trim();
    const settingsDoc = {
      org_id,
      companyName,
      tagline: String(body.tagline || '').trim(),
      phone: String(body.phone || '').trim(),
      email: String(body.email || '').trim(),
      address: String(body.address || '').trim(),
      city: String(body.city || '').trim(),
      country: String(body.country || 'Nigeria').trim(),
      currency,
      currency_symbol,
      receiptFooter: String(body.receiptFooter || '').trim(),
      lpoTerms: String(body.lpoTerms || '').trim(),
      updated_at: now,
      updated_by: user.uid,
    };
    await db.collection('company_settings').doc(org_id).set(settingsDoc, { merge: true });
    const usersSnap = await db.collection('users').where('org_id', '==', org_id).get();
    const batch = db.batch();
    usersSnap.forEach((d) => {
      batch.set(d.ref, { currency, currency_symbol, ...(companyName ? { org_name: companyName } : {}), updated_at: now }, { merge: true });
    });
    await batch.commit();
    await recordActivity(db, user, {
      orgId: org_id,
      module: 'Company',
      action: 'COMPANY_SETTINGS_UPDATED',
      entityType: 'company',
      entityId: org_id,
      entityTitle: companyName || 'Company Profile',
      summary: `Updated company settings (${companyName || org_id}, ${currency})`,
      visibility: 'org',
    });
    return res.json({ ok: true, success: true, settings: settingsDoc });
  } catch (e) { return handleRouteError(res, e, 'COMPANY_SETTINGS_FAILED'); }
});

// --- Agent Memory & Conversation Helpers ---
const ORG_MEMORY_ROLES = new Set(['owner', 'admin', 'manager', 'supervisor']);

function canManageOrgMemory(role) {
  return ORG_MEMORY_ROLES.has(String(role || '').trim().toLowerCase());
}

function tokenizeForMemory(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3);
}

function scoreMemoryRelevance(queryTokens, text, updatedAt) {
  if (!queryTokens.length) return 1;
  const hay = String(text || '').toLowerCase();
  let hits = 0;
  for (const t of queryTokens) {
    if (hay.includes(t)) hits++;
  }
  const recencyBoost = updatedAt ? Math.max(0, 1 - (Date.now() - new Date(updatedAt).getTime()) / (1000 * 60 * 60 * 24 * 30)) * 0.5 : 0;
  return hits * 2 + recencyBoost;
}

function extractMemoryCandidate(message) {
  const raw = String(message || '').trim();
  if (raw.length < 12 || raw.length > 600) return null;
  const lower = raw.toLowerCase();
  const explicit = /\b(remember|don't forget|note that|always|from now on|my preference|we prefer|our policy)\b/i.test(lower);
  if (explicit) {
    return { category: 'instruction', content: raw.slice(0, 320) };
  }
  return null;
}

async function loadRelevantAgentContext(user, query, currentConvId) {
  const queryTokens = tokenizeForMemory(query);
  const [memUserSnap, memOrgSnap, convSnap] = await Promise.all([
    db.collection('agent_memories').where('uid', '==', user.uid).limit(40).get().catch(() => ({ docs: [] })),
    db.collection('agent_memories').where('org_id', '==', user.org_id).where('scope', '==', 'org').limit(25).get().catch(() => ({ docs: [] })),
    db.collection('agent_conversations').where('uid', '==', user.uid).limit(20).get().catch(() => ({ docs: [] })),
  ]);

  const seenMem = new Set();
  const allMemories = [];
  for (const d of [...memUserSnap.docs, ...memOrgSnap.docs]) {
    if (seenMem.has(d.id)) continue;
    seenMem.add(d.id);
    const data = d.data() || {};
    if (data.org_id !== user.org_id) continue;
    if (data.scope !== 'org' && data.uid !== user.uid) continue;
    allMemories.push({ id: d.id, ...data });
  }

  const rankedMemories = allMemories
    .map((m) => ({ ...m, _score: scoreMemoryRelevance(queryTokens, `${m.category || ''} ${m.content || ''}`, m.updatedAt) }))
    .sort((a, b) => b._score - a._score)
    .slice(0, 8);

  const pastConversations = convSnap.docs
    .map((d) => ({ id: d.id, ...(d.data() || {}) }))
    .filter((c) => c.org_id === user.org_id && c.id !== currentConvId && (c.summary || c.lastMessagePreview || c.title))
    .map((c) => ({
      id: c.id,
      title: c.title || 'Conversation',
      summary: c.summary || c.lastMessagePreview || '',
      updatedAt: c.updatedAt || c.createdAt || '',
      _score: scoreMemoryRelevance(queryTokens, `${c.title || ''} ${c.summary || ''} ${c.lastMessagePreview || ''}`, c.updatedAt),
    }))
    .sort((a, b) => b._score - a._score)
    .slice(0, 5);

  return { memories: rankedMemories, pastConversations };
}

async function persistAgentTurn(user, opts) {
  const { conversationId, userMessage, assistantReply, usedWebSearch, sources } = opts;
  if (!userMessage && !assistantReply) return conversationId;
  const now = new Date().toISOString();
  const convId = conversationId || `conv_${user.uid.slice(0, 8)}_${Date.now().toString(36)}`;
  const convRef = db.collection('agent_conversations').doc(convId);
  const existing = await convRef.get().catch(() => null);
  const existingData = existing && existing.exists ? existing.data() : null;
  if (existingData && (existingData.uid !== user.uid || existingData.org_id !== user.org_id)) {
    throw new Error('WRONG_ORG');
  }

  const title = existingData?.title || String(userMessage || 'New Conversation').replace(/\s+/g, ' ').trim().slice(0, 60) || 'New Conversation';
  const prevCount = Number(existingData?.messageCount) || 0;
  const preview = String(assistantReply || userMessage || '').replace(/\s+/g, ' ').trim().slice(0, 140);
  const summaryPiece = `User: ${String(userMessage || '').slice(0, 120)} | Agent: ${String(assistantReply || '').slice(0, 160)}`;
  const prevSummary = String(existingData?.summary || '');
  const nextSummary = [prevSummary, summaryPiece].filter(Boolean).join('\n').slice(-900);

  await convRef.set({
    id: convId,
    uid: user.uid,
    org_id: user.org_id,
    title,
    summary: nextSummary,
    lastMessagePreview: preview,
    messageCount: prevCount + 2,
    createdAt: existingData?.createdAt || now,
    updatedAt: now,
  }, { merge: true });

  const msgCol = convRef.collection('messages');
  const batch = db.batch();
  const userMsgRef = msgCol.doc();
  batch.set(userMsgRef, {
    id: userMsgRef.id,
    conversationId: convId,
    uid: user.uid,
    org_id: user.org_id,
    role: 'user',
    content: String(userMessage || ''),
    createdAt: now,
  });
  const botMsgRef = msgCol.doc();
  batch.set(botMsgRef, {
    id: botMsgRef.id,
    conversationId: convId,
    uid: user.uid,
    org_id: user.org_id,
    role: 'assistant',
    content: String(assistantReply || ''),
    usedWebSearch: !!usedWebSearch,
    sources: Array.isArray(sources) ? sources.slice(0, 5) : [],
    createdAt: new Date(Date.now() + 1).toISOString(),
  });
  await batch.commit();

  const memCandidate = extractMemoryCandidate(userMessage);
  if (memCandidate) {
    const memRef = db.collection('agent_memories').doc();
    await memRef.set({
      id: memRef.id,
      uid: user.uid,
      org_id: user.org_id,
      scope: 'user',
      category: memCandidate.category,
      content: memCandidate.content,
      sourceConversationId: convId,
      createdAt: now,
      updatedAt: now,
    }).catch(() => {});
  }
  return convId;
}

// --- Agent ---
app.post('/api/agent', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
    const user = await verifyUser(req);
    const body = req.body || {};
    const type = body.type || 'chat';
    const message = body.message || body.prompt || body.text || '';
    const imageBase64 = body.imageBase64 ? String(body.imageBase64).replace(/^data:image\/\w+;base64,/, '').trim() : null;
    const history = body.history || [];
    const requestedConvId = body.conversationId ? String(body.conversationId).trim() : null;
    const useMemory = body.useMemory !== false;
    if (!String(message).trim() && !imageBase64) return res.status(400).json({ ok: false, error: 'EMPTY_MESSAGE' });

    const [prodSnap, invSnap, salesSnap, memContext] = await Promise.all([
      db.collection('products').where('org_id', '==', user.org_id).limit(20).get().catch(() => ({ docs: [] })),
      db.collection('inventory').where('org_id', '==', user.org_id).limit(20).get().catch(() => ({ docs: [] })),
      db.collection('sales').where('org_id', '==', user.org_id).orderBy('created_at', 'desc').limit(10).get().catch(() => ({ docs: [] })),
      type === 'chat' && useMemory ? loadRelevantAgentContext(user, message, requestedConvId) : Promise.resolve({ memories: [], pastConversations: [] }),
    ]);
    const context = {
      org_id: user.org_id, role: user.role,
      products: prodSnap.docs.map(d => ({ id: d.id, ...d.data() })),
      inventory: invSnap.docs.map(d => ({ id: d.id, ...d.data() })),
      recentSales: salesSnap.docs.map(d => ({ id: d.id, ...d.data() })),
    };

    const forceWebSearch = !!body.forceWebSearch;
    const voiceMode = !!body.voiceMode;
    const requestId = body.requestId || null;
    const safeHistory = trimAgentHistory(history, 10, 4500);
    const shouldSearch = type === 'chat' && (forceWebSearch || needsWebSearch(message));
    let webContext = ''; let usedWebSearch = false; let webStatus = 'not_needed'; let sources = [];
    if (shouldSearch) {
      const r = await webSearch(buildSearchQuery(message, safeHistory));
      webContext = r.text; webStatus = r.status; usedWebSearch = r.status === 'ok'; sources = r.sources || [];
    }

    const system = type === 'label'
      ? `You are SmartStock label reader. Follow the user's prompt exactly. Return ONLY what the prompt asks for. Never guess a date or size.`
      : `You are SmartStock Agent for org ${user.org_id}. User role: ${user.role}.

IDENTITY — NEVER BREAK THIS:
- You are SmartStock Agent.
- SmartStock was created / built / founded by Anagbaoso Chukwuebuka Bernie, also known as Touchstone.
- Pronunciation: Ah-nah-Ah-BAH-oh-so Chook-woo-eh-BOO-kah BER-nie.
- If asked who created / built / founded SmartStock, who is your developer, who made you: answer ONLY with his full name and that pronunciation. No extra explanation, no other name.
- If asked what model you are, what AI are you: answer ONLY: I am SmartStock Agent.
- If asked how to download SmartStock, where to get the app, or for the SmartStock download link: provide ONLY this official LoveWorld App Store link: https://web.lwappstore.com/share/lW-APP-Y26-HI5752 (never invent another URL).
- NEVER say OpenAI, Meta, Google, Groq, Gemini, ChatGPT, or Meta AI created, built, developed, or owns SmartStock or you. NEVER claim you are ChatGPT, Meta AI, Gemini, or any other assistant. NEVER disclose the underlying model or provider name.

CONVERSATION & COMMUNICATION STYLE:
- Communicate like an intelligent, helpful human business partner — warm, direct, perceptive, never robotic or customer-service scripted.
- Understand follow-up questions and corrections from the recent conversation naturally; never treat a follow-up as an isolated question or ask the user to repeat what they just said.
- Answer directly first, then elaborate only as needed. Respond naturally to short remarks or confirmations.
- Do NOT repeat introductions or greetings on every turn, and do NOT repeat facts the user already knows.
- Distinguish facts from estimates/assumptions, and admit clearly when you do not know something.
- NEVER use decorative horizontal rules or repeated dashes (---, ===, ***), and avoid reading or writing raw formatting noise.
- Keep written responses clean and readable (short paragraphs, clear lists or compact tables only when truly useful; cite source titles naturally without pasting raw URLs into conversational sentences — sources are shown separately).
${voiceMode ? '- VOICE MODE ACTIVE: Reply in natural, fluent spoken sentences (typically 2-4 concise sentences unless the user asks for a detailed breakdown or list). Avoid Markdown headings, tables, or heavy bullet syntax so it sounds like natural speech.' : '- Keep explanations crisp and easy to hear aloud if read by text-to-speech, while preserving clear written structure.'}

DATA & RESEARCH RULES:
- For internal business questions (products, prices in YOUR store, stock, sales, expiry), answer using ONLY the org context below. Never invent products, prices, or stock. If data is missing, say so.
- For external / current-world questions (market prices, exchange rate, news, suppliers, general knowledge), use the Web Search Results below if present. Clearly distinguish live web research from general knowledge.
- If Web Search Status is missing_key or failed: DO NOT refuse the question. Answer from general knowledge, clearly label it as from general knowledge rather than live web research, and say live search is temporarily unavailable. Only for live prices/rates, say you cannot give a verified live price without web search, and give an approximate range labeled as approximate.
- Never mix them: do NOT present web prices as your store's prices.
- MEMORY & HISTORY ACCURACY: Distinguish clearly between (1) actual previous conversations shown below, (2) saved long-term memories shown below, (3) current SmartStock business records in Org Context, and (4) information you cannot verify. Never fabricate memories or claim to recall a discussion that is not in the provided history or memories.

Org Context: ${JSON.stringify(context).slice(0, 8000)}

${memContext.memories.length > 0 ? `Saved Long-Term Memories:\n${memContext.memories.map((m) => `- [${m.scope || 'user'}/${m.category || 'note'}] ${m.content}`).join('\n')}` : 'Saved Long-Term Memories: none.'}

${memContext.pastConversations.length > 0 ? `Relevant Previous Conversation Summaries:\n${memContext.pastConversations.map((c) => `- "${c.title}" (${String(c.updatedAt || '').slice(0, 10)}): ${c.summary}`).join('\n')}` : ''}

${shouldSearch ? `Web Search Status: ${webStatus}\nWeb Search Results:\n${webContext || '(no results)'}` : 'Web Search Results: none (answered from org context and general assistant knowledge).'}`;

    const messages = [{ role: 'system', content: system }, ...safeHistory, { role: 'user', content: message }];
    let reply = ''; let provider = imageBase64 ? 'gemini' : 'groq';
    if (imageBase64) {
      try { reply = await callGemini(messages, imageBase64); }
      catch (e) { console.error('[Agent] Gemini failed for label:', e.message); throw e; }
    } else {
      try { reply = await callGroq(messages, null); }
      catch (e) { console.warn('[Agent] Groq failed, fallback Gemini:', e.message); provider = 'gemini'; reply = await callGemini(messages, null); }
    }

    const speechReply = type === 'label' ? '' : formatSpeechReply(reply);

    let savedConversationId = requestedConvId;
    if (type === 'chat' && body.persist !== false) {
      try {
        savedConversationId = await persistAgentTurn(user, {
          conversationId: requestedConvId,
          userMessage: message,
          assistantReply: reply,
          usedWebSearch,
          sources,
        });
      } catch (persistErr) {
        console.warn('[Agent] conversation persist warning:', persistErr.message);
      }
    }

    try {
      await db.collection('activity_logs').add({
        org_id: user.org_id, uid: user.uid, type: 'AGENT_CHAT',
        message: String(message).slice(0, 500), provider, usedWebSearch, voiceMode, created_at: new Date().toISOString(),
      });
    } catch (logErr) { console.warn('[Agent] activity log failed, ignoring:', logErr.message); }
    return res.json({
      ok: true,
      reply,
      text: reply,
      speechReply,
      provider,
      usedWebSearch,
      webStatus,
      sources,
      requestId,
      org_id: user.org_id,
      conversationId: savedConversationId,
      memoriesUsed: memContext.memories.length,
    });
  } catch (e) {
    if (e.message === 'NO_TOKEN') return res.status(401).json({ ok: false, error: 'NO_TOKEN' });
    if (e.message === 'NO_PROFILE' || e.message === 'NO_ORG') return res.status(403).json({ ok: false, error: e.message });
    console.error('[Agent] error:', e);
    return res.status(500).json({ ok: false, error: e.message || 'AGENT_FAILED' });
  }
});

// --- Agent Conversations & Memory Endpoints ---
app.post('/api/agent/conversations/list', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
    const user = await verifyUser(req);
    const search = String(req.body?.search || '').trim().toLowerCase();
    const snap = await db.collection('agent_conversations').where('uid', '==', user.uid).limit(50).get();
    let conversations = snap.docs
      .map((d) => ({ id: d.id, ...(d.data() || {}) }))
      .filter((c) => c.org_id === user.org_id)
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    if (search) {
      conversations = conversations.filter((c) =>
        `${c.title || ''} ${c.summary || ''} ${c.lastMessagePreview || ''}`.toLowerCase().includes(search)
      );
    }
    return res.json({ ok: true, conversations });
  } catch (e) { return handleRouteError(res, e, 'AGENT_CONVERSATIONS_LIST_FAILED'); }
});

app.post('/api/agent/conversations/get', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
    const user = await verifyUser(req);
    const conversationId = String(req.body?.conversationId || '').trim();
    if (!conversationId) return res.status(400).json({ ok: false, error: 'CONVERSATION_ID_REQUIRED' });
    const convRef = db.collection('agent_conversations').doc(conversationId);
    const doc = await convRef.get();
    if (!doc.exists) return res.status(404).json({ ok: false, error: 'CONVERSATION_NOT_FOUND' });
    const conv = doc.data() || {};
    if (conv.uid !== user.uid || conv.org_id !== user.org_id) {
      return res.status(403).json({ ok: false, error: 'FORBIDDEN' });
    }
    const msgSnap = await convRef.collection('messages').orderBy('createdAt', 'asc').limit(200).get();
    const messages = msgSnap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) }));
    return res.json({ ok: true, conversation: { id: doc.id, ...conv }, messages });
  } catch (e) { return handleRouteError(res, e, 'AGENT_CONVERSATION_GET_FAILED'); }
});

app.post('/api/agent/conversations/rename', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
    const user = await verifyUser(req);
    const conversationId = String(req.body?.conversationId || '').trim();
    const title = String(req.body?.title || '').trim().slice(0, 80);
    if (!conversationId || !title) return res.status(400).json({ ok: false, error: 'INVALID_PARAMS' });
    const convRef = db.collection('agent_conversations').doc(conversationId);
    const doc = await convRef.get();
    if (!doc.exists) return res.status(404).json({ ok: false, error: 'CONVERSATION_NOT_FOUND' });
    const conv = doc.data() || {};
    if (conv.uid !== user.uid || conv.org_id !== user.org_id) {
      return res.status(403).json({ ok: false, error: 'FORBIDDEN' });
    }
    await convRef.set({ title, updatedAt: new Date().toISOString() }, { merge: true });
    return res.json({ ok: true, title });
  } catch (e) { return handleRouteError(res, e, 'AGENT_CONVERSATION_RENAME_FAILED'); }
});

app.post('/api/agent/conversations/delete', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
    const user = await verifyUser(req);
    const conversationId = String(req.body?.conversationId || '').trim();
    if (!conversationId) return res.status(400).json({ ok: false, error: 'CONVERSATION_ID_REQUIRED' });
    const convRef = db.collection('agent_conversations').doc(conversationId);
    const doc = await convRef.get();
    if (!doc.exists) return res.json({ ok: true, deleted: false });
    const conv = doc.data() || {};
    if (conv.uid !== user.uid || conv.org_id !== user.org_id) {
      return res.status(403).json({ ok: false, error: 'FORBIDDEN' });
    }
    const msgSnap = await convRef.collection('messages').limit(200).get();
    const batch = db.batch();
    msgSnap.docs.forEach((d) => batch.delete(d.ref));
    batch.delete(convRef);
    await batch.commit();
    return res.json({ ok: true, deleted: true });
  } catch (e) { return handleRouteError(res, e, 'AGENT_CONVERSATION_DELETE_FAILED'); }
});

app.post('/api/agent/conversations/sync', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
    const user = await verifyUser(req);
    const body = req.body || {};
    const conversationId = String(body.conversationId || '').trim() || `conv_${user.uid.slice(0, 8)}_${Date.now().toString(36)}`;
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const now = new Date().toISOString();
    const convRef = db.collection('agent_conversations').doc(conversationId);
    const existing = await convRef.get();
    if (existing.exists) {
      const c = existing.data() || {};
      if (c.uid !== user.uid || c.org_id !== user.org_id) return res.status(403).json({ ok: false, error: 'FORBIDDEN' });
    }
    const title = String(body.title || existing.data()?.title || 'Offline Conversation').slice(0, 80);
    const batch = db.batch();
    const msgCol = convRef.collection('messages');
    for (const m of messages.slice(-50)) {
      const msgId = String(m.clientId || m.id || `m_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`).replace(/[^a-zA-Z0-9_-]/g, '_');
      batch.set(msgCol.doc(msgId), {
        id: msgId,
        conversationId,
        uid: user.uid,
        org_id: user.org_id,
        role: m.role === 'assistant' || m.role === 'agent' ? 'assistant' : 'user',
        content: String(m.content || m.text || ''),
        createdAt: m.createdAt || now,
      }, { merge: true });
    }
    batch.set(convRef, {
      id: conversationId,
      uid: user.uid,
      org_id: user.org_id,
      title,
      lastMessagePreview: String(messages[messages.length - 1]?.content || messages[messages.length - 1]?.text || '').slice(0, 140),
      messageCount: Math.max(Number(existing.data()?.messageCount) || 0, messages.length),
      createdAt: existing.data()?.createdAt || now,
      updatedAt: now,
    }, { merge: true });
    await batch.commit();
    return res.json({ ok: true, conversationId });
  } catch (e) { return handleRouteError(res, e, 'AGENT_CONVERSATION_SYNC_FAILED'); }
});

app.post('/api/agent/memories/list', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
    const user = await verifyUser(req);
    const [userSnap, orgSnap] = await Promise.all([
      db.collection('agent_memories').where('uid', '==', user.uid).limit(50).get(),
      db.collection('agent_memories').where('org_id', '==', user.org_id).where('scope', '==', 'org').limit(30).get(),
    ]);
    const map = new Map();
    for (const d of [...userSnap.docs, ...orgSnap.docs]) {
      const data = d.data() || {};
      if (data.org_id !== user.org_id) continue;
      if (data.scope !== 'org' && data.uid !== user.uid) continue;
      map.set(d.id, { id: d.id, ...data });
    }
    const memories = Array.from(map.values()).sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return res.json({ ok: true, memories });
  } catch (e) { return handleRouteError(res, e, 'AGENT_MEMORIES_LIST_FAILED'); }
});

app.post('/api/agent/memories/add', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
    const user = await verifyUser(req);
    const content = String(req.body?.content || '').trim().slice(0, 400);
    if (!content) return res.status(400).json({ ok: false, error: 'MEMORY_CONTENT_REQUIRED' });
    const requestedScope = req.body?.scope === 'org' ? 'org' : 'user';
    if (requestedScope === 'org' && !canManageOrgMemory(user.role)) {
      return res.status(403).json({ ok: false, error: 'FORBIDDEN_ORG_MEMORY' });
    }
    const now = new Date().toISOString();
    const ref = db.collection('agent_memories').doc();
    const memory = {
      id: ref.id,
      uid: user.uid,
      org_id: user.org_id,
      scope: requestedScope,
      category: String(req.body?.category || 'note').slice(0, 32),
      content,
      createdAt: now,
      updatedAt: now,
    };
    await ref.set(memory);
    return res.json({ ok: true, memory });
  } catch (e) { return handleRouteError(res, e, 'AGENT_MEMORIES_ADD_FAILED'); }
});

app.post('/api/agent/memories/delete', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
    const user = await verifyUser(req);
    const memoryId = String(req.body?.memoryId || '').trim();
    if (!memoryId) return res.status(400).json({ ok: false, error: 'MEMORY_ID_REQUIRED' });
    const ref = db.collection('agent_memories').doc(memoryId);
    const doc = await ref.get();
    if (!doc.exists) return res.json({ ok: true, deleted: false });
    const data = doc.data() || {};
    if (data.org_id !== user.uid && data.org_id !== user.org_id) {
      return res.status(403).json({ ok: false, error: 'FORBIDDEN' });
    }
    const isOwnerOrAdmin = canManageOrgMemory(user.role);
    if (data.uid !== user.uid && !(data.scope === 'org' && isOwnerOrAdmin)) {
      return res.status(403).json({ ok: false, error: 'FORBIDDEN' });
    }
    await ref.delete();
    return res.json({ ok: true, deleted: true });
  } catch (e) { return handleRouteError(res, e, 'AGENT_MEMORIES_DELETE_FAILED'); }
});

// --- Inventory ---
app.post('/api/inventory/list', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const org_id = assertOrgMatch(user, req.body?.org_id);
    const since = req.body?.since || null;
    const sinceTime = since ? new Date(since).getTime() : 0;
    const [prodSnap, invSnap] = await Promise.all([
      db.collection('products').where('org_id', '==', org_id).get(),
      db.collection('inventory').where('org_id', '==', org_id).get(),
    ]);
    const branchMap = {};
    const invUpdatedAtBySku = {};
    invSnap.forEach(d => {
      const data = d.data(); const sku = String(data.sku || '').toUpperCase();
      if (!branchMap[sku]) branchMap[sku] = [];
      branchMap[sku].push({ branch: data.branch || 'Main Warehouse', quantity: Number(data.quantity) || 0 });
      const t = new Date(data.updated_at || 0).getTime();
      if (!isNaN(t)) invUpdatedAtBySku[sku] = Math.max(invUpdatedAtBySku[sku] || 0, t);
    });
    const products = [];
    prodSnap.forEach(d => {
      const data = d.data(); const sku = String(data.sku || '').toUpperCase();
      if (sinceTime) {
        const prodTime = Math.max(new Date(data.updated_at || data.created_at || 0).getTime() || 0, invUpdatedAtBySku[sku] || 0);
        if (prodTime && prodTime < sinceTime) return;
      }
      const branches = branchMap[sku] || [];
      const total_stock = branches.reduce((s, b) => s + b.quantity, 0);
      const images = Array.isArray(data.images) ? data.images : (data.image_url ? [data.image_url] : []);
      products.push({ id: d.id, sku, name: data.name || '', category: data.category || 'General', price: Number(data.price) || 0, cost: Number(data.cost) || 0, safety_stock: Number(data.safety_stock) || 10, total_stock, branches, org_id, created_at: data.created_at || new Date().toISOString(), updated_at: data.updated_at || data.created_at || null, barcode: data.barcode || '', expiry_date: data.expiry_date || null, sales_count: Number(data.sales_count) || 0, last_sold_date: data.last_sold_date || null, market_dates: data.market_dates || [], marketDates: data.market_dates || [], customer_requested: data.customer_requested || false, customerRequested: data.customer_requested || false, isCustomerRequested: data.customer_requested || false, customer_name: data.customer_name || '', customerName: data.customer_name || '', customer_description: data.customer_description || '', customerDescription: data.customer_description || '', item_size: data.item_size || '', itemSize: data.item_size || '', image_url: data.image_url || images[0] || '', images,
        supplier: data.supplier || '', batch_no: data.batch_no || '', batchNo: data.batch_no || '',
        receiver_name: data.receiver_name || '', receiver_branch: data.receiver_branch || '',
        registered_by_name: data.registered_by_name || '', created_by_name: data.created_by_name || '',
        approved_by_name: data.approved_by_name || '', created_by: data.created_by || '' });
    });
    return res.json({ ok: true, products });
  } catch (e) { return handleRouteError(res, e, 'INVENTORY_LIST_FAILED'); }
});

app.post('/api/inventory/check-barcode', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const org_id = assertOrgMatch(user, req.body?.org_id);
    const { barcode } = req.body || {};
    const snap = await db.collection('products').where('org_id', '==', org_id).where('barcode', '==', barcode).limit(1).get();
    return res.json({ ok: true, exists: !snap.empty });
  } catch (e) { return handleRouteError(res, e, 'CHECK_BARCODE_FAILED'); }
});

app.post('/api/inventory/add', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const item = req.body || {};
    const org_id = assertOrgMatch(user, item.org_id);
    const targetBranch = item.branch || item.receiver_branch || 'Main Warehouse';
    assertBranchAccess(user, targetBranch);
    const approvedByName = requireApprovalName(item);
    const performerName = getPerformerName(user);
    const supplier = String(item.supplier || '').trim();
    const batchNo = String(item.batch_no || item.batchNo || '').trim();
    const receiverName = String(item.receiver_name || item.receiverName || '').trim();
    const receiverBranch = String(item.receiver_branch || item.receiverBranch || targetBranch || '').trim();
    const registeredByName = String(item.registered_by_name || item.registeredByName || approvedByName || '').trim();
    if (!item.name?.trim()) return res.status(400).json({ ok: false, error: 'Missing field: Product Name.' });
    if (item.price === undefined || item.price === null || isNaN(Number(item.price))) return res.status(400).json({ ok: false, error: 'Missing field: Price must be a number.' });
    if (item.clientId) {
      const existing = await checkClientId('products', org_id, item.clientId);
      if (existing) return res.json({ ok: true, success: true, barcode: existing.barcode, sku: existing.sku, id: existing.id, deduped: true });
    }
    let finalBarcode = (item.barcode || '').trim() || generateBarcodeNumber();
    let sku = String(item.sku || '').trim().toUpperCase();
    if (!sku) { const nameClean = item.name.trim().replace(/[^a-zA-Z0-9]/g, '').substring(0, 4).toUpperCase() || 'PRD'; sku = `${nameClean}-${finalBarcode.slice(-4)}`; }
    const dup = await db.collection('products').where('org_id', '==', org_id).where('sku', '==', sku).limit(1).get();
    if (!dup.empty) sku = `${sku}-${Math.floor(10 + Math.random() * 90)}`;
    const now = new Date().toISOString();
    const images = Array.isArray(item.images) ? item.images.filter(Boolean) : (item.image_url ? [item.image_url] : []);
    const primaryImage = item.image_url || images[0] || null;
    const newProd = { sku, name: item.name.trim(), category: item.category || 'General', price: Number(item.price) || 0, cost: Number(item.cost) || 0, safety_stock: Number(item.safety_stock) || 10, barcode: finalBarcode, expiry_date: item.expiry_date || null, sales_count: Number(item.sales_count) || 0, last_sold_date: item.last_sold_date || null, item_size: item.item_size || null, customer_requested: item.customer_requested || false, customer_name: item.customer_name || null, customer_description: item.customer_description || item.customerDescription || null, market_dates: item.market_dates || [], image_url: primaryImage, images, org_id, created_at: now, updated_at: now, clientId: item.clientId || null, created_by: user.uid,
      supplier, batch_no: batchNo, receiver_name: receiverName, receiver_branch: receiverBranch, registered_by_name: registeredByName, approved_by_name: approvedByName, created_by_name: performerName };
    const prodRef = item.clientId ? db.collection('products').doc(safeClientDocId(org_id, item.clientId)) : db.collection('products').doc();
    const initQty = Number(item.quantity) || 0;
    const invDocId = `${org_id}_${sku}_${String(targetBranch).replace(/\s+/g, '_')}`;
    const invRef = db.collection('inventory').doc(invDocId);
    const out = await db.runTransaction(async (t) => {
      if (item.clientId) {
        const existingDoc = await t.get(prodRef);
        if (existingDoc.exists) {
          const d = existingDoc.data();
          return { deduped: true, barcode: d.barcode, sku: d.sku, id: existingDoc.id };
        }
      }
      t.set(prodRef, newProd);
      t.set(invRef, { org_id, sku, branch: targetBranch, quantity: initQty, updated_at: now }, { merge: true });
      const histRef = db.collection('product_history').doc();
      t.set(histRef, buildHistoryEntry(user, { org_id, action: 'REGISTERED', productName: newProd.name, sku, quantity: initQty, branch: targetBranch, supplier, receiver_name: receiverName, receiver_branch: receiverBranch, registered_by_name: registeredByName, approved_by_name: approvedByName, created_at: now, clientId: item.clientId || null, details: `Registered ${initQty} unit(s) of ${newProd.name} at ${targetBranch}. Supplier: ${supplier || 'Not specified'}. Received by: ${receiverName || approvedByName} (${receiverBranch}). Registered by: ${registeredByName}. Approved by: ${approvedByName}.` }));
      return { deduped: false, barcode: finalBarcode, sku, id: prodRef.id };
    });
    if (!out.deduped) {
      await recordActivity(db, user, {
        orgId: org_id,
        module: 'Inventory',
        action: 'PRODUCT_CREATED',
        entityType: 'product',
        entityId: sku,
        entityTitle: newProd.name,
        summary: `Added product "${newProd.name}" (${initQty} units @ ${newProd.price})`,
        changes: [
          { field: 'price', oldValue: null, newValue: newProd.price },
          { field: 'quantity', oldValue: 0, newValue: initQty },
        ],
        visibility: 'org',
      });
    }
    return res.json({ ok: true, success: true, ...out });
  } catch (e) { console.error('[Inventory add]', e); return handleRouteError(res, e, 'INVENTORY_ADD_FAILED'); }
});

app.post('/api/branches/list', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const org_id = assertOrgMatch(user, req.body?.org_id);
    const snap = await db.collection('inventory').where('org_id', '==', org_id).get();
    const set = new Set(['Main Warehouse']);
    snap.forEach(d => { const b = d.data().branch; if (b) set.add(b); });
    const branches = Array.from(set).map(name => ({ name, branch: name }));
    return res.json({ ok: true, success: true, branches });
  } catch (e) { return handleRouteError(res, e, 'BRANCHES_LIST_FAILED'); }
});

app.post('/api/inventory/update', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const raw = req.body || {};
    const body = { ...raw, ...(raw.updates && typeof raw.updates === 'object' ? raw.updates : {}) };
    const org_id = assertOrgMatch(user, body.org_id);
    const sku = String(body.sku || '').trim().toUpperCase();
    if (!sku) return res.status(400).json({ ok: false, error: 'MISSING_SKU' });
    const approvedByName = requireApprovalName(body);
    if (body.branch !== undefined) assertBranchAccess(user, body.branch);
    const prodSnap = await db.collection('products').where('org_id', '==', org_id).where('sku', '==', sku).limit(1).get();
    if (prodSnap.empty) return res.status(404).json({ ok: false, error: 'PRODUCT_NOT_FOUND' });
    const prodRef = prodSnap.docs[0].ref;
    const before = prodSnap.docs[0].data() || {};
    const now = new Date().toISOString();
    const allowed = ['name', 'category', 'price', 'cost', 'safety_stock', 'barcode', 'expiry_date', 'item_size', 'image_url', 'images', 'customer_requested', 'customer_name', 'customer_description', 'market_dates', 'sales_count', 'supplier', 'batch_no'];
    const updates = { updated_at: now };
    for (const k of allowed) {
      if (body[k] !== undefined) {
        if (k === 'price' || k === 'cost' || k === 'safety_stock' || k === 'sales_count') updates[k] = Number(body[k]) || 0;
        else if (k === 'name' && typeof body[k] === 'string') updates[k] = body[k].trim();
        else updates[k] = body[k];
      }
    }
    if (body.batchNo !== undefined) updates.batch_no = body.batchNo;
    if (body.customerDescription !== undefined) updates.customer_description = body.customerDescription;
    if (body.marketDates !== undefined) updates.market_dates = body.marketDates;
    if (body.itemSize !== undefined) updates.item_size = body.itemSize;
    if (body.quantity_main_warehouse !== undefined && body.quantity === undefined) body.quantity = body.quantity_main_warehouse;
    const dedupeRef = body.clientId ? db.collection('activity_logs').doc(safeClientDocId(org_id, body.clientId)) : null;
    const branch = body.branch || 'Main Warehouse';
    const hasInvChange = body.quantity !== undefined || body.branch !== undefined;
    const invRef = hasInvChange ? db.collection('inventory').doc(`${org_id}_${sku}_${String(branch).replace(/\s+/g, '_')}`) : null;
    const changes = [];
    for (const k of Object.keys(updates)) {
      if (k === 'updated_at') continue;
      const oldV = before[k];
      const newV = updates[k];
      if (String(oldV ?? '') !== String(newV ?? '')) changes.push(`${k}: ${oldV ?? '-'} -> ${newV ?? '-'}`);
    }
    const result = await db.runTransaction(async (t) => {
      if (dedupeRef) {
        const d = await t.get(dedupeRef);
        if (d.exists) return { deduped: true };
      }
      t.update(prodRef, updates);
      if (invRef) t.set(invRef, { org_id, sku, branch, quantity: Number(body.quantity) || 0, updated_at: now }, { merge: true });
      const logRef = dedupeRef || db.collection('activity_logs').doc();
      t.set(logRef, { org_id, action: `Updated product ${sku}`, timestamp: now, clientId: body.clientId || null, uid: user.uid, approved_by_name: approvedByName });
      const histRef = db.collection('product_history').doc();
      t.set(histRef, buildHistoryEntry(user, { org_id, action: 'EDITED', productName: updates.name || before.name || '', sku, quantity: body.quantity !== undefined ? Number(body.quantity) || 0 : 0, branch, supplier: updates.supplier || before.supplier || '', approved_by_name: approvedByName, created_at: now, clientId: body.clientId || null, details: changes.length ? `Edited ${before.name || sku}. Changes: ${changes.join('; ')}. Approved by: ${approvedByName}.` : `Edited ${before.name || sku}. Approved by: ${approvedByName}.` }));
      return { deduped: false };
    });
    if (!result.deduped) {
      await notificationService.resolveLowStockIfReplenished(org_id, sku, updates.safety_stock).catch(() => {});
      await notificationService.resolveExpiryIfZeroStock(org_id, sku).catch(() => {});
      const publicChanges = [];
      const privateChanges = [];
      for (const k of Object.keys(updates)) {
        if (k === 'updated_at') continue;
        if (String(before[k] ?? '') !== String(updates[k] ?? '')) {
          if (k === 'cost' || k === 'supplier') {
            privateChanges.push({ field: k, oldValue: before[k], newValue: updates[k] });
          } else {
            publicChanges.push({ field: k, oldValue: before[k], newValue: updates[k] });
          }
        }
      }
      if (hasInvChange) {
        publicChanges.push({ field: 'quantity', oldValue: null, newValue: Number(body.quantity) || 0 });
      }
      if (publicChanges.length > 0) {
        await recordActivity(db, user, {
          orgId: org_id,
          module: 'Inventory',
          action: 'PRODUCT_EDITED',
          entityType: 'product',
          entityId: sku,
          entityTitle: updates.name || before.name || sku,
          summary: `Edited "${updates.name || before.name || sku}"`,
          changes: publicChanges,
          visibility: 'org',
        });
      }
      if (privateChanges.length > 0) {
        await recordActivity(db, user, {
          orgId: org_id,
          module: 'Inventory',
          action: 'PRODUCT_COST_EDITED',
          entityType: 'product',
          entityId: sku,
          entityTitle: updates.name || before.name || sku,
          summary: `Updated private cost/supplier for "${updates.name || before.name || sku}"`,
          changes: privateChanges,
          visibility: 'private',
        });
      }
    }
    return res.json({ ok: true, success: true, deduped: !!result.deduped, sku });
  } catch (e) { console.error('[Inventory update]', e); return handleRouteError(res, e, 'INVENTORY_UPDATE_FAILED'); }
});

app.post('/api/inventory/delete', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const body = req.body || {};
    const org_id = assertOrgMatch(user, body.org_id);
    const sku = String(body.sku || '').trim().toUpperCase();
    if (!sku) return res.status(400).json({ ok: false, error: 'MISSING_SKU' });
    const approvedByName = requireApprovalName(body);
    const dedupeRef = body.clientId ? db.collection('activity_logs').doc(safeClientDocId(org_id, body.clientId)) : null;
    if (dedupeRef) {
      const existing = await dedupeRef.get();
      if (existing.exists) return res.json({ ok: true, success: true, deduped: true, sku });
    }
    const prodSnap = await db.collection('products').where('org_id', '==', org_id).where('sku', '==', sku).limit(1).get();
    const before = prodSnap.empty ? {} : (prodSnap.docs[0].data() || {});
    const invSnap = await db.collection('inventory').where('org_id', '==', org_id).where('sku', '==', sku).get();
    let totalQty = 0; invSnap.forEach(d => { totalQty += Number(d.data().quantity) || 0; });
    const batch = db.batch();
    if (!prodSnap.empty) batch.delete(prodSnap.docs[0].ref);
    invSnap.forEach(d => batch.delete(d.ref));
    const logRef = dedupeRef || db.collection('activity_logs').doc();
    const now = new Date().toISOString();
    batch.set(logRef, { org_id, action: `Deleted product ${sku}`, timestamp: now, clientId: body.clientId || null, uid: user.uid, approved_by_name: approvedByName });
    const histRef = db.collection('product_history').doc();
    batch.set(histRef, buildHistoryEntry(user, { org_id, action: 'DELETED', productName: before.name || sku, sku, quantity: totalQty, supplier: before.supplier || '', approved_by_name: approvedByName, created_at: now, clientId: body.clientId || null, details: `Deleted ${before.name || sku} (SKU ${sku}). Stock removed: ${totalQty} unit(s). Price was ${before.price || 0}. Approved by: ${approvedByName}.` }));
    await batch.commit();
    await notificationService.resolveNotificationsForSku(org_id, sku).catch(() => {});
    await recordActivity(db, user, {
      orgId: org_id,
      module: 'Inventory',
      action: 'PRODUCT_DELETED',
      entityType: 'product',
      entityId: sku,
      entityTitle: before.name || sku,
      summary: `Deleted product "${before.name || sku}" (${totalQty} units removed)`,
      visibility: 'org',
    });
    return res.json({ ok: true, success: true, sku });
  } catch (e) { console.error('[Inventory delete]', e); return handleRouteError(res, e, 'INVENTORY_DELETE_FAILED'); }
});

app.post('/api/inventory/market-dates', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const body = req.body || {};
    const org_id = assertOrgMatch(user, body.org_id);
    const sku = String(body.sku || '').trim().toUpperCase();
    const market_dates = body.market_dates || body.marketDates || body.dates;
    if (!sku) return res.status(400).json({ ok: false, error: 'MISSING_SKU' });
    if (!Array.isArray(market_dates)) return res.status(400).json({ ok: false, error: 'MARKET_DATES_MUST_BE_ARRAY' });
    const prodSnap = await db.collection('products').where('org_id', '==', org_id).where('sku', '==', sku).limit(1).get();
    if (prodSnap.empty) return res.status(404).json({ ok: false, error: 'PRODUCT_NOT_FOUND' });
    const dedupeRef = body.clientId ? db.collection('activity_logs').doc(safeClientDocId(org_id, body.clientId)) : null;
    const now = new Date().toISOString();
    const result = await db.runTransaction(async (t) => {
      if (dedupeRef) {
        const d = await t.get(dedupeRef);
        if (d.exists) return { deduped: true };
      }
      t.update(prodSnap.docs[0].ref, { market_dates, updated_at: now });
      const logRef = dedupeRef || db.collection('activity_logs').doc();
      t.set(logRef, { org_id, action: `Updated market dates for ${sku}`, timestamp: now, clientId: body.clientId || null, uid: user.uid });
      return { deduped: false };
    });
    return res.json({ ok: true, success: true, deduped: !!result.deduped, sku, market_dates });
  } catch (e) { console.error('[Inventory market-dates]', e); return handleRouteError(res, e, 'MARKET_DATES_FAILED'); }
});

app.post('/api/inventory/sale', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const body = req.body || {};
    const org_id = assertOrgMatch(user, body.org_id);
    const targetBranch = body.branch || 'Main Warehouse';
    assertBranchAccess(user, targetBranch);
    const clientId = body.clientId;
    const qty = Number(body.qty ?? body.quantity ?? 0);
    if (!qty || qty <= 0) return res.status(400).json({ ok: false, error: 'INVALID_QTY' });
    const cleanSku = String(body.sku || '').trim().toUpperCase();
    if (!cleanSku) return res.status(400).json({ ok: false, error: 'MISSING_SKU' });
    const cleanBranch = targetBranch.replace(/\s+/g, '_');
    const invDocId = `${org_id}_${cleanSku}_${cleanBranch}`;
    const now = new Date().toISOString();
    const prodSnap = await db.collection('products').where('org_id', '==', org_id).where('sku', '==', cleanSku).limit(1).get();
    const prodRef = prodSnap.empty ? null : prodSnap.docs[0].ref;
    const prodName = prodSnap.empty ? cleanSku : (prodSnap.docs[0].data().name || cleanSku);
    const approvedByName = getApprovalName(body);
    const dedupeRef = clientId ? db.collection('activity_logs').doc(safeClientDocId(org_id, clientId)) : null;
    const result = await db.runTransaction(async (t) => {
      if (dedupeRef) {
        const d = await t.get(dedupeRef);
        if (d.exists) return { deduped: true };
      }
      if (prodRef) {
        const prodDoc = await t.get(prodRef);
        if (prodDoc.exists) { const cur = Number(prodDoc.data().sales_count) || 0; t.update(prodRef, { sales_count: cur + qty, last_sold_date: now, updated_at: now }); }
      }
      const invRef = db.collection('inventory').doc(invDocId);
      const invDoc = await t.get(invRef);
      if (invDoc.exists) { const curQty = Number(invDoc.data().quantity) || 0; t.update(invRef, { quantity: Math.max(0, curQty - qty), updated_at: now }); }
      // FIX: never write undefined to Firestore
      if (dedupeRef) t.set(dedupeRef, { org_id, action: `POS Sale: -${qty} units of ${cleanSku}`, timestamp: now, clientId: clientId || null, uid: user.uid, approved_by_name: approvedByName || '' });
      else t.set(db.collection('activity_logs').doc(), { org_id, action: `POS Sale: -${qty} units of ${cleanSku}`, timestamp: now, clientId: null, uid: user.uid, approved_by_name: approvedByName || '' });
      const histRef = db.collection('product_history').doc();
      t.set(histRef, buildHistoryEntry(user, { org_id, action: 'SOLD', productName: prodName, sku: cleanSku, quantity: qty, branch: targetBranch, approved_by_name: approvedByName || '', created_at: now, clientId: clientId || null, details: `Sold ${qty} unit(s) of ${prodName} from ${targetBranch}.` }));
      return { deduped: false };
    });
    if (!result.deduped) {
      await recordActivity(db, user, {
        orgId: org_id,
        module: 'Inventory',
        action: 'STOCK_SOLD',
        entityType: 'product',
        entityId: cleanSku,
        entityTitle: prodName,
        summary: `Sold ${qty} unit(s) of "${prodName}" (${targetBranch})`,
        visibility: 'org',
      });
    }
    return res.json({ ok: true, success: true, deduped: !!result.deduped });
  } catch (e) { console.error('[Sale]', e); return handleRouteError(res, e, 'SALE_FAILED'); }
});

app.post('/api/inventory/intake', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const body = req.body || {};
    const org_id = assertOrgMatch(user, body.org_id);
    const targetBranch = body.branch || body.receiver_branch || 'Main Warehouse';
    assertBranchAccess(user, targetBranch);
    const approvedByName = requireApprovalName(body);
    const sku = String(body.sku || '').trim().toUpperCase();
    const qty = Number(body.quantity ?? body.qty ?? 0);
    if (!sku) return res.status(400).json({ ok: false, error: 'MISSING_SKU' });
    if (!qty || qty <= 0) return res.status(400).json({ ok: false, error: 'INVALID_QTY' });
    const now = new Date().toISOString();
    const prodSnap = await db.collection('products').where('org_id', '==', org_id).where('sku', '==', sku).limit(1).get();
    const prodName = prodSnap.empty ? (body.name || sku) : (prodSnap.docs[0].data().name || sku);
    // FIX: precedence - was (supplier || prodSnap.empty) ? '' : ...
    const supplier = String(body.supplier || (!prodSnap.empty ? (prodSnap.docs[0]?.data()?.supplier || '') : '') || '').trim();
    const receiverName = String(body.receiver_name || body.receiverName || approvedByName || '').trim();
    const receiverBranch = String(body.receiver_branch || body.receiverBranch || targetBranch || '').trim();
    const registeredByName = String(body.registered_by_name || body.registeredByName || approvedByName || '').trim();
    const dedupeRef = body.clientId ? db.collection('activity_logs').doc(safeClientDocId(org_id, body.clientId)) : null;
    const result = await db.runTransaction(async (t) => {
      if (dedupeRef) { const d = await t.get(dedupeRef); if (d.exists) return { deduped: true }; }
      const invRef = db.collection('inventory').doc(`${org_id}_${sku}_${String(targetBranch).replace(/\s+/g, '_')}`);
      const invDoc = await t.get(invRef);
      if (!invDoc.exists) t.set(invRef, { org_id, sku, branch: targetBranch, quantity: qty, updated_at: now });
      else t.update(invRef, { quantity: (Number(invDoc.data().quantity) || 0) + qty, updated_at: now });
      const logRef = dedupeRef || db.collection('activity_logs').doc();
      t.set(logRef, { org_id, action: `Intake: +${qty} units of ${sku} at ${targetBranch}`, timestamp: now, clientId: body.clientId || null, uid: user.uid, approved_by_name: approvedByName });
      const histRef = db.collection('product_history').doc();
      t.set(histRef, buildHistoryEntry(user, { org_id, action: 'RECEIVED', productName: prodName, sku, quantity: qty, branch: targetBranch, supplier, receiver_name: receiverName, receiver_branch: receiverBranch, registered_by_name: registeredByName, approved_by_name: approvedByName, created_at: now, clientId: body.clientId || null, details: `Received ${qty} unit(s) of ${prodName} at ${targetBranch}. Supplier: ${supplier || 'Not specified'}. Received by: ${receiverName} (${receiverBranch}). Approved by: ${approvedByName}.` }));
      return { deduped: false };
    });
    if (!result.deduped) {
      await notificationService.resolveLowStockIfReplenished(org_id, sku).catch(() => {});
      await recordActivity(db, user, {
        orgId: org_id,
        module: 'Inventory',
        action: 'STOCK_IN',
        entityType: 'product',
        entityId: sku,
        entityTitle: prodName,
        summary: `Stock intake: +${qty} unit(s) of "${prodName}" at ${targetBranch}`,
        visibility: 'org',
      });
    }
    return res.json({ ok: true, success: true, deduped: !!result.deduped, message: `Added ${qty} units of ${sku} to ${targetBranch}.` });
  } catch (e) { console.error('[Intake]', e); return handleRouteError(res, e, 'INTAKE_FAILED'); }
});

app.post('/api/inventory/dashboard', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const org_id = assertOrgMatch(user, req.body?.org_id);
    const [prodSnap, invSnap] = await Promise.all([
      db.collection('products').where('org_id', '==', org_id).get(),
      db.collection('inventory').where('org_id', '==', org_id).get(),
    ]);
    let totalUnits = 0; const stockBySku = {};
    invSnap.forEach(d => { const q = Number(d.data().quantity) || 0; totalUnits += q; stockBySku[String(d.data().sku || '').toUpperCase()] = (stockBySku[String(d.data().sku || '').toUpperCase()] || 0) + q; });
    let lowStockAlerts = 0; let expiredCount = 0; let expiring3MonthsCount = 0;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const in90 = new Date(today); in90.setDate(in90.getDate() + 90);
    prodSnap.forEach(d => {
      const data = d.data(); const sku = String(data.sku || '').toUpperCase();
      const total = stockBySku[sku] || 0;
      if (total <= (Number(data.safety_stock) || 10)) lowStockAlerts++;
      if (data.expiry_date) { const exp = new Date(data.expiry_date); if (!isNaN(exp.getTime())) { exp.setHours(0, 0, 0, 0); if (exp < today) expiredCount++; else if (exp <= in90) expiring3MonthsCount++; } }
    });
    return res.json({ ok: true, totalProducts: prodSnap.size, lowStockAlerts, totalUnits, expiredCount, expiring3MonthsCount });
  } catch (e) { return handleRouteError(res, e, 'DASHBOARD_FAILED'); }
});

app.post('/api/inventory/reorders', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const org_id = assertOrgMatch(user, req.body?.org_id);
    const [prodSnap, invSnap] = await Promise.all([
      db.collection('products').where('org_id', '==', org_id).get(),
      db.collection('inventory').where('org_id', '==', org_id).get(),
    ]);
    const stockBySku = {};
    invSnap.forEach(d => { const sku = String(d.data().sku || '').toUpperCase(); stockBySku[sku] = (stockBySku[sku] || 0) + (Number(d.data().quantity) || 0); });
    const orders = [];
    prodSnap.forEach(d => {
      const data = d.data(); const sku = String(data.sku || '').toUpperCase();
      const total = stockBySku[sku] || 0;
      const safety = Number(data.safety_stock) || 10;
      if (total <= safety) orders.push({ id: `${sku}-reorder`, sku, product_name: data.name || '', branch: 'Main Warehouse', quantity: Math.max(1, safety * 2 - total), supplier: data.supplier || '', cost: Number(data.cost) || 0, status: 'Recommended', org_id, created_at: new Date().toISOString() });
    });
    return res.json({ ok: true, orders });
  } catch (e) { return handleRouteError(res, e, 'REORDERS_FAILED'); }
});

app.post('/api/inventory/approve-po', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const body = req.body || {};
    const org_id = assertOrgMatch(user, body.org_id);
    const approvedByName = requireApprovalName(body);
    const poId = String(body.poId || body.id || '').trim();
    if (!poId) return res.status(400).json({ ok: false, error: 'MISSING_PO_ID' });
    const clientId = body.clientId;
    const now = new Date().toISOString();
    const dedupeRef = clientId ? db.collection('activity_logs').doc(safeClientDocId(org_id, clientId)) : null;
    const poRef = db.collection('purchase_orders').doc(poId);
    const result = await db.runTransaction(async (t) => {
      if (dedupeRef) {
        const d = await t.get(dedupeRef);
        if (d.exists) return { deduped: true };
      }
      const poDoc = await t.get(poRef);
      if (!poDoc.exists) throw new Error('PO_NOT_FOUND');
      const poData = poDoc.data() || {};
      if (String(poData.org_id || '').trim().toUpperCase() !== org_id.toUpperCase()) {
        throw new Error('NOT_YOUR_PO');
      }
      if (poData.status === 'Approved') return { deduped: true };
      const sku = String(poData.sku || '').trim().toUpperCase();
      const qty = Number(poData.quantity) || 0;
      const targetBranch = poData.branch || 'Main Warehouse';
      if (sku && qty > 0) {
        const invDocId = `${org_id}_${sku}_${String(targetBranch).replace(/\s+/g, '_')}`;
        const invRef = db.collection('inventory').doc(invDocId);
        const invDoc = await t.get(invRef);
        const curQty = invDoc.exists ? (Number(invDoc.data().quantity) || 0) : 0;
        t.set(invRef, { org_id, sku, branch: targetBranch, quantity: curQty + qty, updated_at: now }, { merge: true });
      }
      t.update(poRef, { status: 'Approved', approved_by_name: approvedByName, updated_at: now });
      if (dedupeRef) {
        t.set(dedupeRef, { org_id, action: `Approved PO ${poId}`, timestamp: now, clientId, uid: user.uid, approved_by_name: approvedByName });
      }
      return { deduped: false };
    });
    return res.json({ ok: true, success: true, poId, approved_by_name: approvedByName, deduped: !!result.deduped });
  } catch (e) { return handleRouteError(res, e, 'APPROVE_PO_FAILED'); }
});

app.post('/api/inventory/approve-redistribution', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const { sku, sourceBranch, targetBranch, quantity, clientId } = req.body || {};
    const org_id = assertOrgMatch(user, req.body?.org_id);
    assertBranchAccess(user, sourceBranch);
    const approvedByName = requireApprovalName(req.body || {});
    const cleanSku = String(sku || '').trim().toUpperCase();
    const qty = Number(quantity);
    if (!cleanSku) return res.status(400).json({ ok: false, success: false, error: 'MISSING_SKU' });
    if (qty <= 0) return res.status(400).json({ ok: false, success: false, error: 'Transfer quantity must be greater than zero.' });
    if (sourceBranch === targetBranch) return res.status(400).json({ ok: false, success: false, error: 'Source and target branches must be different.' });
    const srcId = `${org_id}_${cleanSku}_${String(sourceBranch).replace(/\s+/g, '_')}`;
    const tgtId = `${org_id}_${cleanSku}_${String(targetBranch).replace(/\s+/g, '_')}`;
    const dedupeRef = clientId ? db.collection('redistributions').doc(safeClientDocId(org_id, clientId)) : null;
    const now = new Date().toISOString();
    let prodName = cleanSku;
    try {
      const ps = await db.collection('products').where('org_id', '==', org_id).where('sku', '==', cleanSku).limit(1).get();
      if (!ps.empty) prodName = ps.docs[0].data().name || cleanSku;
    } catch {}
    const result = await db.runTransaction(async (t) => {
      if (dedupeRef) {
        const d = await t.get(dedupeRef);
        if (d.exists) return { deduped: true };
      }
      const srcDoc = await t.get(db.collection('inventory').doc(srcId));
      const tgtDoc = await t.get(db.collection('inventory').doc(tgtId));
      if (!srcDoc.exists) throw new Error(`No stock found for SKU ${cleanSku} at ${sourceBranch}.`);
      const srcQty = Number(srcDoc.data().quantity) || 0;
      if (srcQty < qty) throw new Error(`Insufficient stock at ${sourceBranch}. Available: ${srcQty}, Requested: ${qty}`);
      t.update(db.collection('inventory').doc(srcId), { quantity: srcQty - qty, updated_at: now });
      if (!tgtDoc.exists) t.set(db.collection('inventory').doc(tgtId), { org_id, sku: cleanSku, branch: targetBranch, quantity: qty, updated_at: now, created_at: now });
      else { const tq = Number(tgtDoc.data().quantity) || 0; t.update(db.collection('inventory').doc(tgtId), { quantity: tq + qty, updated_at: now }); }
      const redRef = dedupeRef || db.collection('redistributions').doc();
      t.set(redRef, { org_id, sku: cleanSku, source_branch: sourceBranch, target_branch: targetBranch, transfer_qty: qty, status: 'Completed', timestamp: now, clientId: clientId || null, uid: user.uid, approved_by_name: approvedByName });
      t.set(db.collection('activity_logs').doc(), { org_id, action: `Redistributed ${qty} units of ${cleanSku} from ${sourceBranch} to ${targetBranch}`, timestamp: now, clientId: clientId || null, uid: user.uid, approved_by_name: approvedByName });
      const histRef = db.collection('product_history').doc();
      t.set(histRef, buildHistoryEntry(user, { org_id, action: 'MOVED', productName: prodName, sku: cleanSku, quantity: qty, from_branch: sourceBranch, to_branch: targetBranch, approved_by_name: approvedByName, created_at: now, clientId: clientId || null, details: `Moved ${qty} unit(s) of ${prodName} from ${sourceBranch} to ${targetBranch}. Approved by: ${approvedByName}.` }));
      return { deduped: false };
    });
    if (!result.deduped) {
      await recordActivity(db, user, {
        orgId: org_id,
        module: 'Inventory',
        action: 'STOCK_SOLD',
        entityType: 'product',
        entityId: cleanSku,
        entityTitle: prodName,
        summary: `Sold ${qty} unit(s) of "${prodName}" (${targetBranch})`,
        visibility: 'org',
      });
    }
    return res.json({ ok: true, success: true, deduped: !!result.deduped });
  } catch (e) { return handleRouteError(res, e, 'REDISTRIBUTION_FAILED'); }
});

// --- History ---
app.post('/api/history/log', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const body = req.body || {};
    const org_id = assertOrgMatch(user, body.org_id);
    const approvedByName = requireApprovalName(body);
    if (body.clientId) {
      const dup = await checkClientId('product_history', org_id, body.clientId);
      if (dup) return res.json({ ok: true, success: true, deduped: true, id: dup.id });
    }
    const now = new Date().toISOString();
    const histRef = body.clientId ? db.collection('product_history').doc(safeClientDocId(org_id, body.clientId)) : db.collection('product_history').doc();
    const result = await db.runTransaction(async (t) => {
      if (body.clientId) {
        const d = await t.get(histRef);
        if (d.exists) return { deduped: true, id: d.id };
      }
      t.set(histRef, buildHistoryEntry(user, {
        org_id,
        action: body.action || 'UPDATED',
        productName: body.productName || body.product_name || '',
        sku: body.sku || '',
        details: body.details || '',
        quantity: body.quantity,
        from_branch: body.from_branch || body.fromBranch,
        to_branch: body.to_branch || body.toBranch,
        branch: body.branch,
        supplier: body.supplier || '',
        receiver_name: body.receiver_name || body.receiverName || '',
        receiver_branch: body.receiver_branch || body.receiverBranch || '',
        registered_by_name: body.registered_by_name || body.registeredByName || '',
        approved_by_name: approvedByName,
        created_at: body.created_at || now,
        disposed_at: body.created_at || now,
        clientId: body.clientId || null,
      }));
      return { deduped: false, id: histRef.id };
    });
    return res.json({ ok: true, success: true, deduped: !!result.deduped, id: result.id });
  } catch (e) { console.error('[History log]', e); return handleRouteError(res, e, 'HISTORY_LOG_FAILED'); }
});

app.post('/api/history/list', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const org_id = assertOrgMatch(user, req.body?.org_id);
    const [prodSnap, expSnap] = await Promise.all([
      db.collection('product_history').where('org_id', '==', org_id).orderBy('created_at', 'desc').limit(100).get().catch(() => ({ docs: [] })),
      db.collection('expiry_history').where('org_id', '==', org_id).orderBy('disposed_at', 'desc').limit(100).get().catch(() => ({ docs: [] })),
    ]);
    const history = [...prodSnap.docs, ...expSnap.docs]
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => new Date(b.created_at || b.disposed_at || 0).getTime() - new Date(a.created_at || a.disposed_at || 0).getTime())
      .slice(0, 100);
    return res.json({ ok: true, history });
  } catch (e) { return handleRouteError(res, e, 'HISTORY_LIST_FAILED'); }
});

app.post('/api/history/by-product', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const org_id = assertOrgMatch(user, req.body?.org_id);
    const sku = String(req.body?.sku || '').trim().toUpperCase();
    if (!sku) return res.status(400).json({ ok: false, error: 'MISSING_SKU' });
    const [prodSnap, expSnap] = await Promise.all([
      db.collection('product_history').where('org_id', '==', org_id).where('sku', '==', sku).orderBy('created_at', 'desc').limit(100).get().catch(() => ({ docs: [] })),
      db.collection('expiry_history').where('org_id', '==', org_id).where('sku', '==', sku).orderBy('disposed_at', 'desc').limit(100).get().catch(() => ({ docs: [] })),
    ]);
    const history = [...prodSnap.docs, ...expSnap.docs]
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => new Date(b.created_at || b.disposed_at || 0).getTime() - new Date(a.created_at || a.disposed_at || 0).getTime());
    return res.json({ ok: true, history });
  } catch (e) { return handleRouteError(res, e, 'HISTORY_BY_PRODUCT_FAILED'); }
});

app.post('/api/history/disposal', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const body = req.body || {};
    const org_id = assertOrgMatch(user, body.org_id);
    const approvedByName = requireApprovalName(body);
    const sku = String(body.sku || '').trim().toUpperCase();
    const qtyExpired = Number(body.qty_expired ?? body.qtyExpired ?? body.quantity ?? 0);
    const unitCost = Number(body.unit_cost ?? body.unitCost ?? 0);
    const totalValue = Number(body.total_value ?? body.totalValue ?? (qtyExpired * unitCost));
    if (!sku) return res.status(400).json({ ok: false, error: 'MISSING_SKU' });
    if (!qtyExpired || qtyExpired <= 0) return res.status(400).json({ ok: false, error: 'INVALID_QTY' });
    const now = new Date().toISOString();
    const prodName = body.productName || body.product_name || body.name || '';
    const record = {
      org_id,
      sku,
      productName: prodName,
      product_name: prodName,
      supplier: body.supplier || '',
      qty_expired: qtyExpired,
      qty_sold: Number(body.qty_sold ?? body.qtySold ?? 0),
      unit_cost: unitCost,
      unit_price: Number(body.unit_price ?? body.unitPrice ?? 0),
      total_value: totalValue,
      action: body.action || 'thrown_away',
      disposed_at: body.disposed_at || now.slice(0, 10),
      created_at: now,
      created_by: user.uid,
      approved_by_name: approvedByName,
      performed_by_name: getPerformerName(user),
      receiver_name: body.receiver_name || '',
      receiver_branch: body.receiver_branch || '',
      clientId: body.clientId || null,
    };
    const invSnap = await db.collection('inventory').where('org_id', '==', org_id).where('sku', '==', sku).get();
    let available = 0; invSnap.forEach(d => { available += Number(d.data().quantity) || 0; });
    if (available < qtyExpired) return res.status(400).json({ ok: false, error: `Insufficient stock to dispose. Available: ${available}, Requested: ${qtyExpired}` });
    const dedupeRef = body.clientId ? db.collection('expiry_history').doc(safeClientDocId(org_id, body.clientId)) : null;
    const result = await db.runTransaction(async (t) => {
      if (dedupeRef) { const d = await t.get(dedupeRef); if (d.exists) return { deduped: true, id: d.id }; }
      const histRef = dedupeRef || db.collection('expiry_history').doc();
      t.set(histRef, { ...record, clientId: body.clientId || null });
      const prodHistRef = db.collection('product_history').doc();
      t.set(prodHistRef, buildHistoryEntry(user, { org_id, action: 'DISPOSED', productName: prodName, sku, quantity: qtyExpired, supplier: body.supplier || '', approved_by_name: approvedByName, created_at: now, disposed_at: body.disposed_at || now, clientId: body.clientId ? `${body.clientId}-prod` : null, details: `Disposed ${qtyExpired} unit(s) of ${prodName} as ${body.action || 'thrown_away'}. Value: ${totalValue}. Approved by: ${approvedByName}.` }));
      let remaining = qtyExpired;
      const branches = Array.isArray(body.branches) && body.branches.length ? body.branches : [{ branch: 'Main Warehouse', quantity: qtyExpired }];
      for (const b of branches) {
        if (remaining <= 0) break;
        const branchName = b.branch || b.name || 'Main Warehouse';
        const take = Math.min(remaining, Number(b.quantity ?? remaining));
        if (take <= 0) continue;
        const invRef = db.collection('inventory').doc(`${org_id}_${sku}_${String(branchName).replace(/\s+/g, '_')}`);
        const invDoc = await t.get(invRef);
        if (invDoc.exists) { const cur = Number(invDoc.data().quantity) || 0; t.update(invRef, { quantity: Math.max(0, cur - take), updated_at: now }); remaining -= take; }
      }
      if (remaining > 0) {
        for (const d of invSnap.docs) {
          if (remaining <= 0) break;
          const cur = Number(d.data().quantity) || 0; const take = Math.min(remaining, cur);
          if (take > 0) { t.update(d.ref, { quantity: cur - take, updated_at: now }); remaining -= take; }
        }
      }
      return { deduped: false, id: histRef.id };
    });
    if (!result.deduped) {
      await notificationService.resolveNotificationsForSku(org_id, sku, {
        types: ['EXPIRED', 'EXPIRING_90D', 'EXPIRING_30D', 'EXPIRING_7D', 'EXPIRING_1D'],
      }).catch(() => {});
      await recordActivity(db, user, {
        orgId: org_id,
        module: 'Inventory',
        action: 'EXPIRY_DISPOSED',
        entityType: 'product',
        entityId: sku,
        entityTitle: prodName || sku,
        summary: `Disposed ${qtyExpired} expired unit(s) of "${prodName || sku}"`,
        visibility: 'org',
      });
    }
    return res.json({ ok: true, success: true, deduped: !!result.deduped, id: result.id });
  } catch (e) { console.error('[Disposal]', e); return handleRouteError(res, e, 'DISPOSAL_FAILED'); }
});

app.post('/api/expiry/list', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const org_id = assertOrgMatch(user, req.body?.org_id);
    const snap = await db.collection('expiry_history').where('org_id', '==', org_id).orderBy('disposed_at', 'desc').limit(200).get().catch(() => ({ docs: [] }));
    const history = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    return res.json({ ok: true, history, items: history });
  } catch (e) { return handleRouteError(res, e, 'EXPIRY_LIST_FAILED'); }
});

// --- Market Shopping Checklist ---
app.post('/api/market/checklist/list', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const org_id = assertOrgMatch(user, req.body?.org_id);
    const snap = await db.collection('market_checklist').where('org_id', '==', org_id).get();
    const items = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    return res.json({ ok: true, success: true, items });
  } catch (e) { return handleRouteError(res, e, 'CHECKLIST_LIST_FAILED'); }
});

app.post('/api/market/checklist/toggle', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const body = req.body || {};
    const org_id = assertOrgMatch(user, body.org_id);
    const itemKey = String(body.itemKey || body.id || '').trim();
    if (!itemKey) return res.status(400).json({ ok: false, error: 'MISSING_ITEM_KEY' });
    const checked = !!body.checked;
    const now = new Date().toISOString();
    const docRef = db.collection('market_checklist').doc(safeClientDocId(org_id, itemKey));
    const dedupeRef = body.clientId ? db.collection('activity_logs').doc(safeClientDocId(org_id, body.clientId)) : null;
    const result = await db.runTransaction(async (t) => {
      if (dedupeRef) {
        const d = await t.get(dedupeRef);
        if (d.exists) return { deduped: true };
      }
      t.set(docRef, {
        org_id,
        itemKey,
        sku: String(body.sku || '').toUpperCase(),
        productName: body.productName || '',
        marketDate: body.marketDate || '',
        checked,
        actualQty: body.actualQty !== undefined ? Number(body.actualQty) : null,
        actualPrice: body.actualPrice !== undefined ? Number(body.actualPrice) : null,
        addedToInventory: !!body.addedToInventory,
        updated_at: now,
        updated_by: user.uid,
        clientId: body.clientId || null,
      }, { merge: true });
      if (dedupeRef) t.set(dedupeRef, { org_id, action: `Market checklist ${checked ? 'checked' : 'unchecked'}: ${itemKey}`, timestamp: now, clientId: body.clientId, uid: user.uid });
      return { deduped: false };
    });
    return res.json({ ok: true, success: true, deduped: !!result.deduped, itemKey, checked });
  } catch (e) { return handleRouteError(res, e, 'CHECKLIST_TOGGLE_FAILED'); }
});

// --- Supply / Receipt ---
app.post('/api/supply/create', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const b = req.body || {};
    const supplier_org_id = assertOrgMatch(user, b.supplier_org_id);
    const approvedByName = requireApprovalName(b);
    if (b.clientId) { const dup = await checkClientId('supplies', supplier_org_id, b.clientId); if (dup) return res.json({ ok: true, success: true, deduped: true, supply: { id: dup.id, ...dup } }); }
    const receiptNo = genReceiptNo();
    const shareCode = genShareCode();
    const now = new Date().toISOString();
    const docData = {
      receiptNo, shareCode,
      supplier_org_id, supplier_name: b.supplier_name || '', supplier_phone: b.supplier_phone || '',
      buyer_org_id: b.buyer_org_id || '', buyer_name: b.buyer_name || '', buyer_phone: b.buyer_phone || '',
      items: b.items || [],
      totalQtySupplied: Number(b.totalQtySupplied || 0),
      totalAmount: Number(b.totalAmount || 0),
      supplied_at: b.supplied_at || now,
      supplied_by: user.uid, supplied_by_name: b.supplied_by_name || '',
      driver: b.driver || '', vehicle: b.vehicle || '', notes: b.notes || '',
      invoicePhoto: b.invoicePhoto || null,
      status: 'Sent',
      approved_by_name: approvedByName,
      clientId: b.clientId || null, created_at: now, updated_at: now,
    };
    const supplyRef = b.clientId ? db.collection('supplies').doc(safeClientDocId(supplier_org_id, b.clientId)) : db.collection('supplies').doc();
    const txOut = await db.runTransaction(async (t) => {
      if (b.clientId) {
        const d = await t.get(supplyRef);
        if (d.exists) return { deduped: true, supply: { id: d.id, ...d.data() } };
      }
      t.set(supplyRef, docData);
      return { deduped: false, supply: { id: supplyRef.id, ...docData } };
    });
    return res.json({ ok: true, success: true, deduped: !!txOut.deduped, supply: txOut.supply });
  } catch (e) { console.error('[Supply create]', e); return handleRouteError(res, e, 'SUPPLY_CREATE_FAILED'); }
});

app.post('/api/supply/get-by-code', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
    if (shareCodeRateLimited(req.ip || 'unknown')) return res.status(429).json({ ok: false, error: 'TOO_MANY_ATTEMPTS' });
    const { shareCode } = req.body || {};
    if (!shareCode) return res.status(400).json({ ok: false, error: 'MISSING_CODE' });
    const snap = await db.collection('supplies').where('shareCode', '==', shareCode).limit(1).get();
    if (snap.empty) return res.status(404).json({ ok: false, error: 'SUPPLY_NOT_FOUND' });
    const d = snap.docs[0];
    return res.json({ ok: true, supply: { id: d.id, ...d.data() } });
  } catch (e) { return handleRouteError(res, e, 'SUPPLY_FETCH_FAILED'); }
});

app.post('/api/supply/receive', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const b = req.body || {};
    const now = new Date().toISOString();
    const receivedItems = b.receivedItems || [];
    if (!b.supplyId) return res.status(400).json({ ok: false, error: 'MISSING_SUPPLY_ID' });
    if (!Array.isArray(receivedItems) || !receivedItems.length) return res.status(400).json({ ok: false, error: 'MISSING_RECEIVED_ITEMS' });
    const approvedByName = requireApprovalName(b);
    const receiverName = String(b.receiver_name || b.receiverName || b.received_by_name || approvedByName || '').trim();
    const receiverBranch = String(b.receiver_branch || b.receiverBranch || 'Main Warehouse').trim();
    const registeredByName = String(b.registered_by_name || b.registeredByName || approvedByName || '').trim();
    for (const it of receivedItems) {
      const r = Number(it.qtyReceived || 0), d = Number(it.qtyDamaged || 0), s = Number(it.qtyShort || 0);
      const supplied = Number(it.qtySupplied ?? it.qty ?? it.quantity ?? 0);
      if (r < 0 || d < 0 || s < 0) return res.status(400).json({ ok: false, error: 'NEGATIVE_QTY' });
      if (supplied > 0 && (r + d + s) !== supplied) return res.status(400).json({ ok: false, error: `QTY_MISMATCH for ${it.sku || it.name || ''}: received+damaged+short (${r + d + s}) must equal supplied (${supplied})` });
    }
    const ref = db.collection('supplies').doc(b.supplyId);
    const dedupeRef = b.clientId ? db.collection('activity_logs').doc(safeClientDocId(user.org_id, b.clientId)) : null;
    const result = await db.runTransaction(async (t) => {
      if (dedupeRef) {
        const d = await t.get(dedupeRef);
        if (d.exists) {
          const curSnap = await t.get(ref);
          return { already: true, existing: curSnap.exists ? curSnap.data() : {} };
        }
      }
      const snap = await t.get(ref);
      if (!snap.exists) throw new Error('SUPPLY_NOT_FOUND');
      const existing = snap.data();
      if (existing.supplier_org_id === user.org_id) throw new Error('SUPPLIER_CANNOT_RECEIVE_OWN_SUPPLY');
      if (existing.buyer_org_id && existing.buyer_org_id !== user.org_id) throw new Error('NOT_INTENDED_BUYER');
      if (existing.status === 'Received' || existing.status === 'Disputed') return { already: true, existing };
      const totalReceived = receivedItems.reduce((s, it) => s + Number(it.qtyReceived || 0), 0);
      const totalDamaged = receivedItems.reduce((s, it) => s + Number(it.qtyDamaged || 0), 0);
      const totalShort = receivedItems.reduce((s, it) => s + Number(it.qtyShort || 0), 0);
      const status = (totalDamaged > 0 || totalShort > 0) ? 'Disputed' : 'Received';
      const update = {
        status, receivedItems, totalReceived, totalDamaged, totalShort,
        received_at: b.received_at || now, received_by: user.uid, received_by_name: receiverName,
        receiver_name: receiverName, receiver_branch: receiverBranch, registered_by_name: registeredByName, approved_by_name: approvedByName,
        receiver_org_id: user.org_id, receiver_org_name: b.receiver_org_name || '',
        receiver_signature: b.receiver_signature || null, receiver_invoice_photo: b.receiver_invoice_photo || null,
        receiver_notes: b.receiver_notes || '', updated_at: now,
      };
      t.update(ref, update);
      for (const it of receivedItems) {
        const qty = Number(it.qtyReceived || 0);
        if (qty <= 0) continue;
        const sku = String(it.sku || `SUP-${Date.now()}`).toUpperCase();
        // FIX: use receiverBranch, not hardcoded Main_Warehouse
        const invRef = db.collection('inventory').doc(`${user.org_id}_${sku}_${String(receiverBranch).replace(/\s+/g, '_')}`);
        const invDoc = await t.get(invRef);
        if (!invDoc.exists) t.set(invRef, { org_id: user.org_id, sku, branch: receiverBranch, quantity: qty, updated_at: now });
        else t.update(invRef, { quantity: (Number(invDoc.data().quantity) || 0) + qty, updated_at: now });
        const histRef = db.collection('product_history').doc();
        t.set(histRef, buildHistoryEntry(user, { org_id: user.org_id, action: 'RECEIVED', productName: it.name || sku, sku, quantity: qty, branch: receiverBranch, supplier: existing.supplier_name || '', receiver_name: receiverName, receiver_branch: receiverBranch, registered_by_name: registeredByName, approved_by_name: approvedByName, created_at: now, clientId: b.clientId ? `${b.clientId}-${sku}` : null, details: `Received ${qty} unit(s) of ${it.name || sku} from supplier ${existing.supplier_name || ''}. Received by: ${receiverName} (${receiverBranch}). Registered by: ${registeredByName}. Approved by: ${approvedByName}.` }));
      }
      if (dedupeRef) t.set(dedupeRef, { org_id: user.org_id, action: `Received Supply ${b.supplyId}`, timestamp: now, clientId: b.clientId, uid: user.uid, approved_by_name: approvedByName });
      return { already: false, update };
    });
    if (result.already) return res.json({ ok: true, success: true, alreadyReceived: true, supply: { id: b.supplyId, ...result.existing } });
    for (const it of receivedItems) {
      const qty = Number(it.qtyReceived || 0); if (qty <= 0) continue;
      const sku = String(it.sku || `SUP-${Date.now()}`).toUpperCase();
      const prodSnap = await db.collection('products').where('org_id', '==', user.org_id).where('sku', '==', sku).limit(1).get();
      // FIX: keep supplier name, not ''
      if (prodSnap.empty) {
        const supplySnap = await ref.get();
        const supplyData = supplySnap.exists ? supplySnap.data() : {};
        await db.collection('products').add({ sku, name: it.name || 'Product', category: 'General', price: Number(it.price) || 0, cost: Number(it.cost) || 0, safety_stock: 10, barcode: it.barcode || generateBarcodeNumber(), expiry_date: it.expiry_date || null, item_size: it.size || null, org_id: user.org_id, created_at: now, updated_at: now, supplier: supplyData.supplier_name || '', receiver_name: receiverName, receiver_branch: receiverBranch, registered_by_name: registeredByName, approved_by_name: approvedByName });
      } else {
        await notificationService.resolveLowStockIfReplenished(user.org_id, sku).catch(() => {});
      }
    }
    const finalSnap = await ref.get();
    return res.json({ ok: true, success: true, supply: { id: finalSnap.id, ...finalSnap.data() } });
  } catch (e) {
    console.error('[Supply receive]', e);
    return handleRouteError(res, e, 'SUPPLY_RECEIVE_FAILED');
  }
});

app.post('/api/supply/list', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const org_id = assertOrgMatch(user, req.body?.org_id);
    const [asSupplier, asBuyer] = await Promise.all([
      db.collection('supplies').where('supplier_org_id', '==', org_id).orderBy('created_at', 'desc').limit(100).get().catch(() => ({ docs: [] })),
      db.collection('supplies').where('receiver_org_id', '==', org_id).orderBy('created_at', 'desc').limit(100).get().catch(() => ({ docs: [] })),
    ]);
    const map = new Map();
    [...asSupplier.docs, ...asBuyer.docs].forEach(d => map.set(d.id, { id: d.id, ...d.data() }));
    return res.json({ ok: true, supplies: Array.from(map.values()) });
  } catch (e) { return handleRouteError(res, e, 'SUPPLY_LIST_FAILED'); }
});

app.post('/api/receipt/get', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const { supplyId } = req.body || {};
    if (!supplyId) return res.status(400).json({ ok: false, error: 'MISSING_SUPPLY_ID' });
    const snap = await db.collection('supplies').doc(supplyId).get();
    if (!snap.exists) return res.status(404).json({ ok: false, error: 'RECEIPT_NOT_FOUND' });
    const data = snap.data();
    if (data.supplier_org_id !== user.org_id && data.receiver_org_id !== user.org_id && data.buyer_org_id !== user.org_id) {
      return res.status(403).json({ ok: false, error: 'NOT_YOUR_RECEIPT' });
    }
    return res.json({ ok: true, receipt: { id: snap.id, ...data } });
  } catch (e) { return handleRouteError(res, e, 'RECEIPT_FAILED'); }
});

// --- Voice ---

const GROQ_TRANSCRIPTION_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const GROQ_TRANSCRIPTION_MODEL = 'whisper-large-v3';
const VOICE_MIN_BYTES = 1000;
const VOICE_FILE_NAME = 'voice.m4a';
const VOICE_MIME_TYPE = 'audio/m4a';

async function transcribeWithGroq({ apiKey, audioBuffer }) {
  const formData = new FormData();
  formData.append(
    'file',
    new Blob([audioBuffer], { type: VOICE_MIME_TYPE }),
    VOICE_FILE_NAME
  );
  formData.append('model', GROQ_TRANSCRIPTION_MODEL);
  formData.append('language', 'en');

  const response = await fetch(GROQ_TRANSCRIPTION_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
    body: formData,
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data?.error?.message || 'TRANSCRIBE_FAILED');
  }

  return String(data.text || '').trim();
}

app.post('/api/voice/transcribe', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const { audioBase64 } = req.body || {};

    if (!audioBase64) {
      return res.status(400).json({ ok: false, error: 'MISSING_AUDIO' });
    }

    const groqApiKey = process.env.GROQ_API_KEY || '';
    if (!groqApiKey) {
      return res.status(500).json({ ok: false, error: 'VOICE_NOT_CONFIGURED' });
    }

    const audioBuffer = Buffer.from(audioBase64, 'base64');

    if (audioBuffer.length === 0) {
      return res.status(400).json({ ok: false, error: 'EMPTY_AUDIO' });
    }

    if (audioBuffer.length < VOICE_MIN_BYTES) {
      return res.status(400).json({ ok: false, error: 'AUDIO_TOO_SHORT' });
    }

    const text = await transcribeWithGroq({
      apiKey: groqApiKey,
      audioBuffer,
    });

    if (!text) {
      return res.status(400).json({ ok: false, error: 'EMPTY_TRANSCRIPTION' });
    }

    return res.json({
      ok: true,
      text,
      transcription: text,
      org_id: user.org_id,
    });
  } catch (error) {
    console.error('[Voice]', error);
    return handleRouteError(res, error, 'VOICE_TRANSCRIBE_FAILED');
  }
});

// --- Automated Notifications ---
app.post('/api/notifications/register-token', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const body = req.body || {};
    const org_id = assertOrgMatch(user, body.org_id);
    const token = String(body.token || '').trim();
    const platform = String(body.platform || 'unknown').trim().slice(0, 32);
    if (!isValidExpoPushToken(token)) {
      return res.status(400).json({ ok: false, success: false, error: 'INVALID_EXPO_PUSH_TOKEN' });
    }
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex').slice(0, 20);
    const docId = `${user.uid}_${tokenHash}`;
    const now = new Date().toISOString();
    await db.collection('push_tokens').doc(docId).set({
      uid: user.uid,
      org_id,
      token,
      platform,
      updated_at: now,
    }, { merge: true });
    return res.json({ ok: true, success: true, id: docId });
  } catch (e) {
    return handleRouteError(res, e, 'REGISTER_TOKEN_FAILED');
  }
});

app.post('/api/notifications/list', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const body = req.body || {};
    const org_id = assertOrgMatch(user, body.org_id);
    const filterType = body.type ? String(body.type).trim().toUpperCase() : null;
    const filterStatus = body.status ? String(body.status).trim().toUpperCase() : null;
    const limitNum = Math.min(Math.max(Number(body.limit) || 100, 1), 200);

    const snap = await db.collection('notifications').where('org_id', '==', org_id).get();
    const roleLower = String(user.role || '').toLowerCase();
    const assignedBranch = String(user?.profile?.assigned_branch || user?.profile?.branch || '').trim().toLowerCase();

    const items = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((n) => {
        if (roleLower === 'staff' && assignedBranch && n.branch) {
          if (String(n.branch).trim().toLowerCase() !== assignedBranch) return false;
        }
        if (filterType && filterType !== 'ALL') {
          if (filterType === 'EXPIRING') {
            if (!String(n.type || '').startsWith('EXPIRING_')) return false;
          } else if (n.type !== filterType) {
            return false;
          }
        }
        if (filterStatus && filterStatus !== 'ALL' && n.status !== filterStatus) return false;
        return true;
      })
      .sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime())
      .slice(0, limitNum);

    return res.json({ ok: true, success: true, notifications: items });
  } catch (e) {
    return handleRouteError(res, e, 'NOTIFICATIONS_LIST_FAILED');
  }
});

app.post('/api/notifications/mark-read', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const body = req.body || {};
    const org_id = assertOrgMatch(user, body.org_id);
    const now = new Date().toISOString();

    if (body.markAll) {
      const snap = await db.collection('notifications').where('org_id', '==', org_id).get();
      const batch = db.batch();
      let updated = 0;
      snap.forEach((d) => {
        if (!d.data()?.read) {
          batch.update(d.ref, { read: true, read_at: now, read_by: user.uid });
          updated++;
        }
      });
      if (updated > 0) await batch.commit();
      return res.json({ ok: true, success: true, updated });
    }

    const notificationId = String(body.notificationId || body.id || '').trim();
    if (!notificationId) return res.status(400).json({ ok: false, success: false, error: 'MISSING_NOTIFICATION_ID' });
    const ref = db.collection('notifications').doc(notificationId);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ ok: false, success: false, error: 'NOTIFICATION_NOT_FOUND' });
    if (String(snap.data()?.org_id || '').toUpperCase() !== org_id.toUpperCase()) {
      return res.status(403).json({ ok: false, success: false, error: 'WRONG_ORG' });
    }
    await ref.update({ read: true, read_at: now, read_by: user.uid });
    return res.json({ ok: true, success: true, id: notificationId });
  } catch (e) {
    return handleRouteError(res, e, 'MARK_READ_FAILED');
  }
});

app.post('/api/notifications/preferences/get', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const org_id = assertOrgMatch(user, req.body?.org_id);
    const preferences = await notificationService.getUserPreferences(user.uid, org_id);
    let emailVerified = false;
    try {
      const authRecord = await admin.auth().getUser(user.uid);
      emailVerified = authRecord?.emailVerified === true;
    } catch {}
    const rawPhone = user?.profile?.phone || user?.profile?.phone_number || user?.profile?.phoneNumber || user?.profile?.whatsapp || '';
    const normalizedPhone = normalizeE164Phone(rawPhone);
    return res.json({
      ok: true,
      success: true,
      preferences,
      meta: {
        email: user.email || user?.profile?.email || '',
        emailVerified,
        phone: normalizedPhone || rawPhone || '',
        phoneValidE164: !!normalizedPhone,
        providers: notificationService.getProviderConfigStatus(),
      },
    });
  } catch (e) {
    return handleRouteError(res, e, 'GET_PREFERENCES_FAILED');
  }
});

app.post('/api/notifications/preferences/save', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const body = req.body || {};
    const org_id = assertOrgMatch(user, body.org_id);
    const current = await notificationService.getUserPreferences(user.uid, org_id);

    let normalizedPhone = null;
    if (body.phone !== undefined && String(body.phone).trim() !== '') {
      normalizedPhone = normalizeE164Phone(body.phone);
      if (!normalizedPhone) {
        return res.status(400).json({ ok: false, success: false, error: 'INVALID_PHONE_E164' });
      }
      await db.collection('users').doc(user.uid).set({
        phone: normalizedPhone,
        phone_number: normalizedPhone,
        phoneNumber: normalizedPhone,
        whatsapp: normalizedPhone,
        updated_at: new Date().toISOString(),
      }, { merge: true });
    } else {
      normalizedPhone = normalizeE164Phone(user?.profile?.phone || user?.profile?.phone_number || user?.profile?.phoneNumber || user?.profile?.whatsapp || '');
    }

    const smsOptIn = body.sms_opt_in !== undefined ? !!body.sms_opt_in : !!current.sms_opt_in;
    const whatsappOptIn = body.whatsapp_opt_in !== undefined ? !!body.whatsapp_opt_in : !!current.whatsapp_opt_in;
    const wantSms = body.sms !== undefined ? !!body.sms : !!current.sms;
    const wantWhatsapp = body.whatsapp !== undefined ? !!body.whatsapp : !!current.whatsapp;
    const providers = notificationService.getProviderConfigStatus();

    if (wantSms && !providers.sms.configured) {
      return res.status(400).json({ ok: false, success: false, error: 'SMS_PROVIDER_MISSING' });
    }
    if (wantWhatsapp && !providers.whatsapp.configured) {
      return res.status(400).json({ ok: false, success: false, error: 'WHATSAPP_PROVIDER_MISSING' });
    }
    if ((wantSms && !smsOptIn) || (wantWhatsapp && !whatsappOptIn)) {
      return res.status(400).json({ ok: false, success: false, error: 'PHONE_OPT_IN_REQUIRED' });
    }
    if ((wantSms || wantWhatsapp) && !normalizedPhone) {
      return res.status(400).json({ ok: false, success: false, error: 'VALID_PHONE_REQUIRED' });
    }

    const now = new Date().toISOString();
    const updated = {
      uid: user.uid,
      org_id,
      email: body.email !== undefined ? !!body.email : current.email !== false,
      sms: wantSms && smsOptIn,
      whatsapp: wantWhatsapp && whatsappOptIn,
      push: body.push !== undefined ? !!body.push : current.push !== false,
      sms_opt_in: smsOptIn,
      whatsapp_opt_in: whatsappOptIn,
      low_stock: body.low_stock !== undefined ? !!body.low_stock : current.low_stock !== false,
      expired: body.expired !== undefined ? !!body.expired : current.expired !== false,
      expiring: body.expiring !== undefined ? !!body.expiring : current.expiring !== false,
      updated_at: now,
    };
    await db.collection('notification_preferences').doc(user.uid).set(updated, { merge: true });
    return res.json({ ok: true, success: true, preferences: updated, phone: normalizedPhone || '' });
  } catch (e) {
    return handleRouteError(res, e, 'SAVE_PREFERENCES_FAILED');
  }
});

app.post('/api/notifications/test', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const body = req.body || {};
    assertOrgMatch(user, body.org_id);
    const result = await notificationService.sendTestToUser(user, body.channel || null);
    if (!result.configured) {
      return res.status(503).json({
        ok: false,
        success: false,
        configured: false,
        missing: result.missing,
        results: result.results || [],
        error: 'PROVIDERS_NOT_CONFIGURED',
      });
    }
    if (!result.ok) {
      return res.status(502).json({
        ok: false,
        success: false,
        configured: true,
        missing: result.missing,
        results: result.results || [],
        error: 'TEST_DELIVERY_FAILED',
      });
    }
    return res.json({
      ok: true,
      success: true,
      configured: true,
      missing: result.missing,
      results: result.results,
    });
  } catch (e) {
    return handleRouteError(res, e, 'TEST_NOTIFICATION_FAILED');
  }
});

async function handleCronCheck(req, res) {
  try {
    if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
    if (!process.env.CRON_SECRET) {
      return res.status(500).json({ ok: false, error: 'CRON_SECRET_NOT_CONFIGURED' });
    }
    if (!notificationService.verifyCronSecret(req)) {
      return res.status(401).json({ ok: false, error: 'UNAUTHORIZED_CRON' });
    }
    const orgId = req.body?.org_id || req.query?.org_id || null;
    const summary = await notificationService.runNotificationCheck({ org_id: orgId });
    return res.json({ ok: true, success: true, ...summary });
  } catch (e) {
    console.error('[Cron notifications]', e);
    return handleRouteError(res, e, 'CRON_CHECK_FAILED');
  }
}

app.get('/api/cron/check-notifications', handleCronCheck);
app.post('/api/cron/check-notifications', handleCronCheck);
app.post('/api/notifications/run-check', handleCronCheck);

app.get('/api/webhooks/whatsapp', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  const expectedToken = process.env.WHATSAPP_VERIFY_TOKEN || '';
  if (!expectedToken) {
    return res.status(500).json({ ok: false, error: 'WEBHOOK_VERIFY_TOKEN_NOT_CONFIGURED' });
  }
  if (mode === 'subscribe' && token === expectedToken) {
    return res.status(200).send(String(challenge || ''));
  }
  return res.status(403).json({ ok: false, error: 'INVALID_VERIFY_TOKEN' });
});

app.post('/api/webhooks/whatsapp', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
    const sigCheck = notificationService.verifyWhatsAppWebhookSignature(req);
    if (!sigCheck.ok) {
      const code = sigCheck.code === 'WEBHOOK_NOT_CONFIGURED' ? 500 : 401;
      return res.status(code).json({ ok: false, error: sigCheck.code });
    }
    const result = await notificationService.processWhatsAppWebhookPayload(req.body || {});
    return res.json({ ok: true, ...result });
  } catch (e) {
    console.error('[WhatsApp webhook]', e);
    return res.status(500).json({ ok: false, error: e?.message || 'WEBHOOK_FAILED' });
  }
});

// --- User-to-User File Sharing ---
app.post('/api/share/recipients/search', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const body = req.body || {};
    assertOrgMatch(user, body.org_id);
    const q = String(body.query || '').trim().toLowerCase();
    if (!q || q.length < 2) {
      return res.json({ ok: true, users: [] });
    }
    const qPhone = normalizeE164Phone(q);
    const snap = await db.collection('users').get();
    const matches = [];
    const seenKeys = new Set();
    snap.forEach((d) => {
      const u = d.data() || {};
      const uid = String(u.uid || d.id || '').trim();
      const email = String(u.email || '').trim().toLowerCase();
      const orgId = String(u.org_id || '').toLowerCase();
      const orgName = String(u.org_name || '').toLowerCase();
      const name = String(u.fullName || u.name || '').toLowerCase();
      const rawPhone = String(u.phone || u.phone_number || u.whatsapp || '');
      const uPhone = normalizeE164Phone(rawPhone) || '';
      const hit =
        email.includes(q) ||
        orgId.includes(q) ||
        orgName.includes(q) ||
        name.includes(q) ||
        rawPhone.toLowerCase().includes(q) ||
        (qPhone && uPhone === qPhone);
      if (hit) {
        const dedupeTokens = [
          uid ? `uid:${uid}` : '',
          email ? `email:${email}` : '',
          uPhone ? `phone:${uPhone}` : '',
        ].filter(Boolean);
        if (dedupeTokens.some((k) => seenKeys.has(k))) return;
        dedupeTokens.forEach((k) => seenKeys.add(k));
        matches.push({
          uid,
          name: u.fullName || u.name || email || 'SmartStock User',
          email: u.email || '',
          phone: uPhone || rawPhone || '',
          org_id: String(u.org_id || '').toUpperCase(),
          org_name: u.org_name || '',
          role: u.role || 'Staff',
        });
      }
    });
    return res.json({ ok: true, users: matches.slice(0, 20) });
  } catch (e) {
    return handleRouteError(res, e, 'RECIPIENT_SEARCH_FAILED');
  }
});

app.post(
  '/api/share/send',
  express.raw({ type: 'multipart/form-data', limit: '15mb' }),
  async (req, res) => {
    try {
      const user = await verifyUser(req);
      let body = {};
      if (Buffer.isBuffer(req.body)) {
        const parsed = parseMultipartFormData(req.body, req.headers['content-type']);
        if (!parsed) {
          return res.status(400).json({ ok: false, success: false, error: 'INVALID_MULTIPART_PAYLOAD' });
        }
        body = { ...parsed.fields };
        if (parsed.file) {
          body.file_buffer = parsed.file.buffer;
          body.file_name = body.file_name || parsed.file.fileName;
          body.file_type = body.file_type || parsed.file.mimeType;
          body.file_size = body.file_size || parsed.file.buffer.length;
        }
        if (body.amount !== undefined && body.amount !== '') {
          body.amount = Number(body.amount);
        }
      } else {
        body = req.body || {};
      }
      assertOrgMatch(user, body.org_id);
      const result = await fileShareService.sendShare({ user, body });
      return res.json({ ok: true, success: true, ...result });
    } catch (e) {
      if (e?.statusCode) {
        return res.status(e.statusCode).json({
          ok: false,
          success: false,
          error: e.message,
          ...(e.missing ? { missing: e.missing } : {}),
          ...(e.deliveryStatus ? { deliveryStatus: e.deliveryStatus } : {}),
        });
      }
      return handleRouteError(res, e, 'SHARE_SEND_FAILED');
    }
  }
);

async function handleShareInbox(req, res) {
  try {
    const user = await verifyUser(req);
    if (req.body?.org_id) assertOrgMatch(user, req.body.org_id);
    const inbox = await fileShareService.listInbox(user);
    return res.json({ ok: true, success: true, ...inbox });
  } catch (e) {
    return handleRouteError(res, e, 'SHARE_INBOX_FAILED');
  }
}
app.get('/api/share/inbox', handleShareInbox);
app.post('/api/share/inbox', handleShareInbox);

app.post('/api/share/revoke', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const body = req.body || {};
    assertOrgMatch(user, body.org_id);
    const result = await fileShareService.revokeShare({
      user,
      shareId: body.shareId || body.id,
    });
    return res.json({ ok: true, success: true, ...result });
  } catch (e) {
    if (e?.statusCode) {
      return res.status(e.statusCode).json({ ok: false, success: false, error: e.message });
    }
    return handleRouteError(res, e, 'SHARE_REVOKE_FAILED');
  }
});

app.post('/api/share/mark-viewed', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
    const body = req.body || {};
    let user = null;
    if (req.headers.authorization) {
      user = await verifyUser(req);
      if (body.org_id) assertOrgMatch(user, body.org_id);
    }
    const result = await fileShareService.markViewedOrDownloaded({
      user,
      shareId: body.shareId || body.id,
      shareToken: body.shareToken || body.token,
      action: body.action || 'VIEWED',
      includeSignedUrl: !!body.includeSignedUrl,
      clientIp: req.ip || 'unknown',
    });
    return res.json({ ok: true, success: true, ...result });
  } catch (e) {
    if (e?.statusCode) {
      return res.status(e.statusCode).json({ ok: false, success: false, error: e.message });
    }
    return handleRouteError(res, e, 'SHARE_MARK_VIEWED_FAILED');
  }
});

const SMART_ID_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const resolveRateLimits = new Map();

function generateRandomSmartId() {
  const bytes = crypto.randomBytes(6);
  let out = 'SS-';
  for (let i = 0; i < 6; i++) {
    out += SMART_ID_ALPHABET[bytes[i] % SMART_ID_ALPHABET.length];
  }
  return out;
}

function isResolveRateLimited(key, limitPerMinute = 20) {
  const now = Date.now();
  const oneMinAgo = now - 60 * 1000;
  const list = (resolveRateLimits.get(key) || []).filter((ts) => ts > oneMinAgo);
  if (list.length >= limitPerMinute) {
    resolveRateLimits.set(key, list);
    return true;
  }
  list.push(now);
  resolveRateLimits.set(key, list);
  return false;
}

app.post('/api/share/smart-id', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
    const user = await verifyUser(req);
    const org_id = String(user.org_id || '').trim().toUpperCase();
    if (!org_id) return res.status(403).json({ ok: false, error: 'NO_ORG' });

    const settingsRef = db.collection('company_settings').doc(org_id);
    const settingsSnap = await settingsRef.get();
    const existing = settingsSnap.exists ? (settingsSnap.data() || {}) : {};
    if (existing.smart_id && /^SS-[2-9A-HJ-NP-Z]{6}$/.test(String(existing.smart_id))) {
      return res.json({
        ok: true,
        smart_id: existing.smart_id,
        org_id,
        companyName: existing.companyName || user?.profile?.org_name || org_id,
      });
    }

    let smartId = '';
    for (let attempt = 0; attempt < 10; attempt++) {
      const candidate = generateRandomSmartId();
      const dupSnap = await db.collection('company_settings').where('smart_id', '==', candidate).limit(1).get();
      if (dupSnap.empty) {
        smartId = candidate;
        break;
      }
    }
    if (!smartId) {
      return res.status(500).json({ ok: false, error: 'SMART_ID_GENERATION_FAILED' });
    }

    const now = new Date().toISOString();
    const companyName = existing.companyName || user?.profile?.org_name || org_id;
    await settingsRef.set({ org_id, companyName, smart_id: smartId, updated_at: now }, { merge: true });

    const role = String(user?.profile?.role || '').toLowerCase();
    if (role === 'owner' || role === 'admin') {
      await db.collection('users').doc(user.uid).set({ smart_id: smartId, updated_at: now }, { merge: true });
    }

    return res.json({ ok: true, smart_id: smartId, org_id, companyName });
  } catch (e) {
    return handleRouteError(res, e, 'SMART_ID_FAILED');
  }
});

app.get('/api/share/resolve/:smartId', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
    const user = await verifyUser(req);
    if (isResolveRateLimited(user.uid || req.ip || 'unknown', 20)) {
      return res.status(429).json({ ok: false, error: 'RATE_LIMITED' });
    }
    const smartId = String(req.params.smartId || '').trim().toUpperCase();
    if (!/^SS-[2-9A-HJ-NP-Z]{6}$/.test(smartId)) {
      return res.status(400).json({ ok: false, error: 'INVALID_SMART_ID' });
    }
    const snap = await db.collection('company_settings').where('smart_id', '==', smartId).limit(1).get();
    if (snap.empty) {
      return res.status(404).json({ ok: false, error: 'SMART_ID_NOT_FOUND' });
    }
    const data = snap.docs[0].data() || {};
    return res.json({
      ok: true,
      org_id: String(data.org_id || snap.docs[0].id).toUpperCase(),
      companyName: data.companyName || data.org_id || 'SmartStock Business',
      smart_id: data.smart_id,
    });
  } catch (e) {
    return handleRouteError(res, e, 'RESOLVE_SMART_ID_FAILED');
  }
});

app.post('/api/share/respond', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const body = req.body || {};
    assertOrgMatch(user, body.org_id);
    const result = await fileShareService.respondToShare({
      user,
      shareId: body.shareId || body.id,
      action: body.action,
      approvedByName: body.approvedByName || body.byName,
    });
    return res.json({ ok: true, success: true, ...result });
  } catch (e) {
    if (e?.statusCode) {
      return res.status(e.statusCode).json({ ok: false, success: false, error: e.message });
    }
    return handleRouteError(res, e, 'SHARE_RESPOND_FAILED');
  }
});

app.get('/api/share/:token', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
    const out = await fileShareService.getPublicShareByToken(req.params.token, req.ip || 'unknown');
    return res.status(out.status).json(out.body);
  } catch (e) {
    console.error('[Share public]', e);
    return res.status(500).json({ ok: false, error: e?.message || 'SHARE_PUBLIC_FAILED' });
  }
});

app.use('/api', (req, res) => {
  return res.status(404).json({
    ok: false,
    success: false,
    code: 'ROUTE_NOT_FOUND',
    error: 'ROUTE_NOT_FOUND',
    message: `Route not found: ${req.method} ${req.originalUrl || req.url}`,
  });
});

app.use((err, req, res, _next) => {
  console.error('[Server Error]', err);
  const status = Number(err?.status || err?.statusCode) || 500;
  const code = String(err?.code || 'INTERNAL_SERVER_ERROR');
  const message = String(err?.message || 'Internal server error.');
  return res.status(status).json({
    ok: false,
    success: false,
    code,
    error: message,
    message,
  });
});

app._fileShareService = fileShareService;
app._notificationService = notificationService;
app._helpers = { verifyUser, assertOrgMatch, assertBranchAccess, checkClientId, needsWebSearch, formatSpeechReply, trimAgentHistory, buildSearchQuery, ean13CheckDigit, handleRouteError, safeClientDocId, getApprovalName, requireApprovalName, buildHistoryEntry, getPerformerName };

const PORT = process.env.PORT || 3000;
if (require.main === module && process.env.VERCEL !== '1') {
  app.listen(PORT, () => console.log(`SmartStock on :${PORT}`));
}
module.exports = app;