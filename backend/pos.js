// backend/pos.js - SmartStock POS POST SALE, Transaction History & Reversals
const express = require('express');
const crypto = require('crypto');
const { recordActivity } = require('./activity');

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function calculatePosTotals(items = [], discount = 0, taxRate = 0, amountPaid) {
  const normalizedItems = (Array.isArray(items) ? items : []).map((it, idx) => {
    const sku = String(it?.sku || '').trim().toUpperCase();
    const qty = Math.max(0, Number(it?.qty ?? it?.quantity ?? 0));
    const unitPrice = Math.max(0, Number(it?.unitPrice ?? it?.price ?? 0));
    const lineTotal = round2(qty * unitPrice);
    return {
      id: String(it?.id || `pos-${idx + 1}`),
      sku,
      name: String(it?.name || sku).trim(),
      barcode: String(it?.barcode || '').trim(),
      qty,
      unitPrice,
      lineTotal,
    };
  });

  const subtotal = round2(normalizedItems.reduce((s, it) => s + it.lineTotal, 0));
  const safeDiscount = round2(Math.min(subtotal, Math.max(0, Number(discount) || 0)));
  const taxable = round2(Math.max(0, subtotal - safeDiscount));
  const safeTaxRate = Math.min(100, Math.max(0, Number(taxRate) || 0));
  const taxAmount = round2((taxable * safeTaxRate) / 100);
  const total = round2(Math.max(0, taxable + taxAmount));
  const paid = amountPaid === undefined || amountPaid === null || amountPaid === ''
    ? total
    : round2(Math.min(total, Math.max(0, Number(amountPaid) || 0)));
  const outstandingBalance = round2(Math.max(0, total - paid));

  return {
    items: normalizedItems,
    subtotal,
    discount: safeDiscount,
    taxRate: safeTaxRate,
    taxAmount,
    total,
    amountPaid: paid,
    outstandingBalance,
  };
}

function genPosCode(prefix) {
  const now = new Date();
  const ym = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${ym}-${rand}`;
}

function sendPosErr(res, status, code, message) {
  return res.status(status).json({
    ok: false,
    success: false,
    code,
    error: message,
    message,
  });
}

function createPosRouter({ getDb, verifyUser, assertOrgMatch, assertBranchAccess, handleRouteError, safeClientDocId, buildHistoryEntry, getPerformerName }) {
  const router = express.Router();

  // POST SALE: Atomic multi-item transaction with idempotency, stock deduction, and receipt generation
  router.post('/post-sale', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendPosErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const b = req.body || {};
      const org_id = assertOrgMatch(user, b.org_id);
      const targetBranch = String(b.branch || user?.profile?.assigned_branch || user?.profile?.branch || 'Main Warehouse').trim();
      assertBranchAccess(user, targetBranch);

      const paymentMethod = String(b.paymentMethod || '').trim();
      if (!paymentMethod) {
        return sendPosErr(res, 400, 'PAYMENT_METHOD_REQUIRED', 'Select a payment method.');
      }

      const calc = calculatePosTotals(b.items, b.discount, b.taxRate, b.amountPaid);
      if (calc.items.length === 0) {
        return sendPosErr(res, 400, 'EMPTY_CART', 'Add at least one product to post a sale.');
      }
      const invalidItem = calc.items.find((it) => !it.sku || it.qty <= 0);
      if (invalidItem) {
        return sendPosErr(res, 400, 'INVALID_LINE_ITEM', 'Every item must have a valid SKU and quantity > 0.');
      }

      if (b.simulatePaymentFailure === true) {
        return sendPosErr(res, 402, 'PAYMENT_FAILED', 'Payment was not confirmed.');
      }

      const clientId = b.clientId ? String(b.clientId).trim() : null;
      const docId = clientId ? safeClientDocId(org_id, `pos_${clientId}`) : db.collection('pos_transactions').doc().id;
      const txnRef = db.collection('pos_transactions').doc(docId);
      const cleanBranch = targetBranch.replace(/\s+/g, '_');
      const now = new Date().toISOString();
      const cashierName = String(b.cashierName || getPerformerName(user) || user.email || 'Cashier').trim();
      const customerName = String(b.customerName || '').trim();

      // Pre-resolve product refs by SKU before transaction
      const prodLookup = new Map();
      for (const it of calc.items) {
        if (!prodLookup.has(it.sku)) {
          const snap = await db.collection('products').where('org_id', '==', org_id).where('sku', '==', it.sku).limit(1).get();
          prodLookup.set(it.sku, snap.empty ? null : snap.docs[0].ref);
        }
      }

      const result = await db.runTransaction(async (t) => {
        const existingSnap = await t.get(txnRef);
        if (existingSnap.exists) {
          return { deduped: true, transaction: { id: existingSnap.id, ...existingSnap.data() } };
        }

        // 1. Read all product & inventory docs first (required before writes in Firestore transactions)
        const readStates = [];
        for (const it of calc.items) {
          const invDocId = `${org_id}_${it.sku}_${cleanBranch}`;
          const invRef = db.collection('inventory').doc(invDocId);
          const invDoc = await t.get(invRef);
          const prodRef = prodLookup.get(it.sku) || null;
          const prodDoc = prodRef ? await t.get(prodRef) : null;

          const curQty = invDoc.exists ? (Number(invDoc.data().quantity) || 0) : 0;
          if (invDoc.exists && curQty < it.qty) {
            const err = new Error(`INSUFFICIENT_STOCK: Only ${curQty} of ${it.name || it.sku} left in ${targetBranch}.`);
            err.statusCode = 400;
            err.code = 'INSUFFICIENT_STOCK';
            throw err;
          }
          readStates.push({ item: it, invRef, invDoc, curQty, prodRef, prodDoc });
        }

        // 2. All checks passed -> perform atomic writes
        const transactionId = genPosCode('TXN');
        const receiptNumber = genPosCode('RCPT-POS');
        const status = calc.outstandingBalance > 0 ? 'Partial' : 'Completed';

        for (const st of readStates) {
          if (st.invDoc.exists) {
            t.update(st.invRef, { quantity: Math.max(0, st.curQty - st.item.qty), updated_at: now });
          }
          if (st.prodRef && st.prodDoc && st.prodDoc.exists) {
            const curSales = Number(st.prodDoc.data().sales_count) || 0;
            t.update(st.prodRef, {
              sales_count: curSales + st.item.qty,
              last_sold_date: now,
              updated_at: now,
            });
          }
          const histRef = db.collection('product_history').doc();
          t.set(histRef, buildHistoryEntry(user, {
            org_id,
            action: 'SOLD',
            productName: st.item.name,
            sku: st.item.sku,
            quantity: st.item.qty,
            branch: targetBranch,
            approved_by_name: cashierName,
            created_at: now,
            clientId: clientId ? `${clientId}_${st.item.sku}` : null,
            details: `POS ${transactionId}: Sold ${st.item.qty} x ${st.item.name} (${paymentMethod}).`,
          }));
        }

        const transaction = {
          id: docId,
          org_id,
          transactionId,
          receiptNumber,
          status,
          branch: targetBranch,
          cashierUid: user.uid,
          cashierName,
          customerName,
          currencySymbol: String(b.currencySymbol || user?.profile?.currency_symbol || '₦').trim(),
          items: calc.items,
          subtotal: calc.subtotal,
          discount: calc.discount,
          taxRate: calc.taxRate,
          taxAmount: calc.taxAmount,
          total: calc.total,
          amountPaid: calc.amountPaid,
          outstandingBalance: calc.outstandingBalance,
          paymentMethod,
          paymentReference: String(b.paymentReference || '').trim(),
          notes: String(b.notes || '').trim(),
          clientId: clientId || null,
          reversals: [],
          createdAt: now,
          updatedAt: now,
        };

        t.set(txnRef, transaction);
        const logRef = db.collection('activity_logs').doc();
        t.set(logRef, {
          org_id,
          action: `POS Sale ${transactionId}: ${calc.items.length} item(s), total ${calc.total}`,
          timestamp: now,
          clientId: clientId || null,
          uid: user.uid,
          approved_by_name: cashierName,
        });

        return { deduped: false, transaction };
      });

      if (!result.deduped) {
        await recordActivity(db, user, {
          orgId: org_id,
          module: 'Inventory',
          action: 'POS_SALE',
          entityType: 'pos_transaction',
          entityId: result.transaction.transactionId,
          entityTitle: `POS Sale ${result.transaction.transactionId}`,
          summary: `POS Sale ${result.transaction.transactionId}: ${result.transaction.items.length} item(s), total ${result.transaction.total}`,
          visibility: 'org',
        });
      }
      return res.json({
        ok: true,
        success: true,
        deduped: !!result.deduped,
        transaction: result.transaction,
      });
    } catch (e) {
      if (e?.statusCode === 400 || e?.statusCode === 402) {
        return sendPosErr(res, e.statusCode, e.code || 'POST_SALE_VALIDATION', e.message);
      }
      return handleRouteError(res, e, 'POST_SALE_FAILED');
    }
  });

  // List POS transactions with optional search & branch filter
  router.post('/transactions/list', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendPosErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const b = req.body || {};
      const org_id = assertOrgMatch(user, b.org_id);
      const search = String(b.search || '').trim().toLowerCase();
      const branchFilter = String(b.branch || '').trim().toLowerCase();

      const snap = await db.collection('pos_transactions').where('org_id', '==', org_id).limit(300).get();
      let transactions = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b2) => String(b2.createdAt || '').localeCompare(String(a.createdAt || '')));

      if (branchFilter) {
        transactions = transactions.filter((t) => String(t.branch || '').toLowerCase() === branchFilter);
      }
      if (search) {
        transactions = transactions.filter((t) => {
          const hay = [
            t.transactionId,
            t.receiptNumber,
            t.cashierName,
            t.customerName,
            t.paymentMethod,
            ...(Array.isArray(t.items) ? t.items.flatMap((it) => [it.name, it.sku]) : []),
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          return hay.includes(search);
        });
      }

      const activeTxns = transactions.filter((t) => t.status !== 'Reversed' && t.status !== 'Refunded');
      const totalRevenue = round2(activeTxns.reduce((s, t) => s + (Number(t.total) || 0), 0));
      const totalOutstanding = round2(activeTxns.reduce((s, t) => s + (Number(t.outstandingBalance) || 0), 0));

      return res.json({
        ok: true,
        success: true,
        transactions,
        stats: {
          count: activeTxns.length,
          totalRevenue,
          totalOutstanding,
        },
      });
    } catch (e) {
      return handleRouteError(res, e, 'POS_TRANSACTIONS_LIST_FAILED');
    }
  });

  // Formal reversal / refund (never silently alters completed transaction)
  router.post('/transactions/reverse', async (req, res) => {
    try {
      const db = getDb();
      if (!db) return sendPosErr(res, 500, 'SERVER_NOT_CONFIGURED', 'Database not configured.');
      const user = await verifyUser(req);
      const b = req.body || {};
      const org_id = assertOrgMatch(user, b.org_id);
      const id = String(b.id || '').trim();
      const reason = String(b.reason || '').trim();
      const reversedByName = String(b.reversedByName || b.approved_by_name || getPerformerName(user) || '').trim();
      const reversalType = b.reversalType === 'Refunded' ? 'Refunded' : 'Reversed';

      if (!id) return sendPosErr(res, 400, 'TRANSACTION_ID_REQUIRED', 'Transaction ID is required.');
      if (!reason) return sendPosErr(res, 400, 'REVERSAL_REASON_REQUIRED', 'Enter a reason for reversal or refund.');
      if (!reversedByName) return sendPosErr(res, 400, 'APPROVAL_NAME_REQUIRED', 'Approval name is required.');

      const txnRef = db.collection('pos_transactions').doc(id);
      const now = new Date().toISOString();

      const updated = await db.runTransaction(async (t) => {
        const snap = await t.get(txnRef);
        if (!snap.exists) {
          const err = new Error('TRANSACTION_NOT_FOUND');
          err.statusCode = 404;
          throw err;
        }
        const existing = snap.data() || {};
        if (String(existing.org_id || '').toUpperCase() !== org_id.toUpperCase()) {
          throw new Error('WRONG_ORG');
        }
        if (existing.status === 'Reversed' || existing.status === 'Refunded') {
          return { deduped: true, transaction: { id: snap.id, ...existing } };
        }

        const cleanBranch = String(existing.branch || 'Main Warehouse').replace(/\s+/g, '_');
        const invReads = [];
        for (const it of Array.isArray(existing.items) ? existing.items : []) {
          const invRef = db.collection('inventory').doc(`${org_id}_${it.sku}_${cleanBranch}`);
          const invDoc = await t.get(invRef);
          invReads.push({ item: it, invRef, invDoc });
        }

        for (const r of invReads) {
          if (r.invDoc.exists) {
            const cur = Number(r.invDoc.data().quantity) || 0;
            t.update(r.invRef, { quantity: cur + (Number(r.item.qty) || 0), updated_at: now });
          }
          const histRef = db.collection('product_history').doc();
          t.set(histRef, buildHistoryEntry(user, {
            org_id,
            action: reversalType.toUpperCase(),
            productName: r.item.name,
            sku: r.item.sku,
            quantity: r.item.qty,
            branch: existing.branch,
            approved_by_name: reversedByName,
            created_at: now,
            details: `${reversalType} ${existing.transactionId}: +${r.item.qty} ${r.item.name}. Reason: ${reason}`,
          }));
        }

        const reversalEntry = {
          at: now,
          type: reversalType,
          reason,
          byUid: user.uid,
          byName: reversedByName,
        };
        const nextTxn = {
          ...existing,
          status: reversalType,
          reversals: [...(Array.isArray(existing.reversals) ? existing.reversals : []), reversalEntry],
          updatedAt: now,
        };
        t.set(txnRef, nextTxn, { merge: true });
        return { deduped: false, transaction: nextTxn };
      });

      if (!updated.deduped) {
        await recordActivity(db, user, {
          orgId: org_id,
          module: 'Inventory',
          action: 'POS_REVERSAL',
          entityType: 'pos_transaction',
          entityId: updated.transaction.transactionId,
          entityTitle: `POS Reversal ${updated.transaction.transactionId}`,
          summary: `${updated.transaction.status} POS Sale ${updated.transaction.transactionId}`,
          visibility: 'org',
        });
      }
      return res.json({ ok: true, success: true, deduped: updated.deduped, transaction: updated.transaction });
    } catch (e) {
      if (e?.statusCode === 404) {
        return sendPosErr(res, 404, 'TRANSACTION_NOT_FOUND', 'Transaction not found.');
      }
      return handleRouteError(res, e, 'TRANSACTION_REVERSAL_FAILED');
    }
  });

  return router;
}

module.exports = {
  createPosRouter,
  calculatePosTotals,
};
