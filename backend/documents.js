// backend/documents.js - SmartStock Invoices & Payment Receipts API
// Enforces Firebase ID token auth, org isolation, server-side financial calculations,
// idempotent clientId handling, immutable issued invoices with correction audit logs,
// and real-payment-only receipt generation.

const express = require('express');
const crypto = require('crypto');
const { recordActivity } = require('./activity');
const { validateCloudinaryMediaUrl } = require('./uploads');

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10MB
const ALLOWED_ATTACHMENT_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

function validateAttachmentFields(body) {
  const b = body || {};
  if (b.attachmentBase64 || b.file_base64 || b.base64) {
    return { ok: false, code: 'VALIDATION_ATTACHMENT_BASE64_FORBIDDEN', error: 'Base64 attachment data is not allowed. Upload file first.' };
  }
  const hasAny = Boolean(b.attachmentUrl || b.attachmentName || b.attachmentType || b.attachmentSize !== undefined && b.attachmentSize !== null);
  if (!hasAny) {
    return { ok: true, present: false, fields: {} };
  }
  const type = String(b.attachmentType || '').trim().toLowerCase();
  if (!ALLOWED_ATTACHMENT_TYPES.has(type)) {
    return { ok: false, code: 'VALIDATION_ATTACHMENT_TYPE_INVALID', error: 'Only PDF, JPG, PNG, and WEBP attachments are supported.' };
  }
  const size = Number(b.attachmentSize);
  if (!Number.isFinite(size) || size <= 0) {
    return { ok: false, code: 'VALIDATION_ATTACHMENT_SIZE_INVALID', error: 'Attachment size must be a positive number.' };
  }
  if (size > MAX_ATTACHMENT_BYTES) {
    return { ok: false, code: 'VALIDATION_ATTACHMENT_TOO_LARGE', error: 'File too large. Maximum size is 10MB.' };
  }
  const url = String(b.attachmentUrl || '').trim();
  const urlCheck = validateCloudinaryMediaUrl(url, { allowPdf: true });
  if (!urlCheck.ok) {
    return { ok: false, code: urlCheck.code || 'VALIDATION_ATTACHMENT_URL_INVALID', error: urlCheck.error };
  }
  const name = String(b.attachmentName || 'attachment').trim().slice(0, 180);
  const publicId = b.attachmentPublicId ? String(b.attachmentPublicId).trim().slice(0, 200) : null;
  const resourceType = b.attachmentResourceType ? String(b.attachmentResourceType).trim().slice(0, 20) : null;
  const deliveryType = b.attachmentDeliveryType ? String(b.attachmentDeliveryType).trim().slice(0, 30) : null;
  const format = b.attachmentFormat ? String(b.attachmentFormat).trim().slice(0, 20) : null;
  return {
    ok: true,
    present: true,
    fields: {
      attachmentUrl: url,
      attachmentName: name,
      attachmentType: type === 'image/jpg' ? 'image/jpeg' : type,
      attachmentSize: size,
      ...(publicId ? { attachmentPublicId: publicId } : {}),
      ...(resourceType ? { attachmentResourceType: resourceType } : {}),
      ...(deliveryType ? { attachmentDeliveryType: deliveryType } : {}),
      ...(format ? { attachmentFormat: format } : {}),
    },
  };
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function calculateInvoiceTotals(items = [], discount = 0, taxRate = 0) {
  const normalizedItems = (Array.isArray(items) ? items : []).map((it, idx) => {
    const quantity = Math.max(0, Number(it?.quantity) || 0);
    const unitPrice = Math.max(0, Number(it?.unitPrice) || 0);
    const lineTotal = round2(quantity * unitPrice);
    return {
      id: String(it?.id || `item-${idx + 1}`),
      sku: String(it?.sku || '').trim().toUpperCase(),
      description: String(it?.description || it?.name || '').trim(),
      quantity,
      unitPrice,
      total: lineTotal,
    };
  });

  const subtotal = round2(normalizedItems.reduce((sum, it) => sum + it.total, 0));
  const safeDiscount = round2(Math.min(subtotal, Math.max(0, Number(discount) || 0)));
  const taxableBase = round2(Math.max(0, subtotal - safeDiscount));
  const safeTaxRate = Math.min(100, Math.max(0, Number(taxRate) || 0));
  const taxAmount = round2((taxableBase * safeTaxRate) / 100);
  const total = round2(Math.max(0, taxableBase + taxAmount));

  return {
    items: normalizedItems,
    subtotal,
    discount: safeDiscount,
    taxRate: safeTaxRate,
    taxAmount,
    total,
  };
}

function generateDocumentNumber(prefix) {
  const now = new Date();
  const ym = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${ym}-${rand}`;
}

function createDocumentsRouter({ getDb, verifyUser, assertOrgMatch, handleRouteError, safeClientDocId }) {
  const router = express.Router();

  // Save or update a Draft invoice (issued invoices are immutable here)
  router.post('/invoices/save-draft', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
      const user = await verifyUser(req);
      const body = req.body || {};
      const org_id = assertOrgMatch(user, body.org_id);

      const customerName = String(body.customerName || '').trim();
      if (!customerName) return res.status(400).json({ ok: false, success: false, code: 'CUSTOMER_NAME_REQUIRED', error: 'Customer/buyer name is required.', message: 'Customer/buyer name is required.' });

      const calc = calculateInvoiceTotals(body.items, body.discount, body.taxRate);
      if (calc.items.length === 0) {
        return res.status(400).json({ ok: false, success: false, code: 'ITEMS_REQUIRED', error: 'Add at least one product or service item.', message: 'Add at least one product or service item.' });
      }
      const badIdx = calc.items.findIndex((it) => !it.description || it.quantity <= 0);
      if (badIdx >= 0) {
        const bad = calc.items[badIdx];
        const msg = !bad.description ? `Item #${badIdx + 1}: Product or service description is required.` : `Item #${badIdx + 1}: Quantity must be greater than 0.`;
        return res.status(400).json({ ok: false, success: false, code: 'INVALID_LINE_ITEMS', error: msg, message: msg });
      }
      const attCheck = validateAttachmentFields(body);
      if (!attCheck.ok) {
        return res.status(400).json({ ok: false, success: false, code: attCheck.code, error: attCheck.error, message: attCheck.error });
      }

      const now = new Date().toISOString();
      const clientId = body.clientId ? String(body.clientId).trim() : null;
      const requestedId = body.id ? String(body.id).trim() : null;
      const docId = requestedId || (clientId ? safeClientDocId(org_id, clientId) : db.collection('invoices').doc().id);
      const invRef = db.collection('invoices').doc(docId);

      const result = await db.runTransaction(async (t) => {
        const existingSnap = await t.get(invRef);
        if (existingSnap.exists) {
          const existing = existingSnap.data() || {};
          if (String(existing.org_id || '').toUpperCase() !== org_id.toUpperCase()) {
            throw new Error('WRONG_ORG');
          }
          if (existing.status && existing.status !== 'Draft') {
            const err = new Error('INVOICE_ALREADY_ISSUED');
            err.statusCode = 409;
            throw err;
          }
          if (clientId && existing.clientId === clientId && !requestedId) {
            return { invoice: { id: existingSnap.id, ...existing }, deduped: true };
          }
        }

        const existingData = existingSnap.exists ? existingSnap.data() : {};
        const invoiceNumber = existingData.invoiceNumber || generateDocumentNumber('INV-DRAFT');
        const invoice = {
          id: docId,
          org_id,
          invoiceNumber,
          status: 'Draft',
          isLocked: false,
          branch: String(body.branch || user?.profile?.assigned_branch || 'Main Warehouse').trim(),
          customerName,
          customerPhone: String(body.customerPhone || '').trim(),
          customerEmail: String(body.customerEmail || '').trim(),
          customerAddress: String(body.customerAddress || '').trim(),
          invoiceDate: String(body.invoiceDate || now.slice(0, 10)).trim(),
          dueDate: String(body.dueDate || '').trim(),
          currencySymbol: String(body.currencySymbol || user?.profile?.currency_symbol || '₦').trim(),
          items: calc.items,
          subtotal: calc.subtotal,
          discount: calc.discount,
          taxRate: calc.taxRate,
          taxAmount: calc.taxAmount,
          total: calc.total,
          amountPaid: 0,
          outstandingBalance: calc.total,
          notes: String(body.notes || '').trim(),
          ...(attCheck.present
            ? attCheck.fields
            : existingData.attachmentUrl
              ? {
                  attachmentUrl: existingData.attachmentUrl,
                  attachmentName: existingData.attachmentName || null,
                  attachmentType: existingData.attachmentType || null,
                  attachmentSize: existingData.attachmentSize || null,
                }
              : {}),
          corrections: Array.isArray(existingData.corrections) ? existingData.corrections : [],
          clientId: clientId || existingData.clientId || null,
          createdByUid: existingData.createdByUid || user.uid,
          updatedByUid: user.uid,
          createdAt: existingData.createdAt || now,
          updatedAt: now,
        };
        t.set(invRef, invoice, { merge: true });
        return { invoice, deduped: false };
      });

      if (!result.deduped) {
        await recordActivity(db, user, {
          orgId: org_id,
          module: 'Invoices',
          action: requestedId ? 'INVOICE_DRAFT_EDITED' : 'INVOICE_DRAFT_CREATED',
          entityType: 'invoice',
          entityId: result.invoice.id,
          entityTitle: `${result.invoice.invoiceNumber} • ${result.invoice.customerName}`,
          summary: `Saved invoice draft ${result.invoice.invoiceNumber} for ${result.invoice.customerName}`,
          visibility: 'org',
        });
      }
      if (!result.deduped) {
        await recordActivity(db, user, {
          orgId: org_id,
          module: 'Invoices',
          action: 'INVOICE_ISSUED',
          entityType: 'invoice',
          entityId: result.invoice.id,
          entityTitle: `${result.invoice.invoiceNumber} • ${result.invoice.customerName}`,
          summary: `Issued invoice ${result.invoice.invoiceNumber} (${result.invoice.currencySymbol}${result.invoice.total})`,
          visibility: 'org',
        });
      }
      return res.json({ ok: true, success: true, invoice: result.invoice, deduped: result.deduped });
    } catch (e) {
      if (e?.statusCode === 409) {
        return res.status(409).json({ ok: false, success: false, error: e.message });
      }
      return handleRouteError(res, e, 'INVOICE_DRAFT_FAILED');
    }
  });

  // Issue an invoice (assigns unique INV-YYYYMM-XXXXXX number, locks document)
  router.post('/invoices/issue', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
      const user = await verifyUser(req);
      const body = req.body || {};
      const org_id = assertOrgMatch(user, body.org_id);
      const issuedByName = String(body.issuedByName || body.approvedByName || user?.profile?.fullName || user?.profile?.name || '').trim();
      if (!issuedByName) return res.status(400).json({ ok: false, success: false, code: 'APPROVAL_NAME_REQUIRED', error: 'Issued / Approved by name is required.', message: 'Issued / Approved by name is required.' });

      const customerName = String(body.customerName || '').trim();
      if (!customerName) return res.status(400).json({ ok: false, success: false, code: 'CUSTOMER_NAME_REQUIRED', error: 'Customer/buyer name is required.', message: 'Customer/buyer name is required.' });

      const calc = calculateInvoiceTotals(body.items, body.discount, body.taxRate);
      if (calc.items.length === 0) {
        return res.status(400).json({ ok: false, success: false, code: 'ITEMS_REQUIRED', error: 'Add at least one product or service item.', message: 'Add at least one product or service item.' });
      }
      const badIdx = calc.items.findIndex((it) => !it.description || it.quantity <= 0 || it.unitPrice <= 0);
      if (badIdx >= 0 || calc.total <= 0) {
        const bad = badIdx >= 0 ? calc.items[badIdx] : null;
        const msg = !bad
          ? 'Invoice total must be greater than 0.'
          : !bad.description
            ? `Item #${badIdx + 1}: Product or service description is required.`
            : bad.quantity <= 0
              ? `Item #${badIdx + 1}: Quantity must be greater than 0.`
              : `Item #${badIdx + 1}: Unit price must be greater than 0.`;
        return res.status(400).json({ ok: false, success: false, code: 'INVALID_LINE_ITEMS', error: msg, message: msg });
      }
      const attCheck = validateAttachmentFields(body);
      if (!attCheck.ok) {
        return res.status(400).json({ ok: false, success: false, code: attCheck.code, error: attCheck.error, message: attCheck.error });
      }

      const now = new Date().toISOString();
      const clientId = body.clientId ? String(body.clientId).trim() : null;
      const requestedId = body.id ? String(body.id).trim() : null;
      const docId = requestedId || (clientId ? safeClientDocId(org_id, clientId) : db.collection('invoices').doc().id);
      const invRef = db.collection('invoices').doc(docId);
      const dedupeRef = clientId ? db.collection('activity_logs').doc(safeClientDocId(org_id, `issue_${clientId}`)) : null;

      const result = await db.runTransaction(async (t) => {
        if (dedupeRef) {
          const d = await t.get(dedupeRef);
          if (d.exists) {
            const snap = await t.get(invRef);
            return { invoice: snap.exists ? { id: snap.id, ...snap.data() } : null, deduped: true };
          }
        }
        const existingSnap = await t.get(invRef);
        const existing = existingSnap.exists ? (existingSnap.data() || {}) : {};
        if (existingSnap.exists && String(existing.org_id || '').toUpperCase() !== org_id.toUpperCase()) {
          throw new Error('WRONG_ORG');
        }
        if (existingSnap.exists && existing.status && existing.status !== 'Draft') {
          return { invoice: { id: existingSnap.id, ...existing }, deduped: true };
        }

        const invoiceNumber = generateDocumentNumber('INV');
        const invoice = {
          id: docId,
          org_id,
          invoiceNumber,
          status: 'Issued',
          isLocked: true,
          branch: String(body.branch || existing.branch || user?.profile?.assigned_branch || 'Main Warehouse').trim(),
          customerName,
          customerPhone: String(body.customerPhone || existing.customerPhone || '').trim(),
          customerEmail: String(body.customerEmail || existing.customerEmail || '').trim(),
          customerAddress: String(body.customerAddress || existing.customerAddress || '').trim(),
          invoiceDate: String(body.invoiceDate || existing.invoiceDate || now.slice(0, 10)).trim(),
          dueDate: String(body.dueDate || existing.dueDate || '').trim(),
          currencySymbol: String(body.currencySymbol || existing.currencySymbol || user?.profile?.currency_symbol || '₦').trim(),
          items: calc.items,
          subtotal: calc.subtotal,
          discount: calc.discount,
          taxRate: calc.taxRate,
          taxAmount: calc.taxAmount,
          total: calc.total,
          amountPaid: 0,
          outstandingBalance: calc.total,
          notes: String(body.notes || existing.notes || '').trim(),
          ...(attCheck.present
            ? attCheck.fields
            : existing.attachmentUrl
              ? {
                  attachmentUrl: existing.attachmentUrl,
                  attachmentName: existing.attachmentName || null,
                  attachmentType: existing.attachmentType || null,
                  attachmentSize: existing.attachmentSize || null,
                }
              : {}),
          corrections: Array.isArray(existing.corrections) ? existing.corrections : [],
          clientId: clientId || existing.clientId || null,
          createdByUid: existing.createdByUid || user.uid,
          issuedByUid: user.uid,
          issuedByName,
          issuedAt: now,
          createdAt: existing.createdAt || now,
          updatedAt: now,
        };
        t.set(invRef, invoice, { merge: true });
        if (dedupeRef) {
          t.set(dedupeRef, { org_id, action: `Issued Invoice ${invoiceNumber}`, timestamp: now, clientId, uid: user.uid });
        }
        return { invoice, deduped: false };
      });

      if (!result.deduped) {
        await recordActivity(db, user, {
          orgId: org_id,
          module: 'Invoices',
          action: requestedId ? 'INVOICE_DRAFT_EDITED' : 'INVOICE_DRAFT_CREATED',
          entityType: 'invoice',
          entityId: result.invoice.id,
          entityTitle: `${result.invoice.invoiceNumber} • ${result.invoice.customerName}`,
          summary: `Saved invoice draft ${result.invoice.invoiceNumber} for ${result.invoice.customerName}`,
          visibility: 'org',
        });
      }
      if (!result.deduped) {
        await recordActivity(db, user, {
          orgId: org_id,
          module: 'Invoices',
          action: 'INVOICE_ISSUED',
          entityType: 'invoice',
          entityId: result.invoice.id,
          entityTitle: `${result.invoice.invoiceNumber} • ${result.invoice.customerName}`,
          summary: `Issued invoice ${result.invoice.invoiceNumber} (${result.invoice.currencySymbol}${result.invoice.total})`,
          visibility: 'org',
        });
      }
      return res.json({ ok: true, success: true, invoice: result.invoice, deduped: result.deduped });
    } catch (e) {
      return handleRouteError(res, e, 'INVOICE_ISSUE_FAILED');
    }
  });

  // Record a formal correction on an issued invoice without erasing audit history
  router.post('/invoices/correct', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
      const user = await verifyUser(req);
      const body = req.body || {};
      const org_id = assertOrgMatch(user, body.org_id);
      const invoiceId = String(body.id || body.invoiceId || '').trim();
      const reason = String(body.reason || '').trim();
      const correctedByName = String(body.correctedByName || user?.profile?.fullName || user?.profile?.name || '').trim();
      if (!invoiceId) return res.status(400).json({ ok: false, error: 'INVOICE_ID_REQUIRED' });
      if (!reason) return res.status(400).json({ ok: false, error: 'CORRECTION_REASON_REQUIRED' });
      if (!correctedByName) return res.status(400).json({ ok: false, error: 'APPROVAL_NAME_REQUIRED' });

      const calc = calculateInvoiceTotals(body.items, body.discount, body.taxRate);
      if (calc.items.length === 0 || calc.total <= 0) {
        return res.status(400).json({ ok: false, error: 'INVALID_LINE_ITEMS' });
      }

      const now = new Date().toISOString();
      const invRef = db.collection('invoices').doc(invoiceId);
      const updated = await db.runTransaction(async (t) => {
        const snap = await t.get(invRef);
        if (!snap.exists) {
          const err = new Error('INVOICE_NOT_FOUND');
          err.statusCode = 404;
          throw err;
        }
        const existing = snap.data() || {};
        if (String(existing.org_id || '').toUpperCase() !== org_id.toUpperCase()) {
          throw new Error('WRONG_ORG');
        }
        if (existing.status === 'Draft') {
          const err = new Error('DRAFT_DOES_NOT_NEED_CORRECTION');
          err.statusCode = 400;
          throw err;
        }
        const amountPaid = round2(Number(existing.amountPaid) || 0);
        if (calc.total < amountPaid) {
          const err = new Error('TOTAL_BELOW_AMOUNT_PAID');
          err.statusCode = 400;
          throw err;
        }
        const outstandingBalance = round2(Math.max(0, calc.total - amountPaid));
        const nextStatus = outstandingBalance === 0 ? 'Paid' : (amountPaid > 0 ? 'PartiallyPaid' : 'Issued');
        const correctionEntry = {
          at: now,
          byUid: user.uid,
          byName: correctedByName,
          reason,
          previousTotal: round2(existing.total),
          newTotal: calc.total,
        };
        const nextInvoice = {
          ...existing,
          items: calc.items,
          subtotal: calc.subtotal,
          discount: calc.discount,
          taxRate: calc.taxRate,
          taxAmount: calc.taxAmount,
          total: calc.total,
          outstandingBalance,
          status: nextStatus,
          corrections: [...(Array.isArray(existing.corrections) ? existing.corrections : []), correctionEntry],
          updatedAt: now,
          updatedByUid: user.uid,
        };
        t.set(invRef, nextInvoice, { merge: true });
        return nextInvoice;
      });

      return res.json({ ok: true, success: true, invoice: updated });
    } catch (e) {
      if (e?.statusCode === 404 || e?.statusCode === 400) {
        return res.status(e.statusCode).json({ ok: false, success: false, error: e.message });
      }
      return handleRouteError(res, e, 'INVOICE_CORRECTION_FAILED');
    }
  });

  router.post('/invoices/list', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
      const user = await verifyUser(req);
      const org_id = assertOrgMatch(user, req.body?.org_id);
      const snap = await db.collection('invoices').where('org_id', '==', org_id).limit(200).get();
      const invoices = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
      return res.json({ ok: true, success: true, invoices });
    } catch (e) {
      return handleRouteError(res, e, 'INVOICES_LIST_FAILED');
    }
  });

  // Create a receipt ONLY for an actual recorded payment
  router.post('/receipts/create', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
      const user = await verifyUser(req);
      const body = req.body || {};
      const org_id = assertOrgMatch(user, body.org_id);

      const amountReceived = round2(Number(body.amountReceived) || 0);
      if (amountReceived <= 0) {
        return res.status(400).json({ ok: false, success: false, code: 'PAYMENT_AMOUNT_REQUIRED', error: 'Amount received must be greater than 0.', message: 'Amount received must be greater than 0.' });
      }
      const payerName = String(body.payerName || '').trim();
      if (!payerName) return res.status(400).json({ ok: false, success: false, code: 'PAYER_NAME_REQUIRED', error: 'Payer/customer name is required.', message: 'Payer/customer name is required.' });
      const paymentMethod = String(body.paymentMethod || '').trim();
      if (!paymentMethod) return res.status(400).json({ ok: false, success: false, code: 'PAYMENT_METHOD_REQUIRED', error: 'Payment method is required.', message: 'Payment method is required.' });
      const recordedByName = String(body.recordedByName || body.approvedByName || user?.profile?.fullName || user?.profile?.name || '').trim();
      if (!recordedByName) return res.status(400).json({ ok: false, success: false, code: 'APPROVAL_NAME_REQUIRED', error: 'Recorded by name is required.', message: 'Recorded by name is required.' });
      const attCheck = validateAttachmentFields(body);
      if (!attCheck.ok) {
        return res.status(400).json({ ok: false, success: false, code: attCheck.code, error: attCheck.error, message: attCheck.error });
      }

      const now = new Date().toISOString();
      const paymentDate = String(body.paymentDate || now.slice(0, 10)).trim();
      const invoiceId = body.invoiceId ? String(body.invoiceId).trim() : '';
      const saleRef = body.saleReference ? String(body.saleReference).trim() : '';
      const clientId = body.clientId ? String(body.clientId).trim() : null;
      const receiptDocId = clientId ? safeClientDocId(org_id, `rcpt_${clientId}`) : db.collection('payment_receipts').doc().id;
      const rcptRef = db.collection('payment_receipts').doc(receiptDocId);

      const result = await db.runTransaction(async (t) => {
        const existingRcpt = await t.get(rcptRef);
        if (existingRcpt.exists) {
          return { receipt: { id: existingRcpt.id, ...existingRcpt.data() }, updatedInvoice: null, deduped: true };
        }

        let linkedInvoiceNumber = String(body.invoiceNumber || '').trim();
        let invoiceTotal = round2(Number(body.expectedTotal) || amountReceived);
        let remainingBalance = 0;
        let updatedInvoice = null;
        let currencySymbol = String(body.currencySymbol || user?.profile?.currency_symbol || '₦').trim();
        let branch = String(body.branch || user?.profile?.assigned_branch || 'Main Warehouse').trim();
        let items = Array.isArray(body.items) ? body.items : [];

        if (invoiceId) {
          const invRef = db.collection('invoices').doc(invoiceId);
          const invSnap = await t.get(invRef);
          if (!invSnap.exists) {
            const err = new Error('INVOICE_NOT_FOUND');
            err.statusCode = 404;
            throw err;
          }
          const inv = invSnap.data() || {};
          if (String(inv.org_id || '').toUpperCase() !== org_id.toUpperCase()) {
            throw new Error('WRONG_ORG');
          }
          if (inv.status === 'Draft') {
            const err = new Error('CANNOT_RECEIPT_DRAFT_INVOICE');
            err.statusCode = 400;
            throw err;
          }
          const currentOutstanding = round2(Number(inv.outstandingBalance ?? inv.total) || 0);
          if (currentOutstanding <= 0 || amountReceived > currentOutstanding) {
            const err = new Error('OVERPAYMENT_NOT_ALLOWED');
            err.statusCode = 400;
            throw err;
          }
          const newAmountPaid = round2((Number(inv.amountPaid) || 0) + amountReceived);
          remainingBalance = round2(Math.max(0, (Number(inv.total) || 0) - newAmountPaid));
          const nextStatus = remainingBalance === 0 ? 'Paid' : 'PartiallyPaid';
          linkedInvoiceNumber = inv.invoiceNumber || linkedInvoiceNumber;
          invoiceTotal = round2(inv.total);
          currencySymbol = inv.currencySymbol || currencySymbol;
          branch = inv.branch || branch;
          items = Array.isArray(inv.items) ? inv.items : items;

          updatedInvoice = {
            ...inv,
            amountPaid: newAmountPaid,
            outstandingBalance: remainingBalance,
            status: nextStatus,
            updatedAt: now,
          };
          t.set(invRef, {
            amountPaid: newAmountPaid,
            outstandingBalance: remainingBalance,
            status: nextStatus,
            updatedAt: now,
          }, { merge: true });
        } else {
          remainingBalance = round2(Math.max(0, invoiceTotal - amountReceived));
        }

        const receiptNumber = generateDocumentNumber('RCPT');
        const receipt = {
          id: receiptDocId,
          org_id,
          receiptNumber,
          invoiceId: invoiceId || null,
          invoiceNumber: linkedInvoiceNumber || null,
          saleReference: saleRef || null,
          branch,
          payerName,
          payerPhone: String(body.payerPhone || '').trim(),
          payerEmail: String(body.payerEmail || '').trim(),
          currencySymbol,
          invoiceTotal,
          amountReceived,
          remainingBalance,
          paymentMethod,
          paymentDate,
          paymentReference: String(body.paymentReference || '').trim(),
          items,
          notes: String(body.notes || '').trim(),
          ...(attCheck.present ? attCheck.fields : {}),
          recordedByUid: user.uid,
          recordedByName,
          clientId: clientId || null,
          createdAt: now,
        };
        t.set(rcptRef, receipt);
        return { receipt, updatedInvoice, deduped: false };
      });

      if (!result.deduped) {
        await recordActivity(db, user, {
          orgId: org_id,
          module: 'Receipts',
          action: 'RECEIPT_CREATED',
          entityType: 'receipt',
          entityId: result.receipt.id,
          entityTitle: `${result.receipt.receiptNumber} • ${result.receipt.payerName}`,
          summary: `Recorded receipt ${result.receipt.receiptNumber} (${result.receipt.currencySymbol}${result.receipt.amountReceived}) from ${result.receipt.payerName}`,
          visibility: 'org',
        });
      }
      return res.json({
        ok: true,
        success: true,
        receipt: result.receipt,
        invoice: result.updatedInvoice,
        deduped: result.deduped,
      });
    } catch (e) {
      if (e?.statusCode === 404 || e?.statusCode === 400) {
        return res.status(e.statusCode).json({ ok: false, success: false, error: e.message });
      }
      return handleRouteError(res, e, 'RECEIPT_CREATE_FAILED');
    }
  });

  router.post('/receipts/list', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return res.status(500).json({ ok: false, error: 'SERVER_NOT_CONFIGURED' });
      const user = await verifyUser(req);
      const org_id = assertOrgMatch(user, req.body?.org_id);
      const snap = await db.collection('payment_receipts').where('org_id', '==', org_id).limit(200).get();
      const receipts = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      return res.json({ ok: true, success: true, receipts });
    } catch (e) {
      return handleRouteError(res, e, 'RECEIPTS_LIST_FAILED');
    }
  });

  return router;
}

module.exports = {
  createDocumentsRouter,
  calculateInvoiceTotals,
  generateDocumentNumber,
};
