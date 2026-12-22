// app/lpo-detail.tsx - LPO Detail
// One screen for Buyer + Supplier. Status flow enforced. Approval name REQUIRED for every action.
// PDF uses letterhead image if set, else logo + company text.
// File 6 wired: Supplier Invoice + Receipt buttons in Actions card.
import React, { useState, useCallback } from 'react';
import { View, Text, TouchableOpacity, ScrollView, StyleSheet, Alert, ActivityIndicator, Modal, TextInput, Image, Share } from 'react-native';
import { useRouter, useLocalSearchParams, useFocusEffect } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import * as FileSystem from 'expo-file-system/legacy';
import { Ionicons } from '@expo/vector-icons';
import { getLpoById, changeLpoStatus, buildShareText, Lpo } from '../services/lpoService';
import ShareDocumentModal from '../components/ShareDocumentModal';

export default function LpoDetailScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [lpo, setLpo] = useState<Lpo | null>(null);
  const [loading, setLoading] = useState(true);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  // Action modal
  const [showAction, setShowAction] = useState(false);
  const [actionType, setActionType] = useState<'Send' | 'Accept' | 'Decline' | 'Delivered' | 'Invoiced' | 'Paid' | null>(null);
  const [approvalName, setApprovalName] = useState('');
  const [actionNote, setActionNote] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceAmount, setInvoiceAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('Transfer');
  const [paymentReference, setPaymentReference] = useState('');
  const [deliveryNote, setDeliveryNote] = useState('');
  const [deliveryProofUri, setDeliveryProofUri] = useState<string | null>(null);
  const [invoiceUri, setInvoiceUri] = useState<string | null>(null);
  const [showShareDoc, setShowShareDoc] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const found = await getLpoById(String(id));
      setLpo(found);
    } catch (e) {
      console.log('lpo detail load error', e);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useFocusEffect(
    useCallback(() => {
      setLoading(true);
      load();
    }, [load])
  );

  const openAction = (type: typeof actionType) => {
    setActionType(type);
    setApprovalName('');
    setActionNote('');
    setInvoiceNumber(lpo?.invoiceNumber || '');
    setInvoiceAmount(lpo?.invoiceAmount ? String(lpo.invoiceAmount) : lpo ? String(lpo.grandTotal) : '');
    setPaymentMethod(lpo?.paymentMethod || 'Transfer');
    setPaymentReference(lpo?.paymentReference || '');
    setDeliveryNote(lpo?.deliveryNote || '');
    setDeliveryProofUri(lpo?.deliveryProofUri || null);
    setInvoiceUri(lpo?.invoiceUri || null);
    setShowAction(true);
  };

  const pickProof = async () => {
    const r = await ImagePicker.launchImageLibraryAsync({ quality: 0.7 });
    if (!r.canceled) setDeliveryProofUri(r.assets[0].uri);
  };

  const pickInvoice = async () => {
    const r = await ImagePicker.launchImageLibraryAsync({ quality: 0.7 });
    if (!r.canceled) setInvoiceUri(r.assets[0].uri);
  };

  const doAction = async () => {
    if (!lpo || !actionType) return;
    if (!approvalName.trim()) {
      Alert.alert('Approval required', 'Type your full name to approve this action.');
      return;
    }
    const map: Record<string, any> = {
      Send: 'Sent',
      Accept: 'Accepted',
      Decline: 'Declined',
      Delivered: 'Delivered',
      Invoiced: 'Invoiced',
      Paid: 'Paid',
    };
    const to = map[actionType];
    if (actionType === 'Delivered' && !deliveryNote.trim() && !deliveryProofUri) {
      Alert.alert('Validation', 'Add a delivery note or delivery proof photo.');
      return;
    }
    if (actionType === 'Invoiced' && !invoiceNumber.trim()) {
      Alert.alert('Validation', 'Enter invoice number.');
      return;
    }
    if (actionType === 'Paid' && !paymentMethod.trim()) {
      Alert.alert('Validation', 'Enter payment method.');
      return;
    }
    setActionBusy(true);
    try {
      const res = await changeLpoStatus(lpo.id, {
        to,
        byName: approvalName,
        note: actionNote || `${actionType} - ${approvalName}`,
        invoiceNumber: actionType === 'Invoiced' ? invoiceNumber : undefined,
        invoiceUri: actionType === 'Invoiced' ? invoiceUri : undefined,
        invoiceAmount: actionType === 'Invoiced' ? Number(invoiceAmount) || lpo.grandTotal : undefined,
        paymentMethod: actionType === 'Paid' ? paymentMethod : undefined,
        paymentReference: actionType === 'Paid' ? paymentReference : undefined,
        paymentDate: actionType === 'Paid' ? new Date().toISOString().slice(0, 10) : undefined,
        deliveryProofUri: actionType === 'Delivered' ? deliveryProofUri : undefined,
        deliveryNote: actionType === 'Delivered' ? deliveryNote : undefined,
      });
      if (!res.success) {
        Alert.alert('Error', res.error || 'Could not update LPO.');
        return;
      }
      setLpo(res.lpo || null);
      setShowAction(false);
      setApprovalName('');
      Alert.alert('Updated', `LPO is now ${to}.`);
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'Could not update.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleShare = async () => {
    if (!lpo) return;
    try {
      await Share.share({ message: buildShareText(lpo), title: `LPO ${lpo.lpoNumber}` });
    } catch {}
  };

  const handleGeneratePdf = async () => {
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
        : `<div style="display:flex;align-items:center;gap:12px;"><div style="font-size:28px;font-weight:800;">${lpo.buyerName}</div></div><div style="color:#666;font-size:12px;margin-top:4px;">${lpo.buyerAddress || ''}<br/>${lpo.buyerPhone || ''} ${lpo.buyerEmail ? '• ' + lpo.buyerEmail : ''} ${lpo.buyerRcNumber ? '• RC: ' + lpo.buyerRcNumber : ''}</div>`;
      const html = `
        <html><head><meta charset="utf-8" /></head><body style="font-family:Arial;padding:24px;color:#111;">
          ${headerHtml}
          <div style="margin-top:20px;display:flex;justify-content:space-between;"><div><h2 style="margin:0;">LOCAL PURCHASE ORDER</h2><div style="color:#666;font-size:13px;">${lpo.lpoNumber} • Status: ${lpo.status}</div></div><div style="text-align:right;font-size:13px;">Date: ${new Date(lpo.createdAt).toLocaleDateString('en-GB')}<br/>Delivery: ${lpo.deliveryDate || '-'}</div></div>
          <div style="margin-top:16px;background:#f8f8f8;padding:12px;border-radius:8px;"><strong>Supplier:</strong> ${lpo.supplierName}<br/>${lpo.supplierAddress || ''}<br/>${lpo.supplierPhone || ''} ${lpo.supplierEmail || ''}</div>
          <div style="margin-top:12px;"><strong>Delivery Location:</strong> ${lpo.deliveryLocation}<br/><strong>Payment Terms:</strong> ${lpo.paymentTerms}<br/>${lpo.notes ? `<strong>Notes:</strong> ${lpo.notes}<br/>` : ''}</div>
          <table style="width:100%;border-collapse:collapse;margin-top:16px;"><thead><tr><th style="text-align:left;padding:8px;border-bottom:2px solid #111;">#</th><th style="text-align:left;padding:8px;border-bottom:2px solid #111;">Item</th><th style="text-align:center;padding:8px;border-bottom:2px solid #111;">Qty</th><th style="text-align:right;padding:8px;border-bottom:2px solid #111;">Unit Price</th><th style="text-align:right;padding:8px;border-bottom:2px solid #111;">Total</th></tr></thead><tbody>${itemsHtml}</tbody></table>
          <div style="text-align:right;margin-top:12px;font-size:14px;">Subtotal: ${lpo.currencySymbol}${lpo.subtotal.toLocaleString('en-GB')}<br/>Delivery: ${lpo.currencySymbol}${lpo.deliveryFee.toLocaleString('en-GB')}<br/>Discount: -${lpo.currencySymbol}${lpo.discount.toLocaleString('en-GB')}<br/><strong style="font-size:16px;">Grand Total: ${lpo.currencySymbol}${lpo.grandTotal.toLocaleString('en-GB')}</strong></div>
          ${lpo.invoiceNumber ? `<div style="margin-top:16px;">Invoice: ${lpo.invoiceNumber} • Amount: ${lpo.currencySymbol}${(lpo.invoiceAmount || 0).toLocaleString('en-GB')}</div>` : ''}
          ${lpo.paymentMethod ? `<div>Payment: ${lpo.paymentMethod} ${lpo.paymentReference ? '• Ref: ' + lpo.paymentReference : ''} ${lpo.paymentDate ? '• ' + lpo.paymentDate : ''}</div>` : ''}
          <div style="margin-top:28px;display:flex;justify-content:space-between;font-size:13px;"><div>Buyer: ${lpo.approvedByName}<br/>Signature: ___________________</div><div>Supplier: ___________________<br/>Signature: ___________________</div></div>
          <div style="margin-top:20px;color:#888;font-size:11px;">This LPO is an approval to supply, not proof of payment.</div>
        </body></html>
      `;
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

  if (loading) {
    return (
      <View style={[styles.container, { justifyContent: 'center', alignItems: 'center' }]}>
        <ActivityIndicator color="#FDF6E9" size="large" />
        <Text style={{ color: '#8AA99B', marginTop: 12 }}>Loading LPO...</Text>
      </View>
    );
  }

  if (!lpo) {
    return (
      <View style={[styles.container, { justifyContent: 'center', alignItems: 'center', padding: 20 }]}>
        <Text style={{ color: '#FDF6E9', fontSize: 16, fontWeight: '800' }}>LPO not found</Text>
        <TouchableOpacity onPress={() => router.back()} style={[styles.primaryBtn, { backgroundColor: '#FDF6E9', marginTop: 16, paddingHorizontal: 20 }]}><Text style={[styles.primaryText, { color: '#0B3B2E' }]}>Go Back</Text></TouchableOpacity>
      </View>
    );
  }

  const actionButtons: Array<{ label: string; type: typeof actionType; color: string; textColor?: string }> = [];
  if (lpo.status === 'Draft') actionButtons.push({ label: 'Send to Supplier', type: 'Send', color: '#38BDF8' });
  if (lpo.status === 'Sent') {
    actionButtons.push({ label: 'Accept LPO', type: 'Accept', color: '#F59E0B' });
    actionButtons.push({ label: 'Decline LPO', type: 'Decline', color: '#EF4444' });
  }
  if (lpo.status === 'Accepted') {
    actionButtons.push({ label: 'Mark Delivered', type: 'Delivered', color: '#10B981' });
    actionButtons.push({ label: 'Decline LPO', type: 'Decline', color: '#EF4444' });
  }
  if (lpo.status === 'Delivered') actionButtons.push({ label: 'Add Invoice', type: 'Invoiced', color: '#A78BFA' });
  if (lpo.status === 'Invoiced') actionButtons.push({ label: 'Mark Paid', type: 'Paid', color: '#FDF6E9', textColor: '#0B3B2E' });

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()}><Ionicons name="arrow-back-outline" size={22} color="#FDF6E9" /></TouchableOpacity>
        <Text style={styles.headerTitle}>{lpo.lpoNumber}</Text>
        <TouchableOpacity onPress={handleShare}><Ionicons name="share-social-outline" size={22} color="#FDF6E9" /></TouchableOpacity>
      </View>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 100 }} showsVerticalScrollIndicator={false}>
        <View style={styles.card}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Text style={styles.statusText}>{lpo.status}</Text>
            <Text style={styles.dateText}>{new Date(lpo.createdAt).toLocaleDateString('en-GB')}</Text>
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
          <View style={{ marginTop: 14, backgroundColor: '#0B3B2E', padding: 12, borderRadius: 10 }}>
            <Text style={styles.label}>SUPPLIER</Text>
            <Text style={styles.value}>{lpo.supplierName}</Text>
            <Text style={styles.meta}>{lpo.supplierAddress}</Text>
            <Text style={styles.meta}>{lpo.supplierPhone}{lpo.supplierPhone && lpo.supplierEmail ? ' • ' : ''}{lpo.supplierEmail}</Text>
          </View>
          <View style={{ marginTop: 12 }}>
            <Text style={styles.label}>DELIVERY & PAYMENT</Text>
            <Text style={styles.value}>Delivery: {lpo.deliveryDate || '-'} — {lpo.deliveryLocation}</Text>
            <Text style={styles.value}>Payment: {lpo.paymentTerms}</Text>
            {lpo.notes ? <Text style={styles.meta}>Notes: {lpo.notes}</Text> : null}
            {lpo.invoiceNumber ? <Text style={styles.value}>Invoice: {lpo.invoiceNumber} • {lpo.currencySymbol}{(lpo.invoiceAmount || 0).toLocaleString('en-GB')}</Text> : null}
            {lpo.paymentMethod ? <Text style={styles.value}>Paid via: {lpo.paymentMethod}{lpo.paymentReference ? ` • Ref: ${lpo.paymentReference}` : ''}{lpo.paymentDate ? ` • ${lpo.paymentDate}` : ''}</Text> : null}
          </View>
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
          <View style={[styles.itemRow, { borderTopWidth: 1, borderTopColor: '#2A4A3E', marginTop: 8, paddingTop: 8 }]}>
            <Text style={styles.value}>Subtotal</Text>
            <Text style={styles.value}>{lpo.currencySymbol}{lpo.subtotal.toLocaleString('en-GB')}</Text>
          </View>
          <View style={styles.itemRow}><Text style={styles.meta}>Delivery</Text><Text style={styles.meta}>{lpo.currencySymbol}{lpo.deliveryFee.toLocaleString('en-GB')}</Text></View>
          <View style={styles.itemRow}><Text style={styles.meta}>Discount</Text><Text style={styles.meta}>-{lpo.currencySymbol}{lpo.discount.toLocaleString('en-GB')}</Text></View>
          <View style={styles.itemRow}><Text style={[styles.value, { fontSize: 16 }]}>Grand Total</Text><Text style={[styles.value, { fontSize: 16 }]}>{lpo.currencySymbol}{lpo.grandTotal.toLocaleString('en-GB')}</Text></View>
        </View>

        {lpo.deliveryProofUri ? (
          <View style={styles.card}>
            <Text style={styles.label}>DELIVERY PROOF</Text>
            <Image source={{ uri: lpo.deliveryProofUri }} style={{ width: '100%', height: 200, borderRadius: 10, marginTop: 8 }} resizeMode="cover" />
            {lpo.deliveryNote ? <Text style={styles.meta}>{lpo.deliveryNote}</Text> : null}
          </View>
        ) : null}
                <View style={styles.card}>
          <Text style={styles.label}>ACTIONS</Text>
          {actionButtons.length === 0 ? (
            <Text style={styles.meta}>{lpo.status === 'Paid' ? 'This LPO is complete — Paid.' : lpo.status === 'Declined' ? 'This LPO was declined.' : 'No further actions.'}</Text>
          ) : (
            actionButtons.map((b) => (
              <TouchableOpacity key={b.label} onPress={() => openAction(b.type)} style={[styles.actionBtn, { backgroundColor: b.color }]}>
                <Text style={[styles.actionText, { color: b.textColor || '#fff' }]}>{b.label}</Text>
              </TouchableOpacity>
            ))
          )}
          {(lpo.status === 'Delivered' || lpo.status === 'Invoiced' || lpo.status === 'Paid') ? (
            <TouchableOpacity onPress={() => router.push({ pathname: '/lpo-invoice', params: { id: lpo.id, mode: 'invoice' } } as any)} style={[styles.actionBtn, { backgroundColor: '#A78BFA' }]}>
              <Text style={styles.actionText}>Generate Supplier Invoice PDF</Text>
            </TouchableOpacity>
          ) : null}
          {lpo.status === 'Paid' ? (
            <TouchableOpacity onPress={() => router.push({ pathname: '/lpo-invoice', params: { id: lpo.id, mode: 'receipt' } } as any)} style={[styles.actionBtn, { backgroundColor: '#10B981' }]}>
              <Text style={styles.actionText}>Generate Receipt PDF (PAID)</Text>
            </TouchableOpacity>
          ) : null}
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
            <TouchableOpacity onPress={handleShare} style={[styles.secondaryBtn, { flex: 1 }]}><Text style={styles.secondaryText}>Share LPO</Text></TouchableOpacity>
            <TouchableOpacity onPress={() => setShowShareDoc(true)} style={[styles.secondaryBtn, { flex: 1, borderColor: '#F59E0B' }]}><Text style={[styles.secondaryText, { color: '#F59E0B' }]}>Share File</Text></TouchableOpacity>
            <TouchableOpacity onPress={handleGeneratePdf} disabled={pdfBusy} style={[styles.secondaryBtn, { flex: 1 }]}>
              {pdfBusy ? <ActivityIndicator color="#FDF6E9" size="small" /> : <Text style={styles.secondaryText}>Download PDF</Text>}
            </TouchableOpacity>
          </View>
          <Text style={styles.hint}>Share LPO details as plain text or send the generated PDF.</Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.label}>HISTORY</Text>
          {lpo.history.map((h, i) => (
            <View key={i} style={{ flexDirection: 'row', gap: 10, marginTop: 8 }}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: '#FDF6E9', marginTop: 5 }} />
              <View style={{ flex: 1 }}>
                <Text style={styles.value}>{h.status} — {h.byName}</Text>
                <Text style={styles.meta}>{new Date(h.at).toLocaleString('en-GB')} • {h.note}</Text>
              </View>
            </View>
          ))}
        </View>
      </ScrollView>

      <Modal visible={showAction} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modal}>
            <ScrollView showsVerticalScrollIndicator={false}>
              <Text style={{ color: '#FDF6E9', fontSize: 17, fontWeight: '800' }}>{actionType} — {lpo.lpoNumber}</Text>
              <Text style={{ color: '#8AA99B', fontSize: 12, marginTop: 4 }}>Status will move to {actionType === 'Send' ? 'Sent' : actionType === 'Accept' ? 'Accepted' : actionType === 'Decline' ? 'Declined' : actionType}.</Text>
              {actionType === 'Delivered' ? (
                <>
                  <Text style={styles.label}>DELIVERY NOTE *</Text>
                  <TextInput style={[styles.input, { minHeight: 60, textAlignVertical: 'top' }]} placeholder="e.g. Delivered 20 cartons, signed by storekeeper" placeholderTextColor="#8AA99B" value={deliveryNote} onChangeText={setDeliveryNote} multiline />
                  <TouchableOpacity onPress={pickProof} style={styles.photoBtn}><Text style={styles.photoText}>{deliveryProofUri ? 'Change Delivery Proof Photo' : 'Add Delivery Proof Photo (Optional)'}</Text></TouchableOpacity>
                  {deliveryProofUri ? <Image source={{ uri: deliveryProofUri }} style={{ width: '100%', height: 140, borderRadius: 10, marginTop: 10 }} /> : null}
                </>
              ) : null}
              {actionType === 'Invoiced' ? (
                <>
                  <Text style={styles.label}>INVOICE NUMBER *</Text>
                  <TextInput style={styles.input} placeholder="e.g. INV-001" placeholderTextColor="#8AA99B" value={invoiceNumber} onChangeText={setInvoiceNumber} autoCapitalize="characters" />
                  <Text style={styles.label}>INVOICE AMOUNT</Text>
                  <TextInput style={styles.input} keyboardType="numeric" value={invoiceAmount} onChangeText={setInvoiceAmount} />
                  <TouchableOpacity onPress={pickInvoice} style={styles.photoBtn}><Text style={styles.photoText}>{invoiceUri ? 'Change Invoice Photo' : 'Add Invoice Photo (Optional)'}</Text></TouchableOpacity>
                  {invoiceUri ? <Image source={{ uri: invoiceUri }} style={{ width: '100%', height: 140, borderRadius: 10, marginTop: 10 }} /> : null}
                </>
              ) : null}
              {actionType === 'Paid' ? (
                <>
                  <Text style={styles.label}>PAYMENT METHOD *</Text>
                  <TextInput style={styles.input} placeholder="Transfer / Cash" placeholderTextColor="#8AA99B" value={paymentMethod} onChangeText={setPaymentMethod} />
                  <Text style={styles.label}>PAYMENT REFERENCE (Optional)</Text>
                  <TextInput style={styles.input} placeholder="e.g. Transfer ref" placeholderTextColor="#8AA99B" value={paymentReference} onChangeText={setPaymentReference} />
                </>
              ) : null}
              <Text style={styles.label}>NOTE (Optional)</Text>
              <TextInput style={[styles.input, { minHeight: 50, textAlignVertical: 'top' }]} placeholder="e.g. Confirmed by phone" placeholderTextColor="#8AA99B" value={actionNote} onChangeText={setActionNote} multiline />
              <Text style={[styles.label, { color: '#FBBF24' }]}>TYPE YOUR FULL NAME TO APPROVE *</Text>
              <TextInput style={[styles.input, { borderColor: '#F59E0B' }]} placeholder="Type your full name" placeholderTextColor="#8AA99B" value={approvalName} onChangeText={setApprovalName} autoCapitalize="words" />
              <View style={{ flexDirection: 'row', gap: 10, marginTop: 20 }}>
                <TouchableOpacity onPress={() => setShowAction(false)} style={[styles.primaryBtn, { flex: 1, backgroundColor: '#1E3A30' }]}><Text style={styles.primaryText}>Cancel</Text></TouchableOpacity>
                <TouchableOpacity onPress={doAction} disabled={actionBusy} style={[styles.primaryBtn, { flex: 1, backgroundColor: '#FDF6E9' }]}>{actionBusy ? <ActivityIndicator color="#0B3B2E" /> : <Text style={[styles.primaryText, { color: '#0B3B2E' }]}>Confirm {actionType}</Text>}</TouchableOpacity>
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>
      <ShareDocumentModal
        visible={showShareDoc}
        onClose={() => setShowShareDoc(false)}
        docType="LPO"
        orderId={lpo.lpoNumber}
        amount={lpo.grandTotal}
        currencySymbol={lpo.currencySymbol}
        defaultRecipientName={lpo.supplierName}
        defaultRecipientPhone={lpo.supplierPhone}
        defaultRecipientEmail={lpo.supplierEmail}
        defaultNote={`LPO ${lpo.lpoNumber} - ${lpo.currencySymbol}${lpo.grandTotal.toLocaleString('en-GB')}`}
        generatedPdfLabel={`Use LPO PDF (${lpo.lpoNumber})`}
        onGeneratePdfUri={async () => {
          const itemsHtml = lpo.items
            .map((it, i) => `<tr><td style="padding:8px;border-bottom:1px solid #eee;">${i + 1}</td><td style="padding:8px;border-bottom:1px solid #eee;">${it.name}${it.size ? ` (${it.size})` : ''}</td><td style="padding:8px;border-bottom:1px solid #eee;text-align:center;">${it.quantity}</td><td style="padding:8px;border-bottom:1px solid #eee;text-align:right;">${lpo.currencySymbol}${it.unitPrice.toLocaleString('en-GB')}</td><td style="padding:8px;border-bottom:1px solid #eee;text-align:right;">${lpo.currencySymbol}${it.total.toLocaleString('en-GB')}</td></tr>`)
            .join('');
          const html = `<html><head><meta charset="utf-8" /></head><body style="font-family:Arial;padding:24px;color:#111;"><h2>LOCAL PURCHASE ORDER ${lpo.lpoNumber}</h2><div>Buyer: ${lpo.buyerName} | Supplier: ${lpo.supplierName}</div><table style="width:100%;border-collapse:collapse;margin-top:16px;"><tbody>${itemsHtml}</tbody></table><div style="text-align:right;margin-top:12px;"><strong>Grand Total: ${lpo.currencySymbol}${lpo.grandTotal.toLocaleString('en-GB')}</strong></div></body></html>`;
          const { uri } = await Print.printToFileAsync({ html });
          return { uri, fileName: `${lpo.lpoNumber}.pdf` };
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F241D' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12, backgroundColor: '#0B3B2E' },
  headerTitle: { color: '#FDF6E9', fontSize: 17, fontWeight: '800' },
  card: { backgroundColor: '#1E3A30', padding: 14, borderRadius: 12, borderWidth: 1, borderColor: '#2A4A3E', marginBottom: 12 },
  statusText: { color: '#FDF6E9', fontSize: 16, fontWeight: '800' },
  dateText: { color: '#8AA99B', fontSize: 12 },
  companyName: { color: '#FDF6E9', fontSize: 18, fontWeight: '800' },
  companyMeta: { color: '#8AA99B', fontSize: 12, marginTop: 2 },
  label: { color: '#8AA99B', fontSize: 11, fontWeight: '700', letterSpacing: 0.5, marginBottom: 6 },
  value: { color: '#FDF6E9', fontSize: 14, fontWeight: '700', marginTop: 3 },
  meta: { color: '#8AA99B', fontSize: 12, marginTop: 3, lineHeight: 17 },
  itemRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 8, marginTop: 6 },
  actionBtn: { paddingVertical: 13, borderRadius: 10, alignItems: 'center', marginTop: 8 },
  actionText: { fontWeight: '800', fontSize: 14 },
  secondaryBtn: { backgroundColor: '#0B3B2E', paddingVertical: 11, borderRadius: 10, alignItems: 'center', borderWidth: 1, borderColor: '#2A4A3E' },
  secondaryText: { color: '#FDF6E9', fontWeight: '700', fontSize: 13 },
  hint: { color: '#8AA99B', fontSize: 11, marginTop: 8, lineHeight: 16 },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.8)', justifyContent: 'flex-end' },
  modal: { backgroundColor: '#0B3B2E', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 40, maxHeight: '92%' },
  input: { backgroundColor: '#1E3A30', color: '#FFFFFF', paddingHorizontal: 14, paddingVertical: 12, borderRadius: 10, borderWidth: 1, borderColor: '#2A4A3E', fontSize: 15 },
  photoBtn: { backgroundColor: '#1E3A30', paddingVertical: 11, borderRadius: 10, alignItems: 'center', borderWidth: 1, borderColor: '#2A4A3E', marginTop: 10 },
  photoText: { color: '#FDF6E9', fontWeight: '700', fontSize: 12 },
  primaryBtn: { paddingVertical: 14, borderRadius: 12, alignItems: 'center' },
  primaryText: { color: '#fff', fontWeight: '700' },
});