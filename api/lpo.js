// api/lpo.js - SmartStock LPO Backend for Vercel + Firebase Firestore
// PUBLIC: GET + PATCH require lpoNumber + shareToken, NO login. Works for global users worldwide, no registration needed.
// PRIVATE: POST syncs from SmartStock app.
// STORAGE: Firestore collection "lpos", doc ID = lpoNumber. Persistent across Vercel restarts.
// STATUS FLOW: Draft -> Sent -> Accepted -> Delivered -> Invoiced -> Paid
// PUBLIC PATCH ONLY ALLOWS: Sent -> Accepted, Sent -> Declined
// ENV: Uses existing Vercel var FIREBASE_SERVICE_ACCOUNT_JSON (your old setup). Falls back to 3 separate vars if present.

let admin = null;
let db = null;

function getDb() {
  if (db) return db;
  // eslint-disable-next-line global-require
  admin = require('firebase-admin');
  if (!admin.apps.length) {
    // Option 1: Use existing Vercel var - FIREBASE_SERVICE_ACCOUNT_JSON (your old setup, keep it)
    const jsonStr = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (jsonStr) {
      let serviceAccount;
      try {
        serviceAccount = typeof jsonStr === 'string' ? JSON.parse(jsonStr) : jsonStr;
      } catch {
        throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON.');
      }
      if (serviceAccount.private_key && serviceAccount.private_key.includes('\\n')) {
        serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');
      }
      admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
    } else {
      // Option 2: Fallback to 3 separate vars, if you ever add them
      const projectId = process.env.FIREBASE_PROJECT_ID;
      const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
      let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
      if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
      if (!projectId || !clientEmail || !privateKey) {
        throw new Error('Missing Firebase env: FIREBASE_SERVICE_ACCOUNT_JSON or FIREBASE_PROJECT_ID / FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY');
      }
      admin.initializeApp({ credential: admin.credential.cert({ projectId, clientEmail, privateKey }) });
    }
  }
  db = admin.firestore();
  return db;
}

const ALLOWED_NEXT = {
  Draft: ['Sent'],
  Sent: ['Accepted', 'Declined'],
  Accepted: ['Delivered', 'Declined'],
  Declined: [],
  Delivered: ['Invoiced'],
  Invoiced: ['Paid'],
  Paid: [],
};

const PUBLIC_ALLOWED = {
  Sent: ['Accepted', 'Declined'],
};

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function send(res, status, obj) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(obj));
}

function validateLpo(lpo) {
  if (!lpo) return 'LPO is required.';
  if (!lpo.lpoNumber) return 'lpoNumber is required.';
  if (!lpo.shareToken) return 'shareToken is required.';
  if (!lpo.supplierName) return 'supplierName is required.';
  if (!Array.isArray(lpo.items) || lpo.items.length === 0) return 'At least one item is required.';
  return null;
}

function recalcTotals(lpo) {
  const subtotal = (lpo.items || []).reduce((s, it) => s + (Number(it.quantity) || 0) * (Number(it.unitPrice) || 0), 0);
  const fee = Number(lpo.deliveryFee) || 0;
  const disc = Number(lpo.discount) || 0;
  lpo.subtotal = subtotal;
  lpo.grandTotal = Math.max(0, subtotal + fee - disc);
  return lpo;
}

module.exports = async (req, res) => {
  setCors(res);
  if (req.method === 'OPTIONS') {
    res.statusCode = 200;
    res.end('');
    return;
  }
  let body = req.body || {};
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  try {
    const firestore = getDb();
    const col = firestore.collection('lpos');

    // ---------- GET /api/lpo?lpoNumber=...&token=... ----------
    if (req.method === 'GET') {
      const lpoNumber = String(req.query.lpoNumber || req.query.lpo_number || '');
      const token = String(req.query.token || req.query.shareToken || '');
      if (!lpoNumber || !token) {
        return send(res, 400, { success: false, error: 'lpoNumber and token are required.' });
      }
      const snap = await col.doc(lpoNumber).get();
      if (!snap.exists) {
        return send(res, 404, { success: false, error: 'LPO not found or link expired. Ask buyer to resend link.' });
      }
      const found = snap.data();
      if (found.shareToken !== token) {
        return send(res, 404, { success: false, error: 'LPO not found or link expired.' });
      }
      return send(res, 200, { success: true, lpo: found });
    }

    // ---------- POST /api/lpo - Save / Sync LPO from SmartStock app ----------
    if (req.method === 'POST') {
      const lpo = body.lpo || body;
      const err = validateLpo(lpo);
      if (err) return send(res, 400, { success: false, error: err });
      recalcTotals(lpo);
      const ref = col.doc(lpo.lpoNumber);
      const existingSnap = await ref.get();
      if (existingSnap.exists) {
        const existing = existingSnap.data();
        if (Array.isArray(existing.history) && Array.isArray(lpo.history) && existing.history.length > lpo.history.length) {
          lpo.history = existing.history;
          lpo.status = existing.status;
        }
      }
      if (!Array.isArray(lpo.history)) lpo.history = [];
      lpo.updatedAt = new Date().toISOString();
      await ref.set(lpo, { merge: true });
      return send(res, 200, { success: true, lpo });
    }
        // ---------- PATCH /api/lpo - Public Accept / Decline + In-app status updates ----------
    if (req.method === 'PATCH') {
      const lpoNumber = String(body.lpoNumber || '');
      const shareToken = String(body.shareToken || body.token || '');
      const to = String(body.to || '');
      const byName = String(body.byName || body.approvedByName || '').trim();
      const note = String(body.note || '').trim();
      if (!lpoNumber || !shareToken) {
        return send(res, 400, { success: false, error: 'lpoNumber and shareToken are required.' });
      }
      if (!byName) {
        return send(res, 400, { success: false, error: 'Type your full name to approve this action.' });
      }
      if (!to) {
        return send(res, 400, { success: false, error: 'to status is required.' });
      }
      const ref = col.doc(lpoNumber);
      const snap = await ref.get();
      if (!snap.exists) {
        return send(res, 404, { success: false, error: 'LPO not found or link expired.' });
      }
      const found = snap.data();
      if (found.shareToken !== shareToken) {
        return send(res, 404, { success: false, error: 'LPO not found or link expired.' });
      }
      const hasAuth = !!req.headers.authorization;
      const allowedFrom = hasAuth ? (ALLOWED_NEXT[found.status] || []) : (PUBLIC_ALLOWED[found.status] || []);
      if (!allowedFrom.includes(to)) {
        return send(res, 400, { success: false, error: `Cannot move LPO from ${found.status} to ${to}. ${hasAuth ? '' : 'Public link only allows Accept / Decline when status is Sent.'}` });
      }
      const now = new Date().toISOString();
      const updates = {
        status: to,
        approvedByName: byName,
        updatedAt: now,
        history: [...(Array.isArray(found.history) ? found.history : []), { at: now, status: to, byName, note: note || `Status changed to ${to} via ${hasAuth ? 'app' : 'public link'}` }],
      };
      if (body.invoiceNumber !== undefined) updates.invoiceNumber = body.invoiceNumber;
      if (body.invoiceUri !== undefined) updates.invoiceUri = body.invoiceUri;
      if (body.invoiceAmount !== undefined) updates.invoiceAmount = Number(body.invoiceAmount) || 0;
      if (body.paymentMethod !== undefined) updates.paymentMethod = body.paymentMethod;
      if (body.paymentDate !== undefined) updates.paymentDate = body.paymentDate;
      if (body.paymentReference !== undefined) updates.paymentReference = body.paymentReference;
      if (body.deliveryProofUri !== undefined) updates.deliveryProofUri = body.deliveryProofUri;
      if (body.deliveryNote !== undefined) updates.deliveryNote = body.deliveryNote;
      await ref.set(updates, { merge: true });
      const updatedSnap = await ref.get();
      return send(res, 200, { success: true, lpo: updatedSnap.data() });
    }

    return send(res, 405, { success: false, error: 'Method not allowed. Use GET, POST, PATCH.' });
  } catch (e) {
    console.log('lpo api error', e);
    return send(res, 500, { success: false, error: e?.message || 'Server error.' });
  }
};