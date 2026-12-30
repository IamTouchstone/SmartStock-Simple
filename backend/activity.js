// backend/activity.js - Append-only unified Activity History & Input Validation helpers
const express = require('express');

const SECRET_KEY_RE = /(token|secret|password|otp|card|cvv|deliverycode|accountnumber|authorization|rawbody)/i;

function sanitizeChanges(changes) {
  if (!Array.isArray(changes)) return [];
  return changes
    .filter((c) => c && typeof c === 'object' && typeof c.field === 'string' && !SECRET_KEY_RE.test(c.field))
    .map((c) => ({
      field: String(c.field).slice(0, 60),
      oldValue: c.oldValue === undefined || c.oldValue === null ? null : String(c.oldValue).slice(0, 200),
      newValue: c.newValue === undefined || c.newValue === null ? null : String(c.newValue).slice(0, 200),
    }));
}

function assertCleanString(val, fieldName, { required = false, maxLen = 500 } = {}) {
  if (val === undefined || val === null) {
    if (required) {
      const err = new Error(`${fieldName} is required.`);
      err.code = `VALIDATION_${fieldName.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_REQUIRED`;
      err.statusCode = 400;
      throw err;
    }
    return '';
  }
  if (typeof val === 'object' || Array.isArray(val)) {
    const err = new Error(`${fieldName} must be a text value.`);
    err.code = 'VALIDATION_INVALID_TYPE';
    err.statusCode = 400;
    throw err;
  }
  const s = String(val).trim();
  if (required && !s) {
    const err = new Error(`${fieldName} is required.`);
    err.code = `VALIDATION_${fieldName.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_REQUIRED`;
    err.statusCode = 400;
    throw err;
  }
  return s.slice(0, maxLen);
}

function validateUploadUrlOrData(uri) {
  if (!uri) return { ok: true, url: null };
  if (typeof uri !== 'string') {
    return { ok: false, code: 'VALIDATION_INVALID_UPLOAD', error: 'Invalid photo format.' };
  }
  const s = uri.trim();
  if (!s) return { ok: true, url: null };
  const lower = s.toLowerCase();
  if (
    lower.startsWith('data:image/svg') ||
    lower.startsWith('data:text/html') ||
    lower.startsWith('data:application/javascript') ||
    lower.startsWith('javascript:') ||
    /\.(svg|html|htm|js|mjs|exe|bat|sh|php)(\?|#|$)/i.test(lower)
  ) {
    return { ok: false, code: 'UNSAFE_FILE_TYPE', error: 'Unsupported or unsafe file type. Use JPG, PNG, or WEBP.' };
  }
  if (s.length > 2_000_000 && lower.startsWith('data:')) {
    return { ok: false, code: 'FILE_TOO_LARGE', error: 'Uploaded file is too large.' };
  }
  return { ok: true, url: s };
}

async function recordActivity(db, user, entry) {
  if (!db) return null;
  const now = new Date().toISOString();
  const orgId = String(entry.orgId || user?.org_id || '').trim();
  const actorUid = String(entry.actorUid || user?.uid || 'system').trim();
  const actorName = String(
    entry.actorName || user?.profile?.fullName || user?.fullName || user?.email || 'User'
  ).trim().slice(0, 100);
  const actorRole = String(entry.actorRole || user?.role || user?.profile?.role || 'User').trim().slice(0, 40);
  const visibility = ['private', 'org', 'public'].includes(entry.visibility) ? entry.visibility : 'org';

  const docRef = db.collection('activity_history').doc();
  const record = {
    id: docRef.id,
    orgId,
    actorUid,
    actorName,
    actorRole,
    module: String(entry.module || 'Inventory').slice(0, 40),
    action: String(entry.action || 'UPDATED').slice(0, 60),
    entityType: String(entry.entityType || 'item').slice(0, 40),
    entityId: String(entry.entityId || '').slice(0, 140),
    entityTitle: String(entry.entityTitle || '').slice(0, 160),
    summary: String(entry.summary || '').slice(0, 400),
    changes: sanitizeChanges(entry.changes),
    visibility,
    buyerUid: entry.buyerUid ? String(entry.buyerUid) : null,
    sellerUid: entry.sellerUid ? String(entry.sellerUid) : null,
    createdAt: now,
  };
  await docRef.set(record).catch(() => {});
  return record;
}

function isOwnerOrAdminRole(user) {
  const r = String(user?.role || user?.profile?.role || '').trim().toLowerCase();
  return r === 'owner' || r === 'admin' || !r; // legacy accounts without explicit role default to owner
}

function canUserViewActivity(user, item) {
  if (!item) return false;
  const userOrg = String(user?.org_id || '').trim().toUpperCase();
  const itemOrg = String(item.orgId || item.org_id || '').trim().toUpperCase();

  // Private items (e.g. cost price, profit, supplier) are strictly Owner/Admin of same org only
  if (item.visibility === 'private') {
    return Boolean(userOrg && itemOrg && userOrg === itemOrg && isOwnerOrAdminRole(user));
  }

  // Org items
  if (userOrg && itemOrg && userOrg === itemOrg) return true;

  // Order/buyer-visible items
  if (item.buyerUid && item.buyerUid === user?.uid) return true;
  if (item.sellerUid && item.sellerUid === user?.uid) return true;
  if (item.actorUid && item.actorUid === user?.uid && !itemOrg) return true;
  return false;
}

function createActivityRouter({ getDb, verifyUser, handleRouteError }) {
  const router = express.Router();

  // Append-only enforcement: block any attempt to edit or delete history
  const denyMutation = (_req, res) =>
    res.status(403).json({
      ok: false,
      success: false,
      code: 'HISTORY_APPEND_ONLY',
      error: 'Activity history is append-only and cannot be edited or deleted.',
    });
  router.post('/edit', denyMutation);
  router.post('/update', denyMutation);
  router.post('/delete', denyMutation);
  router.put('/:id', denyMutation);
  router.patch('/:id', denyMutation);
  router.delete('/:id', denyMutation);

  router.post('/list', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return res.status(500).json({ ok: false, code: 'SERVER_NOT_CONFIGURED', error: 'Database not configured.' });
      const user = await verifyUser(req);
      const b = req.body || {};

      const moduleFilter = assertCleanString(b.module, 'module', { maxLen: 40 }) || 'All';
      const search = assertCleanString(b.search, 'search', { maxLen: 120 }).toLowerCase();
      const dateRange = assertCleanString(b.dateRange, 'dateRange', { maxLen: 20 }).toLowerCase() || 'all';
      const cursorCreatedAt = assertCleanString(b.cursorCreatedAt, 'cursorCreatedAt', { maxLen: 60 });
      const limit = Math.min(100, Math.max(1, Math.floor(Number(b.limit) || 50)));

      const orgId = String(user.org_id || '').trim();
      const queries = [];
      if (orgId) {
        queries.push(db.collection('activity_history').where('orgId', '==', orgId).limit(300).get().catch(() => ({ docs: [] })));
        queries.push(db.collection('product_history').where('org_id', '==', orgId).limit(200).get().catch(() => ({ docs: [] })));
      } else {
        queries.push(db.collection('activity_history').where('actorUid', '==', user.uid).limit(200).get().catch(() => ({ docs: [] })));
        queries.push(Promise.resolve({ docs: [] }));
      }
      queries.push(db.collection('activity_history').where('buyerUid', '==', user.uid).limit(150).get().catch(() => ({ docs: [] })));

      const [actSnap, prodSnap, buyerSnap] = await Promise.all(queries);

      const seen = new Set();
      let items = [];

      for (const d of [...actSnap.docs, ...buyerSnap.docs]) {
        if (seen.has(d.id)) continue;
        seen.add(d.id);
        const data = { id: d.id, ...d.data() };
        if (canUserViewActivity(user, data)) items.push(data);
      }

      // Include legacy product_history normalized to activity shape
      for (const d of prodSnap.docs) {
        const p = d.data() || {};
        const norm = {
          id: `ph_${d.id}`,
          orgId: p.org_id || orgId,
          actorUid: p.actor_uid || '',
          actorName: p.approved_by_name || p.registered_by_name || p.actor_name || 'Staff',
          actorRole: 'Staff',
          module: 'Inventory',
          action: String(p.action || 'UPDATED'),
          entityType: 'product',
          entityId: String(p.sku || ''),
          entityTitle: String(p.productName || p.product_name || p.sku || ''),
          summary: String(p.details || `${p.action || 'Updated'} ${p.productName || p.sku || ''}`),
          changes: [],
          visibility: 'org',
          createdAt: p.created_at || new Date(0).toISOString(),
        };
        if (canUserViewActivity(user, norm)) items.push(norm);
      }

      // Date range filter
      const now = Date.now();
      let minMs = 0;
      if (dateRange === 'today') {
        const start = new Date();
        start.setHours(0, 0, 0, 0);
        minMs = start.getTime();
      } else if (dateRange === 'week') {
        minMs = now - 7 * 24 * 60 * 60 * 1000;
      } else if (dateRange === 'month') {
        minMs = now - 30 * 24 * 60 * 60 * 1000;
      }

      items = items
        .filter((it) => {
          if (moduleFilter !== 'All' && String(it.module || '').toLowerCase() !== moduleFilter.toLowerCase()) {
            return false;
          }
          if (minMs > 0 && Date.parse(it.createdAt || '') < minMs) {
            return false;
          }
          if (cursorCreatedAt && String(it.createdAt || '') >= cursorCreatedAt) {
            return false;
          }
          if (search) {
            const hay = [it.entityTitle, it.summary, it.actorName, it.entityId, it.action]
              .filter(Boolean)
              .join(' ')
              .toLowerCase();
            if (!hay.includes(search)) return false;
          }
          return true;
        })
        .sort((a, b2) => String(b2.createdAt || '').localeCompare(String(a.createdAt || '')));

      const hasMore = items.length > limit;
      const page = items.slice(0, limit);
      const nextCursor = hasMore && page.length > 0 ? page[page.length - 1].createdAt : null;

      return res.json({ ok: true, success: true, items: page, hasMore, nextCursor });
    } catch (e) {
      if (e?.statusCode) {
        return res.status(e.statusCode).json({ ok: false, success: false, code: e.code || 'BAD_REQUEST', error: e.message });
      }
      return handleRouteError(res, e, 'ACTIVITY_LIST_FAILED');
    }
  });

  router.post('/entity', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return res.status(500).json({ ok: false, code: 'SERVER_NOT_CONFIGURED', error: 'Database not configured.' });
      const user = await verifyUser(req);
      const b = req.body || {};

      const entityType = assertCleanString(b.entityType, 'entityType', { required: true, maxLen: 40 });
      const entityId = assertCleanString(b.entityId, 'entityId', { required: true, maxLen: 140 });

      const snap = await db.collection('activity_history').where('entityId', '==', entityId).limit(100).get().catch(() => ({ docs: [] }));
      const items = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((it) => it.entityType === entityType && canUserViewActivity(user, it))
        .sort((a, b2) => String(b2.createdAt || '').localeCompare(String(a.createdAt || '')));

      return res.json({ ok: true, success: true, items });
    } catch (e) {
      if (e?.statusCode) {
        return res.status(e.statusCode).json({ ok: false, success: false, code: e.code || 'BAD_REQUEST', error: e.message });
      }
      return handleRouteError(res, e, 'ENTITY_HISTORY_FAILED');
    }
  });

  return router;
}

module.exports = {
  createActivityRouter,
  recordActivity,
  assertCleanString,
  validateUploadUrlOrData,
  canUserViewActivity,
  sanitizeChanges,
};
