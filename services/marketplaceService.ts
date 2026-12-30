import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  BACKEND_URL,
  getAuthSession,
  ProductItem,
  uploadProductImagesToStorage,
} from './inventoryService';

export const STORE_CATEGORIES = [
  'Supermarket',
  'Pharmacy',
  'Fashion',
  'Gadgets',
  'Beauty',
  'Food',
  'Services',
  'Other',
] as const;

export const DELIVERY_OPTIONS = ['Pickup only', 'I deliver', 'Both'] as const;

export type StoreCategory = (typeof STORE_CATEGORIES)[number];
export type DeliveryOption = (typeof DELIVERY_OPTIONS)[number];
export type ListingType = 'Product' | 'Service';
export type StockStatus = 'In Stock' | 'Low Stock' | 'Out of Stock' | 'Available';

export interface MarketplaceStore {
  id: string;
  ownerId: string;
  org_id: string;
  name: string;
  category: string;
  city: string;
  area: string;
  whatsapp: string;
  deliveryOption: string;
  deliveryFee?: number | null;
  hasDeliveryFeeSet?: boolean;
  freeDeliveryThreshold?: number | null;
  dispatchTime?: string;
  returnPolicy?: string;
  minimumOrder?: number | null;
  paymentMethods?: string[];
  fulfilmentOptions?: string[];
  currency?: string;
  settlementCurrency?: string;
  settlementCountry?: string;
  logoUrl: string | null;
  paymentSetupComplete?: boolean;
  payoutMode?: string;
  providerType?: string;
  bankName?: string;
  bankCode?: string;
  accountLast4?: string;
  accountName?: string;
  verifiedStore?: boolean;
  completedOrders?: number;
  ratingAverage?: number;
  ratingCount?: number;
  scamAlertConfirmed?: boolean;
  scamAlertNote?: string;
  pendingSync?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ShopListing extends MarketplaceListing {
  storeName: string;
  storeWhatsapp: string;
  storeDeliveryOption: string;
  storeDeliveryFee: number;
  hasDeliveryFeeSet: boolean;
  storeFreeDeliveryThreshold?: number | null;
  storeDispatchTime?: string;
  storeReturnPolicy?: string;
  storeMinimumOrder?: number | null;
  storePaymentMethods?: string[];
  storeFulfilmentOptions?: string[];
  storePaymentEnabled: boolean;
  storeVerified?: boolean;
  storeCompletedOrders?: number;
  storeRatingAverage?: number;
  storeRatingCount?: number;
  storeMemberSince?: string | null;
  storeScamAlertConfirmed?: boolean;
  storeScamAlertNote?: string;
  storeLogoUrl: string | null;
}

export interface CartItem {
  listingId: string;
  storeId: string;
  storeName: string;
  currency: string;
  title: string;
  photoUrl: string | null;
  publicPrice: number;
  priceOnRequest: boolean;
  quantity: number;
  stockStatus: StockStatus;
  storeDeliveryOption: string;
  storeDeliveryFee: number;
  hasDeliveryFeeSet: boolean;
  storePaymentEnabled: boolean;
}

export interface MarketplaceCart {
  storeId: string | null;
  storeName: string;
  currency: string;
  storeDeliveryOption: string;
  storeDeliveryFee: number;
  hasDeliveryFeeSet: boolean;
  storePaymentEnabled: boolean;
  items: CartItem[];
}

export interface PaystackBank {
  name: string;
  code: string;
}

export type MarketplaceOrderStatus =
  | 'AWAITING_PAYMENT'
  | 'PAYMENT_SUBMITTED'
  | 'PAYMENT_REJECTED'
  | 'PENDING_PAYMENT'
  | 'PAID'
  | 'PAYMENT_FAILED'
  | 'PAYMENT_EXPIRED'
  | 'PAYMENT_MISMATCH'
  | 'PREPARING'
  | 'READY_FOR_PICKUP'
  | 'OUT_FOR_DELIVERY'
  | 'DISPATCHED'
  | 'DELIVERED'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'DISPUTED'
  | 'REFUND_REQUIRED'
  | 'REFUNDED'
  | 'CHARGEBACK';

export interface MarketplaceOrderItem {
  listingId: string;
  inventoryItemId?: string | null;
  title: string;
  photoUrl?: string | null;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
}

export interface MarketplaceOrder {
  id: string;
  reference: string;
  status: MarketplaceOrderStatus;
  payment_method?: string;
  payment_provider?: string;
  provider_reference?: string;
  escrow_status?: string;
  release_status?: string;
  dispute_status?: string;
  sellerBankDetails?: {
    bankName: string;
    accountName: string;
    accountNumber: string;
    settlementCurrency?: string;
  } | null;
  paymentProofUrl?: string | null;
  paymentTransferNote?: string;
  paymentRejectedReason?: string;
  paymentSubmittedAt?: string;
  paymentConfirmedAt?: string;
  disputeCategory?: string;
  buyerRating?: number;
  buyerRatingComment?: string;
  storeWhatsapp?: string;
  pendingSync?: boolean;
  buyerId: string;
  sellerId: string;
  sellerOrgId?: string;
  storeId: string;
  storeName: string;
  items: MarketplaceOrderItem[];
  currency?: string;
  commissionAmount?: number;
  sellerAmount?: number;
  subtotal: number;
  deliveryFee: number;
  total: number;
  deliveryOption: 'Pickup' | 'Delivery' | 'Buyer-arranged pickup';
  buyerName: string;
  buyerPhone: string;
  buyerEmail: string;
  buyerAddress?: string;
  buyerArea?: string;
  buyerCity?: string;
  authorizationUrl?: string;
  deliveryCode?: string;
  deliveryCodeLocked?: boolean;
  refundRequired?: boolean;
  cancelReason?: string;
  paidAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MarketplaceReportRecord {
  id: string;
  reporterUid: string;
  storeId?: string;
  listingId?: string;
  orderId?: string;
  orderReference?: string;
  targetUid?: string;
  category: string;
  description: string;
  evidenceUrls?: string[];
  status: 'Open' | 'Under Review' | 'Resolved' | 'Dismissed' | 'Action Taken';
  appealStatus?: 'NONE' | 'SUBMITTED';
  appealText?: string;
  appealEvidenceUrls?: string[];
  adminAction?: string;
  adminNote?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface MarketplaceListing {
  id: string;
  storeId: string;
  ownerId: string;
  inventoryItemId: string | null;
  title: string;
  photoUrl: string | null;
  imageUrl?: string | null;
  imageUrls?: string[];
  currency?: string;
  publicPrice: number;
  priceOnRequest: boolean;
  category: string;
  type: ListingType;
  description: string;
  city: string;
  area: string;
  stockStatus: StockStatus;
  isPublished: boolean;
  views: number;
  whatsappClicks: number;
  createdAt: string;
  updatedAt: string;
}

const cacheScope = (uid: string, orgId?: string) => {
  const u = String(uid || '').trim();
  const o = String(orgId || '').trim();
  return o ? `${u}_${o}` : u;
};
const storeCacheKey = (uid: string, orgId?: string) => `smartstock_marketplace_store_${cacheScope(uid, orgId)}`;
const listingsCacheKey = (uid: string, orgId?: string) => `smartstock_marketplace_listings_${cacheScope(uid, orgId)}`;
const pendingBulkKey = (uid: string, orgId?: string) => `smartstock_marketplace_pending_bulk_${cacheScope(uid, orgId)}`;

export function isQrImageUri(uri?: string | null): boolean {
  const s = String(uri || '').trim().toLowerCase();
  if (!s) return false;
  return (
    s.includes('smartstock-qr') ||
    s.includes('qrcode') ||
    s.includes('qr-code') ||
    s.includes('qr_code') ||
    s.startsWith('data:image/svg')
  );
}

export function normalizeWhatsAppInput(raw: string): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/[\s\-().]/g, '');
  if (cleaned.startsWith('+')) {
    return /^\+[1-9]\d{7,14}$/.test(cleaned) ? cleaned : null;
  }
  if (cleaned.startsWith('00')) {
    const digits = cleaned.slice(2);
    return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
  }
  if (/^0\d{10}$/.test(cleaned)) {
    return `+234${cleaned.slice(1)}`;
  }
  if (/^234\d{10}$/.test(cleaned)) {
    return `+${cleaned}`;
  }
  if (/^[789]\d{9}$/.test(cleaned)) {
    return `+234${cleaned}`;
  }
  return null;
}

export function formatMarketplaceApiError(
  method: string,
  path: string,
  status: number,
  data: any,
  actionLabel: string
): { message: string; isValidation: boolean } {
  const code = String(data?.code || data?.error || `HTTP_${status}`);
  const backendMsg = String(data?.message || data?.error || '').trim();
  console.warn(`[Marketplace API] ${method} ${path} -> ${status} (${code})`);

  if (status === 404) {
    return {
      isValidation: false,
      message: `${actionLabel} (404): ${backendMsg && !backendMsg.startsWith('<') ? backendMsg : 'Route not found. Backend deployment may be out of date.'}`,
    };
  }
  if (status === 401) {
    return { isValidation: false, message: `${actionLabel} (401): Session expired, please log in again.` };
  }
  if (status === 403) {
    return { isValidation: false, message: `${actionLabel} (403): ${backendMsg || 'Access denied.'}` };
  }
  if (status === 400 || status === 409) {
    return { isValidation: true, message: backendMsg || `${actionLabel} (${status}): Invalid input.` };
  }
  return {
    isValidation: false,
    message: `${actionLabel} (${status}): ${backendMsg || 'Server error.'}`,
  };
}

export function computeStockStatus(quantity?: number, lowStockThreshold?: number): 'In Stock' | 'Low Stock' | 'Out of Stock' {
  const qty = Number(quantity) || 0;
  if (qty <= 0) return 'Out of Stock';
  const threshold = Number(lowStockThreshold);
  if (Number.isFinite(threshold) && threshold > 0 && qty <= threshold) {
    return 'Low Stock';
  }
  return 'In Stock';
}

export async function uploadMarketplacePhoto(orgId: string, prefix: string, uri?: string | null): Promise<string | null> {
  if (!uri) return null;
  const clean = String(uri).trim();
  if (!clean) return null;
  if (clean.startsWith('http://') || clean.startsWith('https://')) return clean;
  const uploaded = await uploadProductImagesToStorage(orgId || 'marketplace', prefix, [clean]);
  return uploaded[0] || clean;
}

export async function getMyStoreAndListings(): Promise<{
  success: boolean;
  store: MarketplaceStore | null;
  listings: MarketplaceListing[];
  error?: string;
}> {
  const { token, user } = await getAuthSession();
  const uid = String(user?.uid || user?.id || '').trim();
  const orgId = String(user?.org_id || '').trim();
  if (!token || !uid) {
    return { success: false, store: null, listings: [], error: 'Please log in to access your store.' };
  }
  const path = '/api/marketplace/store/me';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({}),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.success) {
      const rawStore = (data.store || null) as MarketplaceStore | null;
      const store = rawStore && isQrImageUri(rawStore.logoUrl) ? { ...rawStore, logoUrl: null } : rawStore;
      const listings = Array.isArray(data.listings) ? (data.listings as MarketplaceListing[]) : [];
      await AsyncStorage.setItem(storeCacheKey(uid, orgId), JSON.stringify(store)).catch(() => {});
      await AsyncStorage.setItem(listingsCacheKey(uid, orgId), JSON.stringify(listings)).catch(() => {});
      return { success: true, store, listings };
    }
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not load store');
    return { success: false, store: null, listings: [], error: formatted.message };
  } catch (e: any) {
    console.warn(`[Marketplace API] POST ${path} -> NETWORK_ERROR`);
    try {
      const [sRaw, lRaw] = await Promise.all([
        AsyncStorage.getItem(storeCacheKey(uid, orgId)),
        AsyncStorage.getItem(listingsCacheKey(uid, orgId)),
      ]);
      const cachedStore = sRaw ? JSON.parse(sRaw) : null;
      if (cachedStore && isQrImageUri(cachedStore.logoUrl)) cachedStore.logoUrl = null;
      return {
        success: true,
        store: cachedStore,
        listings: lRaw ? JSON.parse(lRaw) : [],
      };
    } catch {
      return { success: false, store: null, listings: [], error: e?.message || 'Network error loading store.' };
    }
  }
}

export async function uploadMarketplacePhotosBatch(
  orgId: string,
  prefix: string,
  uris: string[]
): Promise<{ uploadedUrls: string[]; failedUris: string[] }> {
  const uploadedUrls: string[] = [];
  const failedUris: string[] = [];
  for (let i = 0; i < (uris || []).length; i++) {
    const uri = String(uris[i] || '').trim();
    if (!uri) continue;
    if (uri.startsWith('https://')) {
      uploadedUrls.push(uri);
      continue;
    }
    try {
      let targetUri = uri;
      try {
        const ImageManipulator = await import('expo-image-manipulator');
        const manipulated = await ImageManipulator.manipulateAsync(
          uri,
          [{ resize: { width: 1200 } }],
          { compress: 0.75, format: ImageManipulator.SaveFormat.JPEG }
        );
        if (manipulated?.uri) targetUri = manipulated.uri;
      } catch {}
      const res = await uploadProductImagesToStorage(orgId || 'marketplace', `${prefix}_${i}`, [targetUri]);
      const url = res?.[0] || '';
      if (url.startsWith('https://')) uploadedUrls.push(url);
      else failedUris.push(uri);
    } catch {
      failedUris.push(uri);
    }
  }
  return { uploadedUrls, failedUris };
}

export async function saveMyStore(input: {
  name: string;
  category: string;
  city: string;
  area: string;
  whatsapp: string;
  deliveryOption: string;
  deliveryFee?: number | null;
  freeDeliveryThreshold?: number | null;
  minimumOrder?: number | null;
  dispatchTime?: string;
  returnPolicy?: string;
  paymentMethods?: string[];
  fulfilmentOptions?: string[];
  currency?: string;
  logoUrl?: string | null;
}): Promise<{ success: boolean; store?: MarketplaceStore; pendingSync?: boolean; isValidation?: boolean; error?: string }> {
  const { token, user } = await getAuthSession();
  const uid = String(user?.uid || user?.id || '').trim();
  const orgId = String(user?.org_id || uid).trim();
  if (!token || !uid) return { success: false, isValidation: false, error: 'Session missing. Please log in again.' };

  if (!String(input.name || '').trim()) return { success: false, isValidation: true, error: 'Store name is required.' };
  if (!String(input.category || '').trim()) return { success: false, isValidation: true, error: 'Store category is required.' };
  if (!String(input.city || '').trim()) return { success: false, isValidation: true, error: 'City is required.' };
  if (!String(input.area || '').trim()) return { success: false, isValidation: true, error: 'Area is required.' };
  if (!String(input.whatsapp || '').trim()) return { success: false, isValidation: true, error: 'WhatsApp number is required.' };
  const normalizedWa = normalizeWhatsAppInput(input.whatsapp);
  if (!normalizedWa) {
    return {
      success: false,
      isValidation: true,
      error: 'WhatsApp number is invalid. Enter e.g. 08068850871 or +2348068850871.',
    };
  }
  if (!String(input.deliveryOption || '').trim()) return { success: false, isValidation: true, error: 'Delivery option is required.' };

  const cleanLogo = input.logoUrl && !isQrImageUri(input.logoUrl) ? input.logoUrl : null;
  let uploadedLogo: string | null = cleanLogo;
  if (cleanLogo && !cleanLogo.startsWith('https://')) {
    try {
      uploadedLogo = await uploadMarketplacePhoto(orgId, `store_${uid}`, cleanLogo);
    } catch {
      uploadedLogo = cleanLogo;
    }
  }

  const payload = {
    name: input.name.trim(),
    category: input.category.trim(),
    city: input.city.trim(),
    area: input.area.trim(),
    whatsapp: normalizedWa,
    deliveryOption: input.deliveryOption.trim(),
    deliveryFee: input.deliveryFee === undefined ? undefined : input.deliveryFee,
    ...(input.freeDeliveryThreshold !== undefined ? { freeDeliveryThreshold: input.freeDeliveryThreshold } : {}),
    ...(input.minimumOrder !== undefined ? { minimumOrder: input.minimumOrder } : {}),
    ...(input.dispatchTime !== undefined ? { dispatchTime: input.dispatchTime } : {}),
    ...(input.returnPolicy !== undefined ? { returnPolicy: input.returnPolicy } : {}),
    ...(input.paymentMethods ? { paymentMethods: input.paymentMethods } : {}),
    ...(input.fulfilmentOptions ? { fulfilmentOptions: input.fulfilmentOptions } : {}),
    ...(input.currency ? { currency: input.currency.trim().toUpperCase() } : {}),
    logoUrl: uploadedLogo && uploadedLogo.startsWith('https://') ? uploadedLogo : null,
  };

  const path = '/api/marketplace/store/save';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.store) {
      await AsyncStorage.setItem(storeCacheKey(uid, user?.org_id), JSON.stringify(data.store)).catch(() => {});
      return { success: true, store: data.store };
    }
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not save store');
    return { success: false, isValidation: formatted.isValidation, error: formatted.message };
  } catch {
    console.warn(`[Marketplace API] POST ${path} -> NETWORK_ERROR (saving offline Pending Sync)`);
    const now = new Date().toISOString();
    const offlineStore: MarketplaceStore = {
      id: user?.org_id || uid,
      ownerId: uid,
      org_id: user?.org_id || '',
      name: payload.name,
      category: payload.category,
      city: payload.city,
      area: payload.area,
      whatsapp: payload.whatsapp,
      deliveryOption: payload.deliveryOption,
      deliveryFee: payload.deliveryFee ?? null,
      freeDeliveryThreshold: payload.freeDeliveryThreshold ?? null,
      minimumOrder: payload.minimumOrder ?? null,
      dispatchTime: payload.dispatchTime || '',
      returnPolicy: payload.returnPolicy || '',
      paymentMethods: payload.paymentMethods,
      fulfilmentOptions: payload.fulfilmentOptions,
      currency: payload.currency || 'NGN',
      logoUrl: cleanLogo,
      pendingSync: true,
      createdAt: now,
      updatedAt: now,
    };
    await AsyncStorage.setItem(storeCacheKey(uid, user?.org_id), JSON.stringify(offlineStore)).catch(() => {});
    await AsyncStorage.setItem(`smartstock_pending_store_sync_${cacheScope(uid, user?.org_id)}`, JSON.stringify(payload)).catch(() => {});
    return { success: true, store: offlineStore, pendingSync: true };
  }
}

// Privacy-safe builder: explicitly omits cost, profit, supplier, purchaseHistory, private notes, exact quantity
export async function publishInventoryItem(input: {
  item: ProductItem;
  isPublished: boolean;
  publicPrice: number;
  category?: string;
}): Promise<{ success: boolean; listing?: MarketplaceListing; noStore?: boolean; error?: string }> {
  const { token, user } = await getAuthSession();
  if (!token) return { success: false, error: 'Please log in again.' };

  const inventoryItemId = String(input.item.sku || input.item.id || '').trim();
  const title = String(input.item.name || '').trim();
  if (!inventoryItemId || !title) {
    return { success: false, error: 'Invalid inventory item.' };
  }

  const photoUrl = input.item.image_url || (Array.isArray(input.item.images) ? input.item.images[0] : null) || null;
  const uploadedPhoto = photoUrl ? await uploadMarketplacePhoto(user?.org_id || 'inv', inventoryItemId, photoUrl) : null;

  try {
    const res = await fetch(`${BACKEND_URL}/api/marketplace/listings/publish-inventory`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        inventoryItemId,
        title,
        photoUrl: uploadedPhoto,
        publicPrice: Number(input.publicPrice),
        category: String(input.category || input.item.category || '').trim(),
        quantity: Number(input.item.total_stock) || 0,
        lowStockThreshold: Number(input.item.safety_stock) || 0,
        isPublished: Boolean(input.isPublished),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (data?.error === 'NO_STORE') {
      return { success: false, noStore: true, error: 'Create your store first before publishing.' };
    }
    if (res.ok && data?.listing) {
      return { success: true, listing: data.listing };
    }
    return { success: false, error: data?.error || 'Could not update marketplace listing.' };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Network error publishing item.' };
  }
}

export async function bulkPublishInventoryItems(items: ProductItem[]): Promise<{
  success: boolean;
  publishedCount: number;
  failedCount: number;
  noStore?: boolean;
  error?: string;
}> {
  const { token } = await getAuthSession();
  if (!token) return { success: false, publishedCount: 0, failedCount: items.length, error: 'Please log in again.' };
  if (!items || items.length === 0) {
    return { success: false, publishedCount: 0, failedCount: 0, error: 'Select at least one item.' };
  }

  // Strictly build public-only payloads (no cost, supplier, notes, or private data)
  const payloadItems = items.map((it) => ({
    inventoryItemId: String(it.sku || it.id || '').trim(),
    title: String(it.name || '').trim(),
    photoUrl: it.image_url || (Array.isArray(it.images) ? it.images[0] : null) || null,
    publicPrice: Number(it.price) || 0,
    category: String(it.category || '').trim(),
    quantity: Number(it.total_stock) || 0,
    lowStockThreshold: Number(it.safety_stock) || 0,
  }));

  try {
    const res = await fetch(`${BACKEND_URL}/api/marketplace/listings/bulk-publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ items: payloadItems }),
    });
    const data = await res.json().catch(() => ({}));
    if (data?.error === 'NO_STORE') {
      return { success: false, publishedCount: 0, failedCount: items.length, noStore: true, error: 'Create your store first.' };
    }
    if (res.ok && data?.success) {
      return {
        success: true,
        publishedCount: Number(data.publishedCount) || 0,
        failedCount: Number(data.failedCount) || 0,
      };
    }
    return { success: false, publishedCount: 0, failedCount: items.length, error: data?.error || 'Bulk publish failed.' };
  } catch (e: any) {
    return { success: false, publishedCount: 0, failedCount: items.length, error: e?.message || 'Network error during bulk publish.' };
  }
}

export async function saveManualListing(input: {
  id?: string;
  type: ListingType;
  title: string;
  photoUrl?: string | null;
  imageUrls?: string[];
  currency?: string;
  publicPrice?: number;
  priceOnRequest: boolean;
  category: string;
  description?: string;
  city: string;
  area: string;
  isPublished: boolean;
  clientId?: string;
}): Promise<{ success: boolean; listing?: MarketplaceListing; failedPhotoUris?: string[]; error?: string }> {
  const { token, user } = await getAuthSession();
  if (!token) return { success: false, error: 'Please log in again.' };

  if (!input.title?.trim()) return { success: false, error: 'Title is required.' };
  if (!input.priceOnRequest && (!Number.isFinite(Number(input.publicPrice)) || Number(input.publicPrice) < 0)) {
    return { success: false, error: 'Price is required unless Price on Request is selected.' };
  }
  if (!input.category?.trim()) return { success: false, error: 'Category is required.' };
  if (!input.city?.trim() || !input.area?.trim()) return { success: false, error: 'City and Area are required.' };

  const rawPhotoList = Array.isArray(input.imageUrls) && input.imageUrls.length > 0
    ? input.imageUrls.slice(0, 6)
    : (input.photoUrl ? [input.photoUrl] : []);

  let uploadedUrls: string[] = [];
  if (rawPhotoList.length > 0) {
    const batch = await uploadMarketplacePhotosBatch(user?.org_id || 'manual', `listing_${Date.now()}`, rawPhotoList);
    if (batch.failedUris.length > 0) {
      return {
        success: false,
        failedPhotoUris: batch.failedUris,
        error: `${batch.failedUris.length} photo(s) failed to upload. Remove or retry failed photos.`,
      };
    }
    uploadedUrls = batch.uploadedUrls;
  }
  const uploadedPhoto = uploadedUrls[0] || null;

  try {
    const res = await fetch(`${BACKEND_URL}/api/marketplace/listings/save-manual`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        ...input,
        title: input.title.trim(),
        description: String(input.description || '').trim().slice(0, 500),
        photoUrl: uploadedPhoto,
        imageUrl: uploadedPhoto,
        imageUrls: uploadedUrls,
        clientId: input.clientId || `man-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.listing) {
      return { success: true, listing: data.listing };
    }
    return { success: false, error: data?.error || 'Could not save listing.' };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Network error saving listing.' };
  }
}

export async function toggleListingPublish(id: string, isPublished: boolean): Promise<{ success: boolean; listing?: MarketplaceListing; error?: string }> {
  const { token } = await getAuthSession();
  if (!token) return { success: false, error: 'Please log in again.' };
  try {
    const res = await fetch(`${BACKEND_URL}/api/marketplace/listings/toggle-publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ id, isPublished }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.listing) return { success: true, listing: data.listing };
    return { success: false, error: data?.error || 'Could not update listing status.' };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Network error.' };
  }
}

export async function deleteManualListing(id: string): Promise<{ success: boolean; error?: string }> {
  const { token } = await getAuthSession();
  if (!token) return { success: false, error: 'Please log in again.' };
  try {
    const res = await fetch(`${BACKEND_URL}/api/marketplace/listings/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ id }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.success) return { success: true };
    return { success: false, error: data?.error || 'Could not delete listing.' };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Network error.' };
  }
}

export async function editMarketplaceListing(input: {
  id: string;
  title: string;
  photoUri?: string | null;
  imageUrls?: string[];
  removePhoto?: boolean;
  publicPrice: number;
  priceOnRequest?: boolean;
  currency?: string;
  category: string;
  description?: string;
  type?: ListingType;
  city?: string;
  area?: string;
}): Promise<{ success: boolean; listing?: MarketplaceListing; failedPhotoUris?: string[]; error?: string }> {
  const { token, user } = await getAuthSession();
  if (!token) return { success: false, error: 'Session expired. Please log in again.' };
  if (!input.title.trim()) return { success: false, error: 'Title is required.' };
  if (!input.priceOnRequest && (!Number.isFinite(Number(input.publicPrice)) || Number(input.publicPrice) <= 0)) {
    return { success: false, error: 'Public price must be greater than 0.' };
  }

  let uploadedPhoto: string | null | undefined = undefined;
  let uploadedImageUrls: string[] | undefined = undefined;

  if (Array.isArray(input.imageUrls)) {
    const batch = await uploadMarketplacePhotosBatch(user?.org_id || 'mkt', input.id, input.imageUrls.slice(0, 6));
    if (batch.failedUris.length > 0) {
      return {
        success: false,
        failedPhotoUris: batch.failedUris,
        error: `${batch.failedUris.length} photo(s) failed to upload. Previous listing photos were preserved.`,
      };
    }
    uploadedImageUrls = batch.uploadedUrls;
    uploadedPhoto = uploadedImageUrls[0] || null;
  } else if (input.removePhoto) {
    uploadedPhoto = null;
    uploadedImageUrls = [];
  } else if (input.photoUri) {
    const resUrl = await uploadMarketplacePhoto(user?.org_id || 'mkt', input.id, input.photoUri);
    if (!resUrl) {
      return { success: false, error: 'Photo upload failed. Your previous photo was kept.' };
    }
    uploadedPhoto = resUrl;
  }

  const path = '/api/marketplace/listings/edit';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        id: input.id,
        title: input.title.trim(),
        category: input.category.trim(),
        description: (input.description || '').trim().slice(0, 500),
        publicPrice: input.priceOnRequest ? 0 : Number(input.publicPrice),
        priceOnRequest: Boolean(input.priceOnRequest),
        ...(input.currency ? { currency: input.currency.trim().toUpperCase() } : {}),
        ...(uploadedImageUrls !== undefined ? { imageUrls: uploadedImageUrls, photoUrl: uploadedPhoto } : input.removePhoto ? { removePhoto: true, photoUrl: null } : uploadedPhoto !== undefined ? { photoUrl: uploadedPhoto } : {}),
        ...(input.type ? { type: input.type } : {}),
        ...(input.city !== undefined ? { city: input.city.trim() } : {}),
        ...(input.area !== undefined ? { area: input.area.trim() } : {}),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.listing) return { success: true, listing: data.listing };
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not update listing');
    return { success: false, error: formatted.message };
  } catch (e: any) {
    return { success: false, error: `Could not update listing: ${e?.message || 'Network error.'}` };
  }
}

export async function setPendingBulkPublishItems(items: ProductItem[]): Promise<void> {
  const { user } = await getAuthSession();
  const uid = String(user?.uid || user?.id || '').trim();
  const orgId = String(user?.org_id || '').trim();
  if (!uid) return;
  await AsyncStorage.setItem(pendingBulkKey(uid, orgId), JSON.stringify(items || [])).catch(() => {});
}

export async function consumePendingBulkPublishItems(): Promise<ProductItem[]> {
  const { user } = await getAuthSession();
  const uid = String(user?.uid || user?.id || '').trim();
  const orgId = String(user?.org_id || '').trim();
  if (!uid) return [];
  try {
    const raw = await AsyncStorage.getItem(pendingBulkKey(uid, orgId));
    if (!raw) return [];
    await AsyncStorage.removeItem(pendingBulkKey(uid, orgId)).catch(() => {});
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// ==================== BUYER SHOP, CART, PAYMENT SETUP & ORDERS ====================

const EMPTY_CART: MarketplaceCart = {
  storeId: null,
  storeName: '',
  currency: 'NGN',
  storeDeliveryOption: 'Pickup only',
  storeDeliveryFee: 0,
  hasDeliveryFeeSet: false,
  storePaymentEnabled: false,
  items: [],
};

function cartCacheKey(uid: string, orgId?: string): string {
  return `marketplace_cart_v1:${String(orgId || 'personal')}:${String(uid || 'anon')}`;
}

const SHOP_CACHE_KEY = 'smartstock_shop_listings_cache_v1';

export async function fetchShopListings(filters?: {
  search?: string;
  category?: string;
  city?: string;
  area?: string;
  storeId?: string;
}): Promise<{ success: boolean; listings: ShopListing[]; offline?: boolean; error?: string }> {
  const path = '/api/marketplace/shop/listings';
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 12000) : null;
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(filters || {}),
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (timeoutId) clearTimeout(timeoutId);
    const data = await res.json().catch(() => ({}));
    if (res.ok && Array.isArray(data?.listings)) {
      if (!filters || (!filters.search && !filters.category && !filters.storeId)) {
        await AsyncStorage.setItem(SHOP_CACHE_KEY, JSON.stringify(data.listings)).catch(() => {});
      }
      return { success: true, listings: data.listings, offline: false };
    }
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not load products');
    const cachedRaw = await AsyncStorage.getItem(SHOP_CACHE_KEY).catch(() => null);
    if (cachedRaw) {
      const cached = JSON.parse(cachedRaw);
      if (Array.isArray(cached) && cached.length > 0) {
        return { success: true, listings: cached, offline: true, error: formatted.message };
      }
    }
    return { success: false, listings: [], error: formatted.message || 'Could not load products. Tap to retry.' };
  } catch (e: any) {
    console.warn(`[Marketplace API] POST ${path} -> ${e?.name === 'AbortError' ? 'TIMEOUT_12S' : 'NETWORK_ERROR'}`);
    try {
      const cachedRaw = await AsyncStorage.getItem(SHOP_CACHE_KEY);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw);
        if (Array.isArray(cached)) {
          return { success: true, listings: cached, offline: true };
        }
      }
    } catch {}
    return { success: false, listings: [], error: 'Could not load products. Tap to retry.' };
  }
}

export async function getLocalCart(): Promise<MarketplaceCart> {
  const { user } = await getAuthSession();
  const uid = String(user?.uid || user?.id || '').trim();
  if (!uid) return { ...EMPTY_CART, items: [] };
  try {
    const raw = await AsyncStorage.getItem(cartCacheKey(uid, user?.org_id));
    if (!raw) return { ...EMPTY_CART, items: [] };
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.items)) return { ...EMPTY_CART, items: [] };
    return parsed;
  } catch {
    return { ...EMPTY_CART, items: [] };
  }
}

export async function saveLocalCart(cart: MarketplaceCart): Promise<void> {
  const { user } = await getAuthSession();
  const uid = String(user?.uid || user?.id || '').trim();
  if (!uid) return;
  await AsyncStorage.setItem(cartCacheKey(uid, user?.org_id), JSON.stringify(cart)).catch(() => {});
}

export async function clearLocalCart(): Promise<MarketplaceCart> {
  const fresh: MarketplaceCart = { ...EMPTY_CART, items: [] };
  await saveLocalCart(fresh);
  return fresh;
}

function toCartItem(listing: ShopListing, quantity: number): CartItem {
  return {
    listingId: listing.id,
    storeId: listing.storeId,
    storeName: listing.storeName,
    currency: String(listing.currency || 'NGN').toUpperCase(),
    title: listing.title,
    photoUrl: listing.photoUrl,
    publicPrice: Number(listing.publicPrice) || 0,
    priceOnRequest: Boolean(listing.priceOnRequest),
    quantity: Math.max(1, Math.floor(quantity)),
    stockStatus: listing.stockStatus,
    storeDeliveryOption: listing.storeDeliveryOption || 'Pickup only',
    storeDeliveryFee: Number(listing.storeDeliveryFee) || 0,
    hasDeliveryFeeSet: Boolean(listing.hasDeliveryFeeSet),
    storePaymentEnabled: Boolean(listing.storePaymentEnabled),
  };
}

export function evaluateCartAddition(
  currentCart: MarketplaceCart,
  listing: ShopListing,
  quantity: number
): { status: 'added' | 'conflict' | 'error'; cart: MarketplaceCart; conflictStoreName?: string; error?: string } {
  if (listing.priceOnRequest || Number(listing.publicPrice) <= 0) {
    return { status: 'error', cart: currentCart, error: 'Price on Request items cannot be added to online checkout. Use Chat on WhatsApp.' };
  }
  if (listing.stockStatus === 'Out of Stock') {
    return { status: 'error', cart: currentCart, error: `${listing.title} is currently Out of Stock.` };
  }
  const listingCurrency = String(listing.currency || 'NGN').toUpperCase();
  if (currentCart.items.length > 0 && currentCart.currency && currentCart.currency !== listingCurrency) {
    return {
      status: 'error',
      cart: currentCart,
      error: `Your cart uses ${currentCart.currency}. You cannot mix ${listingCurrency} items in the same checkout.`,
    };
  }
  if (currentCart.items.length > 0 && currentCart.storeId && currentCart.storeId !== listing.storeId) {
    return {
      status: 'conflict',
      cart: currentCart,
      conflictStoreName: currentCart.storeName || 'another store',
    };
  }
  const existingIdx = currentCart.items.findIndex((it) => it.listingId === listing.id);
  const nextItems = [...currentCart.items];
  const qty = Math.max(1, Math.floor(quantity));
  if (existingIdx >= 0) {
    nextItems[existingIdx] = { ...nextItems[existingIdx], quantity: nextItems[existingIdx].quantity + qty };
  } else {
    nextItems.push(toCartItem(listing, qty));
  }
  const nextCart: MarketplaceCart = {
    storeId: listing.storeId,
    storeName: listing.storeName,
    currency: listingCurrency,
    storeDeliveryOption: listing.storeDeliveryOption || 'Pickup only',
    storeDeliveryFee: Number(listing.storeDeliveryFee) || 0,
    hasDeliveryFeeSet: Boolean(listing.hasDeliveryFeeSet),
    storePaymentEnabled: Boolean(listing.storePaymentEnabled),
    items: nextItems,
  };
  return { status: 'added', cart: nextCart };
}

export async function addItemToCart(
  listing: ShopListing,
  quantity = 1
): Promise<{ status: 'added' | 'conflict' | 'error'; cart: MarketplaceCart; conflictStoreName?: string; error?: string }> {
  const current = await getLocalCart();
  const result = evaluateCartAddition(current, listing, quantity);
  if (result.status === 'added') {
    await saveLocalCart(result.cart);
  }
  return result;
}

export async function replaceCartWithItem(listing: ShopListing, quantity = 1): Promise<MarketplaceCart> {
  const nextCart: MarketplaceCart = {
    storeId: listing.storeId,
    storeName: listing.storeName,
    currency: String(listing.currency || 'NGN').toUpperCase(),
    storeDeliveryOption: listing.storeDeliveryOption || 'Pickup only',
    storeDeliveryFee: Number(listing.storeDeliveryFee) || 0,
    hasDeliveryFeeSet: Boolean(listing.hasDeliveryFeeSet),
    storePaymentEnabled: Boolean(listing.storePaymentEnabled),
    items: [toCartItem(listing, quantity)],
  };
  await saveLocalCart(nextCart);
  return nextCart;
}

export async function updateCartItemQty(listingId: string, quantity: number): Promise<MarketplaceCart> {
  const current = await getLocalCart();
  const nextItems = current.items
    .map((it) => (it.listingId === listingId ? { ...it, quantity: Math.floor(quantity) } : it))
    .filter((it) => it.quantity > 0);
  const nextCart: MarketplaceCart =
    nextItems.length === 0 ? { ...EMPTY_CART, items: [] } : { ...current, items: nextItems };
  await saveLocalCart(nextCart);
  return nextCart;
}

export async function fetchPaystackBanks(options?: {
  country?: string;
  currency?: string;
}): Promise<{ success: boolean; banks: PaystackBank[]; error?: string }> {
  const { token } = await getAuthSession();
  if (!token) return { success: false, banks: [], error: 'Session expired. Please log in again.' };
  const path = '/api/marketplace/banks';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(options || {}),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && Array.isArray(data?.banks)) {
      return { success: true, banks: data.banks };
    }
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not load banks');
    return { success: false, banks: [], error: formatted.message };
  } catch (e: any) {
    return { success: false, banks: [], error: `Could not load banks: ${e?.message || 'Network error.'}` };
  }
}

export async function saveSellerPaymentSetup(input: {
  bankCode?: string;
  bankName: string;
  accountNumber: string;
  accountName: string;
  providerType?: 'bank' | 'wallet';
  mode?: 'direct' | 'paystack';
  country?: string;
  settlementCurrency?: string;
}): Promise<{ success: boolean; store?: MarketplaceStore; error?: string }> {
  const { token, user } = await getAuthSession();
  if (!token) return { success: false, error: 'Session expired. Please log in again.' };
  if (!String(input.bankName || '').trim()) return { success: false, error: 'Enter or select a bank / wallet provider.' };
  const cleanAcct = String(input.accountNumber || '').replace(/\s+/g, '');
  if (!/^\d{6,16}$/.test(cleanAcct)) return { success: false, error: 'Account number must be 6 to 16 digits.' };
  if (!String(input.accountName || '').trim() && !input.bankCode) {
    return { success: false, error: 'Account name is required.' };
  }

  const path = '/api/marketplace/store/payment-setup';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        bankCode: String(input.bankCode || '').trim(),
        bankName: input.bankName.trim(),
        accountNumber: cleanAcct,
        accountName: String(input.accountName || '').trim(),
        providerType: input.providerType || 'bank',
        mode: input.mode || (input.bankCode ? 'paystack' : 'direct'),
        ...(input.country ? { country: input.country } : {}),
        ...(input.settlementCurrency ? { settlementCurrency: input.settlementCurrency } : {}),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.store) {
      const uid = String(user?.uid || user?.id || '').trim();
      if (uid) {
        await AsyncStorage.setItem(storeCacheKey(uid, user?.org_id), JSON.stringify(data.store)).catch(() => {});
      }
      return { success: true, store: data.store };
    }
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not save payment setup');
    return { success: false, error: formatted.message };
  } catch (e: any) {
    return { success: false, error: `Could not save payment setup: ${e?.message || 'Network error.'}` };
  }
}

export async function deleteSellerPaymentSetup(): Promise<{ success: boolean; store?: MarketplaceStore; error?: string }> {
  const { token, user } = await getAuthSession();
  if (!token) return { success: false, error: 'Session expired. Please log in again.' };
  const path = '/api/marketplace/store/payment-delete';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({}),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.store) {
      const uid = String(user?.uid || user?.id || '').trim();
      if (uid) {
        await AsyncStorage.setItem(storeCacheKey(uid, user?.org_id), JSON.stringify(data.store)).catch(() => {});
      }
      return { success: true, store: data.store };
    }
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not remove payment setup');
    return { success: false, error: formatted.message };
  } catch (e: any) {
    return { success: false, error: `Could not remove payment setup: ${e?.message || 'Network error.'}` };
  }
}

export async function createMarketplaceOrder(input: {
  storeId: string;
  items: Array<{ listingId: string; quantity: number }>;
  deliveryOption: 'Pickup' | 'Delivery' | 'Buyer-arranged pickup';
  paymentMethod?: 'DIRECT_BANK_TRANSFER' | 'PAY_ON_PICKUP' | 'PAY_ON_DELIVERY' | 'PAYSTACK';
  buyerName: string;
  buyerPhone: string;
  buyerEmail: string;
  buyerAddress?: string;
  buyerArea?: string;
  buyerCity?: string;
  idempotencyKey?: string;
  clientReference?: string;
  expectedDeliveryFee?: number;
  expectedTotal?: number;
}): Promise<{ success: boolean; pendingSync?: boolean; order?: MarketplaceOrder; authorizationUrl?: string; reference?: string; error?: string }> {
  const { token, user } = await getAuthSession();
  if (!token) return { success: false, error: 'Session expired. Please log in again.' };

  if (!input.buyerName.trim()) return { success: false, error: 'Full name is required.' };
  if (!input.buyerPhone.trim()) return { success: false, error: 'Phone number is required.' };
  const pm = input.paymentMethod || 'PAYSTACK';
  if (pm === 'PAYSTACK' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.buyerEmail.trim())) {
    return { success: false, error: 'Valid email address is required for Paystack payment.' };
  }
  if (input.deliveryOption === 'Delivery' && !String(input.buyerAddress || '').trim()) {
    return { success: false, error: 'Delivery address is required when Delivery is selected.' };
  }

  const clientReference = input.clientReference || `MKT-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;
  const path = '/api/marketplace/orders/create';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...input, paymentMethod: pm, clientReference }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.order) {
      return {
        success: true,
        order: data.order,
        authorizationUrl: data.authorizationUrl || '',
        reference: data.reference || data.order.reference,
      };
    }
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not place order');
    return { success: false, error: formatted.message };
  } catch (e: any) {
    if (pm !== 'PAYSTACK' && user?.uid) {
      // Queue direct/manual order offline with idempotency key + clientReference
      const queueKey = `smartstock_pending_orders_${user.uid}`;
      const existingRaw = await AsyncStorage.getItem(queueKey).catch(() => null);
      const list = existingRaw ? JSON.parse(existingRaw) : [];
      list.push({ ...input, paymentMethod: pm, clientReference, queuedAt: new Date().toISOString() });
      await AsyncStorage.setItem(queueKey, JSON.stringify(list)).catch(() => {});
      return {
        success: true,
        pendingSync: true,
        reference: clientReference,
        order: {
          id: clientReference,
          reference: clientReference,
          status: 'AWAITING_PAYMENT',
          payment_method: pm,
          buyerId: user.uid,
          sellerId: '',
          storeId: input.storeId,
          storeName: 'Store (Waiting for Connection)',
          items: [],
          subtotal: input.expectedTotal || 0,
          deliveryFee: input.expectedDeliveryFee || 0,
          total: input.expectedTotal || 0,
          deliveryOption: input.deliveryOption,
          buyerName: input.buyerName,
          buyerPhone: input.buyerPhone,
          buyerEmail: input.buyerEmail,
          buyerAddress: input.buyerAddress,
          pendingSync: true,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      };
    }
    return { success: false, error: `Could not place order: ${e?.message || 'Network error.'}` };
  }
}

export async function verifyMarketplaceOrder(
  orderId: string,
  reference: string
): Promise<{ success: boolean; order?: MarketplaceOrder; error?: string }> {
  const { token } = await getAuthSession();
  if (!token) return { success: false, error: 'Session expired. Please log in again.' };
  const path = '/api/marketplace/orders/verify';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ orderId, reference }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.order) {
      return { success: true, order: data.order };
    }
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Payment verification failed');
    return { success: false, error: formatted.message };
  } catch (e: any) {
    return { success: false, error: `Payment verification failed: ${e?.message || 'Network error.'}` };
  }
}

export async function fetchBuyerOrders(): Promise<{ success: boolean; orders: MarketplaceOrder[]; error?: string }> {
  const { token } = await getAuthSession();
  if (!token) return { success: false, orders: [], error: 'Please log in again.' };
  const path = '/api/marketplace/orders/buyer';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({}),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && Array.isArray(data?.orders)) return { success: true, orders: data.orders };
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not load purchases');
    return { success: false, orders: [], error: formatted.message };
  } catch (e: any) {
    return { success: false, orders: [], error: e?.message || 'Network error.' };
  }
}

export async function fetchSellerOrders(): Promise<{ success: boolean; orders: MarketplaceOrder[]; error?: string }> {
  const { token } = await getAuthSession();
  if (!token) return { success: false, orders: [], error: 'Please log in again.' };
  const path = '/api/marketplace/orders/seller';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({}),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && Array.isArray(data?.orders)) return { success: true, orders: data.orders };
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not load sales orders');
    return { success: false, orders: [], error: formatted.message };
  } catch (e: any) {
    return { success: false, orders: [], error: e?.message || 'Network error.' };
  }
}

export async function updateSellerOrderStatus(
  orderId: string,
  status: MarketplaceOrderStatus
): Promise<{ success: boolean; order?: MarketplaceOrder; error?: string }> {
  const { token } = await getAuthSession();
  if (!token) return { success: false, error: 'Please log in again.' };
  const path = '/api/marketplace/orders/update-status';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ orderId, status }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.order) return { success: true, order: data.order };
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not update order status');
    return { success: false, error: formatted.message };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Network error.' };
  }
}

export async function confirmMarketplaceDelivery(
  orderId: string,
  deliveryCode?: string
): Promise<{ success: boolean; order?: MarketplaceOrder; error?: string }> {
  const { token } = await getAuthSession();
  if (!token) return { success: false, error: 'Please log in again.' };
  const path = '/api/marketplace/orders/confirm-delivery';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ orderId, ...(deliveryCode ? { deliveryCode: deliveryCode.trim() } : {}) }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.order) return { success: true, order: data.order };
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not confirm delivery');
    return { success: false, error: formatted.message };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Network error.' };
  }
}

export async function regenerateDeliveryCode(
  orderId: string
): Promise<{ success: boolean; order?: MarketplaceOrder; error?: string }> {
  const { token } = await getAuthSession();
  if (!token) return { success: false, error: 'Please log in again.' };
  const path = '/api/marketplace/orders/regenerate-delivery-code';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ orderId }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.order) return { success: true, order: data.order };
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not regenerate code');
    return { success: false, error: formatted.message };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Network error.' };
  }
}

export async function cancelMarketplaceOrder(
  orderId: string,
  reason?: string
): Promise<{ success: boolean; order?: MarketplaceOrder; error?: string }> {
  const { token } = await getAuthSession();
  if (!token) return { success: false, error: 'Please log in again.' };
  const path = '/api/marketplace/orders/cancel';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ orderId, reason }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.order) return { success: true, order: data.order };
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not cancel order');
    return { success: false, error: formatted.message };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Network error.' };
  }
}

export async function reportMarketplaceListing(
  listingId: string,
  reason: string
): Promise<{ success: boolean; error?: string }> {
  const { token } = await getAuthSession();
  if (!token) return { success: false, error: 'Please log in again.' };
  const path = '/api/marketplace/listings/report';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ listingId, reason }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.success) return { success: true };
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not submit report');
    return { success: false, error: formatted.message };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Network error.' };
  }
}

export async function submitOrderPaymentProof(input: {
  orderId: string;
  proofUri?: string | null;
  transferNote?: string;
}): Promise<{ success: boolean; order?: MarketplaceOrder; error?: string }> {
  const { token, user } = await getAuthSession();
  if (!token) return { success: false, error: 'Please log in again.' };
  let proofUrl: string | null = null;
  if (input.proofUri) {
    proofUrl = input.proofUri.startsWith('https://')
      ? input.proofUri
      : await uploadMarketplacePhoto(user?.org_id || 'proof', `proof_${input.orderId}`, input.proofUri);
  }
  const path = '/api/marketplace/orders/submit-payment-proof';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        orderId: input.orderId,
        ...(proofUrl ? { proofUrl } : {}),
        ...(input.transferNote ? { transferNote: input.transferNote } : {}),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.order) return { success: true, order: data.order };
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not submit payment confirmation');
    return { success: false, error: formatted.message };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Network error.' };
  }
}

export async function confirmOrderPaymentReceived(input: {
  orderId: string;
  decision: 'RECEIVED' | 'NOT_RECEIVED';
  reason?: string;
}): Promise<{ success: boolean; order?: MarketplaceOrder; error?: string }> {
  const { token } = await getAuthSession();
  if (!token) return { success: false, error: 'Please log in again.' };
  const path = '/api/marketplace/orders/confirm-payment-received';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(input),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.order) return { success: true, order: data.order };
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not update payment status');
    return { success: false, error: formatted.message };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Network error.' };
  }
}

export async function markOrderRefunded(orderId: string, note?: string): Promise<{ success: boolean; order?: MarketplaceOrder; error?: string }> {
  const { token } = await getAuthSession();
  if (!token) return { success: false, error: 'Please log in again.' };
  const path = '/api/marketplace/orders/mark-refunded';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ orderId, note }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.order) return { success: true, order: data.order };
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not mark refunded');
    return { success: false, error: formatted.message };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Network error.' };
  }
}

export async function reportOrderProblem(input: {
  orderId: string;
  category: string;
  description: string;
  evidenceUris?: string[];
}): Promise<{ success: boolean; order?: MarketplaceOrder; report?: MarketplaceReportRecord; error?: string }> {
  const { token, user } = await getAuthSession();
  if (!token) return { success: false, error: 'Please log in again.' };
  let evidenceUrls: string[] = [];
  if (Array.isArray(input.evidenceUris) && input.evidenceUris.length > 0) {
    const up = await uploadMarketplacePhotosBatch(user?.org_id || 'dispute', `disp_${input.orderId}`, input.evidenceUris);
    evidenceUrls = up.uploadedUrls;
  }
  const path = '/api/marketplace/orders/report-problem';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        orderId: input.orderId,
        category: input.category,
        description: input.description,
        evidenceUrls,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.order) return { success: true, order: data.order, report: data.report };
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not submit problem report');
    return { success: false, error: formatted.message };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Network error.' };
  }
}

export async function rateMarketplaceOrder(input: {
  orderId: string;
  rating: number;
  comment?: string;
}): Promise<{ success: boolean; order?: MarketplaceOrder; error?: string }> {
  const { token } = await getAuthSession();
  if (!token) return { success: false, error: 'Please log in again.' };
  const path = '/api/marketplace/orders/rate';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(input),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.order) return { success: true, order: data.order };
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not submit rating');
    return { success: false, error: formatted.message };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Network error.' };
  }
}

export async function createMarketplaceReport(input: {
  storeId?: string;
  listingId?: string;
  orderId?: string;
  targetUid?: string;
  category: string;
  description: string;
  evidenceUris?: string[];
}): Promise<{ success: boolean; report?: MarketplaceReportRecord; error?: string }> {
  const { token, user } = await getAuthSession();
  if (!token) return { success: false, error: 'Please log in again.' };
  let evidenceUrls: string[] = [];
  if (Array.isArray(input.evidenceUris) && input.evidenceUris.length > 0) {
    const up = await uploadMarketplacePhotosBatch(user?.org_id || 'report', `rep_${Date.now()}`, input.evidenceUris);
    evidenceUrls = up.uploadedUrls;
  }
  const path = '/api/marketplace/reports/create';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...input, evidenceUrls }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.report) return { success: true, report: data.report };
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not submit report');
    return { success: false, error: formatted.message };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Network error.' };
  }
}

export async function fetchMyReports(): Promise<{ success: boolean; filed: MarketplaceReportRecord[]; againstMe: MarketplaceReportRecord[]; error?: string }> {
  const { token } = await getAuthSession();
  if (!token) return { success: false, filed: [], againstMe: [], error: 'Please log in again.' };
  const path = '/api/marketplace/reports/mine';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({}),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.success) return { success: true, filed: data.filed || [], againstMe: data.againstMe || [] };
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not load reports');
    return { success: false, filed: [], againstMe: [], error: formatted.message };
  } catch (e: any) {
    return { success: false, filed: [], againstMe: [], error: e?.message || 'Network error.' };
  }
}

export async function submitReportAppeal(input: {
  reportId: string;
  appealText: string;
  evidenceUris?: string[];
}): Promise<{ success: boolean; report?: MarketplaceReportRecord; error?: string }> {
  const { token, user } = await getAuthSession();
  if (!token) return { success: false, error: 'Please log in again.' };
  let evidenceUrls: string[] = [];
  if (Array.isArray(input.evidenceUris) && input.evidenceUris.length > 0) {
    const up = await uploadMarketplacePhotosBatch(user?.org_id || 'appeal', `app_${input.reportId}`, input.evidenceUris);
    evidenceUrls = up.uploadedUrls;
  }
  const path = '/api/marketplace/reports/appeal';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ reportId: input.reportId, appealText: input.appealText, evidenceUrls }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.report) return { success: true, report: data.report };
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not submit appeal');
    return { success: false, error: formatted.message };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Network error.' };
  }
}

export async function fetchAdminReports(): Promise<{ success: boolean; reports: MarketplaceReportRecord[]; error?: string }> {
  const { token } = await getAuthSession();
  if (!token) return { success: false, reports: [], error: 'Please log in again.' };
  const path = '/api/marketplace/admin/reports/list';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({}),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && Array.isArray(data?.reports)) return { success: true, reports: data.reports };
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not load admin reports');
    return { success: false, reports: [], error: formatted.message };
  } catch (e: any) {
    return { success: false, reports: [], error: e?.message || 'Network error.' };
  }
}

export async function reviewAdminReport(input: {
  reportId: string;
  status: 'Open' | 'Under Review' | 'Resolved' | 'Dismissed' | 'Action Taken';
  action?: string;
  adminNote?: string;
}): Promise<{ success: boolean; report?: MarketplaceReportRecord; error?: string }> {
  const { token } = await getAuthSession();
  if (!token) return { success: false, error: 'Please log in again.' };
  const path = '/api/marketplace/admin/reports/review';
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(input),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.report) return { success: true, report: data.report };
    const formatted = formatMarketplaceApiError('POST', path, res.status, data, 'Could not review report');
    return { success: false, error: formatted.message };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Network error.' };
  }
}
