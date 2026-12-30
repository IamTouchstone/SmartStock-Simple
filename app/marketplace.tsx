import React, { useState, useCallback, useMemo } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  Alert,
  ActivityIndicator,
  Modal,
  Image,
  Linking,
  Dimensions,
  RefreshControl,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useRouter, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as WebBrowser from 'expo-web-browser';
import * as Clipboard from 'expo-clipboard';
import * as ImagePicker from 'expo-image-picker';
import { getAuthSession } from '../services/inventoryService';
import { formatMoney, isPaystackCurrencySupported } from '../services/currencyService';
import {
  STORE_CATEGORIES,
  ShopListing,
  MarketplaceCart,
  MarketplaceOrder,
  MarketplaceOrderStatus,
  fetchShopListings,
  getMyStoreAndListings,
  getLocalCart,
  clearLocalCart,
  addItemToCart,
  replaceCartWithItem,
  updateCartItemQty,
  createMarketplaceOrder,
  verifyMarketplaceOrder,
  fetchBuyerOrders,
  fetchSellerOrders,
  updateSellerOrderStatus,
  confirmMarketplaceDelivery,
  regenerateDeliveryCode,
  cancelMarketplaceOrder,
  reportMarketplaceListing,
  submitOrderPaymentProof,
  confirmOrderPaymentReceived,
  markOrderRefunded,
  reportOrderProblem,
  rateMarketplaceOrder,
  MarketplaceReportRecord,
  fetchMyReports,
  submitReportAppeal,
} from '../services/marketplaceService';
import { ActivityRecord, fetchEntityHistory, formatActivityDateTime } from '../services/historyService';
import { MarketplaceStorePanel } from './marketplace-store';

type HubTab = 'shop' | 'mystore' | 'orders';
type OrdersSubTab = 'purchases' | 'sales';

const NEXT_SELLER_STATUSES: Partial<Record<MarketplaceOrderStatus, MarketplaceOrderStatus[]>> = {
  PAID: ['PREPARING'],
  PREPARING: ['READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'DISPATCHED'],
};

export default function MarketplaceHubScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const [activeTab, setActiveTab] = useState<HubTab>('shop');
  const [currencySymbol, setCurrencySymbol] = useState('₦');

  // Shop State
  const [activeUid, setActiveUid] = useState<string | null>(null);
  const [myStoreId, setMyStoreId] = useState<string | null>(null);
  const [shopLoading, setShopLoading] = useState(true);
  const [shopRefreshing, setShopRefreshing] = useState(false);
  const [shopOffline, setShopOffline] = useState(false);
  const [shopError, setShopError] = useState<string | null>(null);
  const [listings, setListings] = useState<ShopListing[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [selectedArea, setSelectedArea] = useState<string>('All');
  const [storeFilter, setStoreFilter] = useState<{ id: string; name: string } | null>(null);

  // Listing Detail & Report Modal
  const [detailListing, setDetailListing] = useState<ShopListing | null>(null);
  const [detailPhotoIndex, setDetailPhotoIndex] = useState(0);
  const [detailQty, setDetailQty] = useState(1);
  const [showReportBox, setShowReportBox] = useState(false);
  const [reportReason, setReportReason] = useState('');
  const [submittingReport, setSubmittingReport] = useState(false);

  // Cart & Checkout Modal
  const [cart, setCart] = useState<MarketplaceCart>({
    storeId: null,
    storeName: '',
    currency: 'NGN',
    storeDeliveryOption: 'Pickup only',
    storeDeliveryFee: 0,
    hasDeliveryFeeSet: false,
    storePaymentEnabled: false,
    items: [],
  });
  const [showCartModal, setShowCartModal] = useState(false);
  const [deliveryMode, setDeliveryMode] = useState<'Pickup' | 'Delivery' | 'Buyer-arranged pickup'>('Pickup');
  const [checkoutPaymentMethod, setCheckoutPaymentMethod] = useState<'DIRECT_BANK_TRANSFER' | 'PAY_ON_PICKUP' | 'PAY_ON_DELIVERY'>('DIRECT_BANK_TRANSFER');
  const [buyerName, setBuyerName] = useState('');
  const [buyerPhone, setBuyerPhone] = useState('');
  const [buyerEmail, setBuyerEmail] = useState('');
  const [buyerAddress, setBuyerAddress] = useState('');
  const [buyerArea, setBuyerArea] = useState('');
  const [buyerCity, setBuyerCity] = useState('');
  const [checkingOut, setCheckingOut] = useState(false);

  // Orders State
  const [ordersSubTab, setOrdersSubTab] = useState<OrdersSubTab>('purchases');
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [buyerOrders, setBuyerOrders] = useState<MarketplaceOrder[]>([]);
  const [sellerOrders, setSellerOrders] = useState<MarketplaceOrder[]>([]);
  const [selectedOrder, setSelectedOrder] = useState<MarketplaceOrder | null>(null);
  const [orderTimeline, setOrderTimeline] = useState<ActivityRecord[]>([]);
  const [updatingOrder, setUpdatingOrder] = useState(false);
  const [deliveryCodeInput, setDeliveryCodeInput] = useState('');
  const [cancelReasonInput, setCancelReasonInput] = useState('');
  const [proofPhotoUri, setProofPhotoUri] = useState<string | null>(null);
  const [transferNoteInput, setTransferNoteInput] = useState('');
  const [rejectReasonInput, setRejectReasonInput] = useState('');
  const [disputeCategory, setDisputeCategory] = useState('item_not_received');
  const [disputeDesc, setDisputeDesc] = useState('');
  const [disputePhotoUri, setDisputePhotoUri] = useState<string | null>(null);
  const [showDisputeBox, setShowDisputeBox] = useState(false);
  const [ratingStars, setRatingStars] = useState(5);
  const [ratingComment, setRatingComment] = useState('');
  const [showReportsModal, setShowReportsModal] = useState(false);
  const [myFiledReports, setMyFiledReports] = useState<MarketplaceReportRecord[]>([]);
  const [reportsAgainstMe, setReportsAgainstMe] = useState<MarketplaceReportRecord[]>([]);
  const [appealDraft, setAppealDraft] = useState<Record<string, string>>({});
  const [isAdmin, setIsAdmin] = useState(false);
  const [checkoutIdempotencyKey, setCheckoutIdempotencyKey] = useState(() => `chk-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`);

  const loadShopAndCart = useCallback(async () => {
    setShopLoading(true);
    setShopError(null);
    try {
      const { user } = await getAuthSession();
      if (!user) {
        router.replace('/phone-login');
        return;
      }
      const uid = String(user.uid || user.id || '');
      const switchedAccount = Boolean(activeUid && uid && activeUid !== uid);
      if (switchedAccount) {
        setMyStoreId(null);
        setBuyerAddress('');
        setBuyerArea('');
        setBuyerCity('');
      }
      setActiveUid(uid);
      setCurrencySymbol(user.currency_symbol || '₦');
      setIsAdmin(Boolean(user.isAdmin || String(user.role || '').toLowerCase() === 'superadmin'));
      setBuyerName((prev) => (switchedAccount || !prev) ? (user.fullName || '') : prev);
      setBuyerPhone((prev) => (switchedAccount || !prev) ? (user.phone || '') : prev);
      setBuyerEmail((prev) => (switchedAccount || !prev) ? (user.email || '') : prev);

      const [shopRes, localCart, myStoreRes] = await Promise.all([
        fetchShopListings(),
        getLocalCart(),
        getMyStoreAndListings().catch(() => ({ store: null })),
      ]);
      setMyStoreId(myStoreRes?.store?.id || null);
      if (shopRes.success) {
        setListings(shopRes.listings);
        setShopOffline(Boolean(shopRes.offline));
      } else {
        setShopOffline(false);
        setShopError(shopRes.error || 'Could not load products. Tap to retry.');
      }
      setCart(localCart);
    } finally {
      setShopLoading(false);
      setShopRefreshing(false);
    }
  }, [router, activeUid]);

  const loadOrders = useCallback(async () => {
    setOrdersLoading(true);
    try {
      const [bRes, sRes] = await Promise.all([fetchBuyerOrders(), fetchSellerOrders()]);
      if (bRes.success) setBuyerOrders(bRes.orders);
      if (sRes.success) setSellerOrders(sRes.orders);
    } finally {
      setOrdersLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadShopAndCart();
      loadOrders();
    }, [loadShopAndCart, loadOrders])
  );

  const availableAreas = useMemo(() => {
    const set = new Set<string>();
    listings.forEach((l) => {
      if (l.area && l.area.trim()) set.add(l.area.trim());
    });
    return ['All', ...Array.from(set).sort()];
  }, [listings]);

  const filteredListings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return listings.filter((l) => {
      if (storeFilter && l.storeId !== storeFilter.id) return false;
      if (selectedCategory !== 'All' && l.category.toLowerCase() !== selectedCategory.toLowerCase()) return false;
      if (selectedArea !== 'All' && l.area.toLowerCase() !== selectedArea.toLowerCase()) return false;
      if (!q) return true;
      return [l.title, l.category, l.storeName, l.area, l.city]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [listings, storeFilter, selectedCategory, selectedArea, searchQuery]);

  const cartItemCount = useMemo(
    () => cart.items.reduce((sum, it) => sum + (Number(it.quantity) || 0), 0),
    [cart.items]
  );

  const cartSubtotal = useMemo(
    () => cart.items.reduce((sum, it) => sum + (Number(it.publicPrice) || 0) * (Number(it.quantity) || 0), 0),
    [cart.items]
  );

  const deliveryFee = deliveryMode === 'Delivery' ? Number(cart.storeDeliveryFee) || 0 : 0;
  const cartTotal = cartSubtotal + deliveryFee;

  const handleAddToCart = async (listing: ShopListing, qty: number, openCartAfter = false) => {
    const res = await addItemToCart(listing, qty);
    if (res.status === 'error') {
      Alert.alert('Cannot Add Item', res.error || 'Could not add item to cart.');
      return;
    }
    if (res.status === 'conflict') {
      Alert.alert(
        'Switch Store Cart?',
        `Your cart has items from ${res.conflictStoreName}. Start new cart for ${listing.storeName}?`,
        [
          { text: 'Keep Current Cart', style: 'cancel' },
          {
            text: 'Start New Cart',
            style: 'destructive',
            onPress: async () => {
              const next = await replaceCartWithItem(listing, qty);
              setCart(next);
              setDeliveryMode('Pickup');
              setDetailListing(null);
              if (openCartAfter) setShowCartModal(true);
            },
          },
        ]
      );
      return;
    }
    setCart(res.cart);
    setDetailListing(null);
    if (openCartAfter) {
      setShowCartModal(true);
    } else {
      Alert.alert('Added to Cart', `${qty} x ${listing.title} added to your cart.`);
    }
  };

  const handleWhatsAppChat = async (listing: ShopListing) => {
    const digits = String(listing.storeWhatsapp || '').replace(/[^\d]/g, '');
    if (!digits) {
      Alert.alert('WhatsApp Unavailable', 'This store has not provided a valid WhatsApp number.');
      return;
    }
    const text = encodeURIComponent(`Hello ${listing.storeName}, I saw "${listing.title}" on SmartStock Marketplace.`);
    const url = `https://wa.me/${digits}?text=${text}`;
    await Linking.openURL(url).catch(() => Alert.alert('Error', 'Could not open WhatsApp.'));
  };

  const handlePlaceOrder = async () => {
    if (checkingOut || cart.items.length === 0 || !cart.storeId) return;
    if (checkoutPaymentMethod === 'DIRECT_BANK_TRANSFER' && !cart.storePaymentEnabled) {
      Alert.alert('Bank Transfer Unavailable', 'Seller has not configured a payout account yet. Choose Pay on Pickup/Delivery or chat on WhatsApp.');
      return;
    }
    if (deliveryMode === 'Delivery') {
      if (cart.storeDeliveryOption === 'Pickup only') {
        Alert.alert('Delivery Unavailable', 'This store supports Pickup only.');
        return;
      }
      if (!cart.hasDeliveryFeeSet) {
        Alert.alert('Delivery Fee Not Set', 'Seller has not set a delivery fee yet. Choose Pickup or contact seller.');
        return;
      }
    }

    setCheckingOut(true);
    try {
      const created = await createMarketplaceOrder({
        storeId: cart.storeId,
        items: cart.items.map((it) => ({ listingId: it.listingId, quantity: it.quantity })),
        deliveryOption: deliveryMode,
        paymentMethod: checkoutPaymentMethod,
        buyerName,
        buyerPhone,
        buyerEmail,
        buyerAddress,
        buyerArea,
        buyerCity,
        idempotencyKey: checkoutIdempotencyKey,
        expectedDeliveryFee: deliveryFee,
        expectedTotal: cartTotal,
      });
      if (!created.success || !created.order) {
        Alert.alert('Checkout Error', created.error || 'Could not place order.');
        return;
      }

      const empty = await clearLocalCart();
      setCart(empty);
      setCheckoutIdempotencyKey(`chk-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`);
      setShowCartModal(false);
      await Promise.all([loadShopAndCart(), loadOrders()]);
      setOrdersSubTab('purchases');
      setActiveTab('orders');
      setSelectedOrder(created.order);

      if (created.pendingSync) {
        Alert.alert('Order Queued (Waiting for Connection)', `Reference ${created.order.reference} saved locally and will sync when internet returns.`);
      } else if (checkoutPaymentMethod === 'DIRECT_BANK_TRANSFER') {
        Alert.alert('Order Placed — Awaiting Payment', 'Transfer the exact total to the seller bank details shown on your order, then tap "I Have Paid".');
      } else {
        Alert.alert('Order Placed', `Order ${created.order.reference} created (${created.order.status}).`);
      }
    } finally {
      setCheckingOut(false);
    }
  };

  const handleUpdateOrderStatus = async (order: MarketplaceOrder, nextStatus: MarketplaceOrderStatus) => {
    if (updatingOrder) return;
    setUpdatingOrder(true);
    try {
      const res = await updateSellerOrderStatus(order.id, nextStatus);
      if (!res.success || !res.order) {
        Alert.alert('Update Failed', res.error || 'Could not update order status.');
        return;
      }
      setSellerOrders((prev) => prev.map((o) => (o.id === order.id ? res.order! : o)));
      setSelectedOrder(res.order);
    } finally {
      setUpdatingOrder(false);
    }
  };

  const ordersToDisplay = ordersSubTab === 'purchases' ? buyerOrders : sellerOrders;

  return (
    <View style={styles.container}>
      <StatusBar style="light" />
      {/* Header */}
      <View style={[styles.header, { paddingTop: Math.max(insets.top, 14) + 6 }]}>
        <TouchableOpacity onPress={() => router.back()} style={styles.iconBtn}>
          <Ionicons name="arrow-back" size={20} color="#FDF6E9" />
        </TouchableOpacity>
        <View style={{ flex: 1, marginLeft: 12 }}>
          <Text style={styles.headerTitle}>Marketplace</Text>
          <Text style={styles.headerSubtitle}>Buy and sell from real shops</Text>
        </View>
        <TouchableOpacity onPress={() => setShowCartModal(true)} style={styles.cartBtn}>
          <Ionicons name="cart-outline" size={20} color="#FDF6E9" />
          {cartItemCount > 0 ? (
            <View style={styles.cartBadge}>
              <Text style={styles.cartBadgeText}>{cartItemCount}</Text>
            </View>
          ) : null}
        </TouchableOpacity>
      </View>

      {/* Top Segmented Tabs */}
      <View style={styles.tabBar}>
        {(['shop', 'mystore', 'orders'] as HubTab[]).map((tab) => {
          const label = tab === 'shop' ? 'Shop' : tab === 'mystore' ? 'My Store' : 'Orders';
          const active = activeTab === tab;
          return (
            <TouchableOpacity
              key={tab}
              onPress={() => {
                setActiveTab(tab);
                if (tab === 'orders') loadOrders();
                if (tab === 'shop') loadShopAndCart();
              }}
              style={[styles.tabItem, active && styles.tabItemActive]}
            >
              <Text style={[styles.tabText, active && styles.tabTextActive]}>{label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* TAB 1: SHOP */}
      {activeTab === 'shop' ? (
        <ScrollView
          contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
          refreshControl={
            <RefreshControl
              refreshing={shopRefreshing}
              onRefresh={() => {
                setShopRefreshing(true);
                loadShopAndCart();
              }}
              tintColor="#F59E0B"
            />
          }
        >
          {shopOffline ? (
            <View style={{ backgroundColor: '#78350F', borderRadius: 10, padding: 10, marginBottom: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <Text style={{ color: '#FDE68A', fontSize: 12, fontWeight: '700', flex: 1 }}>
                Offline — showing cached products. Pull down to refresh.
              </Text>
            </View>
          ) : null}
          <View style={styles.searchRow}>
            <Ionicons name="search-outline" size={18} color="#8AA99B" />
            <TextInput
              style={styles.searchInput}
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder="Search products, stores, or areas..."
              placeholderTextColor="#8AA99B"
            />
            {searchQuery ? (
              <TouchableOpacity onPress={() => setSearchQuery('')}>
                <Ionicons name="close-circle" size={18} color="#8AA99B" />
              </TouchableOpacity>
            ) : null}
          </View>

          {storeFilter ? (
            <View style={styles.storeFilterBanner}>
              <Text style={styles.storeFilterText}>Store: {storeFilter.name}</Text>
              <TouchableOpacity onPress={() => setStoreFilter(null)}>
                <Text style={styles.storeFilterClear}>Show All</Text>
              </TouchableOpacity>
            </View>
          ) : null}

          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 12 }}>
            {['All', ...STORE_CATEGORIES].map((cat) => (
              <TouchableOpacity
                key={cat}
                onPress={() => setSelectedCategory(cat)}
                style={[styles.chip, selectedCategory === cat && styles.chipActive]}
              >
                <Text style={[styles.chipText, selectedCategory === cat && styles.chipTextActive]}>{cat}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          {availableAreas.length > 1 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 8 }}>
              {availableAreas.map((area) => (
                <TouchableOpacity
                  key={area}
                  onPress={() => setSelectedArea(area)}
                  style={[styles.areaChip, selectedArea === area && styles.areaChipActive]}
                >
                  <Text style={[styles.areaChipText, selectedArea === area && styles.areaChipTextActive]}>
                    {area === 'All' ? 'All Areas' : area}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          ) : null}

          {shopLoading ? (
            <View style={{ paddingVertical: 40, alignItems: 'center' }}>
              <ActivityIndicator size="large" color="#F59E0B" />
            </View>
          ) : shopError ? (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyText}>{shopError}</Text>
              <TouchableOpacity onPress={loadShopAndCart} style={[styles.primaryBtn, { marginTop: 12 }]}>
                <Text style={styles.primaryBtnText}>Retry</Text>
              </TouchableOpacity>
            </View>
          ) : filteredListings.length === 0 ? (
            <View style={styles.emptyCard}>
              <Ionicons name="storefront-outline" size={32} color="#8AA99B" />
              <Text style={[styles.emptyText, { marginTop: 8 }]}>No products found. Try another search.</Text>
              <TouchableOpacity onPress={loadShopAndCart} style={[styles.secondaryBtn, { marginTop: 12 }]}>
                <Text style={styles.secondaryBtnText}>Retry</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={{ marginTop: 14, gap: 10 }}>
              {filteredListings.map((item) => {
                const isOwn = Boolean(myStoreId && item.storeId === myStoreId);
                const itemPhotos = Array.isArray(item.imageUrls) && item.imageUrls.length > 0
                  ? item.imageUrls
                  : (item.photoUrl ? [item.photoUrl] : []);
                const coverUrl = itemPhotos[0] || item.photoUrl || null;
                return (
                <TouchableOpacity
                  key={item.id}
                  activeOpacity={0.85}
                  onPress={() => {
                    setDetailListing(item);
                    setDetailPhotoIndex(0);
                    setDetailQty(1);
                    setShowReportBox(false);
                    setReportReason('');
                  }}
                  style={styles.productCard}
                >
                  <View style={{ position: 'relative' }}>
                    {coverUrl ? (
                      <Image source={{ uri: coverUrl }} style={styles.productPhoto} />
                    ) : (
                      <View style={styles.productPhotoPlaceholder}>
                        <Ionicons name={item.type === 'Service' ? 'briefcase-outline' : 'cube-outline'} size={24} color="#8AA99B" />
                      </View>
                    )}
                    {itemPhotos.length > 1 ? (
                      <View style={{ position: 'absolute', bottom: 4, right: 4, backgroundColor: 'rgba(0,0,0,0.7)', paddingHorizontal: 5, paddingVertical: 2, borderRadius: 6 }}>
                        <Text style={{ color: '#FDF6E9', fontSize: 10, fontWeight: '800' }}>{itemPhotos.length} photos</Text>
                      </View>
                    ) : null}
                  </View>
                  <View style={{ flex: 1 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 6 }}>
                      <Text style={[styles.productTitle, { flex: 1 }]} numberOfLines={2}>{item.title}</Text>
                      {isOwn ? (
                        <View style={[styles.stockBadge, { backgroundColor: '#F59E0B' }]}>
                          <Text style={[styles.stockBadgeText, { color: '#0B3B2E' }]}>Your Store</Text>
                        </View>
                      ) : null}
                    </View>
                    <Text style={styles.productPrice}>
                      {item.priceOnRequest
                        ? 'Price on Request'
                        : formatMoney(item.publicPrice, item.currency || 'NGN')}
                    </Text>
                    <Text style={styles.productMeta} numberOfLines={1}>
                      {item.storeName} • {item.area || item.city}
                    </Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 6, gap: 6 }}>
                      <View
                        style={[
                          styles.stockBadge,
                          item.stockStatus === 'Out of Stock'
                            ? styles.stockOut
                            : item.stockStatus === 'Low Stock'
                            ? styles.stockLow
                            : styles.stockIn,
                        ]}
                      >
                        <Text style={styles.stockBadgeText}>{item.stockStatus}</Text>
                      </View>
                      <Text style={styles.productCategory}>{item.category}</Text>
                    </View>
                  </View>
                </TouchableOpacity>
                );
              })}
            </View>
          )}
        </ScrollView>
      ) : null}

      {/* TAB 2: MY STORE */}
      {activeTab === 'mystore' ? <MarketplaceStorePanel embedded /> : null}

      {/* TAB 3: ORDERS */}
      {activeTab === 'orders' ? (
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
          <View style={styles.subTabBar}>
            <TouchableOpacity
              onPress={() => setOrdersSubTab('purchases')}
              style={[styles.subTabBtn, ordersSubTab === 'purchases' && styles.subTabBtnActive]}
            >
              <Text style={[styles.subTabText, ordersSubTab === 'purchases' && styles.subTabTextActive]}>
                My Purchases ({buyerOrders.length})
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => setOrdersSubTab('sales')}
              style={[styles.subTabBtn, ordersSubTab === 'sales' && styles.subTabBtnActive]}
            >
              <Text style={[styles.subTabText, ordersSubTab === 'sales' && styles.subTabTextActive]}>
                Sales Orders ({sellerOrders.length})
              </Text>
            </TouchableOpacity>
          </View>

          {/* Reports / Appeals & Admin Review */}
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
            <TouchableOpacity
              onPress={async () => {
                setShowReportsModal(true);
                const r = await fetchMyReports();
                if (r.success) {
                  setMyFiledReports(r.filed);
                  setReportsAgainstMe(r.againstMe);
                }
              }}
              style={[styles.secondaryBtn, { flex: 1, paddingVertical: 8 }]}
            >
              <Text style={styles.secondaryBtnText}>Reports & Appeals</Text>
            </TouchableOpacity>
            {isAdmin ? (
              <TouchableOpacity
                onPress={() => router.push('/admin-reports' as any)}
                style={[styles.secondaryBtn, { flex: 1, paddingVertical: 8, borderColor: '#F59E0B' }]}
              >
                <Text style={[styles.secondaryBtnText, { color: '#F59E0B' }]}>Admin Review</Text>
              </TouchableOpacity>
            ) : null}
          </View>

          {ordersLoading ? (
            <View style={{ paddingVertical: 40, alignItems: 'center' }}>
              <ActivityIndicator size="large" color="#F59E0B" />
            </View>
          ) : ordersToDisplay.length === 0 ? (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyText}>
                {ordersSubTab === 'purchases' ? 'You have not placed any orders yet.' : 'No sales orders yet.'}
              </Text>
            </View>
          ) : (
            <View style={{ marginTop: 12, gap: 10 }}>
              {ordersToDisplay.map((ord) => (
                <TouchableOpacity
                  key={ord.id}
                  onPress={async () => {
                    setSelectedOrder(ord);
                    setOrderTimeline([]);
                    const tRes = await fetchEntityHistory('order', ord.id);
                    if (tRes.success) setOrderTimeline(tRes.items);
                  }}
                  style={styles.orderCard}
                >
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={styles.orderRef}>{ord.reference}</Text>
                    <View style={styles.orderStatusBadge}>
                      <Text style={styles.orderStatusText}>{ord.status}</Text>
                    </View>
                  </View>
                  <Text style={styles.orderMeta}>
                    {ordersSubTab === 'purchases' ? ord.storeName : ord.buyerName} • {ord.items.length} item(s) • {ord.deliveryOption}
                  </Text>
                  <Text style={styles.orderTotal}>
                    {formatMoney(ord.total, ord.currency || 'NGN')}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          )}
        </ScrollView>
      ) : null}

      {/* LISTING DETAIL MODAL */}
      <Modal visible={Boolean(detailListing)} animationType="slide" onRequestClose={() => setDetailListing(null)}>
        {detailListing ? (
          <View style={[styles.container, { paddingTop: Math.max(insets.top, 14) }]}>
            <View style={styles.header}>
              <TouchableOpacity onPress={() => setDetailListing(null)} style={styles.iconBtn}>
                <Ionicons name="close" size={20} color="#FDF6E9" />
              </TouchableOpacity>
              <Text style={styles.headerTitle}>Listing Details</Text>
              <View style={{ width: 36 }} />
            </View>
            <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
              {(() => {
                const detailPhotos = Array.isArray(detailListing.imageUrls) && detailListing.imageUrls.length > 0
                  ? detailListing.imageUrls
                  : (detailListing.photoUrl ? [detailListing.photoUrl] : []);
                const slideW = Math.max(260, Dimensions.get('window').width - 32);
                if (detailPhotos.length === 0) {
                  return (
                    <View style={styles.detailImagePlaceholder}>
                      <Ionicons name="cube-outline" size={48} color="#8AA99B" />
                    </View>
                  );
                }
                return (
                  <View>
                    <ScrollView
                      horizontal
                      pagingEnabled
                      showsHorizontalScrollIndicator={false}
                      onMomentumScrollEnd={(e) => {
                        const idx = Math.round(e.nativeEvent.contentOffset.x / slideW);
                        setDetailPhotoIndex(Math.max(0, Math.min(detailPhotos.length - 1, idx)));
                      }}
                    >
                      {detailPhotos.map((u, idx) => (
                        <Image key={`${u}-${idx}`} source={{ uri: u }} style={[styles.detailImage, { width: slideW }]} />
                      ))}
                    </ScrollView>
                    {detailPhotos.length > 1 ? (
                      <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6, marginTop: 8 }}>
                        {detailPhotos.map((_, idx) => (
                          <View
                            key={idx}
                            style={{
                              width: idx === detailPhotoIndex ? 14 : 6,
                              height: 6,
                              borderRadius: 3,
                              backgroundColor: idx === detailPhotoIndex ? '#F59E0B' : '#2A4A3E',
                            }}
                          />
                        ))}
                        <Text style={{ color: '#8AA99B', fontSize: 11, marginLeft: 6 }}>
                          {detailPhotoIndex + 1} / {detailPhotos.length}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                );
              })()}

              <Text style={styles.detailTitle}>{detailListing.title}</Text>
              <Text style={styles.detailPrice}>
                {detailListing.priceOnRequest
                  ? 'Price on Request'
                  : formatMoney(detailListing.publicPrice, detailListing.currency || 'NGN')}
              </Text>
              <Text style={styles.detailStore}>
                {detailListing.storeName} • {detailListing.area || detailListing.city} • {detailListing.stockStatus}
              </Text>

              {/* Store Trust Signals */}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                {detailListing.storeVerified ? (
                  <View style={[styles.stockBadge, { backgroundColor: '#065F46' }]}>
                    <Text style={styles.stockBadgeText}>Verified Store</Text>
                  </View>
                ) : null}
                {(detailListing.storeCompletedOrders || 0) > 0 ? (
                  <View style={[styles.stockBadge, { backgroundColor: '#1E3A30' }]}>
                    <Text style={styles.stockBadgeText}>{detailListing.storeCompletedOrders} Completed Orders</Text>
                  </View>
                ) : null}
                {(detailListing.storeRatingCount || 0) > 0 ? (
                  <View style={[styles.stockBadge, { backgroundColor: '#78350F' }]}>
                    <Text style={styles.stockBadgeText}>
                      ★ {Number(detailListing.storeRatingAverage || 0).toFixed(1)} ({detailListing.storeRatingCount})
                    </Text>
                  </View>
                ) : null}
                {detailListing.storeMemberSince ? (
                  <View style={[styles.stockBadge, { backgroundColor: '#1E293B' }]}>
                    <Text style={styles.stockBadgeText}>
                      Member since {String(detailListing.storeMemberSince).slice(0, 10)}
                    </Text>
                  </View>
                ) : null}
              </View>

              {detailListing.storeScamAlertConfirmed ? (
                <View style={{ backgroundColor: '#7F1D1D', borderRadius: 10, padding: 10, marginTop: 10, borderWidth: 1, borderColor: '#EF4444' }}>
                  <Text style={{ color: '#FCA5A5', fontSize: 12, fontWeight: '800' }}>
                    SCAMMER / FRAUD ALERT (ADMIN CONFIRMED)
                  </Text>
                  {detailListing.storeScamAlertNote ? (
                    <Text style={{ color: '#FECACA', fontSize: 11, marginTop: 2 }}>{detailListing.storeScamAlertNote}</Text>
                  ) : null}
                </View>
              ) : null}

              {detailListing.description ? (
                <Text style={styles.detailDesc}>{detailListing.description}</Text>
              ) : null}

              {myStoreId && detailListing.storeId === myStoreId ? (
                <View style={{ gap: 10, marginTop: 18 }}>
                  <View style={styles.warningBox}>
                    <Text style={styles.warningText}>Your Store listing — self-purchase is disabled.</Text>
                  </View>
                  <View style={{ flexDirection: 'row', gap: 10 }}>
                    <TouchableOpacity
                      onPress={() => {
                        setStoreFilter({ id: detailListing.storeId, name: detailListing.storeName });
                        setDetailListing(null);
                      }}
                      style={[styles.secondaryBtn, { flex: 1 }]}
                    >
                      <Text style={styles.secondaryBtnText}>View Store</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => {
                        setDetailListing(null);
                        setActiveTab('mystore');
                      }}
                      style={[styles.primaryBtn, { flex: 1 }]}
                    >
                      <Text style={styles.primaryBtnText}>Edit Listing</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              ) : (
                <>
                  <View style={styles.qtyRow}>
                    <Text style={styles.label}>QUANTITY</Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                      <TouchableOpacity
                        onPress={() => setDetailQty((q) => Math.max(1, q - 1))}
                        style={styles.qtyBtn}
                      >
                        <Ionicons name="remove" size={18} color="#FDF6E9" />
                      </TouchableOpacity>
                      <Text style={styles.qtyValue}>{detailQty}</Text>
                      <TouchableOpacity
                        onPress={() => setDetailQty((q) => q + 1)}
                        style={styles.qtyBtn}
                      >
                        <Ionicons name="add" size={18} color="#FDF6E9" />
                      </TouchableOpacity>
                    </View>
                  </View>

                  <View style={{ gap: 10, marginTop: 18 }}>
                    <TouchableOpacity
                      onPress={() => handleAddToCart(detailListing, detailQty, false)}
                      style={styles.primaryBtn}
                    >
                      <Text style={styles.primaryBtnText}>Add to Cart</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      onPress={() => handleAddToCart(detailListing, detailQty, true)}
                      style={[styles.secondaryBtn, { borderColor: '#E91E63', backgroundColor: '#E91E63' }]}
                    >
                      <Text style={[styles.secondaryBtnText, { color: '#FFFFFF' }]}>Buy Now</Text>
                    </TouchableOpacity>

                    <View style={{ flexDirection: 'row', gap: 10 }}>
                      <TouchableOpacity
                        onPress={() => handleWhatsAppChat(detailListing)}
                        style={[styles.secondaryBtn, { flex: 1 }]}
                      >
                        <Text style={styles.secondaryBtnText}>Chat on WhatsApp</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        onPress={() => {
                          setStoreFilter({ id: detailListing.storeId, name: detailListing.storeName });
                          setDetailListing(null);
                        }}
                        style={[styles.secondaryBtn, { flex: 1 }]}
                      >
                        <Text style={styles.secondaryBtnText}>View Store</Text>
                      </TouchableOpacity>
                    </View>

                    <TouchableOpacity
                      onPress={() => setShowReportBox((v) => !v)}
                      style={[styles.secondaryBtn, { borderColor: '#EF4444' }]}
                    >
                      <Text style={[styles.secondaryBtnText, { color: '#FCA5A5' }]}>Report Listing</Text>
                    </TouchableOpacity>

                    {showReportBox ? (
                      <View style={{ gap: 8, marginTop: 4 }}>
                        <TextInput
                          style={styles.input}
                          value={reportReason}
                          onChangeText={setReportReason}
                          placeholder="Reason for reporting this listing..."
                          placeholderTextColor="#8AA99B"
                        />
                        <TouchableOpacity
                          disabled={submittingReport}
                          onPress={async () => {
                            if (submittingReport) return;
                            setSubmittingReport(true);
                            const r = await reportMarketplaceListing(detailListing.id, reportReason);
                            setSubmittingReport(false);
                            if (r.success) {
                              setShowReportBox(false);
                              setReportReason('');
                              Alert.alert('Report Submitted', 'Thank you. Your report has been recorded.');
                            } else {
                              Alert.alert('Report Error', r.error || 'Could not submit report.');
                            }
                          }}
                          style={[styles.primaryBtn, { backgroundColor: '#EF4444' }]}
                        >
                          <Text style={[styles.primaryBtnText, { color: '#FFFFFF' }]}>
                            {submittingReport ? 'Submitting...' : 'Submit Report'}
                          </Text>
                        </TouchableOpacity>
                      </View>
                    ) : null}
                  </View>
                </>
              )}
            </ScrollView>
          </View>
        ) : null}
      </Modal>

      {/* CART & CHECKOUT MODAL */}
      <Modal visible={showCartModal} animationType="slide" onRequestClose={() => setShowCartModal(false)}>
        <View style={[styles.container, { paddingTop: Math.max(insets.top, 14) }]}>
          <View style={styles.header}>
            <TouchableOpacity onPress={() => setShowCartModal(false)} style={styles.iconBtn}>
              <Ionicons name="close" size={20} color="#FDF6E9" />
            </TouchableOpacity>
            <Text style={styles.headerTitle}>Cart & Checkout</Text>
            <View style={{ width: 36 }} />
          </View>

          <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
            {cart.items.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyText}>Your cart is empty.</Text>
              </View>
            ) : (
              <>
                <Text style={styles.storeBannerText}>Store: {cart.storeName}</Text>

                {cart.items.map((it) => (
                  <View key={it.listingId} style={styles.cartItemCard}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.productTitle}>{it.title}</Text>
                      <Text style={styles.productPrice}>
                        {currencySymbol}{Number(it.publicPrice).toLocaleString('en-GB')}
                      </Text>
                    </View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <TouchableOpacity
                        onPress={async () => setCart(await updateCartItemQty(it.listingId, it.quantity - 1))}
                        style={styles.qtyBtn}
                      >
                        <Ionicons name="remove" size={16} color="#FDF6E9" />
                      </TouchableOpacity>
                      <Text style={styles.qtyValue}>{it.quantity}</Text>
                      <TouchableOpacity
                        onPress={async () => setCart(await updateCartItemQty(it.listingId, it.quantity + 1))}
                        style={styles.qtyBtn}
                      >
                        <Ionicons name="add" size={16} color="#FDF6E9" />
                      </TouchableOpacity>
                      <TouchableOpacity
                        onPress={async () => setCart(await updateCartItemQty(it.listingId, 0))}
                        style={{ marginLeft: 6 }}
                      >
                        <Ionicons name="trash-outline" size={18} color="#F87171" />
                      </TouchableOpacity>
                    </View>
                  </View>
                ))}

                {/* Fulfilment Option */}
                <Text style={styles.label}>FULFILMENT OPTION</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  <TouchableOpacity
                    onPress={() => setDeliveryMode('Pickup')}
                    style={[styles.chip, deliveryMode === 'Pickup' && styles.chipActive]}
                  >
                    <Text style={[styles.chipText, deliveryMode === 'Pickup' && styles.chipTextActive]}>
                      Pickup (Free)
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => setDeliveryMode('Buyer-arranged pickup')}
                    style={[styles.chip, deliveryMode === 'Buyer-arranged pickup' && styles.chipActive]}
                  >
                    <Text style={[styles.chipText, deliveryMode === 'Buyer-arranged pickup' && styles.chipTextActive]}>
                      Buyer-arranged pickup
                    </Text>
                  </TouchableOpacity>
                  {cart.storeDeliveryOption !== 'Pickup only' ? (
                    <TouchableOpacity
                      onPress={() => setDeliveryMode('Delivery')}
                      style={[styles.chip, deliveryMode === 'Delivery' && styles.chipActive]}
                    >
                      <Text style={[styles.chipText, deliveryMode === 'Delivery' && styles.chipTextActive]}>
                        Delivery ({cart.hasDeliveryFeeSet ? formatMoney(cart.storeDeliveryFee, cart.currency || 'NGN') : 'Fee not set'})
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                </View>

                {/* Payment Method */}
                <Text style={styles.label}>PAYMENT METHOD</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {([
                    { key: 'DIRECT_BANK_TRANSFER', label: 'Direct Bank Transfer' },
                    { key: 'PAY_ON_PICKUP', label: 'Pay on Pickup' },
                    { key: 'PAY_ON_DELIVERY', label: 'Pay on Delivery' },
                  ] as const).map((pm) => (
                    <TouchableOpacity
                      key={pm.key}
                      onPress={() => setCheckoutPaymentMethod(pm.key)}
                      style={[styles.chip, checkoutPaymentMethod === pm.key && styles.chipActive]}
                    >
                      <Text style={[styles.chipText, checkoutPaymentMethod === pm.key && styles.chipTextActive]}>
                        {pm.label}
                      </Text>
                    </TouchableOpacity>
                  ))}
                  <View style={[styles.chip, { opacity: 0.5, borderStyle: 'dashed' }]}>
                    <Text style={styles.chipText}>Protected Payment (Coming Soon)</Text>
                  </View>
                </View>

                <View style={{ backgroundColor: '#132A22', borderRadius: 10, padding: 10, marginTop: 10, borderWidth: 1, borderColor: '#2A4A3E' }}>
                  <Text style={{ color: '#CBD5E1', fontSize: 12 }}>
                    Direct Transfer = pay seller directly. SmartStock does not hold money. Protected Payment (Escrow) = Coming Soon.
                  </Text>
                </View>

                {/* Buyer Checkout Form */}
                <Text style={styles.label}>FULL NAME *</Text>
                <TextInput style={styles.input} value={buyerName} onChangeText={setBuyerName} placeholder="Full Name" placeholderTextColor="#8AA99B" />

                <Text style={styles.label}>PHONE NUMBER *</Text>
                <TextInput style={styles.input} value={buyerPhone} onChangeText={setBuyerPhone} keyboardType="phone-pad" placeholder="080..." placeholderTextColor="#8AA99B" />

                <Text style={styles.label}>EMAIL ADDRESS (OPTIONAL)</Text>
                <TextInput style={styles.input} value={buyerEmail} onChangeText={setBuyerEmail} keyboardType="email-address" autoCapitalize="none" placeholder="you@example.com" placeholderTextColor="#8AA99B" />

                {deliveryMode === 'Delivery' ? (
                  <>
                    <Text style={styles.label}>DELIVERY ADDRESS *</Text>
                    <TextInput style={styles.input} value={buyerAddress} onChangeText={setBuyerAddress} placeholder="House number, street" placeholderTextColor="#8AA99B" />
                    <View style={{ flexDirection: 'row', gap: 10 }}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.label}>AREA</Text>
                        <TextInput style={styles.input} value={buyerArea} onChangeText={setBuyerArea} placeholder="Area" placeholderTextColor="#8AA99B" />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.label}>CITY</Text>
                        <TextInput style={styles.input} value={buyerCity} onChangeText={setBuyerCity} placeholder="City" placeholderTextColor="#8AA99B" />
                      </View>
                    </View>
                  </>
                ) : null}

                {/* Totals */}
                <View style={styles.totalBox}>
                  <View style={styles.totalRow}>
                    <Text style={styles.totalLabel}>Subtotal</Text>
                    <Text style={styles.totalVal}>{formatMoney(cartSubtotal, cart.currency || 'NGN')}</Text>
                  </View>
                  <View style={styles.totalRow}>
                    <Text style={styles.totalLabel}>Delivery Fee</Text>
                    <Text style={styles.totalVal}>{formatMoney(deliveryFee, cart.currency || 'NGN')}</Text>
                  </View>
                  <View style={[styles.totalRow, { marginTop: 6, paddingTop: 6, borderTopWidth: 1, borderTopColor: '#2A4A3E' }]}>
                    <Text style={[styles.totalLabel, { color: '#FDF6E9', fontWeight: '800' }]}>Total</Text>
                    <Text style={[styles.totalVal, { color: '#FBBF24', fontSize: 16 }]}>{formatMoney(cartTotal, cart.currency || 'NGN')}</Text>
                  </View>
                </View>

                <TouchableOpacity
                  onPress={handlePlaceOrder}
                  disabled={checkingOut}
                  style={[styles.primaryBtn, { marginTop: 16, opacity: checkingOut ? 0.6 : 1 }]}
                >
                  {checkingOut ? (
                    <ActivityIndicator color="#0B3B2E" />
                  ) : (
                    <Text style={styles.primaryBtnText}>
                      {checkoutPaymentMethod === 'DIRECT_BANK_TRANSFER' ? 'Place Order & View Bank Details' : 'Place Order'}
                    </Text>
                  )}
                </TouchableOpacity>
              </>
            )}
          </ScrollView>
        </View>
      </Modal>

      {/* ORDER DETAIL MODAL */}
      <Modal visible={Boolean(selectedOrder)} animationType="slide" onRequestClose={() => setSelectedOrder(null)}>
        {selectedOrder ? (
          <View style={[styles.container, { paddingTop: Math.max(insets.top, 14) }]}>
            <View style={styles.header}>
              <TouchableOpacity onPress={() => setSelectedOrder(null)} style={styles.iconBtn}>
                <Ionicons name="close" size={20} color="#FDF6E9" />
              </TouchableOpacity>
              <Text style={styles.headerTitle}>Order Details</Text>
              <View style={{ width: 36 }} />
            </View>
            <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
              <View style={styles.orderCard}>
                <Text style={styles.orderRef}>{selectedOrder.reference}</Text>
                <Text style={styles.orderMeta}>Status: {selectedOrder.status}</Text>
                <Text style={styles.orderMeta}>Payment Method: {selectedOrder.payment_method || 'PAYSTACK'}</Text>
                <Text style={styles.orderMeta}>Store: {selectedOrder.storeName}</Text>
                <Text style={styles.orderMeta}>Buyer: {selectedOrder.buyerName} ({selectedOrder.buyerPhone})</Text>
                <Text style={styles.orderMeta}>Delivery: {selectedOrder.deliveryOption}{selectedOrder.buyerAddress ? ` • ${selectedOrder.buyerAddress}` : ''}</Text>
                {selectedOrder.storeWhatsapp ? (
                  <TouchableOpacity
                    onPress={() => {
                      const digits = String(selectedOrder.storeWhatsapp || '').replace(/[^\d]/g, '');
                      if (!digits) return;
                      const txt = encodeURIComponent(`Hello ${selectedOrder.storeName}, regarding order ${selectedOrder.reference}.`);
                      Linking.openURL(`https://wa.me/${digits}?text=${txt}`).catch(() => {});
                    }}
                    style={[styles.secondaryBtn, { marginTop: 10, paddingVertical: 8 }]}
                  >
                    <Text style={styles.secondaryBtnText}>Chat on WhatsApp</Text>
                  </TouchableOpacity>
                ) : null}
              </View>

              {/* Direct Bank Transfer Details for Buyer */}
              {ordersSubTab === 'purchases' &&
              selectedOrder.payment_method === 'DIRECT_BANK_TRANSFER' &&
              selectedOrder.sellerBankDetails &&
              ['AWAITING_PAYMENT', 'PAYMENT_REJECTED', 'PAYMENT_SUBMITTED'].includes(selectedOrder.status) ? (
                <View style={[styles.totalBox, { borderColor: '#F59E0B' }]}>
                  <Text style={styles.label}>DIRECT BANK TRANSFER DETAILS</Text>
                  <Text style={{ color: '#CBD5E1', fontSize: 11, marginBottom: 8 }}>
                    Direct Transfer = pay seller directly. SmartStock does not hold money.
                  </Text>
                  <Text style={styles.orderMeta}>Bank: {selectedOrder.sellerBankDetails.bankName}</Text>
                  <Text style={styles.orderMeta}>Account Name: {selectedOrder.sellerBankDetails.accountName}</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 6 }}>
                    <Text style={{ color: '#FBBF24', fontSize: 18, fontWeight: '800' }}>
                      {selectedOrder.sellerBankDetails.accountNumber}
                    </Text>
                    <TouchableOpacity
                      onPress={async () => {
                        await Clipboard.setStringAsync(selectedOrder.sellerBankDetails!.accountNumber);
                        Alert.alert('Copied', 'Account number copied to clipboard.');
                      }}
                      style={[styles.chip, styles.chipActive]}
                    >
                      <Text style={[styles.chipText, styles.chipTextActive]}>Copy</Text>
                    </TouchableOpacity>
                  </View>
                  <Text style={[styles.orderMeta, { marginTop: 6 }]}>
                    Amount: {formatMoney(selectedOrder.total, selectedOrder.currency || 'NGN')}
                  </Text>
                  <Text style={styles.orderMeta}>Narration / Reference: {selectedOrder.reference}</Text>
                </View>
              ) : null}

              {selectedOrder.paymentRejectedReason ? (
                <View style={{ backgroundColor: '#7F1D1D', borderRadius: 10, padding: 10, marginTop: 10 }}>
                  <Text style={{ color: '#FCA5A5', fontSize: 12, fontWeight: '800' }}>Payment Not Received</Text>
                  <Text style={{ color: '#FECACA', fontSize: 12, marginTop: 2 }}>{selectedOrder.paymentRejectedReason}</Text>
                </View>
              ) : null}

              {selectedOrder.paymentProofUrl ? (
                <View style={{ marginTop: 10 }}>
                  <Text style={styles.label}>PAYMENT PROOF PHOTO</Text>
                  <Image source={{ uri: selectedOrder.paymentProofUrl }} style={{ width: '100%', height: 180, borderRadius: 10 }} />
                </View>
              ) : null}

              <Text style={styles.label}>ITEMS</Text>
              {selectedOrder.items.map((it, idx) => (
                <View key={`${it.listingId}-${idx}`} style={styles.cartItemCard}>
                  <Text style={[styles.productTitle, { flex: 1 }]}>{it.quantity} x {it.title}</Text>
                  <Text style={styles.productPrice}>{formatMoney(it.lineTotal, selectedOrder.currency || 'NGN')}</Text>
                </View>
              ))}

              <View style={styles.totalBox}>
                <View style={styles.totalRow}>
                  <Text style={styles.totalLabel}>Total Paid</Text>
                  <Text style={[styles.totalVal, { color: '#FBBF24' }]}>{formatMoney(selectedOrder.total, selectedOrder.currency || 'NGN')}</Text>
                </View>
              </View>

              {orderTimeline.length > 0 ? (
                <View style={{ marginTop: 14 }}>
                  <Text style={styles.label}>ORDER TIMELINE</Text>
                  {orderTimeline.map((ev) => (
                    <View key={ev.id} style={[styles.cartItemCard, { flexDirection: 'column', alignItems: 'flex-start' }]}>
                      <Text style={{ color: '#FBBF24', fontSize: 11, fontWeight: '800' }}>{ev.action}</Text>
                      <Text style={{ color: '#FDF6E9', fontSize: 12, marginTop: 2 }}>{ev.summary}</Text>
                      <Text style={{ color: '#8AA99B', fontSize: 11, marginTop: 2 }}>{formatActivityDateTime(ev.createdAt)}</Text>
                    </View>
                  ))}
                </View>
              ) : null}

              {ordersSubTab === 'purchases' && selectedOrder.deliveryCode ? (
                <View style={[styles.totalBox, { borderColor: '#F59E0B' }]}>
                  <Text style={styles.label}>YOUR 6-DIGIT DELIVERY CODE</Text>
                  <Text style={{ color: '#FBBF24', fontSize: 24, fontWeight: '800', letterSpacing: 4 }}>
                    {selectedOrder.deliveryCode}
                  </Text>
                  <Text style={styles.orderMeta}>
                    Share this code with the seller ONLY when you receive your order.
                  </Text>
                  {selectedOrder.deliveryCodeLocked ? (
                    <TouchableOpacity
                      disabled={updatingOrder}
                      onPress={async () => {
                        setUpdatingOrder(true);
                        const r = await regenerateDeliveryCode(selectedOrder.id);
                        setUpdatingOrder(false);
                        if (r.success && r.order) {
                          setSelectedOrder(r.order);
                          setBuyerOrders((prev) => prev.map((o) => (o.id === r.order!.id ? r.order! : o)));
                        } else {
                          Alert.alert('Error', r.error || 'Could not regenerate code.');
                        }
                      }}
                      style={[styles.secondaryBtn, { marginTop: 10 }]}
                    >
                      <Text style={styles.secondaryBtnText}>Regenerate Locked Code</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              ) : null}

              {/* Buyer: I Have Paid (+ optional proof photo) */}
              {ordersSubTab === 'purchases' && ['AWAITING_PAYMENT', 'PAYMENT_REJECTED'].includes(selectedOrder.status) ? (
                <View style={{ marginTop: 14, gap: 8, backgroundColor: '#11271F', padding: 12, borderRadius: 12, borderWidth: 1, borderColor: '#2A4A3E' }}>
                  <Text style={styles.label}>CONFIRM YOUR PAYMENT</Text>
                  <TextInput
                    style={styles.input}
                    value={transferNoteInput}
                    onChangeText={setTransferNoteInput}
                    placeholder="Sender name / transfer note (optional)"
                    placeholderTextColor="#8AA99B"
                  />
                  <TouchableOpacity
                    onPress={async () => {
                      const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.7 });
                      if (!res.canceled && res.assets?.[0]?.uri) setProofPhotoUri(res.assets[0].uri);
                    }}
                    style={styles.secondaryBtn}
                  >
                    <Text style={styles.secondaryBtnText}>
                      {proofPhotoUri ? 'Proof Photo Selected (Tap to Replace)' : 'Attach Payment Proof Photo (Optional)'}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    disabled={updatingOrder}
                    onPress={async () => {
                      setUpdatingOrder(true);
                      const r = await submitOrderPaymentProof({
                        orderId: selectedOrder.id,
                        proofUri: proofPhotoUri,
                        transferNote: transferNoteInput,
                      });
                      setUpdatingOrder(false);
                      if (r.success && r.order) {
                        setProofPhotoUri(null);
                        setTransferNoteInput('');
                        setSelectedOrder(r.order);
                        setBuyerOrders((prev) => prev.map((o) => (o.id === r.order!.id ? r.order! : o)));
                        Alert.alert('Payment Submitted', 'Seller has been notified to confirm payment received.');
                      } else {
                        Alert.alert('Error', r.error || 'Could not submit payment confirmation.');
                      }
                    }}
                    style={styles.primaryBtn}
                  >
                    <Text style={styles.primaryBtnText}>{updatingOrder ? 'Submitting...' : 'I Have Paid'}</Text>
                  </TouchableOpacity>
                </View>
              ) : null}

              {/* Seller: Confirm Payment Received / Payment Not Received */}
              {ordersSubTab === 'sales' && ['PAYMENT_SUBMITTED', 'AWAITING_PAYMENT'].includes(selectedOrder.status) ? (
                <View style={{ marginTop: 14, gap: 8, backgroundColor: '#11271F', padding: 12, borderRadius: 12, borderWidth: 1, borderColor: '#2A4A3E' }}>
                  <Text style={styles.label}>SELLER PAYMENT ACKNOWLEDGEMENT</Text>
                  <TouchableOpacity
                    disabled={updatingOrder}
                    onPress={async () => {
                      setUpdatingOrder(true);
                      const r = await confirmOrderPaymentReceived({ orderId: selectedOrder.id, decision: 'RECEIVED' });
                      setUpdatingOrder(false);
                      if (r.success && r.order) {
                        setSelectedOrder(r.order);
                        setSellerOrders((prev) => prev.map((o) => (o.id === r.order!.id ? r.order! : o)));
                        Alert.alert('Payment Confirmed', 'Order moved to PAID. You can now prepare and dispatch.');
                      } else {
                        Alert.alert('Error', r.error || 'Could not confirm payment.');
                      }
                    }}
                    style={styles.primaryBtn}
                  >
                    <Text style={styles.primaryBtnText}>Confirm Payment Received</Text>
                  </TouchableOpacity>
                  <TextInput
                    style={styles.input}
                    value={rejectReasonInput}
                    onChangeText={setRejectReasonInput}
                    placeholder="Reason if payment not received..."
                    placeholderTextColor="#8AA99B"
                  />
                  <TouchableOpacity
                    disabled={updatingOrder}
                    onPress={async () => {
                      setUpdatingOrder(true);
                      const r = await confirmOrderPaymentReceived({
                        orderId: selectedOrder.id,
                        decision: 'NOT_RECEIVED',
                        reason: rejectReasonInput,
                      });
                      setUpdatingOrder(false);
                      if (r.success && r.order) {
                        setRejectReasonInput('');
                        setSelectedOrder(r.order);
                        setSellerOrders((prev) => prev.map((o) => (o.id === r.order!.id ? r.order! : o)));
                      } else {
                        Alert.alert('Reason Required', r.error || 'Enter a reason why payment was not received.');
                      }
                    }}
                    style={[styles.secondaryBtn, { borderColor: '#EF4444' }]}
                  >
                    <Text style={[styles.secondaryBtnText, { color: '#FCA5A5' }]}>Payment Not Received</Text>
                  </TouchableOpacity>
                </View>
              ) : null}

              {ordersSubTab === 'purchases' && ['READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'DISPATCHED', 'DELIVERED'].includes(selectedOrder.status) ? (
                <TouchableOpacity
                  disabled={updatingOrder}
                  onPress={async () => {
                    setUpdatingOrder(true);
                    const r = await confirmMarketplaceDelivery(selectedOrder.id);
                    setUpdatingOrder(false);
                    if (r.success && r.order) {
                      setSelectedOrder(r.order);
                      setBuyerOrders((prev) => prev.map((o) => (o.id === r.order!.id ? r.order! : o)));
                    } else {
                      Alert.alert('Error', r.error || 'Could not confirm receipt.');
                    }
                  }}
                  style={[styles.primaryBtn, { marginTop: 14 }]}
                >
                  <Text style={styles.primaryBtnText}>
                    {selectedOrder.status === 'DELIVERED' ? 'Mark Order Completed' : 'Item Received'}
                  </Text>
                </TouchableOpacity>
              ) : null}

              {ordersSubTab === 'purchases' && ['AWAITING_PAYMENT', 'PAYMENT_REJECTED', 'PENDING_PAYMENT', 'PAYMENT_FAILED', 'PAYMENT_EXPIRED'].includes(selectedOrder.status) ? (
                <TouchableOpacity
                  disabled={updatingOrder}
                  onPress={async () => {
                    setUpdatingOrder(true);
                    const r = await cancelMarketplaceOrder(selectedOrder.id, 'Cancelled by buyer');
                    setUpdatingOrder(false);
                    if (r.success && r.order) {
                      setSelectedOrder(r.order);
                      setBuyerOrders((prev) => prev.map((o) => (o.id === r.order!.id ? r.order! : o)));
                    } else {
                      Alert.alert('Error', r.error || 'Could not cancel order.');
                    }
                  }}
                  style={[styles.secondaryBtn, { marginTop: 12, borderColor: '#EF4444' }]}
                >
                  <Text style={[styles.secondaryBtnText, { color: '#FCA5A5' }]}>Cancel Unpaid Order</Text>
                </TouchableOpacity>
              ) : null}

              {ordersSubTab === 'sales' && (NEXT_SELLER_STATUSES[selectedOrder.status] || []).length > 0 ? (
                <View style={{ marginTop: 18, gap: 10 }}>
                  <Text style={styles.label}>UPDATE ORDER STATUS</Text>
                  {(NEXT_SELLER_STATUSES[selectedOrder.status] || []).map((nextSt) => (
                    <TouchableOpacity
                      key={nextSt}
                      disabled={updatingOrder}
                      onPress={() => handleUpdateOrderStatus(selectedOrder, nextSt)}
                      style={styles.primaryBtn}
                    >
                      <Text style={styles.primaryBtnText}>Mark as {nextSt.replace(/_/g, ' ')}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              ) : null}

              {ordersSubTab === 'sales' && ['READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'DISPATCHED'].includes(selectedOrder.status) ? (
                <View style={{ marginTop: 18, gap: 8 }}>
                  <Text style={styles.label}>ENTER BUYER 6-DIGIT DELIVERY CODE</Text>
                  <TextInput
                    style={styles.input}
                    value={deliveryCodeInput}
                    onChangeText={setDeliveryCodeInput}
                    keyboardType="number-pad"
                    maxLength={6}
                    placeholder="123456"
                    placeholderTextColor="#8AA99B"
                  />
                  <TouchableOpacity
                    disabled={updatingOrder}
                    onPress={async () => {
                      setUpdatingOrder(true);
                      const r = await confirmMarketplaceDelivery(selectedOrder.id, deliveryCodeInput);
                      setUpdatingOrder(false);
                      if (r.success && r.order) {
                        setDeliveryCodeInput('');
                        setSelectedOrder(r.order);
                        setSellerOrders((prev) => prev.map((o) => (o.id === r.order!.id ? r.order! : o)));
                      } else {
                        Alert.alert('Code Verification Failed', r.error || 'Invalid delivery code.');
                      }
                    }}
                    style={styles.primaryBtn}
                  >
                    <Text style={styles.primaryBtnText}>Confirm Delivery with Code</Text>
                  </TouchableOpacity>
                </View>
              ) : null}

              {ordersSubTab === 'sales' && ['PAID', 'PREPARING', 'READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'DISPATCHED'].includes(selectedOrder.status) ? (
                <View style={{ marginTop: 18, gap: 8 }}>
                  <Text style={styles.label}>CANCEL PAID ORDER (FLAGS REFUND REQUIRED)</Text>
                  <TextInput
                    style={styles.input}
                    value={cancelReasonInput}
                    onChangeText={setCancelReasonInput}
                    placeholder="Reason for cancellation (required)"
                    placeholderTextColor="#8AA99B"
                  />
                  <TouchableOpacity
                    disabled={updatingOrder}
                    onPress={async () => {
                      setUpdatingOrder(true);
                      const r = await cancelMarketplaceOrder(selectedOrder.id, cancelReasonInput);
                      setUpdatingOrder(false);
                      if (r.success && r.order) {
                        setCancelReasonInput('');
                        setSelectedOrder(r.order);
                        setSellerOrders((prev) => prev.map((o) => (o.id === r.order!.id ? r.order! : o)));
                      } else {
                        Alert.alert('Cancel Failed', r.error || 'Could not cancel order.');
                      }
                    }}
                    style={[styles.secondaryBtn, { borderColor: '#EF4444' }]}
                  >
                    <Text style={[styles.secondaryBtnText, { color: '#FCA5A5' }]}>Cancel & Flag Refund Required</Text>
                  </TouchableOpacity>
                </View>
              ) : null}

              {/* Seller: Manual Refund Confirmation for Direct Transfer */}
              {ordersSubTab === 'sales' && ['REFUND_REQUIRED', 'DISPUTED', 'PAID'].includes(selectedOrder.status) ? (
                <TouchableOpacity
                  disabled={updatingOrder}
                  onPress={async () => {
                    setUpdatingOrder(true);
                    const r = await markOrderRefunded(selectedOrder.id, 'Refunded by seller');
                    setUpdatingOrder(false);
                    if (r.success && r.order) {
                      setSelectedOrder(r.order);
                      setSellerOrders((prev) => prev.map((o) => (o.id === r.order!.id ? r.order! : o)));
                      Alert.alert('Refund Recorded', 'Order marked as REFUNDED.');
                    } else {
                      Alert.alert('Error', r.error || 'Could not mark refunded.');
                    }
                  }}
                  style={[styles.secondaryBtn, { marginTop: 12, borderColor: '#F59E0B' }]}
                >
                  <Text style={[styles.secondaryBtnText, { color: '#F59E0B' }]}>Confirm Manual Refund Completed</Text>
                </TouchableOpacity>
              ) : null}

              {/* Report Problem / Dispute */}
              {['PAYMENT_SUBMITTED', 'PAID', 'PREPARING', 'READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'DISPATCHED', 'DELIVERED'].includes(selectedOrder.status) ? (
                <View style={{ marginTop: 16 }}>
                  <TouchableOpacity
                    onPress={() => setShowDisputeBox((v) => !v)}
                    style={[styles.secondaryBtn, { borderColor: '#EF4444' }]}
                  >
                    <Text style={[styles.secondaryBtnText, { color: '#FCA5A5' }]}>Report Problem / Dispute</Text>
                  </TouchableOpacity>
                  {showDisputeBox ? (
                    <View style={{ gap: 8, marginTop: 10 }}>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {['item_not_received', 'wrong_item', 'fake_payment_proof', 'fraud', 'abusive', 'other'].map((cat) => (
                          <TouchableOpacity
                            key={cat}
                            onPress={() => setDisputeCategory(cat)}
                            style={[styles.chip, disputeCategory === cat && styles.chipActive]}
                          >
                            <Text style={[styles.chipText, disputeCategory === cat && styles.chipTextActive]}>
                              {cat.replace(/_/g, ' ')}
                            </Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                      <TextInput
                        style={styles.input}
                        value={disputeDesc}
                        onChangeText={setDisputeDesc}
                        placeholder="Describe the problem..."
                        placeholderTextColor="#8AA99B"
                      />
                      <TouchableOpacity
                        onPress={async () => {
                          const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.7 });
                          if (!res.canceled && res.assets?.[0]?.uri) setDisputePhotoUri(res.assets[0].uri);
                        }}
                        style={styles.secondaryBtn}
                      >
                        <Text style={styles.secondaryBtnText}>{disputePhotoUri ? 'Evidence Photo Selected' : 'Attach Evidence Photo (Optional)'}</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        disabled={updatingOrder}
                        onPress={async () => {
                          setUpdatingOrder(true);
                          const r = await reportOrderProblem({
                            orderId: selectedOrder.id,
                            category: disputeCategory,
                            description: disputeDesc,
                            evidenceUris: disputePhotoUri ? [disputePhotoUri] : [],
                          });
                          setUpdatingOrder(false);
                          if (r.success && r.order) {
                            setShowDisputeBox(false);
                            setDisputeDesc('');
                            setDisputePhotoUri(null);
                            setSelectedOrder(r.order);
                            Alert.alert('Dispute Opened', 'Your report has been recorded and the other party has been notified.');
                          } else {
                            Alert.alert('Error', r.error || 'Could not submit problem report.');
                          }
                        }}
                        style={[styles.primaryBtn, { backgroundColor: '#EF4444' }]}
                      >
                        <Text style={[styles.primaryBtnText, { color: '#FFFFFF' }]}>Submit Problem Report</Text>
                      </TouchableOpacity>
                    </View>
                  ) : null}
                </View>
              ) : null}

              {/* Buyer Rating (unlocked ONLY after COMPLETED or resolved dispute) */}
              {ordersSubTab === 'purchases' &&
              (selectedOrder.status === 'COMPLETED' || selectedOrder.dispute_status === 'RESOLVED') &&
              !selectedOrder.buyerRating ? (
                <View style={{ marginTop: 16, gap: 8, backgroundColor: '#11271F', padding: 12, borderRadius: 12 }}>
                  <Text style={styles.label}>RATE THIS ORDER</Text>
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    {[1, 2, 3, 4, 5].map((s) => (
                      <TouchableOpacity
                        key={s}
                        onPress={() => setRatingStars(s)}
                        style={[styles.chip, ratingStars >= s && styles.chipActive]}
                      >
                        <Text style={[styles.chipText, ratingStars >= s && styles.chipTextActive]}>★ {s}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                  <TextInput
                    style={styles.input}
                    value={ratingComment}
                    onChangeText={setRatingComment}
                    placeholder="Optional review comment..."
                    placeholderTextColor="#8AA99B"
                  />
                  <TouchableOpacity
                    disabled={updatingOrder}
                    onPress={async () => {
                      setUpdatingOrder(true);
                      const r = await rateMarketplaceOrder({ orderId: selectedOrder.id, rating: ratingStars, comment: ratingComment });
                      setUpdatingOrder(false);
                      if (r.success && r.order) {
                        setRatingComment('');
                        setSelectedOrder(r.order);
                        setBuyerOrders((prev) => prev.map((o) => (o.id === r.order!.id ? r.order! : o)));
                        Alert.alert('Thank You', 'Your rating has been saved.');
                      } else {
                        Alert.alert('Error', r.error || 'Could not submit rating.');
                      }
                    }}
                    style={styles.primaryBtn}
                  >
                    <Text style={styles.primaryBtnText}>Submit Rating</Text>
                  </TouchableOpacity>
                </View>
              ) : null}
            </ScrollView>
          </View>
        ) : null}
      </Modal>

      {/* REPORTS & APPEALS MODAL */}
      <Modal visible={showReportsModal} animationType="slide" onRequestClose={() => setShowReportsModal(false)}>
        <View style={[styles.container, { paddingTop: Math.max(insets.top, 14) }]}>
          <View style={styles.header}>
            <TouchableOpacity onPress={() => setShowReportsModal(false)} style={styles.iconBtn}>
              <Ionicons name="close" size={20} color="#FDF6E9" />
            </TouchableOpacity>
            <Text style={styles.headerTitle}>Reports & Appeals</Text>
            <View style={{ width: 36 }} />
          </View>
          <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
            <Text style={styles.label}>REPORTS AGAINST YOU ({reportsAgainstMe.length})</Text>
            {reportsAgainstMe.length === 0 ? (
              <Text style={styles.orderMeta}>No reports against your account.</Text>
            ) : (
              reportsAgainstMe.map((rep) => (
                <View key={rep.id} style={styles.orderCard}>
                  <Text style={styles.orderRef}>{rep.category} • {rep.status}</Text>
                  <Text style={styles.orderMeta}>{rep.description}</Text>
                  {rep.appealStatus === 'SUBMITTED' ? (
                    <Text style={{ color: '#34D399', fontSize: 12, marginTop: 6 }}>Appeal submitted: {rep.appealText}</Text>
                  ) : (
                    <View style={{ marginTop: 8, gap: 6 }}>
                      <TextInput
                        style={styles.input}
                        value={appealDraft[rep.id] || ''}
                        onChangeText={(t) => setAppealDraft((p) => ({ ...p, [rep.id]: t }))}
                        placeholder="Write your appeal / response..."
                        placeholderTextColor="#8AA99B"
                      />
                      <TouchableOpacity
                        onPress={async () => {
                          const r = await submitReportAppeal({ reportId: rep.id, appealText: appealDraft[rep.id] || '' });
                          if (r.success && r.report) {
                            setReportsAgainstMe((prev) => prev.map((x) => (x.id === rep.id ? r.report! : x)));
                            Alert.alert('Appeal Submitted', 'Admin will review your response.');
                          } else {
                            Alert.alert('Error', r.error || 'Could not submit appeal.');
                          }
                        }}
                        style={styles.primaryBtn}
                      >
                        <Text style={styles.primaryBtnText}>Submit Appeal</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </View>
              ))
            )}

            <Text style={[styles.label, { marginTop: 18 }]}>REPORTS YOU FILED ({myFiledReports.length})</Text>
            {myFiledReports.length === 0 ? (
              <Text style={styles.orderMeta}>You have not filed any reports.</Text>
            ) : (
              myFiledReports.map((rep) => (
                <View key={rep.id} style={styles.orderCard}>
                  <Text style={styles.orderRef}>{rep.category} • {rep.status}</Text>
                  <Text style={styles.orderMeta}>{rep.description}</Text>
                  {rep.adminNote ? <Text style={styles.orderMeta}>Admin note: {rep.adminNote}</Text> : null}
                </View>
              ))
            )}
          </ScrollView>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0B3B2E' },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingBottom: 12, backgroundColor: '#0B3B2E' },
  iconBtn: { width: 36, height: 36, borderRadius: 10, backgroundColor: '#1E3A30', alignItems: 'center', justifyContent: 'center' },
  headerTitle: { color: '#FDF6E9', fontSize: 18, fontWeight: '800' },
  headerSubtitle: { color: '#8AA99B', fontSize: 12, marginTop: 1 },
  cartBtn: { width: 40, height: 40, borderRadius: 12, backgroundColor: '#1E3A30', alignItems: 'center', justifyContent: 'center' },
  cartBadge: { position: 'absolute', top: -4, right: -4, backgroundColor: '#E91E63', borderRadius: 10, minWidth: 18, height: 18, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  cartBadgeText: { color: '#FFFFFF', fontSize: 10, fontWeight: '800' },
  tabBar: { flexDirection: 'row', marginHorizontal: 16, backgroundColor: '#1E3A30', borderRadius: 12, padding: 4, borderWidth: 1, borderColor: '#2A4A3E' },
  tabItem: { flex: 1, paddingVertical: 8, borderRadius: 9, alignItems: 'center' },
  tabItemActive: { backgroundColor: '#F59E0B' },
  tabText: { color: '#8AA99B', fontSize: 13, fontWeight: '700' },
  tabTextActive: { color: '#0B3B2E', fontWeight: '800' },
  searchRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#1E3A30', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, borderWidth: 1, borderColor: '#2A4A3E', gap: 8 },
  searchInput: { flex: 1, color: '#FDF6E9', fontSize: 14 },
  storeFilterBanner: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#1E3A30', padding: 10, borderRadius: 10, marginTop: 10, borderWidth: 1, borderColor: '#F59E0B' },
  storeFilterText: { color: '#FDF6E9', fontSize: 12, fontWeight: '700' },
  storeFilterClear: { color: '#F59E0B', fontSize: 12, fontWeight: '800' },
  chip: { backgroundColor: '#1E3A30', borderWidth: 1, borderColor: '#2A4A3E', paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10, marginRight: 8 },
  chipActive: { backgroundColor: '#F59E0B', borderColor: '#F59E0B' },
  chipText: { color: '#FDF6E9', fontSize: 12, fontWeight: '700' },
  chipTextActive: { color: '#0B3B2E' },
  areaChip: { backgroundColor: '#0F2E24', borderWidth: 1, borderColor: '#2A4A3E', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, marginRight: 8 },
  areaChipActive: { borderColor: '#F59E0B', backgroundColor: '#1E3A30' },
  areaChipText: { color: '#8AA99B', fontSize: 11, fontWeight: '700' },
  areaChipTextActive: { color: '#FBBF24' },
  productCard: { flexDirection: 'row', gap: 12, backgroundColor: '#1E3A30', borderRadius: 14, padding: 12, borderWidth: 1, borderColor: '#2A4A3E' },
  productPhoto: { width: 74, height: 74, borderRadius: 10 },
  productPhotoPlaceholder: { width: 74, height: 74, borderRadius: 10, backgroundColor: '#0B3B2E', alignItems: 'center', justifyContent: 'center' },
  productTitle: { color: '#FDF6E9', fontSize: 14, fontWeight: '800' },
  productPrice: { color: '#FBBF24', fontSize: 14, fontWeight: '800', marginTop: 3 },
  productMeta: { color: '#8AA99B', fontSize: 12, marginTop: 2 },
  stockBadge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 },
  stockIn: { backgroundColor: '#065F46' },
  stockLow: { backgroundColor: '#92400E' },
  stockOut: { backgroundColor: '#991B1B' },
  stockBadgeText: { color: '#FDF6E9', fontSize: 10, fontWeight: '800' },
  productCategory: { color: '#8AA99B', fontSize: 11 },
  emptyCard: { backgroundColor: '#1E3A30', borderRadius: 14, padding: 24, alignItems: 'center', marginTop: 20, borderWidth: 1, borderColor: '#2A4A3E' },
  emptyText: { color: '#FDF6E9', fontSize: 13, textAlign: 'center' },
  subTabBar: { flexDirection: 'row', gap: 8 },
  subTabBtn: { flex: 1, backgroundColor: '#1E3A30', paddingVertical: 10, borderRadius: 10, alignItems: 'center', borderWidth: 1, borderColor: '#2A4A3E' },
  subTabBtnActive: { backgroundColor: '#F59E0B', borderColor: '#F59E0B' },
  subTabText: { color: '#FDF6E9', fontSize: 12, fontWeight: '700' },
  subTabTextActive: { color: '#0B3B2E', fontWeight: '800' },
  orderCard: { backgroundColor: '#1E3A30', borderRadius: 14, padding: 14, borderWidth: 1, borderColor: '#2A4A3E' },
  orderRef: { color: '#FDF6E9', fontSize: 14, fontWeight: '800' },
  orderStatusBadge: { backgroundColor: '#0B3B2E', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8, borderWidth: 1, borderColor: '#F59E0B' },
  orderStatusText: { color: '#FBBF24', fontSize: 10, fontWeight: '800' },
  orderMeta: { color: '#8AA99B', fontSize: 12, marginTop: 4 },
  orderTotal: { color: '#FBBF24', fontSize: 15, fontWeight: '800', marginTop: 6 },
  detailImage: { width: '100%', height: 220, borderRadius: 14 },
  detailImagePlaceholder: { width: '100%', height: 180, borderRadius: 14, backgroundColor: '#1E3A30', alignItems: 'center', justifyContent: 'center' },
  detailTitle: { color: '#FDF6E9', fontSize: 20, fontWeight: '800', marginTop: 14 },
  detailPrice: { color: '#FBBF24', fontSize: 18, fontWeight: '800', marginTop: 4 },
  detailStore: { color: '#8AA99B', fontSize: 13, marginTop: 4 },
  detailDesc: { color: '#FDF6E9', fontSize: 14, lineHeight: 20, marginTop: 12 },
  qtyRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 16 },
  qtyBtn: { width: 32, height: 32, borderRadius: 8, backgroundColor: '#1E3A30', borderWidth: 1, borderColor: '#2A4A3E', alignItems: 'center', justifyContent: 'center' },
  qtyValue: { color: '#FDF6E9', fontSize: 15, fontWeight: '800', minWidth: 20, textAlign: 'center' },
  label: { color: '#8AA99B', fontSize: 11, fontWeight: '700', marginTop: 12, marginBottom: 6 },
  input: { backgroundColor: '#1E3A30', color: '#FDF6E9', borderWidth: 1, borderColor: '#2A4A3E', borderRadius: 10, padding: 12, fontSize: 14 },
  primaryBtn: { backgroundColor: '#F59E0B', paddingVertical: 13, paddingHorizontal: 16, borderRadius: 12, alignItems: 'center' },
  primaryBtnText: { color: '#0B3B2E', fontSize: 14, fontWeight: '800' },
  secondaryBtn: { backgroundColor: '#1E3A30', borderWidth: 1, borderColor: '#2A4A3E', paddingVertical: 13, paddingHorizontal: 14, borderRadius: 12, alignItems: 'center' },
  secondaryBtnText: { color: '#FDF6E9', fontSize: 13, fontWeight: '700' },
  storeBannerText: { color: '#FBBF24', fontSize: 13, fontWeight: '800', marginBottom: 10 },
  cartItemCard: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#1E3A30', borderRadius: 12, padding: 12, marginBottom: 8, borderWidth: 1, borderColor: '#2A4A3E' },
  totalBox: { backgroundColor: '#1E3A30', borderRadius: 12, padding: 14, marginTop: 16, borderWidth: 1, borderColor: '#2A4A3E' },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 },
  totalLabel: { color: '#8AA99B', fontSize: 13 },
  totalVal: { color: '#FDF6E9', fontSize: 13, fontWeight: '700' },
  warningBox: { backgroundColor: '#451A03', borderWidth: 1, borderColor: '#F59E0B', borderRadius: 12, padding: 14, marginTop: 16 },
  warningText: { color: '#FDE68A', fontSize: 13, fontWeight: '700', textAlign: 'center' },
});
