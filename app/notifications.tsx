import React, { useState, useCallback, useEffect } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  FlatList,
  RefreshControl,
  ActivityIndicator,
  ScrollView,
  Alert,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useRouter, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import {
  getAuthSession,
  getNotifications,
  markNotificationRead,
  BackendNotificationItem,
  parseNotificationRoute,
} from '../services/inventoryService';

type HistoryFilter = 'ALL' | 'UNREAD' | 'LOW_STOCK' | 'EXPIRED' | 'EXPIRING' | 'RESOLVED';

function formatTimestamp(iso?: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getTypeColor(type: string): string {
  if (type === 'EXPIRED') return '#EF4444';
  if (type === 'LOW_STOCK') return '#F59E0B';
  if (String(type).startsWith('EXPIRING_')) return '#F97316';
  return '#10B981';
}

function getStatusStyle(status: string): { bg: string; text: string } {
  const s = String(status || '').toUpperCase();
  if (s === 'SENT') return { bg: '#064E3B', text: '#34D399' };
  if (s === 'FAILED') return { bg: '#7F1D1D', text: '#FCA5A5' };
  if (s === 'RESOLVED') return { bg: '#1E293B', text: '#94A3B8' };
  return { bg: '#78350F', text: '#FBBF24' };
}

export default function NotificationsScreen() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [orgId, setOrgId] = useState('');
  const [items, setItems] = useState<BackendNotificationItem[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [filter, setFilter] = useState<HistoryFilter>('ALL');
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadNotifications = useCallback(async () => {
    try {
      setErrorMsg(null);
      const { user } = await getAuthSession();
      if (!user) {
        router.replace('/phone-login');
        return;
      }
      setOrgId(user.org_id || '');
      const res = await getNotifications(user.org_id);
      if (!res.success) {
        setErrorMsg(res.error || 'Could not load notifications.');
      } else {
        setItems(res.notifications);
      }
    } catch (e: any) {
      setErrorMsg(e?.message || 'Could not load notifications.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [router]);

  useEffect(() => {
    loadNotifications();
  }, [loadNotifications]);

  useFocusEffect(
    useCallback(() => {
      loadNotifications();
    }, [loadNotifications])
  );

  const handleMarkRead = async (item: BackendNotificationItem) => {
    if (!orgId || item.read) return;
    setBusyId(item.id);
    const res = await markNotificationRead(orgId, { notificationId: item.id });
    setBusyId(null);
    if (!res.success) {
      Alert.alert('Error', res.error || 'Could not mark notification as read.');
      return;
    }
    setItems((prev) =>
      prev.map((n) => (n.id === item.id ? { ...n, read: true, read_at: new Date().toISOString() } : n))
    );
  };

  const handleMarkAllRead = async () => {
    if (!orgId) return;
    setBusyId('ALL');
    const res = await markNotificationRead(orgId, { markAll: true });
    setBusyId(null);
    if (!res.success) {
      Alert.alert('Error', res.error || 'Could not mark all as read.');
      return;
    }
    const now = new Date().toISOString();
    setItems((prev) => prev.map((n) => ({ ...n, read: true, read_at: n.read_at || now })));
  };

  const handleOpenProduct = (item: BackendNotificationItem) => {
    let filterKey = 'all';
    if (item.type === 'LOW_STOCK') filterKey = 'lowstock';
    else if (item.type === 'EXPIRED') filterKey = 'expired';
    else if (item.type === 'EXPIRING_7D' || item.type === 'EXPIRING_1D') filterKey = 'expiring7';
    else if (item.type === 'EXPIRING_30D') filterKey = 'expiring30';
    else if (item.type === 'EXPIRING_90D') filterKey = 'expiring90';
    const target = parseNotificationRoute({ filter: filterKey });
    router.push({ pathname: target.pathname as any, params: target.params });
  };

  const filteredItems = items.filter((n) => {
    if (filter === 'UNREAD') return !n.read;
    if (filter === 'LOW_STOCK') return n.type === 'LOW_STOCK';
    if (filter === 'EXPIRED') return n.type === 'EXPIRED';
    if (filter === 'EXPIRING') return String(n.type || '').startsWith('EXPIRING_');
    if (filter === 'RESOLVED') return n.status === 'RESOLVED';
    return true;
  });

  const unreadCount = items.filter((n) => !n.read).length;

  const chips: { key: HistoryFilter; label: string }[] = [
    { key: 'ALL', label: `All (${items.length})` },
    { key: 'UNREAD', label: `Unread (${unreadCount})` },
    { key: 'LOW_STOCK', label: 'Low Stock' },
    { key: 'EXPIRED', label: 'Expired' },
    { key: 'EXPIRING', label: 'Expiring' },
    { key: 'RESOLVED', label: 'Resolved' },
  ];

  const renderItem = ({ item }: { item: BackendNotificationItem }) => {
    const typeColor = getTypeColor(item.type);
    const stStyle = getStatusStyle(item.status);
    return (
      <View style={[styles.card, { borderLeftColor: typeColor }, !item.read && styles.unreadCard]}>
        <View style={styles.cardHeader}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 }}>
            {!item.read ? <View style={styles.unreadDot} /> : null}
            <Text style={styles.productName} numberOfLines={1}>
              {item.product_name || item.sku}
            </Text>
          </View>
          <View style={[styles.badge, { backgroundColor: typeColor }]}>
            <Text style={styles.badgeText}>{String(item.type).replace(/_/g, ' ')}</Text>
          </View>
        </View>

        <Text style={styles.metaText}>
          SKU: {item.sku} • Branch: {item.branch || 'Main Warehouse'}
        </Text>
        <Text style={styles.detailText}>
          {item.type === 'LOW_STOCK'
            ? `Stock: ${item.qty} units (threshold ${item.threshold})`
            : `Expiry: ${item.expiry_date || 'N/A'} • Stock: ${item.qty} units`}
        </Text>

        <View style={styles.statusRow}>
          <View style={[styles.statusPill, { backgroundColor: stStyle.bg }]}>
            <Text style={[styles.statusText, { color: stStyle.text }]}>{item.status}</Text>
          </View>
          <Text style={styles.timeText}>{formatTimestamp(item.created_at)}</Text>
        </View>

        {item.resolved_at ? (
          <Text style={styles.resolvedText}>Resolved: {formatTimestamp(item.resolved_at)}</Text>
        ) : null}

        <View style={styles.actionRow}>
          {!item.read ? (
            <TouchableOpacity
              onPress={() => handleMarkRead(item)}
              disabled={busyId === item.id}
              style={styles.actionBtn}
            >
              <Ionicons name="checkmark-done-outline" size={14} color="#FDF6E9" />
              <Text style={styles.actionBtnText}>
                {busyId === item.id ? 'Saving...' : 'Mark as Read'}
              </Text>
            </TouchableOpacity>
          ) : (
            <View style={[styles.actionBtn, { opacity: 0.6 }]}>
              <Ionicons name="checkmark-circle-outline" size={14} color="#8AA99B" />
              <Text style={[styles.actionBtnText, { color: '#8AA99B' }]}>Read</Text>
            </View>
          )}
          <TouchableOpacity
            onPress={() => handleOpenProduct(item)}
            style={[styles.actionBtn, { backgroundColor: '#F59E0B', borderColor: '#F59E0B' }]}
          >
            <Ionicons name="open-outline" size={14} color="#0B3B2E" />
            <Text style={[styles.actionBtnText, { color: '#0B3B2E' }]}>View Stock</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  };

  return (
    <View style={styles.container}>
      <StatusBar style="light" />
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.iconBtn}>
          <Ionicons name="arrow-back" size={20} color="#FDF6E9" />
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={styles.headerTitle}>Notification History</Text>
          <Text style={styles.headerSub}>Automated stock & expiry alerts</Text>
        </View>
        <TouchableOpacity
          onPress={() => router.push('/notification-settings' as any)}
          style={styles.iconBtn}
        >
          <Ionicons name="settings-outline" size={20} color="#FDF6E9" />
        </TouchableOpacity>
      </View>

      <View style={styles.toolbar}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
          {chips.map((c) => {
            const active = filter === c.key;
            return (
              <TouchableOpacity
                key={c.key}
                onPress={() => setFilter(c.key)}
                style={[styles.chip, active && styles.chipActive]}
              >
                <Text style={[styles.chipText, active && styles.chipTextActive]}>{c.label}</Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
        {unreadCount > 0 ? (
          <TouchableOpacity
            onPress={handleMarkAllRead}
            disabled={busyId === 'ALL'}
            style={styles.markAllBtn}
          >
            <Text style={styles.markAllText}>
              {busyId === 'ALL' ? 'Updating...' : `Mark all ${unreadCount} read`}
            </Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {errorMsg ? (
        <View style={styles.errorBox}>
          <Ionicons name="alert-circle-outline" size={16} color="#FCA5A5" />
          <Text style={styles.errorText}>{errorMsg}</Text>
        </View>
      ) : null}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color="#FDF6E9" />
          <Text style={styles.emptySub}>Loading notifications...</Text>
        </View>
      ) : (
        <FlatList
          data={filteredItems}
          keyExtractor={(it) => it.id}
          renderItem={renderItem}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                loadNotifications();
              }}
              tintColor="#FDF6E9"
            />
          }
          ListEmptyComponent={
            <View style={styles.center}>
              <Ionicons name="notifications-off-outline" size={44} color="#8AA99B" />
              <Text style={styles.emptyTitle}>No notifications found</Text>
              <Text style={styles.emptySub}>
                Automated notifications created by daily checks will appear here.
              </Text>
            </View>
          }
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F241D' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#0B3B2E',
    paddingHorizontal: 16,
    paddingTop: 48,
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#2A4A3E',
  },
  iconBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#1E3A30',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#2A4A3E',
  },
  headerTitle: { color: '#FDF6E9', fontSize: 18, fontWeight: '800' },
  headerSub: { color: '#8AA99B', fontSize: 12, marginTop: 2 },
  toolbar: { paddingVertical: 10, backgroundColor: '#0B3B2E' },
  chipsRow: { paddingHorizontal: 16, gap: 8 },
  chip: {
    backgroundColor: '#1E3A30',
    borderWidth: 1,
    borderColor: '#2A4A3E',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 18,
  },
  chipActive: { backgroundColor: '#F59E0B', borderColor: '#F59E0B' },
  chipText: { color: '#8AA99B', fontSize: 12, fontWeight: '700' },
  chipTextActive: { color: '#0B3B2E' },
  markAllBtn: { alignSelf: 'flex-end', marginTop: 8, marginRight: 16 },
  markAllText: { color: '#F59E0B', fontSize: 12, fontWeight: '700' },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#7F1D1D',
    margin: 16,
    padding: 12,
    borderRadius: 10,
  },
  errorText: { color: '#FCA5A5', fontSize: 12, flex: 1 },
  listContent: { padding: 16, paddingBottom: 40 },
  card: {
    backgroundColor: '#1E3A30',
    borderRadius: 14,
    padding: 14,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#2A4A3E',
    borderLeftWidth: 4,
  },
  unreadCard: { borderColor: '#F59E0B' },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  unreadDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#F59E0B' },
  productName: { color: '#FDF6E9', fontSize: 15, fontWeight: '800', flexShrink: 1 },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  badgeText: { color: '#FFF', fontSize: 10, fontWeight: '800' },
  metaText: { color: '#8AA99B', fontSize: 12, marginTop: 6 },
  detailText: { color: '#FDF6E9', fontSize: 13, fontWeight: '600', marginTop: 4 },
  statusRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10 },
  statusPill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  statusText: { fontSize: 10, fontWeight: '800' },
  timeText: { color: '#8AA99B', fontSize: 11 },
  resolvedText: { color: '#94A3B8', fontSize: 11, marginTop: 4 },
  actionRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
  actionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#0B3B2E',
    borderWidth: 1,
    borderColor: '#2A4A3E',
    paddingVertical: 9,
    borderRadius: 8,
  },
  actionBtnText: { color: '#FDF6E9', fontSize: 12, fontWeight: '700' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, marginTop: 40 },
  emptyTitle: { color: '#FDF6E9', fontSize: 17, fontWeight: '800', marginTop: 12 },
  emptySub: { color: '#8AA99B', fontSize: 13, marginTop: 6, textAlign: 'center' },
});
