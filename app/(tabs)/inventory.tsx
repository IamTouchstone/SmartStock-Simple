import React, { useState, useEffect, useCallback } from 'react';
import { StyleSheet, Text, View, TextInput, FlatList, TouchableOpacity, RefreshControl, ActivityIndicator, Alert, ScrollView, Modal, Platform, Image } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useRouter, useLocalSearchParams } from 'expo-router';
import DateTimePicker from '@react-native-community/datetimepicker';
import * as ImagePicker from 'expo-image-picker';
import { Ionicons } from '@expo/vector-icons';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { storage } from '../../firebaseConfig';
import { getAuthSession, getInventory, ProductItem, approveRedistribution, getBranches, updateProduct, deleteProduct, updateMarketDates, getProductHistory as getProductHistoryBySku } from '../../services/inventoryService';
import { getSupplierForSku, recordExpiry, getExpiryHistory } from '../../services/expiryHistoryService';
import { getProductHistory } from '../../services/historyService';

type FilterType = 'all' | 'market' | 'requests' | 'customer' | 'fastest' | 'stagnated' | 'expiring90' | 'expiring' | 'expiring7' | 'expiring30' | 'countdown' | 'expired' | 'lowstock' | 'units';
type ApprovalKind = 'edit' | 'delete' | 'transfer' | 'disposal' | 'image' | null;

function parseDate(raw: any): Date | null {
  if (!raw) return null;
  if (raw instanceof Date) return raw;
  if (typeof raw?.toDate === 'function') return raw.toDate();
  if (typeof raw === 'string' || typeof raw === 'number') {
    const d = new Date(raw);
    return isNaN(d.getTime()) ? null : d;
  }
  return null;
}
function startOfDay(d: Date): Date {
  const c = new Date(d);
  c.setHours(0, 0, 0, 0);
  return c;
}
function expiryDay(raw: any): Date | null {
  const d = parseDate(raw);
  if (!d) return null;
  return startOfDay(d);
}
function formatDate(raw: any): string {
  const d = parseDate(raw);
  if (!d) return '-';
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}
function normBranch(s: any): string { return String(s || '').trim().toLowerCase(); }
function cleanBranch(s: any): string { return String(s || '').trim(); }
function formatDateTime(raw: any): string {
  const d = parseDate(raw);
  if (!d) return '';
  return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export default function InventoryScreen({ initialFilter }: { initialFilter?: FilterType } = {}) {
  const router = useRouter();
  const params = useLocalSearchParams() as any;
  const paramFilter = params?.filter as FilterType | undefined;
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [branches, setBranches] = useState<string[]>(['Main Warehouse']);
  const [search, setSearch] = useState('');
  const [activeFilter, setActiveFilter] = useState<FilterType>(initialFilter || paramFilter || 'all');
  const [userOrgId, setUserOrgId] = useState('');
  const [currencySymbol, setCurrencySymbol] = useState('₦');
  const [showMarketPicker, setShowMarketPicker] = useState(false);
  const [marketPickerProduct, setMarketPickerProduct] = useState<ProductItem | null>(null);
  const [tempMarketDate, setTempMarketDate] = useState(new Date());
  const [showTransferModal, setShowTransferModal] = useState(false);
  const [transferProduct, setTransferProduct] = useState<ProductItem|null>(null);
  const [fromBranch, setFromBranch] = useState('');
  const [toBranch, setToBranch] = useState('');
  const [transferQty, setTransferQty] = useState('');
  const [transferSaving, setTransferSaving] = useState(false);
  const [localHistory, setLocalHistory] = useState<any[]>([]);
  const [showEditModal, setShowEditModal] = useState(false);
  const [editProduct, setEditProduct] = useState<ProductItem|null>(null);
  const [editName, setEditName] = useState('');
  const [editPrice, setEditPrice] = useState('');
  const [editQty, setEditQty] = useState('');
  const [editSize, setEditSize] = useState('');
  const [editExpiry, setEditExpiry] = useState('');
  const [editSupplier, setEditSupplier] = useState('');
  const [editBatch, setEditBatch] = useState('');
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [historyList, setHistoryList] = useState<any[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [showExpiryModal, setShowExpiryModal] = useState(false);
  const [expiryProduct, setExpiryProduct] = useState<ProductItem | null>(null);
  const [expiryQty, setExpiryQty] = useState('');
  const [expirySupplier, setExpirySupplier] = useState('');
  const [expiryAction, setExpiryAction] = useState<'exchanged' | 'replaced' | 'thrown_away' | ''>('');
  const [expiryNotes, setExpiryNotes] = useState('');
  const [expirySaving, setExpirySaving] = useState(false);
  const [showExpiryHistoryModal, setShowExpiryHistoryModal] = useState(false);
  const [expiryHistoryList, setExpiryHistoryList] = useState<any[]>([]);
  const [expiryHistoryLoading, setExpiryHistoryLoading] = useState(false);
  const [showImagePickerModal, setShowImagePickerModal] = useState(false);
  const [imagePickerProduct, setImagePickerProduct] = useState<ProductItem | null>(null);
  // HISTORY + APPROVAL (Priority 3)
  const [showApprovalModal, setShowApprovalModal] = useState(false);
  const [approvalName, setApprovalName] = useState('');
  const [approvalTitle, setApprovalTitle] = useState('');
  const [approvalDetails, setApprovalDetails] = useState('');
  const [approvalKind, setApprovalKind] = useState<ApprovalKind>(null);
  const [approvalProduct, setApprovalProduct] = useState<ProductItem | null>(null);
  const [pendingImage, setPendingImage] = useState<{ item: ProductItem; uri: string } | null>(null);
  const [showPerProductHistoryModal, setShowPerProductHistoryModal] = useState(false);
  const [perProductHistoryProduct, setPerProductHistoryProduct] = useState<ProductItem | null>(null);
  const [perProductHistory, setPerProductHistory] = useState<any[]>([]);
  const [perProductHistoryLoading, setPerProductHistoryLoading] = useState(false);

  const formatMoney = useCallback((value: number) => {
    return `${currencySymbol}${Number(value || 0).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }, [currencySymbol]);

  const loadData = useCallback(async () => {
    try {
      const { user } = await getAuthSession();
      if (!user) { router.replace('/phone-login'); return; }
      const orgId = user.org_id || '';
      setUserOrgId(orgId);
      setCurrencySymbol(user.currency_symbol || '₦');
      const [items, bList] = await Promise.all([getInventory(orgId), getBranches(orgId)]);
      setProducts(items);
      const fromApi: string[] = (bList || []).map((b: any) => typeof b === 'string' ? String(b).trim() : String(b?.branch || b?.name || '').trim()).filter(Boolean);
      const fromProducts: string[] = [];
      (items || []).forEach((p: any) => { (p.branches || []).forEach((br: any) => { if (br?.branch) fromProducts.push(String(br.branch)); }); });
      const mergedBranches = Array.from(new Set([...fromApi, ...fromProducts]));
      if (mergedBranches.length > 0) setBranches(mergedBranches);
    } catch (e) { console.error(e); } finally { setLoading(false); setRefreshing(false); }
  }, [router]);

  useEffect(() => { loadData(); }, [loadData]);
  useEffect(() => { if(initialFilter || paramFilter) setActiveFilter((initialFilter || paramFilter) as FilterType); }, [initialFilter, paramFilter]);
  const onRefresh = () => { setRefreshing(true); loadData(); };

  // --- APPROVAL FLOW ---
  // Every destructive / movement action goes through this. No name = no action.
  const openApproval = (kind: ApprovalKind, product: ProductItem | null, title: string, details: string) => {
    setApprovalKind(kind);
    setApprovalProduct(product);
    setApprovalTitle(title);
    setApprovalDetails(details);
    setApprovalName('');
    setShowApprovalModal(true);
  };
  const closeApproval = () => { setShowApprovalModal(false); setApprovalKind(null); setApprovalName(''); setPendingImage(null); };
  const confirmApproval = async () => {
    const name = approvalName.trim();
    if (!name) { Alert.alert('Approval required', 'Type your full name to approve this action.'); return; }
    const kind = approvalKind;
    const product = approvalProduct;
    setShowApprovalModal(false);
    setApprovalName('');
    setApprovalKind(null);
    if (kind === 'edit') await doSaveEdit(name);
    else if (kind === 'delete' && product) await doDelete(name, product);
    else if (kind === 'transfer') await doTransfer(name);
    else if (kind === 'disposal') await doSaveExpiry(name);
    else if (kind === 'image') await doImageChange(name);
  };

  const loadHistory = async () => {
    if (!userOrgId) return;
    setHistoryLoading(true);
    try {
      const list = await getProductHistory(userOrgId);
      const serverList = list || [];
      const mineNotYetSaved = localHistory.filter((h: any) => !serverList.some((s: any) => s.sku === h.sku && s.details === h.details));
      const merged = [...mineNotYetSaved, ...serverList].sort((a: any, b: any) => String(b.created_at || b.disposed_at || '').localeCompare(String(a.created_at || a.disposed_at || '')));
      setHistoryList(merged);
    } catch (e) { setHistoryList([...localHistory]); }
    finally { setHistoryLoading(false); }
  };
  const openHistory = () => { setShowHistoryModal(true); loadHistory(); };
  const openPerProductHistory = async (item: ProductItem) => {
    setPerProductHistoryProduct(item);
    setShowPerProductHistoryModal(true);
    setPerProductHistoryLoading(true);
    try {
      const list = await getProductHistoryBySku(item.sku, userOrgId);
      const serverPer = list || [];
      const mine = localHistory.filter((h: any) => h.sku === item.sku && !serverPer.some((s: any) => s.details === h.details));
      const merged = [...mine, ...serverPer].sort((a: any, b: any) => String(b.created_at || b.disposed_at || '').localeCompare(String(a.created_at || a.disposed_at || '')));
      setPerProductHistory(merged);
    } catch { setPerProductHistory(localHistory.filter((h: any) => h.sku === item.sku)); }
    finally { setPerProductHistoryLoading(false); }
  };
  const loadExpiryHistory = async () => {
    if (!userOrgId) return;
    setExpiryHistoryLoading(true);
    try {
      const list = await getExpiryHistory(userOrgId);
      setExpiryHistoryList(list);
    } catch { setExpiryHistoryList([]); }
    finally { setExpiryHistoryLoading(false); }
  };
  const openExpiryHistory = useCallback(() => {
    setShowExpiryModal(false);
    setShowExpiryHistoryModal(true);
    loadExpiryHistory();
  }, [userOrgId]);
  const openExpiryForm = async (item: ProductItem) => {
    setExpiryProduct(item);
    setExpiryQty('');
    setExpiryNotes('');
    setExpiryAction('');
    setExpirySupplier('');
    setShowExpiryModal(true);
    const sup = await getSupplierForSku(userOrgId, item.sku);
    if (sup) setExpirySupplier(sup);
  };
  // Disposal: validate -> approval popup -> doSaveExpiry(name)
  const saveExpiry = async () => {
    if (!expiryProduct) return;
    if (expirySaving) return;
    const qtyNum = Number(expiryQty);
    if (!qtyNum || qtyNum <= 0) return Alert.alert('Required', 'Enter quantity disposed.');
    if (qtyNum > (expiryProduct.total_stock || 0)) return Alert.alert('Insufficient stock', `Only ${expiryProduct.total_stock || 0} in stock. Cannot dispose more than available stock.`);
    if (!expirySupplier.trim()) return Alert.alert('Required', 'Enter supplier name.');
    if (!expiryAction) return Alert.alert('Required', 'Select a disposal outcome: Exchanged, Replaced or Thrown Away.');
    const label = expiryAction === 'exchanged' ? 'Exchanged' : expiryAction === 'replaced' ? 'Replaced' : 'Thrown Away';
    openApproval('disposal', expiryProduct, 'Approve Disposal', `${qtyNum} x ${expiryProduct.name} as ${label}. Supplier: ${expirySupplier.trim()}. This will reduce stock and write to history.`);
  };
  const doSaveExpiry = async (approvedByName: string) => {
    if (!expiryProduct) return;
    const qtyNum = Number(expiryQty);
    setExpirySaving(true);
    try {
      // NOTE: recordExpiry lives in expiryHistoryService - it will be updated in a later priority
      // to accept approved_by_name. Until then, backend still requires it, so we pass it through.
      const res = await (recordExpiry as any)({
        productId: (expiryProduct as any).id || '',
        productName: expiryProduct.name,
        sku: expiryProduct.sku,
        barcode: (expiryProduct as any).barcode || '',
        supplier: expirySupplier.trim(),
        qty_sold: expiryProduct.sales_count || 0,
        qty_expired: qtyNum,
        unit_cost: expiryProduct.cost || 0,
        unit_price: expiryProduct.price || 0,
        expiry_date: expiryProduct.expiry_date || '',
        disposed_at: new Date().toISOString().slice(0, 10),
        action: expiryAction as 'exchanged' | 'replaced' | 'thrown_away',
        notes: expiryNotes.trim(),
        branches: expiryProduct.branches || [{ branch: 'Main Warehouse', quantity: expiryProduct.total_stock || 0 }],
        approved_by_name: approvedByName,
      });
      if (!res.success) { Alert.alert('Unable to save', res.error || 'Disposal could not be saved. Please try again.'); return; }
      const label = expiryAction === 'exchanged' ? 'Exchanged' : expiryAction === 'replaced' ? 'Replaced' : 'Thrown Away';
      Alert.alert('Disposal recorded', `${qtyNum} x ${expiryProduct.name} recorded as ${label}. Total value: ${formatMoney(qtyNum * (expiryProduct.cost || 0))}. Approved by: ${approvedByName}`);
      setShowExpiryModal(false);
      setExpiryProduct(null);
      loadData();
    } catch (e: any) { Alert.alert('Unable to save', e.message || 'Disposal could not be saved. Please try again.'); }
    finally { setExpirySaving(false); }
  };
  const handleChangeItemImage = (item: ProductItem) => {
    setImagePickerProduct(item);
    setShowImagePickerModal(true);
  };
  const pickImageFromCamera = async () => {
    if (!imagePickerProduct) return;
    setShowImagePickerModal(false);
    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    if (status !== 'granted') { Alert.alert('Permission required', 'Allow camera access to take a photo.'); return; }const result = await ImagePicker.launchCameraAsync({ allowsEditing: true, aspect: [1, 1], quality: 0.7 });
    if (!result.canceled) setPendingImage({ item: imagePickerProduct, uri: result.assets[0].uri });
    if (!result.canceled) openApproval('image', imagePickerProduct, 'Approve Photo Change', `Change photo for "${imagePickerProduct.name}". Type your full name to approve.`);
  };
  const pickImageFromGallery = async () => {
    if (!imagePickerProduct) return;
    setShowImagePickerModal(false);
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') { Alert.alert('Permission required', 'Allow gallery access to select a photo.'); return; }
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 0.7 });
    if (!result.canceled) setPendingImage({ item: imagePickerProduct, uri: result.assets[0].uri });
    if (!result.canceled) openApproval('image', imagePickerProduct, 'Approve Photo Change', `Change photo for "${imagePickerProduct.name}". Type your full name to approve.`);
  };
  const removeItemImage = async () => {
    if (!imagePickerProduct) return;
    const item = imagePickerProduct;
    setShowImagePickerModal(false);
    setPendingImage({ item, uri: '' });
    openApproval('image', item, 'Approve Photo Removal', `Remove photo for "${item.name}". Type your full name to approve.`);
  };
  const doImageChange = async (approvedByName: string) => {
    const pending = pendingImage;
    if (!pending) return;
    const item = pending.item;
    const imageUri = pending.uri;
    setPendingImage(null);
    if (!imageUri) {
      setProducts(prev => prev.map(p => p.sku === item.sku ? { ...p, image_url: '' } as any : p));
      try {
        await updateProduct(item.sku, userOrgId, { image_url: '' }, approvedByName);
      } catch (e: any) { Alert.alert('Unable to save', e.message); loadData(); }
      return;
    }
    setProducts(prev => prev.map(p => p.sku === item.sku ? { ...p, image_url: imageUri } as any : p));
    try {
      const response = await fetch(imageUri);
      const blob = await response.blob();
      const fileRef = ref(storage, `products/${userOrgId}/${item.sku}_${Date.now()}.jpg`);
      await uploadBytes(fileRef, blob);
      const downloadUrl = await getDownloadURL(fileRef);
      setProducts(prev => prev.map(p => p.sku === item.sku ? { ...p, image_url: downloadUrl } as any : p));
      await updateProduct(item.sku, userOrgId, { image_url: downloadUrl }, approvedByName);
      Alert.alert('Photo updated', `Item photo has been updated. Approved by: ${approvedByName}`);
    } catch (e: any) {
      Alert.alert('Unable to save', e.message || 'Photo could not be uploaded. Please try again.');
      loadData();
    }
  };
  // Back-compat: old code called updateItemImage directly
  const updateItemImage = async (item: ProductItem, imageUri: string) => {
    setPendingImage({ item, uri: imageUri });
    openApproval('image', item, imageUri ? 'Approve Photo Change' : 'Approve Photo Removal', imageUri ? `Change photo for "${item.name}".` : `Remove photo for "${item.name}".`);
  };
  const openEdit = (item: ProductItem) => {
    setEditProduct(item);
    setEditName(item.name);
    setEditPrice(String(item.price));
    setEditQty(String(item.total_stock || 0));
    setEditSize((item as any).item_size || '');
    setEditExpiry(item.expiry_date || '');
    setEditSupplier((item as any).supplier || '');
    setEditBatch((item as any).batch_no || (item as any).batchNo || '');
    setShowEditModal(true);
  };
  // Edit: validate -> approval popup -> doSaveEdit(name)
  const saveEdit = async () => {
    if (!editProduct) return;
    if (!editName.trim()) return Alert.alert('Required', 'Enter product name.');
    openApproval('edit', editProduct, 'Approve Edit', `Edit "${editProduct.name}" -> Name: ${editName.trim()}, Price: ${editPrice}, Qty: ${editQty}, Size: ${editSize}, Expiry: ${editExpiry || '-'}, Supplier: ${editSupplier || '-'}, Batch: ${editBatch || '-'}.`);
  };
  const doSaveEdit = async (approvedByName: string) => {
    if (!editProduct) return;
    try {
      const newQty = parseInt(editQty) || 0;
      await updateProduct(editProduct.sku, userOrgId, {
        name: editName.trim(),
        price: parseFloat(editPrice) || editProduct.price,
        item_size: editSize,
        expiry_date: editExpiry.trim() || null,
        supplier: editSupplier.trim(),
        batch_no: editBatch.trim(),
        quantity: newQty, branch: 'Main Warehouse',
      }, approvedByName);
      Alert.alert('Changes saved', `Item has been updated. Approved by: ${approvedByName}`);
      setShowEditModal(false);
      loadData();
    } catch(e:any){ Alert.alert('Unable to save', e.message); }
  };
  const handleDelete = (item: ProductItem) => {
    openApproval('delete', item, 'Approve Delete', `Delete "${item.name}" (${item.sku}) permanently? Stock: ${item.total_stock || 0} units. This cannot be undone. History will keep a DELETED record.`);
  };
  const doDelete = async (approvedByName: string, item: ProductItem) => {
    try {
      await deleteProduct(item.sku, userOrgId, approvedByName);
      setProducts(prev => prev.filter(p=>p.sku !== item.sku));
      Alert.alert('Deleted', `Item has been removed. Approved by: ${approvedByName}`);
    } catch(e:any){ Alert.alert('Unable to delete', e.message); }
  };
  const handleAddMarketDate = async (product: ProductItem, date: Date) => {
    const dateStr = date.toISOString();
    const existing = (product as any).market_dates || (product as any).marketDates || [];
    if (existing.some((d:string) => parseDate(d)?.toDateString() === date.toDateString())) { Alert.alert('Already selected', 'This market date has already been added.'); return; }
    const next = [...existing, dateStr];
    try {
      await updateMarketDates(product.sku, userOrgId, next);
    } catch {}
    setProducts(prev => prev.map(p => p.sku === product.sku ? { ...p, market_dates: next, marketDates: next } as any : p));
    setShowMarketPicker(false); setMarketPickerProduct(null);
  };
  const handleRemoveMarketDate = async (product: ProductItem, dateIso: string) => {
    const existing = (product as any).market_dates || (product as any).marketDates || [];
    const filtered = existing.filter((d:string) => d !== dateIso);
    try {
      await updateMarketDates(product.sku, userOrgId, filtered);
    } catch {}
    setProducts(prev => prev.map(p => {
      if (p.sku === product.sku) {
        return { ...p, market_dates: filtered, marketDates: filtered } as any;
      }
      return p;
    }));
  };
  // TRANSFER - editable names + numbers that actually change + history line written here
  const branchQtyFor = (item: ProductItem | null, branchName: string): number => {
    if (!item) return 0;
    const found = (item.branches || []).find((b: any) => normBranch(b?.branch) === normBranch(branchName));
    return found?.quantity || 0;
  };
  const allBranchNamesFor = (item: ProductItem | null) => {
    const productNames: string[] = (item?.branches || []).map((b: any) => String(b?.branch || '')).filter(Boolean);
    return Array.from(new Set([...productNames, ...branches]));
  };
  const openTransfer = (item: ProductItem) => {
    setTransferProduct(item);
    const allNames = allBranchNamesFor(item);
    const withStock = (item.branches || []).filter((b: any) => (b?.quantity || 0) > 0);
    const from = withStock[0]?.branch || allNames[0] || 'Main Warehouse';
    const to = allNames.find((n) => normBranch(n) !== normBranch(from)) || (normBranch(from) === 'main warehouse' ? 'South Branch' : 'Main Warehouse');
    setFromBranch(from);
    setToBranch(to);
    setTransferQty('');
    setShowTransferModal(true);
  };
  const previewQty = Number(transferQty) || 0;
  const previewFromQty = branchQtyFor(transferProduct, fromBranch);
  const previewToQty = branchQtyFor(transferProduct, toBranch);
  const previewFromAfter = Math.max(0, previewFromQty - previewQty);
  const previewToAfter = previewToQty + previewQty;
  const isSameBranch = !!cleanBranch(fromBranch) && normBranch(fromBranch) === normBranch(toBranch);
  // Move: validate -> approval popup -> doTransfer(name)
  const confirmTransfer = async () => {
    if (!transferProduct) return;
    const from = cleanBranch(fromBranch);
    const to = cleanBranch(toBranch);
    if (!from || !to) return Alert.alert('Select branch', 'Type both From and To branch names.');
    if (normBranch(from) === normBranch(to)) return Alert.alert('Invalid transfer', 'Source and destination must be different. Change the To name.');
    const qtyNum = Number(transferQty);
    if (!qtyNum || qtyNum <= 0) return Alert.alert('Required', 'Enter a valid quantity.');
    const srcQty = branchQtyFor(transferProduct, from);
    const fromExists = (transferProduct.branches || []).some((b: any) => normBranch(b?.branch) === normBranch(from));
    if (!fromExists) return Alert.alert('Unknown From branch', `"${from}" has 0 units of this product. Tap a branch name from the list below, or type the exact branch name shown on the card.`);
    if (srcQty < qtyNum) return Alert.alert('Insufficient stock', `Only ${srcQty} available in ${from}.`);
    openApproval('transfer', transferProduct, 'Approve Move', `Move ${qtyNum} unit(s) of "${transferProduct.name}" from ${from} (${srcQty} -> ${srcQty - qtyNum}) to ${to} (${previewToQty} -> ${previewToQty + qtyNum}).`);
  };
  const doTransfer = async (approvedByName: string) => {
    if (!transferProduct || transferSaving) return;
    const from = cleanBranch(fromBranch);
    const to = cleanBranch(toBranch);
    if (!from || !to || normBranch(from) === normBranch(to)) { Alert.alert('Invalid transfer', 'Source and destination must be different.'); return; }
    const qtyNum = Number(transferQty);
    if (!qtyNum || qtyNum <= 0) return;
    setTransferSaving(true);
    const productSnapshot = transferProduct;
    const fromQtyBefore = branchQtyFor(productSnapshot, from);
    const toQtyBefore = branchQtyFor(productSnapshot, to);
    const transferDetails = `Moved ${qtyNum} x ${productSnapshot.name} from ${from} (${fromQtyBefore} -> ${fromQtyBefore - qtyNum}) to ${to} (${toQtyBefore} -> ${toQtyBefore + qtyNum})`;
    try {
      const res = await approveRedistribution(productSnapshot.sku, from, to, qtyNum, userOrgId, approvedByName, productSnapshot.name, transferDetails);
      if (!res.success) { Alert.alert('Unable to transfer', res.error || 'Transfer failed on the server. Numbers were NOT changed.'); return; }
      const newBranches = [...(productSnapshot.branches || [])];
      const fromIdx = newBranches.findIndex((b: any) => normBranch(b?.branch) === normBranch(from));
      if (fromIdx >= 0) newBranches[fromIdx] = { ...newBranches[fromIdx], quantity: Math.max(0, (newBranches[fromIdx].quantity || 0) - qtyNum) };
      const toIdx = newBranches.findIndex((b: any) => normBranch(b?.branch) === normBranch(to));
      if (toIdx >= 0) newBranches[toIdx] = { ...newBranches[toIdx], quantity: (newBranches[toIdx].quantity || 0) + qtyNum };
      else newBranches.push({ branch: to, quantity: qtyNum });
      const updatedProduct = { ...productSnapshot, branches: newBranches, total_stock: newBranches.reduce((s: number, b: any) => s + (b.quantity || 0), 0) } as any;
      setProducts(prev => prev.map(p => p.sku === productSnapshot.sku ? updatedProduct : p));
      setTransferProduct(updatedProduct);
      setBranches(prev => Array.from(new Set([...prev, from, to])));
      // HISTORY FIX: the server move does not write history, so we write it here.
      const nowIso = new Date().toISOString();
      const historyEntry: any = {
        id: `local-transfer-${Date.now()}`,
        action: 'TRANSFER',
        productName: productSnapshot.name,
        product_name: productSnapshot.name,
        name: productSnapshot.name,
        sku: productSnapshot.sku,
        details: transferDetails,
        from_branch: from,
        to_branch: to,
        qty: qtyNum,
        quantity: qtyNum,
        approved_by_name: approvedByName,
        created_at: nowIso,
      };
      setLocalHistory(prev => [historyEntry, ...prev]);
      setHistoryList(prev => [historyEntry, ...prev]);
      if (perProductHistoryProduct?.sku === productSnapshot.sku) setPerProductHistory(prev => [historyEntry, ...prev]);
      setShowTransferModal(false);
      Alert.alert('Transfer complete', `${qtyNum} units moved: ${from} ${fromQtyBefore} -> ${fromQtyBefore - qtyNum}, ${to} ${toQtyBefore} -> ${toQtyBefore + qtyNum}. Approved by: ${approvedByName}`);
    } catch(e:any){ Alert.alert('Unable to transfer', e.message || 'Transfer failed. Numbers were NOT changed.'); }
    finally { setTransferSaving(false); }
  };
  const isCustomerRequest = (p: any) => {
    if (!p) return false;
    const getStr = (v: any) => String(v || '').trim().toLowerCase();
    const customerName = getStr(p.customer_name || p.customerName);
    const customerDesc = getStr(p.customer_description || p.customerDescription || p.description);
    const category = getStr(p.category);
    if (p.customer_requested === true || p.customerRequested === true || p.is_customer_request === true || p.customer_requested === 1) return true;
    if (customerName !== '' && !['none','null','undefined',''].includes(customerName)) return true;
    if (customerDesc !== '' && customerDesc.length > 2 && !['none','null'].includes(customerDesc)) return true;
    if (category.includes('customer') || category.includes('request')) return true;
    return false;
  };
  const getFiltered = () => {
    let list = products.filter(p =>
      p.sku.toLowerCase().includes(search.toLowerCase()) ||
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      (p as any).item_size?.toLowerCase().includes(search.toLowerCase()) ||
      p.category.toLowerCase().includes(search.toLowerCase()) ||
      (p as any).barcode?.toLowerCase().includes(search.toLowerCase()) ||
      (p as any).customer_name?.toLowerCase().includes(search.toLowerCase())
    );
    const today = startOfDay(new Date());
    const in7Days = new Date(today); in7Days.setDate(today.getDate() + 7);
    const in30Days = new Date(today); in30Days.setDate(today.getDate() + 30);
    const in90Days = new Date(today); in90Days.setDate(today.getDate() + 90);
    switch(activeFilter) {
      case 'market': return list.filter(p => { const d = (p as any).marketDates || (p as any).market_dates; return (d && d.length>0) || (p.total_stock||0) <= (p.safety_stock||10); });
      case 'lowstock': return list.filter(p => (p.total_stock||0) <= (p.safety_stock||10));
      case 'units': return list;
      case 'requests': case 'customer': return list.filter(p => isCustomerRequest(p));
      case 'fastest': return [...list].sort((a,b)=>((b as any).sales_count||0)-((a as any).sales_count||0)).slice(0,20);
      case 'stagnated': return list.filter(p => { const last = parseDate((p as any).last_sold_date); return !last || (today.getTime()-startOfDay(last).getTime())/(1000*60*60*24)>30; });
      case 'expiring7': return list.filter(p => { const exp = expiryDay((p as any).expiry_date); return exp && exp>=today && exp<=in7Days; });
      case 'expiring30': case 'countdown': return list.filter(p => { const exp = expiryDay((p as any).expiry_date); return exp && exp>=today && exp<=in30Days; });
      case 'expiring90': case 'expiring': return list.filter(p => { const exp = expiryDay((p as any).expiry_date); return exp && exp>=today && exp<=in90Days; });
      case 'expired': return list.filter(p => { const exp = expiryDay((p as any).expiry_date); return exp && exp<today; });
      default: return list;
    }
  };
  const filteredProducts = getFiltered();
  const nowForTotals = new Date();
  const monthKey = `${nowForTotals.getFullYear()}-${String(nowForTotals.getMonth()+1).padStart(2,'0')}`;
  const yearKey = `${nowForTotals.getFullYear()}`;
  const calcTotals = (list: any[]) => {
    let totalValue = 0; let totalQty = 0; let recovered = 0;
    list.forEach((r: any) => {
      const v = Number(r.total_value || (Number(r.qty_expired||0) * Number(r.unit_cost||0)));
      const q = Number(r.qty_expired || 0);
      totalValue += v; totalQty += q;
      if (r.action === 'exchanged' || r.action === 'replaced') recovered += v;
    });
    return { totalValue, totalQty, recovered, netLoss: totalValue - recovered, count: list.length };
  };
  const monthList = expiryHistoryList.filter((r: any) => String(r.disposed_at || '').startsWith(monthKey));
  const yearList = expiryHistoryList.filter((r: any) => String(r.disposed_at || '').startsWith(yearKey));
  const monthTotals = calcTotals(monthList);
  const yearTotals = calcTotals(yearList);
  const filters: { key: FilterType, label: string, icon: any }[] = [
    { key: 'all', label: 'All Items', icon: 'cube-outline' },
    { key: 'expired', label: 'Expired', icon: 'alert-circle-outline' },
    { key: 'expiring7', label: '≤7 Days', icon: 'alarm-outline' },
    { key: 'expiring30', label: '≤30 Days', icon: 'time-outline' },
    { key: 'lowstock', label: 'Low Stock', icon: 'warning-outline' },
    { key: 'market', label: 'Market Purchase', icon: 'storefront-outline' },
    { key: 'requests', label: 'Customer Requests', icon: 'people-outline' },
    { key: 'fastest', label: 'Fastest Selling', icon: 'flame-outline' },
    { key: 'stagnated', label: 'Stagnated', icon: 'moon-outline' },
  ];
  const renderProductItem = ({ item }: { item: ProductItem }) => {
    const isLowStock = (item.total_stock || 0) <= (item.safety_stock || 10);
    const expiry = expiryDay((item as any).expiry_date);
    const todayDay = startOfDay(new Date());
    const daysLeft = expiry ? Math.ceil((expiry.getTime() - todayDay.getTime())/(1000*60*60*24)) : null;
    const itemSize = (item as any).item_size || '';
    const customerNameValue = (item as any).customer_name || (item as any).customerName || '';
    const customerDesc = (item as any).customer_description || (item as any).description || (item as any).customerDescription || '';
    const marketDatesRaw = (item as any).marketDates || (item as any).market_dates || [];
    const isCustomerView = activeFilter==='requests' || activeFilter==='customer';
    const imageUrl = (item as any).image_url || '';
    const supplierVal = (item as any).supplier || '';
    const batchVal = (item as any).batch_no || (item as any).batchNo || '';
    const receiverVal = (item as any).receiver_name || '';
    const receiverBranchVal = (item as any).receiver_branch || '';
    const registeredByVal = (item as any).registered_by_name || (item as any).created_by_name || (item as any).approved_by_name || '';
    const hasHistory = !!(supplierVal || receiverVal || registeredByVal || (item as any).created_at);
    return (
      <View style={styles.card}>
        <View style={styles.cardTop}>
          <TouchableOpacity onPress={() => handleChangeItemImage(item)} activeOpacity={0.7}>
            {imageUrl ? (<Image source={{ uri: imageUrl }} style={styles.productImage} resizeMode="cover" />) : (
              <View style={styles.productImagePlaceholder}><Ionicons name="cube-outline" size={24} color="#8AA99B" /><Text style={styles.tapToAddText}>Add photo</Text></View>
            )}
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <View style={{flexDirection:'row', gap:6, alignItems:'center', flexWrap:'wrap'}}>
              <Text style={styles.itemName}>{item.name}</Text>
              {itemSize ? <View style={{backgroundColor:'#0B3B2E', borderWidth:1, borderColor:'#F59E0B', paddingHorizontal:8, paddingVertical:2, borderRadius:10}}><Text style={{color:'#FBBF24', fontSize:11, fontWeight:'800'}}>{itemSize}</Text></View> : null}
            </View>
            <Text style={styles.itemSku}>{item.sku} • {item.category} {customerNameValue ? `• ${customerNameValue}` : ''}</Text>
            {isCustomerView && (<>
              {customerNameValue ? <Text style={{color:'#FBBF24', fontSize:12, fontWeight:'700', marginTop:6}}>Customer: {customerNameValue}</Text> : null}
              {customerDesc ? <Text style={{color:'#CBD5E1', fontSize:12, marginTop:4}}>{customerDesc}</Text> : null}
            </>)}
            <View style={{flexDirection:'row', gap:6, marginTop:4}}><Text style={{color:'#8AA99B', fontSize:10, fontWeight:'700'}}>BARCODE:</Text><Text style={{color:'#FDF6E9', fontSize:11, fontWeight:'700'}}>{(item as any).barcode || 'No barcode'}</Text></View>
            {expiry && <Text style={[styles.expiryText, daysLeft! <=0 ? {color:'#EF4444'} : daysLeft! <=30 ? {color:'#F59E0B'} : {color:'#8AA99B'}]}>Expiry: {formatDate(expiry)} ({daysLeft} days)</Text>}
            {/* HISTORY SUMMARY ON CARD */}
            <View style={{ marginTop: 8, backgroundColor: '#0B3B2E', borderWidth: 1, borderColor: '#2A4A3E', borderRadius: 10, padding: 10 }}>
              {hasHistory ? (<>
                <Text style={{ color: '#8AA99B', fontSize: 11 }}>Registered: {formatDateTime((item as any).created_at)}{registeredByVal ? ` by ${registeredByVal}` : ''}</Text>
                {supplierVal ? <Text style={{ color: '#8AA99B', fontSize: 11, marginTop: 2 }}>Supplier: {supplierVal}{batchVal ? ` • Batch: ${batchVal}` : ''}</Text> : null}
                {receiverVal ? <Text style={{ color: '#8AA99B', fontSize: 11, marginTop: 2 }}>Received by: {receiverVal}{receiverBranchVal ? ` (${receiverBranchVal})` : ''}</Text> : null}
              </>) : (
                <Text style={{ color: '#8AA99B', fontSize: 11 }}>No history yet — registered before history tracking</Text>
              )}
              <TouchableOpacity onPress={() => openPerProductHistory(item)} style={{ marginTop: 6, alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Ionicons name="time-outline" size={13} color="#FBBF24" /><Text style={{ color: '#FBBF24', fontSize: 12, fontWeight: '800' }}>View History →</Text>
              </TouchableOpacity>
            </View>
            {isCustomerView && (
              <View style={{marginTop:10, backgroundColor:'#0B3B2E', borderWidth:1, borderColor:'#2A4A3E', borderRadius:12, padding:12}}>
                <Text style={{color:'#FBBF24', fontSize:12, fontWeight:'800'}}>TARGET MARKET PURCHASE DATES</Text>
                {marketDatesRaw.length>0 ? (<View style={{flexDirection:'row', flexWrap:'wrap', gap:8, marginTop:10}}>{marketDatesRaw.map((d:string,i:number)=>(<TouchableOpacity key={i} onPress={()=>handleRemoveMarketDate(item, d)} style={{backgroundColor:'#F59E0B', paddingHorizontal:12, paddingVertical:6, borderRadius:20}}><Text style={{color:'#000', fontSize:12, fontWeight:'700'}}>{formatDate(d)}  ×</Text></TouchableOpacity>))}</View>) : <Text style={{color:'#8AA99B', fontSize:11, marginTop:6, fontStyle:'italic'}}>No market date set yet</Text>}
                <TouchableOpacity onPress={()=>{ setMarketPickerProduct(item); setTempMarketDate(new Date()); setShowMarketPicker(true); }} style={{backgroundColor:'#1E3A30', borderWidth:1, borderColor:'#F59E0B', paddingVertical:10, borderRadius:10, marginTop:12, alignItems:'center', flexDirection:'row', justifyContent:'center', gap:6}}><Ionicons name="calendar-outline" size={15} color="#FBBF24" /><Text style={{color:'#FBBF24', fontWeight:'800'}}>Add Market Date</Text></TouchableOpacity>
              </View>
            )}
          </View>
          <View style={[styles.stockBadge, isLowStock ? styles.stockBadgeLow : styles.stockBadgeOk]}><Text style={[styles.stockBadgeText, isLowStock ? styles.stockTextLow : styles.stockTextOk]}>{item.total_stock||0} units</Text></View>
        </View>
        <View style={styles.branchBreakdown}>{item.branches?.map((b, idx) => (<View key={idx} style={[styles.branchPill, b.quantity===0 && {opacity:0.5}]}><Text style={styles.branchName}>{b.branch}:</Text><Text style={styles.branchQty}>{b.quantity}</Text></View>))}</View>
        <View style={styles.cardBottom}>
          <Text style={styles.priceText}>Price: <Text style={styles.priceValue}>{formatMoney(item.price)}</Text></Text>
          <View style={{flexDirection:'row', gap:6, flexWrap:'wrap', justifyContent:'flex-end'}}>
            <TouchableOpacity style={[styles.actionBtn, {backgroundColor:'#1E3A30', borderColor:'#2A4A3E'}]} onPress={() => openEdit(item)}><Ionicons name="create-outline" size={13} color="#FDF6E9" /><Text style={[styles.actionText, {color:'#FDF6E9'}]}>Edit</Text></TouchableOpacity>
            <TouchableOpacity style={[styles.actionBtn, {backgroundColor:'#1E3A30', borderColor:'#EF4444'}]} onPress={() => handleDelete(item)}><Ionicons name="trash-outline" size={13} color="#F87171" /><Text style={[styles.actionText, {color:'#F87171'}]}>Delete</Text></TouchableOpacity>
            <TouchableOpacity style={styles.transferButton} onPress={() => openTransfer(item)}><Ionicons name="swap-horizontal-outline" size={13} color="#FDF6E9" /><Text style={styles.transferButtonText}>Move</Text></TouchableOpacity>
          </View>
        </View>
        {(daysLeft !== null && daysLeft <= 90) || (item.total_stock || 0) > 0 ? (
          <TouchableOpacity onPress={() => openExpiryForm(item)} style={{ backgroundColor: daysLeft !== null && daysLeft <= 0 ? '#7F1D1D' : '#78350F', paddingVertical: 10, borderRadius: 10, marginTop: 10, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 6, borderWidth: 1, borderColor: daysLeft !== null && daysLeft <= 0 ? '#EF4444' : '#F59E0B' }}>
            <Ionicons name="alert-circle-outline" size={15} color="#FFFFFF" /><Text style={{ color: '#FFFFFF', fontWeight: '800', fontSize: 13 }}>Record Disposal</Text>
          </TouchableOpacity>
        ) : null}
      </View>
    );
  };
  if (loading) return <View style={styles.loadingContainer}><ActivityIndicator size="large" color="#FDF6E9" /><Text style={styles.loadingText}>Loading inventory...</Text></View>;
  return (
    <View style={styles.container}>
      <StatusBar style="light" />
      <View style={styles.header}>
        <Text style={styles.title}>Inventory Catalog ({products.length} total)</Text>
        <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
          <TouchableOpacity onPress={openHistory} style={{ backgroundColor: '#FDF6E9', paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8, flexDirection: 'row', alignItems: 'center', gap: 5 }}>
            <Ionicons name="time-outline" size={14} color="#0B3B2E" /><Text style={{ color: '#0B3B2E', fontSize: 12, fontWeight: '800' }}>Activity History</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={openExpiryHistory} style={{ backgroundColor: '#F59E0B', paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8, flexDirection: 'row', alignItems: 'center', gap: 5 }}>
            <Ionicons name="alert-circle-outline" size={14} color="#000" /><Text style={{ color: '#000', fontSize: 12, fontWeight: '800' }}>Expiry History</Text>
          </TouchableOpacity>
        </View>
        <TextInput style={styles.searchInput} placeholder="Search by SKU, name, size or barcode" placeholderTextColor="#8AA99B" value={search} onChangeText={setSearch} />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, marginTop: 12, paddingRight: 20 }}>
          {filters.map(f => (<TouchableOpacity key={f.key} onPress={() => setActiveFilter(f.key)} style={[styles.filterChip, activeFilter === f.key && styles.filterChipActive]}><Ionicons name={f.icon} size={13} color={activeFilter === f.key ? '#0B3B2E' : '#8AA99B'} /><Text style={[styles.filterText, activeFilter === f.key && styles.filterTextActive]}>{f.label}</Text></TouchableOpacity>))}
        </ScrollView>
      </View>
      <FlatList data={filteredProducts} keyExtractor={(item:any) => item.sku} renderItem={renderProductItem} contentContainerStyle={styles.listContent} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#FDF6E9" />} ListEmptyComponent={<View style={styles.emptyContainer}><Ionicons name="cube-outline" size={48} color="#8AA99B" /><Text style={styles.emptyTitle}>No products in {filters.find(f=>f.key===activeFilter)?.label || activeFilter}</Text><Text style={styles.emptySubtitle}>Try a different filter or add a new item.</Text><TouchableOpacity style={styles.addBtn} onPress={() => router.push('/(tabs)/add-request')}><Text style={styles.addBtnText}>Add Customer Request</Text></TouchableOpacity></View>} />
      {/* APPROVAL MODAL - shown before Edit/Delete/Move/Disposal/Photo */}
      <Modal visible={showApprovalModal} transparent animationType="slide" onRequestClose={closeApproval}>
        <View style={styles.modalOverlay}><View style={styles.modalContent}>
          <Text style={{color:'#fff', fontSize:18, fontWeight:'800'}}>{approvalTitle || 'Approve Action'}</Text>
          <Text style={{color:'#8AA99B', fontSize:13, marginTop:6}}>{approvalDetails}</Text>
          <Text style={styles.label}>TYPE YOUR FULL NAME TO APPROVE *</Text>
          <TextInput value={approvalName} onChangeText={setApprovalName} placeholder="e.g. Chukwuebuka Bernie" placeholderTextColor="#8AA99B" style={styles.editInput} autoCapitalize="words" />
          {!approvalName.trim() ? <Text style={{color:'#FCA5A5', fontSize:12, marginTop:6}}>You must type your full name. The action will not run without it, and this name will be recorded in history.</Text> : null}
          <View style={{flexDirection:'row', gap:10, marginTop:20}}>
            <TouchableOpacity onPress={closeApproval} style={[styles.primaryBtn,{flex:1, backgroundColor:'#1E3A30'}]}><Text style={styles.primaryBtnText}>Cancel</Text></TouchableOpacity>
            <TouchableOpacity onPress={confirmApproval} disabled={!approvalName.trim()} style={[styles.primaryBtn,{flex:1, opacity: approvalName.trim() ? 1 : 0.5, backgroundColor:'#F59E0B'}]}><Text style={[styles.primaryBtnText, {color:'#000'}]}>Confirm with Name</Text></TouchableOpacity>
          </View>
        </View></View>
      </Modal>
      {/* PER-PRODUCT HISTORY MODAL */}
      <Modal visible={showPerProductHistoryModal} transparent animationType="slide" onRequestClose={() => setShowPerProductHistoryModal(false)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'flex-end' }}>
          <View style={{ backgroundColor: '#0B3B2E', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 40, maxHeight: '80%' }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ color: '#FDF6E9', fontSize: 18, fontWeight: '800' }}>History</Text>
              <TouchableOpacity onPress={() => setShowPerProductHistoryModal(false)}><Ionicons name="close-outline" size={24} color="#FDF6E9" /></TouchableOpacity>
            </View>
            <Text style={{ color: '#FBBF24', fontSize: 14, fontWeight: '700', marginTop: 4 }}>{perProductHistoryProduct?.name}</Text>
            <Text style={{ color: '#8AA99B', fontSize: 12 }}>{perProductHistoryProduct?.sku}</Text>
            {perProductHistoryLoading ? <ActivityIndicator color="#FDF6E9" style={{ marginTop: 20 }} /> : (
              <ScrollView style={{ marginTop: 12 }}>
                {perProductHistory.length === 0 ? <Text style={{ color: '#8AA99B', textAlign: 'center', marginTop: 20 }}>No history yet for this product. It was registered before history tracking, or no movement has been recorded.</Text> : perProductHistory.map((h: any) => (
                  <View key={h.id} style={{ backgroundColor: '#1E3A30', padding: 12, borderRadius: 10, marginBottom: 8, borderWidth: 1, borderColor: '#2A4A3E' }}>
                    <Text style={{ color: '#FBBF24', fontSize: 12, fontWeight: '800' }}>{h.action || 'Action'}</Text>
                    <Text style={{ color: '#FDF6E9', fontSize: 13, marginTop: 2 }}>{h.details || ''}</Text>
                    <Text style={{ color: '#8AA99B', fontSize: 11, marginTop: 4 }}>{formatDateTime(h.created_at || h.disposed_at)}{h.approved_by_name ? ` • Approved by: ${h.approved_by_name}` : (h.performed_by_name ? ` • Approved by: ${h.performed_by_name}` : '')}</Text>
                    {h.supplier ? <Text style={{ color: '#8AA99B', fontSize: 11 }}>Supplier: {h.supplier}</Text> : null}
                    {h.receiver_name ? <Text style={{ color: '#8AA99B', fontSize: 11 }}>Received by: {h.receiver_name}{h.receiver_branch ? ` (${h.receiver_branch})` : ''}</Text> : null}
                    {h.from_branch || h.to_branch ? <Text style={{ color: '#8AA99B', fontSize: 11 }}>Move: {h.from_branch || '-'} → {h.to_branch || '-'}</Text> : null}
                  </View>
                ))}
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>
      <Modal visible={showEditModal} transparent animationType="slide" onRequestClose={() => setShowEditModal(false)}>
        <View style={styles.modalOverlay}><View style={styles.modalContent}>
          <Text style={{color:'#fff', fontSize:18, fontWeight:'800', marginBottom:12}}>Edit Item</Text>
          <Text style={styles.label}>Product Name</Text><TextInput value={editName} onChangeText={setEditName} style={styles.editInput} placeholderTextColor="#8AA99B" />
          <Text style={styles.label}>Size / Weight (e.g. 900g)</Text><TextInput value={editSize} onChangeText={setEditSize} style={styles.editInput} />
          <Text style={styles.label}>Quantity (Main Warehouse)</Text><TextInput value={editQty} onChangeText={setEditQty} keyboardType="numeric" style={styles.editInput} />
          <Text style={styles.label}>Price</Text><TextInput value={editPrice} onChangeText={setEditPrice} keyboardType="numeric" style={styles.editInput} />
          <Text style={styles.label}>Expiry Date (YYYY-MM-DD)</Text><TextInput value={editExpiry} onChangeText={setEditExpiry} placeholder="e.g. 2026-11-03" placeholderTextColor="#8AA99B" style={styles.editInput} />
          <Text style={styles.label}>Supplier</Text><TextInput value={editSupplier} onChangeText={setEditSupplier} placeholder="Supplier name" placeholderTextColor="#8AA99B" style={styles.editInput} />
          <Text style={styles.label}>Batch No</Text><TextInput value={editBatch} onChangeText={setEditBatch} placeholder="e.g. 0426" placeholderTextColor="#8AA99B" style={styles.editInput} />
          <View style={{flexDirection:'row', gap:10, marginTop:20}}>
            <TouchableOpacity onPress={()=>setShowEditModal(false)} style={[styles.primaryBtn,{flex:1, backgroundColor:'#1E3A30'}]}><Text style={styles.primaryBtnText}>Cancel</Text></TouchableOpacity>
            <TouchableOpacity onPress={saveEdit} style={[styles.primaryBtn,{flex:1}]}><Text style={styles.primaryBtnText}>Save Changes</Text></TouchableOpacity>
          </View>
        </View></View>
      </Modal>
      {showMarketPicker && (<View style={{position:'absolute', bottom:0, left:0, right:0, backgroundColor:'#0B3B2E', padding:20, borderTopLeftRadius:20, borderTopRightRadius:20, borderWidth:1, borderColor:'#2A4A3E'}}><Text style={{color:'#FDF6E9', fontWeight:'800', fontSize:16, marginBottom:10}}>Select Market Date for {marketPickerProduct?.name}</Text><DateTimePicker value={tempMarketDate} mode="date" display={Platform.OS==='ios' ? 'spinner' : 'default'} onChange={(e,d)=>{ if(d) setTempMarketDate(d); if(Platform.OS==='android' && d) handleAddMarketDate(marketPickerProduct!, d); }} />{Platform.OS==='ios' && (<View style={{flexDirection:'row', gap:10, marginTop:12}}><TouchableOpacity onPress={()=>setShowMarketPicker(false)} style={[styles.primaryBtn, {flex:1, backgroundColor:'#1E3A30'}]}><Text style={styles.primaryBtnText}>Cancel</Text></TouchableOpacity><TouchableOpacity onPress={()=>handleAddMarketDate(marketPickerProduct!, tempMarketDate)} style={[styles.primaryBtn, {flex:1, backgroundColor:'#F59E0B'}]}><Text style={[styles.primaryBtnText, {color:'#000'}]}>Select Date</Text></TouchableOpacity></View>)}</View>)}
      <Modal visible={showTransferModal} transparent animationType="slide" onRequestClose={() => setShowTransferModal(false)}>
        <View style={{flex:1, backgroundColor:'rgba(0,0,0,0.7)', justifyContent:'flex-end'}}>
          <ScrollView style={{backgroundColor:'#0B3B2E', borderTopLeftRadius:20, borderTopRightRadius:20, padding:20, paddingBottom:40, maxHeight:'92%'}}>
            <Text style={{color:'#FDF6E9', fontSize:18, fontWeight:'800'}}>Transfer Stock</Text>
            <Text style={{color:'#8AA99B', fontSize:12, marginBottom:4}}>{transferProduct?.name}</Text>
            <Text style={{color:'#8AA99B', fontSize:11, marginBottom:12}}>Current: {(transferProduct?.branches || []).map((b:any)=>`${b.branch}: ${b.quantity}`).join('  •  ') || 'No branches'}</Text>
            <Text style={styles.label}>From - Type branch name</Text>
            <TextInput value={fromBranch} onChangeText={setFromBranch} placeholder="Type From branch, e.g. South Branch" placeholderTextColor="#8AA99B" style={styles.editInput} autoCapitalize="words" />
            <Text style={{color:'#8AA99B', fontSize:11, marginTop:4}}>Available here: {previewFromQty} units {previewQty>0 ? `-> after move: ${previewFromAfter}` : ''}</Text>
            <View style={{flexDirection:'row', flexWrap:'wrap', gap:6, marginTop:8}}>
              {allBranchNamesFor(transferProduct).map((b:string)=>(<TouchableOpacity key={'from-'+b} onPress={()=>setFromBranch(b)} style={{backgroundColor: normBranch(fromBranch)===normBranch(b) ? '#F59E0B' : '#1E3A30', borderWidth:1, borderColor:'#2A4A3E', paddingHorizontal:10, paddingVertical:6, borderRadius:16}}><Text style={{color: normBranch(fromBranch)===normBranch(b) ? '#000' : '#FDF6E9', fontSize:11, fontWeight:'700'}}>{b} ({branchQtyFor(transferProduct,b)})</Text></TouchableOpacity>))}
            </View>
            <Text style={styles.label}>To - Type branch name</Text>
            <TextInput value={toBranch} onChangeText={setToBranch} placeholder="Type To branch, e.g. Main Warehouse" placeholderTextColor="#8AA99B" style={styles.editInput} autoCapitalize="words" />
            <Text style={{color:'#8AA99B', fontSize:11, marginTop:4}}>Available here: {previewToQty} units {previewQty>0 ? `-> after move: ${previewToAfter}` : ''} {previewToQty===0 && cleanBranch(toBranch) ? '(new branch for this product - will be created)' : ''}</Text>
            <View style={{flexDirection:'row', flexWrap:'wrap', gap:6, marginTop:8}}>
              {allBranchNamesFor(transferProduct).filter((b:string)=>normBranch(b)!==normBranch(fromBranch)).map((b:string)=>(<TouchableOpacity key={'to-'+b} onPress={()=>setToBranch(b)} style={{backgroundColor: normBranch(toBranch)===normBranch(b) ? '#F59E0B' : '#1E3A30', borderWidth:1, borderColor:'#2A4A3E', paddingHorizontal:10, paddingVertical:6, borderRadius:16}}><Text style={{color: normBranch(toBranch)===normBranch(b) ? '#000' : '#FDF6E9', fontSize:11, fontWeight:'700'}}>{b} ({branchQtyFor(transferProduct,b)})</Text></TouchableOpacity>))}
            </View>
            {isSameBranch ? <Text style={{color:'#FCA5A5', fontSize:12, marginTop:10, fontWeight:'700'}}>From and To are the same. Change the To name.</Text> : null}
            {previewQty>0 && !isSameBranch ? <View style={{backgroundColor:'#1E3A30', borderWidth:1, borderColor:'#2A4A3E', borderRadius:10, padding:12, marginTop:14}}><Text style={{color:'#FBBF24', fontSize:12, fontWeight:'800'}}>PREVIEW AFTER MOVE</Text><Text style={{color:'#FDF6E9', fontSize:13, marginTop:6}}>{cleanBranch(fromBranch)}: {previewFromQty} -> {previewFromAfter}</Text><Text style={{color:'#FDF6E9', fontSize:13, marginTop:2}}>{cleanBranch(toBranch)}: {previewToQty} -> {previewToAfter}</Text></View> : null}
            <Text style={styles.label}>Quantity</Text>
            <TextInput value={transferQty} onChangeText={setTransferQty} keyboardType="numeric" placeholder="Quantity" placeholderTextColor="#8AA99B" style={styles.searchInput} />
            <View style={{flexDirection:'row', gap:10, marginTop:20}}><TouchableOpacity onPress={()=>setShowTransferModal(false)} style={[styles.primaryBtn,{flex:1, backgroundColor:'#1E3A30'}]}><Text style={styles.primaryBtnText}>Cancel</Text></TouchableOpacity><TouchableOpacity onPress={confirmTransfer} disabled={transferSaving} style={[styles.primaryBtn,{flex:1, opacity: transferSaving ? 0.6 : 1}]}><Text style={styles.primaryBtnText}>{transferSaving ? 'Moving...' : 'Confirm Transfer'}</Text></TouchableOpacity></View>
          </ScrollView>
        </View>
      </Modal>
      <Modal visible={showHistoryModal} transparent animationType="slide" onRequestClose={() => setShowHistoryModal(false)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'flex-end' }}>
          <View style={{ backgroundColor: '#0B3B2E', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 40, maxHeight: '80%' }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ color: '#FDF6E9', fontSize: 18, fontWeight: '800' }}>Activity History</Text>
              <TouchableOpacity onPress={() => setShowHistoryModal(false)}><Ionicons name="close-outline" size={24} color="#FDF6E9" /></TouchableOpacity>
            </View>
            <Text style={{ color: '#8AA99B', fontSize: 12, marginTop: 4 }}>Changes to inventory, by item and date</Text>
            {historyLoading ? <ActivityIndicator color="#FDF6E9" style={{ marginTop: 20 }} /> : (
              <ScrollView style={{ marginTop: 12 }}>
                {historyList.length === 0 ? <Text style={{ color: '#8AA99B', textAlign: 'center', marginTop: 20 }}>No activity yet. Add, edit, delete or move an item to see it here.</Text> : historyList.map((h: any) => {
                  return (
                    <View key={h.id} style={{ backgroundColor: '#1E3A30', padding: 12, borderRadius: 10, marginBottom: 8, borderWidth: 1, borderColor: '#2A4A3E' }}>
                      <Text style={{ color: '#FBBF24', fontSize: 12, fontWeight: '800' }}>{h.action || 'Action'}</Text>
                      <Text style={{ color: '#FDF6E9', fontSize: 14, fontWeight: '700', marginTop: 2 }}>{h.productName || h.product_name || '-'}</Text>
                      <Text style={{ color: '#8AA99B', fontSize: 12, marginTop: 2 }}>{h.details || ''}</Text>
                      <Text style={{ color: '#8AA99B', fontSize: 11, marginTop: 4 }}>{formatDateTime(h.created_at || h.createdAt || h.disposed_at)} {h.sku ? `• ${h.sku}` : ''}{h.approved_by_name ? ` • Approved by: ${h.approved_by_name}` : ''}</Text>
                      {h.supplier ? <Text style={{ color: '#8AA99B', fontSize: 11 }}>Supplier: {h.supplier}</Text> : null}
                      {h.receiver_name ? <Text style={{ color: '#8AA99B', fontSize: 11 }}>Received by: {h.receiver_name}{h.receiver_branch ? ` (${h.receiver_branch})` : ''}</Text> : null}
                    </View>
                  );
                })}
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>
      <Modal visible={showExpiryModal} transparent animationType="slide" onRequestClose={() => setShowExpiryModal(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { maxHeight: '90%' }]}>
            <ScrollView showsVerticalScrollIndicator={false}>
              <TouchableOpacity onPress={() => setShowExpiryModal(false)} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4, marginBottom: 8, alignSelf: 'flex-start' }}>
                <Ionicons name="arrow-back" size={18} color="#FDF6E9" /><Text style={{ color: '#FDF6E9', fontWeight: '800', fontSize: 15 }}>Back</Text>
              </TouchableOpacity>
              <Text style={{color:'#fff', fontSize:18, fontWeight:'800', marginBottom:4}}>Record Disposal</Text>
              <Text style={{color:'#FBBF24', fontSize:14, fontWeight:'700'}}>{expiryProduct?.name}</Text>
              <Text style={{color:'#8AA99B', fontSize:12, marginTop:4}}>SKU: {expiryProduct?.sku}  •  Sold: {expiryProduct?.sales_count || 0}  •  In stock: {expiryProduct?.total_stock || 0}  •  Expiry: {expiryProduct?.expiry_date ? formatDate(expiryProduct.expiry_date) : '-'}</Text>
              <Text style={{color:'#FDE68A', fontSize:12, fontWeight:'700', marginTop:8}}>Unit cost: {formatMoney(expiryProduct?.cost || 0)}  •  Unit price: {formatMoney(expiryProduct?.price || 0)}</Text>
              <Text style={{color:'#FDE68A', fontSize:12, marginTop:2}}>Total value: {formatMoney((Number(expiryQty) || 0) * (expiryProduct?.cost || 0))}  ({expiryQty || 0} × {formatMoney(expiryProduct?.cost || 0)})</Text>
              <Text style={styles.label}>Quantity Disposed *</Text>
              <TextInput value={expiryQty} onChangeText={setExpiryQty} keyboardType="numeric" placeholder="e.g. 12" placeholderTextColor="#8AA99B" style={styles.editInput} />
              <Text style={styles.label}>Supplier *</Text>
              <TextInput value={expirySupplier} onChangeText={setExpirySupplier} placeholder="Supplier name" placeholderTextColor="#8AA99B" style={styles.editInput} />
              <Text style={styles.label}>Disposal Outcome *</Text>
              <View style={{flexDirection:'row', flexWrap:'wrap', gap:8}}>
                <TouchableOpacity onPress={() => setExpiryAction('exchanged')} style={{backgroundColor: expiryAction==='exchanged'
                 ? '#F59E0B' : '#1E3A30', borderWidth:1, borderColor: expiryAction==='exchanged' ? '#F59E0B' : '#2A4A3E', paddingHorizontal:14, paddingVertical:10, borderRadius:20, alignItems:'center'}}>
                  <Text style={{color: expiryAction==='exchanged' ? '#000' : '#FDF6E9', fontWeight:'800'}}>Exchanged</Text><Text style={{color: expiryAction==='exchanged' ? '#000' : '#8AA99B', fontSize:10, marginTop:2}}>Recovered</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => setExpiryAction('replaced')} style={{backgroundColor: expiryAction==='replaced' ? '#F59E0B' : '#1E3A30', borderWidth:1, borderColor: expiryAction==='replaced' ? '#F59E0B' : '#2A4A3E', paddingHorizontal:14, paddingVertical:10, borderRadius:20, alignItems:'center'}}>
                  <Text style={{color: expiryAction==='replaced' ? '#000' : '#FDF6E9', fontWeight:'800'}}>Replaced</Text><Text style={{color: expiryAction==='replaced' ? '#000' : '#8AA99B', fontSize:10, marginTop:2}}>New stock given</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => setExpiryAction('thrown_away')} style={{backgroundColor: expiryAction==='thrown_away' ? '#F59E0B' : '#1E3A30', borderWidth:1, borderColor: expiryAction==='thrown_away' ? '#F59E0B' : '#2A4A3E', paddingHorizontal:14, paddingVertical:10, borderRadius:20, alignItems:'center'}}>
                  <Text style={{color: expiryAction==='thrown_away' ? '#000' : '#FDF6E9', fontWeight:'800'}}>Thrown Away</Text><Text style={{color: expiryAction==='thrown_away' ? '#000' : '#8AA99B', fontSize:10, marginTop:2}}>Net loss</Text>
                </TouchableOpacity>
              </View>
              <Text style={styles.label}>Note (Optional)</Text>
              <TextInput value={expiryNotes} onChangeText={setExpiryNotes} placeholder="e.g. Supplier provided a replacement" placeholderTextColor="#8AA99B" style={styles.editInput} />
              <View style={{flexDirection:'row', gap:10, marginTop:20}}>
                <TouchableOpacity onPress={()=>setShowExpiryModal(false)} style={[styles.primaryBtn,{flex:1, backgroundColor:'#1E3A30'}]}><Text style={styles.primaryBtnText}>Cancel</Text></TouchableOpacity>
                <TouchableOpacity onPress={saveExpiry} disabled={expirySaving} style={[styles.primaryBtn,{flex:1, opacity: expirySaving ? 0.6 : 1}]}><Text style={styles.primaryBtnText}>{expirySaving ? 'Saving...' : 'Save Disposal'}</Text></TouchableOpacity>
              </View>
              <TouchableOpacity onPress={openExpiryHistory} style={{marginTop:12, alignItems:'center'}}><Text style={{color:'#FBBF24', fontWeight:'700', fontSize:13}}>View Expiry History →</Text></TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>
      <Modal visible={showExpiryHistoryModal} transparent animationType="slide" onRequestClose={() => setShowExpiryHistoryModal(false)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'flex-end' }}>
          <View style={{ backgroundColor: '#0B3B2E', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 40, maxHeight: '92%' }}>
            <TouchableOpacity onPress={() => setShowExpiryHistoryModal(false)} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4, marginBottom: 8, alignSelf: 'flex-start' }}>
              <Ionicons name="arrow-back" size={18} color="#FDF6E9" /><Text style={{ color: '#FDF6E9', fontWeight: '800', fontSize: 15 }}>Back</Text>
            </TouchableOpacity>
            <Text style={{ color: '#FDF6E9', fontSize: 20, fontWeight: '800' }}>Expiry History</Text>
            <Text style={{ color: '#8AA99B', fontSize: 12, marginTop: 4 }}>{expiryHistoryList.length} disposal records • All branches</Text>
            {expiryHistoryLoading ? <ActivityIndicator color="#FDF6E9" style={{ marginTop: 20 }} /> : (
              <ScrollView style={{ marginTop: 12 }} showsVerticalScrollIndicator={false}>
                <Text style={{ color: '#FBBF24', fontSize: 12, fontWeight: '800', marginBottom: 8, letterSpacing: 0.5 }}>SUMMARY</Text>
                <View style={{ flexDirection: 'row', gap: 10 }}>
                  <View style={{ flex: 1, backgroundColor: '#1E3A30', borderRadius: 12, padding: 12, borderWidth: 1, borderColor: '#2A4A3E' }}>
                    <Text style={{ color: '#FBBF24', fontSize: 11, fontWeight: '800' }}>This Month</Text>
                    <Text style={{ color: '#8AA99B', fontSize: 11, marginTop: 2 }}>{nowForTotals.toLocaleString('en-GB', { month: 'long', year: 'numeric' })}</Text>
                    <Text style={{ color: '#FDF6E9', fontSize: 20, fontWeight: '800', marginTop: 6 }}>{formatMoney(monthTotals.totalValue)}</Text>
                    <Text style={{ color: '#8AA99B', fontSize: 11, marginTop: 4 }}>Total disposed value</Text>
                    <Text style={{ color: '#8AA99B', fontSize: 11, marginTop: 8 }}>{monthTotals.totalQty} units • {monthTotals.count} entries</Text>
                    <Text style={{ color: '#34D399', fontSize: 11, marginTop: 2 }}>Recovered value: {formatMoney(monthTotals.recovered)}</Text>
                    <Text style={{ color: '#F87171', fontSize: 11, marginTop: 2 }}>Net loss: {formatMoney(monthTotals.netLoss)}</Text>
                  </View>
                  <View style={{ flex: 1, backgroundColor: '#1E3A30', borderRadius: 12, padding: 12, borderWidth: 1, borderColor: '#2A4A3E' }}>
                    <Text style={{ color: '#FBBF24', fontSize: 11, fontWeight: '800' }}>This Year</Text>
                    <Text style={{ color: '#8AA99B', fontSize: 11, marginTop: 2 }}>{yearKey}</Text>
                    <Text style={{ color: '#FDF6E9', fontSize: 20, fontWeight: '800', marginTop: 6 }}>{formatMoney(yearTotals.totalValue)}</Text>
                    <Text style={{ color: '#8AA99B', fontSize: 11, marginTop: 4 }}>Total disposed value</Text>
                    <Text style={{ color: '#8AA99B', fontSize: 11, marginTop: 8 }}>{yearTotals.totalQty} units • {yearTotals.count} entries</Text>
                    <Text style={{ color: '#34D399', fontSize: 11, marginTop: 2 }}>Recovered value: {formatMoney(yearTotals.recovered)}</Text>
                    <Text style={{ color: '#F87171', fontSize: 11, marginTop: 2 }}>Net loss: {formatMoney(yearTotals.netLoss)}</Text>
                  </View>
                </View>
                <Text style={{ color: '#FDF6E9', fontSize: 14, fontWeight: '800', marginTop: 16, marginBottom: 8 }}>Disposal Records</Text>
                {expiryHistoryList.length === 0 ? (
                  <Text style={{ color: '#8AA99B', textAlign: 'center', marginTop: 20 }}>No disposal records yet. Record a disposal to see it here.</Text>
                ) : expiryHistoryList.map((r: any) => (
                  <View key={r.id} style={{ backgroundColor: '#1E3A30', padding: 12, borderRadius: 10, marginBottom: 8, borderWidth: 1, borderColor: '#2A4A3E' }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      <Text style={{ color: '#FDF6E9', fontSize: 14, fontWeight: '700', flex: 1, paddingRight: 8 }}>{r.productName || r.product_name || r.name || '-'}</Text>
                      <Text style={{ color: '#000', backgroundColor: '#F59E0B', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, fontSize: 10, fontWeight: '800' }}>{String(r.action || '').toUpperCase().replace('_', ' ')}</Text>
                    </View>
                    <Text style={{ color: '#FBBF24', fontSize: 12, fontWeight: '700', marginTop: 4 }}>{r.qty_expired || 0} units disposed • {formatMoney(Number(r.total_value || (Number(r.qty_expired||0)*Number(r.unit_cost||0))))}</Text>
                    <Text style={{ color: '#8AA99B', fontSize: 11, marginTop: 2 }}>{r.qty_expired || 0} × {formatMoney(Number(r.unit_cost||0))} unit cost</Text>
                    <Text style={{ color: '#8AA99B', fontSize: 12, marginTop: 4 }}>Supplier: {r.supplier || '-'}  •  SKU: {r.sku || '-'}</Text>
                    <Text style={{ color: '#8AA99B', fontSize: 11, marginTop: 2 }}>{formatDate(r.disposed_at)}{r.notes ? `  •  ${r.notes}` : ''}{r.approved_by_name ? `  •  Approved by: ${r.approved_by_name}` : ''}</Text>
                  </View>
                ))}
                <TouchableOpacity onPress={() => setShowExpiryHistoryModal(false)} style={[styles.primaryBtn, { marginTop: 12 }]}><Text style={styles.primaryBtnText}>Back to Inventory</Text></TouchableOpacity>
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>
      <Modal visible={showImagePickerModal} transparent animationType="slide" onRequestClose={() => setShowImagePickerModal(false)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'flex-end' }}>
          <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={() => setShowImagePickerModal(false)} />
          <View style={{ backgroundColor: '#FDF6E9', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 32 }}>
            <Text style={{ color: '#0B3B2E', fontSize: 18, fontWeight: '800' }}>Change Item Photo</Text>
            <Text style={{ color: '#64748B', fontSize: 13, marginTop: 4 }}>Select a photo for "{imagePickerProduct?.name}"</Text>
            <TouchableOpacity onPress={pickImageFromCamera} style={{ backgroundColor: '#fff', borderRadius: 12, padding: 14, marginTop: 16, borderWidth: 1, borderColor: '#E2E8F0', alignItems: 'center' }}><Text style={{ color: '#0B3B2E', fontWeight: '800' }}>Take Photo</Text></TouchableOpacity>
            <TouchableOpacity onPress={pickImageFromGallery} style={{ backgroundColor: '#fff', borderRadius: 12, padding: 14, marginTop: 10, borderWidth: 1, borderColor: '#E2E8F0', alignItems: 'center' }}><Text style={{ color: '#0B3B2E', fontWeight: '800' }}>Choose from Gallery</Text></TouchableOpacity>
            <TouchableOpacity onPress={removeItemImage} style={{ backgroundColor: '#fff', borderRadius: 12, padding: 14, marginTop: 10, borderWidth: 1, borderColor: '#FECACA', alignItems: 'center' }}><Text style={{ color: '#DC2626', fontWeight: '800' }}>Remove Photo</Text></TouchableOpacity>
            <TouchableOpacity onPress={() => setShowImagePickerModal(false)} style={{ backgroundColor: '#0B3B2E', borderRadius: 12, padding: 14, marginTop: 10, alignItems: 'center' }}><Text style={{ color: '#FDF6E9', fontWeight: '800' }}>Cancel</Text></TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F241D' },
  loadingContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#0F241D' },
  loadingText: { color: '#8AA99B', marginTop: 12 },
  header: { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 12, backgroundColor: '#0B3B2E' },
  title: { color: '#FDF6E9', fontSize: 18, fontWeight: '800', marginBottom: 12 },
  searchInput: { backgroundColor: '#1E3A30', color: '#FFFFFF', paddingHorizontal: 16, paddingVertical: 12, borderRadius: 10, borderWidth: 1, borderColor: '#2A4A3E', fontSize: 14 },
  editInput: { backgroundColor: '#1E3A30', color: '#FFFFFF', paddingHorizontal: 16, paddingVertical: 12, borderRadius: 10, borderWidth: 1, borderColor: '#2A4A3E', fontSize: 14, marginTop: 4 },
  label: { color: '#8AA99B', fontSize: 11, fontWeight: '700', marginTop: 12, marginBottom: 6, letterSpacing: 0.5 },
  pickerBox: { backgroundColor: '#1E3A30', borderRadius: 10, borderWidth: 1, borderColor: '#2A4A3E', overflow: 'hidden' },
  filterChip: { backgroundColor: '#1E3A30', paddingVertical: 8, paddingHorizontal: 12, borderRadius: 20, borderWidth: 1, borderColor: '#2A4A3E', flexDirection: 'row', alignItems: 'center', gap: 6 },
  filterChipActive: { backgroundColor: '#FDF6E9', borderColor: '#FDF6E9' },
  filterText: { color: '#8AA99B', fontSize: 12, fontWeight: '600' },
  filterTextActive: { color: '#0B3B2E' },
  listContent: { padding: 20, paddingBottom: 120 },
  card: { backgroundColor: '#1E3A30', borderRadius: 14, padding: 16, marginBottom: 14, borderWidth: 1, borderColor: '#2A4A3E' },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 10, gap: 12 },
  productImage: { width: 64, height: 64, borderRadius: 10, backgroundColor: '#0B3B2E' },
  productImagePlaceholder: { width: 64, height: 64, borderRadius: 10, backgroundColor: '#0B3B2E', alignItems: 'center', justifyContent: 'center' },
  tapToAddText: { fontSize: 8, color: '#8AA99B', marginTop: 2, fontWeight: '700' },
  itemName: { color: '#FDF6E9', fontSize: 16, fontWeight: '700', marginBottom: 2 },
  itemSku: { color: '#8AA99B', fontSize: 12 },
  expiryText: { fontSize: 11, marginTop: 4, fontWeight: '600' },
  stockBadge: { paddingVertical: 4, paddingHorizontal: 10, borderRadius: 8 },
  stockBadgeOk: { backgroundColor: '#0B3B2E', borderWidth: 1, borderColor: '#2A4A3E' },
  stockBadgeLow: { backgroundColor: '#78350F' },
  stockBadgeText: { fontSize: 12, fontWeight: '700' },
  stockTextOk: { color: '#FDF6E9' },
  stockTextLow: { color: '#FBBF24' },
  branchBreakdown: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginVertical: 8 },
  branchPill: { flexDirection: 'row', backgroundColor: '#0B3B2E', paddingVertical: 3, paddingHorizontal: 8, borderRadius: 6, alignItems: 'center', gap: 4 },
  branchName: { color: '#8AA99B', fontSize: 11 },
  branchQty: { color: '#FDF6E9', fontSize: 11, fontWeight: '600' },
  cardBottom: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: '#2A4A3E' },
  priceText: { color: '#8AA99B', fontSize: 13 },
  priceValue: { color: '#FDF6E9', fontWeight: '700' },
  transferButton: { backgroundColor: '#0B3B2E', paddingVertical: 6, paddingHorizontal: 12, borderRadius: 8, flexDirection: 'row', alignItems: 'center', gap: 5, borderWidth: 1, borderColor: '#2A4A3E' },
  transferButtonText: { color: '#FDF6E9', fontSize: 12, fontWeight: '600' },
  actionBtn: { paddingVertical: 6, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 5 },
  actionText: { fontSize: 12, fontWeight: '700' },
  emptyContainer: { alignItems: 'center', justifyContent: 'center', paddingVertical: 60 },
  emptyTitle: { color: '#FDF6E9', fontSize: 18, fontWeight: '700', marginBottom: 6, textAlign: 'center', marginTop: 12 },
  emptySubtitle: { color: '#8AA99B', fontSize: 13, textAlign: 'center', paddingHorizontal: 20, marginBottom: 20 },
  addBtn: { backgroundColor: '#FDF6E9', paddingHorizontal: 20, paddingVertical: 12, borderRadius: 10, marginTop: 12 },
  addBtnText: { color: '#0B3B2E', fontWeight: '700' },
  primaryBtn: { backgroundColor: '#0B3B2E', paddingVertical: 14, borderRadius: 12, borderWidth: 1, borderColor: '#2A4A3E' },
  primaryBtnText: { color: '#FFFFFF', textAlign: 'center', fontWeight: '700' },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'center', padding: 20 },
  modalContent: { backgroundColor: '#0B3B2E', borderRadius: 16, padding: 20, borderWidth: 1, borderColor: '#2A4A3E' },
});