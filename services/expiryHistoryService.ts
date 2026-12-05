import { getAuthSession } from './inventoryService';
import { addToOutbox, adjustInventoryLocal } from './localDb';

const BACKEND_URL = 'https://smartstock-simple-backend.vercel.app';

export type ExpiryAction = 'exchanged' | 'replaced' | 'thrown_away';

export interface ExpiryHistoryItem {
  id: string;
  productName: string;
  sku: string;
  barcode: string;
  supplier: string;
  qty_sold: number;
  qty_expired: number;
  unit_cost: number;
  unit_price: number;
  unit_value_lost: number;
  total_value: number;
  expiry_date: string;
  disposed_at: string;
  action: ExpiryAction;
  notes: string;
  org_id: string;
  created_at: string;
  // HISTORY (Priority 3b)
  approved_by_name?: string;
  performed_by_name?: string;
  receiver_name?: string;
  receiver_branch?: string;
  registered_by_name?: string;
}

export interface ExpiryTotals {
  totalExpiredValue: number;
  totalExchangedValue: number;
  totalReplacedValue: number;
  totalRecoveredValue: number;
  totalThrownAwayValue: number;
  netLoss: number;
  totalUnitsExpired: number;
  totalUnitsExchanged: number;
  totalUnitsReplaced: number;
  totalUnitsThrownAway: number;
  count: number;
}

export function calcTotals(list: ExpiryHistoryItem[]): ExpiryTotals {
  let totalExpiredValue = 0, totalExchangedValue = 0, totalReplacedValue = 0, totalThrownAwayValue = 0;
  let totalUnitsExpired = 0, totalUnitsExchanged = 0, totalUnitsReplaced = 0, totalUnitsThrownAway = 0;
  list.forEach((it) => {
    const v = Number(it.total_value) || 0;
    const q = Number(it.qty_expired) || 0;
    totalExpiredValue += v;
    totalUnitsExpired += q;
    if (it.action === 'exchanged') { totalExchangedValue += v; totalUnitsExchanged += q; }
    else if (it.action === 'replaced') { totalReplacedValue += v; totalUnitsReplaced += q; }
    else { totalThrownAwayValue += v; totalUnitsThrownAway += q; }
  });
  const totalRecoveredValue = totalExchangedValue + totalReplacedValue;
  return {
    totalExpiredValue,
    totalExchangedValue,
    totalReplacedValue,
    totalRecoveredValue,
    totalThrownAwayValue,
    netLoss: totalExpiredValue - totalRecoveredValue,
    totalUnitsExpired,
    totalUnitsExchanged,
    totalUnitsReplaced,
    totalUnitsThrownAway,
    count: list.length,
  };
}

export function actionLabel(a: ExpiryAction): string {
  if (a === 'exchanged') return 'EXCHANGED';
  if (a === 'replaced') return 'REPLACED';
  return 'THROWN AWAY';
}

async function callBackend(path: string, body: any): Promise<any> {
  const { token } = await getAuthSession();
  const res = await fetch(`${BACKEND_URL}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `Backend failed (${res.status})`);
  return data;
}

export async function getSupplierForSku(orgId: string, sku: string): Promise<string> {
  try {
    const cleanSku = String(sku || '').trim().toUpperCase();
    if (!cleanSku) return '';
    const data = await callBackend('/api/history/list', { org_id: orgId });
    const list = (data?.history || data?.items || []) as any[];
    const sorted = [...list].sort((a, b) => String(b.disposed_at || b.created_at || '').localeCompare(String(a.disposed_at || a.created_at || '')));
    const found = sorted.find((r) => String(r.sku || '').toUpperCase() === cleanSku && String(r.supplier || '').trim());
    return found ? String(found.supplier) : '';
  } catch {
    return '';
  }
}

export async function getExpiryHistory(orgId: string): Promise<ExpiryHistoryItem[]> {
  try {
    const data = await callBackend('/api/history/list', { org_id: orgId });
    const raw = (data?.history || data?.items || []) as any[];
    const list = raw
      .filter((r) => r.qty_expired !== undefined || ['exchanged', 'replaced', 'thrown_away'].includes(String(r.action || '').toLowerCase()))
      .map((r) => {
        const qtyExpired = Number(r.qty_expired ?? 0) || 0;
        const unitCost = Number(r.unit_cost ?? 0) || 0;
        const totalValue = Number(r.total_value ?? r.totalValue ?? (qtyExpired * unitCost)) || 0;
        return {
          id: String(r.id || ''),
          productName: String(r.productName || r.product_name || r.name || ''),
          sku: String(r.sku || '').toUpperCase(),
          barcode: String(r.barcode || ''),
          supplier: String(r.supplier || ''),
          qty_sold: Number(r.qty_sold ?? 0) || 0,
          qty_expired: qtyExpired,
          unit_cost: unitCost,
          unit_price: Number(r.unit_price ?? 0) || 0,
          unit_value_lost: Number(r.unit_value_lost ?? unitCost) || 0,
          total_value: totalValue,
          expiry_date: String(r.expiry_date || ''),
          disposed_at: String(r.disposed_at || r.created_at || ''),
          action: (String(r.action || 'thrown_away').toLowerCase() as ExpiryAction),
          notes: String(r.notes || ''),
          org_id: String(r.org_id || orgId),
          created_at: String(r.created_at || r.disposed_at || ''),
          approved_by_name: String(r.approved_by_name || ''),
          performed_by_name: String(r.performed_by_name || r.performedByName || ''),
          receiver_name: String(r.receiver_name || ''),
          receiver_branch: String(r.receiver_branch || ''),
          registered_by_name: String(r.registered_by_name || ''),
        } as ExpiryHistoryItem;
      });
    list.sort((a, b) => String(b.disposed_at || '').localeCompare(String(a.disposed_at || '')));
    return list;
  } catch {
    return [];
  }
}

export async function recordExpiry(input: {
  productId: string;
  productName: string;
  sku: string;
  barcode: string;
  supplier: string;
  qty_sold: number;
  qty_expired: number;
  unit_cost: number;
  unit_price: number;
  expiry_date: string;
  disposed_at: string;
  action: ExpiryAction;
  notes?: string;
  branches: { branch: string; quantity: number }[];
  approved_by_name?: string;
  approvedByName?: string;
  receiver_name?: string;
  receiver_branch?: string;
  registered_by_name?: string;
}): Promise<{ success: boolean; error?: string }> {
  try {
    const { user } = await getAuthSession();
    const orgId = user?.org_id || '';
    if (!orgId) return { success: false, error: 'Not logged in. Please log in again.' };
    if (!input.qty_expired || input.qty_expired <= 0) return { success: false, error: 'Enter qty expired > 0.' };
    if (!input.supplier.trim()) return { success: false, error: 'Enter supplier.' };
    if (!input.action) return { success: false, error: 'Choose Exchanged, Replaced or Thrown Away.' };
    // HISTORY: approval name is REQUIRED - no name, no disposal
    const approvedByName = String((input as any).approved_by_name || (input as any).approvedByName || '').trim();
    if (!approvedByName) return { success: false, error: 'Approval required: Type your full name to approve this disposal.' };

    const total_value = Number(input.qty_expired) * Number(input.unit_cost || 0);
    const now = new Date().toISOString();
    const clientId = `expiry-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const payload = {
      productId: input.productId,
      productName: input.productName,
      sku: input.sku.toUpperCase(),
      barcode: input.barcode || '',
      supplier: input.supplier.trim(),
      qty_sold: Number(input.qty_sold) || 0,
      qty_expired: Number(input.qty_expired),
      unit_cost: Number(input.unit_cost) || 0,
      unit_price: Number(input.unit_price) || 0,
      unit_value_lost: Number(input.unit_cost) || 0,
      total_value,
      expiry_date: input.expiry_date || '',
      disposed_at: input.disposed_at || now.slice(0, 10),
      action: input.action,
      notes: input.notes || '',
      branches: input.branches || [],
      org_id: orgId,
      created_at: now,
      clientId,
      approved_by_name: approvedByName,
      receiver_name: String((input as any).receiver_name || approvedByName || ''),
      receiver_branch: String((input as any).receiver_branch || input.branches?.[0]?.branch || 'Main Warehouse'),
      registered_by_name: String((input as any).registered_by_name || approvedByName || ''),
    };

    try {
      const data = await callBackend('/api/history/disposal', payload);
      if (!data?.success) return { success: false, error: data?.error || 'Failed to save expiry.' };
      return { success: true };
    } catch (netErr: any) {
      const msg = String(netErr?.message || '');
      if (msg.includes('APPROVAL_NAME_REQUIRED')) return { success: false, error: 'Approval required: Type your full name to approve this disposal.' };
      if (msg.includes('Insufficient stock') || msg.includes('WRONG_ORG') || msg.includes('MISSING_SKU') || msg.includes('INVALID_QTY')) {
        return { success: false, error: msg };
      }
      // Real network error only: queue offline WITH the approval name, so history is not lost on sync
      await adjustInventoryLocal(orgId, payload.sku, payload.branches?.[0]?.branch || 'Main Warehouse', -payload.qty_expired).catch(() => {});
      await addToOutbox(orgId, '/api/history/disposal', payload, clientId);
      return { success: true };
    }
  } catch (e: any) {
    let msg = e?.message || 'Failed to save expiry.';
    if (msg.includes('Missing or insufficient') || msg.includes('permission')) {
      msg = 'Missing or insufficient permissions. Check backend rules, then log out and log in again.';
    }
    return { success: false, error: msg };
  }
}