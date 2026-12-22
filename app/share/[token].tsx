import React, { useState, useEffect, useCallback } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  Linking,
  Image,
  Platform,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { WebView } from 'react-native-webview';
import { getPublicShare, FileShareItem } from '../../services/inventoryService';
import { APP_DOWNLOAD_URL } from '../../constants/config';

export default function PublicShareViewerScreen() {
  const params = useLocalSearchParams<{ token?: string }>();
  const token = String(params.token || '').trim();

  const [loading, setLoading] = useState(true);
  const [share, setShare] = useState<FileShareItem | null>(null);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [appDownloadUrl, setAppDownloadUrl] = useState<string>(APP_DOWNLOAD_URL);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showInlinePreview, setShowInlinePreview] = useState(false);

  const loadShare = useCallback(async () => {
    if (!token) {
      setErrorMsg('Invalid or missing share token.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    const res = await getPublicShare(token);
    if (!res.success || !res.share) {
      setErrorMsg(res.error || 'Share link unavailable.');
      setShare(null);
      setDownloadUrl(null);
    } else {
      setShare(res.share);
      setDownloadUrl(res.downloadUrl || null);
      if (APP_DOWNLOAD_URL && res.appDownloadUrl) {
        setAppDownloadUrl(res.appDownloadUrl);
      } else {
        setAppDownloadUrl(APP_DOWNLOAD_URL);
      }
    }
    setLoading(false);
  }, [token]);

  useEffect(() => {
    loadShare();
  }, [loadShare]);

  if (loading) {
    return (
      <View style={[styles.container, styles.center]}>
        <StatusBar style="light" />
        <ActivityIndicator size="large" color="#FDF6E9" />
        <Text style={styles.loadingText}>Loading shared document...</Text>
      </View>
    );
  }

  if (errorMsg || !share) {
    return (
      <View style={[styles.container, styles.center]}>
        <StatusBar style="light" />
        <Ionicons name="alert-circle-outline" size={52} color="#EF4444" />
        <Text style={styles.errorTitle}>Document Unavailable</Text>
        <Text style={styles.errorSub}>{errorMsg || 'Link expired or revoked.'}</Text>
        <TouchableOpacity onPress={loadShare} style={styles.retryBtn}>
          <Text style={styles.retryBtnText}>Try Again</Text>
        </TouchableOpacity>
        {appDownloadUrl ? (
          <TouchableOpacity onPress={() => Linking.openURL(appDownloadUrl)} style={styles.appLinkBtn}>
            <Text style={styles.appLinkText}>Get SmartStock App</Text>
          </TouchableOpacity>
        ) : null}
      </View>
    );
  }

  const isImage = String(share.file_type || '').startsWith('image/');

  return (
    <View style={styles.container}>
      <StatusBar style="light" />
      <View style={styles.header}>
        <Text style={styles.headerBrand}>SmartStock</Text>
        <Text style={styles.headerSub}>Secure Document Share • No login required</Text>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.card}>
          <Text style={styles.docType}>{share.doc_type || 'DOCUMENT'}</Text>
          <Text style={styles.fileName}>{share.file_name}</Text>

          <View style={styles.row}>
            <Text style={styles.label}>From</Text>
            <Text style={styles.value}>{share.sender_org_name || share.sender_name}</Text>
          </View>
          {share.amount ? (
            <View style={styles.row}>
              <Text style={styles.label}>Amount</Text>
              <Text style={styles.value}>
                {share.currency_symbol || '₦'}
                {Number(share.amount).toLocaleString('en-GB')}
              </Text>
            </View>
          ) : null}
          {share.invoice_id ? (
            <View style={styles.row}>
              <Text style={styles.label}>Reference</Text>
              <Text style={styles.value}>{share.invoice_id}</Text>
            </View>
          ) : null}
          {share.note ? (
            <View style={styles.noteBox}>
              <Text style={styles.label}>Note</Text>
              <Text style={styles.noteText}>{share.note}</Text>
            </View>
          ) : null}
          <Text style={styles.expiryText}>
            Link expires: {new Date(share.expires_at).toLocaleDateString('en-GB')}
          </Text>
        </View>

        <View style={styles.actionsRow}>
          <TouchableOpacity
            onPress={() => {
              if (!downloadUrl) return;
              if (Platform.OS === 'web') {
                Linking.openURL(downloadUrl);
              } else {
                setShowInlinePreview((prev) => !prev);
              }
            }}
            style={styles.primaryBtn}
          >
            <Ionicons name="eye-outline" size={16} color="#0B3B2E" />
            <Text style={styles.primaryBtnText}>
              {showInlinePreview ? 'Hide Preview' : 'View File'}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => { if (downloadUrl) Linking.openURL(downloadUrl); }}
            style={styles.secondaryBtn}
          >
            <Ionicons name="download-outline" size={16} color="#FDF6E9" />
            <Text style={styles.secondaryBtnText}>Download</Text>
          </TouchableOpacity>
        </View>

        {showInlinePreview && downloadUrl ? (
          <View style={styles.previewBox}>
            {isImage ? (
              <Image source={{ uri: downloadUrl }} style={{ width: '100%', height: 420 }} resizeMode="contain" />
            ) : (
              <WebView source={{ uri: downloadUrl }} style={{ width: '100%', height: 480 }} />
            )}
          </View>
        ) : null}

        {appDownloadUrl ? (
          <View style={styles.promoCard}>
            <Text style={styles.promoTitle}>Track all your orders & invoices in one app</Text>
            <Text style={styles.promoSub}>Optional — no account needed to view or download this file.</Text>
            <TouchableOpacity
              onPress={() => Linking.openURL(appDownloadUrl)}
              style={styles.promoBtn}
            >
              <Text style={styles.promoBtnText}>Get SmartStock App</Text>
            </TouchableOpacity>
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F241D' },
  center: { alignItems: 'center', justifyContent: 'center', padding: 24 },
  loadingText: { color: '#8AA99B', marginTop: 12 },
  header: {
    backgroundColor: '#0B3B2E',
    paddingHorizontal: 20,
    paddingTop: 48,
    paddingBottom: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#2A4A3E',
  },
  headerBrand: { color: '#FDF6E9', fontSize: 20, fontWeight: '800' },
  headerSub: { color: '#8AA99B', fontSize: 12, marginTop: 2 },
  content: { padding: 16, paddingBottom: 48, maxWidth: 680, width: '100%', alignSelf: 'center' },
  card: {
    backgroundColor: '#1E3A30',
    borderRadius: 14,
    padding: 18,
    borderWidth: 1,
    borderColor: '#2A4A3E',
  },
  docType: { color: '#F59E0B', fontSize: 11, fontWeight: '800', letterSpacing: 0.6 },
  fileName: { color: '#FDF6E9', fontSize: 18, fontWeight: '800', marginTop: 4, marginBottom: 14 },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6, gap: 10 },
  label: { color: '#8AA99B', fontSize: 12, fontWeight: '700' },
  value: { color: '#FDF6E9', fontSize: 13, fontWeight: '700', textAlign: 'right', flexShrink: 1 },
  noteBox: {
    backgroundColor: '#0B3B2E',
    borderRadius: 10,
    padding: 12,
    marginTop: 10,
    borderWidth: 1,
    borderColor: '#2A4A3E',
  },
  noteText: { color: '#FDF6E9', fontSize: 13, marginTop: 4 },
  expiryText: { color: '#8AA99B', fontSize: 11, marginTop: 12 },
  actionsRow: { flexDirection: 'row', gap: 10, marginTop: 16 },
  primaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#FDF6E9',
    paddingVertical: 14,
    borderRadius: 12,
  },
  primaryBtnText: { color: '#0B3B2E', fontSize: 14, fontWeight: '800' },
  secondaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#1E3A30',
    borderWidth: 1,
    borderColor: '#2A4A3E',
    paddingVertical: 14,
    borderRadius: 12,
  },
  secondaryBtnText: { color: '#FDF6E9', fontSize: 14, fontWeight: '800' },
  previewBox: {
    marginTop: 16,
    backgroundColor: '#0B3B2E',
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#2A4A3E',
  },
  promoCard: {
    marginTop: 22,
    backgroundColor: '#0B3B2E',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#2A4A3E',
    alignItems: 'center',
  },
  promoTitle: { color: '#FDF6E9', fontSize: 14, fontWeight: '800', textAlign: 'center' },
  promoSub: { color: '#8AA99B', fontSize: 12, marginTop: 4, textAlign: 'center' },
  promoBtn: {
    marginTop: 12,
    backgroundColor: '#F59E0B',
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 20,
  },
  promoBtnText: { color: '#0B3B2E', fontSize: 13, fontWeight: '800' },
  errorTitle: { color: '#FDF6E9', fontSize: 19, fontWeight: '800', marginTop: 14 },
  errorSub: { color: '#8AA99B', fontSize: 13, marginTop: 6, textAlign: 'center', lineHeight: 19 },
  retryBtn: {
    backgroundColor: '#FDF6E9',
    paddingHorizontal: 22,
    paddingVertical: 12,
    borderRadius: 10,
    marginTop: 18,
  },
  retryBtnText: { color: '#0B3B2E', fontWeight: '800' },
  appLinkBtn: { marginTop: 16 },
  appLinkText: { color: '#F59E0B', fontWeight: '700', textDecorationLine: 'underline' },
});
