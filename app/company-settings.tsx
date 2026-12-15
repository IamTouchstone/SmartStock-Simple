import React, { useState, useEffect } from 'react';
import { View, Text, TextInput, TouchableOpacity, ScrollView, StyleSheet, Modal, FlatList, Alert, ActivityIndicator } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { getAuthSession, getCompanySettings, saveCompanySettings } from '../services/inventoryService';

type Currency = { code: string; name: string; symbol: string; country: string };

export const WORLD_CURRENCIES: Currency[] = [
  { code: 'NGN', name: 'Nigerian Naira', symbol: '₦', country: 'Nigeria' },
  { code: 'USD', name: 'US Dollar', symbol: '$', country: 'United States' },
  { code: 'EUR', name: 'Euro', symbol: '€', country: 'Europe' },
  { code: 'GBP', name: 'British Pound', symbol: '£', country: 'United Kingdom' },
  { code: 'KES', name: 'Kenyan Shilling', symbol: 'KSh', country: 'Kenya' },
  { code: 'GHS', name: 'Ghana Cedi', symbol: 'GH₵', country: 'Ghana' },
  { code: 'ZAR', name: 'South African Rand', symbol: 'R', country: 'South Africa' },
  { code: 'INR', name: 'Indian Rupee', symbol: '₹', country: 'India' },
  { code: 'AED', name: 'UAE Dirham', symbol: 'د.إ', country: 'UAE' },
  { code: 'SAR', name: 'Saudi Riyal', symbol: '﷼', country: 'Saudi Arabia' },
  { code: 'CAD', name: 'Canadian Dollar', symbol: 'CA$', country: 'Canada' },
  { code: 'AUD', name: 'Australian Dollar', symbol: 'A$', country: 'Australia' },
  { code: 'JPY', name: 'Japanese Yen', symbol: '¥', country: 'Japan' },
  { code: 'CNY', name: 'Chinese Yuan', symbol: '¥', country: 'China' },
  { code: 'BRL', name: 'Brazilian Real', symbol: 'R$', country: 'Brazil' },
  { code: 'UGX', name: 'Ugandan Shilling', symbol: 'USh', country: 'Uganda' },
  { code: 'TZS', name: 'Tanzanian Shilling', symbol: 'TSh', country: 'Tanzania' },
  { code: 'XOF', name: 'West African CFA', symbol: 'CFA', country: 'West Africa' },
  { code: 'XAF', name: 'Central African CFA', symbol: 'FCFA', country: 'Central Africa' },
  { code: 'EGP', name: 'Egyptian Pound', symbol: 'E£', country: 'Egypt' },
  { code: 'MAD', name: 'Moroccan Dirham', symbol: 'DH', country: 'Morocco' },
  { code: 'ETB', name: 'Ethiopian Birr', symbol: 'Br', country: 'Ethiopia' },
  { code: 'RWF', name: 'Rwandan Franc', symbol: 'RF', country: 'Rwanda' },
  { code: 'ZMW', name: 'Zambian Kwacha', symbol: 'ZK', country: 'Zambia' },
  { code: 'BWP', name: 'Botswana Pula', symbol: 'P', country: 'Botswana' },
  { code: 'NAD', name: 'Namibian Dollar', symbol: 'N$', country: 'Namibia' },
  { code: 'CHF', name: 'Swiss Franc', symbol: 'CHF', country: 'Switzerland' },
  { code: 'SEK', name: 'Swedish Krona', symbol: 'kr', country: 'Sweden' },
  { code: 'NOK', name: 'Norwegian Krone', symbol: 'kr', country: 'Norway' },
  { code: 'DKK', name: 'Danish Krone', symbol: 'kr', country: 'Denmark' },
  { code: 'SGD', name: 'Singapore Dollar', symbol: 'S$', country: 'Singapore' },
  { code: 'MYR', name: 'Malaysian Ringgit', symbol: 'RM', country: 'Malaysia' },
  { code: 'PKR', name: 'Pakistani Rupee', symbol: '₨', country: 'Pakistan' },
  { code: 'BDT', name: 'Bangladeshi Taka', symbol: '৳', country: 'Bangladesh' },
  { code: 'PHP', name: 'Philippine Peso', symbol: '₱', country: 'Philippines' },
  { code: 'IDR', name: 'Indonesian Rupiah', symbol: 'Rp', country: 'Indonesia' },
  { code: 'THB', name: 'Thai Baht', symbol: '฿', country: 'Thailand' },
  { code: 'KRW', name: 'South Korean Won', symbol: '₩', country: 'South Korea' },
  { code: 'MXN', name: 'Mexican Peso', symbol: 'MX$', country: 'Mexico' },
];

export default function CompanySettingsScreen() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [orgId, setOrgId] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [tagline, setTagline] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [country, setCountry] = useState('Nigeria');
  const [currency, setCurrency] = useState<Currency>(WORLD_CURRENCIES[0]);
  const [showCurrency, setShowCurrency] = useState(false);
  const [currencySearch, setCurrencySearch] = useState('');
  const [receiptFooter, setReceiptFooter] = useState('Thank you for shopping with us!');
  const [lpoTerms, setLpoTerms] = useState('Payment on delivery. Goods must match LPO.');

  useEffect(() => {
    (async () => {
      const { user } = await getAuthSession();
      if (user) {
        setOrgId(user.org_id || '');
        setCompanyName(user.org_name || user.name || '');
        setEmail(user.email || '');
        setPhone(user.phone || '');
        if (user.currency) {
          const found = WORLD_CURRENCIES.find(c => c.code === user.currency);
          if (found) setCurrency(found);
        }
        if (user.currency_symbol) setCurrency(prev => ({ ...prev, symbol: user.currency_symbol }));
        if (user.org_id) {
          const saved = await getCompanySettings(user.org_id);
          if (saved) {
            if (saved.companyName) setCompanyName(saved.companyName);
            if (saved.tagline) setTagline(saved.tagline);
            if (saved.phone) setPhone(saved.phone);
            if (saved.email) setEmail(saved.email);
            if (saved.address) setAddress(saved.address);
            if (saved.city) setCity(saved.city);
            if (saved.country) setCountry(saved.country);
            if (saved.receiptFooter) setReceiptFooter(saved.receiptFooter);
            if (saved.lpoTerms) setLpoTerms(saved.lpoTerms);
            if (saved.currency) {
              const foundSaved = WORLD_CURRENCIES.find(c => c.code === saved.currency);
              if (foundSaved) setCurrency(foundSaved);
            }
          }
        }
      }
      setLoading(false);
    })();
  }, []);

  const filtered = WORLD_CURRENCIES.filter(c =>
    `${c.code} ${c.name} ${c.country}`.toLowerCase().includes(currencySearch.toLowerCase())
  );

  const preview = `${currency.symbol}1,250,000.00`;

  const onSave = async () => {
    if (!companyName.trim()) { Alert.alert('Required', 'Enter your company name'); return; }
    setSaving(true);
    try {
      const res = await saveCompanySettings({
        org_id: orgId,
        companyName: companyName.trim(),
        tagline,
        phone,
        email,
        address,
        city,
        country,
        currency: currency.code,
        currency_symbol: currency.symbol,
        receiptFooter,
        lpoTerms,
      });
      if (!res.success) {
        Alert.alert('Save failed', res.error || 'Could not save company settings.');
        return;
      }
      Alert.alert('Saved', `Company saved. Currency: ${currency.code} (${currency.symbol})`);
      router.back();
    } catch (e: any) {
      Alert.alert('Save failed', e?.message || 'Try again');
    } finally { setSaving(false); }
  };

  if (loading) return <View style={s.center}><ActivityIndicator size="large" color="#FDF6E9" /></View>;

  return (
    <View style={s.container}>
      <View style={s.header}>
        <TouchableOpacity onPress={() => router.back()}><Ionicons name="arrow-back" size={24} color="#FDF6E9" /></TouchableOpacity>
        <Text style={s.headerTitle}>Company Settings</Text>
        <View style={{ width: 24 }} />
      </View>

      <ScrollView contentContainerStyle={s.content}>
        <Text style={s.section}>COMPANY IDENTITY</Text>
        <Text style={s.label}>Company Name *</Text>
        <TextInput style={s.input} value={companyName} onChangeText={setCompanyName} placeholder="e.g. Touchstone Supermarket" placeholderTextColor="#8AA99B" />
        <Text style={s.label}>Tagline</Text>
        <TextInput style={s.input} value={tagline} onChangeText={setTagline} placeholder="e.g. Quality you can trust" placeholderTextColor="#8AA99B" />
        <Text style={s.label}>Phone / WhatsApp</Text>
        <TextInput style={s.input} value={phone} onChangeText={setPhone} keyboardType="phone-pad" placeholder="+234..." placeholderTextColor="#8AA99B" />
        <Text style={s.label}>Email</Text>
        <TextInput style={s.input} value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" placeholder="info@company.com" placeholderTextColor="#8AA99B" />
        <Text style={s.label}>Address</Text>
        <TextInput style={s.input} value={address} onChangeText={setAddress} placeholder="Street address" placeholderTextColor="#8AA99B" />
        <View style={s.row}>
          <View style={{ flex: 1 }}><Text style={s.label}>City</Text><TextInput style={s.input} value={city} onChangeText={setCity} placeholder="Lagos" placeholderTextColor="#8AA99B" /></View>
          <View style={{ flex: 1 }}><Text style={s.label}>Country</Text><TextInput style={s.input} value={country} onChangeText={setCountry} placeholder="Nigeria" placeholderTextColor="#8AA99B" /></View>
        </View>

        <Text style={s.section}>CURRENCY — WORKS WORLDWIDE</Text>
        <TouchableOpacity style={s.currencyBtn} onPress={() => setShowCurrency(true)}>
          <View><Text style={s.currencyCode}>{currency.code} — {currency.symbol}</Text><Text style={s.currencyName}>{currency.name} • {currency.country}</Text></View>
          <Ionicons name="chevron-down" size={20} color="#FDF6E9" />
        </TouchableOpacity>
        <View style={s.previewBox}>
          <Text style={s.previewLabel}>PREVIEW IN YOUR STORE</Text>
          <Text style={s.previewValue}>{preview}</Text>
          <Text style={s.previewSub}>Prices, POS, LPOs and reports will use {currency.code}</Text>
        </View>

        <Text style={s.section}>RECEIPTS & LPO</Text>
        <Text style={s.label}>Receipt Footer</Text>
        <TextInput style={[s.input, { height: 60 }]} multiline value={receiptFooter} onChangeText={setReceiptFooter} />
        <Text style={s.label}>LPO Terms</Text>
        <TextInput style={[s.input, { height: 60 }]} multiline value={lpoTerms} onChangeText={setLpoTerms} />

        <TouchableOpacity style={s.saveBtn} onPress={onSave} disabled={saving}>
          <Text style={s.saveText}>{saving ? 'Saving...' : 'Save Company Settings'}</Text>
        </TouchableOpacity>
        <Text style={s.note}>Currency applies to all branches and all staff in this company.</Text>
      </ScrollView>

      <Modal visible={showCurrency} animationType="slide">
        <View style={s.modal}>
          <View style={s.modalHeader}>
            <Text style={s.modalTitle}>Choose Currency</Text>
            <TouchableOpacity onPress={() => setShowCurrency(false)}><Ionicons name="close" size={24} color="#FDF6E9" /></TouchableOpacity>
          </View>
          <TextInput style={s.search} value={currencySearch} onChangeText={setCurrencySearch} placeholder="Search currency, country, code..." placeholderTextColor="#8AA99B" autoFocus />
          <FlatList data={filtered} keyExtractor={i => i.code} renderItem={({ item }) => (
            <TouchableOpacity style={s.currencyRow} onPress={() => { setCurrency(item); setShowCurrency(false); setCurrencySearch(''); }}>
              <Text style={s.currencySymbol}>{item.symbol}</Text>
              <View style={{ flex: 1 }}><Text style={s.currencyRowName}>{item.code} — {item.name}</Text><Text style={s.currencyRowCountry}>{item.country}</Text></View>
              {item.code === currency.code && <Ionicons name="checkmark-circle" size={22} color="#34D399" />}
            </TouchableOpacity>
          )} />
        </View>
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F241D' },
  center: { flex: 1, backgroundColor: '#0F241D', justifyContent: 'center', alignItems: 'center' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingTop: 54, paddingBottom: 14, backgroundColor: '#0B3B2E' },
  headerTitle: { color: '#FDF6E9', fontSize: 18, fontWeight: '800' },
  content: { padding: 20, paddingBottom: 40 },
  section: { color: '#8AA99B', fontSize: 11, fontWeight: '800', letterSpacing: 1, marginTop: 8, marginBottom: 12 },
  label: { color: '#FDF6E9', fontSize: 13, fontWeight: '700', marginBottom: 6, marginTop: 10 },
  input: { backgroundColor: '#1E3A30', borderWidth: 1, borderColor: '#2A4A3E', borderRadius: 12, padding: 14, color: '#FDF6E9', fontSize: 14 },
  row: { flexDirection: 'row', gap: 12 },
  currencyBtn: { backgroundColor: '#1E3A30', borderWidth: 1, borderColor: '#2A4A3E', borderRadius: 12, padding: 16, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  currencyCode: { color: '#FDF6E9', fontSize: 16, fontWeight: '800' },
  currencyName: { color: '#8AA99B', fontSize: 12, marginTop: 2 },
  previewBox: { backgroundColor: '#0B3B2E', borderWidth: 1, borderColor: '#2A4A3E', borderRadius: 12, padding: 16, marginTop: 12 },
  previewLabel: { color: '#8AA99B', fontSize: 10, fontWeight: '800', letterSpacing: 1 },
  previewValue: { color: '#FDF6E9', fontSize: 26, fontWeight: '800', marginTop: 6 },
  previewSub: { color: '#8AA99B', fontSize: 12, marginTop: 4 },
  saveBtn: { backgroundColor: '#FDF6E9', borderRadius: 12, paddingVertical: 16, alignItems: 'center', marginTop: 20 },
  saveText: { color: '#0B3B2E', fontSize: 15, fontWeight: '800' },
  note: { color: '#8AA99B', fontSize: 12, textAlign: 'center', marginTop: 10, lineHeight: 17 },
  modal: { flex: 1, backgroundColor: '#0F241D', paddingTop: 54, paddingHorizontal: 16 },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  modalTitle: { color: '#FDF6E9', fontSize: 18, fontWeight: '800' },
  search: { backgroundColor: '#1E3A30', borderWidth: 1, borderColor: '#2A4A3E', borderRadius: 12, padding: 14, color: '#FDF6E9', marginBottom: 12 },
  currencyRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: '#1E293B' },
  currencySymbol: { width: 44, textAlign: 'center', color: '#FDF6E9', fontSize: 18, fontWeight: '800' },
  currencyRowName: { color: '#FDF6E9', fontSize: 14, fontWeight: '700' },
  currencyRowCountry: { color: '#8AA99B', fontSize: 12 },
});