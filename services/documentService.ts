import AsyncStorage from '@react-native-async-storage/async-storage';
import { BACKEND_URL, getAuthSession, uploadAttachmentFileToCloudinary } from './inventoryService';

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const ALLOWED_ATTACHMENT_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
] as const;

export interface PendingAttachmentFile {
  uri: string;
  name: string;
  type: string;
  size: number;
}

export function hasRealUploadedAttachment(doc?: {
  attachmentUrl?: string | null;
  attachmentPublicId?: string | null;
  attachmentResourceType?: string | null;
  attachmentDeliveryType?: string | null;
} | null): boolean {
  if (!doc || !doc.attachmentUrl || !String(doc.attachmentUrl).trim().startsWith('https://')) {
    return false;
  }
  if (doc.attachmentPublicId || doc.attachmentResourceType || doc.attachmentDeliveryType) {
    return true;
  }
  // Legacy image/upload PDF URLs remain tappable so the user sees the friendly re-upload message
  const lower = String(doc.attachmentUrl).toLowerCase();
  return lower.includes('/image/upload/') && lower.endsWith('.pdf');
}

export function validateAttachmentSelection(file: { name?: string; type?: string; size?: number }): string | null {
  const mime = String(file?.type || '').trim().toLowerCase();
  if (!ALLOWED_ATTACHMENT_TYPES.includes(mime as any)) {
    return 'Only PDF, JPG, PNG, and WEBP files are supported.';
  }
  const size = Number(file?.size) || 0;
  if (size <= 0) {
    return 'Selected file is empty.';
  }
  if (size > MAX_ATTACHMENT_BYTES) {
    return 'File too large. Maximum size is 10MB.';
  }
  return null;
}

export type DocumentSyncStatus = 'local_draft' | 'pending_sync' | 'server_confirmed';
export type InvoiceStatus = 'Draft' | 'Issued' | 'PartiallyPaid' | 'Paid';

export interface InvoiceLineItem {
  id: string;
  sku?: string;
  description: string;
  quantity: number;
  unitPrice: number;
  total: number;
}

export interface InvoiceCorrection {
  at: string;
  byUid: string;
  byName: string;
  reason: string;
  previousTotal: number;
  newTotal: number;
}

export interface InvoiceRecord {
  id: string;
  org_id: string;
  invoiceNumber: string;
  status: InvoiceStatus;
  isLocked: boolean;
  syncStatus?: DocumentSyncStatus;
  branch: string;
  customerName: string;
  customerPhone?: string;
  customerEmail?: string;
  customerAddress?: string;
  invoiceDate: string;
  dueDate?: string;
  currencySymbol: string;
  items: InvoiceLineItem[];
  subtotal: number;
  discount: number;
  taxRate: number;
  taxAmount: number;
  total: number;
  amountPaid: number;
  outstandingBalance: number;
  notes?: string;
  attachmentUrl?: string | null;
  attachmentName?: string | null;
  attachmentType?: string | null;
  attachmentSize?: number | null;
  corrections?: InvoiceCorrection[];
  issuedByName?: string;
  issuedAt?: string;
  clientId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentReceiptRecord {
  id: string;
  org_id: string;
  receiptNumber: string;
  invoiceId?: string | null;
  invoiceNumber?: string | null;
  saleReference?: string | null;
  branch: string;
  payerName: string;
  payerPhone?: string;
  payerEmail?: string;
  currencySymbol: string;
  invoiceTotal: number;
  amountReceived: number;
  remainingBalance: number;
  paymentMethod: string;
  paymentDate: string;
  paymentReference?: string;
  items?: InvoiceLineItem[];
  notes?: string;
  attachmentUrl?: string | null;
  attachmentName?: string | null;
  attachmentType?: string | null;
  attachmentSize?: number | null;
  recordedByName: string;
  syncStatus?: DocumentSyncStatus;
  clientId?: string | null;
  createdAt: string;
}

const invoicesKeyFor = (orgId: string) => `smartstock_invoices_local_${orgId}`;
const receiptsKeyFor = (orgId: string) => `smartstock_receipts_local_${orgId}`;

function formatDocumentApiError(
  method: string,
  path: string,
  status: number,
  data: any,
  actionLabel: string
): string {
  const code = String(data?.code || data?.error || `HTTP_${status}`);
  const backendMsg = String(data?.message || data?.error || '').trim();
  console.error(`[Documents API] ${method} ${path} -> ${status} (${code})`);

  if (status === 404) {
    return `${actionLabel} (404): ${backendMsg && !backendMsg.startsWith('<') ? backendMsg : 'Route not found. Backend deployment may be out of date.'}`;
  }
  if (status === 401) {
    return `${actionLabel} (401): Session expired, please log in again.`;
  }
  if (status === 403) {
    return `${actionLabel} (403): ${backendMsg || 'Access denied for this organization.'}`;
  }
  if (status === 400 || status === 409) {
    return backendMsg || `${actionLabel} (${status}): Invalid input.`;
  }
  return `${actionLabel} (${status}): ${backendMsg || 'Server error.'}`;
}

export function validateInvoiceItemsInput(
  items: Array<{ description?: string; quantity?: number; unitPrice?: number }>,
  requirePositivePrice: boolean
): string | null {
  if (!Array.isArray(items) || items.length === 0) {
    return 'Add at least one product or service item.';
  }
  for (let i = 0; i < items.length; i++) {
    const it = items[i] || {};
    if (!String(it.description || '').trim()) {
      return `Item #${i + 1}: Product or service description is required.`;
    }
    if ((Number(it.quantity) || 0) <= 0) {
      return `Item #${i + 1}: Quantity must be greater than 0.`;
    }
    if (requirePositivePrice && (Number(it.unitPrice) || 0) <= 0) {
      return `Item #${i + 1}: Unit price must be greater than 0.`;
    }
    if ((Number(it.unitPrice) || 0) < 0) {
      return `Item #${i + 1}: Unit price cannot be negative.`;
    }
  }
  return null;
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function calculateInvoiceTotals(
  items: Array<{ id?: string; sku?: string; description: string; quantity: number; unitPrice: number }>,
  discount = 0,
  taxRate = 0
) {
  const normalized: InvoiceLineItem[] = (Array.isArray(items) ? items : []).map((it, idx) => {
    const quantity = Math.max(0, Number(it?.quantity) || 0);
    const unitPrice = Math.max(0, Number(it?.unitPrice) || 0);
    return {
      id: String(it?.id || `item-${idx + 1}`),
      sku: String(it?.sku || '').trim().toUpperCase(),
      description: String(it?.description || '').trim(),
      quantity,
      unitPrice,
      total: round2(quantity * unitPrice),
    };
  });
  const subtotal = round2(normalized.reduce((s, it) => s + it.total, 0));
  const safeDiscount = round2(Math.min(subtotal, Math.max(0, Number(discount) || 0)));
  const taxable = round2(Math.max(0, subtotal - safeDiscount));
  const safeTaxRate = Math.min(100, Math.max(0, Number(taxRate) || 0));
  const taxAmount = round2((taxable * safeTaxRate) / 100);
  const total = round2(Math.max(0, taxable + taxAmount));
  return { items: normalized, subtotal, discount: safeDiscount, taxRate: safeTaxRate, taxAmount, total };
}

function genClientId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;
}

async function readLocalList<T>(key: string): Promise<T[]> {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function upsertLocalItem<T extends { id: string }>(key: string, item: T): Promise<void> {
  const list = await readLocalList<T>(key);
  const idx = list.findIndex((x) => x.id === item.id);
  const next = idx >= 0 ? list.map((x, i) => (i === idx ? item : x)) : [item, ...list];
  await AsyncStorage.setItem(key, JSON.stringify(next));
}

export async function listInvoices(orgId?: string): Promise<InvoiceRecord[]> {
  const { token, user } = await getAuthSession();
  const org = String(orgId || user?.org_id || '').trim();
  if (!org) return [];

  const local = await readLocalList<InvoiceRecord>(invoicesKeyFor(org));
  if (!token) return local;

  try {
    const res = await fetch(`${BACKEND_URL}/api/documents/invoices/list`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ org_id: org }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && Array.isArray(data?.invoices)) {
      const serverList: InvoiceRecord[] = data.invoices.map((inv: InvoiceRecord) => ({
        ...inv,
        syncStatus: 'server_confirmed' as DocumentSyncStatus,
      }));
      const serverIds = new Set(serverList.map((i) => i.id));
      const unsyncedLocal = local.filter((l) => !serverIds.has(l.id) && l.syncStatus !== 'server_confirmed');
      const merged = [...unsyncedLocal, ...serverList].sort((a, b) =>
        String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''))
      );
      await AsyncStorage.setItem(invoicesKeyFor(org), JSON.stringify(merged)).catch(() => {});
      return merged;
    }
  } catch {}

  return local;
}

export async function getInvoiceById(id: string, orgId?: string): Promise<InvoiceRecord | null> {
  const all = await listInvoices(orgId);
  return all.find((i) => i.id === id) || null;
}

export async function saveInvoiceDraft(input: {
  id?: string;
  org_id?: string;
  branch?: string;
  customerName: string;
  customerPhone?: string;
  customerEmail?: string;
  customerAddress?: string;
  invoiceDate?: string;
  dueDate?: string;
  currencySymbol?: string;
  items: Array<{ id?: string; sku?: string; description: string; quantity: number; unitPrice: number }>;
  discount?: number;
  taxRate?: number;
  notes?: string;
  pendingAttachment?: PendingAttachmentFile | null;
  attachmentUrl?: string | null;
  attachmentName?: string | null;
  attachmentType?: string | null;
  attachmentSize?: number | null;
  clientId?: string;
}): Promise<{ success: boolean; invoice?: InvoiceRecord; offline?: boolean; error?: string }> {
  const { token, user } = await getAuthSession();
  const org = String(input.org_id || user?.org_id || '').trim();
  if (!org) return { success: false, error: 'Not logged in. Please log in again.' };
  if (!String(input.customerName || '').trim()) return { success: false, error: 'Customer/buyer name is required.' };

  const itemErr = validateInvoiceItemsInput(input.items, false);
  if (itemErr) return { success: false, error: itemErr };
  if (input.pendingAttachment) {
    const attErr = validateAttachmentSelection(input.pendingAttachment);
    if (attErr) return { success: false, error: attErr };
  }
  const calc = calculateInvoiceTotals(input.items, input.discount, input.taxRate);

  const now = new Date().toISOString();
  const clientId = input.clientId || genClientId('inv-draft');
  const localId = input.id || clientId;
  const localDraft: InvoiceRecord = {
    id: localId,
    org_id: org,
    invoiceNumber: 'DRAFT (Local)',
    status: 'Draft',
    isLocked: false,
    syncStatus: 'local_draft',
    branch: String(input.branch || user?.assigned_branch || 'Main Warehouse').trim(),
    customerName: input.customerName.trim(),
    customerPhone: String(input.customerPhone || '').trim(),
    customerEmail: String(input.customerEmail || '').trim(),
    customerAddress: String(input.customerAddress || '').trim(),
    invoiceDate: String(input.invoiceDate || now.slice(0, 10)).trim(),
    dueDate: String(input.dueDate || '').trim(),
    currencySymbol: String(input.currencySymbol || user?.currency_symbol || '₦').trim(),
    items: calc.items,
    subtotal: calc.subtotal,
    discount: calc.discount,
    taxRate: calc.taxRate,
    taxAmount: calc.taxAmount,
    total: calc.total,
    amountPaid: 0,
    outstandingBalance: calc.total,
    notes: String(input.notes || '').trim(),
    clientId,
    createdAt: now,
    updatedAt: now,
  };

  if (!token) {
    await upsertLocalItem(invoicesKeyFor(org), localDraft);
    return { success: true, offline: true, invoice: localDraft };
  }

  let attachmentFields: Record<string, any> = {};
  if (input.pendingAttachment) {
    try {
      attachmentFields = await uploadAttachmentFileToCloudinary(
        org,
        input.pendingAttachment.uri,
        input.pendingAttachment.name,
        input.pendingAttachment.type
      );
    } catch (upErr: any) {
      return { success: false, error: `Attachment upload failed: ${upErr?.message || 'Upload error'}` };
    }
  } else if (input.attachmentUrl) {
    attachmentFields = {
      attachmentUrl: input.attachmentUrl,
      attachmentName: input.attachmentName || 'attachment',
      attachmentType: input.attachmentType || 'application/pdf',
      attachmentSize: input.attachmentSize || 0,
    };
  }

  const draftPath = '/api/documents/invoices/save-draft';
  try {
    const { pendingAttachment: _ignored, ...restInput } = input;
    const res = await fetch(`${BACKEND_URL}${draftPath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...restInput, ...attachmentFields, org_id: org, clientId }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.invoice) {
      const confirmed: InvoiceRecord = { ...data.invoice, syncStatus: 'server_confirmed' };
      await upsertLocalItem(invoicesKeyFor(org), confirmed);
      return { success: true, offline: false, invoice: confirmed };
    }
    if (res.status >= 400 && res.status < 500) {
      return { success: false, error: formatDocumentApiError('POST', draftPath, res.status, data, 'Could not save invoice draft') };
    }
    console.error(`[Documents API] POST ${draftPath} -> ${res.status} (SERVER_ERROR)`);
  } catch {
    console.error(`[Documents API] POST ${draftPath} -> NETWORK_ERROR`);
  }

  await upsertLocalItem(invoicesKeyFor(org), localDraft);
  return { success: true, offline: true, invoice: localDraft };
}

export async function issueInvoice(input: {
  id?: string;
  org_id?: string;
  branch?: string;
  customerName: string;
  customerPhone?: string;
  customerEmail?: string;
  customerAddress?: string;
  invoiceDate?: string;
  dueDate?: string;
  currencySymbol?: string;
  items: Array<{ id?: string; sku?: string; description: string; quantity: number; unitPrice: number }>;
  discount?: number;
  taxRate?: number;
  notes?: string;
  issuedByName: string;
  pendingAttachment?: PendingAttachmentFile | null;
  attachmentUrl?: string | null;
  attachmentName?: string | null;
  attachmentType?: string | null;
  attachmentSize?: number | null;
  clientId?: string;
}): Promise<{ success: boolean; invoice?: InvoiceRecord; offline?: boolean; error?: string }> {
  const { token, user } = await getAuthSession();
  const org = String(input.org_id || user?.org_id || '').trim();
  if (!org) return { success: false, error: 'Not logged in. Please log in again.' };
  if (!String(input.customerName || '').trim()) return { success: false, error: 'Customer/buyer name is required.' };

  const itemErr = validateInvoiceItemsInput(input.items, true);
  if (itemErr) return { success: false, error: itemErr };
  if (input.pendingAttachment) {
    const attErr = validateAttachmentSelection(input.pendingAttachment);
    if (attErr) return { success: false, error: attErr };
  }
  const calc = calculateInvoiceTotals(input.items, input.discount, input.taxRate);
  if (calc.total <= 0) {
    return { success: false, error: 'Invoice total must be greater than 0.' };
  }
  if (!String(input.issuedByName || '').trim()) return { success: false, error: 'Issued / Approved by name is required.' };

  const clientId = input.clientId || genClientId('inv-issue');
  if (!token) {
    return { success: false, offline: true, error: 'Cannot issue an official invoice offline. Saved draft locally.' };
  }

  let attachmentFields: Record<string, any> = {};
  if (input.pendingAttachment) {
    try {
      attachmentFields = await uploadAttachmentFileToCloudinary(
        org,
        input.pendingAttachment.uri,
        input.pendingAttachment.name,
        input.pendingAttachment.type
      );
    } catch (upErr: any) {
      return { success: false, error: `Attachment upload failed: ${upErr?.message || 'Upload error'}` };
    }
  } else if (input.attachmentUrl) {
    attachmentFields = {
      attachmentUrl: input.attachmentUrl,
      attachmentName: input.attachmentName || 'attachment',
      attachmentType: input.attachmentType || 'application/pdf',
      attachmentSize: input.attachmentSize || 0,
    };
  }

  const issuePath = '/api/documents/invoices/issue';
  try {
    const { pendingAttachment: _ignored, ...restInput } = input;
    const res = await fetch(`${BACKEND_URL}${issuePath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...restInput, ...attachmentFields, org_id: org, clientId }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.invoice) {
      const confirmed: InvoiceRecord = { ...data.invoice, syncStatus: 'server_confirmed' };
      await upsertLocalItem(invoicesKeyFor(org), confirmed);
      return { success: true, invoice: confirmed };
    }
    return { success: false, error: formatDocumentApiError('POST', issuePath, res.status, data, 'Failed to issue invoice') };
  } catch {
    console.error(`[Documents API] POST ${issuePath} -> NETWORK_ERROR`);
    const now = new Date().toISOString();
    const pendingDraft: InvoiceRecord = {
      id: input.id || clientId,
      org_id: org,
      invoiceNumber: 'PENDING SYNC (Draft)',
      status: 'Draft',
      isLocked: false,
      syncStatus: 'pending_sync',
      branch: String(input.branch || user?.assigned_branch || 'Main Warehouse').trim(),
      customerName: input.customerName.trim(),
      customerPhone: String(input.customerPhone || '').trim(),
      customerEmail: String(input.customerEmail || '').trim(),
      customerAddress: String(input.customerAddress || '').trim(),
      invoiceDate: String(input.invoiceDate || now.slice(0, 10)).trim(),
      dueDate: String(input.dueDate || '').trim(),
      currencySymbol: String(input.currencySymbol || user?.currency_symbol || '₦').trim(),
      items: calc.items,
      subtotal: calc.subtotal,
      discount: calc.discount,
      taxRate: calc.taxRate,
      taxAmount: calc.taxAmount,
      total: calc.total,
      amountPaid: 0,
      outstandingBalance: calc.total,
      notes: String(input.notes || '').trim(),
      clientId,
      createdAt: now,
      updatedAt: now,
    };
    await upsertLocalItem(invoicesKeyFor(org), pendingDraft);
    return {
      success: false,
      offline: true,
      invoice: pendingDraft,
      error: 'Offline: saved as local draft (not yet issued). Reconnect to issue officially.',
    };
  }
}

export async function correctIssuedInvoice(input: {
  id: string;
  org_id?: string;
  reason: string;
  correctedByName: string;
  items: Array<{ id?: string; sku?: string; description: string; quantity: number; unitPrice: number }>;
  discount?: number;
  taxRate?: number;
}): Promise<{ success: boolean; invoice?: InvoiceRecord; error?: string }> {
  const { token, user } = await getAuthSession();
  const org = String(input.org_id || user?.org_id || '').trim();
  if (!org || !token) return { success: false, error: 'Internet connection and login required to record a correction.' };
  try {
    const res = await fetch(`${BACKEND_URL}/api/documents/invoices/correct`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...input, org_id: org }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.invoice) {
      const confirmed: InvoiceRecord = { ...data.invoice, syncStatus: 'server_confirmed' };
      await upsertLocalItem(invoicesKeyFor(org), confirmed);
      return { success: true, invoice: confirmed };
    }
    return { success: false, error: data?.error || 'Could not record correction.' };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Network error while recording correction.' };
  }
}

export async function syncPendingInvoiceDrafts(orgId?: string): Promise<{ synced: number }> {
  const { token, user } = await getAuthSession();
  const org = String(orgId || user?.org_id || '').trim();
  if (!org || !token) return { synced: 0 };
  const local = await readLocalList<InvoiceRecord>(invoicesKeyFor(org));
  const pending = local.filter((i) => i.status === 'Draft' && i.syncStatus && i.syncStatus !== 'server_confirmed');
  let synced = 0;
  for (const draft of pending) {
    const res = await saveInvoiceDraft({
      org_id: org,
      branch: draft.branch,
      customerName: draft.customerName,
      customerPhone: draft.customerPhone,
      customerEmail: draft.customerEmail,
      customerAddress: draft.customerAddress,
      invoiceDate: draft.invoiceDate,
      dueDate: draft.dueDate,
      currencySymbol: draft.currencySymbol,
      items: draft.items,
      discount: draft.discount,
      taxRate: draft.taxRate,
      notes: draft.notes,
      clientId: draft.clientId || draft.id,
    });
    if (res.success && !res.offline) synced++;
  }
  return { synced };
}

export async function listPaymentReceipts(orgId?: string): Promise<PaymentReceiptRecord[]> {
  const { token, user } = await getAuthSession();
  const org = String(orgId || user?.org_id || '').trim();
  if (!org) return [];

  const local = await readLocalList<PaymentReceiptRecord>(receiptsKeyFor(org));
  if (!token) return local;

  try {
    const res = await fetch(`${BACKEND_URL}/api/documents/receipts/list`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ org_id: org }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && Array.isArray(data?.receipts)) {
      const serverList: PaymentReceiptRecord[] = data.receipts.map((r: PaymentReceiptRecord) => ({
        ...r,
        syncStatus: 'server_confirmed' as DocumentSyncStatus,
      }));
      await AsyncStorage.setItem(receiptsKeyFor(org), JSON.stringify(serverList)).catch(() => {});
      return serverList;
    }
  } catch {}

  return local;
}

export async function createPaymentReceipt(input: {
  org_id?: string;
  invoiceId?: string;
  invoiceNumber?: string;
  saleReference?: string;
  branch?: string;
  payerName: string;
  payerPhone?: string;
  payerEmail?: string;
  currencySymbol?: string;
  expectedTotal?: number;
  amountReceived: number;
  paymentMethod: string;
  paymentDate?: string;
  paymentReference?: string;
  items?: InvoiceLineItem[];
  notes?: string;
  attachmentUrl?: string | null;
  attachmentName?: string | null;
  attachmentType?: string | null;
  attachmentSize?: number | null;
  recordedByName: string;
  pendingAttachment?: PendingAttachmentFile | null;
  clientId?: string;
}): Promise<{ success: boolean; receipt?: PaymentReceiptRecord; invoice?: InvoiceRecord; error?: string }> {
  const { token, user } = await getAuthSession();
  const org = String(input.org_id || user?.org_id || '').trim();
  if (!org || !token) return { success: false, error: 'Internet connection and login required to issue a payment receipt.' };
  const amount = round2(Number(input.amountReceived) || 0);
  if (amount <= 0) return { success: false, error: 'Payment amount received must be greater than 0.' };
  if (!String(input.payerName || '').trim()) return { success: false, error: 'Enter payer/customer name.' };
  if (!String(input.paymentMethod || '').trim()) return { success: false, error: 'Select payment method.' };
  if (!String(input.recordedByName || '').trim()) return { success: false, error: 'Enter your name to confirm payment.' };
  if (input.pendingAttachment) {
    const attErr = validateAttachmentSelection(input.pendingAttachment);
    if (attErr) return { success: false, error: attErr };
  }

  let attachmentFields: Record<string, any> = {};
  if (input.pendingAttachment) {
    try {
      attachmentFields = await uploadAttachmentFileToCloudinary(
        org,
        input.pendingAttachment.uri,
        input.pendingAttachment.name,
        input.pendingAttachment.type
      );
    } catch (upErr: any) {
      return { success: false, error: `Attachment upload failed: ${upErr?.message || 'Upload error'}` };
    }
  } else if (input.attachmentUrl) {
    attachmentFields = {
      attachmentUrl: input.attachmentUrl,
      attachmentName: input.attachmentName || 'attachment',
      attachmentType: input.attachmentType || 'application/pdf',
      attachmentSize: input.attachmentSize || 0,
    };
  }

  const clientId = input.clientId || genClientId('rcpt');
  const rcptPath = '/api/documents/receipts/create';
  try {
    const { pendingAttachment: _ignored, ...restInput } = input;
    const res = await fetch(`${BACKEND_URL}${rcptPath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...restInput, ...attachmentFields, org_id: org, amountReceived: amount, clientId }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.receipt) {
      const confirmedReceipt: PaymentReceiptRecord = { ...data.receipt, syncStatus: 'server_confirmed' };
      await upsertLocalItem(receiptsKeyFor(org), confirmedReceipt);
      if (data.invoice) {
        await upsertLocalItem(invoicesKeyFor(org), { ...data.invoice, syncStatus: 'server_confirmed' });
      }
      return { success: true, receipt: confirmedReceipt, invoice: data.invoice || undefined };
    }
    return { success: false, error: formatDocumentApiError('POST', rcptPath, res.status, data, 'Failed to create receipt') };
  } catch (e: any) {
    console.error(`[Documents API] POST ${rcptPath} -> NETWORK_ERROR`);
    return { success: false, error: e?.message || 'Network error: cannot confirm receipt offline.' };
  }
}
