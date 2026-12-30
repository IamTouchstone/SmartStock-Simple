// services/lpoService.ts
// LPO - Local Purchase Order for SmartStock.
// Buyer + Supplier transact on the same app, or via public share link.
// Supplier / Buyer WITHOUT SmartStock: they open the link, view PDF, Accept/Decline.
// Downloading the app is OPTIONAL, never compulsory.
// IMPORTANT CONFIGS (do not remove):
// - Per-org isolation: key = smartstock_lpos_<orgId>
// - Approval name REQUIRED for create + every status change, never auto-filled
// - Totals ALWAYS recalculated from items, never trusted from input
// - Status flow enforced: Draft -> Sent -> Accepted -> Delivered -> Invoiced -> Paid
// - Offline-first: AsyncStorage save always happens, backend sync never blocks
// - Share token: random, per LPO, for public link
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getAuthSession } from './inventoryService';
import { APP_DOWNLOAD_URL, SMARTSTOCK_DOWNLOAD_INVITE } from '../constants/config';

export const BACKEND_URL = 'https://smartstock-simple-backend.vercel.app';
export { APP_DOWNLOAD_URL };

export type LpoStatus = 'Draft' | 'Sent' | 'Accepted' | 'Declined' | 'Delivered' | 'Invoiced' | 'Paid';

export interface LpoItem {
  id: string;
  productId?: string;
  name: string;
  size?: string;
  sku?: string;
  barcode?: string;
  quantity: number;
  unitPrice: number;
  total: number;
}

export interface LpoHistoryEntry {
  at: string;
  status: LpoStatus;
  byName: string;
  note: string;
}

export interface Lpo {
  id: string;
  orgId: string;
  lpoNumber: string;
  shareToken: string;
  status: LpoStatus;
  // Buyer = the shop issuing the LPO (from Company Profile)
  buyerName: string;
  buyerAddress: string;
  buyerPhone: string;
  buyerEmail: string;
  buyerRcNumber: string;
  buyerLogoUri: string | null;
  buyerLetterheadUri: string | null;
  // Supplier = who will supply
  supplierName: string;
  supplierPhone: string;
  supplierEmail: string;
  supplierAddress: string;
  supplierIsSmartStockUser: boolean;
  supplierOrgId?: string;
  supplierPhoneOrEmailForLink: string;
  // Order details
  items: LpoItem[];
  subtotal: number;
  deliveryFee: number;
  discount: number;
  grandTotal: number;
  currencySymbol: string;
  deliveryLocation: string;
  deliveryDate: string; // YYYY-MM-DD
  paymentTerms: string;
  notes: string;
  // Invoice (supplier uploads after delivery)
  invoiceNumber: string;
  invoiceUri: string | null;
  invoiceAmount: number;
  // Payment (buyer marks after paying)
  paymentMethod: string;
  paymentDate: string;
  paymentReference: string;
  // Delivery proof
  deliveryProofUri: string | null;
  deliveryNote: string;
  // Approval + history
  createdByName: string;
  approvedByName: string;
  createdAt: string;
  updatedAt: string;
  history: LpoHistoryEntry[];
}

const keyFor = (orgId: string) => `smartstock_lpos_${orgId}`;
const counterKeyFor = (orgId: string) => `smartstock_lpo_counter_${orgId}`;

export const LPO_STATUS_ORDER: LpoStatus[] = ['Draft', 'Sent', 'Accepted', 'Delivered', 'Invoiced', 'Paid'];

export const LPO_ALLOWED_NEXT: Record<LpoStatus, LpoStatus[]> = {
  Draft: ['Sent'],
  Sent: ['Accepted', 'Declined'],
  Accepted: ['Delivered', 'Declined'],
  Declined: [],
  Delivered: ['Invoiced'],
  Invoiced: ['Paid'],
  Paid: [],
};

export function canChangeStatus(from: LpoStatus, to: LpoStatus): boolean {
  return (LPO_ALLOWED_NEXT[from] || []).includes(to);
}

export function calcTotals(items: LpoItem[], deliveryFee: number, discount: number): { subtotal: number; grandTotal: number } {
  const subtotal = (items || []).reduce((sum, it) => {
    const qty = Number(it.quantity) || 0;
    const price = Number(it.unitPrice) || 0;
    return sum + qty * price;
  }, 0);
  const fee = Number(deliveryFee) || 0;
  const disc = Number(discount) || 0;
  const grandTotal = Math.max(0, subtotal + fee - disc);
  return { subtotal, grandTotal };
}

export function makeLpoItem(partial: Partial<LpoItem> & { name: string }): LpoItem {
  const quantity = Number(partial.quantity) || 0;
  const unitPrice = Number(partial.unitPrice) || 0;
  return {
    id: partial.id || `item-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    productId: partial.productId || '',
    name: (partial.name || '').trim(),
    size: (partial.size || '').trim(),
    sku: (partial.sku || '').trim(),
    barcode: (partial.barcode || '').trim(),
    quantity,
    unitPrice,
    total: quantity * unitPrice,
  };
}

function makeShareToken(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function buildShareText(lpo: Lpo, opts?: { includeDownloadInvite?: boolean }): string {
  const sym = lpo.currencySymbol || '₦';
  const itemLines = (lpo.items || [])
    .map(
      (it, i) =>
        `${i + 1}. ${it.name}${it.size ? ` (${it.size})` : ''} — Qty: ${it.quantity} x ${sym}${Number(it.unitPrice || 0).toLocaleString('en-GB')} = ${sym}${Number(it.total || 0).toLocaleString('en-GB')}`
    )
    .join('\n');
  const base = (
    `LOCAL PURCHASE ORDER\n` +
    `LPO Number: ${lpo.lpoNumber}\n` +
    `Buyer: ${lpo.buyerName}\n` +
    `Supplier: ${lpo.supplierName}\n\n` +
    `Items:\n${itemLines || '-'}\n\n` +
    `Total: ${sym}${Number(lpo.grandTotal || 0).toLocaleString('en-GB')}\n` +
    `Delivery Date: ${lpo.deliveryDate || '-'}\n` +
    `Delivery Location: ${lpo.deliveryLocation || '-'}\n` +
    `Payment Terms: ${lpo.paymentTerms || '-'}\n` +
    `Approved By: ${lpo.approvedByName || '-'}`
  );
  if (opts?.includeDownloadInvite) {
    return `${base}\n\n${SMARTSTOCK_DOWNLOAD_INVITE}`;
  }
  return base;
}

async function readAll(orgId: string): Promise<Lpo[]> {
  if (!orgId) return [];
  try {
    const raw = await AsyncStorage.getItem(keyFor(orgId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed as Lpo[];
  } catch {
    return [];
  }
}

async function writeAll(orgId: string, list: Lpo[]): Promise<void> {
  await AsyncStorage.setItem(keyFor(orgId), JSON.stringify(list));
}

export async function getCurrentOrgId(): Promise<string> {
  try {
    const { user } = await getAuthSession();
    return user?.org_id || '';
  } catch {
    return '';
  }
}

export async function getLpos(orgId?: string): Promise<Lpo[]> {
  const id = orgId || (await getCurrentOrgId());
  if (!id) return [];
  const list = await readAll(id);
  return [...list].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

export async function getLpoById(id: string, orgId?: string): Promise<Lpo | null> {
  const org = orgId || (await getCurrentOrgId());
  if (!org || !id) return null;
  const list = await readAll(org);
  return list.find((l) => l.id === id) || null;
}

export async function getLpoByShareToken(lpoNumber: string, shareToken: string): Promise<Lpo | null> {
  // Public link lookup: scan all known orgs is not possible offline, so this checks current org first.
  // The share page (File 5) will also fetch from backend by lpoNumber + token.
  const org = await getCurrentOrgId();
  if (org) {
    const list = await readAll(org);
    const found = list.find((l) => l.lpoNumber === lpoNumber && l.shareToken === shareToken);
    if (found) return found;
  }
  return null;
}
export async function generateNextLpoNumber(orgId: string): Promise<string> {
  const year = new Date().getFullYear();
  let counter = 0;
  try {
    const raw = await AsyncStorage.getItem(counterKeyFor(orgId));
    counter = Number(raw) || 0;
  } catch {}
  // Also check existing LPOs so numbers never duplicate after reinstall / restore
  const existing = await readAll(orgId);
  const maxFromExisting = existing.reduce((max, l) => {
    const m = String(l.lpoNumber || '').match(/LPO-(\d{4})-(\d+)/);
    if (m && Number(m[1]) === year) return Math.max(max, Number(m[2]) || 0);
    return max;
  }, 0);
  const next = Math.max(counter, maxFromExisting) + 1;
  await AsyncStorage.setItem(counterKeyFor(orgId), String(next));
  return `LPO-${year}-${String(next).padStart(3, '0')}`;
}

export interface CreateLpoInput {
  buyerName: string;
  buyerAddress?: string;
  buyerPhone?: string;
  buyerEmail?: string;
  buyerRcNumber?: string;
  buyerLogoUri?: string | null;
  buyerLetterheadUri?: string | null;
  supplierName: string;
  supplierPhone?: string;
  supplierEmail?: string;
  supplierAddress?: string;
  supplierIsSmartStockUser?: boolean;
  supplierOrgId?: string;
  items: Array<Partial<LpoItem> & { name: string }>;
  deliveryFee?: number;
  discount?: number;
  currencySymbol?: string;
  deliveryLocation: string;
  deliveryDate: string;
  paymentTerms: string;
  notes?: string;
}

export async function createLpo(
  input: CreateLpoInput,
  approvedByName: string,
  orgId?: string
): Promise<{ success: boolean; error?: string; lpo?: Lpo }> {
  const approver = (approvedByName || '').trim();
  if (approver.length < 2) return { success: false, error: 'Type your name (at least 2 characters) to approve this LPO.' };
  const org = orgId || (await getCurrentOrgId());
  if (!org) return { success: false, error: 'Not logged in. Please log in again.' };
  if (!input.supplierName.trim()) return { success: false, error: 'Enter supplier name.' };
  if (!input.buyerName.trim()) return { success: false, error: 'Enter buyer company name in Company Profile.' };
  const cleanItems = (input.items || []).map((it) => makeLpoItem(it)).filter((it) => it.name && it.quantity > 0);
  if (cleanItems.length === 0) return { success: false, error: 'Add at least one item with quantity above 0.' };
  if (!input.deliveryLocation.trim()) return { success: false, error: 'Enter delivery location.' };
  if (!input.deliveryDate.trim()) return { success: false, error: 'Enter delivery date.' };
  if (!input.paymentTerms.trim()) return { success: false, error: 'Enter payment terms.' };

  const { subtotal, grandTotal } = calcTotals(cleanItems, input.deliveryFee || 0, input.discount || 0);
  const now = new Date().toISOString();
  const lpoNumber = await generateNextLpoNumber(org);
  const lpo: Lpo = {
    id: `lpo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    orgId: org,
    lpoNumber,
    shareToken: makeShareToken(),
    status: 'Draft',
    buyerName: input.buyerName.trim(),
    buyerAddress: (input.buyerAddress || '').trim(),
    buyerPhone: (input.buyerPhone || '').trim(),
    buyerEmail: (input.buyerEmail || '').trim(),
    buyerRcNumber: (input.buyerRcNumber || '').trim(),
    buyerLogoUri: input.buyerLogoUri ?? null,
    buyerLetterheadUri: input.buyerLetterheadUri ?? null,
    supplierName: input.supplierName.trim(),
    supplierPhone: (input.supplierPhone || '').trim(),
    supplierEmail: (input.supplierEmail || '').trim(),
    supplierAddress: (input.supplierAddress || '').trim(),
    supplierIsSmartStockUser: !!input.supplierIsSmartStockUser,
    supplierOrgId: input.supplierOrgId || '',
    supplierPhoneOrEmailForLink: (input.supplierPhone || input.supplierEmail || '').trim(),
    items: cleanItems,
    subtotal,
    deliveryFee: Number(input.deliveryFee) || 0,
    discount: Number(input.discount) || 0,
    grandTotal,
    currencySymbol: input.currencySymbol || '₦',
    deliveryLocation: input.deliveryLocation.trim(),
    deliveryDate: input.deliveryDate.trim(),
    paymentTerms: input.paymentTerms.trim(),
    notes: (input.notes || '').trim(),
    invoiceNumber: '',
    invoiceUri: null,
    invoiceAmount: 0,
    paymentMethod: '',
    paymentDate: '',
    paymentReference: '',
    deliveryProofUri: null,
    deliveryNote: '',
    createdByName: approver,
    approvedByName: approver,
    createdAt: now,
    updatedAt: now,
    history: [{ at: now, status: 'Draft', byName: approver, note: 'LPO created' }],
  };

  try {
    const list = await readAll(org);
    list.push(lpo);
    await writeAll(org, list);
    // Backend sync is best-effort, never blocks saving
    syncLpoToBackend(lpo).catch(() => {});
    return { success: true, lpo };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Could not save LPO.' };
  }
}

export async function updateLpoDraft(
  lpoId: string,
  patch: Partial<CreateLpoInput>,
  approvedByName: string,
  orgId?: string
): Promise<{ success: boolean; error?: string; lpo?: Lpo }> {
  const approver = (approvedByName || '').trim();
  if (!approver) return { success: false, error: 'Type your full name to approve this change.' };
  const org = orgId || (await getCurrentOrgId());
  if (!org) return { success: false, error: 'Not logged in. Please log in again.' };
  const list = await readAll(org);
  const idx = list.findIndex((l) => l.id === lpoId);
  if (idx === -1) return { success: false, error: 'LPO not found.' };
  const existing = list[idx];
  if (existing.status !== 'Draft') return { success: false, error: 'Only Draft LPOs can be edited. This LPO is already ' + existing.status + '.' };

  const items = patch.items ? patch.items.map((it) => makeLpoItem(it)).filter((it) => it.name && it.quantity > 0) : existing.items;
  if (items.length === 0) return { success: false, error: 'Add at least one item with quantity above 0.' };
  const deliveryFee = patch.deliveryFee !== undefined ? Number(patch.deliveryFee) || 0 : existing.deliveryFee;
  const discount = patch.discount !== undefined ? Number(patch.discount) || 0 : existing.discount;
  const { subtotal, grandTotal } = calcTotals(items, deliveryFee, discount);
  const now = new Date().toISOString();
  const updated: Lpo = {
    ...existing,
    buyerName: (patch.buyerName ?? existing.buyerName).trim(),
    buyerAddress: (patch.buyerAddress ?? existing.buyerAddress).trim(),
    buyerPhone: (patch.buyerPhone ?? existing.buyerPhone).trim(),
    buyerEmail: (patch.buyerEmail ?? existing.buyerEmail).trim(),
    buyerRcNumber: (patch.buyerRcNumber ?? existing.buyerRcNumber).trim(),
    buyerLogoUri: patch.buyerLogoUri ?? existing.buyerLogoUri,
    buyerLetterheadUri: patch.buyerLetterheadUri ?? existing.buyerLetterheadUri,
    supplierName: (patch.supplierName ?? existing.supplierName).trim(),
    supplierPhone: (patch.supplierPhone ?? existing.supplierPhone).trim(),
    supplierEmail: (patch.supplierEmail ?? existing.supplierEmail).trim(),
    supplierAddress: (patch.supplierAddress ?? existing.supplierAddress).trim(),
    supplierIsSmartStockUser: patch.supplierIsSmartStockUser ?? existing.supplierIsSmartStockUser,
    supplierOrgId: patch.supplierOrgId ?? existing.supplierOrgId,
    items,
    subtotal,
    deliveryFee,
    discount,
    grandTotal,
    currencySymbol: patch.currencySymbol || existing.currencySymbol,
    deliveryLocation: (patch.deliveryLocation ?? existing.deliveryLocation).trim(),
    deliveryDate: (patch.deliveryDate ?? existing.deliveryDate).trim(),
    paymentTerms: (patch.paymentTerms ?? existing.paymentTerms).trim(),
    notes: (patch.notes ?? existing.notes).trim(),
    approvedByName: approver,
    updatedAt: now,
    history: [...existing.history, { at: now, status: 'Draft', byName: approver, note: 'LPO edited' }],
  };
  list[idx] = updated;
  await writeAll(org, list);
  syncLpoToBackend(updated).catch(() => {});
  return { success: true, lpo: updated };
}

export async function deleteLpo(lpoId: string, approvedByName: string, orgId?: string): Promise<{ success: boolean; error?: string }> {
  const approver = (approvedByName || '').trim();
  if (!approver) return { success: false, error: 'Type your full name to approve deletion.' };
  const org = orgId || (await getCurrentOrgId());
  if (!org) return { success: false, error: 'Not logged in. Please log in again.' };
  const list = await readAll(org);
  const found = list.find((l) => l.id === lpoId);
  if (!found) return { success: false, error: 'LPO not found.' };
  if (found.status !== 'Draft' && found.status !== 'Declined') {
    return { success: false, error: 'Only Draft or Declined LPOs can be deleted.' };
  }
  await writeAll(org, list.filter((l) => l.id !== lpoId));
  return { success: true };
}
export interface ChangeStatusInput {
  to: LpoStatus;
  byName: string;
  note?: string;
  invoiceNumber?: string;
  invoiceUri?: string | null;
  invoiceAmount?: number;
  paymentMethod?: string;
  paymentDate?: string;
  paymentReference?: string;
  deliveryProofUri?: string | null;
  deliveryNote?: string;
}

export async function changeLpoStatus(
  lpoId: string,
  input: ChangeStatusInput,
  orgId?: string
): Promise<{ success: boolean; error?: string; lpo?: Lpo }> {
  const byName = (input.byName || '').trim();
  if (!byName) return { success: false, error: 'Type your full name to approve this action.' };
  const org = orgId || (await getCurrentOrgId());
  if (!org) return { success: false, error: 'Not logged in. Please log in again.' };
  const list = await readAll(org);
  const idx = list.findIndex((l) => l.id === lpoId);
  if (idx === -1) return { success: false, error: 'LPO not found.' };
  const existing = list[idx];
  if (!canChangeStatus(existing.status, input.to)) {
    return { success: false, error: `Cannot move LPO from ${existing.status} to ${input.to}.` };
  }
  // Guardrails per step - same strictness as Move / Disposal approval
  if (input.to === 'Delivered' && !input.deliveryProofUri && !input.deliveryNote?.trim()) {
    // Delivery proof is strongly recommended but not hard-blocking: supplier may add note instead
    // We keep it soft: require at least a note
    return { success: false, error: 'Add a delivery note or delivery proof photo.' };
  }
  if (input.to === 'Invoiced' && !input.invoiceNumber?.trim()) {
    return { success: false, error: 'Enter invoice number for this LPO.' };
  }
  if (input.to === 'Paid' && !input.paymentMethod?.trim()) {
    return { success: false, error: 'Enter payment method (e.g. Transfer, Cash).' };
  }

  const now = new Date().toISOString();
  const updated: Lpo = {
    ...existing,
    status: input.to,
    approvedByName: byName,
    updatedAt: now,
    invoiceNumber: input.invoiceNumber ?? existing.invoiceNumber,
    invoiceUri: input.invoiceUri ?? existing.invoiceUri,
    invoiceAmount: input.invoiceAmount !== undefined ? Number(input.invoiceAmount) || 0 : existing.invoiceAmount,
    paymentMethod: input.paymentMethod ?? existing.paymentMethod,
    paymentDate: input.paymentDate ?? existing.paymentDate,
    paymentReference: input.paymentReference ?? existing.paymentReference,
    deliveryProofUri: input.deliveryProofUri ?? existing.deliveryProofUri,
    deliveryNote: input.deliveryNote ?? existing.deliveryNote,
    history: [
      ...existing.history,
      { at: now, status: input.to, byName, note: (input.note || '').trim() || `Status changed to ${input.to}` },
    ],
  };
  list[idx] = updated;
  await writeAll(org, list);
  syncLpoToBackend(updated).catch(() => {});
  return { success: true, lpo: updated };
}

// Public / supplier action via share link - no login required on the share page.
// The share page (File 5) calls this after verifying shareToken via backend.
// For local testing, it verifies against the stored LPO.
export async function publicChangeLpoStatus(
  lpoNumber: string,
  shareToken: string,
  input: ChangeStatusInput
): Promise<{ success: boolean; error?: string; lpo?: Lpo }> {
  const byName = (input.byName || '').trim();
  if (!byName) return { success: false, error: 'Type your full name to approve this action.' };
  // Try current org first (supplier may have SmartStock and be logged in)
  const org = await getCurrentOrgId();
  if (org) {
    const list = await readAll(org);
    const found = list.find((l) => l.lpoNumber === lpoNumber && l.shareToken === shareToken);
    if (found) return changeLpoStatus(found.id, input, org);
  }
  // If not found locally, backend will handle it - share page must call backend directly.
  return { success: false, error: 'LPO not found locally. Open the share link to update via backend.' };
}

// Best-effort backend sync - never throws, never blocks local save.
// Backend may not have /api/lpo yet - if it 404s, local save still stands.
async function syncLpoToBackend(lpo: Lpo): Promise<void> {
  try {
    const { token } = await getAuthSession();
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);
    try {
      await fetch(`${BACKEND_URL}/api/lpo`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ lpo }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutId);
    }
  } catch {}
}

export function filterLposByStatus(list: Lpo[], status: LpoStatus | 'All'): Lpo[] {
  if (status === 'All') return list;
  return list.filter((l) => l.status === status);
}

export function getLpoCounts(list: Lpo[]): Record<LpoStatus | 'All', number> {
  const counts: Record<string, number> = { All: list.length, Draft: 0, Sent: 0, Accepted: 0, Declined: 0, Delivered: 0, Invoiced: 0, Paid: 0 };
  for (const l of list) {
    counts[l.status] = (counts[l.status] || 0) + 1;
  }
  return counts as Record<LpoStatus | 'All', number>;
}