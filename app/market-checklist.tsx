// app/market-checklist.tsx - Shopping / Market List
// Uses real backend: POST /api/market/checklist/list, /toggle, /add
// Opens from Orders > Company tab > "Open Market List" - keeps 9-tab layout clean.
import React, { useState, useCallback } from 'react';
import { View, Text, TouchableOpacity, ScrollView, StyleSheet, Alert, ActivityIndicator, TextInput, RefreshControl } from 'react-native';
import { useRouter, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getAuthSession } from '../services/inventoryService';

const BACKEND_URL = 'https://smartstock-simple-backend.vercel.app';

type ChecklistItem = {
  id: string; itemKey: string; productName: string; sku?: string;
  marketDate?: string; checked: boolean; actualQty?: number | null; actualPrice?: number | null;
  addedToInventory?: boolean;
};

function cleanChecklistName(it: any): string {
  const candidates = [it?.name, it?.title, it?.productName, it?.itemName, it?.product_name];
  for (const c of candidates) {
    const val = String(c || '').trim();
    if (val && !val.includes('ORG-')) return val;
  }
  const raw = String(it?.itemKey || it?.sku || it?.id || candidates.find(Boolean) || '').trim();
  if (!raw) return 'Market Item';
  const stripped = raw.replace(/^ORG-[^-]+-\d+-/i, '').replace(/^\d{10,}-/, '');
  const spaced = stripped.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return spaced ? spaced.replace(/\b\w/g, (ch) => ch.toUpperCase()) : 'Market Item';
}

export default function MarketChecklistScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [items, setItems] = useState<ChecklistItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [newName, setNewName] = useState('');
  const [marketDate, setMarketDate] = useState(new Date().toISOString().slice(0, 10));
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const session = await getAuthSession();
      const token = (session as any)?.token || '';
      const orgId = (session as any)?.user?.org_id || '';
      if (!token || !orgId) { setLoading(false); return; }
      const res = await fetch(`${BACKEND_URL}/api/market/checklist/list`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ org_id: orgId }),
      });
      const data = await res.json().catch(() => ({} as any));
      const list = Array.isArray(data?.items) ? data.items : Array.isArray(data?.checklist) ? data.checklist : [];
      setItems(list.map((it: any, i: number) => {
        const resolvedName = cleanChecklistName(it);
        return {
          id: String(it.id || it.itemKey || i),
          itemKey: String(it.itemKey || it.id || `item-${i}`),
          productName: resolvedName,
          sku: it.sku || '',
          marketDate: it.marketDate || '',
          checked: !!it.checked,
          actualQty: it.actualQty ?? null,
          actualPrice: it.actualPrice ?? null,
          addedToInventory: !!it.addedToInventory,
        };
      }));
    } catch (e) { console.log('market list load error', e); }
    finally { setLoading(false); setRefreshing(false); }
  }, []);

  useFocusEffect(useCallback(() => { setLoading(true); load(); }, [load]));

  const toggleItem = async (item: ChecklistItem) => {
    try {
      const session = await getAuthSession();
      const token = (session as any)?.token || '';
      const orgId = (session as any)?.user?.org_id || '';
      const next = !item.checked;
      setItems(prev => prev.map(it => it.id === item.id ? { ...it, checked: next } : it));
      const res = await fetch(`${BACKEND_URL}/api/market/checklist/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ org_id: orgId, itemKey: item.itemKey, checked: next, clientId: `toggle-${item.itemKey}-${Date.now()}` }),
      });
      if (!res.ok) { setItems(prev => prev.map(it => it.id === item.id ? { ...it, checked: !next } : it)); }
    } catch {}
  };

  const addItem = async () => {
    if (!newName.trim()) { Alert.alert('Validation', 'Type item name.'); return; }
    setSaving(true);
    try {
      const session = await getAuthSession();
      const token = (session as any)?.token || '';
      const orgId = (session as any)?.user?.org_id || '';
      const itemKey = `${orgId}-${Date.now()}-${newName.trim().toLowerCase().replace(/\s+/g, '-')}`;
      // Upsert new checklist item using /api/market/checklist/toggle
      const res = await fetch(`${BACKEND_URL}/api/market/checklist/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ org_id: orgId, itemKey, productName: newName.trim(), marketDate, checked: false, clientId: itemKey }),
      });
      if (res.ok) { setNewName(''); await load(); }
      else {
        // Local fallback so you can still test without backend add route
        setItems(prev => [{ id: itemKey, itemKey, productName: newName.trim(), marketDate, checked: false }, ...prev]);
        setNewName('');
      }
    } catch {
      setItems(prev => [{ id: `local-${Date.now()}`, itemKey: `local-${Date.now()}`, productName: newName.trim(), marketDate, checked: false }, ...prev]);
      setNewName('');
    } finally { setSaving(false); }
  };

  if (loading) {
    return (
      <View style={[styles.container, { justifyContent: 'center', alignItems: 'center' }]}>
        <ActivityIndicator color="#FDF6E9" size="large" />
        <Text style={{ color: '#8AA99B', marginTop: 12 }}>Loading Market List...</Text>
      </View>
    );
  }

  const checkedCount = items.filter(i => i.checked).length;

  return (
    <View style={styles.container}>
      <View style={[styles.header, { paddingTop: Math.max(insets.top, 12) + 8 }]}>
        <TouchableOpacity onPress={() => router.back()}><Ionicons name="arrow-back-outline" size={22} color="#FDF6E9" /></TouchableOpacity>
        <Text style={styles.headerTitle}>Market List</Text>
        <Text style={styles.headerCount}>{checkedCount}/{items.length} Bought</Text>
      </View>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 120 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} tintColor="#FDF6E9" />}>
        <Text style={styles.label}>MARKET DATE (YYYY-MM-DD)</Text>
        <TextInput style={styles.input} value={marketDate} onChangeText={setMarketDate} placeholder="2026-12-10" placeholderTextColor="#8AA99B" />
        <Text style={styles.label}>ADD ITEM</Text>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <TextInput style={[styles.input, { flex: 1 }]} value={newName} onChangeText={setNewName} placeholder="e.g. Mamudia HERO 100ml, RC Orange" placeholderTextColor="#8AA99B" onSubmitEditing={addItem} />
          <TouchableOpacity onPress={addItem} disabled={saving} style={styles.addBtn}><Text style={styles.addText}>{saving ? '...' : '+ Add'}</Text></TouchableOpacity>
        </View>
        <Text style={[styles.label, { marginTop: 18 }]}>SHOPPING LIST ({items.length}) — TAP TO TICK WHEN BOUGHT</Text>
        {items.length === 0 ? (
          <View style={styles.empty}><Text style={styles.emptyText}>No items yet. Add items above for your next market run.</Text><Text style={styles.emptyText}>Tip: In Agent, type “Add Mamudia HERO to market list” — Agent will use the same list.</Text></View>
        ) : items.map(it => (
          <TouchableOpacity key={it.id} onPress={() => toggleItem(it)} style={[styles.itemRow, it.checked && { opacity: 0.6 }]}>
            <View style={[styles.check, it.checked && styles.checkOn]}>{it.checked ? <Text style={{ color: '#0B3B2E', fontWeight: '800' }}>✓</Text> : null}</View>
            <View style={{ flex: 1, paddingRight: 8 }}>
              <Text style={[styles.itemName, it.checked && { textDecorationLine: 'line-through' }]}>{it.productName}</Text>
              <Text style={styles.itemMeta}>
                {it.marketDate ? `Market: ${it.marketDate} • ` : ''}
                {it.sku ? `SKU: ${it.sku} • ` : ''}
                {it.checked ? 'Bought ✓' : 'Tap to tick when bought'}
              </Text>
            </View>
            <Ionicons name="chevron-forward-outline" size={16} color="#8AA99B" />
          </TouchableOpacity>
        ))}
        <TouchableOpacity onPress={() => router.push('/lpo-create' as any)} style={[styles.primaryBtn, { backgroundColor: '#FDF6E9', marginTop: 20 }]}>
          <Text style={[styles.primaryText, { color: '#0B3B2E' }]}>Create LPO from remaining items</Text>
        </TouchableOpacity>
        <Text style={styles.hint}>After market, tick items you bought, then create an LPO for the remaining items if you need supplier delivery.</Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F241D' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingBottom: 12, backgroundColor: '#0B3B2E' },
  headerTitle: { color: '#FDF6E9', fontSize: 17, fontWeight: '800', flex: 1, paddingHorizontal: 12 },
  headerCount: { color: '#FDF6E9', fontSize: 12, fontWeight: '700', flexShrink: 0 },
  label: { color: '#8AA99B', fontSize: 11, fontWeight: '700', letterSpacing: 0.5, marginBottom: 6, marginTop: 12 },
  input: { backgroundColor: '#1E3A30', color: '#FFFFFF', paddingHorizontal: 14, paddingVertical: 12, borderRadius: 10, borderWidth: 1, borderColor: '#2A4A3E', fontSize: 15 },
  addBtn: { backgroundColor: '#FDF6E9', paddingHorizontal: 16, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  addText: { color: '#0B3B2E', fontWeight: '800' },
  empty: { backgroundColor: '#1E3A30', padding: 14, borderRadius: 10, borderWidth: 1, borderColor: '#2A4A3E', marginTop: 8 },
  emptyText: { color: '#8AA99B', fontSize: 13, lineHeight: 18, marginTop: 4 },
  itemRow: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#1E3A30', padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#2A4A3E', marginTop: 8 },
  check: { width: 26, height: 26, borderRadius: 13, borderWidth: 1, borderColor: '#8AA99B', alignItems: 'center', justifyContent: 'center' },
  checkOn: { backgroundColor: '#FDF6E9', borderColor: '#FDF6E9' },
  itemName: { color: '#FDF6E9', fontWeight: '700', fontSize: 14 },
  itemMeta: { color: '#8AA99B', fontSize: 11, marginTop: 2 },
  primaryBtn: { paddingVertical: 14, borderRadius: 12, alignItems: 'center' },
  primaryText: { color: '#fff', fontWeight: '700' },
  hint: { color: '#8AA99B', fontSize: 11, marginTop: 10, lineHeight: 16 },
});