import { doc, getDoc, setDoc } from 'firebase/firestore';
import { ref as storageRef, uploadBytes, getDownloadURL } from 'firebase/storage';
import { db, auth, storage } from '../firebaseConfig';
import * as SecureStore from 'expo-secure-store';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import {
  addToOutbox,
  saveProductsLocal,
  getProductsLocal,
  deleteProductLocal,
  adjustInventoryLocal,
  saveInventoryLocal,
  setMarketChecklistLocal,
  getMarketChecklistLocal,
} from './localDb';

export interface ProductItem {
  id?: string;
  sku: string;
  name: string;
  category: string;
  price: number;
  cost: number;
  safety_stock?: number;
  total_stock?: number;
  branches?: { branch: string; quantity: number }[];
  org_id: string;
  created_at?: string;
  updated_at?: string;
  barcode?: string;
  expiry_date?: string | null;
  sales_count?: number;
  last_sold_date?: string | null;
  marketDates?: string[] | Date[];
  market_dates?: string[] | Date[];
  customerRequested?: boolean;
  isCustomerRequested?: boolean;
  customer_requested?: boolean;
  customer_name?: string;
  customerName?: string;
  customer_description?: string;
  customerDescription?: string;
  item_size?: string;
  itemSize?: string;
  image_url?: string;
  images?: string[];
  supplier?: string;
  batch_no?: string;
  batchNo?: string;
  receiver_name?: string;
  receiverName?: string;
  receiver_branch?: string;
  receiverBranch?: string;
  registered_by_name?: string;
  registeredByName?: string;
  approved_by_name?: string;
  approvedByName?: string;
  created_by_name?: string;
  created_by?: string;
}

export interface HistoryItem {
  id?: string;
  org_id?: string;
  action: string;
  productName?: string;
  product_name?: string;
  sku?: string;
  details?: string;
  quantity?: number;
  from_branch?: string;
  to_branch?: string;
  branch?: string;
  supplier?: string;
  receiver_name?: string;
  receiver_branch?: string;
  registered_by_name?: string;
  approved_by_name?: string;
  performed_by_uid?: string;
  performed_by_name?: string;
  created_by?: string;
  created_by_name?: string;
  created_at?: string;
  disposed_at?: string;
  timestamp?: string;
}

export interface PurchaseOrder {
  id: string;
  sku: string;
  product_name: string;
  branch: string;
  quantity: number;
  supplier: string;
  cost: number;
  status: 'Recommended' | 'Requested' | 'Approved' | 'Received' | 'Cancelled';
  org_id: string;
  created_at?: string;
}

export interface RedistributionItem {
  id: string;
  sku: string;
  product_name: string;
  source_branch: string;
  target_branch: string;
  transfer_qty: number;
  status: 'Recommended' | 'In Transit' | 'Completed' | 'Cancelled';
  org_id: string;
}

export type ApprovalOptions = string | { approved_by_name?: string; approvedByName?: string; approval_name?: string } | undefined | null;
export function resolveApprovalName(opts: ApprovalOptions, fallbackObj?: any): string {
  if (typeof opts === 'string') return opts.trim();
  if (opts && typeof opts === 'object') {
    const v = (opts as any).approved_by_name || (opts as any).approvedByName || (opts as any).approval_name || '';
    if (String(v || '').trim()) return String(v).trim();
  }
  if (fallbackObj && typeof fallbackObj === 'object') {
    const v = fallbackObj.approved_by_name || fallbackObj.approvedByName || fallbackObj.approval_name || '';
    if (String(v || '').trim()) return String(v).trim();
  }
  return '';
}

export const BACKEND_URL = 'https://smartstock-simple-backend.vercel.app';
const SAVE_TIMEOUT_MS = 15000;

function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after 15s. Check internet / Vercel backend.`)), SAVE_TIMEOUT_MS)
    ),
  ]);
}

function friendlyError(err: any): string {
  const msg = String(err?.message || err || '');
  if (msg.includes('APPROVAL_NAME_REQUIRED')) return 'Approval required: Type your full name to approve this action.';
  if (msg.includes('permission') || msg.includes('PERMISSION_DENIED')) return 'Save failed: Permission denied - check backend auth.';
  if (msg.includes('timed out')) return `Save failed: ${msg}`;
  if (msg.includes('offline') || msg.includes('network') || msg.includes('Failed to get document') || msg.includes('Unavailable')) return 'Save failed: No internet / backend unreachable. Check connection and retry.';
  if (msg.includes('Missing or insufficient')) return 'Save failed: Permission denied - check backend auth.';
  return `Save failed: ${msg || 'Unknown error'}`;
}

// FIX: Only network errors go offline. Validation / approval / auth errors must FAIL loudly,
// otherwise Agent says "Registered" for a product backend never saved.
function isNetworkError(err: any): boolean {
  const msg = String(err?.message || err || '').toLowerCase();
  return msg.includes('network') || msg.includes('failed to fetch') || msg.includes('fetch failed') || msg.includes('timed out') || msg.includes('timeout') || msg.includes('unavailable') || msg.includes('offline') || msg.includes('econn') || msg.includes('enotfound') || msg.includes('socket') || msg.includes('backend unreachable');
}
function isValidationError(err: any): boolean {
  const msg = String(err?.message || err || '');
  return msg.includes('APPROVAL_NAME_REQUIRED') || msg.includes('WRONG_ORG') || msg.includes('WRONG_BRANCH') || msg.includes('NO_TOKEN') || msg.includes('INVALID_TOKEN') || msg.includes('NO_PROFILE') || msg.includes('NO_ORG') || msg.includes('MISSING_SKU') || msg.includes('INVALID_QTY') || msg.includes('PRODUCT_NOT_FOUND') || msg.includes('Missing field') || msg.includes('Backend 400') || msg.includes('Backend 401') || msg.includes('Backend 403') || msg.includes('Backend 404');
}

function genClientId(): string {
  return `client-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;
}

async function getFreshToken(forceRefresh: boolean): Promise<string | null> {
  try {
    if (auth?.currentUser) {
      return await auth.currentUser.getIdToken(forceRefresh);
    }
  } catch (e) {
    console.warn('getFreshToken failed:', (e as any)?.message);
  }
  return null;
}

async function postToBackend(endpoint: string, payload: any): Promise<any> {
  const doFetch = async (token: string | null) => {
    const res = await withTimeout(fetch(`${BACKEND_URL}${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(payload),
    }), `POST ${endpoint}`);
    const data = await res.json().catch(() => ({}));
    return { res, data };
  };

  const { token } = await getAuthSession();
  let { res, data } = await doFetch(token);
  if (res.ok) return data;

  const errMsg = String(data?.error || '');
  const isAuthError = res.status === 401 || errMsg.includes('INVALID_TOKEN') || errMsg.includes('NO_TOKEN') || errMsg.includes('expired') || errMsg.includes('id-token-expired');
  if (isAuthError) {
    const fresh = await getFreshToken(true);
    if (fresh && fresh !== token) {
      const retry = await doFetch(fresh);
      if (retry.res.ok) {
        try { await saveAuthSession(fresh, (await getAuthSession()).user); } catch {}
        return retry.data;
      }
      throw new Error(retry.data?.error || `Backend ${retry.res.status} on ${endpoint}`);
    }
  }
  throw new Error(data?.error || `Backend ${res.status} on ${endpoint}`);
}

function ean13CheckDigit(code12: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const n = parseInt(code12[i]);
    sum += i % 2 === 0 ? n : n * 3;
  }
  return ((10 - (sum % 10)) % 10).toString();
}

export function generateBarcodeNumber(): string {
  const now = new Date();
  const yy = now.getFullYear().toString().slice(-2);
  const mm = (now.getMonth() + 1).toString().padStart(2, '0');
  const dd = now.getDate().toString().padStart(2, '0');
  const rand = Math.floor(1000 + Math.random() * 9000).toString();
  const code12 = `520${yy}${mm}${dd}${rand}`.slice(0, 12);
  return code12 + ean13CheckDigit(code12);
}

export async function generateUniqueBarcode(orgId: string): Promise<string> {
  for (let tries = 0; tries < 8; tries++) {
    const barcode = generateBarcodeNumber();
    try {
      const data = await postToBackend('/api/inventory/check-barcode', { org_id: orgId, barcode });
      if (!data?.exists) return barcode;
    } catch {
      return barcode;
    }
  }
  return generateBarcodeNumber();
}

const TOKEN_KEY = 'smartstock_auth_token';
const USER_KEY = 'smartstock_user_profile';

export async function saveAuthSession(token: string, user: any) {
  try {
    if (Platform.OS !== 'web' && await SecureStore.isAvailableAsync()) {
      await SecureStore.setItemAsync(TOKEN_KEY, token);
      await SecureStore.setItemAsync(USER_KEY, JSON.stringify(user));
    } else {
      await AsyncStorage.setItem(TOKEN_KEY, token);
      await AsyncStorage.setItem(USER_KEY, JSON.stringify(user));
    }
  } catch (e) {
    await AsyncStorage.setItem(TOKEN_KEY, token);
    await AsyncStorage.setItem(USER_KEY, JSON.stringify(user));
  }
}

async function loadStoredUser(): Promise<any | null> {
  try {
    let userStr: string | null = null;
    if (Platform.OS !== 'web' && await SecureStore.isAvailableAsync()) {
      userStr = await SecureStore.getItemAsync(USER_KEY);
    } else {
      userStr = await AsyncStorage.getItem(USER_KEY);
    }
    return userStr ? JSON.parse(userStr) : null;
  } catch {
    return null;
  }
}

async function buildUserFromProfile(): Promise<any | null> {
  if (!auth?.currentUser) return null;
  let savedCurrency = 'NGN';
  let savedSymbol = '₦';
  let savedOrgName = '';
  let savedName = '';
  let savedPhone = '';
  let savedOrgId = `ORG-${auth.currentUser.uid.slice(0, 6).toUpperCase()}`;
  let savedRole = 'Owner';
  try {
    const profileDoc = await withTimeout(getDoc(doc(db, 'users', auth.currentUser.uid)), 'Loading user profile');
    if (profileDoc.exists()) {
      const d = profileDoc.data();
      savedCurrency = d.currency || savedCurrency;
      savedSymbol = d.currency_symbol || savedSymbol;
      savedOrgName = d.org_name || '';
      savedName = d.fullName || d.name || '';
      savedPhone = d.phone || d.phone_number || d.phoneNumber || '';
      savedOrgId = (d.org_id || savedOrgId).toUpperCase();
      savedRole = d.role || savedRole;
    }
  } catch {}
  return {
    uid: auth.currentUser.uid,
    email: auth.currentUser.email,
    name: savedName || auth.currentUser.displayName || (auth.currentUser.email ? auth.currentUser.email.split('@')[0] : 'Operator'),
    fullName: savedName || auth.currentUser.displayName || (auth.currentUser.email ? auth.currentUser.email.split('@')[0] : 'Operator'),
    role: savedRole,
    org_id: savedOrgId.toUpperCase(),
    org_name: savedOrgName,
    phone: savedPhone,
    currency: savedCurrency,
    currency_symbol: savedSymbol,
    emailVerified: auth.currentUser.emailVerified
  };
}

export async function getAuthSession(): Promise<{ token: string | null; user: any | null }> {
  try {
    if (auth?.currentUser) {
      const freshToken = await getFreshToken(false);
      if (freshToken) {
        let user = await loadStoredUser();
        if (!user) {
          user = await buildUserFromProfile();
        }
        if (user) {
          await saveAuthSession(freshToken, user).catch(() => {});
        }
        return { token: freshToken, user };
      }
    }

    let token: string | null = null;
    if (Platform.OS !== 'web' && await SecureStore.isAvailableAsync()) {
      token = await SecureStore.getItemAsync(TOKEN_KEY);
    } else {
      token = await AsyncStorage.getItem(TOKEN_KEY);
    }
    const user = await loadStoredUser();
    return { token, user };
  } catch (e) {
    if (auth && auth.currentUser) {
      try {
        const token = await auth.currentUser.getIdToken(true);
        const user = (await loadStoredUser()) || (await buildUserFromProfile());
        return { token, user };
      } catch (inner) {}
    }
    return { token: null, user: null };
  }
}

export async function clearAuthSession() {
  try {
    if (Platform.OS !== 'web' && await SecureStore.isAvailableAsync()) {
      await SecureStore.deleteItemAsync(TOKEN_KEY);
      await SecureStore.deleteItemAsync(USER_KEY);
    }
    await AsyncStorage.removeItem(TOKEN_KEY);
    await AsyncStorage.removeItem(USER_KEY);
  } catch (e) {}
}

function normalizeProduct(data: any, orgId: string): ProductItem {
  const sku = String(data.sku || '').toUpperCase();
  const branches = data.branches || [];
  const total_stock = data.total_stock ?? branches.reduce((s: number, b: any) => s + (Number(b.quantity) || 0), 0);
  return {
    id: data.id || data.sku || '',
    sku,
    name: data.name || '',
    category: data.category || 'General',
    price: Number(data.price) || 0,
    cost: Number(data.cost) || 0,
    safety_stock: Number(data.safety_stock) || 10,
    total_stock,
    branches,
    org_id: orgId,
    created_at: data.created_at || new Date().toISOString(),
    updated_at: data.updated_at || data.created_at || undefined,
    barcode: data.barcode || '',
    expiry_date: data.expiry_date || null,
    sales_count: Number(data.sales_count) || 0,
    last_sold_date: data.last_sold_date || null,
    market_dates: data.market_dates || [],
    marketDates: data.market_dates || [],
    customer_requested: data.customer_requested || false,
    customerRequested: data.customer_requested || false,
    isCustomerRequested: data.customer_requested || false,
    customer_name: data.customer_name || '',
    customerName: data.customer_name || '',
    customer_description: data.customer_description || '',
    customerDescription: data.customer_description || '',
    item_size: data.item_size || '',
    itemSize: data.item_size || '',
    image_url: data.image_url || (Array.isArray(data.images) ? data.images[0] : '') || '',
    images: Array.isArray(data.images) ? data.images : (data.image_url ? [data.image_url] : []),
    supplier: data.supplier || '',
    batch_no: data.batch_no || data.batchNo || '',
    batchNo: data.batch_no || data.batchNo || '',
    receiver_name: data.receiver_name || data.receiverName || '',
    receiverName: data.receiver_name || data.receiverName || '',
    receiver_branch: data.receiver_branch || data.receiverBranch || '',
    receiverBranch: data.receiver_branch || data.receiverBranch || '',
    registered_by_name: data.registered_by_name || data.registeredByName || '',
    registeredByName: data.registered_by_name || data.registeredByName || '',
    approved_by_name: data.approved_by_name || data.approvedByName || '',
    approvedByName: data.approved_by_name || data.approvedByName || '',
    created_by_name: data.created_by_name || '',
    created_by: data.created_by || '',
  };
}

export async function getInventory(orgId: string): Promise<ProductItem[]> {
  try {
    const data = await postToBackend('/api/inventory/list', { org_id: orgId });
    const products = (data?.products || []).map((p: any) => normalizeProduct(p, orgId));
    if (products.length > 0) await saveProductsLocal(orgId, products).catch(() => {});
    return products;
  } catch (err) {
    console.warn('getInventory backend failed, using local:', (err as any)?.message);
    try {
      const local = await getProductsLocal(orgId);
      return local.map((p: any) => normalizeProduct(p, orgId));
    } catch {
      return [];
    }
  }
}

export async function getProductHistory(sku: string, orgId: string): Promise<HistoryItem[]> {
  try {
    const cleanSku = String(sku || '').trim().toUpperCase();
    if (!cleanSku) return [];
    const data = await postToBackend('/api/history/by-product', { org_id: orgId, sku: cleanSku });
    return Array.isArray(data?.history) ? data.history : [];
  } catch (e) {
    console.warn('getProductHistory failed:', (e as any)?.message);
    return [];
  }
}

export async function getHistory(orgId: string): Promise<HistoryItem[]> {
  try {
    const data = await postToBackend('/api/history/list', { org_id: orgId });
    return Array.isArray(data?.history) ? data.history : [];
  } catch (e) {
    console.warn('getHistory failed:', (e as any)?.message);
    return [];
  }
}

export async function logHistory(
  orgId: string,
  entry: { action: string; productName?: string; product_name?: string; sku?: string; details?: string; quantity?: number; branch?: string; from_branch?: string; to_branch?: string; supplier?: string; receiver_name?: string; receiver_branch?: string; registered_by_name?: string },
  approval: ApprovalOptions
): Promise<{ success: boolean; error?: string }> {
  const approvedByName = resolveApprovalName(approval, entry);
  if (!approvedByName) return { success: false, error: 'Approval required: Type your full name to approve this action.' };
  try {
    const clientId = genClientId();
    const data = await postToBackend('/api/history/log', { org_id: orgId, clientId, approved_by_name: approvedByName, ...entry });
    if (data?.ok || data?.success) return { success: true };
    return { success: false, error: data?.error || 'History log failed.' };
  } catch (err: any) {
    return { success: false, error: friendlyError(err) };
  }
}

export async function addProduct(
  item: {
    sku: string;
    name: string;
    category: string;
    price: number;
    cost: number;
    safety_stock?: number;
    quantity?: number;
    branch?: string;
    org_id: string;
    expiry_date?: string | null;
    sales_count?: number;
    last_sold_date?: string | null;
    barcode?: string;
    item_size?: string | null;
    customer_requested?: boolean;
    customer_name?: string | null;
    customer_description?: string | null;
    market_dates?: string[];
    image_url?: string | null;
    images?: string[];
    supplier?: string;
    batch_no?: string;
    batchNo?: string;
    receiver_name?: string;
    receiverName?: string;
    receiver_branch?: string;
    receiverBranch?: string;
    registered_by_name?: string;
    registeredByName?: string;
    approved_by_name?: string;
    approvedByName?: string;
  },
  approval?: ApprovalOptions
): Promise<{ success: boolean; error?: string; barcode?: string; sku?: string; offline?: boolean }> {
  try {
    if (!item?.org_id?.trim()) return { success: false, error: 'Save failed: Missing field: org_id - please log in again.' };
    if (!item?.name?.trim()) return { success: false, error: 'Save failed: Missing field: Product Name.' };
    if (item.price === undefined || item.price === null || isNaN(Number(item.price))) return { success: false, error: 'Save failed: Missing field: Price must be a number.' };

    const orgId = item.org_id;
    let finalBarcode = item.barcode?.trim();
    if (!finalBarcode) finalBarcode = await generateUniqueBarcode(orgId);
    let sku = item.sku?.trim().toUpperCase() || '';
    if (!sku) {
      const nameClean = item.name.trim().replace(/[^a-zA-Z0-9]/g, '').substring(0, 4).toUpperCase() || 'PRD';
      sku = `${nameClean}-${finalBarcode.slice(-4)}`;
    }
    const clientId = genClientId();
    const images = Array.isArray(item.images) ? item.images.filter(Boolean) : (item.image_url ? [item.image_url] : []);
    const primaryImage = item.image_url || images[0] || null;
    const approvedByName = resolveApprovalName(approval, item);
    if (!approvedByName) return { success: false, error: 'Approval required: Type your full name to approve this action.' };
    const supplier = String((item as any).supplier || '').trim();
    const batchNo = String((item as any).batch_no || (item as any).batchNo || '').trim();
    const receiverName = String((item as any).receiver_name || (item as any).receiverName || '').trim();
    const receiverBranch = String((item as any).receiver_branch || (item as any).receiverBranch || item.branch || 'Main Warehouse').trim();
    const registeredByName = String((item as any).registered_by_name || (item as any).registeredByName || approvedByName || '').trim();
    const payload: any = {
      sku,
      name: item.name.trim(),
      category: item.category || 'General',
      price: Number(item.price) || 0,
      cost: Number(item.cost) || 0,
      safety_stock: Number(item.safety_stock) || 10,
      barcode: finalBarcode,
      expiry_date: item.expiry_date || null,
      sales_count: Number(item.sales_count) || 0,
      last_sold_date: item.last_sold_date || null,
      item_size: item.item_size || null,
      customer_requested: item.customer_requested || false,
      customer_name: item.customer_name || null,
      customer_description: (item as any).customer_description || (item as any).customerDescription || null,
      market_dates: item.market_dates || [],
      image_url: primaryImage,
      images,
      org_id: orgId,
      branch: item.branch || receiverBranch || 'Main Warehouse',
      quantity: Number(item.quantity) || 0,
      clientId,
      supplier,
      batch_no: batchNo,
      receiver_name: receiverName,
      receiver_branch: receiverBranch,
      registered_by_name: registeredByName,
      approved_by_name: approvedByName,
    };
    try {
      const data = await postToBackend('/api/inventory/add', payload);
      if (data?.ok || data?.success) {
        const finalSku = data.sku || sku;
        await saveProductsLocal(orgId, [{ ...payload, id: data.id || finalSku, sku: finalSku, branches: [{ branch: payload.branch, quantity: payload.quantity }], total_stock: payload.quantity }]).catch(() => {});
        return { success: true, barcode: data.barcode || finalBarcode, sku: finalSku };
      }
      return { success: false, error: data?.error || 'Add failed on backend.' };
    } catch (e: any) {
      // FIX: validation / approval errors are NOT offline - fail loudly, do NOT create phantom product
      if (isValidationError(e)) return { success: false, error: friendlyError(e) };
      if (!isNetworkError(e)) return { success: false, error: friendlyError(e) };
      await saveProductsLocal(orgId, [{ ...payload, id: sku, branches: [{ branch: payload.branch, quantity: payload.quantity }], total_stock: payload.quantity }]).catch(() => {});
      await addToOutbox(orgId, '/api/inventory/add', payload, clientId);
      return { success: true, offline: true, barcode: finalBarcode, sku };
    }
  } catch (err: any) {
    console.error('addProduct error:', err);
    return { success: false, error: friendlyError(err) };
  }
}

export async function updateProduct(sku: string, orgId: string, updates: Partial<ProductItem> & { quantity?: number; branch?: string }, approval?: ApprovalOptions): Promise<{ success: boolean; error?: string; offline?: boolean }> {
  const clientId = genClientId();
  const cleanSku = sku.trim().toUpperCase();
  const approvedByName = resolveApprovalName(approval, updates);
  const payload: any = { sku: cleanSku, org_id: orgId, clientId, ...updates, approved_by_name: approvedByName };
  if ((updates as any).batchNo !== undefined && payload.batch_no === undefined) payload.batch_no = (updates as any).batchNo;
  try {
    const data = await postToBackend('/api/inventory/update', payload);
    if (data?.ok || data?.success) return { success: true };
    return { success: false, error: data?.error || 'Update failed.' };
  } catch (e: any) {
    if (isValidationError(e)) return { success: false, error: friendlyError(e) };
    if (!isNetworkError(e)) return { success: false, error: friendlyError(e) };
    if (updates.quantity !== undefined) {
      await saveInventoryLocal(orgId, cleanSku, updates.branch || 'Main Warehouse', Number(updates.quantity) || 0).catch(() => {});
    }
    await addToOutbox(orgId, '/api/inventory/update', payload, clientId);
    return { success: true, offline: true };
  }
}

export async function deleteProduct(sku: string, orgId: string, approval?: ApprovalOptions): Promise<{ success: boolean; error?: string; offline?: boolean }> {
  const clientId = genClientId();
  const cleanSku = sku.trim().toUpperCase();
  const approvedByName = resolveApprovalName(approval, undefined);
  const payload: any = { sku: cleanSku, org_id: orgId, clientId, approved_by_name: approvedByName };
  try {
    const data = await postToBackend('/api/inventory/delete', payload);
    if (data?.ok || data?.success) {
      await deleteProductLocal(orgId, cleanSku).catch(() => {});
      return { success: true };
    }
    return { success: false, error: data?.error || 'Delete failed.' };
  } catch (e: any) {
    if (isValidationError(e)) return { success: false, error: friendlyError(e) };
    if (!isNetworkError(e)) return { success: false, error: friendlyError(e) };
    await deleteProductLocal(orgId, cleanSku).catch(() => {});
    await addToOutbox(orgId, '/api/inventory/delete', payload, clientId);
    return { success: true, offline: true };
  }
}

export async function updateMarketDates(sku: string, orgId: string, market_dates: string[]): Promise<{ success: boolean; error?: string; offline?: boolean }> {
  const clientId = genClientId();
  const cleanSku = sku.trim().toUpperCase();
  const payload: any = { sku: cleanSku, org_id: orgId, market_dates, clientId };
  try {
    const data = await postToBackend('/api/inventory/market-dates', payload);
    if (data?.ok || data?.success) return { success: true };
    return { success: false, error: data?.error || 'Market dates update failed.' };
  } catch (e: any) {
    if (isValidationError(e)) return { success: false, error: friendlyError(e) };
    if (!isNetworkError(e)) return { success: false, error: friendlyError(e) };
    await addToOutbox(orgId, '/api/inventory/market-dates', payload, clientId);
    return { success: true, offline: true };
  }
}

export async function getMarketChecklist(orgId: string): Promise<Record<string, boolean>> {
  const localMap = await getMarketChecklistLocal(orgId).catch(() => ({}));
  try {
    const data = await postToBackend('/api/market/checklist/list', { org_id: orgId });
    const items = Array.isArray(data?.items) ? data.items : [];
    const merged: Record<string, boolean> = { ...localMap };
    for (const it of items) {
      if (it?.itemKey) {
        merged[String(it.itemKey)] = !!it.checked;
        await setMarketChecklistLocal(orgId, String(it.itemKey), !!it.checked).catch(() => {});
      }
    }
    return merged;
  } catch {
    return localMap;
  }
}

export async function uploadProductImagesToStorage(orgId: string, sku: string, uris: string[]): Promise<string[]> {
  const clean = (uris || []).filter(Boolean);
  if (clean.length === 0) return [];
  const uploaded: string[] = [];
  for (let i = 0; i < clean.length; i++) {
    const uri = clean[i];
    if (uri.startsWith('http://') || uri.startsWith('https://')) {
      uploaded.push(uri);
      continue;
    }
    try {
      const response = await fetch(uri);
      const blob = await response.blob();
      const fileRef = storageRef(storage, `products/${orgId}/${sku}_${Date.now()}_${i}.jpg`);
      await withTimeout(uploadBytes(fileRef, blob), 'Uploading product image');
      const url = await getDownloadURL(fileRef);
      uploaded.push(url);
    } catch {
      uploaded.push(uri);
    }
  }
  return uploaded;
}

export async function toggleMarketChecklist(
  orgId: string,
  itemKey: string,
  checked: boolean,
  meta?: { sku?: string; productName?: string; marketDate?: string; actualQty?: number; actualPrice?: number; addedToInventory?: boolean }
): Promise<{ success: boolean; offline?: boolean }> {
  await setMarketChecklistLocal(orgId, itemKey, checked).catch(() => {});
  const clientId = genClientId();
  const payload = { org_id: orgId, itemKey, checked, clientId, ...meta };
  try {
    const data = await postToBackend('/api/market/checklist/toggle', payload);
    if (data?.ok || data?.success) return { success: true };
    throw new Error(data?.error || 'Checklist toggle failed');
  } catch {
    await addToOutbox(orgId, '/api/market/checklist/toggle', payload, clientId);
    return { success: true, offline: true };
  }
}

export async function getBranches(orgId: string): Promise<string[]> {
  try {
    const data = await postToBackend('/api/branches/list', { org_id: orgId });
    const branches = data?.branches || [];
    return branches.map((b: any) => typeof b === 'string' ? b : b.name || b.branch).filter(Boolean);
  } catch {
    return ['Main Warehouse'];
  }
}

export async function recordSale(sku: string, orgId: string, qty: number, branch: string = 'Main Warehouse', approval?: ApprovalOptions) {
  try {
    const clientId = genClientId();
    const cleanSku = sku.trim().toUpperCase();
    const approvedByName = resolveApprovalName(approval, undefined);
    const payload: any = { sku: cleanSku, org_id: orgId, qty, quantity: qty, branch, clientId, approved_by_name: approvedByName };
    await adjustInventoryLocal(orgId, cleanSku, branch, -Math.abs(Number(qty) || 0)).catch(() => {});
    try {
      await postToBackend('/api/inventory/sale', payload);
    } catch (e: any) {
      if (isValidationError(e)) { console.log('recordSale validation error:', e?.message); return; }
      if (!isNetworkError(e)) return;
      await addToOutbox(orgId, '/api/inventory/sale', payload, clientId);
    }
  } catch (e) {
    console.log('recordSale error', e);
  }
}

export async function scanIntake(sku: string, name: string, quantity: number, branch: string, orgId: string, approval?: ApprovalOptions, extra?: { supplier?: string; receiver_name?: string; receiver_branch?: string; registered_by_name?: string }): Promise<{ success: boolean; message: string }> {
  try {
    const clientId = genClientId();
    const cleanSku = sku.trim().toUpperCase();
    const qty = Number(quantity) || 1;
    const targetBranch = branch || 'Main Warehouse';
    const approvedByName = resolveApprovalName(approval, extra);
    if (!approvedByName) return { success: false, message: 'Approval required: Type your full name to approve this action.' };
    const payload: any = { sku: cleanSku, name, quantity: qty, branch: targetBranch, org_id: orgId, clientId, approved_by_name: approvedByName, supplier: extra?.supplier || '', receiver_name: extra?.receiver_name || approvedByName || '', receiver_branch: extra?.receiver_branch || targetBranch, registered_by_name: extra?.registered_by_name || approvedByName || '' };
    try {
      const data = await postToBackend('/api/inventory/intake', payload);
      await adjustInventoryLocal(orgId, cleanSku, targetBranch, qty).catch(() => {});
      return { success: true, message: data?.message || `Added ${qty} units of ${cleanSku} to ${targetBranch}.` };
    } catch (e: any) {
      if (isValidationError(e)) return { success: false, message: friendlyError(e) };
      if (!isNetworkError(e)) return { success: false, message: friendlyError(e) };
      await adjustInventoryLocal(orgId, cleanSku, targetBranch, qty).catch(() => {});
      await addToOutbox(orgId, '/api/inventory/intake', payload, clientId);
      return { success: true, message: `Saved offline. Added ${qty} units of ${cleanSku} to ${targetBranch} (will sync).` };
    }
  } catch (err: any) {
    console.error('scanIntake error:', err);
    return { success: false, message: friendlyError(err) };
  }
}

export async function getDashboardSummary(orgId: string): Promise<{ totalProducts: number; lowStockAlerts: number; totalUnits: number; expiredCount: number; expiring3MonthsCount: number; }> {
  try {
    const data = await postToBackend('/api/inventory/dashboard', { org_id: orgId });
    if (data?.ok) return { totalProducts: data.totalProducts || 0, lowStockAlerts: data.lowStockAlerts || 0, totalUnits: data.totalUnits || 0, expiredCount: data.expiredCount || 0, expiring3MonthsCount: data.expiring3MonthsCount || 0 };
    throw new Error('Dashboard failed');
  } catch {
    const products = await getInventory(orgId);
    let lowStockAlerts = 0;
    let totalUnits = 0;
    let expiredCount = 0;
    let expiring3MonthsCount = 0;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const in90Days = new Date(today);
    in90Days.setDate(in90Days.getDate() + 90);
    for (const p of products) {
      totalUnits += p.total_stock || 0;
      if ((p.total_stock || 0) <= (p.safety_stock || 10)) lowStockAlerts++;
      if (p.expiry_date) {
        let expDate: Date | null = null;
        const raw: any = p.expiry_date;
        if (raw instanceof Date) expDate = raw;
        else if (typeof raw?.toDate === 'function') expDate = raw.toDate();
        else if (typeof raw === 'string') expDate = new Date(raw);
        if (expDate && !isNaN(expDate.getTime())) {
          expDate.setHours(0, 0, 0, 0);
          if (expDate < today) expiredCount++;
          else if (expDate <= in90Days) expiring3MonthsCount++;
        }
      }
    }
    return { totalProducts: products.length, lowStockAlerts, totalUnits, expiredCount, expiring3MonthsCount };
  }
}

export async function getReorders(orgId: string): Promise<PurchaseOrder[]> {
  try {
    const data = await postToBackend('/api/inventory/reorders', { org_id: orgId });
    return data?.orders || [];
  } catch (e) { return []; }
}

export async function approvePO(poId: string, orgId: string, approval?: ApprovalOptions): Promise<{ success: boolean; error?: string }> {
  try {
    const clientId = genClientId();
    const approvedByName = resolveApprovalName(approval, undefined);
    const data = await postToBackend('/api/inventory/approve-po', { poId, org_id: orgId, clientId, approved_by_name: approvedByName });
    if (data?.ok || data?.success) return { success: true };
    return { success: false, error: data?.error || 'Approve PO failed.' };
  } catch (err: any) { return { success: false, error: friendlyError(err) }; }
}

export async function approveRedistribution(sku: string, sourceBranch: string, targetBranch: string, quantity: number, orgId: string, approval?: ApprovalOptions, productName?: string, details?: string): Promise<{ success: boolean; error?: string }> {
  try {
    const cleanSku = sku.trim().toUpperCase();
    const qty = Number(quantity);
    if (qty <= 0) return { success: false, error: 'Transfer quantity must be greater than zero.' };
    if (sourceBranch === targetBranch) return { success: false, error: 'Source and target branches must be different.' };
    const clientId = genClientId();
    const approvedByName = resolveApprovalName(approval, undefined);
    const data = await postToBackend('/api/inventory/approve-redistribution', { sku: cleanSku, sourceBranch, targetBranch, quantity: qty, org_id: orgId, clientId, approved_by_name: approvedByName });
    if (data?.ok || data?.success) {
      // PERMANENT HISTORY: save this move on the server, so it stays after restart / on another phone.
      // If history save fails, do NOT fail the move - the move already happened.
      try {
        const name = String(productName || cleanSku || '').trim() || cleanSku;
        const line = details || `Moved ${qty} x ${name} from ${sourceBranch} to ${targetBranch}`;
        await logHistory(orgId, { action: 'TRANSFER', productName: name, product_name: name, sku: cleanSku, details: line, quantity: qty, from_branch: sourceBranch, to_branch: targetBranch }, approvedByName);
      } catch {}
      return { success: true };
    }
    return { success: false, error: data?.error || 'Redistribution failed.' };
  } catch (err: any) {
    return { success: false, error: friendlyError(err) };
  }
}

export async function extractInvoiceWithOCR(_imageUri: string): Promise<{ invoiceNumber?: string; totalAmount?: number; extractedText: string; }> {
  throw new Error('Invoice OCR is not available yet. Please enter invoice details manually.');
}

export interface CompanySettingsData {
  org_id: string;
  companyName: string;
  tagline?: string;
  phone?: string;
  email?: string;
  address?: string;
  city?: string;
  country?: string;
  currency: string;
  currency_symbol: string;
  receiptFooter?: string;
  lpoTerms?: string;
  updated_at?: string;
}

const COMPANY_SETTINGS_KEY = (orgId: string) => `smartstock_company_settings_${orgId}`;

export async function getCompanySettings(orgId: string): Promise<CompanySettingsData | null> {
  if (!orgId) return null;
  try {
    const raw = await AsyncStorage.getItem(COMPANY_SETTINGS_KEY(orgId));
    if (raw) return JSON.parse(raw);
  } catch {}
  try {
    const snap = await withTimeout(getDoc(doc(db, 'company_settings', orgId)), 'Loading company settings');
    if (snap.exists()) {
      const data = snap.data() as CompanySettingsData;
      await AsyncStorage.setItem(COMPANY_SETTINGS_KEY(orgId), JSON.stringify(data)).catch(() => {});
      return data;
    }
  } catch {}
  return null;
}

export async function saveCompanySettings(
  settings: CompanySettingsData
): Promise<{ success: boolean; error?: string }> {
  const { token, user } = await getAuthSession();
  const orgId = String(settings.org_id || user?.org_id || '').trim().toUpperCase();
  if (!orgId) return { success: false, error: 'Not logged in. Please log in again.' };

  const now = new Date().toISOString();
  const payload: CompanySettingsData = {
    ...settings,
    org_id: orgId,
    companyName: settings.companyName.trim(),
    currency: settings.currency || 'NGN',
    currency_symbol: settings.currency_symbol || '₦',
    updated_at: now,
  };

  await AsyncStorage.setItem(COMPANY_SETTINGS_KEY(orgId), JSON.stringify(payload)).catch(() => {});

  if (user) {
    const updatedUser = {
      ...user,
      org_name: payload.companyName || user.org_name,
      currency: payload.currency,
      currency_symbol: payload.currency_symbol,
      phone: payload.phone || user.phone,
      email: payload.email || user.email,
    };
    await saveAuthSession(token || '', updatedUser).catch(() => {});
  }

  try {
    await postToBackend('/api/company/settings', payload);
  } catch {
    // Fallback to direct Firestore persistence when backend route isn't deployed yet
    try {
      await setDoc(doc(db, 'company_settings', orgId), payload, { merge: true });
      const uid = user?.uid || auth?.currentUser?.uid;
      if (uid) {
        await setDoc(
          doc(db, 'users', uid),
          {
            org_name: payload.companyName,
            currency: payload.currency,
            currency_symbol: payload.currency_symbol,
            updated_at: now,
          },
          { merge: true }
        );
      }
    } catch (e: any) {
      return { success: false, error: friendlyError(e) };
    }
  }
  return { success: true };
}