import AsyncStorage from '@react-native-async-storage/async-storage';
import { doc, setDoc } from 'firebase/firestore';
import { db } from '../firebaseConfig';
import { BACKEND_URL, getAuthSession } from './inventoryService';
import { Lpo, getLpos } from './lpoService';

export interface SmartIdInfo {
  smart_id: string;
  org_id: string;
  companyName: string;
}

export interface ScannedContact {
  smart_id: string;
  org_id: string;
  companyName: string;
  type: 'supplier' | 'customer';
  addedAt: string;
}

export type SmartStockQrPayload =
  | { v: 1; type: 'smartstock_user'; smartId: string; companyName?: string }
  | { v: 1; type: 'smartstock_lpo'; shareId: string; token: string }
  | { v: 1; type: 'smartstock_file'; shareId: string; token: string };

const smartIdKey = (orgId: string) => `smartstock_smart_id_${orgId}`;
const contactsKey = (orgId: string) => `smartstock_scanned_contacts_${orgId}`;

export function buildUserQrPayload(smartId: string, companyName: string): string {
  return JSON.stringify({
    v: 1,
    type: 'smartstock_user',
    smartId: String(smartId || '').trim().toUpperCase(),
    companyName: String(companyName || 'SmartStock Business').trim(),
  });
}

export function isSmartStockAppDownloadQr(rawData: string): boolean {
  const trimmed = String(rawData || '').trim();
  if (!trimmed) return false;
  return (
    trimmed.startsWith('https://web.lwappstore.com/share/lW-APP-Y26-HI5752') ||
    trimmed.toLowerCase().startsWith('smartstock://')
  );
}

export function parseSmartStockQr(rawData: string): SmartStockQrPayload | null {
  try {
    const trimmed = String(rawData || '').trim();
    if (!trimmed.startsWith('{')) return null;
    const parsed = JSON.parse(trimmed);
    if (!parsed || parsed.v !== 1) return null;
    if (parsed.type === 'smartstock_user' && typeof parsed.smartId === 'string') {
      const smartId = parsed.smartId.trim().toUpperCase();
      if (!/^SS-[2-9A-HJ-NP-Z]{6}$/.test(smartId)) return null;
      return {
        v: 1,
        type: 'smartstock_user',
        smartId,
        companyName: typeof parsed.companyName === 'string' ? parsed.companyName.trim() : undefined,
      };
    }
    if (
      (parsed.type === 'smartstock_lpo' || parsed.type === 'smartstock_file') &&
      typeof parsed.shareId === 'string' &&
      typeof parsed.token === 'string'
    ) {
      if (!parsed.shareId.trim() || !parsed.token.trim()) return null;
      return {
        v: 1,
        type: parsed.type,
        shareId: parsed.shareId.trim(),
        token: parsed.token.trim(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function getOrCreateSmartId(orgId?: string): Promise<SmartIdInfo | null> {
  const res = await getOrCreateSmartIdResult(orgId);
  return res.info || null;
}

export async function getOrCreateSmartIdResult(orgId?: string): Promise<{ info: SmartIdInfo | null; error?: string }> {
  const { token, user } = await getAuthSession();
  const org = String(orgId || user?.org_id || '').trim().toUpperCase();
  if (!org) return { info: null, error: 'Not logged in.' };

  try {
    const cached = await AsyncStorage.getItem(smartIdKey(org));
    if (cached) {
      const parsed = JSON.parse(cached);
      if (parsed?.smart_id && /^SS-[2-9A-HJ-NP-Z]{6}$/.test(parsed.smart_id)) {
        return { info: parsed as SmartIdInfo };
      }
    }
  } catch {}

  if (!token) return { info: null, error: 'Missing auth token. Please log in again.' };
  try {
    const res = await fetch(`${BACKEND_URL}/api/share/smart-id`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ org_id: org }),
    });
    const text = await res.text();
    let data: any = {};
    try { data = JSON.parse(text); } catch {}
    if (res.status === 404) {
      console.error('[SmartID] 404 from backend:', text.slice(0, 200));
      return { info: null, error: 'Backend update not deployed yet.' };
    }
    if (res.ok && data?.smart_id) {
      const info: SmartIdInfo = {
        smart_id: String(data.smart_id).toUpperCase(),
        org_id: String(data.org_id || org).toUpperCase(),
        companyName: String(data.companyName || user?.org_name || org),
      };
      await AsyncStorage.setItem(smartIdKey(org), JSON.stringify(info)).catch(() => {});
      return { info };
    }
    const errMsg = data?.error || `Server error (${res.status})`;
    console.error('[SmartID] failed:', res.status, errMsg);
    return { info: null, error: errMsg };
  } catch (e: any) {
    console.error('[SmartID] network error:', e?.message || e);
    return { info: null, error: e?.message || 'Network error loading SmartStock ID.' };
  }
}

export async function resolveSmartId(smartId: string): Promise<{
  success: boolean;
  org_id?: string;
  companyName?: string;
  smart_id?: string;
  error?: string;
}> {
  const clean = String(smartId || '').trim().toUpperCase();
  if (!/^SS-[2-9A-HJ-NP-Z]{6}$/.test(clean)) {
    return { success: false, error: 'Enter a valid SmartStock ID (e.g. SS-ABC234).' };
  }
  try {
    const { token } = await getAuthSession();
    if (!token) return { success: false, error: 'Not logged in.' };
    const res = await fetch(`${BACKEND_URL}/api/share/resolve/${encodeURIComponent(clean)}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
      },
    });
    const text = await res.text();
    let data: any = {};
    try { data = JSON.parse(text); } catch {}
    if (res.status === 404 && data?.error !== 'SMART_ID_NOT_FOUND') {
      console.error('[ResolveSmartID] 404 route missing:', text.slice(0, 200));
      return { success: false, error: 'Backend update not deployed yet.' };
    }
    if (!res.ok || !data?.ok) {
      const errMsg = data?.error === 'SMART_ID_NOT_FOUND'
        ? 'SmartStock ID not found.'
        : (data?.error || `Could not resolve SmartStock ID (${res.status}).`);
      console.error('[ResolveSmartID] failed:', res.status, errMsg);
      return { success: false, error: errMsg };
    }
    return {
      success: true,
      org_id: String(data.org_id || '').toUpperCase(),
      companyName: String(data.companyName || 'SmartStock Business'),
      smart_id: String(data.smart_id || clean).toUpperCase(),
    };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Network error resolving SmartStock ID.' };
  }
}

export async function getScannedContacts(orgId: string): Promise<ScannedContact[]> {
  if (!orgId) return [];
  try {
    const raw = await AsyncStorage.getItem(contactsKey(orgId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function saveScannedContact(
  orgId: string,
  contact: Omit<ScannedContact, 'addedAt'>
): Promise<{ success: boolean; duplicate?: boolean; error?: string }> {
  if (!orgId) return { success: false, error: 'Not logged in.' };
  try {
    const list = await getScannedContacts(orgId);
    const exists = list.some((c) => c.smart_id === contact.smart_id && c.type === contact.type);
    if (exists) {
      return { success: true, duplicate: true };
    }
    const next: ScannedContact[] = [
      { ...contact, addedAt: new Date().toISOString() },
      ...list.filter((c) => !(c.smart_id === contact.smart_id && c.type === contact.type)),
    ];
    await AsyncStorage.setItem(contactsKey(orgId), JSON.stringify(next));
    // Best-effort Firestore sync on company_settings/{orgId}.scanned_contacts
    setDoc(doc(db, 'company_settings', orgId), { scanned_contacts: next }, { merge: true }).catch(() => {});
    return { success: true, duplicate: false };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Could not save contact.' };
  }
}

export async function sendLpoViaScan(
  lpo: Lpo,
  receiver: SmartIdInfo,
  approvedByName: string
): Promise<{ success: boolean; error?: string }> {
  const approver = String(approvedByName || '').trim();
  if (approver.length < 2) {
    return { success: false, error: 'Enter your approval name (at least 2 characters).' };
  }
  try {
    const { token, user } = await getAuthSession();
    const orgId = lpo.orgId || user?.org_id || '';
    if (!orgId || !token) return { success: false, error: 'Not logged in.' };

    const now = new Date().toISOString();
    const updatedLpo: Lpo = {
      ...lpo,
      supplierOrgId: receiver.org_id,
      supplierIsSmartStockUser: true,
      supplierName: receiver.companyName || lpo.supplierName,
      status: 'Sent',
      approvedByName: approver,
      updatedAt: now,
      history: [
        ...(Array.isArray(lpo.history) ? lpo.history : []),
        { at: now, status: 'Sent', byName: approver, note: `Sent via Scan to ${receiver.companyName} (${receiver.smart_id})` },
      ],
    };

    // Update local LPOs
    const all = await getLpos(orgId);
    const nextList = all.map((item) => (item.id === lpo.id ? updatedLpo : item));
    await AsyncStorage.setItem(`smartstock_lpos_${orgId}`, JSON.stringify(nextList));

    // Sync LPO to backend (best-effort)
    fetch(`${BACKEND_URL}/api/lpo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ lpo: updatedLpo }),
    }).catch(() => {});

    // Create file_shares record
    const cleanTitle = `LPO ${lpo.lpoNumber} - ${receiver.companyName}.pdf`;
    const shareRes = await fetch(`${BACKEND_URL}/api/share/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        org_id: orgId,
        recipient_org_id: receiver.org_id,
        recipient_name: receiver.companyName,
        doc_type: 'lpo',
        order_id: lpo.lpoNumber,
        amount: lpo.grandTotal,
        currency_symbol: lpo.currencySymbol || '₦',
        file_name: cleanTitle,
        file_type: 'application/pdf',
        note: `LPO ${lpo.lpoNumber} approved by ${approver}`,
        clientId: `scan-lpo-${lpo.lpoNumber}-${Date.now()}`,
      }),
    });
    const shareData = await shareRes.json().catch(() => ({}));
    if (!shareRes.ok || !shareData?.ok) {
      return { success: false, error: shareData?.error || 'Could not send LPO.' };
    }
    return { success: true };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Could not send LPO.' };
  }
}

export async function respondToShare(
  orgId: string,
  shareId: string,
  action: 'Accepted' | 'Declined',
  approvedByName?: string
): Promise<{ success: boolean; status?: string; error?: string }> {
  try {
    const { token } = await getAuthSession();
    if (!token) return { success: false, error: 'Not logged in.' };
    const res = await fetch(`${BACKEND_URL}/api/share/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ org_id: orgId, shareId, action, approvedByName }),
    });
    const text = await res.text();
    let data: any = {};
    try { data = JSON.parse(text); } catch {}
    if (res.status === 404 && data?.error !== 'SHARE_NOT_FOUND') {
      console.error('[ShareRespond] 404 route missing:', text.slice(0, 200));
      return { success: false, error: 'Backend update not deployed yet.' };
    }
    if (!res.ok || !data?.ok) {
      const errMsg = data?.error || `Could not update status (${res.status}).`;
      console.error('[ShareRespond] failed:', res.status, errMsg);
      return { success: false, error: errMsg };
    }
    return { success: true, status: data.status || action };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Network error.' };
  }
}

export function getCleanShareTitle(item: {
  title?: string;
  note?: string;
  file_name?: string;
  doc_type?: string;
  order_id?: string | null;
  invoice_id?: string | null;
  sender_org_name?: string;
  recipient_name?: string;
}): string {
  if (item.title && String(item.title).trim()) return String(item.title).trim();

  const note = String(item.note || '').trim();
  if (note && note.length >= 2) return note;

  const docTypeRaw = String(item.doc_type || '').trim();
  const docType = docTypeRaw.toLowerCase();
  if (docType === 'lpo' || item.order_id) {
    const party = item.recipient_name || item.sender_org_name || '';
    const ref = item.order_id ? `LPO ${item.order_id}` : 'LPO';
    return party ? `${ref} - ${party}` : ref;
  }

  const raw = String(item.file_name || '').trim();
  const cleaned = raw.replace(/_host\.exp\.exponent(?=\.[^.]+$)/i, '').trim();
  const isGenericFile =
    !cleaned ||
    /^file_\d+/i.test(cleaned) ||
    /^document(\.[a-z0-9]+)?$/i.test(cleaned);
  if (!isGenericFile) return cleaned;

  if (item.invoice_id) return `Invoice ${item.invoice_id}`;
  if (docTypeRaw) {
    return docType === 'document' ? 'Shared Document' : docTypeRaw;
  }
  return 'Shared Document';
}
