// services/companyService.ts
// Company Profile for LPO letterhead + logo.
// Saved per org_id. Never shared between shops.
// Logo / Letterhead are optional - PDF falls back to clean text header if missing.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getAuthSession } from './inventoryService';

export interface CompanyProfile {
  orgId: string;
  companyName: string;
  tradingName?: string;
  address: string;
  phone: string;
  email: string;
  rcNumber: string;
  taxId?: string;
  website?: string;
  logoUri: string | null; // local uri or base64, optional
  letterheadUri: string | null; // full letterhead image, optional - if set, it replaces the text header on PDF
  defaultPaymentTerms: string;
  defaultDeliveryLocation: string;
  bankName?: string;
  accountName?: string;
  accountNumber?: string;
  signatureUri?: string | null; // buyer signature image, optional
  updatedAt: string;
  updatedByName: string;
}

const keyFor = (orgId: string) => `smartstock_company_${orgId}`;

export function emptyCompanyProfile(orgId: string): CompanyProfile {
  return {
    orgId,
    companyName: '',
    tradingName: '',
    address: '',
    phone: '',
    email: '',
    rcNumber: '',
    taxId: '',
    website: '',
    logoUri: null,
    letterheadUri: null,
    defaultPaymentTerms: 'Payment on delivery',
    defaultDeliveryLocation: 'Main Warehouse',
    bankName: '',
    accountName: '',
    accountNumber: '',
    signatureUri: null,
    updatedAt: new Date().toISOString(),
    updatedByName: '',
  };
}

export async function getCompanyProfile(orgId?: string): Promise<CompanyProfile> {
  let id = (orgId || '').trim();
  if (!id) {
    try {
      const { user } = await getAuthSession();
      id = user?.org_id || '';
    } catch {}
  }
  if (!id) return emptyCompanyProfile('');
  try {
    const raw = await AsyncStorage.getItem(keyFor(id));
    if (!raw) return emptyCompanyProfile(id);
    const parsed = JSON.parse(raw);
    return { ...emptyCompanyProfile(id), ...parsed, orgId: id };
  } catch {
    return emptyCompanyProfile(id);
  }
}

export async function saveCompanyProfile(
  profile: CompanyProfile,
  approvedByName: string
): Promise<{ success: boolean; error?: string; profile?: CompanyProfile }> {
  const name = (approvedByName || '').trim();
  if (!name) return { success: false, error: 'Type your full name to approve this action.' };
  if (!profile.orgId) return { success: false, error: 'Not logged in. Please log in again.' };
  if (!profile.companyName.trim()) return { success: false, error: 'Enter company name.' };
  const toSave: CompanyProfile = {
    ...profile,
    companyName: profile.companyName.trim(),
    tradingName: (profile.tradingName || '').trim(),
    address: (profile.address || '').trim(),
    phone: (profile.phone || '').trim(),
    email: (profile.email || '').trim(),
    rcNumber: (profile.rcNumber || '').trim(),
    taxId: (profile.taxId || '').trim(),
    website: (profile.website || '').trim(),
    defaultPaymentTerms: (profile.defaultPaymentTerms || 'Payment on delivery').trim(),
    defaultDeliveryLocation: (profile.defaultDeliveryLocation || 'Main Warehouse').trim(),
    bankName: (profile.bankName || '').trim(),
    accountName: (profile.accountName || '').trim(),
    accountNumber: (profile.accountNumber || '').trim(),
    updatedAt: new Date().toISOString(),
    updatedByName: name,
  };
  try {
    await AsyncStorage.setItem(keyFor(toSave.orgId), JSON.stringify(toSave));
    return { success: true, profile: toSave };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Could not save company profile.' };
  }
}

// For PDF header: if letterhead image exists, use it. Else use logo + company text.
export function hasLetterhead(profile: CompanyProfile | null | undefined): boolean {
  return !!profile?.letterheadUri;
}

export function hasLogo(profile: CompanyProfile | null | undefined): boolean {
  return !!profile?.logoUri;
}