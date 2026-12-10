// app/(tabs)/orders.tsx - Orders home for LPOs
// Clean: LPOs + Company only. Market Planner / Customer Requests stay in Market tab for now.
// File 3 = Create LPO, File 4 = LPO Detail. Buttons for those show a message until File 3/4 land.
import React, { useState, useCallback } from 'react';
import { View, Text, TouchableOpacity, ScrollView, StyleSheet, Alert, ActivityIndicator, Modal, TextInput, Image, Share, RefreshControl } from 'react-native';
import { useRouter, useFocusEffect } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { Ionicons } from '@expo/vector-icons';
import { getLpos, getLpoCounts, filterLposByStatus, buildShareLink, buildShareText, Lpo, LpoStatus, LPO_SHARE_BASE_URL } from '../../services/lpoService';
import { getCompanyProfile, saveCompanyProfile, CompanyProfile, emptyCompanyProfile } from '../../services/companyService';
import { getAuthSession } from '../../services/inventoryService';

type TopTab = 'LPOs' | 'Company';
type StatusFilter = LpoStatus | 'All';

const STATUS_COLORS: Record<LpoStatus, string> = {
  Draft: '#8AA99B',
  Sent: '#38BDF8',
  Accepted: '#F59E0B',
  Declined: '#EF4444',
  Delivered: '#10B981',
  Invoiced: '#A78BFA',
  Paid: '#FDF6E9',
};

export default function OrdersScreen() {
  const router = useRouter();
  const [topTab, setTopTab] = useState<TopTab>('LPOs');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('All');
  const [lpos, setLpos] = useState<Lpo[]>([]);
  const [orgId, setOrgId] = useState('');
  const [currencySymbol, setCurrencySymbol] = useState('₦');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [company, setCompany] = useState<CompanyProfile | null>(null);
  const [showCompanyModal, setShowCompanyModal] = useState(false);
  const [companySaving, setCompanySaving] = useState(false);
  const [companyApprovalName, setCompanyApprovalName] = useState('');
  // Company edit fields - local state, never auto-filled from approval
  const [editCompanyName, setEditCompanyName] = useState('');
  const [editAddress, setEditAddress] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editRc, setEditRc] = useState('');
  const [editPaymentTerms, setEditPaymentTerms] = useState('Payment on delivery');
  const [editDeliveryLocation, setEditDeliveryLocation] = useState('Main Warehouse');
  const [editLogoUri, setEditLogoUri] = useState<string | null>(null);
  const [editLetterheadUri, setEditLetterheadUri] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const { user } = await getAuthSession();
      const org = user?.org_id || '';
      setOrgId(org);
      if (user?.currency_symbol) setCurrencySymbol(user.currency_symbol);
      if (org) {
        const [list, prof] = await Promise.all([getLpos(org), getCompanyProfile(org)]);
        setLpos(list);
        setCompany(prof);
      }
    } catch (e) {
      console.log('orders load error', e);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      setLoading(true);
      loadAll();
    }, [loadAll])
  );

  const onRefresh = () => {
    setRefreshing(true);
    loadAll();
  };

  const counts = getLpoCounts(lpos);
  const filtered = filterLposByStatus(lpos, statusFilter);

  const openCompanyEditor = () => {
    const c = company || emptyCompanyProfile(orgId);
    setEditCompanyName(c.companyName);
    setEditAddress(c.address);
    setEditPhone(c.phone);
    setEditEmail(c.email);
    setEditRc(c.rcNumber);
    setEditPaymentTerms(c.defaultPaymentTerms || 'Payment on delivery');
    setEditDeliveryLocation(c.defaultDeliveryLocation || 'Main Warehouse');
    setEditLogoUri(c.logoUri);
    setEditLetterheadUri(c.letterheadUri);
    setCompanyApprovalName('');
    setShowCompanyModal(true);
  };

  const pickImage = async (kind: 'logo' | 'letterhead') => {
    const result = await ImagePicker.launchImageLibraryAsync({ quality: 0.7, allowsEditing: kind === 'logo', aspect: kind === 'logo' ? [1, 1] : [16, 9] });
    if (result.canceled) return;
    const uri = result.assets[0].uri;
    if (kind === 'logo') setEditLogoUri(uri);
    else setEditLetterheadUri(uri);
  };

  const handleSaveCompany = async () => {
    if (!companyApprovalName.trim()) {
      Alert.alert('Approval required', 'Type your full name to approve this action.');
      return;
    }
    if (!editCompanyName.trim()) {
      Alert.alert('Validation', 'Enter company name.');
      return;
    }
    setCompanySaving(true);
    try {
      const base = company || emptyCompanyProfile(orgId);
      const res = await saveCompanyProfile(
        {
          ...base,
          orgId,
          companyName: editCompanyName,
          address: editAddress,
          phone: editPhone,
          email: editEmail,
          rcNumber: editRc,
          defaultPaymentTerms: editPaymentTerms,
          defaultDeliveryLocation: editDeliveryLocation,
          logoUri: editLogoUri,
          letterheadUri: editLetterheadUri,
        },
        companyApprovalName
      );
      if (!res.success) {
        Alert.alert('Error', res.error || 'Could not save company profile.');
        return;
      }
      setCompany(res.profile || null);
      setCompanyApprovalName('');
      setShowCompanyModal(false);
      Alert.alert('Saved', 'Company profile saved. It will appear on every LPO PDF.');
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'Could not save.');
    } finally {
      setCompanySaving(false);
    }
  };

  const handleShareLpo = async (lpo: Lpo) => {
    try {
      await Share.share({ message: buildShareText(lpo), url: buildShareLink(lpo), title: `LPO ${lpo.lpoNumber}` });
    } catch {}
  };
  const handleOpenLpo = (lpo: Lpo) => {
    Alert.alert(
      `LPO ${lpo.lpoNumber}`,
      `${lpo.supplierName}\n${currencySymbol}${lpo.grandTotal.toLocaleString('en-GB')} • ${lpo.status}\nDelivery: ${lpo.deliveryDate || '-'}\n\nFile 4 (LPO Detail) is next - it will open the full view with Accept / Delivered / Paid here.`,
      [
        { text: 'Share Link', onPress: () => handleShareLpo(lpo) },
        { text: 'Close', style: 'cancel' },
      ]
    );
  };

  const handleNewLpo = () => {
    if (!company?.companyName?.trim()) {
      Alert.alert('Company profile first', 'Set up your Company Profile first - name, address, logo - so it appears on the LPO. Tap Company tab, then Edit Company.', [
        { text: 'Go to Company', onPress: () => setTopTab('Company') },
        { text: 'Cancel', style: 'cancel' },
      ]);
      return;
    }
    Alert.alert('File 3 is next', 'Create LPO screen is File 3. Say "File 3" and I will give it to you - it will use this Company Profile automatically.');
  };
    if (loading) {
    return (
      <View style={[styles.container, { justifyContent: 'center', alignItems: 'center' }]}>
        <ActivityIndicator color="#FDF6E9" size="large" />
        <Text style={{ color: '#8AA99B', marginTop: 12 }}>Loading LPOs...</Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.title}>Orders</Text>
        <Text style={styles.subtitle}>LPOs • Company letterhead & logo</Text>
      </View>

      <View style={styles.topPills}>
        {(['LPOs', 'Company'] as TopTab[]).map((t) => (
          <TouchableOpacity key={t} onPress={() => setTopTab(t)} style={[styles.topPill, topTab === t && styles.topPillActive]}>
            <Text style={[styles.topPillText, topTab === t && styles.topPillTextActive]}>{t === 'LPOs' ? `LPOs (${lpos.length})` : 'Company'}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {topTab === 'LPOs' ? (
        <>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
            {(['All', 'Draft', 'Sent', 'Accepted', 'Delivered', 'Invoiced', 'Paid', 'Declined'] as StatusFilter[]).map((s) => (
              <TouchableOpacity key={s} onPress={() => setStatusFilter(s)} style={[styles.filterPill, statusFilter === s && styles.filterPillActive]}>
                <Text style={[styles.filterText, statusFilter === s && styles.filterTextActive]}>{s} ({counts[s] || 0})</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          <ScrollView
            contentContainerStyle={styles.listContent}
            showsVerticalScrollIndicator={false}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#FDF6E9" />}
          >
            <TouchableOpacity onPress={handleNewLpo} style={styles.newBtn}>
              <Ionicons name="add-outline" size={20} color="#0B3B2E" />
              <Text style={styles.newBtnText}>+ New LPO</Text>
            </TouchableOpacity>

            {filtered.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyTitle}>No LPOs yet</Text>
                <Text style={styles.emptyText}>
                  {statusFilter === 'All'
                    ? 'Create your first LPO to order from a supplier. Buyer + supplier can track it on the same link.'
                    : `No LPOs with status ${statusFilter}.`}
                </Text>
                <Text style={styles.emptyHint}>Tip: Set Company Profile first, so your letterhead + logo appear on the PDF.</Text>
              </View>
            ) : (
              filtered.map((lpo) => (
                <TouchableOpacity key={lpo.id} onPress={() => handleOpenLpo(lpo)} style={styles.lpoCard}>
                  <View style={styles.lpoTopRow}>
                    <Text style={styles.lpoNumber}>{lpo.lpoNumber}</Text>
                    <View style={[styles.statusBadge, { backgroundColor: STATUS_COLORS[lpo.status] || '#8AA99B' }]}>
                      <Text style={[styles.statusText, { color: lpo.status === 'Paid' ? '#0B3B2E' : '#fff' }]}>{lpo.status}</Text>
                    </View>
                  </View>
                  <Text style={styles.supplierName}>{lpo.supplierName}</Text>
                  <Text style={styles.lpoMeta}>
                    {lpo.items.length} item{lpo.items.length === 1 ? '' : 's'} • Delivery: {lpo.deliveryDate || '-'} • {lpo.deliveryLocation}
                  </Text>
                  <View style={styles.lpoBottomRow}>
                    <Text style={styles.totalText}>{currencySymbol}{lpo.grandTotal.toLocaleString('en-GB')}</Text>
                    <TouchableOpacity
                      onPress={() => handleShareLpo(lpo)}
                      style={styles.shareBtn}
                    >
                      <Ionicons name="share-social-outline" size={14} color="#FDF6E9" />
                      <Text style={styles.shareText}>Share</Text>
                    </TouchableOpacity>
                  </View>
                  <Text style={styles.linkHint} numberOfLines={1}>{buildShareLink(lpo)}</Text>
                </TouchableOpacity>
              ))
            )}
            <View style={{ height: 100 }} />
          </ScrollView>
        </>
      ) : (
        <ScrollView contentContainerStyle={styles.listContent} showsVerticalScrollIndicator={false}>
          <View style={styles.companyCard}>
            <Text style={styles.label}>COMPANY PROFILE — USED ON EVERY LPO PDF</Text>
            {company?.letterheadUri ? (
              <Image source={{ uri: company.letterheadUri }} style={styles.letterheadPreview} resizeMode="cover" />
            ) : null}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 12 }}>
              {company?.logoUri ? (
                <Image source={{ uri: company.logoUri }} style={styles.logoPreview} />
              ) : (
                <View style={styles.logoPlaceholder}>
                  <Text style={{ color: '#8AA99B', fontSize: 22, fontWeight: '800' }}>{(company?.companyName || 'S').slice(0, 1)}</Text>
                </View>
              )}
              <View style={{ flex: 1 }}>
                <Text style={styles.companyName}>{company?.companyName || 'No company set yet'}</Text>
                <Text style={styles.companyMeta}>{company?.address || 'Add address in Edit Company'}</Text>
                <Text style={styles.companyMeta}>{company?.phone || ''}{company?.phone && company?.email ? ' • ' : ''}{company?.email || ''}</Text>
                {company?.rcNumber ? <Text style={styles.companyMeta}>RC: {company.rcNumber}</Text> : null}
              </View>
            </View>
            <Text style={styles.companyMeta}>Default payment terms: {company?.defaultPaymentTerms || 'Payment on delivery'}</Text>
            <Text style={styles.companyMeta}>Default delivery: {company?.defaultDeliveryLocation || 'Main Warehouse'}</Text>
            <TouchableOpacity onPress={openCompanyEditor} style={styles.editCompanyBtn}>
              <Ionicons name="create-outline" size={16} color="#0B3B2E" />
              <Text style={styles.editCompanyText}>Edit Company Profile</Text>
            </TouchableOpacity>
            <Text style={styles.voiceHint}>Logo + Letterhead are optional. If no letterhead, PDF uses Logo + Company Name + Address — still professional.</Text>
          </View>

          <View style={styles.infoCard}>
            <Text style={styles.infoTitle}>How LPO sharing works</Text>
            <Text style={styles.infoText}>1. Create LPO → Approve with your name</Text>
            <Text style={styles.infoText}>2. Share link on WhatsApp — supplier opens it, no app needed</Text>
            <Text style={styles.infoText}>3. Supplier views PDF, Accepts / Declines with name</Text>
            <Text style={styles.infoText}>4. Supplier marks Delivered, uploads Invoice</Text>
            <Text style={styles.infoText}>5. You mark Paid. Both sides see the same status.</Text>
            <Text style={styles.infoText}>Downloading SmartStock is optional — never compulsory.</Text>
          </View>
          <View style={{ height: 100 }} />
        </ScrollView>
      )}
            <Modal visible={showCompanyModal} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modal}>
            <ScrollView showsVerticalScrollIndicator={false}>
              <Text style={{ color: '#FDF6E9', fontSize: 18, fontWeight: '800' }}>Company Profile</Text>
              <Text style={{ color: '#8AA99B', fontSize: 12, marginTop: 4 }}>This appears on every LPO PDF as letterhead.</Text>

              <Text style={styles.label}>COMPANY NAME *</Text>
              <TextInput style={styles.input} placeholder="e.g. SmartStock Ventures" placeholderTextColor="#8AA99B" value={editCompanyName} onChangeText={setEditCompanyName} autoCapitalize="words" />
              <Text style={styles.label}>ADDRESS</Text>
              <TextInput style={[styles.input, { minHeight: 60, textAlignVertical: 'top' }]} placeholder="Shop address" placeholderTextColor="#8AA99B" value={editAddress} onChangeText={setEditAddress} multiline />
              <Text style={styles.label}>PHONE</Text>
              <TextInput style={styles.input} placeholder="e.g. 0803..." placeholderTextColor="#8AA99B" value={editPhone} onChangeText={setEditPhone} keyboardType="phone-pad" />
              <Text style={styles.label}>EMAIL</Text>
              <TextInput style={styles.input} placeholder="e.g. hello@company.com" placeholderTextColor="#8AA99B" value={editEmail} onChangeText={setEditEmail} keyboardType="email-address" autoCapitalize="none" />
              <Text style={styles.label}>RC NUMBER</Text>
              <TextInput style={styles.input} placeholder="e.g. RC 123456" placeholderTextColor="#8AA99B" value={editRc} onChangeText={setEditRc} autoCapitalize="characters" />
              <Text style={styles.label}>DEFAULT PAYMENT TERMS</Text>
              <TextInput style={styles.input} placeholder="Payment on delivery" placeholderTextColor="#8AA99B" value={editPaymentTerms} onChangeText={setEditPaymentTerms} />
              <Text style={styles.label}>DEFAULT DELIVERY LOCATION</Text>
              <TextInput style={styles.input} placeholder="Main Warehouse" placeholderTextColor="#8AA99B" value={editDeliveryLocation} onChangeText={setEditDeliveryLocation} />

              <Text style={styles.label}>LOGO (Optional)</Text>
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                {editLogoUri ? <Image source={{ uri: editLogoUri }} style={{ width: 56, height: 56, borderRadius: 10 }} /> : null}
                <TouchableOpacity onPress={() => pickImage('logo')} style={[styles.photoBtn, { flex: 1 }]}>
                  <Text style={styles.photoBtnText}>{editLogoUri ? 'Change Logo' : 'Upload Logo'}</Text>
                </TouchableOpacity>
                {editLogoUri ? <TouchableOpacity onPress={() => setEditLogoUri(null)}><Text style={{ color: '#EF4444', fontSize: 12 }}>Remove</Text></TouchableOpacity> : null}
              </View>

              <Text style={styles.label}>LETTERHEAD IMAGE (Optional)</Text>
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                {editLetterheadUri ? <Image source={{ uri: editLetterheadUri }} style={{ width: 56, height: 36, borderRadius: 6 }} /> : null}
                <TouchableOpacity onPress={() => pickImage('letterhead')} style={[styles.photoBtn, { flex: 1 }]}>
                  <Text style={styles.photoBtnText}>{editLetterheadUri ? 'Change Letterhead' : 'Upload Letterhead'}</Text>
                </TouchableOpacity>
                {editLetterheadUri ? <TouchableOpacity onPress={() => setEditLetterheadUri(null)}><Text style={{ color: '#EF4444', fontSize: 12 }}>Remove</Text></TouchableOpacity> : null}
              </View>
              <Text style={styles.voiceHint}>If you upload a letterhead, it replaces the text header on the PDF. If not, we use Logo + Name + Address.</Text>

              <Text style={[styles.label, { color: '#FBBF24' }]}>APPROVAL NAME *</Text>
              <TextInput style={[styles.input, { borderColor: '#F59E0B' }]} placeholder="Type your full name to approve" placeholderTextColor="#8AA99B" value={companyApprovalName} onChangeText={setCompanyApprovalName} autoCapitalize="words" />
              <Text style={styles.voiceHint}>Must be typed every time. Never auto-filled.</Text>

              <View style={{ flexDirection: 'row', gap: 10, marginTop: 20 }}>
                <TouchableOpacity onPress={() => { setShowCompanyModal(false); setCompanyApprovalName(''); }} style={[styles.primaryBtn, { flex: 1, backgroundColor: '#1E3A30' }]}><Text style={styles.primaryText}>Cancel</Text></TouchableOpacity>
                <TouchableOpacity onPress={handleSaveCompany} disabled={companySaving} style={[styles.primaryBtn, { flex: 1, backgroundColor: '#FDF6E9' }]}>{companySaving ? <ActivityIndicator color="#0B3B2E" /> : <Text style={[styles.primaryText, { color: '#0B3B2E' }]}>Save Company</Text>}</TouchableOpacity>
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F241D' },
  header: { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 12, backgroundColor: '#0B3B2E' },
  title: { color: '#FDF6E9', fontSize: 22, fontWeight: '800' },
  subtitle: { color: '#8AA99B', fontSize: 12, marginTop: 2 },
  topPills: { flexDirection: 'row', gap: 8, paddingHorizontal: 20, paddingVertical: 12 },
  topPill: { flex: 1, backgroundColor: '#1E3A30', paddingVertical: 10, borderRadius: 20, alignItems: 'center', borderWidth: 1, borderColor: '#2A4A3E' },
  topPillActive: { backgroundColor: '#FDF6E9', borderColor: '#FDF6E9' },
  topPillText: { color: '#8AA99B', fontSize: 13, fontWeight: '700' },
  topPillTextActive: { color: '#0B3B2E' },
  filterRow: { paddingHorizontal: 20, paddingBottom: 8, gap: 8 },
  filterPill: { backgroundColor: '#1E3A30', paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20, borderWidth: 1, borderColor: '#2A4A3E' },
  filterPillActive: { backgroundColor: '#FDF6E9', borderColor: '#FDF6E9' },
  filterText: { color: '#8AA99B', fontSize: 12, fontWeight: '600' },
  filterTextActive: { color: '#0B3B2E' },
  listContent: { paddingHorizontal: 20, paddingTop: 6, paddingBottom: 20 },
  newBtn: { backgroundColor: '#FDF6E9', paddingVertical: 14, borderRadius: 12, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 6, marginBottom: 14 },
  newBtnText: { color: '#0B3B2E', fontSize: 15, fontWeight: '800' },
  emptyCard: { backgroundColor: '#1E3A30', padding: 18, borderRadius: 12, borderWidth: 1, borderColor: '#2A4A3E' },
  emptyTitle: { color: '#FDF6E9', fontSize: 16, fontWeight: '800' },
  emptyText: { color: '#8AA99B', fontSize: 13, marginTop: 6, lineHeight: 18 },
  emptyHint: { color: '#FBBF24', fontSize: 12, marginTop: 10 },
  lpoCard: { backgroundColor: '#1E3A30', padding: 14, borderRadius: 12, borderWidth: 1, borderColor: '#2A4A3E', marginBottom: 12 },
  lpoTopRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  lpoNumber: { color: '#FDF6E9', fontSize: 15, fontWeight: '800' },
  statusBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20 },
  statusText: { fontSize: 11, fontWeight: '800' },
  supplierName: { color: '#FDF6E9', fontSize: 14, fontWeight: '700', marginTop: 8 },
  lpoMeta: { color: '#8AA99B', fontSize: 12, marginTop: 4 },
  lpoBottomRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10 },
  totalText: { color: '#FDF6E9', fontSize: 16, fontWeight: '800' },
  shareBtn: { backgroundColor: '#0B3B2E', paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20, flexDirection: 'row', alignItems: 'center', gap: 5, borderWidth: 1, borderColor: '#2A4A3E' },
  shareText: { color: '#FDF6E9', fontSize: 12, fontWeight: '700' },
  linkHint: { color: '#8AA99B', fontSize: 10, marginTop: 8 },
  companyCard: { backgroundColor: '#1E3A30', padding: 16, borderRadius: 12, borderWidth: 1, borderColor: '#2A4A3E' },
  label: { color: '#8AA99B', fontSize: 11, fontWeight: '700', letterSpacing: 0.5, marginTop: 14, marginBottom: 6 },
  letterheadPreview: { width: '100%', height: 90, borderRadius: 10, marginTop: 8 },
  logoPreview: { width: 56, height: 56, borderRadius: 10 },
  logoPlaceholder: { width: 56, height: 56, borderRadius: 10, backgroundColor: '#0B3B2E', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#2A4A3E' },
  companyName: { color: '#FDF6E9', fontSize: 16, fontWeight: '800' },
  companyMeta: { color: '#8AA99B', fontSize: 12, marginTop: 3 },
  editCompanyBtn: { backgroundColor: '#FDF6E9', paddingVertical: 12, borderRadius: 10, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 6, marginTop: 16 },
  editCompanyText: { color: '#0B3B2E', fontWeight: '800', fontSize: 14 },
  infoCard: { backgroundColor: '#1E3A30', padding: 16, borderRadius: 12, borderWidth: 1, borderColor: '#2A4A3E', marginTop: 14 },
  infoTitle: { color: '#FDF6E9', fontSize: 14, fontWeight: '800', marginBottom: 8 },
  infoText: { color: '#8AA99B', fontSize: 12, marginTop: 5, lineHeight: 17 },
  voiceHint: { color: '#8AA99B', fontSize: 11, marginTop: 8, lineHeight: 16 },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.8)', justifyContent: 'flex-end' },
  modal: { backgroundColor: '#0B3B2E', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 40, maxHeight: '92%' },
  input: { backgroundColor: '#1E3A30', color: '#FFFFFF', paddingHorizontal: 14, paddingVertical: 12, borderRadius: 10, borderWidth: 1, borderColor: '#2A4A3E', fontSize: 15 },
  photoBtn: { backgroundColor: '#1E3A30', paddingVertical: 11, paddingHorizontal: 12, borderRadius: 10, alignItems: 'center', borderWidth: 1, borderColor: '#2A4A3E' },
  photoBtnText: { color: '#FDF6E9', fontWeight: '700', fontSize: 12 },
  primaryBtn: { paddingVertical: 14, borderRadius: 12, alignItems: 'center' },
  primaryText: { color: '#fff', fontWeight: '700', textAlign: 'center' },
});