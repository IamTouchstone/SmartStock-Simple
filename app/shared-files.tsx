import React, { useState, useCallback, useEffect } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  FlatList,
  RefreshControl,
  ActivityIndicator,
  Alert,
  Modal,
  Image,
  Linking,
  Platform,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useRouter, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { WebView } from 'react-native-webview';
import {
  getAuthSession,
  getSharedFiles,
  revokeFileShare,
  markFileShareViewed,
  FileShareItem,
} from '../services/inventoryService';
import { respondToShare, getCleanShareTitle } from '../services/scanService';
import ShareDocumentModal from '../components/ShareDocumentModal';

function formatDate(iso?: string): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function formatBytes(bytes?: number): string {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

export default function SharedFilesScreen() {
  const router = useRouter();
  const [tab, setTab] = useState<'received' | 'sent'>('received');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [orgId, setOrgId] = useState('');
  const [received, setReceived] = useState<FileShareItem[]>([]);
  const [sent, setSent] = useState<FileShareItem[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showShareModal, setShowShareModal] = useState(false);

  const [viewerItem, setViewerItem] = useState<FileShareItem | null>(null);
  const [viewerUrl, setViewerUrl] = useState<string | null>(null);
  const [viewerBusy, setViewerBusy] = useState(false);

  const loadFiles = useCallback(async () => {
    try {
      setErrorMsg(null);
      const { user } = await getAuthSession();
      if (!user) {
        router.replace('/phone-login');
        return;
      }
      setOrgId(user.org_id || '');
      const res = await getSharedFiles(user.org_id);
      if (!res.success) {
        setErrorMsg(res.error || 'Could not load shared files.');
      } else {
        setReceived(res.received);
        setSent(res.sent);
      }
    } catch (e: any) {
      setErrorMsg(e?.message || 'Could not load shared files.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [router]);

  useEffect(() => {
    loadFiles();
  }, [loadFiles]);

  useFocusEffect(
    useCallback(() => {
      loadFiles();
    }, [loadFiles])
  );

  const handleView = async (item: FileShareItem) => {
    if (!orgId) return;
    setViewerBusy(true);
    const res = await markFileShareViewed(orgId, item.id, 'VIEWED', true);
    setViewerBusy(false);
    if (!res.success || !res.signedUrl) {
      Alert.alert('Cannot Open File', res.error || 'Signed URL unavailable.');
      return;
    }
    setViewerItem(item);
    setViewerUrl(res.signedUrl);
    setReceived((prev) => prev.map((x) => (x.id === item.id ? { ...x, status: res.status || 'Viewed' } : x)));
  };

  const handleDownload = async (item: FileShareItem) => {
    if (!orgId) return;
    const res = await markFileShareViewed(orgId, item.id, 'DOWNLOADED', true);
    if (!res.success || !res.signedUrl) {
      Alert.alert('Download Failed', res.error || 'Signed URL unavailable.');
      return;
    }
    setReceived((prev) => prev.map((x) => (x.id === item.id ? { ...x, status: 'Downloaded' } : x)));
    await Linking.openURL(res.signedUrl);
  };

  const handleMarkViewed = async (item: FileShareItem) => {
    if (!orgId) return;
    const res = await markFileShareViewed(orgId, item.id, 'VIEWED', false);
    if (!res.success) {
      Alert.alert('Error', res.error || 'Could not update status.');
      return;
    }
    setReceived((prev) => prev.map((x) => (x.id === item.id ? { ...x, status: res.status || 'Viewed' } : x)));
  };

  const handleRespond = async (item: FileShareItem, action: 'Accepted' | 'Declined') => {
    if (!orgId) return;
    const res = await respondToShare(orgId, item.id, action);
    if (!res.success) {
      Alert.alert('Error', res.error || `Could not ${action.toLowerCase()} item.`);
      return;
    }
    setReceived((prev) => prev.map((x) => (x.id === item.id ? { ...x, status: res.status || action } : x)));
  };

  const handleRevoke = async (item: FileShareItem) => {
    if (!orgId) return;
    Alert.alert('Revoke Share Link?', `Recipients will no longer be able to access ${item.file_name}.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Revoke',
        style: 'destructive',
        onPress: async () => {
          const res = await revokeFileShare(orgId, item.id);
          if (!res.success) {
            Alert.alert('Error', res.error || 'Could not revoke link.');
            return;
          }
          setSent((prev) => prev.map((x) => (x.id === item.id ? { ...x, revoked: true, status: 'Revoked' } : x)));
        },
      },
    ]);
  };

  const list = tab === 'received' ? received : sent;

  const renderItem = ({ item }: { item: FileShareItem }) => {
    const isRevoked = !!item.revoked || item.status === 'Revoked';
    const cleanTitle = getCleanShareTitle(item);
    const isLpoItem = String(item.doc_type || '').toLowerCase() === 'lpo' || !!item.order_id;
    const canRespond = isLpoItem && tab === 'received' && !isRevoked && item.status !== 'Accepted' && item.status !== 'Declined';
    const senderLabel = item.sender_org_name && !String(item.sender_org_name).startsWith('ORG-')
      ? item.sender_org_name
      : (item.sender_name || 'SmartStock User');
    const receiverLabel = item.recipient_name || 'SmartStock User';
    return (
      <View style={styles.card}>
        <View style={styles.cardTop}>
          <View style={{ flex: 1 }}>
            <Text style={styles.fileName} numberOfLines={1}>{cleanTitle}</Text>
            <Text style={styles.metaText}>
              {tab === 'received' ? `From: ${senderLabel}` : `To: ${receiverLabel}`}
            </Text>
          </View>
          <View style={[styles.badge, isRevoked && { backgroundColor: '#7F1D1D' }]}>
            <Text style={styles.badgeText}>
              {item.status === 'Viewed' ? '✓ Viewed' : item.status}
            </Text>
          </View>
        </View>

        <Text style={styles.subText}>
          {item.doc_type} • {formatBytes(item.file_size)} • {formatDate(item.created_at)}
          {item.amount ? ` • ${item.currency_symbol || '₦'}${Number(item.amount).toLocaleString('en-GB')}` : ''}
        </Text>
        {item.note ? <Text style={styles.noteText}>"{item.note}"</Text> : null}

        {tab === 'received' ? (
          <View style={styles.actionsRow}>
            <TouchableOpacity onPress={() => handleView(item)} style={styles.btnPrimary}>
              <Ionicons name="eye-outline" size={14} color="#0B3B2E" />
              <Text style={styles.btnPrimaryText}>View</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => handleDownload(item)} style={styles.btnSecondary}>
              <Ionicons name="download-outline" size={14} color="#FDF6E9" />
              <Text style={styles.btnSecondaryText}>Download</Text>
            </TouchableOpacity>
            {item.status === 'New' ? (
              <TouchableOpacity onPress={() => handleMarkViewed(item)} style={styles.btnSecondary}>
                <Text style={styles.btnSecondaryText}>Mark Viewed</Text>
              </TouchableOpacity>
            ) : null}
            {canRespond ? (
              <>
                <TouchableOpacity onPress={() => handleRespond(item, 'Accepted')} style={[styles.btnSecondary, { borderColor: '#10B981' }]}>
                  <Text style={[styles.btnSecondaryText, { color: '#34D399' }]}>Accept</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => handleRespond(item, 'Declined')} style={[styles.btnSecondary, { borderColor: '#EF4444' }]}>
                  <Text style={[styles.btnSecondaryText, { color: '#FCA5A5' }]}>Decline</Text>
                </TouchableOpacity>
              </>
            ) : null}
          </View>
        ) : (
          <View style={styles.actionsRow}>
            <Text style={styles.statsText}>
              Views: {item.view_count || 0} • Expires: {formatDate(item.expires_at)}
            </Text>
            {!isRevoked ? (
              <TouchableOpacity
                onPress={() => handleRevoke(item)}
                style={[styles.btnSecondary, { borderColor: '#EF4444' }]}
              >
                <Text style={[styles.btnSecondaryText, { color: '#FCA5A5' }]}>Revoke Link</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        )}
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
          <Text style={styles.headerTitle}>Shared Files</Text>
          <Text style={styles.headerSub}>Invoices, Receipts & LPO Documents</Text>
        </View>
        <TouchableOpacity onPress={() => setShowShareModal(true)} style={styles.shareHeaderBtn}>
          <Ionicons name="add" size={16} color="#0B3B2E" />
          <Text style={styles.shareHeaderBtnText}>Share</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.tabs}>
        <TouchableOpacity
          onPress={() => setTab('received')}
          style={[styles.tabBtn, tab === 'received' && styles.tabBtnActive]}
        >
          <Text style={[styles.tabText, tab === 'received' && styles.tabTextActive]}>
            Received ({received.length})
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => setTab('sent')}
          style={[styles.tabBtn, tab === 'sent' && styles.tabBtnActive]}
        >
          <Text style={[styles.tabText, tab === 'sent' && styles.tabTextActive]}>
            Sent ({sent.length})
          </Text>
        </TouchableOpacity>
      </View>

      {errorMsg ? (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{errorMsg}</Text>
        </View>
      ) : null}

      {loading || viewerBusy ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color="#FDF6E9" />
        </View>
      ) : (
        <FlatList
          data={list}
          keyExtractor={(it) => it.id}
          renderItem={renderItem}
          contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                loadFiles();
              }}
              tintColor="#FDF6E9"
            />
          }
          ListEmptyComponent={
            <View style={styles.center}>
              <Ionicons name="folder-open-outline" size={44} color="#8AA99B" />
              <Text style={styles.emptyTitle}>No {tab} files yet</Text>
              <Text style={styles.emptySub}>
                {tab === 'received'
                  ? 'Invoices and documents shared with you will appear here.'
                  : 'Tap Share above or from any Invoice/LPO to send a document.'}
              </Text>
            </View>
          }
        />
      )}

      <ShareDocumentModal
        visible={showShareModal}
        onClose={() => setShowShareModal(false)}
        onShared={() => loadFiles()}
        docType="Document"
      />

      <Modal visible={!!viewerUrl} animationType="slide" onRequestClose={() => { setViewerUrl(null); setViewerItem(null); }}>
        <View style={styles.viewerContainer}>
          <View style={styles.viewerHeader}>
            <TouchableOpacity onPress={() => { setViewerUrl(null); setViewerItem(null); }}>
              <Ionicons name="close" size={24} color="#FDF6E9" />
            </TouchableOpacity>
            <Text style={styles.viewerTitle} numberOfLines={1}>{viewerItem ? getCleanShareTitle(viewerItem) : 'Document'}</Text>
            <TouchableOpacity onPress={() => { if (viewerUrl) Linking.openURL(viewerUrl); }}>
              <Ionicons name="download-outline" size={22} color="#F59E0B" />
            </TouchableOpacity>
          </View>
          {viewerUrl && viewerItem?.file_type?.startsWith('image/') ? (
            <Image source={{ uri: viewerUrl }} style={{ flex: 1 }} resizeMode="contain" />
          ) : viewerUrl && Platform.OS === 'web' ? (
            <View style={styles.center}>
              <TouchableOpacity onPress={() => Linking.openURL(viewerUrl)} style={styles.btnPrimary}>
                <Text style={styles.btnPrimaryText}>Open PDF in Browser Tab</Text>
              </TouchableOpacity>
            </View>
          ) : viewerUrl ? (
            <WebView source={{ uri: viewerUrl }} style={{ flex: 1 }} />
          ) : null}
        </View>
      </Modal>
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
  shareHeaderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#FDF6E9',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 16,
  },
  shareHeaderBtnText: { color: '#0B3B2E', fontSize: 12, fontWeight: '800' },
  tabs: { flexDirection: 'row', gap: 8, padding: 12, backgroundColor: '#0B3B2E' },
  tabBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 18,
    alignItems: 'center',
    backgroundColor: '#1E3A30',
    borderWidth: 1,
    borderColor: '#2A4A3E',
  },
  tabBtnActive: { backgroundColor: '#FDF6E9', borderColor: '#FDF6E9' },
  tabText: { color: '#8AA99B', fontSize: 13, fontWeight: '800' },
  tabTextActive: { color: '#0B3B2E' },
  errorBox: { backgroundColor: '#7F1D1D', margin: 16, padding: 12, borderRadius: 10 },
  errorText: { color: '#FCA5A5', fontSize: 12 },
  card: {
    backgroundColor: '#1E3A30',
    borderRadius: 14,
    padding: 14,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#2A4A3E',
  },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  fileName: { color: '#FDF6E9', fontSize: 15, fontWeight: '800' },
  metaText: { color: '#8AA99B', fontSize: 12, marginTop: 2 },
  badge: { backgroundColor: '#0B3B2E', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8 },
  badgeText: { color: '#F59E0B', fontSize: 10, fontWeight: '800' },
  subText: { color: '#CBD5E1', fontSize: 12, marginTop: 8 },
  noteText: { color: '#FDF6E9', fontSize: 12, fontStyle: 'italic', marginTop: 6 },
  actionsRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12, flexWrap: 'wrap' },
  btnPrimary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#FDF6E9',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  btnPrimaryText: { color: '#0B3B2E', fontSize: 12, fontWeight: '800' },
  btnSecondary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#0B3B2E',
    borderWidth: 1,
    borderColor: '#2A4A3E',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  btnSecondaryText: { color: '#FDF6E9', fontSize: 12, fontWeight: '700' },
  statsText: { color: '#8AA99B', fontSize: 12, flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, marginTop: 40 },
  emptyTitle: { color: '#FDF6E9', fontSize: 17, fontWeight: '800', marginTop: 12 },
  emptySub: { color: '#8AA99B', fontSize: 13, marginTop: 6, textAlign: 'center' },
  viewerContainer: { flex: 1, backgroundColor: '#0F241D' },
  viewerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingTop: 48,
    paddingBottom: 14,
    paddingHorizontal: 16,
    backgroundColor: '#0B3B2E',
  },
  viewerTitle: { color: '#FDF6E9', fontSize: 15, fontWeight: '800', flex: 1 },
});
