// api/lpo.js - SmartStock LPO Backend for Vercel + Firebase Firestore
// PUBLIC: GET + PATCH (Sent -> Accepted/Declined only) require lpoNumber + shareToken, NO login.
// AUTHENTICATED: POST (create/sync) + PATCH (in-app status & invoice/payment updates) require valid Firebase ID token + org match.
// STORAGE: Firestore collection "lpos", doc ID = lpoNumber. Persistent across Vercel restarts.
// STATUS FLOW: Draft -> Sent -> Accepted -> Delivered -> Invoiced -> Paid

const crypto = require('crypto');
const adminSdkDefault = require('firebase-admin');

let admin = adminSdkDefault;
let db = null;

function getAdminAndDb() {
  if (!admin) {
    // eslint-disable-next-line global-require
    admin = require('firebase-admin');
  }
  if (!admin.apps.length) {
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
  if (!db) {
    db = admin.firestore();
  }
  return { admin, db };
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

const LPO_SHARE_EXPIRY_DAYS = Math.max(1, Number(process.env.LPO_SHARE_EXPIRY_DAYS || 30) || 30);
const PUBLIC_RATE_WINDOW_MS = 5 * 60 * 1000;
const PUBLIC_RATE_MAX_ATTEMPTS = 25;
const publicRateAttempts = new Map();

function isPublicRateLimited(req, lpoNumber) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  const key = `${ip}:${String(lpoNumber || '').trim()}`;
  const now = Date.now();
  const recent = (publicRateAttempts.get(key) || []).filter((t) => now - t < PUBLIC_RATE_WINDOW_MS);
  if (recent.length >= PUBLIC_RATE_MAX_ATTEMPTS) {
    publicRateAttempts.set(key, recent);
    return true;
  }
  recent.push(now);
  publicRateAttempts.set(key, recent);
  return false;
}

function tokensMatch(expected, provided) {
  const a = Buffer.from(String(expected || ''), 'utf8');
  const b = Buffer.from(String(provided || ''), 'utf8');
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isShareLinkExpired(lpo, nowMs = Date.now()) {
  // Enforce expiry when shareExpiresAt / expiresAt is set (all new/synced LPOs get a 30-day shareExpiresAt).
  // Legacy LPOs issued before shareExpiresAt existed remain valid so existing supplier links are not broken.
  const explicit = lpo?.shareExpiresAt || lpo?.expiresAt;
  if (explicit) {
    const expMs = Date.parse(String(explicit));
    if (Number.isFinite(expMs)) return nowMs > expMs;
  }
  return false;
}

async function verifyAuthenticatedUser(req, adminSdk, firestore) {
  const header = String(req.headers.authorization || '');
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) {
    const err = new Error('NO_TOKEN');
    err.status = 401;
    throw err;
  }
  let decoded;
  try {
    decoded = await adminSdk.auth().verifyIdToken(token);
  } catch {
    const err = new Error('INVALID_TOKEN');
    err.status = 401;
    throw err;
  }
  const snap = await firestore.collection('users').doc(decoded.uid).get();
  if (!snap.exists) {
    const err = new Error('NO_PROFILE');
    err.status = 403;
    throw err;
  }
  const profile = snap.data() || {};
  const org_id = String(profile.org_id || '').trim();
  if (!org_id) {
    const err = new Error('NO_ORG');
    err.status = 403;
    throw err;
  }
  return {
    uid: decoded.uid,
    org_id,
    role: String(profile.role || 'Staff').trim(),
    profile,
  };
}

function assertOrgMatch(user, requestedOrgId) {
  const target = String(requestedOrgId || user.org_id || '').trim();
  if (!target || target.toUpperCase() !== String(user.org_id || '').trim().toUpperCase()) {
    const err = new Error('WRONG_ORG');
    err.status = 403;
    throw err;
  }
  return user.org_id;
}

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
    const { admin: adminSdk, db: firestore } = getAdminAndDb();
    const col = firestore.collection('lpos');

    // ---------- GET /api/lpo?lpoNumber=...&token=... (Public Supplier View) ----------
    if (req.method === 'GET') {
      const lpoNumber = String(req.query.lpoNumber || req.query.lpo_number || '').trim();
      const token = String(req.query.token || req.query.shareToken || '').trim();
      if (!lpoNumber || !token) {
        return send(res, 400, { success: false, error: 'lpoNumber and token are required.' });
      }
      if (isPublicRateLimited(req, lpoNumber)) {
        return send(res, 429, { success: false, error: 'Too many requests. Please wait and try again.' });
      }
      const snap = await col.doc(lpoNumber).get();
      if (!snap.exists) {
        return send(res, 404, { success: false, error: 'LPO not found or link expired. Ask buyer to resend link.' });
      }
      const found = snap.data();
      if (!tokensMatch(found.shareToken, token) || isShareLinkExpired(found)) {
        return send(res, 404, { success: false, error: 'LPO not found or link expired.' });
      }
      return send(res, 200, { success: true, lpo: found });
    }

    // ---------- POST /api/lpo - Authenticated Save / Sync LPO from SmartStock app ----------
    if (req.method === 'POST') {
      const user = await verifyAuthenticatedUser(req, adminSdk, firestore);
      const lpo = { ...(body.lpo || body) };
      const err = validateLpo(lpo);
      if (err) return send(res, 400, { success: false, error: err });

      const orgId = assertOrgMatch(user, lpo.orgId || lpo.org_id);
      const ref = col.doc(String(lpo.lpoNumber).trim());
      const existingSnap = await ref.get();
      if (existingSnap.exists) {
        const existing = existingSnap.data() || {};
        const existingOrg = String(existing.orgId || existing.org_id || '').trim();
        if (existingOrg && existingOrg.toUpperCase() !== orgId.toUpperCase()) {
          return send(res, 403, { success: false, error: 'WRONG_ORG' });
        }
        if (Array.isArray(existing.history) && Array.isArray(lpo.history) && existing.history.length > lpo.history.length) {
          lpo.history = existing.history;
          lpo.status = existing.status;
        }
      }

      recalcTotals(lpo);
      lpo.orgId = orgId;
      lpo.updatedByUid = user.uid;
      if (!lpo.shareExpiresAt && !lpo.expiresAt) {
        const existingExp = existingSnap.exists ? (existingSnap.data()?.shareExpiresAt || existingSnap.data()?.expiresAt) : null;
        lpo.shareExpiresAt = existingExp || new Date(Date.now() + LPO_SHARE_EXPIRY_DAYS * 24 * 60 * 60 * 1000).toISOString();
      }
      if (!Array.isArray(lpo.history)) lpo.history = [];
      lpo.updatedAt = new Date().toISOString();
      await ref.set(lpo, { merge: true });
      return send(res, 200, { success: true, lpo });
    }

    // ---------- PATCH /api/lpo - Public Accept / Decline + Authenticated In-app status updates ----------
    if (req.method === 'PATCH') {
      const lpoNumber = String(body.lpoNumber || '').trim();
      const shareToken = String(body.shareToken || body.token || '').trim();
      const to = String(body.to || '').trim();
      const byName = String(body.byName || body.approvedByName || '').trim();
      const note = String(body.note || '').trim();
      const hasAuthHeader = Boolean(req.headers.authorization && String(req.headers.authorization).trim());

      if (!lpoNumber) {
        return send(res, 400, { success: false, error: 'lpoNumber is required.' });
      }
      if (!byName) {
        return send(res, 400, { success: false, error: 'Type your full name to approve this action.' });
      }
      if (!to) {
        return send(res, 400, { success: false, error: 'to status is required.' });
      }

      if (hasAuthHeader) {
        // Authenticated in-app transition
        const user = await verifyAuthenticatedUser(req, adminSdk, firestore);
        const ref = col.doc(lpoNumber);
        const snap = await ref.get();
        if (!snap.exists) {
          return send(res, 404, { success: false, error: 'LPO not found.' });
        }
        const found = snap.data() || {};
        assertOrgMatch(user, found.orgId || found.org_id);
        const allowedFrom = ALLOWED_NEXT[found.status] || [];
        if (!allowedFrom.includes(to)) {
          return send(res, 400, { success: false, error: `Cannot move LPO from ${found.status} to ${to}.` });
        }
        const now = new Date().toISOString();
        const updates = {
          status: to,
          approvedByName: byName,
          updatedAt: now,
          updatedByUid: user.uid,
          history: [
            ...(Array.isArray(found.history) ? found.history : []),
            { at: now, status: to, byName, note: note || `Status changed to ${to} via app` },
          ],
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

      // Public supplier action (no Authorization header)
      if (!shareToken) {
        return send(res, 400, { success: false, error: 'lpoNumber and shareToken are required.' });
      }
      if (isPublicRateLimited(req, lpoNumber)) {
        return send(res, 429, { success: false, error: 'Too many requests. Please wait and try again.' });
      }
      const ref = col.doc(lpoNumber);
      const snap = await ref.get();
      if (!snap.exists) {
        return send(res, 404, { success: false, error: 'LPO not found or link expired.' });
      }
      const found = snap.data() || {};
      if (!tokensMatch(found.shareToken, shareToken) || isShareLinkExpired(found)) {
        return send(res, 404, { success: false, error: 'LPO not found or link expired.' });
      }
      const allowedFrom = PUBLIC_ALLOWED[found.status] || [];
      if (!allowedFrom.includes(to)) {
        return send(res, 400, {
          success: false,
          error: `Cannot move LPO from ${found.status} to ${to}. Public link only allows Accept / Decline when status is Sent.`,
        });
      }
      const now = new Date().toISOString();
      // Public link can ONLY update status, approvedByName, updatedAt, and history (never invoice/payment/items/orgId)
      const updates = {
        status: to,
        approvedByName: byName,
        updatedAt: now,
        history: [
          ...(Array.isArray(found.history) ? found.history : []),
          { at: now, status: to, byName, note: note || `Status changed to ${to} via public link` },
        ],
      };
      await ref.set(updates, { merge: true });
      const updatedSnap = await ref.get();
      return send(res, 200, { success: true, lpo: updatedSnap.data() });
    }

    return send(res, 405, { success: false, error: 'Method not allowed. Use GET, POST, PATCH.' });
  } catch (e) {
    if (e?.status === 401 || e?.status === 403) {
      return send(res, e.status, { success: false, error: e.message });
    }
    console.log('lpo api error', e);
    return send(res, 500, { success: false, error: e?.message || 'Server error.' });
  }
};
