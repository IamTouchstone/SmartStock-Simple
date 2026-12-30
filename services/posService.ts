import AsyncStorage from '@react-native-async-storage/async-storage';
import { BACKEND_URL, getAuthSession } from './inventoryService';
import { addToOutbox, adjustInventoryLocal } from './localDb';

export type PosSyncStatus = 'pending_sync' | 'server_confirmed';
export type PosTransactionStatus = 'Completed' | 'Partial' | 'Reversed' | 'Refunded' | 'Pending';

export interface PosLineItem {
  id: string;
  sku: string;
  name: string;
  barcode?: string;
  qty: number;
  unitPrice: number;
  lineTotal: number;
}

export interface PosReversalEntry {
  at: string;
  type: 'Reversed' | 'Refunded';
  reason: string;
  byUid: string;
  byName: string;
}

export interface PosTransactionRecord {
  id: string;
  org_id: string;
  transactionId: string;
  receiptNumber: string;
  status: PosTransactionStatus;
  syncStatus: PosSyncStatus;
  branch: string;
  cashierUid?: string;
  cashierName: string;
  customerName?: string;
  currencySymbol: string;
  items: PosLineItem[];
  subtotal: number;
  discount: number;
  taxRate: number;
  taxAmount: number;
  total: number;
  amountPaid: number;
  outstandingBalance: number;
  paymentMethod: string;
  paymentReference?: string;
  notes?: string;
  clientId?: string | null;
  reversals?: PosReversalEntry[];
  createdAt: string;
  updatedAt: string;
}

export const POS_PAYMENT_METHODS = ['Cash', 'Bank Transfer', 'POS / Card', 'Mobile Money', 'Credit / Partial'] as const;

const txnCacheKey = (orgId: string, uid: string) => `smartstock_pos_txns_${orgId}_${uid}`;

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function calculatePosTotals(
  items: Array<{ id?: string; sku: string; name: string; barcode?: string; qty: number; unitPrice: number }>,
  discount = 0,
  taxRate = 0,
  amountPaid?: number
) {
  const normalized: PosLineItem[] = (Array.isArray(items) ? items : []).map((it, idx) => {
    const qty = Math.max(0, Number(it.qty) || 0);
    const unitPrice = Math.max(0, Number(it.unitPrice) || 0);
    return {
      id: String(it.id || `pos-${idx + 1}`),
      sku: String(it.sku || '').trim().toUpperCase(),
      name: String(it.name || it.sku || '').trim(),
      barcode: String(it.barcode || '').trim(),
      qty,
      unitPrice,
      lineTotal: round2(qty * unitPrice),
    };
  });
  const subtotal = round2(normalized.reduce((s, it) => s + it.lineTotal, 0));
  const safeDiscount = round2(Math.min(subtotal, Math.max(0, Number(discount) || 0)));
  const taxable = round2(Math.max(0, subtotal - safeDiscount));
  const safeTaxRate = Math.min(100, Math.max(0, Number(taxRate) || 0));
  const taxAmount = round2((taxable * safeTaxRate) / 100);
  const total = round2(Math.max(0, taxable + taxAmount));
  const paid = amountPaid === undefined || amountPaid === null || Number.isNaN(Number(amountPaid))
    ? total
    : round2(Math.min(total, Math.max(0, Number(amountPaid) || 0)));
  const outstandingBalance = round2(Math.max(0, total - paid));

  return {
    items: normalized,
    subtotal,
    discount: safeDiscount,
    taxRate: safeTaxRate,
    taxAmount,
    total,
    amountPaid: paid,
    outstandingBalance,
  };
}

async function readLocalTxns(orgId: string, uid: string): Promise<PosTransactionRecord[]> {
  try {
    const raw = await AsyncStorage.getItem(txnCacheKey(orgId, uid));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function upsertLocalTxn(orgId: string, uid: string, txn: PosTransactionRecord): Promise<void> {
  const list = await readLocalTxns(orgId, uid);
  const idx = list.findIndex((t) => t.id === txn.id || (txn.clientId && t.clientId === txn.clientId));
  const next = idx >= 0 ? list.map((t, i) => (i === idx ? txn : t)) : [txn, ...list];
  await AsyncStorage.setItem(txnCacheKey(orgId, uid), JSON.stringify(next)).catch(() => {});
}

export async function postPosSale(input: {
  org_id?: string;
  branch?: string;
  items: Array<{ sku: string; name: string; barcode?: string; qty: number; unitPrice: number }>;
  discount?: number;
  taxRate?: number;
  amountPaid?: number;
  paymentMethod: string;
  paymentReference?: string;
  customerName?: string;
  cashierName?: string;
  currencySymbol?: string;
  notes?: string;
  clientId?: string;
  isOnline?: boolean;
}): Promise<{
  success: boolean;
  offline?: boolean;
  deduped?: boolean;
  transaction?: PosTransactionRecord;
  error?: string;
}> {
  const { token, user } = await getAuthSession();
  const org = String(input.org_id || user?.org_id || '').trim();
  const uid = String(user?.uid || user?.id || 'local').trim();
  if (!org) return { success: false, error: 'Not logged in. Please log in again.' };

  if (!String(input.paymentMethod || '').trim()) {
    return { success: false, error: 'Select a payment method.' };
  }

  const calc = calculatePosTotals(input.items, input.discount, input.taxRate, input.amountPaid);
  if (calc.items.length === 0 || calc.items.some((it) => !it.sku || it.qty <= 0)) {
    return { success: false, error: 'Add at least one valid product with quantity > 0.' };
  }

  const branch = String(input.branch || user?.assigned_branch || user?.branch || 'Main Warehouse').trim();
  const cashierName = String(input.cashierName || user?.fullName || user?.name || user?.email || 'Cashier').trim();
  const currencySymbol = String(input.currencySymbol || user?.currency_symbol || '₦').trim();
  const clientId = input.clientId || `pos-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;

  const payload = {
    org_id: org,
    branch,
    items: calc.items,
    discount: calc.discount,
    taxRate: calc.taxRate,
    amountPaid: calc.amountPaid,
    paymentMethod: input.paymentMethod.trim(),
    paymentReference: String(input.paymentReference || '').trim(),
    customerName: String(input.customerName || '').trim(),
    cashierName,
    currencySymbol,
    notes: String(input.notes || '').trim(),
    clientId,
  };

  const queueOffline = async (): Promise<{
    success: boolean;
    offline: boolean;
    transaction: PosTransactionRecord;
  }> => {
    for (const it of calc.items) {
      await adjustInventoryLocal(org, it.sku, branch, -it.qty).catch(() => {});
    }
    await addToOutbox(org, '/api/pos/post-sale', payload, clientId);
    const now = new Date().toISOString();
    const pendingTxn: PosTransactionRecord = {
      id: clientId,
      org_id: org,
      transactionId: 'PENDING SYNC',
      receiptNumber: 'PENDING SYNC',
      status: 'Pending',
      syncStatus: 'pending_sync',
      branch,
      cashierUid: uid,
      cashierName,
      customerName: payload.customerName,
      currencySymbol,
      items: calc.items,
      subtotal: calc.subtotal,
      discount: calc.discount,
      taxRate: calc.taxRate,
      taxAmount: calc.taxAmount,
      total: calc.total,
      amountPaid: calc.amountPaid,
      outstandingBalance: calc.outstandingBalance,
      paymentMethod: payload.paymentMethod,
      paymentReference: payload.paymentReference,
      notes: payload.notes,
      clientId,
      reversals: [],
      createdAt: now,
      updatedAt: now,
    };
    await upsertLocalTxn(org, uid, pendingTxn);
    return { success: true, offline: true, transaction: pendingTxn };
  };

  if (input.isOnline === false || !token) {
    return await queueOffline();
  }

  const path = '/api/pos/post-sale';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.transaction) {
      const confirmed: PosTransactionRecord = {
        ...data.transaction,
        syncStatus: 'server_confirmed',
      };
      for (const it of calc.items) {
        await adjustInventoryLocal(org, it.sku, branch, -it.qty).catch(() => {});
      }
      await upsertLocalTxn(org, uid, confirmed);
      return { success: true, offline: false, deduped: !!data.deduped, transaction: confirmed };
    }
    // 4xx validation / payment failure / insufficient stock -> fail loudly, do NOT deduct or queue
    if (res.status >= 400 && res.status < 500) {
      const code = String(data?.code || data?.error || `HTTP_${res.status}`);
      console.error(`[POS API] POST ${path} -> ${res.status} (${code})`);
      return { success: false, error: String(data?.message || data?.error || `Sale rejected (${res.status})`) };
    }
    console.error(`[POS API] POST ${path} -> ${res.status} (SERVER_ERROR)`);
    return { success: false, error: String(data?.message || data?.error || `Server error (${res.status})`) };
  } catch {
    console.error(`[POS API] POST ${path} -> NETWORK_ERROR, queuing offline`);
    return await queueOffline();
  }
}

export async function listPosTransactions(
  orgId?: string,
  search?: string
): Promise<{
  success: boolean;
  transactions: PosTransactionRecord[];
  stats: { count: number; totalRevenue: number; totalOutstanding: number };
  error?: string;
}> {
  const { token, user } = await getAuthSession();
  const org = String(orgId || user?.org_id || '').trim();
  const uid = String(user?.uid || user?.id || 'local').trim();
  if (!org) return { success: false, transactions: [], stats: { count: 0, totalRevenue: 0, totalOutstanding: 0 } };

  const local = await readLocalTxns(org, uid);
  const filterLocal = (list: PosTransactionRecord[]) => {
    const q = String(search || '').trim().toLowerCase();
    if (!q) return list;
    return list.filter((t) =>
      [t.transactionId, t.receiptNumber, t.cashierName, t.customerName, t.paymentMethod, ...(t.items || []).map((i) => i.name)]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q)
    );
  };

  if (!token) {
    const filtered = filterLocal(local);
    return { success: true, transactions: filtered, stats: { count: filtered.length, totalRevenue: 0, totalOutstanding: 0 } };
  }

  try {
    const res = await fetch(`${BACKEND_URL}/api/pos/transactions/list`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ org_id: org, search: search || '' }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && Array.isArray(data?.transactions)) {
      const serverList: PosTransactionRecord[] = data.transactions.map((t: PosTransactionRecord) => ({
        ...t,
        syncStatus: 'server_confirmed' as PosSyncStatus,
      }));
      const serverClientIds = new Set(serverList.map((t) => t.clientId).filter(Boolean));
      const pendingLocal = local.filter(
        (l) => l.syncStatus === 'pending_sync' && (!l.clientId || !serverClientIds.has(l.clientId))
      );
      const merged = [...filterLocal(pendingLocal), ...serverList];
      if (!search) {
        await AsyncStorage.setItem(txnCacheKey(org, uid), JSON.stringify(merged)).catch(() => {});
      }
      return {
        success: true,
        transactions: merged,
        stats: data.stats || { count: serverList.length, totalRevenue: 0, totalOutstanding: 0 },
      };
    }
  } catch {}

  const filtered = filterLocal(local);
  return { success: true, transactions: filtered, stats: { count: filtered.length, totalRevenue: 0, totalOutstanding: 0 } };
}

export async function reversePosTransaction(input: {
  id: string;
  org_id?: string;
  reason: string;
  reversedByName: string;
  reversalType?: 'Reversed' | 'Refunded';
}): Promise<{ success: boolean; transaction?: PosTransactionRecord; error?: string }> {
  const { token, user } = await getAuthSession();
  const org = String(input.org_id || user?.org_id || '').trim();
  const uid = String(user?.uid || user?.id || 'local').trim();
  if (!org || !token) return { success: false, error: 'Internet connection and login required to reverse a sale.' };

  try {
    const res = await fetch(`${BACKEND_URL}/api/pos/transactions/reverse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...input, org_id: org }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.transaction) {
      const updated: PosTransactionRecord = { ...data.transaction, syncStatus: 'server_confirmed' };
      await upsertLocalTxn(org, uid, updated);
      return { success: true, transaction: updated };
    }
    return { success: false, error: data?.message || data?.error || 'Could not reverse transaction.' };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Network error reversing transaction.' };
  }
}
