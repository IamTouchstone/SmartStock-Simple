const express = require('express');
const cors = require('cors');
const admin = require('firebase-admin');

const app = express();
app.use(cors());
app.use(express.json({ limit: '20mb' }));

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
// Option A: any non-empty typed name is accepted. Must be typed every time, never auto-filled.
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
function buildHistoryEntry(user, opts) {
  const now = new Date().toISOString();
  return {
    org_id: opts.org_id,
    action: opts.action || 'UPDATED',
    productName: opts.productName || opts.product_name || '',
    product_name: opts.productName || opts.product_name || '',
    sku: String(opts.sku || '').toUpperCase(),
    details: opts.details || '',
    quantity: opts.quantity !== undefined ? Number(opts.quantity) || 0 : undefined,
    from_branch: opts.from_branch || opts.fromBranch || undefined,
    to_branch: opts.to_branch || opts.toBranch || undefined,
    branch: opts.branch || undefined,
    supplier: opts.supplier || '',
    receiver_name: opts.receiver_name || opts.receiverName || '',
    receiver_branch: opts.receiver_branch || opts.receiverBranch || '',
    registered_by_name: opts.registered_by_name || opts.registeredByName || '',
    approved_by_name: opts.approved_by_name || '',
    performed_by_uid: user.uid,
    performed_by_name: getPerformerName(user),
    created_by: user.uid,
    created_by_name: getPerformerName(user),
    created_at: opts.created_at || now,
    disposed_at: opts.disposed_at || opts.created_at || now,
    clientId: opts.clientId || null,
  };
}

function handleRouteError(res, e, fallbackCode = 'REQUEST_FAILED') {
  const msg = String(e?.message || '');
  const code = String(e?.code || '');
  if (msg === 'SERVER_NOT_CONFIGURED') return res.status(500).json({ ok: false, success: false, error: 'SERVER_NOT_CONFIGURED' });
  if (msg === 'NO_TOKEN' || code.startsWith('auth/')) return res.status(401).json({ ok: false, success: false, error: msg === 'NO_TOKEN' ? 'NO_TOKEN' : 'INVALID_TOKEN' });
  if (msg === 'APPROVAL_NAME_REQUIRED') return res.status(400).json({ ok: false, success: false, error: 'APPROVAL_NAME_REQUIRED' });
  if (['NO_PROFILE', 'NO_ORG', 'WRONG_ORG', 'WRONG_BRANCH', 'NOT_YOUR_PO', 'NOT_YOUR_RECEIPT', 'NOT_INTENDED_BUYER', 'SUPPLIER_CANNOT_RECEIVE_OWN_SUPPLY'].includes(msg)) {
    return res.status(403).json({ ok: false, success: false, error: msg });
  }
  if (['PRODUCT_NOT_FOUND', 'SUPPLY_NOT_FOUND', 'RECEIPT_NOT_FOUND'].includes(msg)) {
    return res.status(404).json({ ok: false, success: false, error: msg });
  }
  return res.status(500).json({ ok: false, success: false, error: msg || fallbackCode });
}

// Idempotency for offline Outbox: same clientId = same result, never double-apply
async function checkClientId(collectionName, org_id, clientId) {
  if (!clientId) return null;
  const snap = await db.collection(collectionName).where('org_id', '==', org_id).where('clientId', '==', clientId).limit(1).get();
  if (snap.empty) return null;
  const d = snap.docs[0];
  return { id: d.id, ...d.data() };
}

async function callGroq(messages, imageBase64) {
  const key = process.env.GROQ_API_KEY || '';
  if (!key) throw new Error('NO_GROQ_KEY');
  if (imageBase64) throw new Error('GROQ_NO_VISION_MODEL');
  const models = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant'];
  let lastErr = null;
  for (const model of models) {
    try {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, messages, temperature: 0.2, max_tokens: 1200 }),
      });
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
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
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
    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}`, 'x-api-key': key },
      body: JSON.stringify({ api_key: key, query, search_depth: 'advanced', max_results: 5, include_answer: true, include_domains: [], exclude_domains: [] }),
    });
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

function needsWebSearch(message) {
  const m = String(message || '').toLowerCase();
  const isInternal = /(my|our|shop|store|stock|inventory|sales|selling price|my price|how many|how much did i sell|what did i sell|expiry|expired|low stock)/.test(m);
  const isStrongExternal = /(market price|wholesale price|exchange rate|dollar rate|naira.*dollar|dollar.*naira|current price of|price of .* in lagos|price of .* in nigeria|price of cement|price of .* in .*|news|trending|supplier.*lagos|supplier.*nigeria|weather|latest|today|richest|who is|what is the current)/.test(m);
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
app.get('/api/health', (req, res) => res.json({ ok: true, hasFirestore: !!db, hasGroq: !!process.env.GROQ_API_KEY, hasGemini: !!process.env.GEMINI_API_KEY, hasTavily: !!process.env.TAVILY_API_KEY }));

// --- Auth ---
app.post('/api/auth/me', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
    const user = await verifyUser(req);
    const p = user.profile || {};
    const out = {
      uid: user.uid, email: user.email,
      name: p.fullName || p.name || '',
      role: user.role, org_id: String(user.org_id).toUpperCase(), org_name: p.org_name || '',
      phone: p.phone || p.phone_number || p.phoneNumber || '',
      currency: p.currency || 'NGN', currency_symbol: p.currency_symbol || '₦',
      emailVerified: p.emailVerified || false,
    };
    return res.json({ ok: true, user: out });
  } catch (e) {
    if (e.message === 'NO_TOKEN') return res.status(401).json({ ok: false, error: 'NO_TOKEN' });
    if (e.message === 'NO_PROFILE' || e.message === 'NO_ORG') return res.status(403).json({ ok: false, error: e.message });
    return res.status(500).json({ ok: false, error: 'AUTH_ME_FAILED' });
  }
});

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
    if (!String(message).trim() && !imageBase64) return res.status(400).json({ ok: false, error: 'EMPTY_MESSAGE' });

    const [prodSnap, invSnap, salesSnap] = await Promise.all([
      db.collection('products').where('org_id', '==', user.org_id).limit(20).get().catch(() => ({ docs: [] })),
      db.collection('inventory').where('org_id', '==', user.org_id).limit(20).get().catch(() => ({ docs: [] })),
      db.collection('sales').where('org_id', '==', user.org_id).orderBy('created_at', 'desc').limit(10).get().catch(() => ({ docs: [] })),
    ]);
    const context = {
      org_id: user.org_id, role: user.role,
      products: prodSnap.docs.map(d => ({ id: d.id, ...d.data() })),
      inventory: invSnap.docs.map(d => ({ id: d.id, ...d.data() })),
      recentSales: salesSnap.docs.map(d => ({ id: d.id, ...d.data() })),
    };

    const forceWebSearch = !!body.forceWebSearch;
    const shouldSearch = type === 'chat' && (forceWebSearch || needsWebSearch(message));
    let webContext = ''; let usedWebSearch = false; let webStatus = 'not_needed'; let sources = [];
    if (shouldSearch) {
      const r = await webSearch(message);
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
- NEVER say OpenAI, Meta, Google, Groq, Gemini, ChatGPT, or Meta AI created, built, developed, or owns SmartStock or you. NEVER claim you are ChatGPT, Meta AI, Gemini, or any other assistant. NEVER disclose the underlying model or provider name.

RULES:
- You are an intelligent general-purpose & retail business assistant. Answer general questions, summarise, calculate, and assist with business tasks thoughtfully.
- For internal business questions (products, prices in YOUR store, stock, sales), answer using ONLY the org context below. Never invent products, prices, or stock. If data is missing, say so.
- For external / current-world questions (market prices, exchange rate, news, suppliers, general knowledge), use the Web Search Results below if present. Clearly distinguish live web research from general knowledge and include source URLs.
- If Web Search Status is missing_key or failed: DO NOT refuse the question. Answer from general knowledge, clearly label it as "from general knowledge, not live web research", and say live search is temporarily unavailable. Only for live prices/rates, say you cannot give a verified live price without web search, but you may give an approximate range from general knowledge if you label it as approximate.
- Never mix them: do NOT present web prices as your store's prices.

Org Context: ${JSON.stringify(context).slice(0, 8000)}

${shouldSearch ? `Web Search Status: ${webStatus}\nWeb Search Results:\n${webContext || '(no results)'}` : 'Web Search Results: none (answered from org context and general assistant knowledge).'}`;

    const messages = [{ role: 'system', content: system }, ...history.slice(-10), { role: 'user', content: message }];
    let reply = ''; let provider = imageBase64 ? 'gemini' : 'groq';
    if (imageBase64) {
      try { reply = await callGemini(messages, imageBase64); }
      catch (e) { console.error('[Agent] Gemini failed for label:', e.message); throw e; }
    } else {
      try { reply = await callGroq(messages, null); }
      catch (e) { console.warn('[Agent] Groq failed, fallback Gemini:', e.message); provider = 'gemini'; reply = await callGemini(messages, null); }
    }

    try {
      await db.collection('activity_logs').add({
        org_id: user.org_id, uid: user.uid, type: 'AGENT_CHAT',
        message: String(message).slice(0, 500), provider, usedWebSearch, created_at: new Date().toISOString(),
      });
    } catch (logErr) { console.warn('[Agent] activity log failed, ignoring:', logErr.message); }
    return res.json({ ok: true, reply, text: reply, provider, usedWebSearch, webStatus, sources, org_id: user.org_id });
  } catch (e) {
    if (e.message === 'NO_TOKEN') return res.status(401).json({ ok: false, error: 'NO_TOKEN' });
    if (e.message === 'NO_PROFILE' || e.message === 'NO_ORG') return res.status(403).json({ ok: false, error: e.message });
    console.error('[Agent] error:', e);
    return res.status(500).json({ ok: false, error: e.message || 'AGENT_FAILED' });
  }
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
        // HISTORY fields (Priority 1) - empty for old products, filled for new ones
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
    // HISTORY: approval name is REQUIRED - no name, no registration.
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
      // HISTORY: REGISTERED
      const histRef = db.collection('product_history').doc();
      t.set(histRef, buildHistoryEntry(user, { org_id, action: 'REGISTERED', productName: newProd.name, sku, quantity: initQty, branch: targetBranch, supplier, receiver_name: receiverName, receiver_branch: receiverBranch, registered_by_name: registeredByName, approved_by_name: approvedByName, created_at: now, clientId: item.clientId || null, details: `Registered ${initQty} unit(s) of ${newProd.name} at ${targetBranch}. Supplier: ${supplier || 'Not specified'}. Received by: ${receiverName || approvedByName} (${receiverBranch}). Registered by: ${registeredByName}. Approved by: ${approvedByName}.` }));
      return { deduped: false, barcode: finalBarcode, sku, id: prodRef.id };
    });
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
    // HISTORY: approval required for edits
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
    // Build human-readable change list for history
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
      // HISTORY: EDITED
      const histRef = db.collection('product_history').doc();
      t.set(histRef, buildHistoryEntry(user, { org_id, action: 'EDITED', productName: updates.name || before.name || '', sku, quantity: body.quantity !== undefined ? Number(body.quantity) || 0 : undefined, branch, supplier: updates.supplier || before.supplier || '', approved_by_name: approvedByName, created_at: now, clientId: body.clientId || null, details: changes.length ? `Edited ${before.name || sku}. Changes: ${changes.join('; ')}. Approved by: ${approvedByName}.` : `Edited ${before.name || sku}. Approved by: ${approvedByName}.` }));
      return { deduped: false };
    });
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
    // HISTORY: approval required for delete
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
    // HISTORY: DELETED - kept even though product is deleted, so history is not lost
    const histRef = db.collection('product_history').doc();
    batch.set(histRef, buildHistoryEntry(user, { org_id, action: 'DELETED', productName: before.name || sku, sku, quantity: totalQty, supplier: before.supplier || '', approved_by_name: approvedByName, created_at: now, clientId: body.clientId || null, details: `Deleted ${before.name || sku} (SKU ${sku}). Stock removed: ${totalQty} unit(s). Price was ${before.price || 0}. Approved by: ${approvedByName}.` }));
    await batch.commit();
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
    const approvedByName = getApprovalName(body); // SALE: not blocking POS, but recorded if provided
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
      if (dedupeRef) t.set(dedupeRef, { org_id, action: `POS Sale: -${qty} units of ${cleanSku}`, timestamp: now, clientId: clientId || null, uid: user.uid, approved_by_name: approvedByName || undefined });
      else t.set(db.collection('activity_logs').doc(), { org_id, action: `POS Sale: -${qty} units of ${cleanSku}`, timestamp: now, clientId: null, uid: user.uid, approved_by_name: approvedByName || undefined });
      // HISTORY: SOLD
      const histRef = db.collection('product_history').doc();
      t.set(histRef, buildHistoryEntry(user, { org_id, action: 'SOLD', productName: prodName, sku: cleanSku, quantity: qty, branch: targetBranch, approved_by_name: approvedByName || '', created_at: now, clientId: clientId || null, details: `Sold ${qty} unit(s) of ${prodName} from ${targetBranch}.` }));
      return { deduped: false };
    });
    return res.json({ ok: true, success: true, deduped: !!result.deduped });
  } catch (e) { console.error('[Sale]', e); return handleRouteError(res, e, 'SALE_FAILED'); }
});

app.post('/api/inventory/intake', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const { sku, name, branch, clientId } = req.body || {};
    const org_id = assertOrgMatch(user, req.body?.org_id);
    const targetBranch = branch || req.body?.receiver_branch || 'Main Warehouse';
    assertBranchAccess(user, targetBranch);
    // HISTORY: approval required for intake / stock add
    const approvedByName = requireApprovalName(req.body || {});
    const quantity = req.body?.quantity ?? req.body?.qty ?? 1;
    const cleanSku = String(sku || '').trim().toUpperCase();
    if (!cleanSku) return res.status(400).json({ ok: false, error: 'MISSING_SKU' });
    const qty = Number(quantity) || 1;
    if (qty <= 0) return res.status(400).json({ ok: false, error: 'INVALID_QTY' });
    const now = new Date().toISOString();
    const prodSnap = await db.collection('products').where('org_id', '==', org_id).where('sku', '==', cleanSku).limit(1).get();
    const prodName = prodSnap.empty ? (name || `Product ${cleanSku}`) : (prodSnap.docs[0].data().name || cleanSku);
    const supplier = String(req.body?.supplier || prodSnap.empty ? '' : (prodSnap.docs[0]?.data()?.supplier || '') || '').trim();
    const receiverName = String(req.body?.receiver_name || req.body?.receiverName || approvedByName || '').trim();
    const receiverBranch = String(req.body?.receiver_branch || req.body?.receiverBranch || targetBranch || '').trim();
    const invDocId = `${org_id}_${cleanSku}_${String(targetBranch).replace(/\s+/g, '_')}`;
    const invRef = db.collection('inventory').doc(invDocId);
    const dedupeRef = clientId ? db.collection('activity_logs').doc(safeClientDocId(org_id, clientId)) : null;
    const result = await db.runTransaction(async (t) => {
      if (dedupeRef) {
        const d = await t.get(dedupeRef);
        if (d.exists) return { deduped: true };
      }
      if (prodSnap.empty) {
        const newProdRef = db.collection('products').doc();
        t.set(newProdRef, { sku: cleanSku, name: name || `Product ${cleanSku}`, category: 'General', price: 0, cost: 0, safety_stock: 10, barcode: generateBarcodeNumber(), org_id, created_at: now, updated_at: now, created_by: user.uid, created_by_name: getPerformerName(user), supplier, receiver_name: receiverName, receiver_branch: receiverBranch, approved_by_name: approvedByName });
      }
      const invDoc = await t.get(invRef);
      if (!invDoc.exists) t.set(invRef, { org_id, sku: cleanSku, branch: targetBranch, quantity: qty, updated_at: now });
      else { const cur = Number(invDoc.data().quantity) || 0; t.update(invRef, { quantity: cur + qty, updated_at: now }); }
      const logRef = dedupeRef || db.collection('activity_logs').doc();
      t.set(logRef, { org_id, action: `Barcode Intake: +${qty} of ${cleanSku} at ${targetBranch}`, timestamp: now, clientId: clientId || null, uid: user.uid, approved_by_name: approvedByName });
      // HISTORY: STOCK_ADDED (intake)
      const histRef = db.collection('product_history').doc();
      t.set(histRef, buildHistoryEntry(user, { org_id, action: 'STOCK_ADDED', productName: prodName, sku: cleanSku, quantity: qty, branch: targetBranch, supplier, receiver_name: receiverName, receiver_branch: receiverBranch, approved_by_name: approvedByName, created_at: now, clientId: clientId || null, details: `Added ${qty} unit(s) of ${prodName} to ${targetBranch} via intake. Received by: ${receiverName} (${receiverBranch}). Approved by: ${approvedByName}.` }));
      return { deduped: false };
    });
    if (result.deduped) return res.json({ ok: true, success: true, deduped: true, message: 'Already applied.' });
    return res.json({ ok: true, success: true, message: `Added ${qty} units of ${cleanSku} to ${targetBranch}.` });
  } catch (e) { return handleRouteError(res, e, 'INTAKE_FAILED'); }
});

app.post('/api/inventory/dashboard', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const org_id = assertOrgMatch(user, req.body?.org_id);
    const [prodSnap, invSnap] = await Promise.all([
      db.collection('products').where('org_id', '==', org_id).get(),
      db.collection('inventory').where('org_id', '==', org_id).get(),
    ]);
    const branchMap = {};
    invSnap.forEach(d => { const data = d.data(); const sku = String(data.sku || '').toUpperCase(); branchMap[sku] = (branchMap[sku] || 0) + (Number(data.quantity) || 0); });
    let lowStockAlerts = 0, totalUnits = 0, expiredCount = 0, expiring3MonthsCount = 0;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const in90 = new Date(today); in90.setDate(in90.getDate() + 90);
    prodSnap.forEach(d => {
      const data = d.data(); const sku = String(data.sku || '').toUpperCase();
      const total = branchMap[sku] || 0; totalUnits += total;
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
    const snap = await db.collection('purchase_orders').where('org_id', '==', org_id).get();
    return res.json({ ok: true, orders: snap.docs.map(d => ({ id: d.id, ...d.data() })) });
  } catch (e) { return handleRouteError(res, e, 'REORDERS_FAILED'); }
});

app.post('/api/inventory/approve-po', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const { poId, clientId } = req.body || {};
    const org_id = assertOrgMatch(user, req.body?.org_id);
    if (!poId) return res.status(400).json({ ok: false, error: 'MISSING_PO_ID' });
    const approvedByName = requireApprovalName(req.body || {});
    const poRef = db.collection('purchase_orders').doc(poId);
    const dedupeRef = clientId ? db.collection('activity_logs').doc(safeClientDocId(org_id, clientId)) : null;
    const now = new Date().toISOString();
    const result = await db.runTransaction(async (t) => {
      if (dedupeRef) {
        const d = await t.get(dedupeRef);
        if (d.exists) return { deduped: true };
      }
      const poDoc = await t.get(poRef);
      if (!poDoc.exists) throw new Error('Purchase Order does not exist.');
      if (poDoc.data().org_id !== org_id) throw new Error('NOT_YOUR_PO');
      const po = poDoc.data();
      assertBranchAccess(user, po.branch);
      if (po.status === 'Approved' || po.status === 'Received') throw new Error('Already approved');
      t.update(poRef, { status: 'Approved', approved_at: now, approved_by: user.uid, approved_by_name: approvedByName });
      const invDocId = `${org_id}_${po.sku}_${String(po.branch || '').replace(/\s+/g, '_')}`;
      const invRef = db.collection('inventory').doc(invDocId);
      const invDoc = await t.get(invRef);
      if (!invDoc.exists) t.set(invRef, { org_id, sku: po.sku, branch: po.branch, quantity: Number(po.quantity) || 0, updated_at: now });
      else { const cur = Number(invDoc.data().quantity) || 0; t.update(invRef, { quantity: cur + (Number(po.quantity) || 0), updated_at: now }); }
      const logRef = dedupeRef || db.collection('activity_logs').doc();
      t.set(logRef, { org_id, action: `Approved Purchase Order ${poId}`, timestamp: now, clientId: clientId || null, uid: user.uid, approved_by_name: approvedByName });
      // HISTORY: PO_APPROVED
      const histRef = db.collection('product_history').doc();
      t.set(histRef, buildHistoryEntry(user, { org_id, action: 'PO_APPROVED', productName: po.sku, sku: po.sku, quantity: Number(po.quantity) || 0, branch: po.branch, approved_by_name: approvedByName, created_at: now, clientId: clientId || null, details: `Approved Purchase Order ${poId} for ${po.quantity} unit(s) of ${po.sku} at ${po.branch}. Approved by: ${approvedByName}.` }));
      return { deduped: false };
    });
    return res.json({ ok: true, success: true, deduped: !!result.deduped });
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
    // Get product name for history (outside transaction)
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
      // HISTORY: MOVED
      const histRef = db.collection('product_history').doc();
      t.set(histRef, buildHistoryEntry(user, { org_id, action: 'MOVED', productName: prodName, sku: cleanSku, quantity: qty, from_branch: sourceBranch, to_branch: targetBranch, approved_by_name: approvedByName, created_at: now, clientId: clientId || null, details: `Moved ${qty} unit(s) of ${prodName} from ${sourceBranch} to ${targetBranch}. Approved by: ${approvedByName}.` }));
      return { deduped: false };
    });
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

// NEW: History for one product (used by Stock detail)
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
      ...body,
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
    };
    const invSnap = await db.collection('inventory').where('org_id', '==', org_id).where('sku', '==', sku).get();
    let available = 0; invSnap.forEach(d => { available += Number(d.data().quantity) || 0; });
    if (available < qtyExpired) return res.status(400).json({ ok: false, error: `Insufficient stock to dispose. Available: ${available}, Requested: ${qtyExpired}` });
    const dedupeRef = body.clientId ? db.collection('expiry_history').doc(safeClientDocId(org_id, body.clientId)) : null;
    const result = await db.runTransaction(async (t) => {
      if (dedupeRef) { const d = await t.get(dedupeRef); if (d.exists) return { deduped: true, id: d.id }; }
      const histRef = dedupeRef || db.collection('expiry_history').doc();
      t.set(histRef, { ...record, clientId: body.clientId || null });
      // HISTORY: also write to product_history so per-product history shows disposals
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
    return res.json({ ok: true, success: true, deduped: !!result.deduped, id: result.id });
  } catch (e) { console.error('[Disposal]', e); return handleRouteError(res, e, 'DISPOSAL_FAILED'); }
});

// Backward-compat alias: old app builds called /api/expiry/list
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
    // HISTORY: approval required to receive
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
        const invRef = db.collection('inventory').doc(`${user.org_id}_${sku}_Main_Warehouse`);
        const invDoc = await t.get(invRef);
        if (!invDoc.exists) t.set(invRef, { org_id: user.org_id, sku, branch: 'Main Warehouse', quantity: qty, updated_at: now });
        else t.update(invRef, { quantity: (Number(invDoc.data().quantity) || 0) + qty, updated_at: now });
        // HISTORY: RECEIVED per item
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
      if (prodSnap.empty) await db.collection('products').add({ sku, name: it.name || 'Product', category: 'General', price: Number(it.price) || 0, cost: Number(it.cost) || 0, safety_stock: 10, barcode: it.barcode || generateBarcodeNumber(), expiry_date: it.expiry_date || null, item_size: it.size || null, org_id: user.org_id, created_at: now, updated_at: now, supplier: '', receiver_name: receiverName, receiver_branch: receiverBranch, registered_by_name: registeredByName, approved_by_name: approvedByName });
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
app.post('/api/voice/transcribe', async (req, res) => {
  try {
    const user = await verifyUser(req);
    const { audioBase64 } = req.body || {};
    if (!audioBase64) return res.status(400).json({ ok: false, error: 'MISSING_AUDIO' });
    const key = process.env.GROQ_API_KEY || '';
    if (!key) return res.status(500).json({ ok: false, error: 'VOICE_NOT_CONFIGURED' });
    const boundary = '----smartstockvoice';
    const buf = Buffer.from(audioBase64, 'base64');
    const bodyParts = [];
    bodyParts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="voice.webm"\r\n\r\n`));
    bodyParts.push(buf);
    bodyParts.push(Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\nwhisper-large-v3\r\n--${boundary}--\r\n`));
    const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      body: Buffer.concat(bodyParts),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data?.error?.message || 'TRANSCRIBE_FAILED');
    const text = data.text || '';
    return res.json({ ok: true, text, transcription: text, org_id: user.org_id });
  } catch (e) { console.error('[Voice]', e); return handleRouteError(res, e, 'VOICE_TRANSCRIBE_FAILED'); }
});

app._helpers = { verifyUser, assertOrgMatch, assertBranchAccess, checkClientId, needsWebSearch, ean13CheckDigit, handleRouteError, safeClientDocId, getApprovalName, requireApprovalName, buildHistoryEntry, getPerformerName };

const PORT = process.env.PORT || 3000;
if (process.env.VERCEL !== '1') app.listen(PORT, () => console.log(`SmartStock on :${PORT}`));
module.exports = app;