// services/supplyService.ts
// Supplier -> Buyer supply flow. All data via Vercel, Firestore is source of truth.
// Flow: Create -> Share Code/QR -> Buyer fetches by code -> Buyer Receives -> Receipt
import { getAuthSession } from './inventoryService';

const BACKEND_URL = 'https://smartstock-simple-backend.vercel.app';

export interface SupplyItemInput {
  name: string;
  sku?: string;
  barcode?: string;
  size?: string;
  qtySupplied: number;
  price: number;
  cost?: number;
  expiry_date?: string | null;
  batch?: string | null;
}

export interface SupplyInput {
  supplier_name: string;
  supplier_phone?: string;
  buyer_org_id?: string;
  buyer_name: string;
  buyer_phone?: string;
  items: SupplyItemInput[];
  totalQtySupplied: number;
  totalAmount: number;
  supplied_at?: string;
  supplied_by_name?: string;
  driver?: string;
  vehicle?: string;
  notes?: string;
  invoicePhoto?: string | null;
}

export interface ReceivedItemInput {
  name: string;
  sku?: string;
  barcode?: string;
  size?: string;
  qtySupplied: number;
  qtyReceived: number;
  qtyDamaged: number;
  qtyShort: number;
  price: number;
  cost?: number;
  expiry_date?: string | null;
  batch?: string | null;
}

export interface ReceiveInput {
  supplyId: string;
  receivedItems: ReceivedItemInput[];
  received_at?: string;
  received_by_name?: string;
  receiver_org_name?: string;
  receiver_signature?: string | null;
  receiver_invoice_photo?: string | null;
  receiver_notes?: string;
}

async function callBackend(path: string, body: any, needsAuth = true): Promise<any> {
  const { token } = needsAuth ? await getAuthSession() : { token: null };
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

export async function createSupply(input: SupplyInput): Promise<{ success: boolean; supply?: any; error?: string }> {
  try {
    const { user } = await getAuthSession();
    const supplier_org_id = user?.org_id || '';
    if (!supplier_org_id) return { success: false, error: 'Not logged in. Please log in again.' };
    if (!input.buyer_name?.trim()) return { success: false, error: 'Enter buyer name.' };
    if (!input.items || input.items.length === 0) return { success: false, error: 'Add at least one item.' };
    if (!input.totalQtySupplied || input.totalQtySupplied <= 0) return { success: false, error: 'Total qty must be > 0.' };

    const clientId = `supply-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const data = await callBackend('/api/supply/create', {
      ...input,
      supplier_org_id,
      clientId,
    });
    if (!data?.success) return { success: false, error: data?.error || 'Failed to create supply.' };
    return { success: true, supply: data.supply };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Failed to create supply.' };
  }
}

export async function getSupplyByCode(shareCode: string): Promise<{ success: boolean; supply?: any; error?: string }> {
  try {
    if (!shareCode?.trim()) return { success: false, error: 'Enter share code.' };
    const data = await callBackend('/api/supply/get-by-code', { shareCode: shareCode.trim() }, false);
    if (!data?.supply) return { success: false, error: 'Supply not found. Check code.' };
    return { success: true, supply: data.supply };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Failed to fetch supply.' };
  }
}

export async function receiveSupply(input: ReceiveInput): Promise<{ success: boolean; supply?: any; alreadyReceived?: boolean; error?: string }> {
  try {
    const { user } = await getAuthSession();
    if (!user?.org_id) return { success: false, error: 'Not logged in. Please log in again.' };
    if (!input.supplyId) return { success: false, error: 'Missing supply.' };
    if (!input.receivedItems || input.receivedItems.length === 0) return { success: false, error: 'No items to receive.' };

    const clientId = `receive-${input.supplyId}-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const data = await callBackend('/api/supply/receive', {
      ...input,
      clientId,
      received_at: input.received_at || new Date().toISOString(),
    });
    if (!data?.success) return { success: false, error: data?.error || 'Failed to receive supply.' };
    return { success: true, supply: data.supply, alreadyReceived: !!data.alreadyReceived };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Failed to receive supply.' };
  }
}

export async function listSupplies(orgId: string): Promise<any[]> {
  try {
    const data = await callBackend('/api/supply/list', { org_id: orgId });
    return data?.supplies || [];
  } catch {
    return [];
  }
}