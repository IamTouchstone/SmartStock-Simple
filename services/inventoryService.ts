import { doc, getDoc, setDoc } from 'firebase/firestore';
import { db, auth } from '../firebaseConfig';
import * as SecureStore from 'expo-secure-store';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import * as Crypto from 'expo-crypto';
import * as ImageManipulator from 'expo-image-manipulator';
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

let _sessionCache: { token: string | null; user: any | null; ts: number } | null = null;
const SESSION_CACHE_TTL_MS = 30_000;

export async function clearUserScopedCaches() {
  try {
    const keys = await AsyncStorage.getAllKeys();
    const toRemove = (keys || []).filter((k) =>
      k.startsWith('smartstock_marketplace_') ||
      k.startsWith('marketplace_cart_v1:') ||
      k === 'smartstock_shop_listings_cache_v1' ||
      k.startsWith('smartstock_company_') ||
      k.startsWith('smartstock_pending_')
    );
    if (toRemove.length > 0) {
      await AsyncStorage.multiRemove(toRemove);
    }
  } catch {}
}

export async function saveAuthSession(token: string, user: any) {
  const prevUid = String(_sessionCache?.user?.uid || '').trim();
  const nextUid = String(user?.uid || '').trim();
  if (prevUid && nextUid && prevUid !== nextUid) {
    await clearUserScopedCaches();
  }
  _sessionCache = { token, user, ts: Date.now() };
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

const OFFLINE_CRED_KEY = 'smartstock_offline_cred_v1';
const OFFLINE_USER_BACKUP_KEY = 'smartstock_offline_user_v1';

export async function saveOfflineCredentialVerifier(email: string, password: string, userProfile: any): Promise<void> {
  try {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !password || !userProfile?.uid) return;
    const salt = `${userProfile.uid}:${cleanEmail}`;
    const digest = await Crypto.digestStringAsync(
      Crypto.CryptoDigestAlgorithm.SHA256,
      `${salt}:${password}`
    );
    const payload = JSON.stringify({ email: cleanEmail, hash: digest, uid: userProfile.uid, updatedAt: Date.now() });
    const profileStr = JSON.stringify(userProfile);
    if (Platform.OS !== 'web' && await SecureStore.isAvailableAsync()) {
      await SecureStore.setItemAsync(OFFLINE_CRED_KEY, payload);
      await SecureStore.setItemAsync(OFFLINE_USER_BACKUP_KEY, profileStr);
    } else {
      await AsyncStorage.setItem(OFFLINE_CRED_KEY, payload);
      await AsyncStorage.setItem(OFFLINE_USER_BACKUP_KEY, profileStr);
    }
  } catch {}
}

export async function verifyOfflineCredentials(
  email: string,
  password: string
): Promise<{ valid: boolean; user?: any }> {
  try {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !password) return { valid: false };
    let raw: string | null = null;
    let userRaw: string | null = null;
    if (Platform.OS !== 'web' && await SecureStore.isAvailableAsync()) {
      raw = await SecureStore.getItemAsync(OFFLINE_CRED_KEY);
      userRaw = await SecureStore.getItemAsync(OFFLINE_USER_BACKUP_KEY);
    } else {
      raw = await AsyncStorage.getItem(OFFLINE_CRED_KEY);
      userRaw = await AsyncStorage.getItem(OFFLINE_USER_BACKUP_KEY);
    }
    if (!raw || !userRaw) return { valid: false };
    const parsed = JSON.parse(raw);
    const user = JSON.parse(userRaw);
    if (!parsed?.email || parsed.email !== cleanEmail || !parsed.hash || !user?.uid) {
      return { valid: false };
    }
    const salt = `${user.uid}:${cleanEmail}`;
    const digest = await Crypto.digestStringAsync(
      Crypto.CryptoDigestAlgorithm.SHA256,
      `${salt}:${password}`
    );
    if (digest !== parsed.hash) return { valid: false };
    return { valid: true, user };
  } catch {
    return { valid: false };
  }
}

export async function loadStoredUser(): Promise<any | null> {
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
  if (_sessionCache && _sessionCache.user && Date.now() - _sessionCache.ts < SESSION_CACHE_TTL_MS) {
    return { token: _sessionCache.token, user: _sessionCache.user };
  }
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
        _sessionCache = { token: freshToken, user, ts: Date.now() };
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
    if (user) {
      _sessionCache = { token, user, ts: Date.now() };
    }
    return { token, user };
  } catch (e) {
    if (auth && auth.currentUser) {
      try {
        const token = await auth.currentUser.getIdToken(true);
        const user = (await loadStoredUser()) || (await buildUserFromProfile());
        if (user) {
          _sessionCache = { token, user, ts: Date.now() };
        }
        return { token, user };
      } catch (inner) {}
    }
    return { token: null, user: null };
  }
}

export async function clearAuthSession() {
  _sessionCache = null;
  try {
    if (Platform.OS !== 'web' && await SecureStore.isAvailableAsync()) {
      await SecureStore.deleteItemAsync(TOKEN_KEY);
      await SecureStore.deleteItemAsync(USER_KEY);
    }
    await AsyncStorage.removeItem(TOKEN_KEY);
    await AsyncStorage.removeItem(USER_KEY);
    await clearUserScopedCaches();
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

export async function getInventoryLocalOnly(orgId: string): Promise<ProductItem[]> {
  if (!orgId) return [];
  try {
    const local = await getProductsLocal(orgId);
    return local.map((p: any) => normalizeProduct(p, orgId));
  } catch {
    return [];
  }
}

export function computeDashboardSummaryFromProducts(products: ProductItem[]): { totalProducts: number; lowStockAlerts: number; totalUnits: number; expiredCount: number; expiring3MonthsCount: number } {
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
      const secureUrl = await uploadBlobToCloudinary(
        blob,
        `smartstock_products/${orgId}`,
        `${sku}_${Date.now()}_${i}`
      );
      uploaded.push(secureUrl);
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
    const products = await getInventoryLocalOnly(orgId);
    return computeDashboardSummaryFromProducts(products);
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

export interface BackendNotificationItem {
  id: string;
  org_id: string;
  branch: string;
  sku: string;
  product_name: string;
  type: 'LOW_STOCK' | 'EXPIRED' | 'EXPIRING_90D' | 'EXPIRING_30D' | 'EXPIRING_7D' | 'EXPIRING_1D' | string;
  stage: string;
  dedupeKey: string;
  qty: number;
  threshold: number;
  expiry_date?: string | null;
  batch_no?: string;
  status: 'PENDING' | 'SENT' | 'FAILED' | 'RESOLVED' | string;
  read?: boolean;
  read_at?: string | null;
  created_at: string;
  resolved_at?: string | null;
}

export interface NotificationPreferences {
  uid: string;
  org_id: string;
  email: boolean;
  sms: boolean;
  whatsapp: boolean;
  push: boolean;
  sms_opt_in: boolean;
  whatsapp_opt_in: boolean;
  low_stock: boolean;
  expired: boolean;
  expiring: boolean;
  updated_at?: string | null;
}

export interface NotificationPreferencesMeta {
  email: string;
  emailVerified: boolean;
  phone: string;
  phoneValidE164: boolean;
  providers: {
    email: { configured: boolean; missing: string[] };
    sms: { configured: boolean; missing: string[] };
    whatsapp: { configured: boolean; missing: string[] };
    push: { configured: boolean; missing: string[] };
    allMissing: string[];
  };
}

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
  }),
});

export async function registerPushToken(orgId?: string): Promise<{ success: boolean; error?: string }> {
  try {
    if (Platform.OS === 'web') {
      return { success: false, error: 'PUSH_NOT_SUPPORTED_ON_WEB' };
    }
    const { user } = await getAuthSession();
    const resolvedOrgId = String(orgId || user?.org_id || '').trim().toUpperCase();
    if (!resolvedOrgId) return { success: false, error: 'NO_ORG' };

    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('smartstock-alerts', {
        name: 'SmartStock Alerts',
        importance: Notifications.AndroidImportance.HIGH,
        vibrationPattern: [0, 250, 250, 250],
        lightColor: '#F59E0B',
      }).catch(() => {});
    }

    const perm = await Notifications.getPermissionsAsync();
    let finalStatus = perm.status;
    if (finalStatus !== 'granted') {
      const req = await Notifications.requestPermissionsAsync();
      finalStatus = req.status;
    }
    if (finalStatus !== 'granted') {
      return { success: false, error: 'PUSH_PERMISSION_DENIED' };
    }

    const projectId =
      Constants?.expoConfig?.extra?.eas?.projectId ||
      (Constants as any)?.easConfig?.projectId ||
      undefined;

    const tokenRes = await Notifications.getExpoPushTokenAsync(
      projectId ? { projectId } : undefined
    );
    const pushToken = String(tokenRes?.data || '').trim();
    if (!pushToken) {
      return { success: false, error: 'EMPTY_PUSH_TOKEN' };
    }

    await postToBackend('/api/notifications/register-token', {
      org_id: resolvedOrgId,
      token: pushToken,
      platform: Platform.OS,
    });
    return { success: true };
  } catch (e: any) {
    return { success: false, error: e?.message || 'PUSH_REGISTRATION_FAILED' };
  }
}

export async function getNotifications(
  orgId: string,
  filters?: { type?: string; status?: string; limit?: number }
): Promise<{ success: boolean; notifications: BackendNotificationItem[]; error?: string }> {
  try {
    const data = await postToBackend('/api/notifications/list', {
      org_id: orgId,
      ...(filters || {}),
    });
    return {
      success: true,
      notifications: Array.isArray(data?.notifications) ? data.notifications : [],
    };
  } catch (e: any) {
    return { success: false, notifications: [], error: e?.message || 'Failed to load notifications.' };
  }
}

export async function markNotificationRead(
  orgId: string,
  opts: { notificationId?: string; markAll?: boolean }
): Promise<{ success: boolean; error?: string }> {
  try {
    const data = await postToBackend('/api/notifications/mark-read', {
      org_id: orgId,
      ...opts,
    });
    return { success: !!(data?.ok || data?.success), error: data?.error };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Failed to mark notification read.' };
  }
}

export async function getNotificationPreferences(orgId: string): Promise<{
  success: boolean;
  preferences?: NotificationPreferences;
  meta?: NotificationPreferencesMeta;
  error?: string;
}> {
  try {
    const data = await postToBackend('/api/notifications/preferences/get', { org_id: orgId });
    return {
      success: true,
      preferences: data?.preferences,
      meta: data?.meta,
    };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Failed to load notification preferences.' };
  }
}

export async function saveNotificationPreferences(
  orgId: string,
  updates: Partial<NotificationPreferences> & { phone?: string }
): Promise<{
  success: boolean;
  preferences?: NotificationPreferences;
  phone?: string;
  error?: string;
}> {
  try {
    const data = await postToBackend('/api/notifications/preferences/save', {
      org_id: orgId,
      ...updates,
    });
    return {
      success: true,
      preferences: data?.preferences,
      phone: data?.phone,
    };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Failed to save notification preferences.' };
  }
}

export async function sendTestNotification(
  orgId: string,
  channel?: 'email' | 'sms' | 'whatsapp' | 'push'
): Promise<{
  success: boolean;
  configured?: boolean;
  missing?: string[];
  results?: any[];
  error?: string;
}> {
  const doFetch = async (token: string | null) => {
    const res = await withTimeout(fetch(`${BACKEND_URL}/api/notifications/test`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ org_id: orgId, ...(channel ? { channel } : {}) }),
    }), 'POST /api/notifications/test');
    const data = await res.json().catch(() => ({}));
    return { res, data };
  };

  try {
    const { token } = await getAuthSession();
    const { res, data } = await doFetch(token);
    return {
      success: res.ok && !!(data?.ok || data?.success),
      configured: data?.configured,
      missing: Array.isArray(data?.missing) ? data.missing : [],
      results: Array.isArray(data?.results) ? data.results : [],
      error: data?.error,
    };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Test notification request failed.' };
  }
}

export function parseNotificationRoute(data: any): { pathname: string; params?: Record<string, string> } {
  if (!data || typeof data !== 'object') return { pathname: '/dashboard' };
  const type = String(data.type || '').trim().toUpperCase();
  const filter = String(data.filter || '').trim();
  const screen = String(data.screen || '').trim();
  if (type === 'FILE_SHARED' || screen.startsWith('/shared-files')) {
    return { pathname: '/shared-files' };
  }
  if (filter) {
    return { pathname: '/inventory', params: { filter } };
  }
  if (screen.startsWith('/inventory')) {
    const qIdx = screen.indexOf('filter=');
    if (qIdx >= 0) {
      const parsedFilter = screen.slice(qIdx + 7).split('&')[0];
      if (parsedFilter) return { pathname: '/inventory', params: { filter: parsedFilter } };
    }
    return { pathname: '/inventory' };
  }
  return { pathname: '/dashboard' };
}

export interface FileShareRecipient {
  uid: string;
  name: string;
  email: string;
  phone: string;
  org_id: string;
  org_name: string;
  role: string;
}

export interface FileShareItem {
  id: string;
  org_id: string;
  sender_uid: string;
  sender_name: string;
  sender_org_name: string;
  recipient_uid?: string | null;
  recipient_name: string;
  recipient_phone?: string | null;
  recipient_email?: string | null;
  recipient_org_id?: string | null;
  file_name: string;
  file_type: string;
  file_size: number;
  doc_type: string;
  shareToken?: string;
  invoice_id?: string | null;
  order_id?: string | null;
  sku?: string | null;
  amount?: number | null;
  currency_symbol?: string;
  note?: string;
  status: 'New' | 'Viewed' | 'Downloaded' | 'Revoked' | string;
  view_count: number;
  download_count: number;
  expires_at: string;
  revoked: boolean;
  created_at: string;
}

export interface SendFileShareInput {
  org_id: string;
  recipient_uid?: string;
  recipient_org_id?: string;
  recipient_name?: string;
  recipient_phone?: string;
  recipient_email?: string;
  channel?: 'sms' | 'whatsapp' | 'email' | 'push';
  file_uri?: string;
  file_base64?: string;
  file_name: string;
  file_type: string;
  file_size?: number;
  doc_type?: string;
  invoice_id?: string;
  order_id?: string;
  sku?: string;
  amount?: number;
  currency_symbol?: string;
  note?: string;
  clientId?: string;
}

const MAX_SHARE_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

export function cleanShareFileName(rawName?: string | null): string {
  const onlyName = String(rawName || 'document.pdf').split(/[\\/]/).pop() || 'document.pdf';
  const withoutExpoSuffix = onlyName.replace(/_host\.exp\.exponent(?=\.[^.]+$)/i, '');
  const sanitized = withoutExpoSuffix.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  return sanitized || 'document.pdf';
}

export function formatShareFileSize(bytes?: number | null): string {
  const n = Number(bytes) || 0;
  if (n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function resolveShareMime(mimeType?: string | null, fileName?: string | null): string {
  const lowerMime = String(mimeType || '').trim().toLowerCase();
  const lowerName = String(fileName || '').trim().toLowerCase();
  if (lowerMime === 'application/pdf' || lowerName.endsWith('.pdf')) return 'application/pdf';
  if (lowerMime === 'image/png' || lowerName.endsWith('.png')) return 'image/png';
  if (
    lowerMime === 'image/jpeg' ||
    lowerMime === 'image/jpg' ||
    lowerName.endsWith('.jpg') ||
    lowerName.endsWith('.jpeg')
  ) {
    return 'image/jpeg';
  }
  if (lowerMime.startsWith('image/')) return 'image/jpeg';
  throw new Error('Only PDF, JPG, and PNG files are allowed.');
}

async function fetchShareBlob(
  uri: string,
  fileName: string,
  mimeType: string
): Promise<{ blob: Blob; file_name: string; file_type: string; file_size: number; uploadUri: string }> {
  const cleanName = cleanShareFileName(fileName);
  let finalMime = resolveShareMime(mimeType, cleanName);
  let uploadUri = uri;

  const response = await fetch(uploadUri);
  if (!response.ok) {
    throw new Error(`Could not read file (${response.status})`);
  }
  let blob = await response.blob();
  if (!mimeType && blob.type) {
    finalMime = resolveShareMime(blob.type, cleanName);
  }

  // Compress oversized images (> 2MB) using ImageManipulator + fetch(uri) -> blob
  const isPdf = finalMime === 'application/pdf';
  if (!isPdf && blob.size > MAX_IMAGE_BYTES && Platform.OS !== 'web') {
    for (const q of [0.7, 0.5, 0.3]) {
      const manip = await ImageManipulator.manipulateAsync(
        uploadUri,
        [{ resize: { width: 1600 } }],
        { compress: q, format: ImageManipulator.SaveFormat.JPEG }
      );
      const manipRes = await fetch(manip.uri);
      const manipBlob = await manipRes.blob();
      blob = manipBlob;
      uploadUri = manip.uri;
      finalMime = 'image/jpeg';
      if (blob.size <= MAX_IMAGE_BYTES) break;
    }
  }

  if (blob.size <= 0) {
    throw new Error('Selected file is empty.');
  }
  if (blob.size > MAX_SHARE_BYTES) {
    throw new Error('File exceeds the 10MB maximum limit.');
  }

  return {
    blob,
    file_name: cleanName,
    file_type: finalMime,
    file_size: blob.size,
    uploadUri,
  };
}

export async function searchShareRecipients(orgId: string, queryText: string): Promise<FileShareRecipient[]> {
  try {
    if (!queryText.trim() || queryText.trim().length < 2) return [];
    const data = await postToBackend('/api/share/recipients/search', {
      org_id: orgId,
      query: queryText.trim(),
    });
    return Array.isArray(data?.users) ? data.users : [];
  } catch {
    return [];
  }
}

// TODO: Configure EXPO_PUBLIC_CLOUDINARY_CLOUD_NAME and EXPO_PUBLIC_CLOUDINARY_PRESET in .env if overriding defaults
const CLOUDINARY_CLOUD_NAME = process.env.EXPO_PUBLIC_CLOUDINARY_CLOUD_NAME || 'rv1pz3by';
const CLOUDINARY_PRESET = process.env.EXPO_PUBLIC_CLOUDINARY_PRESET || 'smartstock_share';

async function blobToDataUri(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read file.'));
    reader.readAsDataURL(blob);
  });
}

export function getCloudinaryUploadMeta(
  fileName?: string,
  mimeType?: string,
  uploadType: 'product' | 'store' | 'listing' | 'document' = 'product'
): { resourceType: 'raw' | 'image'; format?: string } {
  if (uploadType !== 'document') {
    return { resourceType: 'image' };
  }
  const clean = String(fileName || '').trim().toLowerCase().split(/[?#]/)[0];
  const ext = clean.includes('.') ? clean.slice(clean.lastIndexOf('.') + 1) : '';
  const mime = String(mimeType || '').trim().toLowerCase();
  if (
    ext === 'pdf' ||
    ext === 'docx' ||
    ext === 'xlsx' ||
    mime === 'application/pdf' ||
    mime.includes('wordprocessingml') ||
    mime.includes('spreadsheetml')
  ) {
    const fmt = ext === 'pdf' || ext === 'docx' || ext === 'xlsx'
      ? ext
      : mime === 'application/pdf'
      ? 'pdf'
      : mime.includes('wordprocessingml')
      ? 'docx'
      : 'xlsx';
    return { resourceType: 'raw', format: fmt };
  }
  return { resourceType: 'image', format: ext || undefined };
}

async function uploadBlobWithMetaToCloudinary(
  blob: Blob,
  folder: string,
  publicId: string,
  uploadType: 'product' | 'store' | 'listing' | 'document' = 'product',
  fileName?: string,
  mimeType?: string
): Promise<{
  secureUrl: string;
  publicId: string;
  resourceType: 'raw' | 'image';
  deliveryType: string;
  format?: string;
  bytes: number;
  originalFilename?: string;
}> {
  const dataUri = await blobToDataUri(blob);
  const localMeta = getCloudinaryUploadMeta(fileName || publicId, mimeType || blob.type, uploadType);

  let cloudName = CLOUDINARY_CLOUD_NAME;
  let resourceType: 'raw' | 'image' = localMeta.resourceType;
  let deliveryType = 'upload';
  let uploadEndpoint = `https://api.cloudinary.com/v1_1/${cloudName}/${resourceType}/upload`;
  let uploadBody: Record<string, any> = {
    file: dataUri,
    upload_preset: CLOUDINARY_PRESET,
    folder,
    public_id: publicId,
  };

  try {
    const { token } = await getAuthSession();
    if (token) {
      const signRes = await fetch(`${BACKEND_URL}/api/uploads/sign`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          uploadType,
          fileName: fileName || publicId,
          mimeType: mimeType || blob.type,
          fileSize: blob.size,
        }),
      });
      const signData = await signRes.json().catch(() => ({}));
      if (signRes.ok && signData?.signed && signData?.signature && signData?.apiKey) {
        cloudName = signData.cloudName || CLOUDINARY_CLOUD_NAME;
        resourceType = signData.resourceType === 'raw' ? 'raw' : 'image';
        deliveryType = String(signData.deliveryType || 'upload');
        uploadEndpoint = signData.uploadEndpoint || `https://api.cloudinary.com/v1_1/${cloudName}/${resourceType}/upload`;
        uploadBody = {
          file: dataUri,
          api_key: signData.apiKey,
          timestamp: signData.timestamp,
          signature: signData.signature,
          folder: signData.folder,
          public_id: signData.publicId,
          ...(deliveryType !== 'upload' ? { type: deliveryType } : {}),
          ...(resourceType === 'image' && Array.isArray(signData.allowedFormats)
            ? { allowed_formats: signData.allowedFormats.join(',') }
            : {}),
        };
      } else if (signRes.ok && signData?.folder) {
        cloudName = signData.cloudName || CLOUDINARY_CLOUD_NAME;
        resourceType = signData.resourceType === 'raw' ? 'raw' : resourceType;
        deliveryType = String(signData.deliveryType || 'upload');
        uploadEndpoint = signData.uploadEndpoint || `https://api.cloudinary.com/v1_1/${cloudName}/${resourceType}/upload`;
        uploadBody.folder = signData.folder;
        uploadBody.public_id = signData.publicId || publicId;
        if (signData.uploadPreset) uploadBody.upload_preset = signData.uploadPreset;
      } else if (!signRes.ok && signData?.error) {
        throw new Error(signData.error);
      }
    }
  } catch (err: any) {
    if (err?.message && (err.message.includes('Unsupported') || err.message.includes('File size'))) {
      throw err;
    }
    // Fallback to default unsigned preset if sign endpoint is unreachable
  }

  const up = await fetch(uploadEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(uploadBody),
  });
  const upData = await up.json().catch(() => ({}));
  if (!up.ok || !upData?.secure_url) {
    console.warn('[Cloudinary upload error]', up.status, upData?.error?.message || 'unknown');
    throw new Error('Could not upload document. Please check your connection and try again.');
  }
  return {
    secureUrl: String(upData.secure_url),
    publicId: String(upData.public_id || uploadBody.public_id || publicId),
    resourceType,
    deliveryType,
    format: upData.format ? String(upData.format) : localMeta.format,
    bytes: Number(upData.bytes) || blob.size,
    originalFilename: fileName || upData.original_filename || undefined,
  };
}

async function uploadBlobToCloudinary(
  blob: Blob,
  folder: string,
  publicId: string,
  uploadType: 'product' | 'store' | 'listing' | 'document' = 'product',
  fileName?: string,
  mimeType?: string
): Promise<string> {
  const res = await uploadBlobWithMetaToCloudinary(blob, folder, publicId, uploadType, fileName, mimeType);
  return res.secureUrl;
}

export async function uploadAttachmentFileToCloudinary(
  orgId: string,
  fileUri: string,
  fileName: string,
  mimeType: string
): Promise<{
  attachmentUrl: string;
  attachmentPublicId?: string;
  attachmentResourceType?: string;
  attachmentDeliveryType?: string;
  attachmentFormat?: string;
  attachmentName: string;
  attachmentType: string;
  attachmentSize: number;
}> {
  const cleanName = cleanShareFileName(fileName || 'attachment');
  const response = await fetch(fileUri);
  const blob = await response.blob();
  const size = Number(blob?.size) || 0;
  if (size <= 0) {
    throw new Error('Selected attachment file is empty.');
  }
  if (size > 10 * 1024 * 1024) {
    throw new Error('File too large. Maximum size is 10MB.');
  }
  const uploaded = await uploadBlobWithMetaToCloudinary(
    blob,
    `smartstock/documents/${orgId}`,
    `doc_${Date.now()}_${cleanName.replace(/[^a-zA-Z0-9._-]/g, '_')}`,
    'document',
    cleanName,
    mimeType
  );
  return {
    attachmentUrl: uploaded.secureUrl,
    attachmentPublicId: uploaded.publicId,
    attachmentResourceType: uploaded.resourceType,
    attachmentDeliveryType: uploaded.deliveryType,
    attachmentFormat: uploaded.format,
    attachmentName: cleanName,
    attachmentType: mimeType === 'image/jpg' ? 'image/jpeg' : mimeType,
    attachmentSize: size,
  };
}

export async function getSignedDocumentUrl(params: {
  shareId?: string;
  invoiceId?: string;
  receiptId?: string;
  url?: string;
  publicId?: string;
}): Promise<{ success: boolean; signedUrl?: string; isLegacyBlocked?: boolean; error?: string }> {
  try {
    const { token } = await getAuthSession();
    if (!token) return { success: false, error: 'Please log in again.' };
    const res = await withTimeout(fetch(`${BACKEND_URL}/api/uploads/signed-url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(params),
    }), 'POST /api/uploads/signed-url');
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.signedUrl) {
      return { success: true, signedUrl: data.signedUrl };
    }
    const isLegacyBlocked = res.status === 410 || data?.code === 'LEGACY_ATTACHMENT_UNAVAILABLE';
    return {
      success: false,
      isLegacyBlocked,
      error: isLegacyBlocked
        ? 'This older attachment cannot be opened. Please re-share or re-upload the document.'
        : (data?.error || 'Could not open document.'),
    };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Could not open document.' };
  }
}

export async function sendFileShare(input: SendFileShareInput): Promise<{
  success: boolean;
  share?: FileShareItem;
  shareUrl?: string;
  deduped?: boolean;
  error?: string;
  missing?: string[];
}> {
  try {
    const clientId = input.clientId || genClientId();
    const cleanName = cleanShareFileName(input.file_name);
    let finalMime = resolveShareMime(input.file_type, cleanName);
    let finalSize = Number(input.file_size) || 0;

    if (!input.file_uri && !input.file_base64) {
      return { success: false, error: 'No file selected. Pick a PDF, JPG or PNG first.' };
    }

    let blobToUpload: Blob;
    if (input.file_uri) {
      const fetched = await fetchShareBlob(input.file_uri, cleanName, finalMime);
      blobToUpload = fetched.blob;
      finalMime = fetched.file_type;
      finalSize = fetched.file_size;
    } else {
      const r = await fetch('data:' + finalMime + ';base64,' + String(input.file_base64));
      if (!r.ok) return { success: false, error: 'Could not read generated file.' };
      blobToUpload = await r.blob();
      finalSize = blobToUpload.size;
      if (finalSize <= 0) return { success: false, error: 'Selected file is empty.' };
      if (finalSize > MAX_SHARE_BYTES) return { success: false, error: 'File exceeds the 10MB maximum limit.' };
    }

    // 1. Upload to Cloudinary - NO Firebase Storage, NO billing, NO FormData.
    // Uses JSON + base64 data URI, so Hermes FormData crash cannot happen.
    let uploadMeta: Awaited<ReturnType<typeof uploadBlobWithMetaToCloudinary>>;
    try {
      uploadMeta = await uploadBlobWithMetaToCloudinary(
        blobToUpload,
        'smartstock/documents/' + input.org_id,
        clientId + '_' + cleanName.replace(/[^a-zA-Z0-9._-]/g, '_'),
        'document',
        cleanName,
        finalMime
      );
    } catch (upErr: any) {
      console.warn('[Share upload failed]', upErr?.message);
      return { success: false, error: 'Could not upload document. Please check your connection and try again.' };
    }
    const fileUrl = uploadMeta.secureUrl;

    // 2. Send JSON ONLY to backend. storage_path = Cloudinary URL + document metadata.
    const { token } = await getAuthSession();
    const executeRequest = async (authToken: string | null) => {
      const res = await withTimeout(fetch(BACKEND_URL + '/api/share/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(authToken ? { Authorization: 'Bearer ' + authToken } : {}) },
        body: JSON.stringify({
          org_id: input.org_id,
          recipient_uid: input.recipient_uid,
          recipient_org_id: input.recipient_org_id,
          recipient_name: input.recipient_name,
          recipient_phone: input.recipient_phone,
          recipient_email: input.recipient_email,
          channel: input.channel,
          storage_path: fileUrl,
          file_url: fileUrl,
          file_name: cleanName,
          original_filename: uploadMeta.originalFilename || cleanName,
          file_type: finalMime,
          file_size: finalSize,
          bytes: uploadMeta.bytes || finalSize,
          resource_type: uploadMeta.resourceType,
          delivery_type: uploadMeta.deliveryType,
          public_id: uploadMeta.publicId,
          format: uploadMeta.format,
          doc_type: input.doc_type,
          invoice_id: input.invoice_id,
          order_id: input.order_id,
          sku: input.sku,
          amount: input.amount,
          currency_symbol: input.currency_symbol,
          note: input.note,
          clientId: clientId,
        }),
      }), 'POST /api/share/send');
      const data = await res.json().catch(() => ({}));
      return { res, data };
    };

    let resData = await executeRequest(token);
    if (resData.res.status === 401) {
      const fresh = await getFreshToken(true);
      if (fresh && fresh !== token) { resData = await executeRequest(fresh); }
    }
    const res = resData.res;
    const data = resData.data;
    if (!res.ok) {
      const missingList = Array.isArray(data?.missing) && data.missing.length > 0 ? ' (Missing: ' + data.missing.join(', ') + ')' : '';
      return { success: false, error: '' + (data?.error || 'Share failed (' + res.status + ')') + missingList, missing: data?.missing };
    }
    return { success: true, share: data?.share, shareUrl: data?.shareUrl, deduped: !!data?.deduped };
  } catch (e: any) {
    return { success: false, error: e?.message || 'File share failed.' };
  }
}
export async function getSharedFiles(orgId: string): Promise<{
  success: boolean;
  received: FileShareItem[];
  sent: FileShareItem[];
  error?: string;
}> {
  try {
    const data = await postToBackend('/api/share/inbox', { org_id: orgId });
    return {
      success: true,
      received: Array.isArray(data?.received) ? data.received : [],
      sent: Array.isArray(data?.sent) ? data.sent : [],
    };
  } catch (e: any) {
    return { success: false, received: [], sent: [], error: e?.message || 'Failed to load shared files.' };
  }
}

export async function revokeFileShare(orgId: string, shareId: string): Promise<{ success: boolean; error?: string }> {
  try {
    const data = await postToBackend('/api/share/revoke', { org_id: orgId, shareId });
    return { success: !!(data?.ok || data?.success), error: data?.error };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Could not revoke share.' };
  }
}

export async function markFileShareViewed(
  orgId: string,
  shareId: string,
  action: 'VIEWED' | 'DOWNLOADED' = 'VIEWED',
  includeSignedUrl = false
): Promise<{ success: boolean; status?: string; signedUrl?: string; error?: string }> {
  try {
    const data = await postToBackend('/api/share/mark-viewed', {
      org_id: orgId,
      shareId,
      action,
      includeSignedUrl,
    });
    return {
      success: !!(data?.ok || data?.success),
      status: data?.status,
      signedUrl: data?.signedUrl,
      error: data?.error,
    };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Could not update share status.' };
  }
}

export async function getPublicShare(token: string): Promise<{
  success: boolean;
  statusCode: number;
  share?: FileShareItem;
  downloadUrl?: string;
  appDownloadUrl?: string;
  error?: string;
}> {
  try {
    const res = await withTimeout(fetch(`${BACKEND_URL}/api/share/${encodeURIComponent(token)}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    }), 'GET /api/share/:token');
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        success: false,
        statusCode: res.status,
        error: data?.message || data?.error || `Failed (${res.status})`,
      };
    }
    return {
      success: true,
      statusCode: res.status,
      share: data?.share,
      downloadUrl: data?.downloadUrl,
      appDownloadUrl: data?.appDownloadUrl,
    };
  } catch (e: any) {
    return { success: false, statusCode: 0, error: e?.message || 'Network error loading shared file.' };
  }
}