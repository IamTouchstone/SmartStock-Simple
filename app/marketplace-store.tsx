import React, { useState, useCallback } from 'react';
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
  Switch,
  Linking,
  FlatList,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useRouter, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { getAuthSession, getCompanySettings } from '../services/inventoryService';
import {
  WORLD_CURRENCIES,
  CurrencyOption,
  formatMoney,
  getCurrencyInfo,
  isPaystackCurrencySupported,
} from '../services/currencyService';
import {
  STORE_CATEGORIES,
  DELIVERY_OPTIONS,
  MarketplaceStore,
  MarketplaceListing,
  ListingType,
  PaystackBank,
  isQrImageUri,
  getMyStoreAndListings,
  saveMyStore,
  saveManualListing,
  editMarketplaceListing,
  toggleListingPublish,
  deleteManualListing,
  consumePendingBulkPublishItems,
  bulkPublishInventoryItems,
  fetchPaystackBanks,
  saveSellerPaymentSetup,
  deleteSellerPaymentSetup,
} from '../services/marketplaceService';
import { ActivityRecord, fetchEntityHistory, formatActivityDateTime } from '../services/historyService';

export function MarketplaceStorePanel({ embedded = false }: { embedded?: boolean }) {
  const router = useRouter();
  const params = useLocalSearchParams<{ returnToBulkPublish?: string }>();
  const insets = useSafeAreaInsets();

  const [loading, setLoading] = useState(true);
  const [savingStore, setSavingStore] = useState(false);
  const [savingListing, setSavingListing] = useState(false);
  const [currencyCode, setCurrencyCode] = useState('NGN');
  const [currencySymbol, setCurrencySymbol] = useState('₦');

  const [store, setStore] = useState<MarketplaceStore | null>(null);
  const [listings, setListings] = useState<MarketplaceListing[]>([]);
  const [isEditingStore, setIsEditingStore] = useState(false);

  // Store Form State
  const [storeName, setStoreName] = useState('');
  const [storeCategory, setStoreCategory] = useState<string>(STORE_CATEGORIES[0]);
  const [storeCity, setStoreCity] = useState('');
  const [storeArea, setStoreArea] = useState('');
  const [storeWhatsapp, setStoreWhatsapp] = useState('');
  const [deliveryOption, setDeliveryOption] = useState<string>(DELIVERY_OPTIONS[0]);
  const [deliveryFeeInput, setDeliveryFeeInput] = useState('');
  const [freeDeliveryThresholdInput, setFreeDeliveryThresholdInput] = useState('');
  const [minimumOrderInput, setMinimumOrderInput] = useState('');
  const [dispatchTimeInput, setDispatchTimeInput] = useState('');
  const [returnPolicyInput, setReturnPolicyInput] = useState('');
  const [paymentMethods, setPaymentMethods] = useState<string[]>(['Direct Bank Transfer', 'Pay on Pickup']);
  const [fulfilmentOptions, setFulfilmentOptions] = useState<string[]>(['Pickup only']);
  const [storeCurrency, setStoreCurrency] = useState<string>('NGN');
  const [showStoreCurrencyPicker, setShowStoreCurrencyPicker] = useState(false);
  const [storeCurrSearch, setStoreCurrSearch] = useState('');
  const [storeLogoUri, setStoreLogoUri] = useState<string | null>(null);

  // Seller Payment Setup State
  const [showPaymentForm, setShowPaymentForm] = useState(false);
  const [settlementCurrency, setSettlementCurrency] = useState('NGN');
  const [banks, setBanks] = useState<PaystackBank[]>([]);
  const [loadingBanks, setLoadingBanks] = useState(false);
  const [showBankPicker, setShowBankPicker] = useState(false);
  const [bankSearch, setBankSearch] = useState('');
  const [selectedBank, setSelectedBank] = useState<PaystackBank | null>(null);
  const [customBankName, setCustomBankName] = useState('');
  const [providerType, setProviderType] = useState<'bank' | 'wallet'>('bank');
  const [accountNumberInput, setAccountNumberInput] = useState('');
  const [accountNameInput, setAccountNameInput] = useState('');
  const [savingPayment, setSavingPayment] = useState(false);

  // Manual / Inventory Listing Edit Modal State
  const [showAddListing, setShowAddListing] = useState(false);
  const [editingListingId, setEditingListingId] = useState<string | undefined>(undefined);
  const [editingInventoryLinked, setEditingInventoryLinked] = useState(false);
  const [removeListingPhoto, setRemoveListingPhoto] = useState(false);
  const [listingType, setListingType] = useState<ListingType>('Product');
  const [listingTitle, setListingTitle] = useState('');
  const [listingPhotoUri, setListingPhotoUri] = useState<string | null>(null);
  const [listingPhotos, setListingPhotos] = useState<string[]>([]);
  const [listingCurrency, setListingCurrency] = useState<string>('NGN');
  const [listingPrice, setListingPrice] = useState('');
  const [priceOnRequest, setPriceOnRequest] = useState(false);
  const [listingCategory, setListingCategory] = useState<string>(STORE_CATEGORIES[0]);
  const [listingDesc, setListingDesc] = useState('');
  const [listingCity, setListingCity] = useState('');
  const [listingArea, setListingArea] = useState('');
  const [publishImmediately, setPublishImmediately] = useState(true);

  // Listing Preview & History Modals
  const [viewListing, setViewListing] = useState<MarketplaceListing | null>(null);
  const [historyListing, setHistoryListing] = useState<MarketplaceListing | null>(null);
  const [listingHistory, setListingHistory] = useState<ActivityRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const { user } = await getAuthSession();
      if (!user) {
        router.replace('/phone-login');
        return;
      }
      setCurrencySymbol(user.currency_symbol || '₦');
      const [res, cs] = await Promise.all([
        getMyStoreAndListings(),
        user.org_id ? getCompanySettings(user.org_id).catch(() => null) : Promise.resolve(null),
      ]);
      const defaultCurr = String(cs?.currency || user.currency || user.preferredCurrency || 'NGN').toUpperCase();
      setCurrencyCode(defaultCurr);
      setCurrencySymbol(getCurrencyInfo(defaultCurr).symbol);

      if (res.store) {
        const cleanLogo = res.store.logoUrl && !isQrImageUri(res.store.logoUrl) ? res.store.logoUrl : null;
        setStore({ ...res.store, logoUrl: cleanLogo });
        setStoreLogoUri(cleanLogo);
        setStoreCurrency(String(res.store.currency || defaultCurr).toUpperCase());
        setSettlementCurrency(String(res.store.settlementCurrency || res.store.currency || defaultCurr).toUpperCase());
        setListings(res.listings);
        setIsEditingStore(false);
      } else {
        setStore(null);
        setListings([]);
        setIsEditingStore(true);
        setStoreName(cs?.companyName || user.org_name || '');
        setStoreCity(cs?.city || '');
        setStoreArea('');
        setStoreWhatsapp(cs?.phone || user.phone || '');
        setStoreCategory(STORE_CATEGORIES[0]);
        setDeliveryOption(DELIVERY_OPTIONS[0]);
        setStoreCurrency(defaultCurr);
        setSettlementCurrency(defaultCurr);
        setStoreLogoUri(null);
      }
    } finally {
      setLoading(false);
    }
  }, [router]);

  useFocusEffect(
    useCallback(() => {
      loadData();
    }, [loadData])
  );

  const pickImage = async (onPicked: (uri: string) => void) => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert('Permission Needed', 'Allow photo library access to select an image.', [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Open Settings', onPress: () => Linking.openSettings().catch(() => {}) },
        ]);
        return;
      }
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        quality: 0.75,
      });
      if (!res.canceled && res.assets?.[0]?.uri) {
        const pickedUri = res.assets[0].uri;
        if (isQrImageUri(pickedUri)) {
          Alert.alert('Invalid Logo', 'A QR code image cannot be used as a store logo. Please select your business logo or photo.');
          return;
        }
        onPicked(pickedUri);
      }
    } catch (e: any) {
      Alert.alert('Image Error', e?.message || 'Could not pick image.');
    }
  };

  const openListingPhotoMenu = () => {
    const remaining = Math.max(0, 6 - listingPhotos.length);
    if (remaining <= 0) {
      Alert.alert('Limit Reached', 'Maximum 6 photos allowed per listing. Remove a photo first.');
      return;
    }
    Alert.alert('Add Listing Photo', `You can add up to ${remaining} more photo(s).`, [
      {
        text: 'Take Photo',
        onPress: async () => {
          const camPerm = await ImagePicker.requestCameraPermissionsAsync();
          if (!camPerm.granted) {
            Alert.alert('Camera Permission Needed', 'Allow camera access to take product photos.', [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Open Settings', onPress: () => Linking.openSettings().catch(() => {}) },
            ]);
            return;
          }
          const cap = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.75 });
          if (!cap.canceled && cap.assets?.[0]?.uri) {
            setRemoveListingPhoto(false);
            setListingPhotos((prev) => [...prev, cap.assets[0].uri].slice(0, 6));
            setListingPhotoUri((prev) => prev || cap.assets[0].uri);
          }
        },
      },
      {
        text: 'Upload from Gallery',
        onPress: async () => {
          const libPerm = await ImagePicker.requestMediaLibraryPermissionsAsync();
          if (!libPerm.granted) {
            Alert.alert('Gallery Permission Needed', 'Allow photo library access to select images.', [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Open Settings', onPress: () => Linking.openSettings().catch(() => {}) },
            ]);
            return;
          }
          const res = await ImagePicker.launchImageLibraryAsync({
            mediaTypes: ['images'],
            allowsMultipleSelection: true,
            selectionLimit: remaining,
            quality: 0.75,
          });
          if (!res.canceled && Array.isArray(res.assets) && res.assets.length > 0) {
            const uris = res.assets.map((a) => a.uri).filter(Boolean);
            setRemoveListingPhoto(false);
            setListingPhotos((prev) => {
              const merged = [...prev, ...uris].slice(0, 6);
              setListingPhotoUri(merged[0] || null);
              return merged;
            });
          }
        },
      },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  const openEditStore = () => {
    if (!store) return;
    setStoreName(store.name);
    setStoreCategory(store.category || STORE_CATEGORIES[0]);
    setStoreCity(store.city);
    setStoreArea(store.area);
    setStoreWhatsapp(store.whatsapp);
    setDeliveryOption(store.deliveryOption || DELIVERY_OPTIONS[0]);
    setStoreCurrency(String(store.currency || currencyCode || 'NGN').toUpperCase());
    setDeliveryFeeInput(
      store.deliveryFee !== null && store.deliveryFee !== undefined && Number.isFinite(Number(store.deliveryFee))
        ? String(store.deliveryFee)
        : ''
    );
    setFreeDeliveryThresholdInput(
      store.freeDeliveryThreshold !== null && store.freeDeliveryThreshold !== undefined && Number.isFinite(Number(store.freeDeliveryThreshold))
        ? String(store.freeDeliveryThreshold)
        : ''
    );
    setMinimumOrderInput(
      store.minimumOrder !== null && store.minimumOrder !== undefined && Number.isFinite(Number(store.minimumOrder))
        ? String(store.minimumOrder)
        : ''
    );
    setDispatchTimeInput(store.dispatchTime || '');
    setReturnPolicyInput(store.returnPolicy || '');
    setPaymentMethods(
      Array.isArray(store.paymentMethods) && store.paymentMethods.length > 0
        ? store.paymentMethods
        : ['Direct Bank Transfer', 'Pay on Pickup']
    );
    setFulfilmentOptions(
      Array.isArray(store.fulfilmentOptions) && store.fulfilmentOptions.length > 0
        ? store.fulfilmentOptions
        : [store.deliveryOption === 'I deliver' || store.deliveryOption === 'Both' ? 'Seller delivery' : 'Pickup only']
    );
    setStoreLogoUri(store.logoUrl || null);
    setIsEditingStore(true);
  };

  const openPaymentSetup = async () => {
    const nextOpen = !showPaymentForm;
    setShowPaymentForm(nextOpen);
    const targetCurr = String(store?.settlementCurrency || store?.currency || currencyCode || 'NGN').toUpperCase();
    setSettlementCurrency(targetCurr);
    if (store?.bankName) {
      setCustomBankName(store.bankName);
      setAccountNameInput(store.accountName || '');
      if (store.bankCode) {
        setSelectedBank({ code: store.bankCode, name: store.bankName });
      }
    }
    if (nextOpen && banks.length === 0 && isPaystackCurrencySupported(targetCurr)) {
      setLoadingBanks(true);
      const res = await fetchPaystackBanks({ currency: targetCurr });
      setLoadingBanks(false);
      if (res.success) {
        setBanks(res.banks);
      }
    }
  };

  const handleSavePaymentSetup = async () => {
    if (savingPayment) return;
    const bankName = (selectedBank?.name || customBankName || '').trim();
    if (!bankName || bankName.length < 2) {
      Alert.alert('Validation Error', 'Enter or select your bank / wallet provider.');
      return;
    }
    const cleanAcct = accountNumberInput.replace(/\s+/g, '');
    if (!/^\d{6,16}$/.test(cleanAcct)) {
      Alert.alert('Validation Error', 'Account number must be 6 to 16 digits.');
      return;
    }
    const cleanAcctName = accountNameInput.trim();
    if (!cleanAcctName && !selectedBank?.code) {
      Alert.alert('Validation Error', 'Enter the account holder name.');
      return;
    }
    const performSave = async () => {
      setSavingPayment(true);
      try {
        const res = await saveSellerPaymentSetup({
          bankCode: selectedBank?.code || '',
          bankName,
          accountNumber: cleanAcct,
          accountName: cleanAcctName,
          providerType,
          mode: selectedBank?.code && isPaystackCurrencySupported(settlementCurrency) ? 'paystack' : 'direct',
          settlementCurrency,
        });
        if (!res.success || !res.store) {
          Alert.alert('Payment Setup Failed', res.error || 'Could not save payment setup.');
          return;
        }
        setStore(res.store);
        setAccountNumberInput('');
        setShowPaymentForm(false);
        Alert.alert('Payment Setup Saved', `${res.store.bankName} • ****${res.store.accountLast4} (${res.store.settlementCurrency || settlementCurrency})`);
      } finally {
        setSavingPayment(false);
      }
    };
    if (store?.paymentSetupComplete) {
      Alert.alert(
        'Confirm Payout Account Change',
        `Replace existing payout account (${store.bankName} • ****${store.accountLast4}) with ${bankName} • ****${cleanAcct.slice(-4)}?`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Confirm Change', onPress: performSave },
        ]
      );
      return;
    }
    await performSave();
  };

  const handleDeletePaymentSetup = () => {
    Alert.alert(
      'Remove Payout Account?',
      'Buyers will not be able to pay via Direct Bank Transfer until you add a payout account again.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            setSavingPayment(true);
            const res = await deleteSellerPaymentSetup();
            setSavingPayment(false);
            if (res.success && res.store) {
              setStore(res.store);
              setSelectedBank(null);
              setCustomBankName('');
              setAccountNumberInput('');
              setAccountNameInput('');
              setShowPaymentForm(false);
              Alert.alert('Removed', 'Payout account removed.');
            } else {
              Alert.alert('Error', res.error || 'Could not remove payout account.');
            }
          },
        },
      ]
    );
  };

  const handleSaveStore = async () => {
    if (savingStore) return;
    const trimmedFee = deliveryFeeInput.trim();
    let parsedDeliveryFee: number | null | undefined = undefined;
    if (deliveryOption !== 'Pickup only' && trimmedFee !== '') {
      const numFee = Number(trimmedFee);
      if (!Number.isFinite(numFee) || numFee < 0) {
        Alert.alert('Validation Error', 'Delivery fee must be a valid non-negative number.');
        return;
      }
      parsedDeliveryFee = numFee;
    }
    setSavingStore(true);
    try {
      const freeThresh = freeDeliveryThresholdInput.trim() ? Number(freeDeliveryThresholdInput.trim()) : null;
      const minOrd = minimumOrderInput.trim() ? Number(minimumOrderInput.trim()) : null;
      const res = await saveMyStore({
        name: storeName,
        category: storeCategory,
        city: storeCity,
        area: storeArea,
        whatsapp: storeWhatsapp,
        deliveryOption,
        deliveryFee: parsedDeliveryFee,
        freeDeliveryThreshold: freeThresh !== null && Number.isFinite(freeThresh) && freeThresh >= 0 ? freeThresh : null,
        minimumOrder: minOrd !== null && Number.isFinite(minOrd) && minOrd >= 0 ? minOrd : null,
        dispatchTime: dispatchTimeInput.trim(),
        returnPolicy: returnPolicyInput.trim(),
        paymentMethods: paymentMethods.length > 0 ? paymentMethods : ['Direct Bank Transfer', 'Pay on Pickup'],
        fulfilmentOptions: fulfilmentOptions.length > 0 ? fulfilmentOptions : ['Pickup only'],
        currency: storeCurrency,
        logoUrl: storeLogoUri,
      });
      if (!res.success || !res.store) {
        Alert.alert(
          res.isValidation ? 'Validation Error' : 'Save Store Failed',
          res.error || 'Could not save store.'
        );
        return;
      }
      setStore(res.store);
      setIsEditingStore(false);
      if (res.pendingSync) {
        Alert.alert('Saved Offline (Pending Sync)', 'Store changes saved locally and will sync when internet returns.');
        return;
      }

      // If redirected from Inventory bulk publish before store existed, complete bulk publish now
      const pendingItems = await consumePendingBulkPublishItems();
      if (pendingItems.length > 0 && params?.returnToBulkPublish === '1') {
        const bulkRes = await bulkPublishInventoryItems(pendingItems);
        Alert.alert(
          'Store Created & Items Published',
          `${bulkRes.publishedCount} item(s) published${bulkRes.failedCount > 0 ? `, ${bulkRes.failedCount} failed` : ''}.`
        );
      } else {
        Alert.alert('Store Saved', store ? 'Store details updated.' : 'Your Marketplace store is ready!');
      }
      await loadData();
    } finally {
      setSavingStore(false);
    }
  };

  const openAddListing = () => {
    if (!store) return;
    setEditingListingId(undefined);
    setEditingInventoryLinked(false);
    setRemoveListingPhoto(false);
    setListingType('Product');
    setListingTitle('');
    setListingPhotoUri(null);
    setListingPhotos([]);
    setListingCurrency(String(store.currency || currencyCode || 'NGN').toUpperCase());
    setListingPrice('');
    setPriceOnRequest(false);
    setListingCategory(store.category || STORE_CATEGORIES[0]);
    setListingDesc('');
    setListingCity(store.city || '');
    setListingArea(store.area || '');
    setPublishImmediately(true);
    setShowAddListing(true);
  };

  const openEditListing = (item: MarketplaceListing) => {
    setEditingListingId(item.id);
    setEditingInventoryLinked(Boolean(item.inventoryItemId));
    setRemoveListingPhoto(false);
    setListingType(item.type || 'Product');
    setListingTitle(item.title);
    const existingPhotos = Array.isArray(item.imageUrls) && item.imageUrls.length > 0
      ? item.imageUrls
      : (item.photoUrl ? [item.photoUrl] : []);
    setListingPhotos(existingPhotos);
    setListingPhotoUri(existingPhotos[0] || null);
    setListingCurrency(String(item.currency || store?.currency || currencyCode || 'NGN').toUpperCase());
    setPriceOnRequest(Boolean(item.priceOnRequest));
    setListingPrice(item.priceOnRequest ? '' : String(item.publicPrice || 0));
    setListingCategory(item.category || store?.category || STORE_CATEGORIES[0]);
    setListingDesc(item.description || '');
    setListingCity(item.city || store?.city || '');
    setListingArea(item.area || store?.area || '');
    setPublishImmediately(Boolean(item.isPublished));
    setShowAddListing(true);
  };

  const openListingHistory = async (item: MarketplaceListing) => {
    setHistoryListing(item);
    setListingHistory([]);
    setLoadingHistory(true);
    const res = await fetchEntityHistory('listing', item.id);
    setLoadingHistory(false);
    if (res.success) setListingHistory(res.items);
  };

  const handleSaveManualListing = async () => {
    if (savingListing) return;
    setSavingListing(true);
    try {
      const res = editingListingId
        ? await editMarketplaceListing({
            id: editingListingId,
            title: listingTitle,
            photoUri: removeListingPhoto ? null : (listingPhotos[0] || listingPhotoUri),
            imageUrls: removeListingPhoto ? [] : listingPhotos,
            removePhoto: removeListingPhoto || listingPhotos.length === 0,
            publicPrice: priceOnRequest ? 0 : Number(listingPrice),
            priceOnRequest: editingInventoryLinked ? false : priceOnRequest,
            currency: listingCurrency,
            category: listingCategory,
            description: listingDesc,
            ...(editingInventoryLinked ? {} : { type: listingType, city: listingCity, area: listingArea }),
          })
        : await saveManualListing({
            type: listingType,
            title: listingTitle,
            photoUrl: listingPhotos[0] || listingPhotoUri,
            imageUrls: listingPhotos,
            currency: listingCurrency,
            publicPrice: priceOnRequest ? 0 : Number(listingPrice),
            priceOnRequest,
            category: listingCategory,
            description: listingDesc,
            city: listingCity,
            area: listingArea,
            isPublished: publishImmediately,
          });
      if (!res.success) {
        Alert.alert('Listing Error', res.error || 'Could not save listing.');
        return;
      }
      setShowAddListing(false);
      Alert.alert('Saved', editingListingId ? 'Listing updated.' : 'Listing added to your store.');
      await loadData();
    } finally {
      setSavingListing(false);
    }
  };

  const handleTogglePublish = async (item: MarketplaceListing) => {
    const res = await toggleListingPublish(item.id, !item.isPublished);
    if (!res.success) {
      Alert.alert('Error', res.error || 'Could not update publish status.');
      return;
    }
    setListings((prev) => prev.map((x) => (x.id === item.id && res.listing ? res.listing : x)));
  };

  const handleDeleteManual = (item: MarketplaceListing) => {
    Alert.alert('Delete Listing?', `Remove "${item.title}" from your store?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          const res = await deleteManualListing(item.id);
          if (!res.success) {
            Alert.alert('Error', res.error || 'Could not delete listing.');
            return;
          }
          setListings((prev) => prev.filter((x) => x.id !== item.id));
        },
      },
    ]);
  };

  const publishedCount = listings.filter((l) => l.isPublished).length;

  return (
    <View style={styles.container}>
      {!embedded ? (
        <>
          <StatusBar style="light" />
          <View style={[styles.header, { paddingTop: Math.max(insets.top, 14) + 6 }]}>
            <TouchableOpacity onPress={() => router.back()} style={styles.iconBtn}>
              <Ionicons name="arrow-back" size={20} color="#FDF6E9" />
            </TouchableOpacity>
            <Text style={styles.headerTitle}>{store && !isEditingStore ? 'My Store' : store ? 'Edit Store' : 'Create My Store'}</Text>
            <View style={{ width: 36 }} />
          </View>
        </>
      ) : null}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color="#F59E0B" />
        </View>
      ) : !store || isEditingStore ? (
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
          <Text style={styles.label}>STORE NAME *</Text>
          <TextInput style={styles.input} value={storeName} onChangeText={setStoreName} placeholder="e.g. Touchstone Supermarket" placeholderTextColor="#8AA99B" />

          <Text style={styles.label}>STORE CATEGORY *</Text>
          <View style={styles.chipRow}>
            {STORE_CATEGORIES.map((c) => (
              <TouchableOpacity key={c} onPress={() => setStoreCategory(c)} style={[styles.chip, storeCategory === c && styles.chipActive]}>
                <Text style={[styles.chipText, storeCategory === c && styles.chipTextActive]}>{c}</Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={styles.label}>CITY *</Text>
          <TextInput style={styles.input} value={storeCity} onChangeText={setStoreCity} placeholder="e.g. Lagos" placeholderTextColor="#8AA99B" />

          <Text style={styles.label}>AREA *</Text>
          <TextInput style={styles.input} value={storeArea} onChangeText={setStoreArea} placeholder="e.g. Ikeja" placeholderTextColor="#8AA99B" />

          <Text style={styles.label}>WHATSAPP NUMBER *</Text>
          <TextInput style={styles.input} value={storeWhatsapp} onChangeText={setStoreWhatsapp} placeholder="e.g. +2348012345678" placeholderTextColor="#8AA99B" keyboardType="phone-pad" />

          <Text style={styles.label}>DELIVERY OPTION *</Text>
          <View style={styles.chipRow}>
            {DELIVERY_OPTIONS.map((opt) => (
              <TouchableOpacity key={opt} onPress={() => setDeliveryOption(opt)} style={[styles.chip, deliveryOption === opt && styles.chipActive]}>
                <Text style={[styles.chipText, deliveryOption === opt && styles.chipTextActive]}>{opt}</Text>
              </TouchableOpacity>
            ))}
          </View>

          {deliveryOption !== 'Pickup only' ? (
            <>
              <Text style={styles.label}>DELIVERY FEE ({getCurrencyInfo(storeCurrency).symbol} • {storeCurrency}) (OPTIONAL)</Text>
              <TextInput
                style={styles.input}
                value={deliveryFeeInput}
                onChangeText={setDeliveryFeeInput}
                keyboardType="numeric"
                placeholder="e.g. 1500 (required before buyers can choose Delivery)"
                placeholderTextColor="#8AA99B"
              />
            </>
          ) : null}

          <Text style={styles.label}>SHOP CURRENCY *</Text>
          <TouchableOpacity onPress={() => setShowStoreCurrencyPicker(true)} style={styles.input}>
            <Text style={{ color: '#FDF6E9', fontSize: 14, fontWeight: '700' }}>
              {getCurrencyInfo(storeCurrency).symbol} • {storeCurrency} — {getCurrencyInfo(storeCurrency).name}
            </Text>
          </TouchableOpacity>
          {store && listings.length > 0 && storeCurrency !== (store.currency || 'NGN') ? (
            <Text style={{ color: '#FBBF24', fontSize: 11, marginTop: 6 }}>
              Note: Existing listings keep their saved currency. New listings will use {storeCurrency}. No auto-conversion is applied.
            </Text>
          ) : null}

          <Text style={styles.label}>ACCEPTED PAYMENT METHODS *</Text>
          <View style={styles.chipRow}>
            {['Direct Bank Transfer', 'Pay on Pickup', 'Pay on Delivery'].map((pm) => {
              const active = paymentMethods.includes(pm);
              return (
                <TouchableOpacity
                  key={pm}
                  onPress={() =>
                    setPaymentMethods((prev) =>
                      prev.includes(pm) ? prev.filter((x) => x !== pm) : [...prev, pm]
                    )
                  }
                  style={[styles.chip, active && styles.chipActive]}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>{pm}</Text>
                </TouchableOpacity>
              );
            })}
            <View style={[styles.chip, { opacity: 0.5, borderStyle: 'dashed' }]}>
              <Text style={styles.chipText}>Protected Payment (Coming Soon)</Text>
            </View>
          </View>

          <Text style={styles.label}>FULFILMENT OPTIONS</Text>
          <View style={styles.chipRow}>
            {['Pickup only', 'Seller delivery', 'Buyer-arranged pickup'].map((fo) => {
              const active = fulfilmentOptions.includes(fo);
              return (
                <TouchableOpacity
                  key={fo}
                  onPress={() =>
                    setFulfilmentOptions((prev) =>
                      prev.includes(fo) ? prev.filter((x) => x !== fo) : [...prev, fo]
                    )
                  }
                  style={[styles.chip, active && styles.chipActive]}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>{fo}</Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <Text style={styles.label}>FREE DELIVERY THRESHOLD (OPTIONAL)</Text>
          <TextInput
            style={styles.input}
            value={freeDeliveryThresholdInput}
            onChangeText={setFreeDeliveryThresholdInput}
            keyboardType="numeric"
            placeholder="Order subtotal for free delivery"
            placeholderTextColor="#8AA99B"
          />

          <Text style={styles.label}>DISPATCH TIME (OPTIONAL)</Text>
          <TextInput
            style={styles.input}
            value={dispatchTimeInput}
            onChangeText={setDispatchTimeInput}
            placeholder="e.g. Same day or 1-2 business days"
            placeholderTextColor="#8AA99B"
          />

          <Text style={styles.label}>MINIMUM ORDER (OPTIONAL)</Text>
          <TextInput
            style={styles.input}
            value={minimumOrderInput}
            onChangeText={setMinimumOrderInput}
            keyboardType="numeric"
            placeholder="e.g. 2000"
            placeholderTextColor="#8AA99B"
          />

          <Text style={styles.label}>RETURN POLICY (OPTIONAL)</Text>
          <TextInput
            style={styles.input}
            value={returnPolicyInput}
            onChangeText={setReturnPolicyInput}
            placeholder="e.g. Returns accepted within 48 hours if unopened"
            placeholderTextColor="#8AA99B"
          />

          <Text style={styles.label}>STORE LOGO / PHOTO (OPTIONAL)</Text>
          <TouchableOpacity onPress={() => pickImage(setStoreLogoUri)} style={styles.photoPicker}>
            {storeLogoUri && !isQrImageUri(storeLogoUri) ? (
              <Image source={{ uri: storeLogoUri }} style={styles.logoPreview} />
            ) : (
              <Ionicons name="storefront-outline" size={22} color="#F59E0B" />
            )}
            <Text style={styles.photoPickerText}>
              {storeLogoUri && !isQrImageUri(storeLogoUri) ? 'Change Store Logo' : 'Add Store Logo'}
            </Text>
          </TouchableOpacity>

          <View style={{ flexDirection: 'row', gap: 10, marginTop: 20 }}>
            {store ? (
              <TouchableOpacity onPress={() => setIsEditingStore(false)} style={[styles.secondaryBtn, { flex: 1 }]}>
                <Text style={styles.secondaryBtnText}>Cancel</Text>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity onPress={handleSaveStore} disabled={savingStore} style={[styles.primaryBtn, { flex: 1, opacity: savingStore ? 0.6 : 1 }]}>
              {savingStore ? <ActivityIndicator color="#0B3B2E" /> : <Text style={styles.primaryBtnText}>{store ? 'Save Changes' : 'Create Store'}</Text>}
            </TouchableOpacity>
          </View>
        </ScrollView>
      ) : (
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
          <View style={styles.storeCard}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              {store.logoUrl ? (
                <Image source={{ uri: store.logoUrl }} style={styles.storeLogo} />
              ) : (
                <View style={styles.storeLogoPlaceholder}>
                  <Ionicons name="storefront-outline" size={26} color="#F59E0B" />
                </View>
              )}
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <Text style={styles.storeName}>{store.name}</Text>
                  {store.pendingSync ? (
                    <View style={{ backgroundColor: '#92400E', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 }}>
                      <Text style={{ color: '#FDE68A', fontSize: 10, fontWeight: '800' }}>PENDING SYNC</Text>
                    </View>
                  ) : null}
                </View>
                <Text style={styles.storeMeta}>{store.category} • {store.city}, {store.area}</Text>
                <Text style={styles.storeMeta}>WhatsApp: {store.whatsapp} • {store.deliveryOption}</Text>
              </View>
            </View>

            <View style={styles.statStrip}>
              <Text style={styles.statText}>Published Listings: {publishedCount}</Text>
              <Text style={styles.statText}>Total Listings: {listings.length}</Text>
            </View>

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
              <TouchableOpacity onPress={openEditStore} style={styles.actionBtn}>
                <Ionicons name="create-outline" size={14} color="#FDF6E9" />
                <Text style={styles.actionBtnText}>Edit Store</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={openAddListing} style={[styles.actionBtn, { backgroundColor: '#F59E0B', borderColor: '#F59E0B' }]}>
                <Ionicons name="add-circle-outline" size={14} color="#0B3B2E" />
                <Text style={[styles.actionBtnText, { color: '#0B3B2E' }]}>Add Listing</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => router.push('/inventory' as any)} style={styles.actionBtn}>
                <Ionicons name="cube-outline" size={14} color="#F59E0B" />
                <Text style={[styles.actionBtnText, { color: '#F59E0B' }]}>Publish From Inventory</Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* Payment Setup Section */}
          <View style={[styles.storeCard, { marginTop: 12 }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.storeName, { fontSize: 15 }]}>Payment Setup</Text>
                <Text style={styles.storeMeta}>
                  {store.paymentSetupComplete && store.bankName
                    ? `${store.bankName} • ****${store.accountLast4 || '0000'} • ${store.accountName || ''}`
                    : 'Not configured. Buyers cannot pay online until you add a payout account.'}
                </Text>
              </View>
              <TouchableOpacity onPress={openPaymentSetup} style={styles.actionBtn}>
                <Ionicons name="card-outline" size={14} color="#F59E0B" />
                <Text style={[styles.actionBtnText, { color: '#F59E0B' }]}>
                  {store.paymentSetupComplete ? 'Update' : 'Setup'}
                </Text>
              </TouchableOpacity>
            </View>

            {showPaymentForm ? (
              <View style={{ marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: '#2A4A3E' }}>
                <Text style={styles.label}>PROVIDER TYPE</Text>
                <View style={styles.chipRow}>
                  {(['bank', 'wallet'] as const).map((pt) => (
                    <TouchableOpacity
                      key={pt}
                      onPress={() => setProviderType(pt)}
                      style={[styles.chip, providerType === pt && styles.chipActive]}
                    >
                      <Text style={[styles.chipText, providerType === pt && styles.chipTextActive]}>
                        {pt === 'bank' ? 'Bank Account' : 'Mobile Wallet'}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>

                <Text style={styles.label}>SETTLEMENT CURRENCY *</Text>
                <View style={styles.chipRow}>
                  {[store.currency || currencyCode || 'NGN', 'NGN', 'GHS', 'KES', 'ZAR', 'USD', 'GBP']
                    .filter((v, i, a) => Boolean(v) && a.indexOf(v) === i)
                    .map((c) => (
                      <TouchableOpacity
                        key={c}
                        onPress={async () => {
                          setSettlementCurrency(c);
                          setSelectedBank(null);
                          if (isPaystackCurrencySupported(c)) {
                            setLoadingBanks(true);
                            const r = await fetchPaystackBanks({ currency: c });
                            setLoadingBanks(false);
                            if (r.success) setBanks(r.banks);
                          } else {
                            setBanks([]);
                          }
                        }}
                        style={[styles.chip, settlementCurrency === c && styles.chipActive]}
                      >
                        <Text style={[styles.chipText, settlementCurrency === c && styles.chipTextActive]}>{c}</Text>
                      </TouchableOpacity>
                    ))}
                </View>

                <Text style={styles.label}>BANK OR WALLET PROVIDER *</Text>
                {banks.length > 0 ? (
                  <TouchableOpacity onPress={() => setShowBankPicker(true)} style={styles.input}>
                    <Text style={{ color: selectedBank ? '#FDF6E9' : '#8AA99B', fontSize: 14 }}>
                      {loadingBanks ? 'Loading banks...' : selectedBank ? selectedBank.name : 'Select bank from list (optional)'}
                    </Text>
                  </TouchableOpacity>
                ) : null}
                <TextInput
                  style={styles.input}
                  value={selectedBank ? selectedBank.name : customBankName}
                  onChangeText={(t) => {
                    setSelectedBank(null);
                    setCustomBankName(t);
                  }}
                  placeholder="Or type bank / wallet name (e.g. GTBank, OPay, MTN MoMo)"
                  placeholderTextColor="#8AA99B"
                />

                <Text style={styles.label}>ACCOUNT NUMBER (6–16 DIGITS) *</Text>
                <TextInput
                  style={styles.input}
                  value={accountNumberInput}
                  onChangeText={setAccountNumberInput}
                  keyboardType="number-pad"
                  maxLength={16}
                  placeholder="0123456789"
                  placeholderTextColor="#8AA99B"
                />

                <Text style={styles.label}>ACCOUNT NAME *</Text>
                <TextInput
                  style={styles.input}
                  value={accountNameInput}
                  onChangeText={setAccountNameInput}
                  placeholder="Account holder full name"
                  placeholderTextColor="#8AA99B"
                />

                <View style={{ flexDirection: 'row', gap: 10, marginTop: 14 }}>
                  {store.paymentSetupComplete ? (
                    <TouchableOpacity
                      onPress={handleDeletePaymentSetup}
                      disabled={savingPayment}
                      style={[styles.secondaryBtn, { flex: 1, borderColor: '#EF4444' }]}
                    >
                      <Text style={[styles.secondaryBtnText, { color: '#FCA5A5' }]}>Delete</Text>
                    </TouchableOpacity>
                  ) : null}
                  <TouchableOpacity
                    onPress={handleSavePaymentSetup}
                    disabled={savingPayment}
                    style={[styles.primaryBtn, { flex: 2, opacity: savingPayment ? 0.6 : 1 }]}
                  >
                    {savingPayment ? (
                      <ActivityIndicator color="#0B3B2E" />
                    ) : (
                      <Text style={styles.primaryBtnText}>Save Payment Setup</Text>
                    )}
                  </TouchableOpacity>
                </View>
              </View>
            ) : null}
          </View>

          <Text style={styles.sectionTitle}>MY LISTINGS ({listings.length})</Text>
          {listings.length === 0 ? (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyText}>No listings yet. Publish from your inventory or add a listing.</Text>
              <View style={{ flexDirection: 'row', gap: 10, marginTop: 14 }}>
                <TouchableOpacity onPress={() => router.push('/inventory' as any)} style={styles.secondaryBtn}>
                  <Text style={styles.secondaryBtnText}>Publish From Inventory</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={openAddListing} style={styles.primaryBtn}>
                  <Text style={styles.primaryBtnText}>Add Listing</Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : (
            listings.map((item) => (
              <View key={item.id} style={styles.listingCard}>
                <View style={{ flexDirection: 'row', gap: 12 }}>
                  {item.photoUrl ? (
                    <Image source={{ uri: item.photoUrl }} style={styles.listingThumb} />
                  ) : (
                    <View style={styles.listingThumbPlaceholder}>
                      <Ionicons name={item.type === 'Service' ? 'briefcase-outline' : 'cube-outline'} size={20} color="#8AA99B" />
                    </View>
                  )}
                  <View style={{ flex: 1 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      <Text style={styles.listingTitle}>{item.title}</Text>
                      <View style={[styles.statusBadge, item.isPublished ? styles.badgeOn : styles.badgeOff]}>
                        <Text style={styles.statusBadgeText}>{item.isPublished ? 'PUBLISHED' : 'UNPUBLISHED'}</Text>
                      </View>
                    </View>
                    <Text style={styles.listingMeta}>{item.type} • {item.category} • {item.stockStatus}</Text>
                    <Text style={styles.listingPrice}>
                      {item.priceOnRequest ? 'Price on Request' : formatMoney(item.publicPrice, item.currency || store.currency || currencyCode)}
                    </Text>
                  </View>
                </View>

                <View style={{ flexDirection: 'row', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                  <TouchableOpacity onPress={() => openEditListing(item)} style={styles.smallAction}>
                    <Text style={styles.smallActionText}>Edit</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => handleTogglePublish(item)} style={styles.smallAction}>
                    <Text style={styles.smallActionText}>{item.isPublished ? 'Unpublish' : 'Publish'}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => setViewListing(item)} style={styles.smallAction}>
                    <Text style={styles.smallActionText}>View</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => openListingHistory(item)} style={styles.smallAction}>
                    <Text style={styles.smallActionText}>View History</Text>
                  </TouchableOpacity>
                  {!item.inventoryItemId ? (
                    <TouchableOpacity onPress={() => handleDeleteManual(item)} style={[styles.smallAction, { borderColor: '#EF4444' }]}>
                      <Text style={[styles.smallActionText, { color: '#F87171' }]}>Delete</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              </View>
            ))
          )}
        </ScrollView>
      )}

      {/* Add / Edit Manual Listing Modal (Step 3) */}
      <Modal visible={showAddListing} animationType="slide" onRequestClose={() => setShowAddListing(false)}>
        <View style={[styles.container, { paddingTop: Math.max(insets.top, 14) }]}>
          <View style={styles.header}>
            <TouchableOpacity onPress={() => setShowAddListing(false)} style={styles.iconBtn}>
              <Ionicons name="close" size={22} color="#FDF6E9" />
            </TouchableOpacity>
            <Text style={styles.headerTitle}>{editingListingId ? 'Edit Listing' : 'Add Listing'}</Text>
            <View style={{ width: 36 }} />
          </View>
          <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
            {editingInventoryLinked ? (
              <View style={{ backgroundColor: '#1E3A30', borderColor: '#F59E0B', borderWidth: 1, borderRadius: 10, padding: 10, marginBottom: 8 }}>
                <Text style={{ color: '#FBBF24', fontSize: 12, fontWeight: '700' }}>
                  Editing here updates your inventory selling price, title, and photo. Quantity and cost price are edited in Inventory only.
                </Text>
              </View>
            ) : null}

            {!editingInventoryLinked ? (
              <>
                <Text style={styles.label}>TYPE *</Text>
                <View style={{ flexDirection: 'row', gap: 10 }}>
                  {(['Product', 'Service'] as ListingType[]).map((t) => (
                    <TouchableOpacity key={t} onPress={() => setListingType(t)} style={[styles.chip, { flex: 1, alignItems: 'center' }, listingType === t && styles.chipActive]}>
                      <Text style={[styles.chipText, listingType === t && styles.chipTextActive]}>{t}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </>
            ) : null}

            <Text style={styles.label}>TITLE *</Text>
            <TextInput style={styles.input} value={listingTitle} onChangeText={setListingTitle} placeholder="e.g. Home AC Servicing or 50kg Rice" placeholderTextColor="#8AA99B" />

            <Text style={styles.label}>PHOTOS (UP TO 6 — FIRST PHOTO IS COVER)</Text>
            <TouchableOpacity onPress={openListingPhotoMenu} style={styles.photoPicker}>
              <Ionicons name="camera-outline" size={22} color="#F59E0B" />
              <Text style={styles.photoPickerText}>
                {listingPhotos.length > 0 ? `Add Photo (${listingPhotos.length}/6)` : 'Add Photo'}
              </Text>
            </TouchableOpacity>
            {listingPhotos.length > 0 ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 10 }}>
                {listingPhotos.map((uri, idx) => (
                  <View key={`${uri}-${idx}`} style={{ width: 92, backgroundColor: '#1E3A30', borderRadius: 10, padding: 6, borderWidth: 1, borderColor: idx === 0 ? '#F59E0B' : '#2A4A3E' }}>
                    <Image source={{ uri }} style={{ width: '100%', height: 70, borderRadius: 6 }} />
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
                      {idx === 0 ? (
                        <Text style={{ color: '#FBBF24', fontSize: 10, fontWeight: '800' }}>Cover</Text>
                      ) : (
                        <TouchableOpacity
                          onPress={() => {
                            setListingPhotos((prev) => {
                              const next = [uri, ...prev.filter((_, i) => i !== idx)];
                              setListingPhotoUri(next[0] || null);
                              return next;
                            });
                          }}
                        >
                          <Text style={{ color: '#8AA99B', fontSize: 10, fontWeight: '700' }}>Make Cover</Text>
                        </TouchableOpacity>
                      )}
                      <TouchableOpacity
                        onPress={() => {
                          setListingPhotos((prev) => {
                            const next = prev.filter((_, i) => i !== idx);
                            setListingPhotoUri(next[0] || null);
                            if (next.length === 0) setRemoveListingPhoto(true);
                            return next;
                          });
                        }}
                      >
                        <Text style={{ color: '#F87171', fontSize: 12, fontWeight: '800' }}>X</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                ))}
              </View>
            ) : null}

            {!editingInventoryLinked ? (
              <View style={styles.switchRow}>
                <Text style={styles.switchLabel}>Price on Request</Text>
                <Switch value={priceOnRequest} onValueChange={setPriceOnRequest} trackColor={{ false: '#1E3A30', true: '#F59E0B' }} thumbColor="#FDF6E9" />
              </View>
            ) : null}

            {!priceOnRequest ? (
              <>
                <Text style={styles.label}>PRICE ({getCurrencyInfo(listingCurrency).symbol} • {listingCurrency}) *</Text>
                <TextInput style={styles.input} value={listingPrice} onChangeText={setListingPrice} keyboardType="numeric" placeholder="0" placeholderTextColor="#8AA99B" />
              </>
            ) : null}

            <Text style={styles.label}>CATEGORY *</Text>
            <View style={styles.chipRow}>
              {STORE_CATEGORIES.map((c) => (
                <TouchableOpacity key={c} onPress={() => setListingCategory(c)} style={[styles.chip, listingCategory === c && styles.chipActive]}>
                  <Text style={[styles.chipText, listingCategory === c && styles.chipTextActive]}>{c}</Text>
                </TouchableOpacity>
              ))}
            </View>

            <Text style={styles.label}>DESCRIPTION (OPTIONAL, MAX 500 CHARS)</Text>
            <TextInput
              style={[styles.input, { minHeight: 80, textAlignVertical: 'top' }]}
              value={listingDesc}
              onChangeText={(t) => setListingDesc(t.slice(0, 500))}
              multiline
              placeholder="Describe what you are offering"
              placeholderTextColor="#8AA99B"
            />

            <View style={{ flexDirection: 'row', gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Text style={styles.label}>CITY *</Text>
                <TextInput style={styles.input} value={listingCity} onChangeText={setListingCity} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.label}>AREA *</Text>
                <TextInput style={styles.input} value={listingArea} onChangeText={setListingArea} />
              </View>
            </View>

            <View style={styles.switchRow}>
              <Text style={styles.switchLabel}>Publish immediately</Text>
              <Switch value={publishImmediately} onValueChange={setPublishImmediately} trackColor={{ false: '#1E3A30', true: '#F59E0B' }} thumbColor="#FDF6E9" />
            </View>

            <TouchableOpacity onPress={handleSaveManualListing} disabled={savingListing} style={[styles.primaryBtn, { marginTop: 20, opacity: savingListing ? 0.6 : 1 }]}>
              {savingListing ? <ActivityIndicator color="#0B3B2E" /> : <Text style={styles.primaryBtnText}>{editingListingId ? 'Save Changes' : 'Save Listing'}</Text>}
            </TouchableOpacity>
          </ScrollView>
        </View>
      </Modal>

      {/* Bank Picker Modal */}
      <Modal visible={showBankPicker} animationType="slide" onRequestClose={() => setShowBankPicker(false)}>
        <View style={[styles.container, { paddingTop: Math.max(insets.top, 14) }]}>
          <View style={styles.header}>
            <TouchableOpacity onPress={() => setShowBankPicker(false)} style={styles.iconBtn}>
              <Ionicons name="close" size={20} color="#FDF6E9" />
            </TouchableOpacity>
            <Text style={styles.headerTitle}>Select Bank</Text>
            <View style={{ width: 36 }} />
          </View>
          <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
            <TextInput
              style={styles.input}
              value={bankSearch}
              onChangeText={setBankSearch}
              placeholder="Search bank name..."
              placeholderTextColor="#8AA99B"
            />
          </View>
          <ScrollView contentContainerStyle={{ padding: 16 }}>
            {banks
              .filter((b) => !bankSearch.trim() || b.name.toLowerCase().includes(bankSearch.trim().toLowerCase()))
              .slice(0, 100)
              .map((b) => (
                <TouchableOpacity
                  key={`${b.code}-${b.name}`}
                  onPress={() => {
                    setSelectedBank(b);
                    setShowBankPicker(false);
                  }}
                  style={[styles.listingCard, { marginBottom: 8 }]}
                >
                  <Text style={{ color: '#FDF6E9', fontSize: 14, fontWeight: '700' }}>{b.name}</Text>
                </TouchableOpacity>
              ))}
          </ScrollView>
        </View>
      </Modal>

      {/* View Listing Modal */}
      <Modal visible={Boolean(viewListing)} animationType="slide" onRequestClose={() => setViewListing(null)}>
        {viewListing ? (
          <View style={[styles.container, { paddingTop: Math.max(insets.top, 14) }]}>
            <View style={styles.header}>
              <TouchableOpacity onPress={() => setViewListing(null)} style={styles.iconBtn}>
                <Ionicons name="close" size={20} color="#FDF6E9" />
              </TouchableOpacity>
              <Text style={styles.headerTitle}>Listing Preview</Text>
              <View style={{ width: 36 }} />
            </View>
            <ScrollView contentContainerStyle={{ padding: 16 }}>
              {viewListing.photoUrl ? (
                <Image source={{ uri: viewListing.photoUrl }} style={{ width: '100%', height: 220, borderRadius: 12 }} />
              ) : (
                <View style={[styles.emptyCard, { padding: 40 }]}>
                  <Ionicons name="cube-outline" size={44} color="#8AA99B" />
                </View>
              )}
              <Text style={[styles.storeName, { marginTop: 14 }]}>{viewListing.title}</Text>
              <Text style={styles.listingPrice}>
                {viewListing.priceOnRequest ? 'Price on Request' : `${currencySymbol}${Number(viewListing.publicPrice || 0).toLocaleString('en-GB')}`}
              </Text>
              <Text style={styles.storeMeta}>{viewListing.type} • {viewListing.category} • {viewListing.stockStatus}</Text>
              {viewListing.description ? <Text style={[styles.emptyText, { textAlign: 'left', marginTop: 12 }]}>{viewListing.description}</Text> : null}
              <Text style={[styles.storeMeta, { marginTop: 12 }]}>Created: {formatActivityDateTime(viewListing.createdAt)}</Text>
              <Text style={styles.storeMeta}>Updated: {formatActivityDateTime(viewListing.updatedAt)}</Text>
            </ScrollView>
          </View>
        ) : null}
      </Modal>

      {/* Listing History Modal */}
      <Modal visible={Boolean(historyListing)} animationType="slide" onRequestClose={() => setHistoryListing(null)}>
        {historyListing ? (
          <View style={[styles.container, { paddingTop: Math.max(insets.top, 14) }]}>
            <View style={styles.header}>
              <TouchableOpacity onPress={() => setHistoryListing(null)} style={styles.iconBtn}>
                <Ionicons name="close" size={20} color="#FDF6E9" />
              </TouchableOpacity>
              <Text style={styles.headerTitle}>Listing History</Text>
              <View style={{ width: 36 }} />
            </View>
            <ScrollView contentContainerStyle={{ padding: 16 }}>
              <Text style={[styles.storeName, { marginBottom: 12 }]}>{historyListing.title}</Text>
              {loadingHistory ? (
                <ActivityIndicator color="#F59E0B" style={{ marginTop: 20 }} />
              ) : listingHistory.length === 0 ? (
                <View style={styles.emptyCard}>
                  <Text style={styles.emptyText}>
                    No activity yet.{historyListing.createdAt ? ` Created: ${formatActivityDateTime(historyListing.createdAt)}` : ''}
                  </Text>
                </View>
              ) : (
                listingHistory.map((h) => (
                  <View key={h.id} style={styles.listingCard}>
                    <Text style={{ color: '#FBBF24', fontSize: 12, fontWeight: '800' }}>{h.action}</Text>
                    <Text style={{ color: '#FDF6E9', fontSize: 13, marginTop: 2 }}>{h.summary}</Text>
                    <Text style={styles.listingMeta}>{h.actorName} • {formatActivityDateTime(h.createdAt)}</Text>
                  </View>
                ))
              )}
            </ScrollView>
          </View>
        ) : null}
      </Modal>
      {/* Store Currency Picker Modal */}
      <Modal visible={showStoreCurrencyPicker} animationType="slide" onRequestClose={() => setShowStoreCurrencyPicker(false)}>
        <View style={[styles.container, { paddingTop: Math.max(insets.top, 14) }]}>
          <View style={styles.header}>
            <TouchableOpacity onPress={() => setShowStoreCurrencyPicker(false)} style={styles.iconBtn}>
              <Ionicons name="close" size={20} color="#FDF6E9" />
            </TouchableOpacity>
            <Text style={styles.headerTitle}>Select Shop Currency</Text>
            <View style={{ width: 36 }} />
          </View>
          <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
            <TextInput
              style={styles.input}
              value={storeCurrSearch}
              onChangeText={setStoreCurrSearch}
              placeholder="Search currency code, name, or country..."
              placeholderTextColor="#8AA99B"
            />
          </View>
          <FlatList
            data={WORLD_CURRENCIES.filter((c) => {
              const q = storeCurrSearch.trim().toLowerCase();
              return !q || c.code.toLowerCase().includes(q) || c.name.toLowerCase().includes(q) || c.country.toLowerCase().includes(q);
            })}
            keyExtractor={(item: CurrencyOption) => item.code}
            contentContainerStyle={{ padding: 16 }}
            renderItem={({ item }) => (
              <TouchableOpacity
                onPress={() => {
                  setStoreCurrency(item.code);
                  setShowStoreCurrencyPicker(false);
                }}
                style={[styles.listingCard, { marginBottom: 8, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }]}
              >
                <View>
                  <Text style={{ color: '#FDF6E9', fontSize: 14, fontWeight: '700' }}>{item.code} — {item.name}</Text>
                  <Text style={{ color: '#8AA99B', fontSize: 12 }}>{item.country}</Text>
                </View>
                <Text style={{ color: '#FBBF24', fontSize: 15, fontWeight: '800' }}>{item.symbol}</Text>
              </TouchableOpacity>
            )}
          />
        </View>
      </Modal>
    </View>
  );
}

export default function MarketplaceStoreScreen() {
  return <MarketplaceStorePanel embedded={false} />;
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0B3B2E' },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingBottom: 12, backgroundColor: '#0B3B2E' },
  iconBtn: { width: 36, height: 36, borderRadius: 10, backgroundColor: '#1E3A30', alignItems: 'center', justifyContent: 'center' },
  headerTitle: { color: '#FDF6E9', fontSize: 18, fontWeight: '800' },
  label: { color: '#8AA99B', fontSize: 11, fontWeight: '700', marginTop: 14, marginBottom: 6 },
  input: { backgroundColor: '#1E3A30', color: '#FDF6E9', borderWidth: 1, borderColor: '#2A4A3E', borderRadius: 10, padding: 12, fontSize: 14 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { backgroundColor: '#1E3A30', borderWidth: 1, borderColor: '#2A4A3E', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10 },
  chipActive: { backgroundColor: '#F59E0B', borderColor: '#F59E0B' },
  chipText: { color: '#FDF6E9', fontSize: 12, fontWeight: '700' },
  chipTextActive: { color: '#0B3B2E' },
  photoPicker: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#1E3A30', borderWidth: 1, borderColor: '#2A4A3E', borderRadius: 10, padding: 12 },
  photoPickerText: { color: '#FDF6E9', fontSize: 13, fontWeight: '700' },
  logoPreview: { width: 42, height: 42, borderRadius: 8 },
  primaryBtn: { backgroundColor: '#F59E0B', paddingVertical: 13, paddingHorizontal: 16, borderRadius: 12, alignItems: 'center' },
  primaryBtnText: { color: '#0B3B2E', fontSize: 14, fontWeight: '800' },
  secondaryBtn: { backgroundColor: '#1E3A30', borderWidth: 1, borderColor: '#2A4A3E', paddingVertical: 13, paddingHorizontal: 16, borderRadius: 12, alignItems: 'center' },
  secondaryBtnText: { color: '#FDF6E9', fontSize: 14, fontWeight: '700' },
  storeCard: { backgroundColor: '#1E3A30', borderRadius: 14, padding: 16, borderWidth: 1, borderColor: '#2A4A3E' },
  storeLogo: { width: 54, height: 54, borderRadius: 12 },
  storeLogoPlaceholder: { width: 54, height: 54, borderRadius: 12, backgroundColor: '#0B3B2E', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#2A4A3E' },
  storeName: { color: '#FDF6E9', fontSize: 17, fontWeight: '800' },
  storeMeta: { color: '#8AA99B', fontSize: 12, marginTop: 2 },
  statStrip: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 12, paddingTop: 10, borderTopWidth: 1, borderTopColor: '#2A4A3E' },
  statText: { color: '#FBBF24', fontSize: 12, fontWeight: '700' },
  actionBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#0B3B2E', borderWidth: 1, borderColor: '#2A4A3E', paddingHorizontal: 10, paddingVertical: 8, borderRadius: 10 },
  actionBtnText: { color: '#FDF6E9', fontSize: 12, fontWeight: '700' },
  sectionTitle: { color: '#8AA99B', fontSize: 12, fontWeight: '800', marginTop: 18, marginBottom: 10 },
  emptyCard: { backgroundColor: '#1E3A30', borderRadius: 14, padding: 20, alignItems: 'center', borderWidth: 1, borderColor: '#2A4A3E' },
  emptyText: { color: '#FDF6E9', fontSize: 13, textAlign: 'center' },
  listingCard: { backgroundColor: '#1E3A30', borderRadius: 14, padding: 14, marginBottom: 10, borderWidth: 1, borderColor: '#2A4A3E' },
  listingThumb: { width: 52, height: 52, borderRadius: 10 },
  listingThumbPlaceholder: { width: 52, height: 52, borderRadius: 10, backgroundColor: '#0B3B2E', alignItems: 'center', justifyContent: 'center' },
  listingTitle: { color: '#FDF6E9', fontSize: 14, fontWeight: '800', flex: 1, paddingRight: 8 },
  listingMeta: { color: '#8AA99B', fontSize: 11, marginTop: 2 },
  listingPrice: { color: '#FBBF24', fontSize: 14, fontWeight: '800', marginTop: 4 },
  statusBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 },
  badgeOn: { backgroundColor: '#065F46' },
  badgeOff: { backgroundColor: '#334155' },
  statusBadgeText: { color: '#FDF6E9', fontSize: 10, fontWeight: '800' },
  smallAction: { backgroundColor: '#0B3B2E', borderWidth: 1, borderColor: '#2A4A3E', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 },
  smallActionText: { color: '#FDF6E9', fontSize: 12, fontWeight: '700' },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 14 },
  switchLabel: { color: '#FDF6E9', fontSize: 13, fontWeight: '700' },
});
