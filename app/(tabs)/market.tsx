import React, { useEffect, useState, useCallback } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ScrollView, ActivityIndicator, Alert, Modal, TextInput } from 'react-native';
import { useRouter, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  getAuthSession,
  getInventory,
  updateMarketDates,
  updateProduct,
  getMarketChecklist,
  toggleMarketChecklist,
} from '../../services/inventoryService';
import { logProductHistory } from '../../services/historyService';
import { getProductsLocal, saveProductsLocal } from '../../services/localDb';
import SMARTSTOCK_THEME from '../../styles/theme';

type MarketItem = {
  id: string;
  productId: string;
  productName: string;
  qty: string;
  cost: number;
  customerName: string;
  marketDate: string;
  rawDate: string;
  org_id?: string;
  sku: string;
  [key: string]: any;
};

type ChecklistFilter = 'all' | 'todo' | 'bought';

const toYYYYMMDD = (iso: string) => String(iso).slice(0, 10);

export function cleanMarketItemName(data: any): string {
  const candidates = [data?.name, data?.title, data?.productName, data?.itemName, data?.product_name];
  for (const c of candidates) {
    const val = String(c || '').trim();
    if (val && !val.includes('ORG-')) return val;
  }
  const fallbackRaw = String(data?.sku || data?.itemKey || data?.id || candidates.find(Boolean) || '').trim();
  if (!fallbackRaw) return 'Market Item';
  const stripped = fallbackRaw.replace(/^ORG-[^-]+-\d+-/i, '').replace(/^\d{10,}-/, '');
  const spaced = stripped.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!spaced) return 'Market Item';
  return spaced.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export default function MarketScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [items, setItems] = useState<MarketItem[]>([]);
  const [checklist, setChecklist] = useState<Record<string, boolean>>({});
  const [filter, setFilter] = useState<ChecklistFilter>('all');
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [orgId, setOrgId] = useState('');
  const [currencySymbol, setCurrencySymbol] = useState('₦');
  const [editItem, setEditItem] = useState<MarketItem | null>(null);
  const [editQty, setEditQty] = useState('');
  const [editCustomer, setEditCustomer] = useState('');
  const [editDate, setEditDate] = useState('');

  const buildList = useCallback((products: any[], org: string) => {
    const list: MarketItem[] = [];
    products.forEach((data: any) => {
      const dates: string[] = Array.isArray(data.market_dates) ? data.market_dates : (Array.isArray(data.marketDates) ? data.marketDates : []);
      if (dates.length === 0) return;
      dates.forEach((rawDate: string) => {
        if (!rawDate) return;
        const resolvedName = cleanMarketItemName(data);
        list.push({
          ...data,
          id: `${data.id || data.sku}__${toYYYYMMDD(rawDate)}`,
          productId: data.id || data.sku,
          productName: resolvedName,
          qty: String(data.quantity ?? data.total_stock ?? 0),
          cost: Number(data.cost ?? data.price ?? 0) || 0,
          customerName: data.customer_name || data.customerName || '',
          marketDate: toYYYYMMDD(rawDate),
          rawDate: String(rawDate),
          org_id: data.org_id || org,
          sku: data.sku || data.id,
        });
      });
    });
    list.sort((a, b) => a.marketDate.localeCompare(b.marketDate));
    return list;
  }, []);

  const load = useCallback(async () => {
    let hadLocal = false;
    setLoading(true);
    setErrorMsg(null);
    try {
      const sessionRes = await Promise.race([
        getAuthSession(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Session check timed out. Check connection and retry.')), 10000)),
      ]);
      const user = sessionRes?.user;
      const org = user?.org_id || '';
      setOrgId(org);
      setCurrencySymbol(user?.currency_symbol || '₦');
      if (!org) {
        setItems([]);
        return;
      }

      const [local, checkMap] = await Promise.all([
        getProductsLocal(org).catch((err) => { console.error('market local products error', err); return []; }),
        getMarketChecklist(org).catch((err) => { console.error('market checklist error', err); return {}; }),
      ]);
      setChecklist(checkMap || {});
      if (Array.isArray(local) && local.length > 0) {
        hadLocal = true;
        setItems(buildList(local as any, org));
        setLoading(false);
      }

      const products = await Promise.race([
        getInventory(org),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Loading Market List timed out. Check internet and tap Retry.')), 12000)),
      ]);
      setItems(buildList((products || []) as any, org));
      if (Array.isArray(products) && products.length > 0) {
        await saveProductsLocal(org, products).catch((err) => console.error('market saveProductsLocal error', err));
      }
    } catch (e: any) {
      console.error('market load failed', e);
      if (!hadLocal) {
        setErrorMsg(e?.message || 'Could not load Market List. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  }, [buildList]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const formatDateHeader = (iso: string) => {
    if (!iso) return 'No Date';
    try {
      const d = new Date(iso + 'T00:00:00');
      if (isNaN(d.getTime())) return iso;
      return d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    } catch { return iso; }
  };

  const handleToggleBought = async (item: MarketItem) => {
    const next = !checklist[item.id];
    setChecklist((prev) => ({ ...prev, [item.id]: next }));
    if (orgId) {
      await toggleMarketChecklist(orgId, item.id, next, {
        sku: item.sku,
        productName: item.productName,
        marketDate: item.marketDate,
      }).catch(() => {});
    }
  };

  const visibleItems = items.filter((it) => {
    const bought = !!checklist[it.id];
    if (filter === 'todo') return !bought;
    if (filter === 'bought') return bought;
    return true;
  });

  const grouped: { [date: string]: MarketItem[] } = {};
  visibleItems.forEach((it) => {
    const key = it.marketDate || 'No Date';
    if (!grouped[key]) grouped[key] = [];
    grouped[key].push(it);
  });

  const totalCount = items.length;
  const boughtCount = items.filter((it) => !!checklist[it.id]).length;
  const estimatedBudget = items
    .filter((it) => !checklist[it.id])
    .reduce((sum, it) => sum + (Math.max(1, Number(it.qty) || 1) * (Number(it.cost) || 0)), 0);

  const openEdit = (item: MarketItem) => {
    setEditItem(item);
    setEditQty(item.qty);
    setEditCustomer(item.customerName);
    setEditDate(item.marketDate);
  };

  const saveEdit = async () => {
    if (!editItem) return;
    try {
      const products = await getInventory(orgId);
      const current = products.find((p: any) => (p.id || p.sku) === editItem.productId || p.sku === editItem.sku) as any;
      const currentDates: string[] = Array.isArray(current?.market_dates) ? current.market_dates : (Array.isArray(current?.marketDates) ? current.marketDates : []);
      const newIso = editDate.includes('T') ? editDate : `${editDate}T00:00:00.000Z`;
      const newDates = currentDates.map((d) => (toYYYYMMDD(d) === editItem.marketDate ? newIso : d));
      await updateMarketDates(editItem.sku, orgId, newDates);
      await updateProduct(editItem.sku, orgId, {
        customer_name: editCustomer,
        name: editItem.productName,
        quantity: Number(editQty) || 0,
      });
      if (orgId) {
        await logProductHistory(orgId, {
          action: 'EDITED',
          productName: editItem.productName,
          sku: editItem.sku,
          details: `Market item edited: Qty ${editItem.qty} -> ${editQty}, For ${editCustomer}, Date ${editItem.marketDate} -> ${editDate}`,
        });
      }
      setEditItem(null);
      load();
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'Could not save edit. Check connection.');
    }
  };

  const handleDelete = (item: MarketItem) => {
    Alert.alert(
      'Delete Market Item?',
      `Remove ${item.productName} for ${item.customerName} from ${formatDateHeader(item.marketDate)}?\n\nThis removes only this Market Date. The product stays in Inventory.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            try {
              const products = await getInventory(orgId);
              const current = products.find((p: any) => (p.id || p.sku) === item.productId || p.sku === item.sku) as any;
              const currentDates: string[] = Array.isArray(current?.market_dates) ? current.market_dates : (Array.isArray(current?.marketDates) ? current.marketDates : []);
              const newDates = currentDates.filter((d) => toYYYYMMDD(d) !== item.marketDate);
              await updateMarketDates(item.sku, orgId, newDates);
              if (newDates.length === 0) {
                await updateProduct(item.sku, orgId, { customer_requested: false });
              }
              if (orgId) {
                await logProductHistory(orgId, {
                  action: 'DELETED',
                  productName: item.productName,
                  sku: item.sku,
                  details: `Market item deleted: ${item.productName}, For ${item.customerName}, Date ${item.marketDate}`,
                });
              }
              load();
            } catch (e: any) {
              Alert.alert('Error', e?.message || 'Could not delete. Check connection.');
            }
          },
        },
      ]
    );
  };

  if (loading) {
    return (
      <View style={styles.center}><ActivityIndicator size="large" color="#FDF6E9" /><Text style={styles.loadingText}>Loading Market List...</Text></View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={[styles.header, { paddingTop: Math.max(insets.top, 14) }]}>
        <Text style={styles.headerTitle}>Market List</Text>
        <Text style={styles.summaryBadge}>{boughtCount}/{totalCount} Bought</Text>
      </View>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 120 }}>
        {totalCount > 0 && (
          <View style={styles.summaryCard}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={[styles.summaryTitle, { flex: 1, paddingRight: 8 }]}>Market Shopping Checklist</Text>
              <Text style={styles.summaryBadge}>{boughtCount}/{totalCount} Bought</Text>
            </View>
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${Math.round((boughtCount / Math.max(1, totalCount)) * 100)}%` }]} />
            </View>
            <Text style={styles.summaryMeta}>
              Remaining estimated cost: {currencySymbol}{estimatedBudget.toLocaleString('en-GB', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}
            </Text>
            <View style={styles.filterRow}>
              {(['all', 'todo', 'bought'] as ChecklistFilter[]).map((key) => (
                <TouchableOpacity
                  key={key}
                  onPress={() => setFilter(key)}
                  style={[styles.filterPill, filter === key && styles.filterPillActive]}
                >
                  <Text style={[styles.filterText, filter === key && styles.filterTextActive]}>
                    {key === 'all' ? `All (${totalCount})` : key === 'todo' ? `To Buy (${totalCount - boughtCount})` : `Bought (${boughtCount})`}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>
        )}

        {errorMsg ? (
          <View style={styles.emptyBox}>
            <Text style={styles.emptyText}>{errorMsg}</Text>
            <TouchableOpacity onPress={load} style={styles.retryBtn}>
              <Text style={styles.retryBtnText}>Retry</Text>
            </TouchableOpacity>
          </View>
        ) : visibleItems.length === 0 ? (
          <View style={styles.emptyBox}>
            <Text style={styles.emptyText}>
              {items.length === 0
                ? 'No items yet. Add from Market Plan or Add Item.'
                : filter === 'todo'
                ? 'Everything on your market checklist is bought!'
                : 'No items marked as bought yet.'}
            </Text>
          </View>
        ) : (
          Object.keys(grouped).map((dateKey) => {
            const dayItems = grouped[dateKey];
            const dayBought = dayItems.filter((it) => !!checklist[it.id]).length;
            return (
              <View key={dateKey} style={styles.dateCard}>
                <View style={styles.dateHeader}>
                  <Text style={styles.dateTitle}>📅  {formatDateHeader(dateKey)}</Text>
                  <View style={styles.countBadge}><Text style={styles.countText}>{dayBought}/{dayItems.length} bought</Text></View>
                </View>
                {dayItems.map((item) => {
                  const isBought = !!checklist[item.id];
                  return (
                    <View key={item.id} style={[styles.itemCard, isBought && styles.itemCardBought]}>
                      <TouchableOpacity onPress={() => handleToggleBought(item)} style={styles.itemRow} activeOpacity={0.75}>
                        <View style={[styles.checkbox, isBought && styles.checkboxChecked]}>
                          {isBought && <Ionicons name="checkmark" size={16} color="#0B3B2E" />}
                        </View>
                        <View style={{ flex: 1, paddingRight: 8 }}>
                          <Text style={[styles.itemName, isBought && styles.itemNameBought]}>{item.productName}</Text>
                          <Text style={styles.itemSub}>
                            Qty: {item.qty}  •  For: {item.customerName || 'Store Restock'}
                            {item.cost > 0 ? `  •  ${currencySymbol}${item.cost}` : ''}
                          </Text>
                        </View>
                      </TouchableOpacity>
                      <View style={styles.btnRow}>
                        <TouchableOpacity onPress={() => openEdit(item)} style={[styles.btn, styles.editBtn]}><Text style={styles.btnText}>✏️ Edit</Text></TouchableOpacity>
                        <TouchableOpacity onPress={() => handleDelete(item)} style={[styles.btn, styles.deleteBtn]}><Text style={styles.btnText}>🗑 Delete</Text></TouchableOpacity>
                      </View>
                    </View>
                  );
                })}
              </View>
            );
          })
        )}

        <TouchableOpacity
          onPress={() => router.push('/lpo-create' as any)}
          style={styles.createLpoBtn}
          activeOpacity={0.8}
        >
          <Ionicons name="document-text-outline" size={18} color="#0B3B2E" />
          <Text style={styles.createLpoBtnText}>Create LPO from remaining items</Text>
        </TouchableOpacity>
      </ScrollView>

      <Modal visible={!!editItem} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <Text style={styles.modalTitle}>Edit Market Item</Text>
            <Text style={styles.modalItemName}>{editItem?.productName}</Text>
            <Text style={styles.label}>Quantity</Text>
            <TextInput value={editQty} onChangeText={setEditQty} keyboardType="numeric" style={styles.input} placeholder="Qty" placeholderTextColor="#94A3B8" />
            <Text style={styles.label}>Customer Name (For)</Text>
            <TextInput value={editCustomer} onChangeText={setEditCustomer} style={styles.input} placeholder="Customer name" placeholderTextColor="#94A3B8" />
            <Text style={styles.label}>Market Date (YYYY-MM-DD)</Text>
            <TextInput value={editDate} onChangeText={setEditDate} style={styles.input} placeholder="2026-11-18" placeholderTextColor="#94A3B8" />
            <TouchableOpacity onPress={saveEdit} style={styles.saveBtn}><Text style={styles.saveBtnText}>Save Changes</Text></TouchableOpacity>
            <TouchableOpacity onPress={() => setEditItem(null)} style={styles.cancelBtn}><Text style={styles.cancelBtnText}>Cancel</Text></TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: SMARTSTOCK_THEME.colors.surfacePrimary },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, paddingBottom: 12, backgroundColor: '#0B3B2E' },
  headerTitle: { color: SMARTSTOCK_THEME.colors.cream, fontSize: 22, fontWeight: '800', flex: 1, paddingRight: 8 },
  center: { flex: 1, backgroundColor: SMARTSTOCK_THEME.colors.surfacePrimary, alignItems: 'center', justifyContent: 'center' },
  loadingText: { color: SMARTSTOCK_THEME.colors.cream, marginTop: 10 },
  summaryCard: { backgroundColor: SMARTSTOCK_THEME.colors.surfaceCard, borderRadius: 16, padding: 14, marginBottom: 14, borderWidth: 1, borderColor: '#1E5A48' },
  summaryTitle: { color: SMARTSTOCK_THEME.colors.cream, fontSize: 16, fontWeight: '800' },
  summaryBadge: { color: '#0B3B2E', backgroundColor: SMARTSTOCK_THEME.colors.cream, fontSize: 12, fontWeight: '800', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, overflow: 'hidden' },
  progressTrack: { height: 8, backgroundColor: '#0B3B2E', borderRadius: 6, marginTop: 10, overflow: 'hidden' },
  progressFill: { height: 8, backgroundColor: '#10B981', borderRadius: 6 },
  summaryMeta: { color: '#CBD5E1', fontSize: 12, marginTop: 8 },
  filterRow: { flexDirection: 'row', gap: 8, marginTop: 10 },
  filterPill: { flex: 1, paddingVertical: 7, borderRadius: 10, backgroundColor: '#0B3B2E', alignItems: 'center' },
  filterPillActive: { backgroundColor: SMARTSTOCK_THEME.colors.cream },
  filterText: { color: '#CBD5E1', fontSize: 12, fontWeight: '700' },
  filterTextActive: { color: '#0B3B2E' },
  emptyBox: { backgroundColor: SMARTSTOCK_THEME.colors.surfaceCard, padding: 20, borderRadius: 14, alignItems: 'center', marginTop: 20 },
  emptyText: { color: SMARTSTOCK_THEME.colors.cream, textAlign: 'center', lineHeight: 22 },
  dateCard: { backgroundColor: SMARTSTOCK_THEME.colors.surfaceCard, borderRadius: 16, padding: 14, marginBottom: 16, borderWidth: 1, borderColor: '#1E5A48' },
  dateHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  dateTitle: { color: SMARTSTOCK_THEME.colors.cream, fontSize: 17, fontWeight: '800', flex: 1 },
  countBadge: { backgroundColor: '#0B3B2E', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 12 },
  countText: { color: SMARTSTOCK_THEME.colors.cream, fontSize: 12, fontWeight: '700' },
  itemCard: { backgroundColor: '#0B3B2E', borderRadius: 12, padding: 12, marginBottom: 10 },
  itemCardBought: { opacity: 0.72, borderWidth: 1, borderColor: '#10B981' },
  itemRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 10, gap: 10 },
  checkbox: { width: 24, height: 24, borderRadius: 7, borderWidth: 2, borderColor: '#8AA99B', alignItems: 'center', justifyContent: 'center' },
  checkboxChecked: { backgroundColor: '#10B981', borderColor: '#10B981' },
  itemName: { color: SMARTSTOCK_THEME.colors.cream, fontSize: 17, fontWeight: '800' },
  itemNameBought: { textDecorationLine: 'line-through', color: '#8AA99B' },
  itemSub: { color: '#CBD5E1', fontSize: 13, marginTop: 3 },
  btnRow: { flexDirection: 'row', gap: 8 },
  btn: { flex: 1, paddingVertical: 9, borderRadius: 9, alignItems: 'center' },
  viewBtn: { backgroundColor: '#1E5A48' },
  editBtn: { backgroundColor: '#B45309' },
  deleteBtn: { backgroundColor: '#B91C1C' },
  btnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'flex-end' },
  modalBox: { backgroundColor: SMARTSTOCK_THEME.colors.cream, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 32 },
  modalTitle: { color: '#0B3B2E', fontSize: 20, fontWeight: '800' },
  modalItemName: { color: '#0B3B2E', fontSize: 16, fontWeight: '700', marginTop: 4, marginBottom: 12 },
  label: { color: '#0B3B2E', fontWeight: '700', fontSize: 13, marginTop: 10, marginBottom: 6 },
  input: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 10, padding: 12, color: '#0B3B2E', fontSize: 15 },
  saveBtn: { backgroundColor: '#0B3B2E', paddingVertical: 13, borderRadius: 12, alignItems: 'center', marginTop: 18 },
  saveBtnText: { color: '#FFFFFF', fontWeight: '800', fontSize: 15 },
  cancelBtn: { paddingVertical: 12, alignItems: 'center', marginTop: 6 },
  cancelBtnText: { color: '#0B3B2E', fontWeight: '700' },
  createLpoBtn: { backgroundColor: SMARTSTOCK_THEME.colors.cream, paddingVertical: 14, paddingHorizontal: 16, borderRadius: 12, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8, marginTop: 16 },
  createLpoBtnText: { color: '#0B3B2E', fontWeight: '800', fontSize: 14 },
  retryBtn: { backgroundColor: SMARTSTOCK_THEME.colors.cream, paddingHorizontal: 20, paddingVertical: 10, borderRadius: 10, marginTop: 12 },
  retryBtnText: { color: '#0B3B2E', fontWeight: '800', fontSize: 14 },
});
