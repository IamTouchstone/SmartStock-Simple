import React, { useState, useCallback, useMemo } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  TextInput,
  StyleSheet,
  Alert,
  ActivityIndicator,
  Modal,
  FlatList,
  Image,
  Linking,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useRouter, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import { getAuthSession, getInventory, getCompanySettings, formatShareFileSize, getSignedDocumentUrl } from '../services/inventoryService';
import {
  listInvoices,
  listPaymentReceipts,
  saveInvoiceDraft,
  issueInvoice,
  correctIssuedInvoice,
  createPaymentReceipt,
  syncPendingInvoiceDrafts,
  calculateInvoiceTotals,
  validateAttachmentSelection,
  hasRealUploadedAttachment,
  InvoiceRecord,
  PaymentReceiptRecord,
  InvoiceLineItem,
  PendingAttachmentFile,
} from '../services/documentService';
import {
  exportBusinessDocument,
  printBusinessDocument,
  shareExportedBusinessDocument,
  saveExportedBusinessDocument,
  DocumentExportFormat,
  BusinessHeaderInfo,
} from '../services/documentExportService';
import ShareDocumentModal from '../components/ShareDocumentModal';

type TabMode = 'invoices' | 'receipts';
const PAYMENT_METHODS = ['Cash', 'Bank Transfer', 'POS / Card', 'Mobile Money', 'Cheque'];

export default function DocumentsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<TabMode>('invoices');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [orgId, setOrgId] = useState('');
  const [currencySymbol, setCurrencySymbol] = useState('₦');
  const [userName, setUserName] = useState('');
  const [branchName, setBranchName] = useState('Main Warehouse');
  const [bizInfo, setBizInfo] = useState<BusinessHeaderInfo>({ businessName: 'SmartStock Business' });

  const [invoices, setInvoices] = useState<InvoiceRecord[]>([]);
  const [receipts, setReceipts] = useState<PaymentReceiptRecord[]>([]);

  // Invoice Editor Modal
  const [showInvEditor, setShowInvEditor] = useState(false);
  const [editingInvId, setEditingInvId] = useState<string | undefined>(undefined);
  const [invCustomerName, setInvCustomerName] = useState('');
  const [invCustomerPhone, setInvCustomerPhone] = useState('');
  const [invCustomerEmail, setInvCustomerEmail] = useState('');
  const [invCustomerAddr, setInvCustomerAddr] = useState('');
  const [invDate, setInvDate] = useState(new Date().toISOString().slice(0, 10));
  const [invDueDate, setInvDueDate] = useState('');
  const [invDiscount, setInvDiscount] = useState('0');
  const [invTaxRate, setInvTaxRate] = useState('0');
  const [invNotes, setInvNotes] = useState('');
  const [invApprover, setInvApprover] = useState('');
  const [invItems, setInvItems] = useState<InvoiceLineItem[]>([]);
  const [invAttachment, setInvAttachment] = useState<PendingAttachmentFile | null>(null);
  const [invExistingAttUrl, setInvExistingAttUrl] = useState<string | null>(null);
  const [invExistingAttName, setInvExistingAttName] = useState<string | null>(null);
  const [invExistingAttType, setInvExistingAttType] = useState<string | null>(null);
  const [invExistingAttSize, setInvExistingAttSize] = useState<number | null>(null);

  // Add Item / Inventory Picker
  const [newDesc, setNewDesc] = useState('');
  const [newQty, setNewQty] = useState('1');
  const [newPrice, setNewPrice] = useState('0');
  const [showInvPicker, setShowInvPicker] = useState(false);
  const [inventory, setInventory] = useState<any[]>([]);
  const [invSearch, setInvSearch] = useState('');

  // Preview / Detail Modal
  const [selectedInvoice, setSelectedInvoice] = useState<InvoiceRecord | null>(null);
  const [selectedReceipt, setSelectedReceipt] = useState<PaymentReceiptRecord | null>(null);

  // Correction Modal
  const [showCorrection, setShowCorrection] = useState(false);
  const [corrReason, setCorrReason] = useState('');
  const [corrApprover, setCorrApprover] = useState('');
  const [corrDiscount, setCorrDiscount] = useState('0');
  const [corrTaxRate, setCorrTaxRate] = useState('0');

  // Receipt Modal
  const [showRcptModal, setShowRcptModal] = useState(false);
  const [rcptInvoice, setRcptInvoice] = useState<InvoiceRecord | null>(null);
  const [rcptPayerName, setRcptPayerName] = useState('');
  const [rcptPayerPhone, setRcptPayerPhone] = useState('');
  const [rcptAmount, setRcptAmount] = useState('');
  const [rcptExpectedTotal, setRcptExpectedTotal] = useState('');
  const [rcptMethod, setRcptMethod] = useState(PAYMENT_METHODS[0]);
  const [rcptDate, setRcptDate] = useState(new Date().toISOString().slice(0, 10));
  const [rcptRef, setRcptRef] = useState('');
  const [rcptNotes, setRcptNotes] = useState('');
  const [rcptRecorder, setRcptRecorder] = useState('');
  const [rcptAttachment, setRcptAttachment] = useState<PendingAttachmentFile | null>(null);

  // ShareDocumentModal
  const [shareTarget, setShareTarget] = useState<{
    kind: 'invoice' | 'receipt';
    doc: InvoiceRecord | PaymentReceiptRecord;
  } | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const { user } = await getAuthSession();
      if (!user) {
        router.replace('/phone-login');
        return;
      }
      const oid = user.org_id || '';
      setOrgId(oid);
      setCurrencySymbol(user.currency_symbol || '₦');
      setUserName(user.fullName || user.name || '');
      setBranchName(user.assigned_branch || user.branch || 'Main Warehouse');

      const cs = await getCompanySettings(oid).catch(() => null);
      setBizInfo({
        businessName: cs?.companyName || user.org_name || 'SmartStock Business',
        address: cs?.address || '',
        phone: cs?.phone || user.phone || '',
        email: cs?.email || user.email || '',
        branch: user.assigned_branch || user.branch || 'Main Warehouse',
      });

      await syncPendingInvoiceDrafts(oid).catch(() => {});
      const [invList, rcptList] = await Promise.all([
        listInvoices(oid),
        listPaymentReceipts(oid),
      ]);
      setInvoices(invList);
      setReceipts(rcptList);
    } finally {
      setLoading(false);
    }
  }, [router]);

  useFocusEffect(
    useCallback(() => {
      loadAll();
    }, [loadAll])
  );

  const editorTotals = useMemo(
    () => calculateInvoiceTotals(invItems, Number(invDiscount) || 0, Number(invTaxRate) || 0),
    [invItems, invDiscount, invTaxRate]
  );

  const openNewInvoice = () => {
    setEditingInvId(undefined);
    setInvCustomerName('');
    setInvCustomerPhone('');
    setInvCustomerEmail('');
    setInvCustomerAddr('');
    const today = new Date();
    const due = new Date(today.getTime() + 7 * 86400000);
    setInvDate(today.toISOString().slice(0, 10));
    setInvDueDate(due.toISOString().slice(0, 10));
    setInvDiscount('0');
    setInvTaxRate('0');
    setInvNotes('');
    setInvApprover(userName);
    setInvItems([]);
    setInvAttachment(null);
    setInvExistingAttUrl(null);
    setInvExistingAttName(null);
    setInvExistingAttType(null);
    setInvExistingAttSize(null);
    setShowInvEditor(true);
  };

  const openEditDraft = (inv: InvoiceRecord) => {
    if (inv.status !== 'Draft') {
      Alert.alert('Issued Invoice Locked', 'Issued invoices cannot be edited directly. Use "Record Correction" to preserve an audit trail.');
      return;
    }
    setEditingInvId(inv.id);
    setInvCustomerName(inv.customerName);
    setInvCustomerPhone(inv.customerPhone || '');
    setInvCustomerEmail(inv.customerEmail || '');
    setInvCustomerAddr(inv.customerAddress || '');
    setInvDate(inv.invoiceDate || new Date().toISOString().slice(0, 10));
    setInvDueDate(inv.dueDate || '');
    setInvDiscount(String(inv.discount || 0));
    setInvTaxRate(String(inv.taxRate || 0));
    setInvNotes(inv.notes || '');
    setInvApprover(userName);
    setInvItems(inv.items || []);
    setInvAttachment(null);
    setInvExistingAttUrl(inv.attachmentUrl || null);
    setInvExistingAttName(inv.attachmentName || null);
    setInvExistingAttType(inv.attachmentType || null);
    setInvExistingAttSize(inv.attachmentSize || null);
    setSelectedInvoice(null);
    setShowInvEditor(true);
  };

  const pickAttachmentFile = async (onPicked: (file: PendingAttachmentFile) => void) => {
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (res.canceled || !res.assets?.length) return;
      const asset = res.assets[0];
      const name = asset.name || 'attachment';
      const lower = name.toLowerCase();
      const mime = String(
        asset.mimeType ||
          (lower.endsWith('.pdf')
            ? 'application/pdf'
            : lower.endsWith('.png')
              ? 'image/png'
              : lower.endsWith('.webp')
                ? 'image/webp'
                : 'image/jpeg')
      ).toLowerCase();
      let size = Number(asset.size) || 0;
      if (size <= 0) {
        try {
          const resp = await fetch(asset.uri);
          const blob = await resp.blob();
          size = Number(blob?.size) || 0;
        } catch {}
      }
      const err = validateAttachmentSelection({ name, type: mime, size });
      if (err) {
        Alert.alert('Invalid Attachment', err);
        return;
      }
      onPicked({ uri: asset.uri, name, type: mime, size });
    } catch (e: any) {
      Alert.alert('File Picker Error', e?.message || 'Could not pick file.');
    }
  };

  const addManualLineItem = () => {
    const q = Number(newQty) || 0;
    const p = Number(newPrice) || 0;
    if (!newDesc.trim() || q <= 0) {
      Alert.alert('Invalid Item', 'Enter description and quantity > 0.');
      return;
    }
    setInvItems((prev) => [
      ...prev,
      {
        id: `li-${Date.now()}-${prev.length + 1}`,
        description: newDesc.trim(),
        quantity: q,
        unitPrice: p,
        total: Math.round(q * p * 100) / 100,
      },
    ]);
    setNewDesc('');
    setNewQty('1');
    setNewPrice('0');
  };

  const openInventoryPicker = async () => {
    setShowInvPicker(true);
    try {
      const list = await getInventory(orgId);
      setInventory(list || []);
    } catch {}
  };

  const handleSaveDraft = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await saveInvoiceDraft({
        id: editingInvId,
        org_id: orgId,
        branch: branchName,
        customerName: invCustomerName,
        customerPhone: invCustomerPhone,
        customerEmail: invCustomerEmail,
        customerAddress: invCustomerAddr,
        invoiceDate: invDate,
        dueDate: invDueDate,
        currencySymbol,
        items: invItems,
        discount: Number(invDiscount) || 0,
        taxRate: Number(invTaxRate) || 0,
        notes: invNotes,
        pendingAttachment: invAttachment,
        attachmentUrl: !invAttachment ? invExistingAttUrl : undefined,
        attachmentName: !invAttachment ? invExistingAttName : undefined,
        attachmentType: !invAttachment ? invExistingAttType : undefined,
        attachmentSize: !invAttachment ? invExistingAttSize : undefined,
      });
      if (!res.success) {
        Alert.alert('Could Not Save Draft', res.error || 'Error saving draft.');
        return;
      }
      const hasAtt = !!res.invoice?.attachmentUrl;
      Alert.alert(
        res.offline ? 'Saved Offline (Draft)' : 'Draft Saved',
        res.offline
          ? 'Saved locally as a draft. It will sync when you reconnect.'
          : `Draft ${res.invoice?.invoiceNumber || ''} saved${hasAtt ? ' with attachment' : ''}.`
      );
      setShowInvEditor(false);
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const handleIssueInvoice = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await issueInvoice({
        id: editingInvId,
        org_id: orgId,
        branch: branchName,
        customerName: invCustomerName,
        customerPhone: invCustomerPhone,
        customerEmail: invCustomerEmail,
        customerAddress: invCustomerAddr,
        invoiceDate: invDate,
        dueDate: invDueDate,
        currencySymbol,
        items: invItems,
        discount: Number(invDiscount) || 0,
        taxRate: Number(invTaxRate) || 0,
        notes: invNotes,
        issuedByName: invApprover,
        pendingAttachment: invAttachment,
        attachmentUrl: !invAttachment ? invExistingAttUrl : undefined,
        attachmentName: !invAttachment ? invExistingAttName : undefined,
        attachmentType: !invAttachment ? invExistingAttType : undefined,
        attachmentSize: !invAttachment ? invExistingAttSize : undefined,
      });
      if (!res.success) {
        Alert.alert(res.offline ? 'Saved as Draft (Offline)' : 'Issue Failed', res.error || 'Could not issue invoice.');
        if (res.offline) {
          setShowInvEditor(false);
          await loadAll();
        }
        return;
      }
      const hasAtt = !!res.invoice?.attachmentUrl;
      Alert.alert('Invoice Issued', `Official Invoice ${res.invoice?.invoiceNumber} issued${hasAtt ? ' with attachment' : ''}.`);
      setShowInvEditor(false);
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const handleRecordCorrection = async () => {
    if (!selectedInvoice) return;
    if (!corrReason.trim() || !corrApprover.trim()) {
      Alert.alert('Required', 'Enter both correction reason and your full name.');
      return;
    }
    setBusy(true);
    try {
      const res = await correctIssuedInvoice({
        id: selectedInvoice.id,
        org_id: orgId,
        reason: corrReason.trim(),
        correctedByName: corrApprover.trim(),
        items: selectedInvoice.items,
        discount: Number(corrDiscount) || 0,
        taxRate: Number(corrTaxRate) || 0,
      });
      if (!res.success || !res.invoice) {
        Alert.alert('Correction Failed', res.error || 'Could not record correction.');
        return;
      }
      setSelectedInvoice(res.invoice);
      setShowCorrection(false);
      Alert.alert('Correction Recorded', `Audit trail updated on ${res.invoice.invoiceNumber}.`);
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const openReceiptForInvoice = (inv?: InvoiceRecord) => {
    setRcptInvoice(inv || null);
    setRcptPayerName(inv?.customerName || '');
    setRcptPayerPhone(inv?.customerPhone || '');
    setRcptAmount(inv ? String(inv.outstandingBalance) : '');
    setRcptExpectedTotal(inv ? String(inv.total) : '');
    setRcptMethod(PAYMENT_METHODS[0]);
    setRcptDate(new Date().toISOString().slice(0, 10));
    setRcptRef('');
    setRcptNotes('');
    setRcptRecorder(userName);
    setRcptAttachment(null);
    setSelectedInvoice(null);
    setShowRcptModal(true);
  };

  const handleCreateReceipt = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const amt = Number(rcptAmount) || 0;
      const expTotal = rcptInvoice ? rcptInvoice.total : (Number(rcptExpectedTotal) || amt);
      const res = await createPaymentReceipt({
        org_id: orgId,
        invoiceId: rcptInvoice?.id,
        invoiceNumber: rcptInvoice?.invoiceNumber,
        branch: branchName,
        payerName: rcptPayerName,
        payerPhone: rcptPayerPhone,
        currencySymbol,
        expectedTotal: expTotal,
        amountReceived: amt,
        paymentMethod: rcptMethod,
        paymentDate: rcptDate,
        paymentReference: rcptRef,
        items: rcptInvoice?.items,
        notes: rcptNotes,
        recordedByName: rcptRecorder,
        pendingAttachment: rcptAttachment,
      });
      if (!res.success || !res.receipt) {
        Alert.alert('Receipt Failed', res.error || 'Could not record payment receipt.');
        return;
      }
      const hasAtt = !!res.receipt.attachmentUrl;
      Alert.alert('Payment Receipt Created', `Receipt ${res.receipt.receiptNumber} recorded${hasAtt ? ' with attachment' : ''}.`);
      setShowRcptModal(false);
      setTab('receipts');
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const handleExport = async (
    doc: InvoiceRecord | PaymentReceiptRecord,
    kind: 'invoice' | 'receipt',
    format: DocumentExportFormat,
    action: 'save' | 'share'
  ) => {
    setBusy(true);
    try {
      const file = await exportBusinessDocument(doc, kind, format, bizInfo);
      if (action === 'share') {
        await shareExportedBusinessDocument(file, `Share ${file.filename}`);
      } else {
        const res = await saveExportedBusinessDocument(file);
        if (res.saved) Alert.alert('Saved', `${file.filename} saved successfully.`);
      }
    } catch (e: any) {
      Alert.alert('Export Error', e?.message || 'Could not export document.');
    } finally {
      setBusy(false);
    }
  };

  const handlePrint = async (doc: InvoiceRecord | PaymentReceiptRecord, kind: 'invoice' | 'receipt') => {
    try {
      await printBusinessDocument(doc, kind, bizInfo);
    } catch (e: any) {
      Alert.alert('Print Error', e?.message || 'Could not open print dialog.');
    }
  };

  const fmt = (n: number) => `${currencySymbol}${(Number(n) || 0).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  return (
    <View style={styles.container}>
      <StatusBar style="light" />
      <View style={[styles.header, { paddingTop: Math.max(insets.top, 14) + 6 }]}>
        <TouchableOpacity onPress={() => router.back()} style={styles.iconBtn}>
          <Ionicons name="arrow-back" size={20} color="#FDF6E9" />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Invoices & Receipts</Text>
        <TouchableOpacity
          onPress={() => (tab === 'invoices' ? openNewInvoice() : openReceiptForInvoice())}
          style={styles.addHeaderBtn}
        >
          <Ionicons name="add" size={18} color="#0B3B2E" />
          <Text style={styles.addHeaderText}>{tab === 'invoices' ? 'Invoice' : 'Receipt'}</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.tabs}>
        <TouchableOpacity onPress={() => setTab('invoices')} style={[styles.tabBtn, tab === 'invoices' && styles.tabActive]}>
          <Text style={[styles.tabText, tab === 'invoices' && styles.tabTextActive]}>Invoices ({invoices.length})</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => setTab('receipts')} style={[styles.tabBtn, tab === 'receipts' && styles.tabActive]}>
          <Text style={[styles.tabText, tab === 'receipts' && styles.tabTextActive]}>Receipts ({receipts.length})</Text>
        </TouchableOpacity>
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color="#F59E0B" />
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
          {tab === 'invoices' ? (
            invoices.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyTitle}>No Invoices Yet</Text>
                <Text style={styles.emptySub}>Tap + Invoice to create a draft or issue an official invoice.</Text>
              </View>
            ) : (
              invoices.map((inv) => (
                <TouchableOpacity key={inv.id} style={styles.card} onPress={() => setSelectedInvoice(inv)}>
                  <View style={styles.rowBetween}>
                    <Text style={styles.docNo}>{inv.invoiceNumber}</Text>
                    <View style={[styles.badge, inv.status === 'Paid' ? styles.badgeGreen : inv.status === 'Draft' ? styles.badgeGray : styles.badgeAmber]}>
                      <Text style={styles.badgeText}>{inv.syncStatus && inv.syncStatus !== 'server_confirmed' ? 'LOCAL DRAFT' : inv.status.toUpperCase()}</Text>
                    </View>
                  </View>
                  <Text style={styles.customerText}>{inv.customerName}</Text>
                  <View style={[styles.rowBetween, { marginTop: 6, alignItems: 'flex-start', gap: 10 }]}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.metaText}>Date: {inv.invoiceDate}</Text>
                      {inv.dueDate ? <Text style={styles.metaText}>Due: {inv.dueDate}</Text> : null}
                    </View>
                    <Text style={[styles.amountText, { flexShrink: 0 }]}>{fmt(inv.total)}</Text>
                  </View>
                  {inv.outstandingBalance > 0 && inv.status !== 'Draft' ? (
                    <Text style={styles.balanceText}>Outstanding: {fmt(inv.outstandingBalance)}</Text>
                  ) : null}
                </TouchableOpacity>
              ))
            )
          ) : receipts.length === 0 ? (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyTitle}>No Payment Receipts Yet</Text>
              <Text style={styles.emptySub}>Receipts are generated only when payment is actually received.</Text>
            </View>
          ) : (
            receipts.map((r) => (
              <TouchableOpacity key={r.id} style={styles.card} onPress={() => setSelectedReceipt(r)}>
                <View style={styles.rowBetween}>
                  <Text style={styles.docNo}>{r.receiptNumber}</Text>
                  <View style={[styles.badge, styles.badgeGreen]}>
                    <Text style={styles.badgeText}>PAID</Text>
                  </View>
                </View>
                <Text style={styles.customerText}>{r.payerName}</Text>
                <View style={[styles.rowBetween, { marginTop: 6, alignItems: 'flex-start', gap: 10 }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.metaText}>{r.paymentMethod} | {r.paymentDate}</Text>
                    {r.invoiceNumber ? <Text style={styles.metaText}>Invoice: {r.invoiceNumber}</Text> : null}
                  </View>
                  <Text style={[styles.amountText, { flexShrink: 0 }]}>{fmt(r.amountReceived)}</Text>
                </View>
                {r.remainingBalance > 0 ? (
                  <Text style={styles.balanceText}>Remaining Balance: {fmt(r.remainingBalance)}</Text>
                ) : null}
              </TouchableOpacity>
            ))
          )}
        </ScrollView>
      )}

      {/* Invoice Editor Modal */}
      <Modal visible={showInvEditor} animationType="slide">
        <View style={[styles.container, { paddingTop: Math.max(insets.top, 14) }]}>
          <View style={styles.header}>
            <TouchableOpacity onPress={() => setShowInvEditor(false)} style={styles.iconBtn}>
              <Ionicons name="close" size={22} color="#FDF6E9" />
            </TouchableOpacity>
            <Text style={styles.headerTitle}>{editingInvId ? 'Edit Invoice Draft' : 'New Invoice'}</Text>
            <View style={{ width: 36 }} />
          </View>
          <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
            <Text style={styles.label}>CUSTOMER / BUYER NAME *</Text>
            <TextInput style={styles.input} value={invCustomerName} onChangeText={setInvCustomerName} placeholder="Customer full name or business" placeholderTextColor="#64748B" />
            <Text style={styles.label}>CUSTOMER PHONE</Text>
            <TextInput style={styles.input} value={invCustomerPhone} onChangeText={setInvCustomerPhone} placeholder="Phone number" placeholderTextColor="#64748B" keyboardType="phone-pad" />
            <Text style={styles.label}>CUSTOMER EMAIL</Text>
            <TextInput style={styles.input} value={invCustomerEmail} onChangeText={setInvCustomerEmail} placeholder="Email" placeholderTextColor="#64748B" keyboardType="email-address" autoCapitalize="none" />
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Text style={styles.label}>INVOICE DATE</Text>
                <TextInput style={styles.input} value={invDate} onChangeText={setInvDate} placeholder="YYYY-MM-DD" placeholderTextColor="#64748B" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.label}>DUE DATE</Text>
                <TextInput style={styles.input} value={invDueDate} onChangeText={setInvDueDate} placeholder="YYYY-MM-DD" placeholderTextColor="#64748B" />
              </View>
            </View>

            <View style={[styles.rowBetween, { marginTop: 14 }]}>
              <Text style={styles.label}>LINE ITEMS ({invItems.length})</Text>
              <TouchableOpacity onPress={openInventoryPicker} style={styles.smallBtn}>
                <Text style={styles.smallBtnText}>+ From Stock</Text>
              </TouchableOpacity>
            </View>

            {invItems.map((it, idx) => (
              <View key={it.id} style={styles.lineRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.lineDesc}>{idx + 1}. {it.description}</Text>
                  <Text style={styles.lineMeta}>{it.quantity} x {fmt(it.unitPrice)} = {fmt(it.total)}</Text>
                </View>
                <TouchableOpacity onPress={() => setInvItems((prev) => prev.filter((x) => x.id !== it.id))}>
                  <Ionicons name="trash-outline" size={18} color="#F87171" />
                </TouchableOpacity>
              </View>
            ))}

            <View style={styles.addBox}>
              <TextInput style={styles.input} value={newDesc} onChangeText={setNewDesc} placeholder="Product / service description" placeholderTextColor="#64748B" />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TextInput style={[styles.input, { flex: 1 }]} value={newQty} onChangeText={setNewQty} placeholder="Qty" keyboardType="numeric" placeholderTextColor="#64748B" />
                <TextInput style={[styles.input, { flex: 1 }]} value={newPrice} onChangeText={setNewPrice} placeholder="Unit Price" keyboardType="numeric" placeholderTextColor="#64748B" />
                <TouchableOpacity onPress={addManualLineItem} style={styles.addLineBtn}>
                  <Text style={styles.addLineBtnText}>Add</Text>
                </TouchableOpacity>
              </View>
            </View>

            <View style={{ flexDirection: 'row', gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Text style={styles.label}>DISCOUNT ({currencySymbol})</Text>
                <TextInput style={styles.input} value={invDiscount} onChangeText={setInvDiscount} keyboardType="numeric" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.label}>TAX RATE (%)</Text>
                <TextInput style={styles.input} value={invTaxRate} onChangeText={setInvTaxRate} keyboardType="numeric" />
              </View>
            </View>

            <View style={styles.summaryBox}>
              <Text style={styles.summaryLine}>Subtotal: {fmt(editorTotals.subtotal)}</Text>
              <Text style={styles.summaryLine}>Discount: -{fmt(editorTotals.discount)}</Text>
              <Text style={styles.summaryLine}>Tax ({editorTotals.taxRate}%): {fmt(editorTotals.taxAmount)}</Text>
              <Text style={styles.summaryGrand}>Total: {fmt(editorTotals.total)}</Text>
            </View>

            <Text style={styles.label}>NOTES</Text>
            <TextInput style={styles.input} value={invNotes} onChangeText={setInvNotes} placeholder="Optional notes or payment instructions" placeholderTextColor="#64748B" />

            <Text style={styles.label}>ISSUED / APPROVED BY (REQUIRED TO ISSUE) *</Text>
            <TextInput style={styles.input} value={invApprover} onChangeText={setInvApprover} placeholder="Your full name" placeholderTextColor="#64748B" />

            <Text style={styles.label}>ATTACHMENT (OPTIONAL)</Text>
            <Text style={styles.metaText}>Upload existing invoice from your device.</Text>
            {invAttachment || invExistingAttUrl ? (
              <View style={styles.attachCard}>
                {invAttachment?.type.startsWith('image/') || invExistingAttType?.startsWith('image/') ? (
                  <Image source={{ uri: invAttachment?.uri || invExistingAttUrl || '' }} style={styles.attachThumb} />
                ) : (
                  <View style={styles.attachIconBox}>
                    <Ionicons name="document-outline" size={22} color="#F59E0B" />
                  </View>
                )}
                <View style={{ flex: 1 }}>
                  <Text style={styles.lineDesc} numberOfLines={1}>{invAttachment?.name || invExistingAttName || 'Attached file'}</Text>
                  <Text style={styles.lineMeta}>
                    {formatShareFileSize(invAttachment?.size || invExistingAttSize || 0)}
                  </Text>
                </View>
                <TouchableOpacity onPress={() => pickAttachmentFile(setInvAttachment)} style={styles.smallBtn}>
                  <Text style={styles.smallBtnText}>Replace</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => {
                    setInvAttachment(null);
                    setInvExistingAttUrl(null);
                    setInvExistingAttName(null);
                    setInvExistingAttType(null);
                    setInvExistingAttSize(null);
                  }}
                  style={[styles.smallBtn, { backgroundColor: '#7F1D1D' }]}
                >
                  <Text style={styles.smallBtnText}>Remove</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <TouchableOpacity onPress={() => pickAttachmentFile(setInvAttachment)} style={styles.uploadBtn}>
                <Ionicons name="cloud-upload-outline" size={18} color="#F59E0B" />
                <Text style={styles.uploadBtnText}>Upload Invoice from Device</Text>
              </TouchableOpacity>
            )}

            <View style={{ flexDirection: 'row', gap: 10, marginTop: 18 }}>
              <TouchableOpacity onPress={handleSaveDraft} disabled={busy} style={[styles.secondaryBtn, { flex: 1, opacity: busy ? 0.6 : 1 }]}>
                <Text style={styles.secondaryBtnText}>{busy ? 'Uploading...' : 'Save Draft'}</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={handleIssueInvoice} disabled={busy} style={[styles.primaryBtn, { flex: 1, opacity: busy ? 0.6 : 1 }]}>
                {busy ? <ActivityIndicator color="#0B3B2E" /> : <Text style={styles.primaryBtnText}>Issue Invoice</Text>}
              </TouchableOpacity>
            </View>
          </ScrollView>
        </View>
      </Modal>

      {/* Inventory Picker Modal */}
      <Modal visible={showInvPicker} transparent animationType="slide" onRequestClose={() => setShowInvPicker(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalSheet, { paddingBottom: Math.max(insets.bottom, 16) + 10 }]}>
            <View style={styles.rowBetween}>
              <Text style={styles.modalTitle}>Select Stock Item</Text>
              <TouchableOpacity onPress={() => setShowInvPicker(false)}>
                <Ionicons name="close" size={22} color="#FDF6E9" />
              </TouchableOpacity>
            </View>
            <TextInput style={styles.input} value={invSearch} onChangeText={setInvSearch} placeholder="Search product..." placeholderTextColor="#64748B" />
            <FlatList
              data={inventory.filter((p) => String(p.name || '').toLowerCase().includes(invSearch.toLowerCase()))}
              keyExtractor={(item, i) => String(item.id || item.sku || i)}
              style={{ maxHeight: 340, marginTop: 8 }}
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={styles.pickRow}
                  onPress={() => {
                    const price = Number(item.price) || 0;
                    setInvItems((prev) => [
                      ...prev,
                      {
                        id: `li-${Date.now()}-${prev.length + 1}`,
                        sku: item.sku,
                        description: item.name,
                        quantity: 1,
                        unitPrice: price,
                        total: price,
                      },
                    ]);
                    setShowInvPicker(false);
                  }}
                >
                  <Text style={styles.lineDesc}>{item.name}</Text>
                  <Text style={styles.lineMeta}>{item.sku} | {fmt(Number(item.price) || 0)}</Text>
                </TouchableOpacity>
              )}
            />
          </View>
        </View>
      </Modal>

      {/* Invoice Detail Modal */}
      <Modal visible={!!selectedInvoice} transparent animationType="slide" onRequestClose={() => setSelectedInvoice(null)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalSheet, { paddingBottom: Math.max(insets.bottom, 16) + 14 }]}>
            <View style={styles.rowBetween}>
              <Text style={styles.modalTitle}>{selectedInvoice?.invoiceNumber}</Text>
              <TouchableOpacity onPress={() => setSelectedInvoice(null)}>
                <Ionicons name="close" size={22} color="#FDF6E9" />
              </TouchableOpacity>
            </View>
            {selectedInvoice ? (
              <ScrollView style={{ maxHeight: 500 }} contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 12) + 8 }}>
                <Text style={styles.customerText}>{selectedInvoice.customerName}</Text>
                <Text style={styles.metaText}>Status: {selectedInvoice.status} | Date: {selectedInvoice.invoiceDate}</Text>
                <Text style={styles.metaText}>Total: {fmt(selectedInvoice.total)} | Paid: {fmt(selectedInvoice.amountPaid)} | Balance: {fmt(selectedInvoice.outstandingBalance)}</Text>

                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14 }}>
                  {selectedInvoice.status === 'Draft' ? (
                    <TouchableOpacity onPress={() => openEditDraft(selectedInvoice)} style={styles.actionChip}>
                      <Text style={styles.actionChipText}>Edit Draft</Text>
                    </TouchableOpacity>
                  ) : (
                    <>
                      {selectedInvoice.outstandingBalance > 0 ? (
                        <TouchableOpacity onPress={() => openReceiptForInvoice(selectedInvoice)} style={[styles.actionChip, { backgroundColor: '#10B981' }]}>
                          <Text style={[styles.actionChipText, { color: '#052e16' }]}>Record Payment</Text>
                        </TouchableOpacity>
                      ) : null}
                      <TouchableOpacity
                        onPress={() => {
                          setCorrDiscount(String(selectedInvoice.discount || 0));
                          setCorrTaxRate(String(selectedInvoice.taxRate || 0));
                          setCorrApprover(userName);
                          setCorrReason('');
                          setShowCorrection(true);
                        }}
                        style={styles.actionChip}
                      >
                        <Text style={styles.actionChipText}>Record Correction</Text>
                      </TouchableOpacity>
                    </>
                  )}
                  <TouchableOpacity onPress={() => handlePrint(selectedInvoice, 'invoice')} style={styles.actionChip}>
                    <Text style={styles.actionChipText}>Print</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => handleExport(selectedInvoice, 'invoice', 'pdf', 'share')} style={styles.actionChip}>
                    <Text style={styles.actionChipText}>View PDF</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => handleExport(selectedInvoice, 'invoice', 'pdf', 'save')} style={styles.actionChip}>
                    <Text style={styles.actionChipText}>Save PDF</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => handleExport(selectedInvoice, 'invoice', 'docx', 'share')} style={styles.actionChip}>
                    <Text style={styles.actionChipText}>DOCX</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => handleExport(selectedInvoice, 'invoice', 'xlsx', 'share')} style={styles.actionChip}>
                    <Text style={styles.actionChipText}>XLSX</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => setShareTarget({ kind: 'invoice', doc: selectedInvoice })}
                    style={[styles.actionChip, { backgroundColor: '#F59E0B' }]}
                  >
                    <Text style={[styles.actionChipText, { color: '#0B3B2E' }]}>Share File</Text>
                  </TouchableOpacity>
                  {hasRealUploadedAttachment(selectedInvoice as any) ? (
                    <TouchableOpacity
                      onPress={async () => {
                        const signed = await getSignedDocumentUrl({
                          invoiceId: selectedInvoice.id,
                          url: selectedInvoice.attachmentUrl || undefined,
                          publicId: (selectedInvoice as any).attachmentPublicId || undefined,
                        });
                        if (!signed.success || !signed.signedUrl) {
                          Alert.alert('Attachment Unavailable', signed.error || 'This older attachment cannot be opened. Please re-share or re-upload the document.');
                          return;
                        }
                        Linking.openURL(signed.signedUrl).catch(() => Alert.alert('Error', 'Could not open attachment URL.'));
                      }}
                      style={[styles.actionChip, { backgroundColor: '#1E3A30', borderWidth: 1, borderColor: '#F59E0B' }]}
                    >
                      <Text style={[styles.actionChipText, { color: '#F59E0B' }]}>View Attachment</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              </ScrollView>
            ) : null}
          </View>
        </View>
      </Modal>

      {/* Correction Modal */}
      <Modal visible={showCorrection} transparent animationType="fade" onRequestClose={() => setShowCorrection(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalSheet, { paddingBottom: Math.max(insets.bottom, 16) + 10 }]}>
            <Text style={styles.modalTitle}>Record Formal Correction</Text>
            <Text style={styles.metaText}>Original issuance is preserved in the audit log.</Text>
            <Text style={styles.label}>REASON *</Text>
            <TextInput style={styles.input} value={corrReason} onChangeText={setCorrReason} placeholder="Why is this adjustment needed?" placeholderTextColor="#64748B" />
            <Text style={styles.label}>ADJUSTED DISCOUNT ({currencySymbol})</Text>
            <TextInput style={styles.input} value={corrDiscount} onChangeText={setCorrDiscount} keyboardType="numeric" />
            <Text style={styles.label}>ADJUSTED TAX (%)</Text>
            <TextInput style={styles.input} value={corrTaxRate} onChangeText={setCorrTaxRate} keyboardType="numeric" />
            <Text style={styles.label}>APPROVED BY *</Text>
            <TextInput style={styles.input} value={corrApprover} onChangeText={setCorrApprover} placeholder="Your full name" placeholderTextColor="#64748B" />
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 14 }}>
              <TouchableOpacity onPress={() => setShowCorrection(false)} style={[styles.secondaryBtn, { flex: 1 }]}>
                <Text style={styles.secondaryBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={handleRecordCorrection} style={[styles.primaryBtn, { flex: 1 }]}>
                <Text style={styles.primaryBtnText}>Save Correction</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Payment Receipt Modal */}
      <Modal visible={showRcptModal} animationType="slide">
        <View style={[styles.container, { paddingTop: Math.max(insets.top, 14) }]}>
          <View style={styles.header}>
            <TouchableOpacity onPress={() => setShowRcptModal(false)} style={styles.iconBtn}>
              <Ionicons name="close" size={22} color="#FDF6E9" />
            </TouchableOpacity>
            <Text style={styles.headerTitle}>Record Payment Receipt</Text>
            <View style={{ width: 36 }} />
          </View>
          <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
            {rcptInvoice ? (
              <View style={styles.summaryBox}>
                <Text style={styles.lineDesc}>Linked Invoice: {rcptInvoice.invoiceNumber}</Text>
                <Text style={styles.lineMeta}>Outstanding Balance: {fmt(rcptInvoice.outstandingBalance)}</Text>
              </View>
            ) : null}
            <Text style={styles.label}>PAYER / CUSTOMER NAME *</Text>
            <TextInput style={styles.input} value={rcptPayerName} onChangeText={setRcptPayerName} placeholder="Who paid?" placeholderTextColor="#64748B" />
            <Text style={styles.label}>AMOUNT ACTUALLY RECEIVED ({currencySymbol}) *</Text>
            <TextInput style={styles.input} value={rcptAmount} onChangeText={setRcptAmount} keyboardType="numeric" placeholder="0.00" placeholderTextColor="#64748B" />
            {!rcptInvoice ? (
              <>
                <Text style={styles.label}>TOTAL EXPECTED AMOUNT ({currencySymbol})</Text>
                <TextInput style={styles.input} value={rcptExpectedTotal} onChangeText={setRcptExpectedTotal} keyboardType="numeric" placeholder="Leave blank if paid in full" placeholderTextColor="#64748B" />
              </>
            ) : null}
            <Text style={styles.label}>PAYMENT METHOD *</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
              {PAYMENT_METHODS.map((m) => (
                <TouchableOpacity key={m} onPress={() => setRcptMethod(m)} style={[styles.actionChip, rcptMethod === m && { backgroundColor: '#F59E0B' }]}>
                  <Text style={[styles.actionChipText, rcptMethod === m && { color: '#0B3B2E' }]}>{m}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <Text style={styles.label}>PAYMENT DATE</Text>
            <TextInput style={styles.input} value={rcptDate} onChangeText={setRcptDate} placeholder="YYYY-MM-DD" placeholderTextColor="#64748B" />
            <Text style={styles.label}>PAYMENT REFERENCE (OPTIONAL)</Text>
            <TextInput style={styles.input} value={rcptRef} onChangeText={setRcptRef} placeholder="Transfer / POS ref" placeholderTextColor="#64748B" />
            <Text style={styles.label}>RECORDED BY *</Text>
            <TextInput style={styles.input} value={rcptRecorder} onChangeText={setRcptRecorder} placeholder="Your full name" placeholderTextColor="#64748B" />

            <Text style={styles.label}>ATTACHMENT (OPTIONAL)</Text>
            <Text style={styles.metaText}>Upload existing receipt from your device.</Text>
            {rcptAttachment ? (
              <View style={styles.attachCard}>
                {rcptAttachment.type.startsWith('image/') ? (
                  <Image source={{ uri: rcptAttachment.uri }} style={styles.attachThumb} />
                ) : (
                  <View style={styles.attachIconBox}>
                    <Ionicons name="document-outline" size={22} color="#F59E0B" />
                  </View>
                )}
                <View style={{ flex: 1 }}>
                  <Text style={styles.lineDesc} numberOfLines={1}>{rcptAttachment.name}</Text>
                  <Text style={styles.lineMeta}>{formatShareFileSize(rcptAttachment.size)}</Text>
                </View>
                <TouchableOpacity onPress={() => pickAttachmentFile(setRcptAttachment)} style={styles.smallBtn}>
                  <Text style={styles.smallBtnText}>Replace</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => setRcptAttachment(null)} style={[styles.smallBtn, { backgroundColor: '#7F1D1D' }]}>
                  <Text style={styles.smallBtnText}>Remove</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <TouchableOpacity onPress={() => pickAttachmentFile(setRcptAttachment)} style={styles.uploadBtn}>
                <Ionicons name="cloud-upload-outline" size={18} color="#F59E0B" />
                <Text style={styles.uploadBtnText}>Upload Receipt from Device</Text>
              </TouchableOpacity>
            )}

            <TouchableOpacity onPress={handleCreateReceipt} disabled={busy} style={[styles.primaryBtn, { marginTop: 20, opacity: busy ? 0.6 : 1 }]}>
              {busy ? <ActivityIndicator color="#0B3B2E" /> : <Text style={styles.primaryBtnText}>Confirm Payment & Generate Receipt</Text>}
            </TouchableOpacity>
          </ScrollView>
        </View>
      </Modal>

      {/* Receipt Detail Modal */}
      <Modal visible={!!selectedReceipt} transparent animationType="slide" onRequestClose={() => setSelectedReceipt(null)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalSheet, { paddingBottom: Math.max(insets.bottom, 16) + 14 }]}>
            <View style={styles.rowBetween}>
              <Text style={styles.modalTitle}>{selectedReceipt?.receiptNumber}</Text>
              <TouchableOpacity onPress={() => setSelectedReceipt(null)}>
                <Ionicons name="close" size={22} color="#FDF6E9" />
              </TouchableOpacity>
            </View>
            {selectedReceipt ? (
              <ScrollView style={{ maxHeight: 460 }} contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 12) + 8 }}>
                <Text style={styles.customerText}>{selectedReceipt.payerName}</Text>
                <Text style={styles.metaText}>Amount Received: {fmt(selectedReceipt.amountReceived)} | Method: {selectedReceipt.paymentMethod}</Text>
                <Text style={styles.metaText}>Remaining Balance: {fmt(selectedReceipt.remainingBalance)}</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14 }}>
                  <TouchableOpacity onPress={() => handlePrint(selectedReceipt, 'receipt')} style={styles.actionChip}>
                    <Text style={styles.actionChipText}>Print</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => handleExport(selectedReceipt, 'receipt', 'pdf', 'share')} style={styles.actionChip}>
                    <Text style={styles.actionChipText}>View PDF</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => handleExport(selectedReceipt, 'receipt', 'pdf', 'save')} style={styles.actionChip}>
                    <Text style={styles.actionChipText}>Save PDF</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => handleExport(selectedReceipt, 'receipt', 'docx', 'share')} style={styles.actionChip}>
                    <Text style={styles.actionChipText}>DOCX</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => handleExport(selectedReceipt, 'receipt', 'xlsx', 'share')} style={styles.actionChip}>
                    <Text style={styles.actionChipText}>XLSX</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => setShareTarget({ kind: 'receipt', doc: selectedReceipt })}
                    style={[styles.actionChip, { backgroundColor: '#F59E0B' }]}
                  >
                    <Text style={[styles.actionChipText, { color: '#0B3B2E' }]}>Share File</Text>
                  </TouchableOpacity>
                  {hasRealUploadedAttachment(selectedReceipt as any) ? (
                    <TouchableOpacity
                      onPress={async () => {
                        const signed = await getSignedDocumentUrl({
                          receiptId: selectedReceipt.id,
                          url: selectedReceipt.attachmentUrl || undefined,
                          publicId: (selectedReceipt as any).attachmentPublicId || undefined,
                        });
                        if (!signed.success || !signed.signedUrl) {
                          Alert.alert('Attachment Unavailable', signed.error || 'This older attachment cannot be opened. Please re-share or re-upload the document.');
                          return;
                        }
                        Linking.openURL(signed.signedUrl).catch(() => Alert.alert('Error', 'Could not open attachment URL.'));
                      }}
                      style={[styles.actionChip, { backgroundColor: '#1E3A30', borderWidth: 1, borderColor: '#F59E0B' }]}
                    >
                      <Text style={[styles.actionChipText, { color: '#F59E0B' }]}>View Attachment</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              </ScrollView>
            ) : null}
          </View>
        </View>
      </Modal>

      {shareTarget ? (
        <ShareDocumentModal
          visible={!!shareTarget}
          onClose={() => setShareTarget(null)}
          docType={shareTarget.kind === 'invoice' ? 'Invoice' : 'Receipt'}
          invoiceId={shareTarget.kind === 'invoice' ? (shareTarget.doc as InvoiceRecord).invoiceNumber : (shareTarget.doc as PaymentReceiptRecord).receiptNumber}
          amount={shareTarget.kind === 'invoice' ? (shareTarget.doc as InvoiceRecord).total : (shareTarget.doc as PaymentReceiptRecord).amountReceived}
          currencySymbol={currencySymbol}
          defaultRecipientName={shareTarget.kind === 'invoice' ? (shareTarget.doc as InvoiceRecord).customerName : (shareTarget.doc as PaymentReceiptRecord).payerName}
          defaultRecipientPhone={shareTarget.kind === 'invoice' ? (shareTarget.doc as InvoiceRecord).customerPhone : (shareTarget.doc as PaymentReceiptRecord).payerPhone}
          defaultRecipientEmail={shareTarget.kind === 'invoice' ? (shareTarget.doc as InvoiceRecord).customerEmail : (shareTarget.doc as PaymentReceiptRecord).payerEmail}
          onGeneratePdfUri={async () => {
            const file = await exportBusinessDocument(shareTarget.doc, shareTarget.kind, 'pdf', bizInfo);
            return { uri: file.uri, fileName: file.filename };
          }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#090D16' },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingBottom: 12, backgroundColor: '#0B3B2E' },
  iconBtn: { width: 36, height: 36, borderRadius: 10, backgroundColor: '#1E3A30', alignItems: 'center', justifyContent: 'center' },
  headerTitle: { color: '#FDF6E9', fontSize: 17, fontWeight: '800' },
  addHeaderBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#F59E0B', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10 },
  addHeaderText: { color: '#0B3B2E', fontSize: 13, fontWeight: '800' },
  tabs: { flexDirection: 'row', padding: 12, gap: 10, backgroundColor: '#0B3B2E' },
  tabBtn: { flex: 1, alignItems: 'center', paddingVertical: 9, borderRadius: 10, backgroundColor: '#1E3A30' },
  tabActive: { backgroundColor: '#FDF6E9' },
  tabText: { color: '#8AA99B', fontSize: 13, fontWeight: '700' },
  tabTextActive: { color: '#0B3B2E' },
  emptyCard: { backgroundColor: '#111827', padding: 24, borderRadius: 14, alignItems: 'center', borderWidth: 1, borderColor: '#1E293B' },
  emptyTitle: { color: '#F8FAFC', fontSize: 16, fontWeight: '700' },
  emptySub: { color: '#94A3B8', fontSize: 13, textAlign: 'center', marginTop: 6 },
  card: { backgroundColor: '#111827', padding: 14, borderRadius: 14, marginBottom: 10, borderWidth: 1, borderColor: '#1E293B' },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  docNo: { color: '#F59E0B', fontSize: 13, fontWeight: '800' },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 },
  badgeGreen: { backgroundColor: '#065F46' },
  badgeAmber: { backgroundColor: '#92400E' },
  badgeGray: { backgroundColor: '#334155' },
  badgeText: { color: '#FDF6E9', fontSize: 10, fontWeight: '800' },
  customerText: { color: '#F8FAFC', fontSize: 15, fontWeight: '700', marginTop: 4 },
  metaText: { color: '#94A3B8', fontSize: 12 },
  amountText: { color: '#FDF6E9', fontSize: 15, fontWeight: '800' },
  balanceText: { color: '#FBBF24', fontSize: 12, fontWeight: '700', marginTop: 4 },
  label: { color: '#94A3B8', fontSize: 11, fontWeight: '700', marginTop: 12, marginBottom: 6 },
  input: { backgroundColor: '#111827', color: '#F8FAFC', borderWidth: 1, borderColor: '#1E293B', borderRadius: 10, padding: 10, fontSize: 14, marginBottom: 6 },
  smallBtn: { backgroundColor: '#1E3A30', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 },
  smallBtnText: { color: '#FDF6E9', fontSize: 12, fontWeight: '700' },
  lineRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#111827', padding: 10, borderRadius: 10, marginBottom: 6 },
  lineDesc: { color: '#F8FAFC', fontSize: 13, fontWeight: '700' },
  lineMeta: { color: '#94A3B8', fontSize: 12 },
  addBox: { backgroundColor: '#0F172A', padding: 10, borderRadius: 12, marginTop: 6, borderWidth: 1, borderColor: '#1E293B' },
  addLineBtn: { backgroundColor: '#F59E0B', paddingHorizontal: 16, borderRadius: 10, justifyContent: 'center', marginBottom: 6 },
  addLineBtnText: { color: '#0B3B2E', fontWeight: '800' },
  summaryBox: { backgroundColor: '#0F172A', padding: 12, borderRadius: 12, marginTop: 12, borderWidth: 1, borderColor: '#1E293B' },
  summaryLine: { color: '#CBD5E1', fontSize: 13, marginBottom: 3 },
  summaryGrand: { color: '#F59E0B', fontSize: 16, fontWeight: '800', marginTop: 4 },
  primaryBtn: { backgroundColor: '#F59E0B', paddingVertical: 13, borderRadius: 12, alignItems: 'center' },
  primaryBtnText: { color: '#0B3B2E', fontSize: 14, fontWeight: '800' },
  secondaryBtn: { backgroundColor: '#1E293B', paddingVertical: 13, borderRadius: 12, alignItems: 'center' },
  secondaryBtnText: { color: '#F8FAFC', fontSize: 14, fontWeight: '700' },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.75)', justifyContent: 'flex-end' },
  modalSheet: { backgroundColor: '#0F172A', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 18, maxHeight: '85%' },
  modalTitle: { color: '#FDF6E9', fontSize: 17, fontWeight: '800' },
  pickRow: { padding: 12, borderBottomWidth: 1, borderBottomColor: '#1E293B' },
  actionChip: { backgroundColor: '#1E293B', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10 },
  actionChipText: { color: '#FDF6E9', fontSize: 12, fontWeight: '700' },
  uploadBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: '#111827', borderWidth: 1, borderColor: '#F59E0B', borderRadius: 10, paddingVertical: 12, marginTop: 8 },
  uploadBtnText: { color: '#F59E0B', fontSize: 13, fontWeight: '800' },
  attachCard: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#111827', borderWidth: 1, borderColor: '#2A4A3E', borderRadius: 10, padding: 10, marginTop: 8 },
  attachThumb: { width: 42, height: 42, borderRadius: 8 },
  attachIconBox: { width: 42, height: 42, borderRadius: 8, backgroundColor: '#1E3A30', alignItems: 'center', justifyContent: 'center' },
});
