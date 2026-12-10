// app/lpo-create.tsx - Create LPO
// Buyer = Company Profile (auto). Supplier = typed / picked. Items = Inventory or manual.
// Totals ALWAYS recalculated. Approval name REQUIRED.
import React, { useState, useEffect, useMemo } from 'react';
import { View, Text, TouchableOpacity, ScrollView, StyleSheet, Alert, ActivityIndicator, Modal, TextInput } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { createLpo, calcTotals, makeLpoItem, LpoItem } from '../services/lpoService';
import { getCompanyProfile, CompanyProfile } from '../services/companyService';
import { getAuthSession, getInventory } from '../services/inventoryService';

export default function LpoCreateScreen() {
  const router = useRouter();
  const [orgId, setOrgId] = useState('');
  const [currencySymbol, setCurrencySymbol] = useState('₦');
  const [company, setCompany] = useState<CompanyProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // Supplier
  const [supplierName, setSupplierName] = useState('');
  const [supplierPhone, setSupplierPhone] = useState('');
  const [supplierEmail, setSupplierEmail] = useState('');
  const [supplierAddress, setSupplierAddress] = useState('');
  // Order
  const [items, setItems] = useState<LpoItem[]>([]);
  const [deliveryFee, setDeliveryFee] = useState('0');
  const [discount, setDiscount] = useState('0');
  const [deliveryLocation, setDeliveryLocation] = useState('Main Warehouse');
  const [deliveryDate, setDeliveryDate] = useState('');
  const [paymentTerms, setPaymentTerms] = useState('Payment on delivery');
  const [notes, setNotes] = useState('');
  const [approvalName, setApprovalName] = useState('');
  // Add item form
  const [showAddItem, setShowAddItem] = useState(false);
  const [newName, setNewName] = useState('');
  const [newSize, setNewSize] = useState('');
  const [newQty, setNewQty] = useState('1');
  const [newPrice, setNewPrice] = useState('0');
  // Inventory picker
  const [showInventoryPicker, setShowInventoryPicker] = useState(false);
  const [inventory, setInventory] = useState<any[]>([]);
  const [inventorySearch, setInventorySearch] = useState('');
  const [inventoryLoading, setInventoryLoading] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const session = await getAuthSession();
        const user = session?.user as any;
        const org = user?.org_id || '';
        setOrgId(org);
        if (user?.currency_symbol) setCurrencySymbol(user.currency_symbol);
        if (org) {
          const prof = await getCompanyProfile(org);
          setCompany(prof);
          if (prof.defaultDeliveryLocation) setDeliveryLocation(prof.defaultDeliveryLocation);
          if (prof.defaultPaymentTerms) setPaymentTerms(prof.defaultPaymentTerms);
          // Default delivery date = today + 3 days
          const d = new Date();
          d.setDate(d.getDate() + 3);
          setDeliveryDate(d.toISOString().slice(0, 10));
        }
      } catch (e) {
        console.log('lpo-create load error', e);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const totals = useMemo(() => calcTotals(items, Number(deliveryFee) || 0, Number(discount) || 0), [items, deliveryFee, discount]);

  const openInventoryPicker = async () => {
    setShowInventoryPicker(true);
    setInventoryLoading(true);
    try {
      if (orgId) {
        const all = await getInventory(orgId);
        setInventory(all || []);
      }
    } catch (e) {
      console.log('inventory load error', e);
    } finally {
      setInventoryLoading(false);
    }
  };

  const addManualItem = () => {
    if (!newName.trim()) {
      Alert.alert('Validation', 'Enter item name.');
      return;
    }
    const qty = Number(newQty) || 0;
    const price = Number(newPrice) || 0;
    if (qty <= 0) {
      Alert.alert('Validation', 'Quantity must be above 0.');
      return;
    }
    const item = makeLpoItem({ name: newName, size: newSize, quantity: qty, unitPrice: price });
    setItems((prev) => [...prev, item]);
    setNewName('');
    setNewSize('');
    setNewQty('1');
    setNewPrice('0');
    setShowAddItem(false);
  };

  const addFromInventory = (prod: any) => {
    const item = makeLpoItem({
      productId: String(prod.id || ''),
      name: String(prod.name || ''),
      size: String(prod.item_size || ''),
      sku: String(prod.sku || ''),
      barcode: String(prod.barcode || ''),
      quantity: 1,
      unitPrice: Number(prod.cost || prod.price || 0),
    });
    setItems((prev) => [...prev, item]);
    setShowInventoryPicker(false);
  };

  const removeItem = (id: string) => {
    setItems((prev) => prev.filter((it) => it.id !== id));
  };

  const updateItemQty = (id: string, qtyStr: string) => {
    const qty = Number(qtyStr) || 0;
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, quantity: qty, total: qty * it.unitPrice } : it)));
  };

  const updateItemPrice = (id: string, priceStr: string) => {
    const price = Number(priceStr) || 0;
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, unitPrice: price, total: it.quantity * price } : it)));
  };
    const handleSave = async () => {
    if (!company?.companyName?.trim()) {
      Alert.alert('Company profile first', 'Set Company Profile first in Orders > Company, then create LPO.');
      return;
    }
    if (!supplierName.trim()) {
      Alert.alert('Validation', 'Enter supplier name.');
      return;
    }
    if (items.length === 0) {
      Alert.alert('Validation', 'Add at least one item.');
      return;
    }
    if (!deliveryLocation.trim()) {
      Alert.alert('Validation', 'Enter delivery location.');
      return;
    }
    if (!deliveryDate.trim()) {
      Alert.alert('Validation', 'Enter delivery date (YYYY-MM-DD).');
      return;
    }
    if (!paymentTerms.trim()) {
      Alert.alert('Validation', 'Enter payment terms.');
      return;
    }
    if (!approvalName.trim()) {
      Alert.alert('Approval required', 'Type your full name to approve this LPO.');
      return;
    }
    setSaving(true);
    try {
      const res = await createLpo(
        {
          buyerName: company.companyName,
          buyerAddress: company.address,
          buyerPhone: company.phone,
          buyerEmail: company.email,
          buyerRcNumber: company.rcNumber,
          buyerLogoUri: company.logoUri,
          buyerLetterheadUri: company.letterheadUri,
          supplierName,
          supplierPhone,
          supplierEmail,
          supplierAddress,
          items: items.map((it) => ({ name: it.name, size: it.size, sku: it.sku, barcode: it.barcode, productId: it.productId, quantity: it.quantity, unitPrice: it.unitPrice })),
          deliveryFee: Number(deliveryFee) || 0,
          discount: Number(discount) || 0,
          currencySymbol,
          deliveryLocation,
          deliveryDate,
          paymentTerms,
          notes,
        },
        approvalName,
        orgId
      );
      if (!res.success) {
        Alert.alert('Error', res.error || 'Could not save LPO.');
        setSaving(false);
        return;
      }
      Alert.alert('LPO Created', `${res.lpo?.lpoNumber} created as Draft. Share it from Orders to send to supplier.`, [
        { text: 'OK', onPress: () => router.back() },
      ]);
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'Could not save LPO.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <View style={[styles.container, { justifyContent: 'center', alignItems: 'center' }]}>
        <ActivityIndicator color="#FDF6E9" size="large" />
        <Text style={{ color: '#8AA99B', marginTop: 12 }}>Loading...</Text>
      </View>
    );
  }

  const filteredInventory = inventory.filter((p: any) => String(p.name || '').toLowerCase().includes(inventorySearch.toLowerCase()));

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()}><Ionicons name="arrow-back-outline" size={22} color="#FDF6E9" /></TouchableOpacity>
        <Text style={styles.headerTitle}>New LPO</Text>
        <View style={{ width: 22 }} />
      </View>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 100 }} showsVerticalScrollIndicator={false}>
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Buyer — From Company Profile</Text>
          <Text style={styles.cardText}>{company?.companyName || 'No company set — go to Orders > Company first'}</Text>
          <Text style={styles.cardSub}>{company?.address || ''}</Text>
          <Text style={styles.cardSub}>{company?.phone || ''}{company?.phone && company?.email ? ' • ' : ''}{company?.email || ''}</Text>
        </View>

        <Text style={styles.label}>SUPPLIER NAME *</Text>
        <TextInput style={styles.input} placeholder="e.g. Mama Nkechi Wholesale" placeholderTextColor="#8AA99B" value={supplierName} onChangeText={setSupplierName} autoCapitalize="words" />
        <Text style={styles.label}>SUPPLIER PHONE</Text>
        <TextInput style={styles.input} placeholder="e.g. 0803..." placeholderTextColor="#8AA99B" value={supplierPhone} onChangeText={setSupplierPhone} keyboardType="phone-pad" />
        <Text style={styles.label}>SUPPLIER EMAIL (Optional)</Text>
        <TextInput style={styles.input} placeholder="supplier@email.com" placeholderTextColor="#8AA99B" value={supplierEmail} onChangeText={setSupplierEmail} keyboardType="email-address" autoCapitalize="none" />
        <Text style={styles.label}>SUPPLIER ADDRESS</Text>
        <TextInput style={[styles.input, { minHeight: 50, textAlignVertical: 'top' }]} placeholder="Supplier address" placeholderTextColor="#8AA99B" value={supplierAddress} onChangeText={setSupplierAddress} multiline />

        <View style={styles.sectionRow}>
          <Text style={[styles.label, { flex: 1 }]}>ITEMS ({items.length})</Text>
          <TouchableOpacity onPress={() => setShowAddItem(true)} style={styles.smallBtn}><Text style={styles.smallBtnText}>+ Manual</Text></TouchableOpacity>
          <TouchableOpacity onPress={openInventoryPicker} style={[styles.smallBtn, { backgroundColor: '#1E3A30', borderWidth: 1, borderColor: '#2A4A3E' }]}><Text style={[styles.smallBtnText, { color: '#FDF6E9' }]}>Pick from Stock</Text></TouchableOpacity>
        </View>

        {items.length === 0 ? (
          <View style={styles.emptyItems}>
            <Text style={styles.emptyText}>No items yet. Tap + Manual or Pick from Stock.</Text>
          </View>
        ) : (
          items.map((it) => (
            <View key={it.id} style={styles.itemCard}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={styles.itemName} numberOfLines={1}>{it.name}{it.size ? ` (${it.size})` : ''}</Text>
                <TouchableOpacity onPress={() => removeItem(it.id)}><Ionicons name="trash-outline" size={18} color="#EF4444" /></TouchableOpacity>
              </View>
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.miniLabel}>QTY</Text>
                  <TextInput style={styles.input} keyboardType="numeric" value={String(it.quantity)} onChangeText={(t) => updateItemQty(it.id, t)} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.miniLabel}>UNIT PRICE</Text>
                  <TextInput style={styles.input} keyboardType="numeric" value={String(it.unitPrice)} onChangeText={(t) => updateItemPrice(it.id, t)} />
                </View>
                <View style={{ flex: 1, justifyContent: 'flex-end' }}>
                  <Text style={styles.miniLabel}>TOTAL</Text>
                  <Text style={styles.itemTotal}>{currencySymbol}{it.total.toLocaleString('en-GB')}</Text>
                </View>
              </View>
            </View>
          ))
        )}

        <Text style={styles.label}>DELIVERY FEE</Text>
        <TextInput style={styles.input} keyboardType="numeric" value={deliveryFee} onChangeText={setDeliveryFee} placeholder="0" placeholderTextColor="#8AA99B" />
        <Text style={styles.label}>DISCOUNT</Text>
        <TextInput style={styles.input} keyboardType="numeric" value={discount} onChangeText={setDiscount} placeholder="0" placeholderTextColor="#8AA99B" />
        <Text style={styles.label}>DELIVERY LOCATION *</Text>
        <TextInput style={styles.input} value={deliveryLocation} onChangeText={setDeliveryLocation} placeholder="Main Warehouse" placeholderTextColor="#8AA99B" />
        <Text style={styles.label}>DELIVERY DATE (YYYY-MM-DD) *</Text>
        <TextInput style={styles.input} value={deliveryDate} onChangeText={setDeliveryDate} placeholder="2026-12-15" placeholderTextColor="#8AA99B" />
        <Text style={styles.label}>PAYMENT TERMS *</Text>
        <TextInput style={styles.input} value={paymentTerms} onChangeText={setPaymentTerms} placeholder="Payment on delivery" placeholderTextColor="#8AA99B" />
        <Text style={styles.label}>NOTES (Optional)</Text>
        <TextInput style={[styles.input, { minHeight: 60, textAlignVertical: 'top' }]} value={notes} onChangeText={setNotes} placeholder="e.g. Deliver before 12pm, call on arrival" placeholderTextColor="#8AA99B" multiline />

        <View style={styles.totalsCard}>
          <View style={styles.totalRow}><Text style={styles.totalLabel}>Subtotal</Text><Text style={styles.totalValue}>{currencySymbol}{totals.subtotal.toLocaleString('en-GB')}</Text></View>
          <View style={styles.totalRow}><Text style={styles.totalLabel}>Delivery Fee</Text><Text style={styles.totalValue}>{currencySymbol}{(Number(deliveryFee) || 0).toLocaleString('en-GB')}</Text></View>
          <View style={styles.totalRow}><Text style={styles.totalLabel}>Discount</Text><Text style={styles.totalValue}>-{currencySymbol}{(Number(discount) || 0).toLocaleString('en-GB')}</Text></View>
          <View style={[styles.totalRow, { borderTopWidth: 1, borderTopColor: '#2A4A3E', paddingTop: 8, marginTop: 6 }]}>
            <Text style={[styles.totalLabel, { color: '#FDF6E9', fontWeight: '800' }]}>Grand Total</Text>
            <Text style={[styles.totalValue, { color: '#FDF6E9', fontSize: 17 }]}>{currencySymbol}{totals.grandTotal.toLocaleString('en-GB')}</Text>
          </View>
        </View>

        <Text style={[styles.label, { color: '#FBBF24' }]}>TYPE YOUR FULL NAME TO APPROVE *</Text>
        <TextInput style={[styles.input, { borderColor: '#F59E0B' }]} placeholder="e.g. Chukwuebuka Bernie" placeholderTextColor="#8AA99B" value={approvalName} onChangeText={setApprovalName} autoCapitalize="words" />
        <Text style={styles.hint}>This name will be recorded as created-by + approved-by in LPO history.</Text>

        <TouchableOpacity onPress={handleSave} disabled={saving} style={[styles.saveBtn, { backgroundColor: approvalName.trim() ? '#FDF6E9' : '#334155' }]}>
          {saving ? <ActivityIndicator color="#0B3B2E" /> : <Text style={styles.saveText}>Create LPO as Draft</Text>}
        </TouchableOpacity>
      </ScrollView>
            <Modal visible={showAddItem} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modal}>
            <Text style={{ color: '#FDF6E9', fontSize: 17, fontWeight: '800' }}>Add Item Manually</Text>
            <Text style={styles.label}>ITEM NAME *</Text>
            <TextInput style={styles.input} placeholder="e.g. Mamudia HERO 100ml" placeholderTextColor="#8AA99B" value={newName} onChangeText={setNewName} autoCapitalize="words" />
            <Text style={styles.label}>SIZE (Optional)</Text>
            <TextInput style={styles.input} placeholder="e.g. 100ml" placeholderTextColor="#8AA99B" value={newSize} onChangeText={setNewSize} />
            <Text style={styles.label}>QUANTITY *</Text>
            <TextInput style={styles.input} keyboardType="numeric" value={newQty} onChangeText={setNewQty} />
            <Text style={styles.label}>UNIT PRICE *</Text>
            <TextInput style={styles.input} keyboardType="numeric" value={newPrice} onChangeText={setNewPrice} />
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 20 }}>
              <TouchableOpacity onPress={() => setShowAddItem(false)} style={[styles.primaryBtn, { flex: 1, backgroundColor: '#1E3A30' }]}><Text style={styles.primaryText}>Cancel</Text></TouchableOpacity>
              <TouchableOpacity onPress={addManualItem} style={[styles.primaryBtn, { flex: 1, backgroundColor: '#FDF6E9' }]}><Text style={[styles.primaryText, { color: '#0B3B2E' }]}>Add Item</Text></TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={showInventoryPicker} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={[styles.modal, { maxHeight: '92%' }]}>
            <Text style={{ color: '#FDF6E9', fontSize: 17, fontWeight: '800' }}>Pick from Stock</Text>
            <TextInput style={[styles.input, { marginTop: 12 }]} placeholder="Search product..." placeholderTextColor="#8AA99B" value={inventorySearch} onChangeText={setInventorySearch} />
            {inventoryLoading ? <ActivityIndicator color="#FDF6E9" style={{ marginTop: 20 }} /> : (
              <ScrollView style={{ marginTop: 12, maxHeight: 420 }}>
                {filteredInventory.length === 0 ? <Text style={{ color: '#8AA99B', marginTop: 12 }}>No products found.</Text> : filteredInventory.map((p: any) => (
                  <TouchableOpacity key={String(p.id || p.name)} onPress={() => addFromInventory(p)} style={styles.pickRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: '#FDF6E9', fontWeight: '700' }}>{p.name}{p.item_size ? ` (${p.item_size})` : ''}</Text>
                      <Text style={{ color: '#8AA99B', fontSize: 12, marginTop: 2 }}>Stock: {p.total_stock ?? '-'} • Cost: {currencySymbol}{p.cost ?? 0} • Price: {currencySymbol}{p.price ?? 0}</Text>
                    </View>
                    <Ionicons name="add-circle-outline" size={22} color="#FDF6E9" />
                  </TouchableOpacity>
                ))}
              </ScrollView>
            )}
            <TouchableOpacity onPress={() => setShowInventoryPicker(false)} style={[styles.primaryBtn, { backgroundColor: '#1E3A30', marginTop: 14 }]}><Text style={styles.primaryText}>Close</Text></TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F241D' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12, backgroundColor: '#0B3B2E' },
  headerTitle: { color: '#FDF6E9', fontSize: 17, fontWeight: '800' },
  card: { backgroundColor: '#1E3A30', padding: 14, borderRadius: 12, borderWidth: 1, borderColor: '#2A4A3E', marginBottom: 6 },
  cardTitle: { color: '#8AA99B', fontSize: 11, fontWeight: '700', letterSpacing: 0.5 },
  cardText: { color: '#FDF6E9', fontSize: 15, fontWeight: '800', marginTop: 6 },
  cardSub: { color: '#8AA99B', fontSize: 12, marginTop: 2 },
  label: { color: '#8AA99B', fontSize: 11, fontWeight: '700', letterSpacing: 0.5, marginTop: 14, marginBottom: 6 },
  miniLabel: { color: '#8AA99B', fontSize: 10, fontWeight: '700', marginBottom: 4 },
  input: { backgroundColor: '#1E3A30', color: '#FFFFFF', paddingHorizontal: 14, paddingVertical: 12, borderRadius: 10, borderWidth: 1, borderColor: '#2A4A3E', fontSize: 15 },
  sectionRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 },
  smallBtn: { backgroundColor: '#FDF6E9', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20 },
  smallBtnText: { color: '#0B3B2E', fontSize: 12, fontWeight: '800' },
  emptyItems: { backgroundColor: '#1E3A30', padding: 14, borderRadius: 10, borderWidth: 1, borderColor: '#2A4A3E', marginTop: 8 },
  emptyText: { color: '#8AA99B', fontSize: 13 },
  itemCard: { backgroundColor: '#1E3A30', padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#2A4A3E', marginTop: 8 },
  itemName: { color: '#FDF6E9', fontWeight: '700', fontSize: 14, flex: 1 },
  itemTotal: { color: '#FDF6E9', fontWeight: '800', fontSize: 14, paddingVertical: 12 },
  totalsCard: { backgroundColor: '#1E3A30', padding: 14, borderRadius: 12, borderWidth: 1, borderColor: '#2A4A3E', marginTop: 16 },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 },
  totalLabel: { color: '#8AA99B', fontSize: 13 },
  totalValue: { color: '#FDF6E9', fontSize: 14, fontWeight: '700' },
  hint: { color: '#8AA99B', fontSize: 11, marginTop: 6 },
  saveBtn: { paddingVertical: 15, borderRadius: 12, alignItems: 'center', marginTop: 20 },
  saveText: { color: '#0B3B2E', fontWeight: '800', fontSize: 15 },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.8)', justifyContent: 'flex-end' },
  modal: { backgroundColor: '#0B3B2E', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 40, maxHeight: '92%' },
  primaryBtn: { paddingVertical: 14, borderRadius: 12, alignItems: 'center' },
  primaryText: { color: '#fff', fontWeight: '700' },
  pickRow: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#1E3A30', padding: 12, borderRadius: 10, marginBottom: 8, borderWidth: 1, borderColor: '#2A4A3E' },
});