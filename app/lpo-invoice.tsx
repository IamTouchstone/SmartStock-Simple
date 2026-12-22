// app/lpo-invoice.tsx - Supplier Invoice + Buyer Receipt Generator
// Opened from LPO Detail. Type: invoice (supplier -> buyer) or receipt (buyer -> supplier after Paid)
// Invoice: uses LPO items + totals. Receipt: adds PAID stamp + payment details.
// Both can be shared via WhatsApp with one tap.
import React, { useState, useEffect } from 'react';
import { View, Text, TouchableOpacity, ScrollView, StyleSheet, Alert, ActivityIndicator, TextInput, Share } from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import * as FileSystem from 'expo-file-system/legacy';
import { Ionicons } from '@expo/vector-icons';
import { getLpoById, changeLpoStatus, Lpo } from '../services/lpoService';
import ShareDocumentModal from '../components/ShareDocumentModal';

export default function LpoInvoiceScreen() {
  const router = useRouter();
  const { id, mode } = useLocalSearchParams<{ id: string; mode: string }>();
  const isReceipt = mode === 'receipt';
  const [lpo, setLpo] = useState<Lpo | null>(null);
  const [loading, setLoading] = useState(true);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [approvalName, setApprovalName] = useState('');
  // Supplier details for invoice header - supplier can edit their own details here
  const [supplierName, setSupplierName] = useState('');
  const [supplierPhone, setSupplierPhone] = useState('');
  const [supplierEmail, setSupplierEmail] = useState('');
  const [supplierAddress, setSupplierAddress] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceNote, setInvoiceNote] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('');
  const [paymentReference, setPaymentReference] = useState('');
  const [showShareDoc, setShowShareDoc] = useState(false);

  useEffect(() => {
    (async () => {
      if (!id) return;
      try {
        const found = await getLpoById(String(id));
        setLpo(found);
        if (found) {
          setSupplierName(found.supplierName || '');
          setSupplierPhone(found.supplierPhone || '');
          setSupplierEmail(found.supplierEmail || '');
          setSupplierAddress(found.supplierAddress || '');
          setInvoiceNumber(found.invoiceNumber || `INV-${found.lpoNumber}`);
          setPaymentMethod(found.paymentMethod || '');
          setPaymentReference(found.paymentReference || '');
        }
      } catch (e) {
        console.log('invoice load error', e);
      } finally {
        setLoading(false);
      }
    })();
  }, [id]);

  const buildInvoiceHtml = () => {
    if (!lpo) return '';
    const itemsHtml = lpo.items
      .map(
        (it, i) =>
          `<tr><td style="padding:8px;border-bottom:1px solid #eee;">${i + 1}</td><td style="padding:8px;border-bottom:1px solid #eee;">${it.name}${it.size ? ` (${it.size})` : ''}</td><td style="padding:8px;border-bottom:1px solid #eee;text-align:center;">${it.quantity}</td><td style="padding:8px;border-bottom:1px solid #eee;text-align:right;">${lpo.currencySymbol}${it.unitPrice.toLocaleString('en-GB')}</td><td style="padding:8px;border-bottom:1px solid #eee;text-align:right;">${lpo.currencySymbol}${it.total.toLocaleString('en-GB')}</td></tr>`
      )
      .join('');
    const title = isReceipt ? 'RECEIPT' : 'INVOICE';
    const stamp = isReceipt
      ? `<div style="display:inline-block;border:3px solid #10B981;color:#10B981;font-weight:800;padding:6px 14px;border-radius:8px;transform:rotate(-8deg);margin-top:10px;">PAID</div>`
      : `<div style="margin-top:10px;color:#DC2626;font-weight:700;">Amount Due: ${lpo.currencySymbol}${lpo.grandTotal.toLocaleString('en-GB')}</div>`;
    const paymentBlock = isReceipt
      ? `<div style="margin-top:16px;background:#ECFDF5;padding:12px;border-radius:8px;"><strong>Payment Received</strong><br/>Method: ${paymentMethod || lpo.paymentMethod || '-'}<br/>Reference: ${paymentReference || lpo.paymentReference || '-'}<br/>Date: ${lpo.paymentDate || new Date().toISOString().slice(0, 10)}<br/>Invoice: ${invoiceNumber}</div>`
      : `<div style="margin-top:16px;"><strong>Payment Terms:</strong> ${lpo.paymentTerms}<br/><strong>Delivery:</strong> ${lpo.deliveryDate || '-'} — ${lpo.deliveryLocation}</div>`;
    return `<html><head><meta charset="utf-8" /></head><body style="font-family:Arial;padding:24px;color:#111;"><div style="display:flex;justify-content:space-between;"><div><h1 style="margin:0;font-size:28px;">${title}</h1><div style="color:#666;font-size:13px;">${invoiceNumber} • LPO: ${lpo.lpoNumber}</div>${stamp}</div><div style="text-align:right;font-size:13px;">Date: ${new Date().toLocaleDateString('en-GB')}<br/>LPO Date: ${new Date(lpo.createdAt).toLocaleDateString('en-GB')}</div></div><div style="margin-top:20px;display:flex;gap:16px;"><div style="flex:1;background:#f8f8f8;padding:12px;border-radius:8px;"><strong>From (Supplier):</strong><br/>${supplierName}<br/>${supplierAddress}<br/>${supplierPhone} ${supplierEmail ? '• ' + supplierEmail : ''}</div><div style="flex:1;background:#f8f8f8;padding:12px;border-radius:8px;"><strong>To (Buyer):</strong><br/>${lpo.buyerName}<br/>${lpo.buyerAddress || ''}<br/>${lpo.buyerPhone || ''} ${lpo.buyerEmail ? '• ' + lpo.buyerEmail : ''}</div></div><table style="width:100%;border-collapse:collapse;margin-top:16px;"><thead><tr><th style="text-align:left;padding:8px;border-bottom:2px solid #111;">#</th><th style="text-align:left;padding:8px;border-bottom:2px solid #111;">Item</th><th style="text-align:center;padding:8px;border-bottom:2px solid #111;">Qty</th><th style="text-align:right;padding:8px;border-bottom:2px solid #111;">Unit Price</th><th style="text-align:right;padding:8px;border-bottom:2px solid #111;">Total</th></tr></thead><tbody>${itemsHtml}</tbody></table><div style="text-align:right;margin-top:12px;">Subtotal: ${lpo.currencySymbol}${lpo.subtotal.toLocaleString('en-GB')}<br/>Delivery: ${lpo.currencySymbol}${lpo.deliveryFee.toLocaleString('en-GB')}<br/>Discount: -${lpo.currencySymbol}${lpo.discount.toLocaleString('en-GB')}<br/><strong style="font-size:16px;">${isReceipt ? 'Amount Paid' : 'Grand Total'}: ${lpo.currencySymbol}${lpo.grandTotal.toLocaleString('en-GB')}</strong></div>${paymentBlock}${invoiceNote ? `<div style="margin-top:12px;"><strong>Note:</strong> ${invoiceNote}</div>` : ''}<div style="margin-top:28px;display:flex;justify-content:space-between;font-size:13px;"><div>Supplier Signature:<br/><br/>___________________<br/>${approvalName || supplierName}</div><div>Buyer Signature:<br/><br/>___________________</div></div><div style="margin-top:20px;color:#888;font-size:11px;">This ${isReceipt ? 'receipt confirms payment for' : 'invoice is for'} LPO ${lpo.lpoNumber}. ${isReceipt ? 'Thank you for your payment.' : 'Please pay according to payment terms.'}</div></body></html>`;
  };

  const handleGenerateAndShare = async () => {
    if (!lpo) return;
    if (!approvalName.trim()) {
      Alert.alert('Approval required', 'Type your full name to approve this document.');
      return;
    }
    if (!isReceipt && !invoiceNumber.trim()) {
      Alert.alert('Validation', 'Enter invoice number.');
      return;
    }
    setPdfBusy(true);
    try {
      const { uri } = await Print.printToFileAsync({ html: buildInvoiceHtml() });
      const safeName = `${String(invoiceNumber || lpo.lpoNumber || 'document').replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf`;
      const targetUri = `${FileSystem.cacheDirectory}${safeName}`;
      if (uri.startsWith('http://') || uri.startsWith('https://')) {
        await FileSystem.downloadAsync(uri, targetUri);
      } else {
        await FileSystem.copyAsync({ from: uri, to: targetUri });
      }
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(targetUri, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf', dialogTitle: `${isReceipt ? 'Receipt' : 'Invoice'} ${invoiceNumber}` });
      } else {
        Alert.alert('PDF Created', targetUri);
      }
    } catch (e: any) {
      Alert.alert('PDF Error', e?.message || 'Could not create PDF.');
    } finally {
      setPdfBusy(false);
    }
  };

  const handleSaveInvoiceToLpo = async () => {
    if (!lpo) return;
    if (!approvalName.trim()) {
      Alert.alert('Approval required', 'Type your full name to approve this invoice.');
      return;
    }
    if (!invoiceNumber.trim()) {
      Alert.alert('Validation', 'Enter invoice number.');
      return;
    }
    // Only supplier can move Delivered -> Invoiced. If already Invoiced/Paid, just save details locally via status call is blocked, so we only do it when Delivered.
    if (lpo.status !== 'Delivered') {
      Alert.alert('Already saved', `This LPO is already ${lpo.status}. You can still Generate + Share the PDF above.`);
      return;
    }
    setSaving(true);
    try {
      const res = await changeLpoStatus(lpo.id, {
        to: 'Invoiced',
        byName: approvalName,
        note: `Invoice ${invoiceNumber} generated by supplier - ${approvalName}`,
        invoiceNumber,
        invoiceAmount: lpo.grandTotal,
      });
      if (!res.success) {
        Alert.alert('Error', res.error || 'Could not save invoice.');
        return;
      }
      setLpo(res.lpo || null);
      Alert.alert('Invoice Saved', `Invoice ${invoiceNumber} saved and LPO is now Invoiced. Share the PDF with buyer.`, [{ text: 'OK', onPress: () => router.back() }]);
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'Could not save.');
    } finally {
      setSaving(false);
    }
  };

  const handleShareText = async () => {
    if (!lpo) return;
    try {
      await Share.share({ message: `${isReceipt ? 'Receipt' : 'Invoice'} ${invoiceNumber} for LPO ${lpo.lpoNumber}\nFrom: ${supplierName}\nTo: ${lpo.buyerName}\nTotal: ${lpo.currencySymbol}${lpo.grandTotal.toLocaleString('en-GB')}\n${isReceipt ? `Paid via ${paymentMethod} ${paymentReference ? `• Ref: ${paymentReference}` : ''}` : `Payment Terms: ${lpo.paymentTerms}`}\nGenerate PDF in SmartStock or ask supplier/buyer to resend PDF.`, title: `${isReceipt ? 'Receipt' : 'Invoice'} ${invoiceNumber}` });
    } catch {}
  };
    if (loading) {
    return (
      <View style={[styles.container, { justifyContent: 'center', alignItems: 'center' }]}>
        <ActivityIndicator color="#FDF6E9" size="large" />
        <Text style={{ color: '#8AA99B', marginTop: 12 }}>Loading...</Text>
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

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()}><Ionicons name="arrow-back-outline" size={22} color="#FDF6E9" /></TouchableOpacity>
        <Text style={styles.headerTitle}>{isReceipt ? 'Receipt' : 'Supplier Invoice'} — {lpo.lpoNumber}</Text>
        <View style={{ width: 22 }} />
      </View>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 100 }} showsVerticalScrollIndicator={false}>
        <View style={styles.card}>
          <Text style={styles.label}>{isReceipt ? 'RECEIPT' : 'INVOICE'} — {isReceipt ? 'BUYER SENDS TO SUPPLIER AFTER PAID' : 'SUPPLIER SENDS TO BUYER AFTER DELIVERED'}</Text>
          <Text style={styles.value}>LPO: {lpo.lpoNumber} • Status: {lpo.status}</Text>
          <Text style={styles.meta}>Items + totals are auto-filled from LPO. You cannot change totals here — they must match LPO, to avoid cheating.</Text>
        </View>

        <Text style={styles.label}>SUPPLIER NAME *</Text>
        <TextInput style={styles.input} value={supplierName} onChangeText={setSupplierName} placeholder="Supplier name" placeholderTextColor="#8AA99B" />
        <Text style={styles.label}>SUPPLIER PHONE</Text>
        <TextInput style={styles.input} value={supplierPhone} onChangeText={setSupplierPhone} placeholder="0803..." placeholderTextColor="#8AA99B" keyboardType="phone-pad" />
        <Text style={styles.label}>SUPPLIER EMAIL</Text>
        <TextInput style={styles.input} value={supplierEmail} onChangeText={setSupplierEmail} placeholder="supplier@email.com" placeholderTextColor="#8AA99B" keyboardType="email-address" autoCapitalize="none" />
        <Text style={styles.label}>SUPPLIER ADDRESS</Text>
        <TextInput style={[styles.input, { minHeight: 50, textAlignVertical: 'top' }]} value={supplierAddress} onChangeText={setSupplierAddress} placeholder="Supplier address" placeholderTextColor="#8AA99B" multiline />
        <Text style={styles.label}>{isReceipt ? 'RECEIPT NUMBER' : 'INVOICE NUMBER'} *</Text>
        <TextInput style={styles.input} value={invoiceNumber} onChangeText={setInvoiceNumber} placeholder="INV-LPO-2026-001" placeholderTextColor="#8AA99B" autoCapitalize="characters" />

        <View style={styles.card}>
          <Text style={styles.label}>ITEMS ({lpo.items.length}) — FROM LPO, CANNOT EDIT HERE</Text>
          {lpo.items.map((it, i) => (
            <View key={it.id} style={styles.itemRow}>
              <Text style={[styles.value, { flex: 1 }]}>{i + 1}. {it.name}{it.size ? ` (${it.size})` : ''}</Text>
              <Text style={styles.meta}>{it.quantity} x {lpo.currencySymbol}{it.unitPrice.toLocaleString('en-GB')}</Text>
              <Text style={styles.value}>{lpo.currencySymbol}{it.total.toLocaleString('en-GB')}</Text>
            </View>
          ))}
          <View style={[styles.itemRow, { borderTopWidth: 1, borderTopColor: '#2A4A3E', marginTop: 8, paddingTop: 8 }]}>
            <Text style={styles.value}>Grand Total</Text>
            <Text style={[styles.value, { fontSize: 16 }]}>{lpo.currencySymbol}{lpo.grandTotal.toLocaleString('en-GB')}</Text>
          </View>
        </View>

        {isReceipt ? (
          <>
            <Text style={styles.label}>PAYMENT METHOD</Text>
            <TextInput style={styles.input} value={paymentMethod} onChangeText={setPaymentMethod} placeholder="Transfer / Cash" placeholderTextColor="#8AA99B" />
            <Text style={styles.label}>PAYMENT REFERENCE</Text>
            <TextInput style={styles.input} value={paymentReference} onChangeText={setPaymentReference} placeholder="Transfer ref" placeholderTextColor="#8AA99B" />
          </>
        ) : null}
        <Text style={styles.label}>NOTE (Optional)</Text>
        <TextInput style={[styles.input, { minHeight: 50, textAlignVertical: 'top' }]} value={invoiceNote} onChangeText={setInvoiceNote} placeholder={isReceipt ? 'e.g. Thank you for your payment' : 'e.g. Thank you for your business, pay within 7 days'} placeholderTextColor="#8AA99B" multiline />

        <Text style={[styles.label, { color: '#FBBF24' }]}>TYPE YOUR FULL NAME TO APPROVE *</Text>
        <TextInput style={[styles.input, { borderColor: '#F59E0B' }]} placeholder="Type your full name" placeholderTextColor="#8AA99B" value={approvalName} onChangeText={setApprovalName} autoCapitalize="words" />

        <TouchableOpacity onPress={handleGenerateAndShare} disabled={pdfBusy} style={[styles.primaryBtn, { backgroundColor: '#FDF6E9', marginTop: 16 }]}>
          {pdfBusy ? <ActivityIndicator color="#0B3B2E" /> : <Text style={[styles.primaryText, { color: '#0B3B2E' }]}>Generate + Share {isReceipt ? 'Receipt' : 'Invoice'} PDF</Text>}
        </TouchableOpacity>
        {!isReceipt ? (
          <TouchableOpacity onPress={handleSaveInvoiceToLpo} disabled={saving} style={[styles.primaryBtn, { backgroundColor: '#A78BFA', marginTop: 10 }]}>
            {saving ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>Save Invoice to LPO (Delivered → Invoiced)</Text>}
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity onPress={() => setShowShareDoc(true)} style={[styles.primaryBtn, { backgroundColor: '#F59E0B', marginTop: 10 }]}>
          <Text style={[styles.primaryText, { color: '#0B3B2E' }]}>Send {isReceipt ? 'Receipt' : 'Invoice'} via SmartStock / WhatsApp / SMS / Email</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={handleShareText} style={[styles.primaryBtn, { backgroundColor: '#1E3A30', marginTop: 10, borderWidth: 1, borderColor: '#2A4A3E' }]}><Text style={styles.primaryText}>Share as Text (WhatsApp)</Text></TouchableOpacity>
        <Text style={styles.hint}>Supplier generates Invoice after Delivered. Buyer generates Receipt after Paid. Both are PDFs you can send on WhatsApp.</Text>
      </ScrollView>
      <ShareDocumentModal
        visible={showShareDoc}
        onClose={() => setShowShareDoc(false)}
        docType={isReceipt ? 'Receipt' : 'Invoice'}
        invoiceId={invoiceNumber}
        orderId={lpo.lpoNumber}
        amount={lpo.grandTotal}
        currencySymbol={lpo.currencySymbol}
        defaultRecipientName={isReceipt ? supplierName : lpo.buyerName}
        defaultRecipientPhone={isReceipt ? supplierPhone : lpo.buyerPhone}
        defaultRecipientEmail={isReceipt ? supplierEmail : lpo.buyerEmail}
        defaultNote={invoiceNote || `${isReceipt ? 'Receipt' : 'Invoice'} ${invoiceNumber} for ${lpo.lpoNumber}`}
        generatedPdfLabel={`Use ${isReceipt ? 'Receipt' : 'Invoice'} PDF (${invoiceNumber})`}
        onGeneratePdfUri={async () => {
          const { uri } = await Print.printToFileAsync({ html: buildInvoiceHtml() });
          return { uri, fileName: `${invoiceNumber || lpo.lpoNumber}.pdf` };
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F241D' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12, backgroundColor: '#0B3B2E' },
  headerTitle: { color: '#FDF6E9', fontSize: 15, fontWeight: '800', flex: 1, textAlign: 'center' },
  card: { backgroundColor: '#1E3A30', padding: 14, borderRadius: 12, borderWidth: 1, borderColor: '#2A4A3E', marginBottom: 12, marginTop: 4 },
  label: { color: '#8AA99B', fontSize: 11, fontWeight: '700', letterSpacing: 0.5, marginBottom: 6, marginTop: 12 },
  value: { color: '#FDF6E9', fontSize: 14, fontWeight: '700', marginTop: 3 },
  meta: { color: '#8AA99B', fontSize: 12, marginTop: 3, lineHeight: 17 },
  input: { backgroundColor: '#1E3A30', color: '#FFFFFF', paddingHorizontal: 14, paddingVertical: 12, borderRadius: 10, borderWidth: 1, borderColor: '#2A4A3E', fontSize: 15 },
  itemRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 8, marginTop: 6 },
  primaryBtn: { paddingVertical: 14, borderRadius: 12, alignItems: 'center' },
  primaryText: { color: '#fff', fontWeight: '700' },
  hint: { color: '#8AA99B', fontSize: 11, marginTop: 10, lineHeight: 16 },
});