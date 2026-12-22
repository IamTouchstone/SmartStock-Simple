import React, { useState, useCallback, useEffect } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  Alert,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getAuthSession } from '../services/inventoryService';

export interface MakeListItem {
  id: string;
  title: string;
  marketDate: string;
  bought: boolean;
  createdAt: string;
}

const storageKeyFor = (orgId: string) => `smartstock_make_list_${orgId}`;

export default function MakeListScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [orgId, setOrgId] = useState('');
  const [items, setItems] = useState<MakeListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [marketDate, setMarketDate] = useState(new Date().toISOString().slice(0, 10));
  const [newTitle, setNewTitle] = useState('');

  const loadList = useCallback(async () => {
    try {
      const { user } = await getAuthSession();
      const org = String(user?.org_id || '').trim().toUpperCase();
      setOrgId(org);
      if (!org) {
        setItems([]);
        return;
      }
      const raw = await AsyncStorage.getItem(storageKeyFor(org));
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setItems(
            parsed.filter((it: any) => it && typeof it.title === 'string' && it.title.trim().length > 0)
          );
        }
      } else {
        setItems([]);
      }
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadList();
  }, [loadList]);

  const persistItems = async (next: MakeListItem[]) => {
    setItems(next);
    if (!orgId) return;
    await AsyncStorage.setItem(storageKeyFor(orgId), JSON.stringify(next)).catch(() => {});
  };

  const handleAddItem = async () => {
    const title = newTitle.trim();
    if (!title) {
      Alert.alert('Enter Item', 'Type an item to add to your list.');
      return;
    }
    const item: MakeListItem = {
      id: `ml-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      title,
      marketDate: marketDate.trim() || new Date().toISOString().slice(0, 10),
      bought: false,
      createdAt: new Date().toISOString(),
    };
    setNewTitle('');
    await persistItems([item, ...items]);
  };

  const handleToggleBought = async (id: string) => {
    const next = items.map((it) => (it.id === id ? { ...it, bought: !it.bought } : it));
    await persistItems(next);
  };

  const handleDeleteItem = (item: MakeListItem) => {
    Alert.alert('Delete Item?', `Remove "${item.title}" from your list?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          const next = items.filter((it) => it.id !== item.id);
          await persistItems(next);
        },
      },
    ]);
  };

  const handleClearBought = () => {
    const boughtCount = items.filter((it) => it.bought).length;
    if (boughtCount === 0) return;
    Alert.alert('Clear Bought Items?', `Remove ${boughtCount} ticked item(s) from this list?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Clear',
        style: 'destructive',
        onPress: async () => {
          const next = items.filter((it) => !it.bought);
          await persistItems(next);
        },
      },
    ]);
  };

  const boughtCount = items.filter((it) => it.bought).length;

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <StatusBar style="light" />
      <View style={[styles.header, { paddingTop: Math.max(insets.top, 14) + 8 }]}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
          <Ionicons name="arrow-back" size={20} color="#FDF6E9" />
        </TouchableOpacity>
        <View style={{ flex: 1, paddingHorizontal: 10 }}>
          <Text style={styles.headerTitle} numberOfLines={1}>Make a List</Text>
          <Text style={styles.headerSub} numberOfLines={1}>Your shopping list for the market</Text>
        </View>
        <View style={styles.countBadge}>
          <Text style={styles.countBadgeText}>{boughtCount}/{items.length} Bought</Text>
        </View>
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color="#FDF6E9" />
        </View>
      ) : (
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ padding: 16, paddingBottom: Math.max(insets.bottom, 24) + 80 }}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={styles.label}>MARKET DATE (YYYY-MM-DD)</Text>
          <TextInput
            style={styles.input}
            value={marketDate}
            onChangeText={setMarketDate}
            placeholder="2026-12-21"
            placeholderTextColor="#8AA99B"
          />

          <Text style={styles.label}>ADD ITEM</Text>
          <View style={styles.addRow}>
            <TextInput
              style={[styles.input, { flex: 1 }]}
              value={newTitle}
              onChangeText={setNewTitle}
              placeholder="e.g. Mamudia HERO 10 packs"
              placeholderTextColor="#8AA99B"
              onSubmitEditing={handleAddItem}
              returnKeyType="done"
            />
            <TouchableOpacity onPress={handleAddItem} style={styles.addBtn}>
              <Text style={styles.addBtnText}>Add</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.listHeader}>
            <Text style={[styles.label, { marginTop: 0, marginBottom: 0 }]}>
              LIST ({items.length})
            </Text>
            {boughtCount > 0 ? (
              <TouchableOpacity onPress={handleClearBought} style={styles.clearBtn}>
                <Text style={styles.clearBtnText}>Clear Bought</Text>
              </TouchableOpacity>
            ) : null}
          </View>

          {items.length === 0 ? (
            <View style={styles.emptyBox}>
              <Ionicons name="list-outline" size={38} color="#8AA99B" />
              <Text style={styles.emptyTitle}>Your list is empty</Text>
              <Text style={styles.emptySub}>Add items above before heading to the market.</Text>
            </View>
          ) : (
            items.map((item) => (
              <View key={item.id} style={[styles.itemRow, item.bought && styles.itemRowBought]}>
                <TouchableOpacity
                  onPress={() => handleToggleBought(item.id)}
                  onLongPress={() => handleDeleteItem(item)}
                  style={styles.itemMain}
                  activeOpacity={0.75}
                >
                  <View style={[styles.checkbox, item.bought && styles.checkboxChecked]}>
                    {item.bought ? <Ionicons name="checkmark" size={16} color="#0B3B2E" /> : null}
                  </View>
                  <View style={{ flex: 1, paddingRight: 8 }}>
                    <Text style={[styles.itemTitle, item.bought && styles.itemTitleBought]}>
                      {item.title}
                    </Text>
                    <Text style={styles.itemMeta}>
                      Market: {item.marketDate} • {item.bought ? 'Bought ✓' : 'Tap to tick when bought'}
                    </Text>
                  </View>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => handleDeleteItem(item)} style={styles.deleteBtn}>
                  <Ionicons name="trash-outline" size={18} color="#FCA5A5" />
                </TouchableOpacity>
              </View>
            ))
          )}

          <TouchableOpacity
            onPress={() => router.push('/lpo-create' as any)}
            style={styles.lpoBtn}
            activeOpacity={0.8}
          >
            <Ionicons name="document-text-outline" size={18} color="#0B3B2E" />
            <Text style={styles.lpoBtnText}>Create LPO from this List</Text>
          </TouchableOpacity>
        </ScrollView>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F241D' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#0B3B2E',
    paddingHorizontal: 14,
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#2A4A3E',
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#1E3A30',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { color: '#FDF6E9', fontSize: 18, fontWeight: '800' },
  headerSub: { color: '#8AA99B', fontSize: 12, marginTop: 2 },
  countBadge: {
    backgroundColor: '#1E3A30',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#2A4A3E',
    flexShrink: 0,
  },
  countBadgeText: { color: '#F59E0B', fontSize: 12, fontWeight: '800' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  label: {
    color: '#8AA99B',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
    marginTop: 14,
    marginBottom: 6,
  },
  input: {
    backgroundColor: '#1E3A30',
    color: '#FFFFFF',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#2A4A3E',
    fontSize: 15,
  },
  addRow: { flexDirection: 'row', gap: 8 },
  addBtn: {
    backgroundColor: '#FDF6E9',
    paddingHorizontal: 18,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addBtnText: { color: '#0B3B2E', fontWeight: '800', fontSize: 14 },
  listHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 20,
    marginBottom: 8,
  },
  clearBtn: {
    backgroundColor: '#7F1D1D',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  clearBtnText: { color: '#FCA5A5', fontSize: 11, fontWeight: '700' },
  emptyBox: {
    backgroundColor: '#1E3A30',
    borderRadius: 14,
    padding: 28,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#2A4A3E',
    marginTop: 6,
  },
  emptyTitle: { color: '#FDF6E9', fontSize: 16, fontWeight: '800', marginTop: 10 },
  emptySub: { color: '#8AA99B', fontSize: 13, marginTop: 4, textAlign: 'center' },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#1E3A30',
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#2A4A3E',
  },
  itemRowBought: { opacity: 0.65 },
  itemMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 },
  checkbox: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 2,
    borderColor: '#8AA99B',
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxChecked: { backgroundColor: '#FDF6E9', borderColor: '#FDF6E9' },
  itemTitle: { color: '#FDF6E9', fontSize: 15, fontWeight: '700' },
  itemTitleBought: { textDecorationLine: 'line-through', color: '#8AA99B' },
  itemMeta: { color: '#8AA99B', fontSize: 12, marginTop: 2 },
  deleteBtn: { padding: 8 },
  lpoBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#FDF6E9',
    paddingVertical: 14,
    borderRadius: 12,
    marginTop: 18,
  },
  lpoBtnText: { color: '#0B3B2E', fontSize: 14, fontWeight: '800' },
});
