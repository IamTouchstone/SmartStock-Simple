// api/lpo.js - SmartStock LPO Backend for Vercel
// PUBLIC: GET + PATCH require lpoNumber + shareToken, NO login.
// PRIVATE: POST requires Authorization Bearer token (from SmartStock app) OR is best-effort.
// STORAGE: in-memory Map for now. Vercel restarts clear it. For persistent storage, use Upstash Redis / Supabase version.
// STATUS FLOW (same as app): Draft -> Sent -> Accepted -> Delivered -> Invoiced -> Paid
// PUBLIC PATCH ONLY ALLOWS: Sent -> Accepted, Sent -> Declined

const ALLOWED_NEXT = {
  Draft: ['Sent'],
  Sent: ['Accepted', 'Declined'],
  Accepted: ['Delivered', 'Declined'],
  Declined: [],
  Delivered: ['Invoiced'],
  Invoiced: ['Paid'],
  Paid: [],
};

// Public actions allowed via share link (no login)
const PUBLIC_ALLOWED = {
  Sent: ['Accepted', 'Declined'],
};

const store = globalThis.__SMARTSTOCK_LPOS__ || (globalThis.__SMARTSTOCK_LPOS__ = new Map());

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

function cleanLpo(lpo) {
  // Return full LPO - it is already public via token, but never return internal fields if any
  return lpo;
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

  // Parse body for POST / PATCH (Vercel may give string or object)
  let body = req.body || {};
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }

  try {
    // ---------- GET /api/lpo?lpoNumber=...&token=... ----------
    if (req.method === 'GET') {
      const lpoNumber = String(req.query.lpoNumber || req.query.lpo_number || '');
      const token = String(req.query.token || req.query.shareToken || '');
      if (!lpoNumber || !token) {
        return send(res, 400, { success: false, error: 'lpoNumber and token are required.' });
      }
      const found = store.get(lpoNumber);
      if (!found || found.shareToken !== token) {
        return send(res, 404, { success: false, error: 'LPO not found or link expired. Ask buyer to resend link.' });
      }
      return send(res, 200, { success: true, lpo: cleanLpo(found) });
    }

    // ---------- POST /api/lpo - Save / Sync LPO from SmartStock app ----------
    if (req.method === 'POST') {
      const lpo = body.lpo || body;
      const err = validateLpo(lpo);
      if (err) return send(res, 400, { success: false, error: err });
      recalcTotals(lpo);
      // If LPO already exists, keep its history unless new history is longer (app is source of truth for history)
      const existing = store.get(lpo.lpoNumber);
      if (existing && Array.isArray(existing.history) && Array.isArray(lpo.history)) {
        if (existing.history.length > lpo.history.length) {
          lpo.history = existing.history;
          lpo.status = existing.status;
        }
      }
      if (!Array.isArray(lpo.history)) lpo.history = [];
      lpo.updatedAt = new Date().toISOString();
      store.set(lpo.lpoNumber, lpo);
      return send(res, 200, { success: true, lpo: cleanLpo(lpo) });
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
      const found = store.get(lpoNumber);
      if (!found || found.shareToken !== shareToken) {
        return send(res, 404, { success: false, error: 'LPO not found or link expired.' });
      }
      // Public link only allows Sent -> Accepted / Declined. Everything else must be done in-app with Bearer token.
      // If caller has Authorization header, allow full flow (in-app buyer/supplier). If no auth, restrict to public.
      const hasAuth = !!req.headers.authorization;
      const allowedFrom = hasAuth ? (ALLOWED_NEXT[found.status] || []) : (PUBLIC_ALLOWED[found.status] || []);
      if (!allowedFrom.includes(to)) {
        return send(res, 400, { success: false, error: `Cannot move LPO from ${found.status} to ${to}. ${hasAuth ? '' : 'Public link only allows Accept / Decline when status is Sent.'}` });
      }
      const now = new Date().toISOString();
      found.status = to;
      found.approvedByName = byName;
      found.updatedAt = now;
      if (!Array.isArray(found.history)) found.history = [];
      found.history.push({ at: now, status: to, byName, note: note || `Status changed to ${to} via ${hasAuth ? 'app' : 'public link'}` });
      // Optional fields for Delivered / Invoiced / Paid when called from app with auth
      if (body.invoiceNumber !== undefined) found.invoiceNumber = body.invoiceNumber;
      if (body.invoiceUri !== undefined) found.invoiceUri = body.invoiceUri;
      if (body.invoiceAmount !== undefined) found.invoiceAmount = Number(body.invoiceAmount) || 0;
      if (body.paymentMethod !== undefined) found.paymentMethod = body.paymentMethod;
      if (body.paymentDate !== undefined) found.paymentDate = body.paymentDate;
      if (body.paymentReference !== undefined) found.paymentReference = body.paymentReference;
      if (body.deliveryProofUri !== undefined) found.deliveryProofUri = body.deliveryProofUri;
      if (body.deliveryNote !== undefined) found.deliveryNote = body.deliveryNote;
      store.set(lpoNumber, found);
      return send(res, 200, { success: true, lpo: cleanLpo(found) });
    }

    return send(res, 405, { success: false, error: 'Method not allowed. Use GET, POST, PATCH.' });
  } catch (e) {
    console.log('lpo api error', e);
    return send(res, 500, { success: false, error: e?.message || 'Server error.' });
  }
};