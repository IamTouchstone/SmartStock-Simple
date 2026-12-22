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
  Modal,
  Image,
  LayoutAnimation,
  UIManager,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as ImagePicker from 'expo-image-picker';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { getAuthSession, getInventoryLocalOnly, getInventory, ProductItem } from '../services/inventoryService';

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

export interface MakeListItem {
  id: string;
  title: string;
  marketDate: string;
  bought: boolean;
  createdAt: string;
  // Optional procurement & product details
  productId?: string;
  sku?: string;
  productName?: string;
  brand?: string;
  size?: string;
  quantity?: number;
  unit?: string;
  barcode?: string;
  estimatedUnitPrice?: number;
  priceIsEstimated?: boolean;
  imageUri?: string;
  notes?: string;
}

const storageKeyFor = (orgId: string) => `smartstock_make_list_${orgId}`;
export const lpoDraftKeyFor = (orgId: string) => `smartstock_lpo_draft_${orgId}`;

export default function MakeListScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [orgId, setOrgId] = useState('');
  const [currencySymbol, setCurrencySymbol] = useState('₦');
  const [items, setItems] = useState<MakeListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [marketDate, setMarketDate] = useState(new Date().toISOString().slice(0, 10));
  const [newTitle, setNewTitle] = useState('');

  // Optional collapsible details (collapsed by default)
  const [showOptional, setShowOptional] = useState(false);
  const [optProductName, setOptProductName] = useState('');
  const [optBrand, setOptBrand] = useState('');
  const [optSize, setOptSize] = useState('');
  const [optQty, setOptQty] = useState('');
  const [optUnit, setOptUnit] = useState('');
  const [optBarcode, setOptBarcode] = useState('');
  const [optEstPrice, setOptEstPrice] = useState('');
  const [optImageUri, setOptImageUri] = useState('');
  const [optNotes, setOptNotes] = useState('');
  const [optProductId, setOptProductId] = useState('');
  const [optSku, setOptSku] = useState('');

  // Inventory search & barcode scanner
  const [inventory, setInventory] = useState<ProductItem[]>([]);
  const [showInvSearch, setShowInvSearch] = useState(false);
  const [invQuery, setInvQuery] = useState('');
  const [barcodeMatches, setBarcodeMatches] = useState<ProductItem[]>([]);
  const [showMatchModal, setShowMatchModal] = useState(false);
  const [showScanner, setShowScanner] = useState(false);
  const [cameraFacing, setCameraFacing] = useState<'back' | 'front'>('back');
  const [camPerm, requestCamPerm] = useCameraPermissions();

  // Edit / view individual item modal
  const [editingItem, setEditingItem] = useState<MakeListItem | null>(null);

  const loadList = useCallback(async () => {
    try {
      const { user } = await getAuthSession();
      const org = String(user?.org_id || '').trim().toUpperCase();
      setOrgId(org);
      if (user?.currency_symbol) setCurrencySymbol(user.currency_symbol);
      if (!org) {
        setItems([]);
        return;
      }
      const [raw, localInv] = await Promise.all([
        AsyncStorage.getItem(storageKeyFor(org)),
        getInventoryLocalOnly(org).catch(() => []),
      ]);
      setInventory(localInv);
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
      if (localInv.length === 0) {
        getInventory(org).then(setInventory).catch(() => {});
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

  const resetOptional = () => {
    setOptProductName('');
    setOptBrand('');
    setOptSize('');
    setOptQty('');
    setOptUnit('');
    setOptBarcode('');
    setOptEstPrice('');
    setOptImageUri('');
    setOptNotes('');
    setOptProductId('');
    setOptSku('');
  };

  const toggleOptional = () => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setShowOptional((v) => !v);
  };

  const applyProductToOptional = (prod: ProductItem) => {
    setOptProductId(String(prod.id || ''));
    setOptSku(String(prod.sku || ''));
    setOptProductName(prod.name || '');
    if (!newTitle.trim()) setNewTitle(prod.name || '');
    setOptSize(prod.item_size || '');
    setOptBarcode(prod.barcode || '');
    if (Number(prod.cost || prod.price) > 0) {
      setOptEstPrice(String(prod.cost || prod.price));
    }
    if (prod.image_url) setOptImageUri(prod.image_url);
    if (!showOptional) {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
      setShowOptional(true);
    }
  };

  const handleBarcodeLookup = (code: string) => {
    const clean = code.trim().toLowerCase();
    if (!clean) return;
    const matches = inventory.filter(
      (p) => String(p.barcode || '').trim().toLowerCase() === clean || String(p.sku || '').trim().toLowerCase() === clean
    );
    if (matches.length === 1) {
      applyProductToOptional(matches[0]);
      Alert.alert('Product Matched', `Attached "${matches[0].name}" from inventory.`);
    } else if (matches.length > 1) {
      setBarcodeMatches(matches);
      setShowMatchModal(true);
    } else {
      Alert.alert('Not in Inventory', 'No matching inventory product found. You can still add it as a shopping-list entry.');
    }
  };

  const openBarcodeScanner = async () => {
    if (!camPerm?.granted) {
      const res = await requestCamPerm();
      if (!res.granted) {
        Alert.alert('Camera Permission', 'Allow camera access to scan product barcodes.');
        return;
      }
    }
    setShowScanner(true);
  };

  const pickOptionalImage = async (fromCamera: boolean) => {
    try {
      const res = fromCamera
        ? await ImagePicker.launchCameraAsync({ quality: 0.6 })
        : await ImagePicker.launchImageLibraryAsync({ quality: 0.6 });
      if (!res.canceled && res.assets?.[0]?.uri) {
        setOptImageUri(res.assets[0].uri);
      }
    } catch {}
  };

  const handleAddItem = async () => {
    const title = (newTitle.trim() || optProductName.trim());
    if (!title) {
      Alert.alert('Enter Item', 'Type an item to add to your list.');
      return;
    }
    const qtyNum = Number(optQty);
    const estPriceNum = Number(optEstPrice);
    const item: MakeListItem = {
      id: `ml-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      title,
      marketDate: marketDate.trim() || new Date().toISOString().slice(0, 10),
      bought: false,
      createdAt: new Date().toISOString(),
      ...(optProductId ? { productId: optProductId } : {}),
      ...(optSku ? { sku: optSku } : {}),
      ...(optProductName.trim() ? { productName: optProductName.trim() } : {}),
      ...(optBrand.trim() ? { brand: optBrand.trim() } : {}),
      ...(optSize.trim() ? { size: optSize.trim() } : {}),
      ...(optQty.trim() && Number.isFinite(qtyNum) && qtyNum > 0 ? { quantity: qtyNum } : {}),
      ...(optUnit.trim() ? { unit: optUnit.trim() } : {}),
      ...(optBarcode.trim() ? { barcode: optBarcode.trim() } : {}),
      ...(optEstPrice.trim() && Number.isFinite(estPriceNum) && estPriceNum > 0 ? { estimatedUnitPrice: estPriceNum, priceIsEstimated: true } : {}),
      ...(optImageUri ? { imageUri: optImageUri } : {}),
      ...(optNotes.trim() ? { notes: optNotes.trim() } : {}),
    };
    setNewTitle('');
    resetOptional();
    if (showOptional) {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
      setShowOptional(false);
    }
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

  const handleSaveEditedItem = async () => {
    if (!editingItem) return;
    if (!editingItem.title.trim()) {
      Alert.alert('Validation', 'Item name cannot be empty.');
      return;
    }
    const next = items.map((it) => (it.id === editingItem.id ? editingItem : it));
    await persistItems(next);
    setEditingItem(null);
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

  const handleCreateLpoFromList = async () => {
    if (items.length === 0) {
      router.push('/lpo-create' as any);
      return;
    }
    const unbought = items.filter((it) => !it.bought);
    const sourceItems = unbought.length > 0 ? unbought : items;
    if (orgId) {
      await AsyncStorage.setItem(
        lpoDraftKeyFor(orgId),
        JSON.stringify({
          marketDate,
          items: sourceItems,
          createdAt: new Date().toISOString(),
        })
      ).catch(() => {});
    }
    router.push({ pathname: '/lpo-create', params: { fromMakeList: '1' } } as any);
  };

  const boughtCount = items.filter((it) => it.bought).length;
  const filteredInv = inventory.filter((p) => {
    const q = invQuery.trim().toLowerCase();
    if (!q) return true;
    return `${p.name || ''} ${p.sku || ''} ${p.barcode || ''}`.toLowerCase().includes(q);
  }).slice(0, 30);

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
              placeholder="e.g. Rice or Mamudia HERO 10 packs"
              placeholderTextColor="#8AA99B"
              onSubmitEditing={handleAddItem}
              returnKeyType="done"
            />
            <TouchableOpacity onPress={handleAddItem} style={styles.addBtn}>
              <Text style={styles.addBtnText}>Add</Text>
            </TouchableOpacity>
          </View>

          {/* Discreet collapsible optional product details */}
          <TouchableOpacity onPress={toggleOptional} style={styles.optionalToggle} activeOpacity={0.75}>
            <Text style={styles.optionalToggleText}>
              {showOptional ? '− Hide optional product details' : '+ Click here to add product details (Optional)'}
            </Text>
          </TouchableOpacity>

          {showOptional && (
            <View style={styles.optionalCard}>
              <View style={{ flexDirection: 'row', gap: 8, marginBottom: 10 }}>
                <TouchableOpacity onPress={openBarcodeScanner} style={[styles.smallActionBtn, { flex: 1 }]}>
                  <Ionicons name="barcode-outline" size={15} color="#FDF6E9" />
                  <Text style={styles.smallActionText}>Scan Barcode</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => setShowInvSearch(true)} style={[styles.smallActionBtn, { flex: 1 }]}>
                  <Ionicons name="search-outline" size={15} color="#FDF6E9" />
                  <Text style={styles.smallActionText}>Search Inventory</Text>
                </TouchableOpacity>
              </View>

              <Text style={styles.optLabel}>Product Name</Text>
              <TextInput style={styles.optInput} value={optProductName} onChangeText={setOptProductName} placeholder="Optional product name" placeholderTextColor="#8AA99B" />

              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.optLabel}>Brand</Text>
                  <TextInput style={styles.optInput} value={optBrand} onChangeText={setOptBrand} placeholder="e.g. Dangote" placeholderTextColor="#8AA99B" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.optLabel}>Size / Spec</Text>
                  <TextInput style={styles.optInput} value={optSize} onChangeText={setOptSize} placeholder="e.g. 50kg, 500ml" placeholderTextColor="#8AA99B" />
                </View>
              </View>

              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.optLabel}>Quantity</Text>
                  <TextInput style={styles.optInput} value={optQty} onChangeText={setOptQty} keyboardType="numeric" placeholder="e.g. 10" placeholderTextColor="#8AA99B" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.optLabel}>Unit</Text>
                  <TextInput style={styles.optInput} value={optUnit} onChangeText={setOptUnit} placeholder="e.g. Bag, Carton" placeholderTextColor="#8AA99B" />
                </View>
              </View>

              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end' }}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.optLabel}>Barcode (Manual)</Text>
                  <TextInput style={styles.optInput} value={optBarcode} onChangeText={setOptBarcode} placeholder="Enter barcode" placeholderTextColor="#8AA99B" />
                </View>
                <TouchableOpacity onPress={() => handleBarcodeLookup(optBarcode)} style={[styles.smallActionBtn, { paddingHorizontal: 12, height: 42 }]}>
                  <Text style={styles.smallActionText}>Match</Text>
                </TouchableOpacity>
              </View>

              <Text style={styles.optLabel}>Estimated Unit Price ({currencySymbol})</Text>
              <TextInput style={styles.optInput} value={optEstPrice} onChangeText={setOptEstPrice} keyboardType="numeric" placeholder="Optional estimated price" placeholderTextColor="#8AA99B" />

              <Text style={styles.optLabel}>Product Image (Optional)</Text>
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                <TouchableOpacity onPress={() => pickOptionalImage(true)} style={[styles.smallActionBtn, { flex: 1 }]}>
                  <Ionicons name="camera-outline" size={15} color="#FDF6E9" />
                  <Text style={styles.smallActionText}>Camera</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => pickOptionalImage(false)} style={[styles.smallActionBtn, { flex: 1 }]}>
                  <Ionicons name="image-outline" size={15} color="#FDF6E9" />
                  <Text style={styles.smallActionText}>Gallery</Text>
                </TouchableOpacity>
                {optImageUri ? (
                  <Image source={{ uri: optImageUri }} style={{ width: 40, height: 40, borderRadius: 6 }} />
                ) : null}
              </View>

              <Text style={styles.optLabel}>Additional Notes</Text>
              <TextInput style={[styles.optInput, { minHeight: 54, textAlignVertical: 'top' }]} value={optNotes} onChangeText={setOptNotes} placeholder="Optional notes" placeholderTextColor="#8AA99B" multiline />
            </View>
          )}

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
            items.map((item) => {
              const qtyPart = item.quantity ? `${item.quantity}${item.unit ? ` ${item.unit}` : ''}` : '';
              return (
                <View key={item.id} style={[styles.itemRow, item.bought && styles.itemRowBought]}>
                  <TouchableOpacity
                    onPress={() => handleToggleBought(item.id)}
                    style={{ padding: 4 }}
                    activeOpacity={0.75}
                  >
                    <View style={[styles.checkbox, item.bought && styles.checkboxChecked]}>
                      {item.bought ? <Ionicons name="checkmark" size={16} color="#0B3B2E" /> : null}
                    </View>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => setEditingItem({ ...item })}
                    onLongPress={() => handleDeleteItem(item)}
                    style={styles.itemMain}
                    activeOpacity={0.75}
                  >
                    <View style={{ flex: 1, paddingRight: 8 }}>
                      <Text style={[styles.itemTitle, item.bought && styles.itemTitleBought]}>
                        {item.title}{qtyPart ? ` (${qtyPart})` : ''}
                      </Text>
                      <Text style={styles.itemMeta}>
                        {item.bought ? 'Bought ✓' : 'Outstanding'} • {item.marketDate}
                      </Text>
                    </View>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => handleDeleteItem(item)} style={styles.deleteBtn}>
                    <Ionicons name="trash-outline" size={18} color="#FCA5A5" />
                  </TouchableOpacity>
                </View>
              );
            })
          )}

          <TouchableOpacity
            onPress={handleCreateLpoFromList}
            style={styles.lpoBtn}
            activeOpacity={0.8}
          >
            <Ionicons name="document-text-outline" size={18} color="#0B3B2E" />
            <Text style={styles.lpoBtnText}>Create LPO from this List</Text>
          </TouchableOpacity>
        </ScrollView>
      )}

      {/* Barcode Scanner Modal (Front & Rear Camera) */}
      <Modal visible={showScanner} animationType="slide" onRequestClose={() => setShowScanner(false)}>
        <View style={{ flex: 1, backgroundColor: '#000' }}>
          <CameraView
            style={{ flex: 1 }}
            facing={cameraFacing}
            barcodeScannerSettings={{ barcodeTypes: ['ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'code39', 'qr'] }}
            onBarcodeScanned={({ data }) => {
              setShowScanner(false);
              setOptBarcode(data);
              handleBarcodeLookup(data);
            }}
          />
          <TouchableOpacity
            onPress={() => setCameraFacing((f) => (f === 'back' ? 'front' : 'back'))}
            style={{ position: 'absolute', top: 54, right: 20, backgroundColor: '#0B3B2E', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 18 }}
          >
            <Text style={{ color: '#FDF6E9', fontWeight: '700', fontSize: 12 }}>Flip Camera</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setShowScanner(false)}
            style={{ position: 'absolute', bottom: 40, alignSelf: 'center', backgroundColor: '#fff', paddingHorizontal: 24, paddingVertical: 14, borderRadius: 24 }}
          >
            <Text style={{ fontWeight: '800', color: '#0B3B2E' }}>Close</Text>
          </TouchableOpacity>
        </View>
      </Modal>

      {/* Inventory Search Modal */}
      <Modal visible={showInvSearch} transparent animationType="slide" onRequestClose={() => setShowInvSearch(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modal}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <Text style={{ color: '#FDF6E9', fontSize: 16, fontWeight: '800' }}>Attach Inventory Product</Text>
              <TouchableOpacity onPress={() => setShowInvSearch(false)}>
                <Ionicons name="close-outline" size={24} color="#FDF6E9" />
              </TouchableOpacity>
            </View>
            <TextInput
              style={styles.optInput}
              value={invQuery}
              onChangeText={setInvQuery}
              placeholder="Search by name, SKU, or barcode..."
              placeholderTextColor="#8AA99B"
            />
            <ScrollView style={{ maxHeight: 320, marginTop: 10 }}>
              {filteredInv.map((p) => (
                <TouchableOpacity
                  key={p.id || p.sku}
                  onPress={() => {
                    applyProductToOptional(p);
                    setShowInvSearch(false);
                  }}
                  style={styles.invPickRow}
                >
                  <Text style={{ color: '#FDF6E9', fontWeight: '700', fontSize: 14 }}>{p.name}</Text>
                  <Text style={{ color: '#8AA99B', fontSize: 11, marginTop: 2 }}>
                    SKU: {p.sku}{p.barcode ? ` • ${p.barcode}` : ''} • Est: {currencySymbol}{Number(p.cost || p.price || 0).toLocaleString('en-GB')}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Multiple Barcode Match Modal */}
      <Modal visible={showMatchModal} transparent animationType="fade" onRequestClose={() => setShowMatchModal(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modal}>
            <Text style={{ color: '#FDF6E9', fontSize: 16, fontWeight: '800', marginBottom: 10 }}>Select Matching Product</Text>
            {barcodeMatches.map((p) => (
              <TouchableOpacity
                key={p.id || p.sku}
                onPress={() => {
                  applyProductToOptional(p);
                  setShowMatchModal(false);
                }}
                style={styles.invPickRow}
              >
                <Text style={{ color: '#FDF6E9', fontWeight: '700' }}>{p.name}</Text>
                <Text style={{ color: '#8AA99B', fontSize: 11 }}>SKU: {p.sku} • Stock: {p.total_stock || 0}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
      </Modal>

      {/* Individual Item Details / Edit Modal */}
      <Modal visible={!!editingItem} transparent animationType="slide" onRequestClose={() => setEditingItem(null)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modal, { maxHeight: '88%' }]}>
            <ScrollView showsVerticalScrollIndicator={false}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <Text style={{ color: '#FDF6E9', fontSize: 17, fontWeight: '800' }}>Item Details</Text>
                <TouchableOpacity onPress={() => setEditingItem(null)}>
                  <Ionicons name="close-outline" size={24} color="#FDF6E9" />
                </TouchableOpacity>
              </View>
              {editingItem && (
                <>
                  <Text style={styles.optLabel}>Item Name *</Text>
                  <TextInput style={styles.optInput} value={editingItem.title} onChangeText={(v) => setEditingItem({ ...editingItem, title: v })} />
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.optLabel}>Brand</Text>
                      <TextInput style={styles.optInput} value={editingItem.brand || ''} onChangeText={(v) => setEditingItem({ ...editingItem, brand: v })} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.optLabel}>Size / Spec</Text>
                      <TextInput style={styles.optInput} value={editingItem.size || ''} onChangeText={(v) => setEditingItem({ ...editingItem, size: v })} />
                    </View>
                  </View>
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.optLabel}>Quantity</Text>
                      <TextInput style={styles.optInput} keyboardType="numeric" value={editingItem.quantity ? String(editingItem.quantity) : ''} onChangeText={(v) => setEditingItem({ ...editingItem, quantity: Number(v) || undefined })} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.optLabel}>Unit</Text>
                      <TextInput style={styles.optInput} value={editingItem.unit || ''} onChangeText={(v) => setEditingItem({ ...editingItem, unit: v })} />
                    </View>
                  </View>
                  <Text style={styles.optLabel}>Barcode</Text>
                  <TextInput style={styles.optInput} value={editingItem.barcode || ''} onChangeText={(v) => setEditingItem({ ...editingItem, barcode: v })} />
                  <Text style={styles.optLabel}>Estimated Unit Price ({currencySymbol})</Text>
                  <TextInput style={styles.optInput} keyboardType="numeric" value={editingItem.estimatedUnitPrice ? String(editingItem.estimatedUnitPrice) : ''} onChangeText={(v) => setEditingItem({ ...editingItem, estimatedUnitPrice: Number(v) || undefined, priceIsEstimated: Number(v) > 0 })} />
                  <Text style={styles.optLabel}>Notes</Text>
                  <TextInput style={[styles.optInput, { minHeight: 54, textAlignVertical: 'top' }]} multiline value={editingItem.notes || ''} onChangeText={(v) => setEditingItem({ ...editingItem, notes: v })} />
                  <TouchableOpacity onPress={handleSaveEditedItem} style={[styles.lpoBtn, { marginTop: 16 }]}>
                    <Text style={styles.lpoBtnText}>Save Details</Text>
                  </TouchableOpacity>
                </>
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>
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
  optionalToggle: { marginTop: 10, alignSelf: 'flex-start', paddingVertical: 4 },
  optionalToggleText: { color: '#F59E0B', fontSize: 12, fontWeight: '700' },
  optionalCard: {
    backgroundColor: '#163027',
    borderRadius: 12,
    padding: 12,
    marginTop: 6,
    borderWidth: 1,
    borderColor: '#2A4A3E',
  },
  optLabel: { color: '#8AA99B', fontSize: 11, fontWeight: '700', marginTop: 8, marginBottom: 4 },
  optInput: {
    backgroundColor: '#1E3A30',
    color: '#FFFFFF',
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#2A4A3E',
    fontSize: 13,
  },
  smallActionBtn: {
    backgroundColor: '#0B3B2E',
    borderRadius: 8,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: '#2A4A3E',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  smallActionText: { color: '#FDF6E9', fontSize: 12, fontWeight: '700' },
  listHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 20,
    marginBottom: 8,
  },
  clearBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: '#1E3A30',
    borderWidth: 1,
    borderColor: '#2A4A3E',
  },
  clearBtnText: { color: '#FCA5A5', fontSize: 11, fontWeight: '700' },
  emptyBox: {
    backgroundColor: '#1E3A30',
    borderRadius: 14,
    padding: 28,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#2A4A3E',
  },
  emptyTitle: { color: '#FDF6E9', fontSize: 15, fontWeight: '800', marginTop: 10 },
  emptySub: { color: '#8AA99B', fontSize: 12, marginTop: 4, textAlign: 'center' },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#1E3A30',
    padding: 12,
    borderRadius: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#2A4A3E',
  },
  itemRowBought: { opacity: 0.72, borderColor: '#10B981' },
  itemMain: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  checkbox: {
    width: 24,
    height: 24,
    borderRadius: 7,
    borderWidth: 2,
    borderColor: '#8AA99B',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  checkboxChecked: { backgroundColor: '#10B981', borderColor: '#10B981' },
  itemTitle: { color: '#FDF6E9', fontSize: 15, fontWeight: '700' },
  itemTitleBought: { textDecorationLine: 'line-through', color: '#8AA99B' },
  itemMeta: { color: '#8AA99B', fontSize: 11, marginTop: 3 },
  deleteBtn: { padding: 8 },
  lpoBtn: {
    backgroundColor: '#F59E0B',
    borderRadius: 12,
    paddingVertical: 14,
    marginTop: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  lpoBtnText: { color: '#0B3B2E', fontSize: 15, fontWeight: '800' },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.8)', justifyContent: 'flex-end' },
  modal: { backgroundColor: '#0B3B2E', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 34 },
  invPickRow: {
    backgroundColor: '#1E3A30',
    padding: 12,
    borderRadius: 10,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#2A4A3E',
  },
});
