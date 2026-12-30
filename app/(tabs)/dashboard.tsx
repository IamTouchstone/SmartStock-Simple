import React, { useState, useCallback, useRef, useEffect } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  ScrollView,
  RefreshControl,
  ActivityIndicator,
  StatusBar,
  Image,
  Modal,
  Linking,
  Alert
} from 'react-native';
import { useRouter, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import {
  getAuthSession,
  getDashboardSummary,
  getInventory,
  getInventoryLocalOnly,
  computeDashboardSummaryFromProducts,
} from '../../services/inventoryService';
import { snoozeAlert, SnoozeOption, filterVisibleAlerts, clearAllSnoozedAlerts } from '../../services/alertsService';
import { syncAll, subscribeSyncStatus, SyncStatus } from '../../services/syncService';

type AlertItem = {
  id: string;
  type: 'LOW_STOCK' | 'EXPIRING_3_MONTHS' | 'EXPIRED' | 'MARKET_DAY';
  message: string;
  itemName?: string;
};

type Stats = {
  totalProducts: number;
  lowStockAlerts: number;
  totalUnits: number;
  expiredCount: number;
  expiring3MonthsCount: number;
};

type HomeTab = 'alerts' | 'home';

function normalizeNgPhone(raw: string): string {
  const digits = String(raw || '').replace(/[^0-9]/g, '');
  if (!digits) return '';
  if (digits.startsWith('234')) return digits;
  if (digits.startsWith('0')) return `234${digits.slice(1)}`;
  if (digits.length === 10) return `234${digits}`;
  return digits;
}

export default function DashboardScreen() {
  const router = useRouter();
  const [homeTab, setHomeTab] = useState<HomeTab>('alerts');
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [orgName, setOrgName] = useState<string>('SmartStock');
  const [userRole, setUserRole] = useState<string>('Staff');
  const [stats, setStats] = useState<Stats>({
    totalProducts: 0,
    lowStockAlerts: 0,
    totalUnits: 0,
    expiredCount: 0,
    expiring3MonthsCount: 0,
  });
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [hiddenAlertCount, setHiddenAlertCount] = useState<number>(0);
  const [selectedAlert, setSelectedAlert] = useState<AlertItem | null>(null);
  const [showSnooze, setShowSnooze] = useState<boolean>(false);
  const [userEmail, setUserEmail] = useState<string>('');
  const [userPhone, setUserPhone] = useState<string>('');
  const [syncStatus, setSyncStatus] = useState<SyncStatus>({ state: 'idle', pendingCount: 0, lastSyncedAt: null, lastError: null });
  const lastFetchedAtRef = useRef<number>(0);
  const inFlightRef = useRef<boolean>(false);

  useEffect(() => {
    return subscribeSyncStatus((status) => setSyncStatus(status));
  }, []);

  const buildAlerts = useCallback(async (summary: Stats, items: any[]) => {
    const newAlerts: AlertItem[] = [];
    if ((summary?.lowStockAlerts ?? 0) > 0) {
      newAlerts.push({
        id: 'low-1',
        type: 'LOW_STOCK',
        message: `${summary.lowStockAlerts} items are low on stock - reorder now!`,
      });
    }
    if ((summary?.expiredCount ?? 0) > 0) {
      newAlerts.push({
        id: 'exp-1',
        type: 'EXPIRED',
        message: `${summary.expiredCount} items EXPIRED - remove from shelf now!`,
      });
    }
    if ((summary?.expiring3MonthsCount ?? 0) > 0) {
      newAlerts.push({
        id: 'exp-3m',
        type: 'EXPIRING_3_MONTHS',
        message: `${summary.expiring3MonthsCount} items expire in next 3 months - sell first!`,
      });
    }
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowStr = tomorrow.toDateString();
    const hasMarketTomorrow = (items || []).some((p: any) => {
      const dates = p.market_dates || p.marketDates || [];
      return dates.some((d: string) => {
        const dd = new Date(d);
        return !isNaN(dd.getTime()) && dd.toDateString() === tomorrowStr;
      });
    });
    if (hasMarketTomorrow) {
      newAlerts.push({
        id: 'market-1',
        type: 'MARKET_DAY',
        message: 'Tomorrow is Market Day! Check low stock & expired items.',
      });
    }
    const visibleAlerts = await filterVisibleAlerts(newAlerts);
    setHiddenAlertCount(Math.max(0, newAlerts.length - visibleAlerts.length));
    setAlerts(visibleAlerts);
  }, []);

  const loadData = useCallback(async (forceRefresh = false) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const { user } = await getAuthSession();
      if (!user) {
        router.replace('/phone-login');
        return;
      }
      setOrgName(user.org_name || user.name || 'My Store');
      setUserRole(user.role || 'Staff');
      setUserEmail(user.email || '');
      setUserPhone(user.phone || '');

      // 1. Instant local-first render from SQLite (no blocking spinner)
      const localItems = await getInventoryLocalOnly(user.org_id);
      if (localItems.length > 0) {
        const localSummary = computeDashboardSummaryFromProducts(localItems);
        setStats(localSummary);
        await buildAlerts(localSummary, localItems);
      }

      // 2. Skip network call if recently refreshed and not forced
      const now = Date.now();
      if (!forceRefresh && localItems.length > 0 && now - lastFetchedAtRef.current < 15_000) {
        return;
      }

      // 3. Revalidate in parallel in the background
      setSyncing(true);
      const [summaryRes, itemsRes] = await Promise.all([
        getDashboardSummary(user.org_id),
        getInventory(user.org_id).catch(() => localItems),
      ]);
      const nextStats: Stats = {
        totalProducts: summaryRes?.totalProducts ?? 0,
        lowStockAlerts: summaryRes?.lowStockAlerts ?? 0,
        totalUnits: summaryRes?.totalUnits ?? 0,
        expiredCount: summaryRes?.expiredCount ?? 0,
        expiring3MonthsCount: summaryRes?.expiring3MonthsCount ?? 0,
      };
      setStats(nextStats);
      await buildAlerts(nextStats, itemsRes || []);
      lastFetchedAtRef.current = Date.now();
    } catch (err) {
      console.error('Dashboard load error:', err);
    } finally {
      inFlightRef.current = false;
      setSyncing(false);
      setRefreshing(false);
    }
  }, [router, buildAlerts]);

  useFocusEffect(
    useCallback(() => {
      loadData(false);
    }, [loadData])
  );

  const onRefresh = () => {
    setRefreshing(true);
    loadData(true);
  };

  const onSync = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const res = await syncAll();
      if (res.offline) {
        Alert.alert('Offline', 'Saved locally. Will sync when you are back online.');
      } else if (res.success) {
        await loadData();
      } else {
        Alert.alert('Sync failed', res.error || 'Could not sync. Please try again.');
      }
    } catch (e: any) {
      Alert.alert('Sync failed', e?.message || 'Could not sync.');
    } finally {
      setSyncing(false);
    }
  };

  const openSnooze = (alert: AlertItem) => {
    setSelectedAlert(alert);
    setShowSnooze(true);
  };

  const handleSnooze = async (option: SnoozeOption, label: string) => {
    if (!selectedAlert) return;
    try {
      await snoozeAlert(selectedAlert.id, option);
    } catch {}
    setAlerts((prev) => prev.filter((a) => a.id !== selectedAlert.id));
    setHiddenAlertCount((prev) => prev + 1);
    setShowSnooze(false);
    setSelectedAlert(null);
    Alert.alert(
      'Done',
      option === 'DISMISS' ? 'Alert hidden for 24 hours' : `Remind in ${label}`
    );
  };

  const handleResetHiddenAlerts = async () => {
    try {
      await clearAllSnoozedAlerts();
      await loadData();
    } catch {}
  };

  const sendWhatsApp = (alert: AlertItem) => {
    if (!userPhone) {
      Alert.alert('No phone', 'No phone number found for this user.');
      return;
    }
    const text = encodeURIComponent(`SmartStock Alert: ${alert.message}`);
    const cleanPhone = normalizeNgPhone(userPhone);
    if (!cleanPhone) {
      Alert.alert('No phone', 'No valid phone number found for this user.');
      return;
    }
    Linking.openURL(`https://wa.me/${cleanPhone}?text=${text}`);
  };

  const sendEmail = (alert: AlertItem) => {
    if (!userEmail) {
      Alert.alert('No email', 'No email found for this user.');
      return;
    }
    Linking.openURL(
      `mailto:${userEmail}?subject=SmartStock Alert - ${alert.type}&body=${encodeURIComponent(alert.message)}`
    );
  };

  const getAlertColor = (type: AlertItem['type']): string => {
    if (type === 'EXPIRED') return '#EF4444';
    if (type === 'LOW_STOCK') return '#F59E0B';
    if (type === 'EXPIRING_3_MONTHS') return '#F97316';
    return '#0B3B2E';
  };

  const getAlertIcon = (type: AlertItem['type']): any => {
    if (type === 'EXPIRED') return 'close-circle';
    if (type === 'LOW_STOCK') return 'warning';
    if (type === 'EXPIRING_3_MONTHS') return 'time';
    return 'storefront';
  };

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" />
      <View style={styles.header}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Image
            source={require('../../assets/images/icon-72.png')}
            style={{ width: 40, height: 40, borderRadius: 9, marginRight: 12 }}
            resizeMode="contain"
          />
          <View>
            <Text style={styles.orgTitle}>{orgName}</Text>
            <Text style={styles.roleSubtitle}>Logged in as {userRole}</Text>
          </View>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <TouchableOpacity style={styles.refreshBadge} onPress={() => router.push('/scan' as any)} activeOpacity={0.7}>
            <Ionicons name="qr-code-outline" size={14} color="#FDF6E9" />
            <Text style={styles.refreshBadgeText}>Scan</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.refreshBadge} onPress={onSync} activeOpacity={0.7} disabled={syncing}>
            <View
              style={{
                width: 7,
                height: 7,
                borderRadius: 4,
                backgroundColor:
                  syncStatus.state === 'offline'
                    ? '#F59E0B'
                    : syncStatus.state === 'error'
                      ? '#EF4444'
                      : syncStatus.state === 'syncing' || syncing
                        ? '#38BDF8'
                        : '#22C55E',
              }}
            />
            <Text style={styles.refreshBadgeText}>
              {syncing || syncStatus.state === 'syncing'
                ? 'Syncing...'
                : syncStatus.state === 'offline'
                  ? syncStatus.pendingCount > 0
                    ? `Offline (${syncStatus.pendingCount})`
                    : 'Offline'
                  : syncStatus.state === 'error'
                    ? 'Retry Sync'
                    : syncStatus.state === 'synced'
                      ? 'Synced'
                      : 'Sync'}
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      <View style={styles.tabToggle}>
        <TouchableOpacity onPress={() => setHomeTab('alerts')} style={[styles.tabToggleBtn, homeTab === 'alerts' && styles.tabToggleBtnActive]}>
          <Ionicons name="notifications-outline" size={16} color={homeTab === 'alerts' ? '#0B3B2E' : '#8AA99B'} />
          <Text style={[styles.tabToggleText, homeTab === 'alerts' && styles.tabToggleTextActive]}>Alerts{alerts.length > 0 ? ` - ${alerts.length}` : ''}</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => setHomeTab('home')} style={[styles.tabToggleBtn, homeTab === 'home' && styles.tabToggleBtnActive]}>
          <Ionicons name="grid-outline" size={16} color={homeTab === 'home' ? '#0B3B2E' : '#8AA99B'} />
          <Text style={[styles.tabToggleText, homeTab === 'home' && styles.tabToggleTextActive]}>Home</Text>
        </TouchableOpacity>
      </View>

      {homeTab === 'alerts' ? (
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#FDF6E9" />}
        >
          <View style={styles.historyBar}>
            <TouchableOpacity
              onPress={() => router.push('/notifications' as any)}
              style={styles.historyBtn}
              activeOpacity={0.75}
            >
              <Ionicons name="notifications-circle-outline" size={16} color="#0B3B2E" />
              <Text style={styles.historyBtnText}>Notification History</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => router.push('/shared-files' as any)}
              style={styles.notifSettingsBtn}
              activeOpacity={0.75}
            >
              <Ionicons name="folder-open-outline" size={16} color="#F59E0B" />
              <Text style={[styles.notifSettingsBtnText, { color: '#F59E0B' }]}>Files</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => router.push('/notification-settings' as any)}
              style={styles.notifSettingsBtn}
              activeOpacity={0.75}
            >
              <Ionicons name="options-outline" size={16} color="#FDF6E9" />
              <Text style={styles.notifSettingsBtnText}>Settings</Text>
            </TouchableOpacity>
          </View>
          {alerts.length > 0 ? (
            <>
              <View style={[styles.sectionRow, { justifyContent: 'space-between' }]}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Ionicons name="notifications-outline" size={16} color="#8AA99B" />
                  <Text style={[styles.sectionTitle, { marginBottom: 0 }]}>Alerts - {alerts.length}</Text>
                </View>
                {hiddenAlertCount > 0 ? (
                  <TouchableOpacity onPress={handleResetHiddenAlerts} style={styles.resetHiddenBtn}>
                    <Text style={styles.resetHiddenText}>Show hidden alerts ({hiddenAlertCount})</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
              {alerts.map((alert) => (
                <View key={alert.id} style={[styles.alertCard, { borderLeftColor: getAlertColor(alert.type) }]}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <View style={[styles.alertIconWrap, { backgroundColor: getAlertColor(alert.type) + '22' }]}>
                      <Ionicons name={getAlertIcon(alert.type)} size={18} color={getAlertColor(alert.type)} />
                    </View>
                    <View style={[styles.alertBadge, { backgroundColor: getAlertColor(alert.type) }]}>
                      <Text style={styles.alertBadgeText}>{alert.type.replace('_', ' ')}</Text>
                    </View>
                  </View>
                  <Text style={styles.alertMessage}>{alert.message}</Text>
                  <View style={styles.alertActions}>
                    <TouchableOpacity style={styles.smallBtn} onPress={() => sendEmail(alert)}>
                      <Ionicons name="mail-outline" size={13} color="#fff" />
                      <Text style={styles.smallBtnText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85}>Email</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={[styles.smallBtn, { backgroundColor: '#25D366', borderColor: '#25D366' }]} onPress={() => sendWhatsApp(alert)}>
                      <Ionicons name="logo-whatsapp" size={13} color="#fff" />
                      <Text style={styles.smallBtnText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85}>WhatsApp</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={[styles.smallBtn, { backgroundColor: '#0B3B2E', borderWidth: 1, borderColor: '#2A4A3E' }]} onPress={() => openSnooze(alert)}>
                      <Ionicons name="time-outline" size={13} color="#fff" />
                      <Text style={styles.smallBtnText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85}>Snooze</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              ))}
            </>
          ) : (
            <View style={styles.emptyAlerts}>
              <Ionicons name="notifications-off-outline" size={48} color="#8AA99B" />
              <Text style={styles.emptyAlertsTitle}>No alerts</Text>
              <Text style={styles.emptyAlertsSub}>
                {hiddenAlertCount > 0
                  ? `${hiddenAlertCount} alert(s) are currently snoozed or hidden.`
                  : 'All stock levels healthy. Switch to Home to see your overview.'}
              </Text>
              {hiddenAlertCount > 0 ? (
                <TouchableOpacity onPress={handleResetHiddenAlerts} style={[styles.emptyAlertsBtn, { backgroundColor: '#F59E0B' }]}>
                  <Text style={styles.emptyAlertsBtnText}>Reset hidden alerts ({hiddenAlertCount})</Text>
                </TouchableOpacity>
              ) : null}
              <TouchableOpacity onPress={() => setHomeTab('home')} style={styles.emptyAlertsBtn}>
                <Text style={styles.emptyAlertsBtnText}>Go to Home →</Text>
              </TouchableOpacity>
            </View>
          )}
        </ScrollView>
      ) : (
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#FDF6E9" />}
        >
          <View style={styles.opayGreeting}>
            <Text style={styles.opayHello}>Hello, {orgName}</Text>
            <Text style={styles.opaySub}>Here is what is happening in your store today</Text>
          </View>

          <View style={styles.opayBalanceCard}>
            <Text style={styles.opayBalanceLabel}>TOTAL INVENTORY</Text>
            <Text style={styles.opayBalanceValue}>{stats.totalUnits} units</Text>
            <Text style={styles.opayBalanceSub}>{stats.totalProducts} products across all branches</Text>
            <View style={styles.opayBalanceRow}>
              <View style={styles.opayMiniStat}>
                <Text style={[styles.opayMiniValue, { color: '#F59E0B' }]}>{stats.lowStockAlerts}</Text>
                <Text style={styles.opayMiniLabel}>Low Stock</Text>
              </View>
              <View style={styles.opayDivider} />
              <View style={styles.opayMiniStat}>
                <Text style={[styles.opayMiniValue, { color: '#EF4444' }]}>{stats.expiredCount}</Text>
                <Text style={styles.opayMiniLabel}>Expired</Text>
              </View>
              <View style={styles.opayDivider} />
              <View style={styles.opayMiniStat}>
                <Text style={[styles.opayMiniValue, { color: '#F97316' }]}>{stats.expiring3MonthsCount}</Text>
                <Text style={styles.opayMiniLabel}>Expiring 3mo</Text>
              </View>
            </View>
          </View>
<Text style={styles.sectionTitle}>QUICK ACTIONS</Text>
<View style={styles.opayGrid}>
  <TouchableOpacity style={styles.opayGridBtn} onPress={() => router.push('/add-item' as any)}>
    <View style={[styles.opayGridIcon, { backgroundColor: '#FDF6E9' }]}><Ionicons name="add" size={22} color="#0B3B2E" /></View>
    <Text style={styles.opayGridText}>Add Item</Text>
  </TouchableOpacity>
  <TouchableOpacity style={styles.opayGridBtn} onPress={() => router.push('/market' as any)}>
    <View style={[styles.opayGridIcon, { backgroundColor: '#25D366' }]}><Ionicons name="cart-outline" size={22} color="#fff" /></View>
    <Text style={styles.opayGridText}>Market List</Text>
  </TouchableOpacity>
  <TouchableOpacity style={styles.opayGridBtn} onPress={() => router.push('/orders' as any)}>
    <View style={[styles.opayGridIcon, { backgroundColor: '#38BDF8' }]}><Ionicons name="document-text-outline" size={22} color="#000" /></View>
    <Text style={styles.opayGridText}>LPO</Text>
  </TouchableOpacity>
  <TouchableOpacity style={styles.opayGridBtn} onPress={() => router.push('/requests' as any)}>
    <View style={[styles.opayGridIcon, { backgroundColor: '#10B981' }]}><Ionicons name="people-outline" size={22} color="#fff" /></View>
    <Text style={styles.opayGridText}>Requests</Text>
  </TouchableOpacity>
  <TouchableOpacity style={styles.opayGridBtn} onPress={() => router.push('/shelf' as any)}>
    <View style={[styles.opayGridIcon, { backgroundColor: '#F97316' }]}><Ionicons name="layers-outline" size={22} color="#fff" /></View>
    <Text style={styles.opayGridText}>Shelf</Text>
  </TouchableOpacity>
  <TouchableOpacity style={styles.opayGridBtn} onPress={() => router.push({ pathname: '/inventory', params: { filter: 'expired', open: 'expiry' } } as any)}>
    <View style={[styles.opayGridIcon, { backgroundColor: '#EF4444' }]}><Ionicons name="alert-circle-outline" size={22} color="#fff" /></View>
    <Text style={styles.opayGridText}>Expiry</Text>
  </TouchableOpacity>
  <TouchableOpacity style={styles.opayGridBtn} onPress={() => router.push({ pathname: '/inventory', params: { filter: 'all', open: 'activity' } } as any)}>
    <View style={[styles.opayGridIcon, { backgroundColor: '#A78BFA' }]}><Ionicons name="time-outline" size={22} color="#000" /></View>
    <Text style={styles.opayGridText}>Activity</Text>
  </TouchableOpacity>
  <TouchableOpacity style={styles.opayGridBtn} onPress={() => router.push('/company-settings' as any)}>
    <View style={[styles.opayGridIcon, { backgroundColor: '#F59E0B' }]}><Ionicons name="business-outline" size={22} color="#000" /></View>
    <Text style={styles.opayGridText}>Company</Text>
  </TouchableOpacity>
  <TouchableOpacity style={styles.opayGridBtn} onPress={() => router.push('/make-list' as any)}>
    <View style={[styles.opayGridIcon, { backgroundColor: '#14B8A6' }]}><Ionicons name="list-outline" size={22} color="#fff" /></View>
    <Text style={styles.opayGridText}>Make a List</Text>
  </TouchableOpacity>
  <TouchableOpacity style={styles.opayGridBtn} onPress={() => router.push('/documents' as any)}>
    <View style={[styles.opayGridIcon, { backgroundColor: '#10B981' }]}><Ionicons name="receipt-outline" size={22} color="#fff" /></View>
    <Text style={styles.opayGridText}>Invoices</Text>
  </TouchableOpacity>
  <TouchableOpacity style={styles.opayGridBtn} onPress={() => router.push('/marketplace' as any)}>
    <View style={[styles.opayGridIcon, { backgroundColor: '#E91E63' }]}><Ionicons name="storefront-outline" size={22} color="#fff" /></View>
    <Text style={styles.opayGridText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>Marketplace</Text>
  </TouchableOpacity>
</View>
          <Text style={styles.sectionTitle}>OVERVIEW</Text>
          <TouchableOpacity onPress={() => router.push({ pathname: '/inventory', params: { filter: 'all' } } as any)} activeOpacity={0.7}>
            <View style={styles.card}>
              <View style={styles.cardHeader}><Text style={styles.cardLabel}>TOTAL PRODUCTS</Text><View style={styles.cardIconWrap}><Ionicons name="cube-outline" size={20} color="#FDF6E9" /></View></View>
              <Text style={styles.cardNumber}>{stats.totalProducts}</Text>
              <Text style={styles.cardCaption}>Active items registered in catalog - Tap to view</Text>
            </View>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => router.push({ pathname: '/inventory', params: { filter: 'lowstock' } } as any)} activeOpacity={0.7}>
            <View style={styles.card}>
              <View style={styles.cardHeader}><Text style={styles.cardLabel}>LOW STOCK ALERTS</Text><View style={styles.cardIconWrap}><Ionicons name="warning-outline" size={20} color="#F59E0B" /></View></View>
              <Text style={[styles.cardNumber, { color: stats.lowStockAlerts > 0 ? '#F59E0B' : '#FDF6E9' }]}>{stats.lowStockAlerts}</Text>
              <Text style={styles.cardCaption}>{stats.lowStockAlerts > 0 ? 'Items below minimum safety threshold - Tap to see' : 'All stock levels healthy'}</Text>
            </View>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => router.push({ pathname: '/inventory', params: { filter: 'expired' } } as any)} activeOpacity={0.7}>
            <View style={styles.card}>
              <View style={styles.cardHeader}><Text style={styles.cardLabel}>EXPIRED ITEMS</Text><View style={styles.cardIconWrap}><Ionicons name="close-circle-outline" size={20} color="#EF4444" /></View></View>
              <Text style={[styles.cardNumber, { color: stats.expiredCount > 0 ? '#EF4444' : '#FDF6E9' }]}>{stats.expiredCount}</Text>
              <Text style={styles.cardCaption}>{stats.expiredCount > 0 ? 'Remove from shelf now - Tap to see' : 'No expired items'}</Text>
            </View>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => router.push({ pathname: '/inventory', params: { filter: 'expiring' } } as any)} activeOpacity={0.7}>
            <View style={styles.card}>
              <View style={styles.cardHeader}><Text style={styles.cardLabel}>EXPIRING IN 3 MONTHS</Text><View style={styles.cardIconWrap}><Ionicons name="time-outline" size={20} color="#F97316" /></View></View>
              <Text style={[styles.cardNumber, { color: stats.expiring3MonthsCount > 0 ? '#F97316' : '#FDF6E9' }]}>{stats.expiring3MonthsCount}</Text>
              <Text style={styles.cardCaption}>{stats.expiring3MonthsCount > 0 ? 'Sell these first - Tap to see' : 'No items expiring soon'}</Text>
            </View>
          </TouchableOpacity>

          <Text style={[styles.sectionTitle, { marginTop: 10 }]}>RECENT ALERTS</Text>
          {alerts.length === 0 ? (
            <View style={styles.card}><Text style={styles.cardCaption}>No alerts right now. Your store is healthy.</Text></View>
          ) : alerts.slice(0, 3).map((a) => (
            <TouchableOpacity key={a.id} onPress={() => setHomeTab('alerts')} style={styles.recentAlert}>
              <View style={[styles.alertIconWrap, { backgroundColor: getAlertColor(a.type) + '22' }]}><Ionicons name={getAlertIcon(a.type)} size={16} color={getAlertColor(a.type)} /></View>
              <Text style={styles.recentAlertText} numberOfLines={2}>{a.message}</Text>
              <Ionicons name="chevron-forward-outline" size={16} color="#8AA99B" />
            </TouchableOpacity>
          ))}
        </ScrollView>
      )}

      <Modal visible={showSnooze} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <Text style={styles.modalTitle}>Snooze Alert?</Text>
            <Text style={styles.modalMsg}>{selectedAlert?.message}</Text>
            <TouchableOpacity style={[styles.snoozeBtn, { backgroundColor: '#EF4444' }]} onPress={() => handleSnooze('DISMISS', '24 hours')}>
              <Text style={styles.snoozeText}>Hide for 24 hours</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.snoozeBtn} onPress={() => handleSnooze('30MIN', '30 mins')}>
              <Text style={styles.snoozeText}>Remind in 30 mins</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.snoozeBtn} onPress={() => handleSnooze('2HRS', '2 hours')}>
              <Text style={styles.snoozeText}>Remind in 2 hours</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.snoozeBtn} onPress={() => handleSnooze('3HRS', '3 hours')}>
              <Text style={styles.snoozeText}>Remind in 3 hours</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.snoozeBtn} onPress={() => handleSnooze('4HRS', '4 hours')}>
              <Text style={styles.snoozeText}>Remind in 4 hours</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.snoozeBtn} onPress={() => handleSnooze('24HRS', '24 hours')}>
              <Text style={styles.snoozeText}>Remind in 24 hours</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setShowSnooze(false)}>
              <Text style={{ color: '#8AA99B', textAlign: 'center', marginTop: 10 }}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F241D' },
  loadingContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#0F241D' },
  loadingText: { color: '#8AA99B', marginTop: 12, fontSize: 14 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, paddingTop: 14, paddingBottom: 16, backgroundColor: '#0B3B2E' },
  orgTitle: { color: '#FDF6E9', fontSize: 20, fontWeight: '800' },
  roleSubtitle: { color: '#8AA99B', fontSize: 12, marginTop: 2 },
  refreshBadge: { backgroundColor: '#1E3A30', paddingVertical: 8, paddingHorizontal: 12, borderRadius: 20, flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: '#2A4A3E' },
  refreshBadgeText: { color: '#FDF6E9', fontSize: 12, fontWeight: '700' },
  tabToggle: { flexDirection: 'row', gap: 8, paddingHorizontal: 20, paddingTop: 12, paddingBottom: 4, backgroundColor: '#0B3B2E' },
  tabToggleBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 10, borderRadius: 20, backgroundColor: '#1E3A30', borderWidth: 1, borderColor: '#2A4A3E' },
  tabToggleBtnActive: { backgroundColor: '#FDF6E9', borderColor: '#FDF6E9' },
  tabToggleText: { color: '#8AA99B', fontSize: 13, fontWeight: '800' },
  tabToggleTextActive: { color: '#0B3B2E' },
  scrollContent: { padding: 20, paddingBottom: 40 },
  sectionRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 12 },
  sectionTitle: { color: '#8AA99B', fontSize: 12, fontWeight: '700', letterSpacing: 0.5, textTransform: 'uppercase', marginBottom: 12 },
  card: { borderRadius: 16, padding: 20, marginBottom: 14, backgroundColor: '#1E3A30', borderWidth: 1, borderColor: '#2A4A3E' },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  cardLabel: { color: '#8AA99B', fontSize: 11, fontWeight: '700', letterSpacing: 0.5 },
  cardIconWrap: { width: 36, height: 36, borderRadius: 18, backgroundColor: '#0B3B2E', alignItems: 'center', justifyContent: 'center' },
  cardNumber: { color: '#FDF6E9', fontSize: 36, fontWeight: '800', marginBottom: 4 },
  cardCaption: { color: '#8AA99B', fontSize: 12, lineHeight: 17 },
  actionRow: { flexDirection: 'row', gap: 12 },
  actionBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 14, borderRadius: 12, gap: 8 },
  actionPrimary: { backgroundColor: '#FDF6E9' },
  actionSecondary: { backgroundColor: '#1E3A30', borderWidth: 1, borderColor: '#2A4A3E' },
  actionText: { color: '#FDF6E9', fontSize: 15, fontWeight: '700' },
  alertCard: { backgroundColor: '#1E3A30', borderWidth: 1, borderColor: '#2A4A3E', borderLeftWidth: 4, borderRadius: 16, padding: 16, marginBottom: 12 },
  alertIconWrap: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  alertBadge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  alertBadgeText: { color: '#FFF', fontSize: 10, fontWeight: '700' },
  alertMessage: { color: '#FDF6E9', fontSize: 14, fontWeight: '600', marginVertical: 10, lineHeight: 20 },
  alertActions: { flexDirection: 'row', gap: 6 },
  smallBtn: { backgroundColor: '#0B3B2E', paddingVertical: 9, paddingHorizontal: 4, borderRadius: 8, flex: 1, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 3, borderWidth: 1, borderColor: '#2A4A3E' },
  smallBtnText: { color: '#FFF', fontSize: 11, fontWeight: '600', textAlign: 'center' },
  resetHiddenBtn: { backgroundColor: '#1E3A30', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, borderWidth: 1, borderColor: '#2A4A3E' },
  resetHiddenText: { color: '#F59E0B', fontSize: 11, fontWeight: '700' },
  
  emptyAlerts: { alignItems: 'center', marginTop: 60, paddingHorizontal: 20 },
  emptyAlertsTitle: { color: '#FDF6E9', fontSize: 18, fontWeight: '800', marginTop: 12 },
  emptyAlertsSub: { color: '#8AA99B', fontSize: 13, marginTop: 6, textAlign: 'center', lineHeight: 18 },
  emptyAlertsBtn: { backgroundColor: '#FDF6E9', paddingHorizontal: 18, paddingVertical: 12, borderRadius: 10, marginTop: 16 },
  emptyAlertsBtnText: { color: '#0B3B2E', fontWeight: '800', fontSize: 14 },
  opayGreeting: { marginBottom: 14 },
  opayHello: { color: '#FDF6E9', fontSize: 22, fontWeight: '800' },
  opaySub: { color: '#8AA99B', fontSize: 13, marginTop: 4 },
  opayBalanceCard: { backgroundColor: '#0B3B2E', borderWidth: 1, borderColor: '#2A4A3E', borderRadius: 18, padding: 18, marginBottom: 18 },
  opayBalanceLabel: { color: '#8AA99B', fontSize: 11, fontWeight: '800', letterSpacing: 0.5 },
  opayBalanceValue: { color: '#FDF6E9', fontSize: 32, fontWeight: '800', marginTop: 6 },
  opayBalanceSub: { color: '#8AA99B', fontSize: 12, marginTop: 4 },
  opayBalanceRow: { flexDirection: 'row', alignItems: 'center', marginTop: 16, backgroundColor: '#1E3A30', borderRadius: 12, paddingVertical: 12 },
  opayMiniStat: { flex: 1, alignItems: 'center' },
  opayMiniValue: { color: '#FDF6E9', fontSize: 18, fontWeight: '800' },
  opayMiniLabel: { color: '#8AA99B', fontSize: 11, marginTop: 2 },
  opayDivider: { width: 1, height: 28, backgroundColor: '#2A4A3E' },
  opayGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginBottom: 18 },
  opayGridBtn: { width: '22%', alignItems: 'center', gap: 6 },
  opayGridIcon: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center' },
  opayGridText: { color: '#FDF6E9', fontSize: 11, fontWeight: '700', textAlign: 'center' },
  recentAlert: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#1E3A30', borderWidth: 1, borderColor: '#2A4A3E', borderRadius: 12, padding: 12, marginBottom: 8 },
  recentAlertText: { flex: 1, color: '#FDF6E9', fontSize: 13, lineHeight: 18 },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'flex-end' },
  modalBox: { backgroundColor: '#0B3B2E', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 30 },
  modalTitle: { color: '#FFF', fontSize: 18, fontWeight: '800', marginBottom: 8 },
  modalMsg: { color: '#8AA99B', fontSize: 13, marginBottom: 16, lineHeight: 19 },
  snoozeBtn: { backgroundColor: '#1E3A30', paddingVertical: 13, borderRadius: 10, marginBottom: 8, alignItems: 'center' },
  snoozeText: { color: '#FFF', fontSize: 14, fontWeight: '600' },
  historyBar: { flexDirection: 'row', gap: 8, marginBottom: 14 },
  historyBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#FDF6E9', paddingVertical: 10, paddingHorizontal: 12, borderRadius: 10 },
  historyBtnText: { color: '#0B3B2E', fontSize: 13, fontWeight: '800' },
  notifSettingsBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, backgroundColor: '#1E3A30', borderWidth: 1, borderColor: '#2A4A3E', paddingVertical: 10, paddingHorizontal: 14, borderRadius: 10 },
  notifSettingsBtnText: { color: '#FDF6E9', fontSize: 12, fontWeight: '700' },
});