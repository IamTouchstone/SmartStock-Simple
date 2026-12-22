import React, { useState, useCallback } from 'react';
import { View, Text, TextInput, TouchableOpacity, StyleSheet, Alert, ScrollView, ActivityIndicator, Modal } from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';
import { Ionicons } from '@expo/vector-icons';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useFocusEffect } from 'expo-router';
import { addProduct, generateUniqueBarcode, getAuthSession, getInventory, ProductItem } from '../../services/inventoryService';

type RequestsTab = 'plan' | 'customer';

export default function CustomerRequestsScreen() {
  const [activeTab, setActiveTab] = useState<RequestsTab>('plan');
  const [name, setName] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [sellingPrice, setSellingPrice] = useState('');
  const [unitCost, setUnitCost] = useState('');
  const [qty, setQty] = useState('10');
  const [safety, setSafety] = useState('10');
  const [expiry, setExpiry] = useState('');
  const [customerRequested, setCustomerRequested] = useState(true);
  const [marketDates, setMarketDates] = useState<string[]>([]);
  const [approvalName, setApprovalName] = useState('');
  const [showPicker, setShowPicker] = useState(false);
  const [showExpiryPicker, setShowExpiryPicker] = useState(false);
  const [saving, setSaving] = useState(false);
  const [barcode, setBarcode] = useState('');
  const [scannerVisible, setScannerVisible] = useState(false);
  const [scanned, setScanned] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const [customerRequests, setCustomerRequests] = useState<ProductItem[]>([]);
  const [loadingRequests, setLoadingRequests] = useState(false);
  const [currencySymbol, setCurrencySymbol] = useState('₦');

  const loadCustomerRequests = useCallback(async () => {
    setLoadingRequests(true);
    try {
      const { user } = await getAuthSession();
      const org_id = user?.org_id;
      if (user?.currency_symbol) setCurrencySymbol(user.currency_symbol);
      if (!org_id) {
        setCustomerRequests([]);
        return;
      }
      const all = await getInventory(org_id);
      const filtered = (all || []).filter(
        (p: any) => !!(p.customer_requested || p.customerRequested || p.isCustomerRequested)
      );
      setCustomerRequests(filtered);
    } catch (e) {
      console.log('loadCustomerRequests error', e);
    } finally {
      setLoadingRequests(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadCustomerRequests();
    }, [loadCustomerRequests])
  );

  const handleOpenScanner = async () => {
    setScanned(false);
    if (!permission?.granted) {
      const { granted } = await requestPermission();
      if (!granted) { Alert.alert('Permission Denied', 'Camera permission required.'); return; }
    }
    setScannerVisible(true);
  };

  const handleBarcodeScanned = ({ data }: { data: string }) => {
    if (scanned) return;
    setScanned(true);
    setScannerVisible(false);
    if (!data) return;
    const trimmed = data.trim();
    setBarcode(trimmed);
    if (!name.trim()) setName(trimmed);
  };

  const addDate = (e: any, date?: Date) => {
    setShowPicker(false);
    if (e?.type === 'dismissed') return;
    if (date) {
      const d = date.toISOString().split('T')[0];
      if (!marketDates.includes(d)) setMarketDates([...marketDates, d]);
    }
  };

  const addExpiryDate = (e: any, date?: Date) => {
    setShowExpiryPicker(false);
    if (e?.type === 'dismissed') return;
    if (date) setExpiry(date.toISOString().split('T')[0]);
  };

  const handleSave = async () => {
    if (saving) return;
    if (!name.trim()) return Alert.alert('Missing Name', 'Enter product name.');
    if (!sellingPrice || Number(sellingPrice) <= 0) return Alert.alert('Missing Price', 'Enter selling price.');
    if (!approvalName.trim()) {
      return Alert.alert('Approval required', 'Type your full name to approve this action.');
    }
    if (unitCost && Number(unitCost) > Number(sellingPrice)) {
      Alert.alert('Check Price', `Unit cost ${currencySymbol}${unitCost} is higher than selling price ${currencySymbol}${sellingPrice}. You will lose money on this item.`);
    }
    setSaving(true);
    try {
      const { user } = await getAuthSession();
      const org_id = user?.org_id;
      if (!org_id) {
        Alert.alert('Login Required', 'Please log in to save customer requests.');
        return;
      }
      const approvedBy = approvalName.trim();
      const finalBarcode = barcode || await generateUniqueBarcode(org_id);
      const res = await Promise.race([
        addProduct({
          name: name.trim(), barcode: finalBarcode, sku: `REQ-${finalBarcode.slice(-4)}`, category: 'Customer Request',
          price: Number(sellingPrice) || 0, cost: Number(unitCost) || 0,
          quantity: Number(qty) || 10, total_stock: Number(qty) || 10, safety_stock: Number(safety) || 10,
          expiry_date: expiry || '',
          org_id, branch: 'Main Warehouse',
          customer_requested: customerRequested, market_dates: marketDates,
          customer_name: customerName.trim() || 'Walk-in Customer', item_size: '',
          branches: [{ branch: 'Main Warehouse', quantity: Number(qty) || 10 }],
          registered_by_name: approvedBy,
          approved_by_name: approvedBy,
        } as any, approvedBy),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Save timed out after 15s. Check internet / Firestore rules.')), 15000)),
      ]) as any;
      if (res && res.success === false) {
        Alert.alert('Save Failed', res.error || 'Failed to save. Check Firestore rules.');
        return;
      }
      Alert.alert('Saved', 'Product + Market Plan saved. Saved items appear in Market List on Dashboard.');
      setMarketDates([]); setName(''); setCustomerName(''); setSellingPrice(''); setUnitCost(''); setQty('10'); setSafety('10'); setExpiry(''); setBarcode(''); setApprovalName('');
      loadCustomerRequests();
    } catch (e: any) {
      Alert.alert('Save failed - check Firestore Rules', e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={styles.container}>
      <View style={styles.topHeader}>
        <Text style={styles.screenTitle}>Requests</Text>
        <View style={styles.topPills}>
          <TouchableOpacity
            onPress={() => setActiveTab('plan')}
            style={[styles.topPill, activeTab === 'plan' && styles.topPillActive]}
          >
            <Text style={[styles.topPillText, activeTab === 'plan' && styles.topPillTextActive]}>
              Market Plan
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setActiveTab('customer')}
            style={[styles.topPill, activeTab === 'customer' && styles.topPillActive]}
          >
            <Text style={[styles.topPillText, activeTab === 'customer' && styles.topPillTextActive]}>
              Customer Requests
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 120 }} keyboardShouldPersistTaps="handled">
        {activeTab === 'plan' ? (
          <>
            <Text style={styles.title}>Market Plan</Text>
            <Text style={styles.sub}>Add item a customer asked for + plan market trip. Saved items appear in Market List on Dashboard.</Text>

            <Text style={styles.label}>PRODUCT NAME * - SCAN OR TYPE</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <TextInput value={name} onChangeText={setName} placeholder="e.g. AptaJunior - type or scan" style={[styles.input, { flex: 1 }]} placeholderTextColor="#8AA99B" />
              <TouchableOpacity onPress={handleOpenScanner} style={styles.scanBtn}>
                <Ionicons name="barcode-outline" size={15} color="#FDF6E9" />
                <Text style={styles.scanBtnText}>Scan</Text>
              </TouchableOpacity>
            </View>
            {barcode ? <Text style={{ color: '#8AA99B', fontSize: 12, marginTop: 6 }}>Barcode: {barcode}</Text> : null}

            <Text style={styles.label}>CUSTOMER NAME</Text>
            <TextInput value={customerName} onChangeText={setCustomerName} placeholder="Walk-in Customer" style={styles.input} placeholderTextColor="#8AA99B" />

            <View style={styles.row}>
              <View style={{ flex: 1 }}>
                <Text style={styles.label}>SELLING PRICE ({currencySymbol}) *</Text>
                <TextInput value={sellingPrice} onChangeText={setSellingPrice} keyboardType="numeric" style={styles.input} placeholder="8000" placeholderTextColor="#8AA99B" />
              </View>
              <View style={{ width: 12 }} />
              <View style={{ flex: 1 }}>
                <Text style={styles.label}>ESTIMATED MARKET UNIT COST ({currencySymbol})</Text>
                <TextInput value={unitCost} onChangeText={setUnitCost} keyboardType="numeric" style={styles.input} placeholder="11000" placeholderTextColor="#8AA99B" />
              </View>
            </View>

            <View style={styles.plannerBox}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Ionicons name="storefront-outline" size={18} color="#FDF6E9" />
                <Text style={styles.plannerTitle}>MARKET PURCHASE PLANNER</Text>
              </View>
              <Text style={styles.plannerSub}>Select dates you want to go to market to buy this for customers</Text>

              <TouchableOpacity onPress={() => setCustomerRequested(!customerRequested)} style={styles.checkRow}>
                <View style={[styles.checkbox, customerRequested && styles.checkedBox]}>
                  {customerRequested && <Ionicons name="checkmark" size={16} color="#fff" />}
                </View>
                <Text style={styles.checkText}>Customer requested this item</Text>
              </TouchableOpacity>

              <TouchableOpacity onPress={() => setShowPicker(true)} style={styles.addDateBtn}>
                <Ionicons name="calendar-outline" size={16} color="#FDF6E9" />
                <Text style={styles.addDateText}>Add Market Date</Text>
              </TouchableOpacity>

              {marketDates.length === 0 ? (
                <Text style={styles.hint}>No dates added yet. Tap above to add.</Text>
              ) : (
                <>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
                    {marketDates.map(d => (
                      <TouchableOpacity key={d} onPress={() => setMarketDates(marketDates.filter(x => x !== d))} style={styles.datePill}>
                        <Text style={styles.datePillText}>{d}</Text>
                        <Ionicons name="close" size={13} color="#fff" />
                      </TouchableOpacity>
                    ))}
                  </View>
                  <Text style={styles.hint}>Tap date pill to remove. You can add multiple dates.</Text>
                </>
              )}
            </View>

            <View style={styles.row}>
              <View style={{ flex: 1 }}>
                <Text style={styles.label}>INITIAL QTY</Text>
                <TextInput value={qty} onChangeText={setQty} keyboardType="numeric" style={styles.input} />
              </View>
              <View style={{ width: 12 }} />
              <View style={{ flex: 1 }}>
                <Text style={styles.label}>SAFETY STOCK</Text>
                <TextInput value={safety} onChangeText={setSafety} keyboardType="numeric" style={styles.input} />
              </View>
            </View>

            <Text style={styles.label}>EXPIRY DATE (optional)</Text>
            <TouchableOpacity onPress={() => setShowExpiryPicker(true)} style={styles.input}>
              <Text style={{ color: expiry ? '#fff' : '#8AA99B' }}>{expiry || 'Tap to pick expiry date'}</Text>
            </TouchableOpacity>
            <Text style={styles.hint}>Leave empty if no expiry. Saved as YYYY-MM-DD so Inventory can detect expiry.</Text>

            <Text style={[styles.label, { color: '#FBBF24' }]}>TYPE YOUR FULL NAME TO APPROVE *</Text>
            <TextInput
              value={approvalName}
              onChangeText={setApprovalName}
              placeholder="e.g. Chukwuebuka Bernie"
              placeholderTextColor="#8AA99B"
              style={[styles.input, { borderColor: '#F59E0B' }]}
              autoCapitalize="words"
            />
            <Text style={styles.hint}>Required to save. Recorded as registered-by and approved-by in history.</Text>

            <TouchableOpacity onPress={handleSave} disabled={saving} style={[styles.saveBtn, saving && { opacity: 0.6 }]}>
              {saving ? <ActivityIndicator color="#0B3B2E" /> : <Text style={styles.saveText}>Save Product + Market Plan</Text>}
            </TouchableOpacity>
          </>
        ) : (
          <>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <View style={{ flex: 1, paddingRight: 8 }}>
                <Text style={styles.title}>Customer Requests ({customerRequests.length})</Text>
                <Text style={styles.sub}>Items customers asked you to stock</Text>
              </View>
              <TouchableOpacity onPress={loadCustomerRequests} style={styles.refreshBtn}>
                <Ionicons name="refresh-outline" size={16} color="#FDF6E9" />
              </TouchableOpacity>
            </View>

            <TouchableOpacity
              onPress={() => setActiveTab('plan')}
              style={[styles.saveBtn, { marginTop: 12, marginBottom: 12, flexDirection: 'row', justifyContent: 'center', gap: 6 }]}
            >
              <Ionicons name="add-circle-outline" size={18} color="#0B3B2E" />
              <Text style={styles.saveText}>+ Add Customer Request</Text>
            </TouchableOpacity>

            {loadingRequests ? (
              <View style={styles.emptyBox}>
                <ActivityIndicator color="#FDF6E9" />
                <Text style={[styles.emptyText, { marginTop: 8 }]}>Loading customer requests...</Text>
              </View>
            ) : customerRequests.length === 0 ? (
              <View style={styles.emptyBox}>
                <Text style={styles.emptyText}>No customer requests yet. Add one in the Market Plan tab.</Text>
                <TouchableOpacity onPress={() => setActiveTab('plan')} style={styles.switchTabBtn}>
                  <Text style={styles.switchTabBtnText}>+ Add in Market Plan</Text>
                </TouchableOpacity>
              </View>
            ) : (
              customerRequests.map((item, idx) => {
                const dates = Array.isArray((item as any).market_dates)
                  ? (item as any).market_dates
                  : (Array.isArray((item as any).marketDates) ? (item as any).marketDates : []);
                return (
                  <View key={item.id || item.sku || idx} style={styles.requestCard}>
                    <Text style={styles.requestTitle}>{item.name || item.sku || 'Item'}</Text>
                    <Text style={styles.requestMeta}>
                      Customer: {(item as any).customer_name || (item as any).customerName || 'Walk-in Customer'}
                    </Text>
                    <Text style={styles.requestMeta}>
                      Price: {currencySymbol}{Number(item.price || 0).toLocaleString('en-GB')} • Qty: {item.total_stock ?? 0}
                    </Text>
                    {dates.length > 0 ? (
                      <Text style={styles.requestDates}>
                        Market Dates: {dates.map((d: string) => String(d).slice(0, 10)).join(', ')}
                      </Text>
                    ) : null}
                  </View>
                );
              })
            )}
          </>
        )}
      </ScrollView>

      {showPicker && <DateTimePicker value={new Date()} mode="date" display="default" onChange={addDate} />}
      {showExpiryPicker && <DateTimePicker value={new Date()} mode="date" display="default" onChange={addExpiryDate} />}

      <Modal visible={scannerVisible} animationType="slide" statusBarTranslucent={true}>
        <View style={{ flex: 1, backgroundColor: 'black' }}>
          <CameraView style={{ flex: 1 }} facing="back" onBarcodeScanned={scanned ? undefined : handleBarcodeScanned} barcodeScannerSettings={{ barcodeTypes: ['ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'code39', 'qr'] }}>
            <View style={{ paddingTop: 60, alignItems: 'center' }}>
              <Text style={{ color: 'white', fontSize: 18, fontWeight: 'bold' }}>Point at Barcode</Text>
              <Text style={{ color: '#CBD5E1', fontSize: 13, marginTop: 6 }}>Or close and type the product name</Text>
            </View>
            <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
              <View style={{ width: 300, height: 200, borderWidth: 2, borderColor: '#FFF', borderRadius: 12 }} />
            </View>
            <View style={{ paddingBottom: 40, alignItems: 'center' }}>
              <TouchableOpacity onPress={() => setScannerVisible(false)} style={{ backgroundColor: 'rgba(255,255,255,0.2)', paddingHorizontal: 30, paddingVertical: 12, borderRadius: 20 }}>
                <Text style={{ color: 'white', fontWeight: '600' }}>Cancel - Type Instead</Text>
              </TouchableOpacity>
            </View>
          </CameraView>
        </View>
      </Modal>
    </View>
  )
}
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F241D' },
  topHeader: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 12, backgroundColor: '#0B3B2E' },
  screenTitle: { color: '#FDF6E9', fontSize: 22, fontWeight: '800', marginBottom: 10 },
  topPills: { flexDirection: 'row', gap: 8 },
  topPill: { flex: 1, backgroundColor: '#1E3A30', paddingVertical: 10, paddingHorizontal: 8, borderRadius: 20, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#2A4A3E' },
  topPillActive: { backgroundColor: '#FDF6E9', borderColor: '#FDF6E9' },
  topPillText: { color: '#8AA99B', fontSize: 13, fontWeight: '700', textAlign: 'center' },
  topPillTextActive: { color: '#0B3B2E' },
  title: { color: '#FDF6E9', fontSize: 24, fontWeight: '800' },
  sub: { color: '#8AA99B', marginBottom: 14, marginTop: 4, fontSize: 13 },
  emptyBox: { backgroundColor: '#1E3A30', padding: 18, borderRadius: 12, borderWidth: 1, borderColor: '#2A4A3E', marginTop: 12, alignItems: 'center' },
  emptyText: { color: '#8AA99B', fontSize: 13, textAlign: 'center', lineHeight: 19 },
  refreshBtn: { backgroundColor: '#1E3A30', padding: 10, borderRadius: 20, borderWidth: 1, borderColor: '#2A4A3E' },
  switchTabBtn: { backgroundColor: '#FDF6E9', paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10, marginTop: 12 },
  switchTabBtnText: { color: '#0B3B2E', fontWeight: '800', fontSize: 13 },
  requestCard: { backgroundColor: '#1E3A30', padding: 14, borderRadius: 12, borderWidth: 1, borderColor: '#2A4A3E', marginTop: 10 },
  requestTitle: { color: '#FDF6E9', fontSize: 16, fontWeight: '800' },
  requestMeta: { color: '#CBD5E1', fontSize: 13, marginTop: 4 },
  requestDates: { color: '#10B981', fontSize: 12, fontWeight: '700', marginTop: 6 },
  label: { color: '#8AA99B', fontSize: 11, marginTop: 14, marginBottom: 6, fontWeight: '700', letterSpacing: 0.5 },
  input: { backgroundColor: '#1E3A30', color: '#fff', padding: 14, borderRadius: 12, borderWidth: 1, borderColor: '#2A4A3E' },
  row: { flexDirection: 'row', marginTop: 4 },
  plannerBox: { borderWidth: 1, borderColor: '#2A4A3E', backgroundColor: '#1E3A30', borderRadius: 16, padding: 16, marginTop: 18 },
  plannerTitle: { color: '#FDF6E9', fontWeight: '800', fontSize: 13, letterSpacing: 0.5 },
  plannerSub: { color: '#8AA99B', fontSize: 12, marginTop: 6, lineHeight: 17 },
  checkRow: { flexDirection: 'row', alignItems: 'center', marginTop: 14, gap: 10 },
  checkbox: { width: 24, height: 24, borderRadius: 6, borderWidth: 1, borderColor: '#8AA99B', alignItems: 'center', justifyContent: 'center' },
  checkedBox: { backgroundColor: '#0B3B2E', borderColor: '#0B3B2E' },
  checkText: { color: '#FDF6E9', fontSize: 14 },
  addDateBtn: { backgroundColor: '#0B3B2E', borderWidth: 1, borderColor: '#2A4A3E', padding: 14, borderRadius: 12, marginTop: 14, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 8 },
  addDateText: { color: '#FDF6E9', fontWeight: '700' },
  hint: { color: '#8AA99B', fontSize: 11, marginTop: 8, lineHeight: 16 },
  datePill: { backgroundColor: '#0B3B2E', paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20, flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: '#2A4A3E' },
  datePillText: { color: '#fff', fontSize: 12, fontWeight: '600' },
  saveBtn: { backgroundColor: '#FDF6E9', padding: 18, borderRadius: 16, marginTop: 24, alignItems: 'center' },
  saveText: { color: '#0B3B2E', fontWeight: '800', fontSize: 16 },
  scanBtn: { backgroundColor: '#1E3A30', paddingVertical: 14, paddingHorizontal: 14, borderRadius: 12, flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: '#2A4A3E' },
  scanBtnText: { color: '#FDF6E9', fontWeight: '700', fontSize: 14 },
});