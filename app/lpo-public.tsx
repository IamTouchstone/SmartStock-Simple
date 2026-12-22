// app/lpo-public.tsx - Public LPO view for people WITHOUT SmartStock
// No login required. No compulsory download. Just view PDF, Accept / Decline with name.
// In-app deep link: /lpo-public?lpoNumber=LPO-2026-001&token=xxx
import React, { useState, useEffect, useCallback } from 'react';
import { View, Text, TouchableOpacity, ScrollView, StyleSheet, Alert, ActivityIndicator, Modal, TextInput, Image, Share, Linking } from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import * as FileSystem from 'expo-file-system/legacy';
import { Ionicons } from '@expo/vector-icons';
import { Lpo, BACKEND_URL, APP_DOWNLOAD_URL, buildShareText } from '../services/lpoService';

export default function LpoPublicScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ lpoNumber?: string; token?: string; id?: string }>();
  const lpoNumber = String(params.lpoNumber || params.id || '');
  const token = String(params.token || '');
  const [lpo, setLpo] = useState<Lpo | null>(null);
  const [loading, setLoading] = useState(true);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [showAction, setShowAction] = useState(false);
  const [actionType, setActionType] = useState<'Accepted' | 'Declined' | null>(null);
  const [approvalName, setApprovalName] = useState('');
  const [actionNote, setActionNote] = useState('');
  const [hideBanner, setHideBanner] = useState(false);

  const loadPublicLpo = useCallback(async () => {
    if (!lpoNumber) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      // 1. Try backend - this is the real public source for non-SmartStock users
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);
      try {
        const res = await fetch(`${BACKEND_URL}/api/lpo?lpoNumber=${encodeURIComponent(lpoNumber)}&token=${encodeURIComponent(token)}`, { signal: controller.signal });
        if (res.ok) {
          const data = await res.json();
          const found = data?.lpo || data;
          if (found?.lpoNumber) {
            setLpo(found);
            setLoading(false);
            return;
          }
        }
      } catch {}
      finally {
        clearTimeout(timeoutId);
      }
      // 2. Fallback: if backend has no LPO yet (offline / not synced), show helpful message
      setLpo(null);
    } catch (e) {
      console.log('public lpo load error', e);
      setLpo(null);
    } finally {
      setLoading(false);
    }
  }, [lpoNumber, token]);

  useEffect(() => {
    loadPublicLpo();
  }, [loadPublicLpo]);

  const doPublicAction = async () => {
    if (!lpo || !actionType) return;
    if (!approvalName.trim()) {
      Alert.alert('Approval required', 'Type your full name to approve this action.');
      return;
    }
    // Only Sent -> Accepted / Declined is allowed from public page. Delivered / Paid must be done in-app by buyer/supplier with full history.
    if (lpo.status !== 'Sent') {
      Alert.alert('Not available', `This LPO is already ${lpo.status}. Public link only allows Accept / Decline when status is Sent.`);
      return;
    }
    setActionBusy(true);
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);
      const res = await fetch(`${BACKEND_URL}/api/lpo`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lpoNumber: lpo.lpoNumber, shareToken: lpo.shareToken, to: actionType, byName: approvalName, note: actionNote || `${actionType} via public link - ${approvalName}` }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(txt || 'Could not update LPO. Please ask buyer to resend link.');
      }
      const data = await res.json().catch(() => ({}));
      const updated = data?.lpo || { ...lpo, status: actionType };
      setLpo(updated);
      setShowAction(false);
      setApprovalName('');
      Alert.alert('Done', `You ${actionType === 'Accepted' ? 'accepted' : 'declined'} LPO ${lpo.lpoNumber}.`);
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'Could not update. Check internet and try again.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (!lpo) return;
    setPdfBusy(true);
    try {
      const itemsHtml = lpo.items
        .map(
          (it, i) =>
            `<tr><td style="padding:8px;border-bottom:1px solid #eee;">${i + 1}</td><td style="padding:8px;border-bottom:1px solid #eee;">${it.name}${it.size ? ` (${it.size})` : ''}</td><td style="padding:8px;border-bottom:1px solid #eee;text-align:center;">${it.quantity}</td><td style="padding:8px;border-bottom:1px solid #eee;text-align:right;">${lpo.currencySymbol}${it.unitPrice.toLocaleString('en-GB')}</td><td style="padding:8px;border-bottom:1px solid #eee;text-align:right;">${lpo.currencySymbol}${it.total.toLocaleString('en-GB')}</td></tr>`
        )
        .join('');
      const headerHtml = lpo.buyerLetterheadUri
        ? `<img src="${lpo.buyerLetterheadUri}" style="width:100%;max-height:120px;object-fit:cover;border-radius:8px;" />`
        : `<div style="font-size:28px;font-weight:800;">${lpo.buyerName}</div><div style="color:#666;font-size:12px;margin-top:4px;">${lpo.buyerAddress || ''}<br/>${lpo.buyerPhone || ''} ${lpo.buyerEmail ? '• ' + lpo.buyerEmail : ''} ${lpo.buyerRcNumber ? '• RC: ' + lpo.buyerRcNumber : ''}</div>`;
      const html = `<html><head><meta charset="utf-8" /></head><body style="font-family:Arial;padding:24px;color:#111;">${headerHtml}<div style="margin-top:20px;"><h2 style="margin:0;">LOCAL PURCHASE ORDER</h2><div style="color:#666;font-size:13px;">${lpo.lpoNumber} • Status: ${lpo.status}</div></div><div style="margin-top:16px;background:#f8f8f8;padding:12px;border-radius:8px;"><strong>Supplier:</strong> ${lpo.supplierName}<br/>${lpo.supplierAddress || ''}<br/>${lpo.supplierPhone || ''} ${lpo.supplierEmail || ''}</div><div style="margin-top:12px;"><strong>Delivery Location:</strong> ${lpo.deliveryLocation}<br/><strong>Delivery Date:</strong> ${lpo.deliveryDate || '-'}<br/><strong>Payment Terms:</strong> ${lpo.paymentTerms}<br/>${lpo.notes ? `<strong>Notes:</strong> ${lpo.notes}<br/>` : ''}</div><table style="width:100%;border-collapse:collapse;margin-top:16px;"><thead><tr><th style="text-align:left;padding:8px;border-bottom:2px solid #111;">#</th><th style="text-align:left;padding:8px;border-bottom:2px solid #111;">Item</th><th style="text-align:center;padding:8px;border-bottom:2px solid #111;">Qty</th><th style="text-align:right;padding:8px;border-bottom:2px solid #111;">Unit Price</th><th style="text-align:right;padding:8px;border-bottom:2px solid #111;">Total</th></tr></thead><tbody>${itemsHtml}</tbody></table><div style="text-align:right;margin-top:12px;">Subtotal: ${lpo.currencySymbol}${lpo.subtotal.toLocaleString('en-GB')}<br/>Delivery: ${lpo.currencySymbol}${lpo.deliveryFee.toLocaleString('en-GB')}<br/>Discount: -${lpo.currencySymbol}${lpo.discount.toLocaleString('en-GB')}<br/><strong style="font-size:16px;">Grand Total: ${lpo.currencySymbol}${lpo.grandTotal.toLocaleString('en-GB')}</strong></div><div style="margin-top:28px;display:flex;justify-content:space-between;font-size:13px;"><div>Buyer: ${lpo.approvedByName}<br/>Signature: ___________________</div><div>Supplier: ___________________<br/>Signature: ___________________</div></div><div style="margin-top:20px;color:#888;font-size:11px;">This LPO is an approval to supply, not proof of payment.</div></body></html>`;
      const { uri } = await Print.printToFileAsync({ html });
      const safeName = `${String(lpo.lpoNumber || 'LPO').replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf`;
      const targetUri = `${FileSystem.cacheDirectory}${safeName}`;
      if (uri.startsWith('http://') || uri.startsWith('https://')) {
        await FileSystem.downloadAsync(uri, targetUri);
      } else {
        await FileSystem.copyAsync({ from: uri, to: targetUri });
      }
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(targetUri, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf', dialogTitle: `LPO ${lpo.lpoNumber}` });
      } else {
        Alert.alert('PDF Created', targetUri);
      }
    } catch (e: any) {
      Alert.alert('PDF Error', e?.message || 'Could not create PDF.');
    } finally {
      setPdfBusy(false);
    }
  };

  const handleShareAgain = async () => {
    if (!lpo) return;
    try {
      await Share.share({ message: buildShareText(lpo), title: `LPO ${lpo.lpoNumber}` });
    } catch {}
  };
    if (loading) {
    return (
      <View style={[styles.container, { justifyContent: 'center', alignItems: 'center', padding: 20 }]}>
        <ActivityIndicator color="#0B3B2E" size="large" />
        <Text style={{ color: '#64748B', marginTop: 12 }}>Loading LPO {lpoNumber}...</Text>
      </View>
    );
  }

  if (!lpo) {
    return (
      <View style={[styles.container, { justifyContent: 'center', alignItems: 'center', padding: 20 }]}>
        <Text style={{ color: '#0B3B2E', fontSize: 18, fontWeight: '800', textAlign: 'center' }}>LPO not found or link expired</Text>
        <Text style={{ color: '#64748B', fontSize: 13, marginTop: 8, textAlign: 'center', lineHeight: 19 }}>
          Ask the buyer to resend the LPO details from LPO → Share.
        </Text>
        <TouchableOpacity onPress={loadPublicLpo} style={[styles.primaryBtn, { backgroundColor: '#0B3B2E', marginTop: 20, paddingHorizontal: 24 }]}><Text style={styles.primaryText}>Try Again</Text></TouchableOpacity>
        {APP_DOWNLOAD_URL && !hideBanner ? (
          <View style={styles.banner}>
            <Text style={styles.bannerText}>Have SmartStock? Open this LPO in the app to track it.</Text>
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
              <TouchableOpacity onPress={() => Linking.openURL(APP_DOWNLOAD_URL)} style={[styles.bannerBtn, { backgroundColor: '#0B3B2E' }]}><Text style={styles.bannerBtnText}>Download App (Optional)</Text></TouchableOpacity>
              <TouchableOpacity onPress={() => setHideBanner(true)}><Text style={{ color: '#64748B', fontSize: 12, marginTop: 10 }}>No thanks</Text></TouchableOpacity>
            </View>
          </View>
        ) : null}
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>SmartStock • LPO</Text>
        <Text style={styles.headerSub}>No app needed to view or accept</Text>
      </View>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 120 }} showsVerticalScrollIndicator={false}>
        <View style={styles.card}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Text style={styles.lpoNumber}>{lpo.lpoNumber}</Text>
            <View style={styles.statusBadge}><Text style={styles.statusText}>{lpo.status}</Text></View>
          </View>
          {lpo.buyerLetterheadUri ? (
            <Image source={{ uri: lpo.buyerLetterheadUri }} style={{ width: '100%', height: 90, borderRadius: 10, marginTop: 12 }} resizeMode="cover" />
          ) : (
            <View style={{ marginTop: 12 }}>
              <Text style={styles.companyName}>{lpo.buyerName}</Text>
              <Text style={styles.companyMeta}>{lpo.buyerAddress}</Text>
              <Text style={styles.companyMeta}>{lpo.buyerPhone}{lpo.buyerPhone && lpo.buyerEmail ? ' • ' : ''}{lpo.buyerEmail}{lpo.buyerRcNumber ? ` • RC: ${lpo.buyerRcNumber}` : ''}</Text>
            </View>
          )}
          <View style={styles.supplierBox}>
            <Text style={styles.label}>SUPPLIER</Text>
            <Text style={styles.value}>{lpo.supplierName}</Text>
            <Text style={styles.meta}>{lpo.supplierAddress}</Text>
            <Text style={styles.meta}>{lpo.supplierPhone}{lpo.supplierPhone && lpo.supplierEmail ? ' • ' : ''}{lpo.supplierEmail}</Text>
          </View>
          <Text style={styles.label}>DELIVERY & PAYMENT</Text>
          <Text style={styles.value}>Delivery: {lpo.deliveryDate || '-'} — {lpo.deliveryLocation}</Text>
          <Text style={styles.value}>Payment: {lpo.paymentTerms}</Text>
          {lpo.notes ? <Text style={styles.meta}>Notes: {lpo.notes}</Text> : null}
        </View>

        <View style={styles.card}>
          <Text style={styles.label}>ITEMS ({lpo.items.length})</Text>
          {lpo.items.map((it, i) => (
            <View key={it.id} style={styles.itemRow}>
              <Text style={[styles.value, { flex: 1 }]}>{i + 1}. {it.name}{it.size ? ` (${it.size})` : ''}</Text>
              <Text style={styles.meta}>{it.quantity} x {lpo.currencySymbol}{it.unitPrice.toLocaleString('en-GB')}</Text>
              <Text style={styles.value}>{lpo.currencySymbol}{it.total.toLocaleString('en-GB')}</Text>
            </View>
          ))}
          <View style={[styles.itemRow, { borderTopWidth: 1, borderTopColor: '#E2E8F0', marginTop: 8, paddingTop: 8 }]}>
            <Text style={styles.value}>Grand Total</Text>
            <Text style={[styles.value, { fontSize: 17 }]}>{lpo.currencySymbol}{lpo.grandTotal.toLocaleString('en-GB')}</Text>
          </View>
          <Text style={styles.meta}>Subtotal {lpo.currencySymbol}{lpo.subtotal.toLocaleString('en-GB')} • Delivery {lpo.currencySymbol}{lpo.deliveryFee.toLocaleString('en-GB')} • Discount -{lpo.currencySymbol}{lpo.discount.toLocaleString('en-GB')}</Text>
          <Text style={styles.meta}>This LPO is an approval to supply, not proof of payment.</Text>
        </View>

        {lpo.status === 'Sent' ? (
          <View style={styles.card}>
            <Text style={styles.label}>SUPPLIER ACTION — NO APP NEEDED</Text>
            <Text style={styles.meta}>Type your full name to Accept or Decline. This is recorded in history.</Text>
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
              <TouchableOpacity onPress={() => { setActionType('Accepted'); setApprovalName(''); setActionNote(''); setShowAction(true); }} style={[styles.actionBtn, { flex: 1, backgroundColor: '#10B981' }]}><Text style={styles.actionText}>Accept LPO</Text></TouchableOpacity>
              <TouchableOpacity onPress={() => { setActionType('Declined'); setApprovalName(''); setActionNote(''); setShowAction(true); }} style={[styles.actionBtn, { flex: 1, backgroundColor: '#EF4444' }]}><Text style={styles.actionText}>Decline</Text></TouchableOpacity>
            </View>
          </View>
        ) : (
          <View style={styles.card}>
            <Text style={styles.label}>STATUS</Text>
            <Text style={styles.value}>This LPO is {lpo.status}.</Text>
            <Text style={styles.meta}>If you are the buyer or supplier and need Delivered / Invoiced / Paid, open it in SmartStock.</Text>
          </View>
        )}

        <View style={{ flexDirection: 'row', gap: 10 }}>
          <TouchableOpacity onPress={handleDownloadPdf} disabled={pdfBusy} style={[styles.secondaryBtn, { flex: 1 }]}>{pdfBusy ? <ActivityIndicator color="#0B3B2E" /> : <Text style={styles.secondaryText}>Download PDF</Text>}</TouchableOpacity>
          <TouchableOpacity onPress={handleShareAgain} style={[styles.secondaryBtn, { flex: 1 }]}><Text style={styles.secondaryText}>Share Again</Text></TouchableOpacity>
        </View>

        {APP_DOWNLOAD_URL && !hideBanner ? (
          <View style={styles.banner}>
            <Text style={styles.bannerTitle}>Want to track all your LPOs in one place?</Text>
            <Text style={styles.bannerText}>Get SmartStock to see all LPOs, deliveries and payments — optional, never compulsory.</Text>
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 10, alignItems: 'center' }}>
              <TouchableOpacity onPress={() => Linking.openURL(APP_DOWNLOAD_URL)} style={[styles.bannerBtn, { backgroundColor: '#0B3B2E' }]}><Text style={styles.bannerBtnText}>Download App (Optional)</Text></TouchableOpacity>
              <TouchableOpacity onPress={() => setHideBanner(true)}><Text style={{ color: '#64748B', fontSize: 12 }}>No thanks</Text></TouchableOpacity>
            </View>
          </View>
        ) : null}
      </ScrollView>
            <Modal visible={showAction} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modal}>
            <Text style={{ color: '#0B3B2E', fontSize: 17, fontWeight: '800' }}>{actionType === 'Accepted' ? 'Accept' : 'Decline'} — {lpo.lpoNumber}</Text>
            <Text style={{ color: '#64748B', fontSize: 12, marginTop: 4 }}>This will be recorded with your name and time.</Text>
            <Text style={styles.label}>NOTE (Optional)</Text>
            <TextInput style={styles.input} placeholder="e.g. Confirmed, will deliver on date" placeholderTextColor="#94A3B8" value={actionNote} onChangeText={setActionNote} multiline />
            <Text style={[styles.label, { color: '#D97706' }]}>TYPE YOUR FULL NAME TO APPROVE *</Text>
            <TextInput style={[styles.input, { borderColor: '#F59E0B' }]} placeholder="Type your full name" placeholderTextColor="#94A3B8" value={approvalName} onChangeText={setApprovalName} autoCapitalize="words" />
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 20 }}>
              <TouchableOpacity onPress={() => setShowAction(false)} style={[styles.primaryBtn, { flex: 1, backgroundColor: '#E2E8F0' }]}><Text style={[styles.primaryText, { color: '#0B3B2E' }]}>Cancel</Text></TouchableOpacity>
              <TouchableOpacity onPress={doPublicAction} disabled={actionBusy} style={[styles.primaryBtn, { flex: 1, backgroundColor: actionType === 'Accepted' ? '#10B981' : '#EF4444' }]}>{actionBusy ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>Confirm {actionType === 'Accepted' ? 'Accept' : 'Decline'}</Text>}</TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#FFFFFF' },
  header: { paddingHorizontal: 16, paddingVertical: 12, backgroundColor: '#0B3B2E' },
  headerTitle: { color: '#FDF6E9', fontSize: 17, fontWeight: '800' },
  headerSub: { color: '#8AA99B', fontSize: 11, marginTop: 2 },
  card: { backgroundColor: '#FFFFFF', padding: 14, borderRadius: 12, borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 12 },
  lpoNumber: { color: '#0B3B2E', fontSize: 17, fontWeight: '800' },
  statusBadge: { backgroundColor: '#FDF6E9', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 20, borderWidth: 1, borderColor: '#E2E8F0' },
  statusText: { color: '#0B3B2E', fontSize: 12, fontWeight: '800' },
  companyName: { color: '#0B3B2E', fontSize: 18, fontWeight: '800' },
  companyMeta: { color: '#64748B', fontSize: 12, marginTop: 2 },
  label: { color: '#64748B', fontSize: 11, fontWeight: '700', letterSpacing: 0.5, marginBottom: 6, marginTop: 10 },
  value: { color: '#0B3B2E', fontSize: 14, fontWeight: '700', marginTop: 3 },
  meta: { color: '#64748B', fontSize: 12, marginTop: 3, lineHeight: 17 },
  supplierBox: { backgroundColor: '#F8FAFC', padding: 12, borderRadius: 10, marginTop: 12 },
  itemRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 8, marginTop: 6 },
  actionBtn: { paddingVertical: 13, borderRadius: 10, alignItems: 'center' },
  actionText: { color: '#fff', fontWeight: '800', fontSize: 14 },
  secondaryBtn: { backgroundColor: '#F8FAFC', paddingVertical: 12, borderRadius: 10, alignItems: 'center', borderWidth: 1, borderColor: '#E2E8F0', marginTop: 4 },
  secondaryText: { color: '#0B3B2E', fontWeight: '700', fontSize: 13 },
  banner: { backgroundColor: '#FDF6E9', padding: 14, borderRadius: 12, borderWidth: 1, borderColor: '#FDE68A', marginTop: 14 },
  bannerTitle: { color: '#0B3B2E', fontSize: 14, fontWeight: '800' },
  bannerText: { color: '#64748B', fontSize: 12, marginTop: 4, lineHeight: 17 },
  bannerBtn: { paddingHorizontal: 14, paddingVertical: 10, borderRadius: 20, alignItems: 'center' },
  bannerBtnText: { color: '#fff', fontWeight: '700', fontSize: 12 },
  hint: { color: '#94A3B8', fontSize: 10, marginTop: 10 },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
  modal: { backgroundColor: '#FFFFFF', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 40 },
  input: { backgroundColor: '#F8FAFC', color: '#0B3B2E', paddingHorizontal: 14, paddingVertical: 12, borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0', fontSize: 15 },
  primaryBtn: { paddingVertical: 14, borderRadius: 12, alignItems: 'center' },
  primaryText: { color: '#fff', fontWeight: '700' },
});