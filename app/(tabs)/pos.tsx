import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  StyleSheet,
  Text,
  View,
  FlatList,
  TextInput,
  TouchableOpacity,
  Alert,
  ActivityIndicator,
  Modal,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useRouter, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Ionicons } from '@expo/vector-icons';
import NetInfo from '@react-native-community/netinfo';
import { getAuthSession, getCompanySettings, getInventory, ProductItem } from '../../services/inventoryService';
import { getProductsLocal, saveProductsLocal } from '../../services/localDb';
import {
  POS_PAYMENT_METHODS,
  PosTransactionRecord,
  calculatePosTotals,
  postPosSale,
  listPosTransactions,
  reversePosTransaction,
} from '../../services/posService';
import {
  BusinessHeaderInfo,
  exportPosReceiptPdf,
  printPosReceipt,
  shareExportedBusinessDocument,
  saveExportedBusinessDocument,
} from '../../services/documentExportService';

type PosTabMode = 'sell' | 'history';

export default function POSScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const [mode, setMode] = useState<PosTabMode>('sell');
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [cart, setCart] = useState<{ sku: string; name: string; unitPrice: number; qty: number; barcode?: string }[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState(false);

  const [orgId, setOrgId] = useState('');
  const [branchName, setBranchName] = useState('Main Warehouse');
  const [cashierName, setCashierName] = useState('Cashier');
  const [currencySymbol, setCurrencySymbol] = useState('₦');
  const [bizInfo, setBizInfo] = useState<BusinessHeaderInfo>({ businessName: 'SmartStock Business' });

  // Checkout Modal State
  const [showCheckout, setShowCheckout] = useState(false);
  const [discountInput, setDiscountInput] = useState('0');
  const [taxRateInput, setTaxRateInput] = useState('0');
  const [paymentMethod, setPaymentMethod] = useState<string>(POS_PAYMENT_METHODS[0]);
  const [amountPaidInput, setAmountPaidInput] = useState('');
  const [paymentRef, setPaymentRef] = useState('');
  const [customerName, setCustomerName] = useState('');

  // Receipt Modal (generated strictly from saved transaction)
  const [receiptTxn, setReceiptTxn] = useState<PosTransactionRecord | null>(null);
  const [receiptBusy, setReceiptBusy] = useState(false);

  // Transaction History State
  const [txnSearch, setTxnSearch] = useState('');
  const [transactions, setTransactions] = useState<PosTransactionRecord[]>([]);
  const [txnStats, setTxnStats] = useState({ count: 0, totalRevenue: 0, totalOutstanding: 0 });
  const [loadingTxns, setLoadingTxns] = useState(false);

  // Reversal Modal State
  const [reversalTarget, setReversalTarget] = useState<PosTransactionRecord | null>(null);
  const [reversalReason, setReversalReason] = useState('');
  const [reversalType, setReversalType] = useState<'Reversed' | 'Refunded'>('Reversed');
  const [reversing, setReversing] = useState(false);

  // Barcode Scanner
  const [showScanner, setShowScanner] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const scannedRef = useRef(false);

  const load = useCallback(async () => {
    try {
      const { user } = await getAuthSession();
      const oid = user?.org_id || '';
      setOrgId(oid);
      setCurrencySymbol(user?.currency_symbol || '₦');
      setBranchName(user?.assigned_branch || user?.branch || 'Main Warehouse');
      setCashierName(user?.fullName || user?.name || user?.email || 'Cashier');
      if (oid) {
        const cs = await getCompanySettings(oid).catch(() => null);
        setBizInfo({
          businessName: cs?.companyName || user?.org_name || 'SmartStock Business',
          address: cs?.address || '',
          phone: cs?.phone || user?.phone || '',
          email: cs?.email || user?.email || '',
          branch: user?.assigned_branch || user?.branch || 'Main Warehouse',
        });
      }
      const local = await getProductsLocal(oid).catch(() => []);
      if (local.length > 0) setProducts(local as any);
      const items = await getInventory(oid);
      setProducts(items);
      if (items.length > 0) await saveProductsLocal(oid, items).catch(() => {});
    } catch (e) {
      console.log('POS load error', e);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadTransactions = useCallback(async (q?: string) => {
    setLoadingTxns(true);
    try {
      const res = await listPosTransactions(orgId || undefined, q !== undefined ? q : txnSearch);
      if (res.success) {
        setTransactions(res.transactions);
        setTxnStats(res.stats);
      }
    } finally {
      setLoadingTxns(false);
    }
  }, [orgId, txnSearch]);

  useEffect(() => { load(); }, [load]);

  useFocusEffect(
    useCallback(() => {
      getAuthSession().then(({ user }) => {
        if (user?.currency_symbol) setCurrencySymbol(user.currency_symbol);
        if (user?.assigned_branch || user?.branch) setBranchName(user.assigned_branch || user.branch);
      }).catch(() => {});
      if (mode === 'history') loadTransactions();
    }, [mode, loadTransactions])
  );

  const addToCart = (p: ProductItem) => {
    const inCart = cart.find((c) => c.sku === p.sku)?.qty || 0;
    if (inCart + 1 > (p.total_stock ?? 0)) {
      Alert.alert('Out of Stock', `Only ${p.total_stock ?? 0} of ${p.name} left.`);
      return;
    }
    setCart((prev) => {
      const found = prev.find((c) => c.sku === p.sku);
      if (found) return prev.map((c) => (c.sku === p.sku ? { ...c, qty: c.qty + 1 } : c));
      return [...prev, { sku: p.sku, name: p.name, unitPrice: Number(p.price) || 0, qty: 1, barcode: (p as any).barcode }];
    });
  };

  const changeQty = (sku: string, delta: number) => {
    const item = cart.find((c) => c.sku === sku);
    if (!item) return;
    const product = products.find((p) => p.sku === sku);
    const newQty = item.qty + delta;
    if (newQty <= 0) {
      setCart((prev) => prev.filter((c) => c.sku !== sku));
      return;
    }
    if (product && newQty > (product.total_stock ?? 0)) {
      Alert.alert('Out of Stock', `Only ${product.total_stock ?? 0} left.`);
      return;
    }
    setCart((prev) => prev.map((c) => (c.sku === sku ? { ...c, qty: newQty } : c)));
  };

  const onBarcodeScanned = ({ data }: { data: string }) => {
    if (scannedRef.current) return;
    scannedRef.current = true;
    setShowScanner(false);
    const code = data.trim();
    const found = products.find(
      (p) => (p as any).barcode === code || p.sku === code.toUpperCase() || (p as any).barcode?.toUpperCase() === code.toUpperCase()
    );
    if (found) {
      addToCart(found);
      Alert.alert('Added to Cart', `${found.name} (${found.sku})`);
    } else {
      setSearch(code);
      Alert.alert(
        'Product Not Registered',
        `No product found with barcode "${code}". Register it now?`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Register', onPress: () => router.push({ pathname: '/add-item', params: { barcode: code } }) },
        ]
      );
    }
    setTimeout(() => { scannedRef.current = false; }, 1000);
  };

  const checkoutTotals = useMemo(() => {
    const paidVal = amountPaidInput.trim() === '' ? undefined : Number(amountPaidInput);
    return calculatePosTotals(cart, Number(discountInput) || 0, Number(taxRateInput) || 0, paidVal);
  }, [cart, discountInput, taxRateInput, amountPaidInput]);

  const openCheckoutModal = () => {
    if (cart.length === 0) {
      Alert.alert('Cart Empty', 'Tap products to add them to the cart first.');
      return;
    }
    setDiscountInput('0');
    setTaxRateInput('0');
    setAmountPaidInput('');
    setPaymentRef('');
    setCustomerName('');
    setPaymentMethod(POS_PAYMENT_METHODS[0]);
    setShowCheckout(true);
  };

  const handlePostSale = async () => {
    if (cart.length === 0 || processing) return;
    setProcessing(true);
    try {
      const net = await NetInfo.fetch().catch(() => ({ isConnected: true, isInternetReachable: true }));
      const isOnline = !!net.isConnected && net.isInternetReachable !== false;
      const paidVal = amountPaidInput.trim() === '' ? checkoutTotals.total : Number(amountPaidInput);

      const res = await postPosSale({
        org_id: orgId,
        branch: branchName,
        items: cart,
        discount: Number(discountInput) || 0,
        taxRate: Number(taxRateInput) || 0,
        amountPaid: paidVal,
        paymentMethod,
        paymentReference: paymentRef,
        customerName,
        cashierName,
        currencySymbol,
        isOnline,
      });

      if (!res.success || !res.transaction) {
        Alert.alert('Post Sale Failed', res.error || 'Sale could not be posted. Stock was not deducted.');
        return;
      }

      setCart([]);
      setShowCheckout(false);
      await load();

      if (res.offline) {
        Alert.alert(
          'Saved Offline (Pending Sync)',
          'Sale saved locally and queued for sync. Official receipt number will be assigned when synced online.'
        );
      } else {
        setReceiptTxn(res.transaction);
      }
    } finally {
      setProcessing(false);
    }
  };

  const handleExportReceipt = async (action: 'save' | 'share') => {
    if (!receiptTxn || receiptBusy) return;
    setReceiptBusy(true);
    try {
      const file = await exportPosReceiptPdf(receiptTxn, bizInfo);
      if (action === 'share') {
        await shareExportedBusinessDocument(file, `Share Receipt ${receiptTxn.receiptNumber}`);
      } else {
        const saved = await saveExportedBusinessDocument(file);
        if (saved.saved) Alert.alert('Saved', `${file.filename} saved.`);
      }
    } catch (e: any) {
      Alert.alert('Receipt Export Error', e?.message || 'Could not export receipt.');
    } finally {
      setReceiptBusy(false);
    }
  };

  const handlePrintReceipt = async () => {
    if (!receiptTxn) return;
    try {
      await printPosReceipt(receiptTxn, bizInfo);
    } catch (e: any) {
      Alert.alert('Print Error', e?.message || 'Could not print receipt.');
    }
  };

  const handleConfirmReversal = async () => {
    if (!reversalTarget || reversing) return;
    if (!reversalReason.trim()) {
      Alert.alert('Reason Required', 'Enter a reason for the reversal or refund.');
      return;
    }
    setReversing(true);
    try {
      const res = await reversePosTransaction({
        id: reversalTarget.id,
        org_id: orgId,
        reason: reversalReason.trim(),
        reversedByName: cashierName,
        reversalType,
      });
      if (!res.success || !res.transaction) {
        Alert.alert('Reversal Failed', res.error || 'Could not reverse transaction.');
        return;
      }
      setReversalTarget(null);
      setReversalReason('');
      Alert.alert('Recorded', `Transaction ${res.transaction.transactionId} marked ${res.transaction.status} and stock restored.`);
      await Promise.all([load(), loadTransactions()]);
    } finally {
      setReversing(false);
    }
  };

  const filtered = products.filter(
    (p) =>
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      p.sku.toLowerCase().includes(search.toLowerCase()) ||
      (p as any).barcode?.toLowerCase().includes(search.toLowerCase())
  );

  const totalUnitsInCart = cart.reduce((sum, c) => sum + c.qty, 0);
  const cartSubtotal = cart.reduce((sum, c) => sum + c.unitPrice * c.qty, 0);
  const fmt = (n: number) => `${currencySymbol}${(Number(n) || 0).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  if (loading) {
    return (
      <View style={s.center}>
        <ActivityIndicator color="#F59E0B" size="large" />
      </View>
    );
  }

  return (
    <View style={s.container}>
      <StatusBar style="light" />
      <View style={s.header}>
        <View style={s.headerTop}>
          <View>
            <Text style={s.title}>POS • {branchName}</Text>
            <Text style={s.subtitle}>Cashier: {cashierName}</Text>
          </View>
          <View style={s.modeSwitch}>
            <TouchableOpacity onPress={() => setMode('sell')} style={[s.modeBtn, mode === 'sell' && s.modeBtnActive]}>
              <Text style={[s.modeText, mode === 'sell' && s.modeTextActive]}>Sell</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => {
                setMode('history');
                loadTransactions();
              }}
              style={[s.modeBtn, mode === 'history' && s.modeBtnActive]}
            >
              <Text style={[s.modeText, mode === 'history' && s.modeTextActive]}>History</Text>
            </TouchableOpacity>
          </View>
        </View>

        {mode === 'sell' ? (
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
            <TextInput
              style={[s.search, { flex: 1 }]}
              placeholder="Search name, SKU or barcode..."
              placeholderTextColor="#64748B"
              value={search}
              onChangeText={setSearch}
            />
            <TouchableOpacity
              onPress={async () => {
                if (!permission?.granted) await requestPermission();
                scannedRef.current = false;
                setShowScanner(true);
              }}
              style={s.scanBtn}
            >
              <Ionicons name="barcode-outline" size={18} color="#0B3B2E" />
              <Text style={s.scanText}>Scan</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
            <TextInput
              style={[s.search, { flex: 1 }]}
              placeholder="Search receipt no, txn ID, cashier, item..."
              placeholderTextColor="#64748B"
              value={txnSearch}
              onChangeText={setTxnSearch}
              onSubmitEditing={() => loadTransactions(txnSearch)}
            />
            <TouchableOpacity onPress={() => loadTransactions(txnSearch)} style={s.scanBtn}>
              <Text style={s.scanText}>Search</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>

      {mode === 'sell' ? (
        <View style={{ flex: 1 }}>
          <FlatList
            style={{ flex: 1 }}
            data={filtered}
            keyExtractor={(i, index) => `${i.sku}-${index}`}
            contentContainerStyle={{ padding: 12, paddingBottom: 16 }}
            renderItem={({ item }) => {
              const inCart = cart.find((c) => c.sku === item.sku)?.qty || 0;
              return (
                <TouchableOpacity onPress={() => addToCart(item)} style={s.prodCard} activeOpacity={0.8}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={[s.prodName, { flex: 1 }]}>{item.name}</Text>
                    {inCart > 0 ? (
                      <View style={s.inCartPill}>
                        <Text style={s.inCartPillText}>{inCart} in cart</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text style={s.prodSku}>
                    {item.sku} • {(item as any).barcode || 'No barcode'} • {item.total_stock ?? 0} left
                  </Text>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 }}>
                    <Text style={s.prodPrice}>{fmt(item.price)}</Text>
                    <Text style={{ color: '#94A3B8', fontSize: 11 }}>+ Tap to add</Text>
                  </View>
                </TouchableOpacity>
              );
            }}
          />

          {/* Sticky Checkout Bar safely above bottom tab navigation */}
          <View style={[s.checkoutBar, { paddingBottom: Math.max(12, insets.bottom > 0 ? 8 : 12) }]}>
            <View style={{ flex: 1 }}>
              <Text style={s.checkoutSummary}>{totalUnitsInCart} item(s) • {cart.length} line(s)</Text>
              <Text style={s.checkoutTotal}>{fmt(cartSubtotal)}</Text>
            </View>
            {cart.length > 0 ? (
              <TouchableOpacity onPress={() => setCart([])} style={s.clearBtn}>
                <Text style={s.clearBtnText}>Clear</Text>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity
              onPress={openCheckoutModal}
              disabled={cart.length === 0}
              style={[s.postSaleBarBtn, cart.length === 0 && { opacity: 0.45 }]}
            >
              <Text style={s.postSaleBarText}>POST SALE</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : (
        <View style={{ flex: 1 }}>
          <View style={s.statsStrip}>
            <Text style={s.statsText}>Sales: {txnStats.count}</Text>
            <Text style={s.statsText}>Revenue: {fmt(txnStats.totalRevenue)}</Text>
            {txnStats.totalOutstanding > 0 ? (
              <Text style={[s.statsText, { color: '#FBBF24' }]}>Bal: {fmt(txnStats.totalOutstanding)}</Text>
            ) : null}
          </View>
          {loadingTxns ? (
            <View style={s.center}><ActivityIndicator color="#F59E0B" /></View>
          ) : (
            <FlatList
              data={transactions}
              keyExtractor={(t) => t.id}
              contentContainerStyle={{ padding: 12, paddingBottom: 24 }}
              ListEmptyComponent={<Text style={{ color: '#94A3B8', textAlign: 'center', marginTop: 30 }}>No transactions found.</Text>}
              renderItem={({ item }) => (
                <View style={s.txnCard}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={s.txnNo}>{item.receiptNumber}</Text>
                    <View
                      style={[
                        s.badge,
                        item.syncStatus === 'pending_sync'
                          ? s.badgeAmber
                          : item.status === 'Reversed' || item.status === 'Refunded'
                            ? s.badgeRed
                            : s.badgeGreen,
                      ]}
                    >
                      <Text style={s.badgeText}>
                        {item.syncStatus === 'pending_sync' ? 'PENDING SYNC' : item.status.toUpperCase()}
                      </Text>
                    </View>
                  </View>
                  <Text style={s.prodSku}>
                    Txn: {item.transactionId} • {item.paymentMethod} • Cashier: {item.cashierName}
                  </Text>
                  <Text style={s.prodSku}>{String(item.createdAt || '').slice(0, 19).replace('T', ' ')}</Text>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 }}>
                    <Text style={s.prodPrice}>{fmt(item.total)}</Text>
                    {item.outstandingBalance > 0 ? (
                      <Text style={{ color: '#FBBF24', fontSize: 12, fontWeight: '700' }}>Bal: {fmt(item.outstandingBalance)}</Text>
                    ) : null}
                  </View>
                  <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
                    {item.syncStatus === 'server_confirmed' ? (
                      <TouchableOpacity onPress={() => setReceiptTxn(item)} style={s.histActionBtn}>
                        <Text style={s.histActionText}>View Receipt</Text>
                      </TouchableOpacity>
                    ) : null}
                    {item.syncStatus === 'server_confirmed' && item.status !== 'Reversed' && item.status !== 'Refunded' ? (
                      <TouchableOpacity
                        onPress={() => {
                          setReversalTarget(item);
                          setReversalReason('');
                          setReversalType('Reversed');
                        }}
                        style={[s.histActionBtn, { borderColor: '#EF4444' }]}
                      >
                        <Text style={[s.histActionText, { color: '#F87171' }]}>Reverse / Refund</Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                </View>
              )}
            />
          )}
        </View>
      )}

      {/* Scrollable Checkout & POST SALE Modal */}
      <Modal visible={showCheckout} animationType="slide" onRequestClose={() => setShowCheckout(false)}>
        <KeyboardAvoidingView style={{ flex: 1, backgroundColor: '#090D16' }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={[s.modalHeader, { paddingTop: Math.max(insets.top, 14) + 6 }]}>
            <TouchableOpacity onPress={() => setShowCheckout(false)} style={s.closeBtn}>
              <Ionicons name="close" size={22} color="#FDF6E9" />
            </TouchableOpacity>
            <Text style={s.modalTitle}>Checkout ({totalUnitsInCart} items)</Text>
            <View style={{ width: 36 }} />
          </View>

          <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 24 }}>
            {cart.map((c) => (
              <View key={c.sku} style={s.cartRow}>
                <View style={{ flex: 1 }}>
                  <Text style={s.prodName}>{c.name}</Text>
                  <Text style={s.prodSku}>{c.sku} • {fmt(c.unitPrice)} each</Text>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <TouchableOpacity onPress={() => changeQty(c.sku, -1)} style={s.qtyBtn}><Text style={s.qtyText}>-</Text></TouchableOpacity>
                  <Text style={{ color: '#FFF', fontWeight: '800', minWidth: 20, textAlign: 'center' }}>{c.qty}</Text>
                  <TouchableOpacity onPress={() => changeQty(c.sku, 1)} style={s.qtyBtn}><Text style={s.qtyText}>+</Text></TouchableOpacity>
                </View>
                <Text style={{ color: '#10B981', fontWeight: '800', marginLeft: 10, minWidth: 68, textAlign: 'right' }}>
                  {fmt(c.unitPrice * c.qty)}
                </Text>
              </View>
            ))}

            <View style={{ flexDirection: 'row', gap: 10, marginTop: 10 }}>
              <View style={{ flex: 1 }}>
                <Text style={s.label}>DISCOUNT ({currencySymbol})</Text>
                <TextInput style={s.input} value={discountInput} onChangeText={setDiscountInput} keyboardType="numeric" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={s.label}>TAX RATE (%)</Text>
                <TextInput style={s.input} value={taxRateInput} onChangeText={setTaxRateInput} keyboardType="numeric" />
              </View>
            </View>

            <Text style={s.label}>PAYMENT METHOD *</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {POS_PAYMENT_METHODS.map((pm) => (
                <TouchableOpacity
                  key={pm}
                  onPress={() => setPaymentMethod(pm)}
                  style={[s.pmChip, paymentMethod === pm && s.pmChipActive]}
                >
                  <Text style={[s.pmText, paymentMethod === pm && s.pmTextActive]}>{pm}</Text>
                </TouchableOpacity>
              ))}
            </View>

            <View style={{ flexDirection: 'row', gap: 10, marginTop: 10 }}>
              <View style={{ flex: 1 }}>
                <Text style={s.label}>AMOUNT PAID ({currencySymbol})</Text>
                <TextInput
                  style={s.input}
                  value={amountPaidInput}
                  onChangeText={setAmountPaidInput}
                  keyboardType="numeric"
                  placeholder={String(checkoutTotals.total)}
                  placeholderTextColor="#64748B"
                />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={s.label}>CUSTOMER (OPTIONAL)</Text>
                <TextInput style={s.input} value={customerName} onChangeText={setCustomerName} placeholder="Walk-in" placeholderTextColor="#64748B" />
              </View>
            </View>

            <Text style={s.label}>PAYMENT REFERENCE (OPTIONAL)</Text>
            <TextInput style={s.input} value={paymentRef} onChangeText={setPaymentRef} placeholder="POS / Transfer reference" placeholderTextColor="#64748B" />

            <View style={s.summaryCard}>
              <View style={s.sumRow}><Text style={s.sumLabel}>Subtotal</Text><Text style={s.sumVal}>{fmt(checkoutTotals.subtotal)}</Text></View>
              <View style={s.sumRow}><Text style={s.sumLabel}>Discount</Text><Text style={s.sumVal}>-{fmt(checkoutTotals.discount)}</Text></View>
              <View style={s.sumRow}><Text style={s.sumLabel}>Tax ({checkoutTotals.taxRate}%)</Text><Text style={s.sumVal}>{fmt(checkoutTotals.taxAmount)}</Text></View>
              <View style={s.sumRow}><Text style={s.sumGrand}>Total</Text><Text style={s.sumGrand}>{fmt(checkoutTotals.total)}</Text></View>
              <View style={s.sumRow}><Text style={s.sumLabel}>Amount Paid</Text><Text style={s.sumVal}>{fmt(checkoutTotals.amountPaid)}</Text></View>
              {checkoutTotals.outstandingBalance > 0 ? (
                <View style={s.sumRow}><Text style={{ color: '#FBBF24', fontWeight: '700' }}>Outstanding</Text><Text style={{ color: '#FBBF24', fontWeight: '700' }}>{fmt(checkoutTotals.outstandingBalance)}</Text></View>
              ) : null}
            </View>
          </ScrollView>

          <View style={[s.modalFooter, { paddingBottom: Math.max(insets.bottom, 14) + 8 }]}>
            <TouchableOpacity
              onPress={handlePostSale}
              disabled={processing || cart.length === 0}
              style={[s.postSaleBtn, (processing || cart.length === 0) && { opacity: 0.6 }]}
            >
              {processing ? <ActivityIndicator color="#0B3B2E" /> : <Text style={s.postSaleBtnText}>POST SALE • {fmt(checkoutTotals.total)}</Text>}
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Saved Transaction Receipt Preview Modal */}
      <Modal visible={!!receiptTxn} transparent animationType="slide" onRequestClose={() => setReceiptTxn(null)}>
        <View style={s.overlay}>
          <View style={[s.sheet, { paddingBottom: Math.max(insets.bottom, 16) + 8 }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <Text style={s.modalTitle}>Sales Receipt</Text>
              <TouchableOpacity onPress={() => setReceiptTxn(null)}>
                <Ionicons name="close" size={24} color="#FDF6E9" />
              </TouchableOpacity>
            </View>
            {receiptTxn ? (
              <ScrollView style={{ maxHeight: 420 }}>
                <Text style={s.txnNo}>{receiptTxn.receiptNumber}</Text>
                <Text style={s.prodSku}>Txn ID: {receiptTxn.transactionId} • Branch: {receiptTxn.branch}</Text>
                <Text style={s.prodSku}>Cashier: {receiptTxn.cashierName} • Payment: {receiptTxn.paymentMethod}</Text>
                <Text style={s.prodSku}>Date: {String(receiptTxn.createdAt || '').slice(0, 19).replace('T', ' ')}</Text>
                <View style={s.divider} />
                {receiptTxn.items.map((it) => (
                  <View key={it.id} style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 }}>
                    <Text style={{ color: '#F8FAFC', fontSize: 13, flex: 1 }}>{it.name} x{it.qty}</Text>
                    <Text style={{ color: '#CBD5E1', fontSize: 13, fontWeight: '700' }}>{fmt(it.lineTotal)}</Text>
                  </View>
                ))}
                <View style={s.divider} />
                <Text style={s.sumGrand}>Total: {fmt(receiptTxn.total)}</Text>
                <Text style={s.prodSku}>Paid: {fmt(receiptTxn.amountPaid)} • Balance: {fmt(receiptTxn.outstandingBalance)}</Text>

                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14 }}>
                  <TouchableOpacity onPress={handlePrintReceipt} style={s.histActionBtn}><Text style={s.histActionText}>Print</Text></TouchableOpacity>
                  <TouchableOpacity onPress={() => handleExportReceipt('save')} disabled={receiptBusy} style={s.histActionBtn}><Text style={s.histActionText}>Save PDF</Text></TouchableOpacity>
                  <TouchableOpacity onPress={() => handleExportReceipt('share')} disabled={receiptBusy} style={[s.histActionBtn, { backgroundColor: '#F59E0B', borderColor: '#F59E0B' }]}>
                    <Text style={[s.histActionText, { color: '#0B3B2E' }]}>Share PDF</Text>
                  </TouchableOpacity>
                </View>
              </ScrollView>
            ) : null}
          </View>
        </View>
      </Modal>

      {/* Reversal / Refund Modal */}
      <Modal visible={!!reversalTarget} transparent animationType="fade" onRequestClose={() => setReversalTarget(null)}>
        <View style={s.overlay}>
          <View style={s.sheet}>
            <Text style={s.modalTitle}>Reverse / Refund Sale</Text>
            <Text style={s.prodSku}>{reversalTarget?.transactionId} • {reversalTarget ? fmt(reversalTarget.total) : ''}</Text>
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
              {(['Reversed', 'Refunded'] as const).map((rt) => (
                <TouchableOpacity key={rt} onPress={() => setReversalType(rt)} style={[s.pmChip, reversalType === rt && s.pmChipActive]}>
                  <Text style={[s.pmText, reversalType === rt && s.pmTextActive]}>{rt}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <Text style={s.label}>REASON *</Text>
            <TextInput style={s.input} value={reversalReason} onChangeText={setReversalReason} placeholder="Enter reversal/refund reason" placeholderTextColor="#64748B" />
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 14 }}>
              <TouchableOpacity onPress={() => setReversalTarget(null)} style={[s.clearBtn, { flex: 1, alignItems: 'center' }]}><Text style={s.clearBtnText}>Cancel</Text></TouchableOpacity>
              <TouchableOpacity onPress={handleConfirmReversal} disabled={reversing} style={[s.postSaleBtn, { flex: 1 }]}>
                <Text style={s.postSaleBtnText}>{reversing ? 'Saving...' : 'Confirm'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Barcode Scanner Modal */}
      <Modal visible={showScanner} animationType="slide">
        <View style={{ flex: 1, backgroundColor: 'black' }}>
          <CameraView style={{ flex: 1 }} onBarcodeScanned={onBarcodeScanned} barcodeScannerSettings={{ barcodeTypes: ['qr', 'ean13', 'ean8', 'code128', 'upc_a', 'upc_e'] }}>
            <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
              <View style={{ width: 280, height: 180, borderWidth: 2, borderColor: '#F59E0B', borderRadius: 12 }} />
              <Text style={{ color: '#FFF', marginTop: 16, fontWeight: '700' }}>Point at product barcode</Text>
            </View>
            <View style={{ padding: 30, alignItems: 'center' }}>
              <TouchableOpacity onPress={() => setShowScanner(false)} style={{ backgroundColor: 'rgba(255,255,255,0.2)', padding: 14, borderRadius: 10 }}>
                <Text style={{ color: '#FFF', fontWeight: '700' }}>Cancel</Text>
              </TouchableOpacity>
            </View>
          </CameraView>
        </View>
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#090D16' },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#090D16' },
  header: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 12, backgroundColor: '#0B3B2E', borderBottomWidth: 1, borderBottomColor: '#1E3A30' },
  headerTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  title: { color: '#FDF6E9', fontSize: 17, fontWeight: '800' },
  subtitle: { color: '#8AA99B', fontSize: 11, marginTop: 2 },
  modeSwitch: { flexDirection: 'row', backgroundColor: '#1E3A30', borderRadius: 10, padding: 3, gap: 4 },
  modeBtn: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8 },
  modeBtnActive: { backgroundColor: '#F59E0B' },
  modeText: { color: '#8AA99B', fontSize: 12, fontWeight: '700' },
  modeTextActive: { color: '#0B3B2E' },
  search: { backgroundColor: '#1E3A30', color: '#FDF6E9', paddingHorizontal: 12, paddingVertical: 9, borderRadius: 10, borderWidth: 1, borderColor: '#2A4A3E' },
  scanBtn: { backgroundColor: '#F59E0B', paddingHorizontal: 14, paddingVertical: 9, borderRadius: 10, flexDirection: 'row', alignItems: 'center', gap: 5 },
  scanText: { color: '#0B3B2E', fontWeight: '800', fontSize: 12 },
  prodCard: { backgroundColor: '#0F172A', padding: 12, borderRadius: 12, marginBottom: 8, borderWidth: 1, borderColor: '#1E293B' },
  prodName: { color: '#F1F5F9', fontWeight: '700', fontSize: 14 },
  prodSku: { color: '#94A3B8', fontSize: 11, marginTop: 2 },
  prodPrice: { color: '#10B981', fontWeight: '800', fontSize: 14 },
  inCartPill: { backgroundColor: '#065F46', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8 },
  inCartPillText: { color: '#FDF6E9', fontSize: 10, fontWeight: '800' },
  checkoutBar: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#0B3B2E', borderTopWidth: 1, borderTopColor: '#2A4A3E', paddingHorizontal: 14, paddingTop: 10 },
  checkoutSummary: { color: '#8AA99B', fontSize: 11, fontWeight: '700' },
  checkoutTotal: { color: '#FDF6E9', fontSize: 16, fontWeight: '800' },
  clearBtn: { backgroundColor: '#1E293B', paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10 },
  clearBtnText: { color: '#CBD5E1', fontWeight: '700', fontSize: 12 },
  postSaleBarBtn: { backgroundColor: '#F59E0B', paddingHorizontal: 16, paddingVertical: 11, borderRadius: 10 },
  postSaleBarText: { color: '#0B3B2E', fontWeight: '800', fontSize: 13 },
  statsStrip: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 14, paddingVertical: 8, backgroundColor: '#0F172A', borderBottomWidth: 1, borderBottomColor: '#1E293B' },
  statsText: { color: '#10B981', fontSize: 12, fontWeight: '800' },
  txnCard: { backgroundColor: '#0F172A', padding: 12, borderRadius: 12, marginBottom: 8, borderWidth: 1, borderColor: '#1E293B' },
  txnNo: { color: '#F59E0B', fontSize: 13, fontWeight: '800' },
  badge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8 },
  badgeGreen: { backgroundColor: '#065F46' },
  badgeAmber: { backgroundColor: '#92400E' },
  badgeRed: { backgroundColor: '#7F1D1D' },
  badgeText: { color: '#FDF6E9', fontSize: 10, fontWeight: '800' },
  histActionBtn: { backgroundColor: '#1E293B', borderWidth: 1, borderColor: '#334155', paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8 },
  histActionText: { color: '#FDF6E9', fontSize: 12, fontWeight: '700' },
  modalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingBottom: 12, backgroundColor: '#0B3B2E' },
  closeBtn: { width: 36, height: 36, borderRadius: 10, backgroundColor: '#1E3A30', alignItems: 'center', justifyContent: 'center' },
  modalTitle: { color: '#FDF6E9', fontSize: 17, fontWeight: '800' },
  cartRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#0F172A', padding: 10, borderRadius: 10, marginBottom: 8, borderWidth: 1, borderColor: '#1E293B' },
  qtyBtn: { backgroundColor: '#1E293B', width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  qtyText: { color: '#FFF', fontWeight: '800', fontSize: 15 },
  label: { color: '#94A3B8', fontSize: 11, fontWeight: '700', marginTop: 10, marginBottom: 6 },
  input: { backgroundColor: '#0F172A', color: '#F8FAFC', borderWidth: 1, borderColor: '#1E293B', borderRadius: 10, padding: 10, fontSize: 14 },
  pmChip: { backgroundColor: '#0F172A', borderWidth: 1, borderColor: '#1E293B', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10 },
  pmChipActive: { backgroundColor: '#F59E0B', borderColor: '#F59E0B' },
  pmText: { color: '#CBD5E1', fontSize: 12, fontWeight: '700' },
  pmTextActive: { color: '#0B3B2E' },
  summaryCard: { backgroundColor: '#0F172A', borderRadius: 12, padding: 12, marginTop: 14, borderWidth: 1, borderColor: '#1E293B' },
  sumRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 },
  sumLabel: { color: '#94A3B8', fontSize: 13 },
  sumVal: { color: '#F8FAFC', fontSize: 13, fontWeight: '700' },
  sumGrand: { color: '#F59E0B', fontSize: 16, fontWeight: '800' },
  modalFooter: { paddingHorizontal: 16, paddingTop: 10, backgroundColor: '#0B3B2E', borderTopWidth: 1, borderTopColor: '#1E3A30' },
  postSaleBtn: { backgroundColor: '#F59E0B', paddingVertical: 14, borderRadius: 12, alignItems: 'center' },
  postSaleBtnText: { color: '#0B3B2E', fontSize: 15, fontWeight: '800' },
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.75)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: '#0F172A', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 18, maxHeight: '85%' },
  divider: { height: 1, backgroundColor: '#1E293B', marginVertical: 10 },
});
