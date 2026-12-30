import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Alert,
  Modal,
  TextInput,
  ScrollView,
  Share,
  Linking,
  Platform,
  KeyboardAvoidingView,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { CameraView, useCameraPermissions } from 'expo-camera';
import QRCode from 'react-native-qrcode-svg';
import * as Clipboard from 'expo-clipboard';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import * as DocumentPicker from 'expo-document-picker';
import {
  getAuthSession,
  sendFileShare,
  cleanShareFileName,
} from '../services/inventoryService';
import { getLpos, Lpo } from '../services/lpoService';
import {
  getOrCreateSmartIdResult,
  resolveSmartId,
  parseSmartStockQr,
  isSmartStockAppDownloadQr,
  buildUserQrPayload,
  saveScannedContact,
  sendLpoViaScan,
  SmartIdInfo,
} from '../services/scanService';
import { APP_DOWNLOAD_URL, SMARTSTOCK_DOWNLOAD_INVITE } from '../constants/config';

type TopTab = 'scan' | 'myqr';
type SendStep = 'menu' | 'lpo_list' | 'lpo_confirm' | 'file_confirm';

export default function ScanScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<TopTab>('scan');
  const [permission, requestPermission] = useCameraPermissions();
  const [torch, setTorch] = useState(false);
  const scanLockRef = useRef(false);
  const qrRef = useRef<any>(null);

  const [myOrgId, setMyOrgId] = useState('');
  const [myUserName, setMyUserName] = useState('');
  const [mySmartInfo, setMySmartInfo] = useState<SmartIdInfo | null>(null);
  const [smartIdError, setSmartIdError] = useState<string | null>(null);
  const [loadingId, setLoadingId] = useState(true);
  const [copiedId, setCopiedId] = useState(false);

  const [manualId, setManualId] = useState('');
  const [resolving, setResolving] = useState(false);

  // Send Flow state
  const [receiver, setReceiver] = useState<SmartIdInfo | null>(null);
  const [sendStep, setSendStep] = useState<SendStep>('menu');
  const [lpos, setLpos] = useState<Lpo[]>([]);
  const [selectedLpo, setSelectedLpo] = useState<Lpo | null>(null);
  const [approvalName, setApprovalName] = useState('');
  const [sending, setSending] = useState(false);
  const [pickedFile, setPickedFile] = useState<{ uri: string; name: string; mimeType: string; size?: number } | null>(null);

  const loadIdentity = useCallback(async () => {
    setLoadingId(true);
    setSmartIdError(null);
    try {
      const { user } = await getAuthSession();
      if (!user) {
        router.replace('/phone-login');
        return;
      }
      const org = String(user.org_id || '').toUpperCase();
      setMyOrgId(org);
      setMyUserName(user.fullName || user.name || '');
      const res = await getOrCreateSmartIdResult(org);
      setMySmartInfo(res.info);
      if (!res.info && res.error) {
        setSmartIdError(res.error);
      }
    } finally {
      setLoadingId(false);
    }
  }, [router]);

  useEffect(() => {
    loadIdentity();
  }, [loadIdentity]);

  const handleCopySmartId = async () => {
    if (!mySmartInfo?.smart_id) return;
    await Clipboard.setStringAsync(mySmartInfo.smart_id);
    setCopiedId(true);
    setTimeout(() => setCopiedId(false), 1800);
  };

  const getShareMessage = () => {
    const sid = mySmartInfo?.smart_id || '';
    return `Scan my SmartStock QR to send me LPO, invoice or files. SmartStock ID: ${sid}. Download SmartStock on the LoveWorld App Store: ${APP_DOWNLOAD_URL}`;
  };

  const handleShareAppInvite = async () => {
    try {
      await Share.share({ message: SMARTSTOCK_DOWNLOAD_INVITE });
    } catch {}
  };

  const handleCopyDownloadUrl = async () => {
    await Clipboard.setStringAsync(APP_DOWNLOAD_URL);
    Alert.alert('Copied', 'Official SmartStock download link copied to clipboard.');
  };

  const handleShareQrText = async () => {
    if (!mySmartInfo?.smart_id) return;
    try {
      await Share.share({ message: getShareMessage() });
    } catch {}
  };

  const handleSaveQr = async () => {
    if (!mySmartInfo?.smart_id) return;
    if (qrRef.current && typeof qrRef.current.toDataURL === 'function' && Platform.OS !== 'web') {
      qrRef.current.toDataURL(async (dataUrl: string) => {
        try {
          const path = `${FileSystem.cacheDirectory}smartstock-qr-${mySmartInfo.smart_id}.png`;
          await FileSystem.writeAsStringAsync(path, dataUrl, { encoding: FileSystem.EncodingType.Base64 });
          if (await Sharing.isAvailableAsync()) {
            await Sharing.shareAsync(path, { mimeType: 'image/png', dialogTitle: 'Save SmartStock QR' });
            return;
          }
        } catch {}
        handleShareQrText();
      });
    } else {
      handleShareQrText();
    }
  };

  const handleResolvedReceiver = (info: SmartIdInfo) => {
    if (info.org_id === myOrgId) {
      Alert.alert('Own QR', 'This is your own QR', [
        { text: 'OK', onPress: () => { scanLockRef.current = false; } },
      ]);
      return;
    }
    setReceiver(info);
    setSendStep('menu');
    setSelectedLpo(null);
    setApprovalName('');
    setPickedFile(null);
  };

  const handleResolveSmartId = async (rawId: string) => {
    const clean = String(rawId || '').trim().toUpperCase();
    if (!clean) {
      Alert.alert('SmartStock ID', 'Enter a SmartStock ID (e.g. SS-ABC234).');
      return;
    }
    setResolving(true);
    try {
      const res = await resolveSmartId(clean);
      if (!res.success || !res.org_id || !res.smart_id) {
        Alert.alert('Not Found', res.error || 'Could not find that SmartStock ID.', [
          { text: 'OK', onPress: () => { scanLockRef.current = false; } },
        ]);
        return;
      }
      handleResolvedReceiver({
        org_id: res.org_id,
        companyName: res.companyName || res.org_id,
        smart_id: res.smart_id,
      });
    } finally {
      setResolving(false);
    }
  };

  const handleBarcodeScanned = async ({ data }: { data: string }) => {
    if (scanLockRef.current || receiver) return;
    scanLockRef.current = true;

    if (isSmartStockAppDownloadQr(data)) {
      Alert.alert(
        'SmartStock App Download QR',
        'This QR opens the official SmartStock page on the LoveWorld App Store.',
        [
          { text: 'Cancel', style: 'cancel', onPress: () => { scanLockRef.current = false; } },
          {
            text: 'Open Store Page',
            onPress: () => {
              Linking.openURL(APP_DOWNLOAD_URL).catch(() => {});
              scanLockRef.current = false;
            },
          },
        ]
      );
      return;
    }

    const payload = parseSmartStockQr(data);
    if (!payload) {
      Alert.alert('Invalid QR', 'This is not a SmartStock QR', [
        { text: 'OK', onPress: () => { scanLockRef.current = false; } },
      ]);
      return;
    }

    if (payload.type === 'smartstock_user') {
      await handleResolveSmartId(payload.smartId);
      return;
    }

    if (payload.type === 'smartstock_lpo' || payload.type === 'smartstock_file') {
      scanLockRef.current = false;
      router.push('/shared-files' as any);
    }
  };

  const closeSendModal = () => {
    setReceiver(null);
    setSendStep('menu');
    setSelectedLpo(null);
    setApprovalName('');
    setPickedFile(null);
    scanLockRef.current = false;
  };

  const openLpoList = async () => {
    const all = await getLpos(myOrgId);
    const shareable = all.filter((l) => l.status === 'Draft' || l.status === 'Sent');
    setLpos(shareable);
    setSendStep('lpo_list');
  };

  const handleConfirmSendLpo = async () => {
    if (!receiver || !selectedLpo) return;
    if (approvalName.trim().length < 2) {
      Alert.alert('Approval Required', 'Enter your name (at least 2 characters) to approve.');
      return;
    }
    setSending(true);
    try {
      const res = await sendLpoViaScan(selectedLpo, receiver, approvalName);
      if (!res.success) {
        Alert.alert('Send Failed', res.error || 'Could not send LPO.');
        return;
      }
      Alert.alert('LPO Sent', `LPO ${selectedLpo.lpoNumber} sent to ${receiver.companyName}.`);
      closeSendModal();
    } finally {
      setSending(false);
    }
  };

  const handlePickFileForReceiver = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: ['application/pdf', 'image/*'],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (res.canceled || !res.assets?.length) return;
      const asset = res.assets[0];
      const name = cleanShareFileName(asset.name || 'document.pdf');
      const mimeType = asset.mimeType || (name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg');
      setPickedFile({ uri: asset.uri, name, mimeType, size: asset.size });
      setSendStep('file_confirm');
    } catch (e: any) {
      Alert.alert('File Error', e?.message || 'Could not pick file.');
    }
  };

  const handleConfirmSendFile = async () => {
    if (!receiver || !pickedFile) return;
    setSending(true);
    try {
      const res = await sendFileShare({
        org_id: myOrgId,
        recipient_org_id: receiver.org_id,
        recipient_name: receiver.companyName,
        file_uri: pickedFile.uri,
        file_name: pickedFile.name,
        file_type: pickedFile.mimeType,
        file_size: pickedFile.size,
        doc_type: 'Document',
      });
      if (!res.success) {
        Alert.alert('Send Failed', res.error || 'Could not send file.');
        return;
      }
      Alert.alert('File Sent', `${pickedFile.name} sent to ${receiver.companyName}.`);
      closeSendModal();
    } finally {
      setSending(false);
    }
  };

  const handleAddContact = async (type: 'supplier' | 'customer') => {
    if (!receiver) return;
    const res = await saveScannedContact(myOrgId, {
      smart_id: receiver.smart_id,
      org_id: receiver.org_id,
      companyName: receiver.companyName,
      type,
    });
    if (!res.success) {
      Alert.alert('Error', res.error || 'Could not save contact.');
      return;
    }
    Alert.alert(
      res.duplicate ? 'Already Saved' : 'Saved',
      res.duplicate
        ? `${receiver.companyName} is already in your ${type}s.`
        : `${receiver.companyName} added as ${type}.`
    );
  };

  const qrPayload = mySmartInfo
    ? buildUserQrPayload(mySmartInfo.smart_id, mySmartInfo.companyName)
    : '';

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <StatusBar style="light" />
      <View style={[styles.header, { paddingTop: Math.max(insets.top, 14) + 8 }]}>
        <TouchableOpacity onPress={() => router.back()} style={styles.iconBtn}>
          <Ionicons name="arrow-back" size={20} color="#FDF6E9" />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>SmartStock Scan</Text>
        <View style={{ width: 38 }} />
      </View>

      <View style={styles.tabs}>
        <TouchableOpacity
          onPress={() => setTab('scan')}
          style={[styles.tabBtn, tab === 'scan' && styles.tabBtnActive]}
        >
          <Ionicons name="qr-code-outline" size={16} color={tab === 'scan' ? '#0B3B2E' : '#8AA99B'} />
          <Text style={[styles.tabText, tab === 'scan' && styles.tabTextActive]}>Scan</Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => setTab('myqr')}
          style={[styles.tabBtn, tab === 'myqr' && styles.tabBtnActive]}
        >
          <Ionicons name="person-circle-outline" size={16} color={tab === 'myqr' ? '#0B3B2E' : '#8AA99B'} />
          <Text style={[styles.tabText, tab === 'myqr' && styles.tabTextActive]}>My QR</Text>
        </TouchableOpacity>
      </View>

      {tab === 'scan' ? (
        <View style={{ flex: 1 }}>
          {!permission ? (
            <View style={styles.center}>
              <ActivityIndicator size="large" color="#FDF6E9" />
            </View>
          ) : !permission.granted ? (
            <View style={styles.center}>
              <Ionicons name="camera-outline" size={48} color="#F59E0B" />
              <Text style={styles.permTitle}>Camera Access Needed</Text>
              <Text style={styles.permSub}>
                Allow camera access to scan another business's SmartStock QR code and send LPOs or files.
              </Text>
              <TouchableOpacity onPress={requestPermission} style={styles.primaryBtn}>
                <Text style={styles.primaryBtnText}>Allow Camera</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => Linking.openSettings()} style={styles.secondaryBtn}>
                <Text style={styles.secondaryBtnText}>Open Settings</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.cameraWrap}>
              <CameraView
                style={StyleSheet.absoluteFill}
                facing="back"
                enableTorch={torch}
                barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                onBarcodeScanned={handleBarcodeScanned}
              />
              <View style={styles.overlay}>
                <View style={styles.scanFrame} />
                <Text style={styles.alignText}>Align QR code within frame</Text>
                <TouchableOpacity onPress={() => setTorch((t) => !t)} style={styles.torchBtn}>
                  <Ionicons name={torch ? 'flash' : 'flash-outline'} size={20} color="#FDF6E9" />
                  <Text style={styles.torchText}>{torch ? 'Flash On' : 'Flash Off'}</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          <View style={[styles.manualBox, { paddingBottom: Math.max(insets.bottom, 12) + 12 }]}>
            <Text style={styles.manualLabel}>OR ENTER SMARTSTOCK ID</Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TextInput
                value={manualId}
                onChangeText={setManualId}
                placeholder="Enter SmartStock ID (e.g. SS-ABC234)"
                placeholderTextColor="#8AA99B"
                autoCapitalize="characters"
                style={styles.manualInput}
              />
              <TouchableOpacity
                onPress={() => handleResolveSmartId(manualId)}
                disabled={resolving}
                style={styles.continueBtn}
              >
                {resolving ? (
                  <ActivityIndicator size="small" color="#0B3B2E" />
                ) : (
                  <Text style={styles.continueBtnText}>Continue</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.myQrContent}>
          {loadingId ? (
            <ActivityIndicator size="large" color="#FDF6E9" style={{ marginTop: 40 }} />
          ) : mySmartInfo ? (
            <View style={styles.qrCard}>
              <Text style={styles.companyName}>{mySmartInfo.companyName}</Text>
              {myUserName ? <Text style={styles.ownerName}>{myUserName}</Text> : null}

              <TouchableOpacity onPress={handleCopySmartId} style={styles.smartIdPill}>
                <Text style={styles.smartIdText}>{mySmartInfo.smart_id}</Text>
                <Ionicons name={copiedId ? 'checkmark' : 'copy-outline'} size={16} color="#0B3B2E" />
              </TouchableOpacity>

              <View style={styles.qrBox}>
                <QRCode
                  value={qrPayload}
                  size={220}
                  backgroundColor="#FFFFFF"
                  color="#0B3B2E"
                  logo={require('../assets/images/icon-72.png')}
                  logoSize={44}
                  logoBackgroundColor="#FFFFFF"
                  logoBorderRadius={8}
                  getRef={(c) => { qrRef.current = c; }}
                />
              </View>

              <View style={styles.qrActions}>
                <TouchableOpacity onPress={handleSaveQr} style={styles.primaryBtn}>
                  <Ionicons name="download-outline" size={16} color="#0B3B2E" />
                  <Text style={styles.primaryBtnText}>Save QR</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={handleShareQrText} style={styles.secondaryBtn}>
                  <Ionicons name="share-social-outline" size={16} color="#FDF6E9" />
                  <Text style={styles.secondaryBtnText}>Share QR</Text>
                </TouchableOpacity>
              </View>

              <Text style={styles.warningText}>Only share with suppliers/customers you trust.</Text>
            </View>
          ) : (
            <View style={styles.center}>
              <Text style={styles.permTitle}>Could not load SmartStock ID</Text>
              {smartIdError ? <Text style={styles.permSub}>{smartIdError}</Text> : null}
              <TouchableOpacity onPress={loadIdentity} style={styles.primaryBtn}>
                <Text style={styles.primaryBtnText}>Retry</Text>
              </TouchableOpacity>
            </View>
          )}

          {/* Separate Official SmartStock App Download QR (never replaces My QR) */}
          <View style={[styles.qrCard, { marginTop: 18 }]}>
            <Text style={styles.companyName}>SmartStock App Download QR</Text>
            <Text style={styles.ownerName}>LoveWorld App Store Official Link</Text>
            <View style={styles.qrBox}>
              <QRCode
                value={APP_DOWNLOAD_URL}
                size={180}
                backgroundColor="#FFFFFF"
                color="#0B3B2E"
                logo={require('../assets/images/icon-72.png')}
                logoSize={36}
                logoBackgroundColor="#FFFFFF"
                logoBorderRadius={8}
              />
            </View>
            <View style={styles.qrActions}>
              <TouchableOpacity onPress={handleShareAppInvite} style={styles.primaryBtn}>
                <Ionicons name="share-social-outline" size={16} color="#0B3B2E" />
                <Text style={styles.primaryBtnText}>Share Invite</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={handleCopyDownloadUrl} style={styles.secondaryBtn}>
                <Ionicons name="copy-outline" size={16} color="#FDF6E9" />
                <Text style={styles.secondaryBtnText}>Copy Link</Text>
              </TouchableOpacity>
            </View>
            <Text style={[styles.ownerName, { marginTop: 10, textAlign: 'center' }]}>{APP_DOWNLOAD_URL}</Text>
          </View>
        </ScrollView>
      )}

      <Modal visible={!!receiver} transparent animationType="slide" onRequestClose={closeSendModal}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalTitle}>{receiver?.companyName}</Text>
                <Text style={styles.modalSub}>{receiver?.smart_id}</Text>
              </View>
              <TouchableOpacity onPress={closeSendModal}>
                <Ionicons name="close" size={24} color="#FDF6E9" />
              </TouchableOpacity>
            </View>

            {sendStep === 'menu' ? (
              <ScrollView>
                <Text style={styles.promptText}>What do you want to send?</Text>
                <TouchableOpacity onPress={openLpoList} style={styles.optionBtn}>
                  <Ionicons name="document-text-outline" size={20} color="#38BDF8" />
                  <Text style={styles.optionText}>Send LPO</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={handlePickFileForReceiver} style={styles.optionBtn}>
                  <Ionicons name="folder-open-outline" size={20} color="#F59E0B" />
                  <Text style={styles.optionText}>Send File</Text>
                </TouchableOpacity>
                <View style={[styles.optionBtn, styles.optionDisabled]}>
                  <Ionicons name="receipt-outline" size={20} color="#8AA99B" />
                  <Text style={[styles.optionText, { color: '#8AA99B' }]}>Send Invoice/Receipt (Coming soon)</Text>
                </View>
                <View style={[styles.optionBtn, styles.optionDisabled]}>
                  <Ionicons name="cart-outline" size={20} color="#8AA99B" />
                  <Text style={[styles.optionText, { color: '#8AA99B' }]}>Send Market List (Coming soon)</Text>
                </View>
                <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
                  <TouchableOpacity onPress={() => handleAddContact('supplier')} style={[styles.secondaryBtn, { flex: 1 }]}>
                    <Text style={styles.secondaryBtnText}>Add as Supplier</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => handleAddContact('customer')} style={[styles.secondaryBtn, { flex: 1 }]}>
                    <Text style={styles.secondaryBtnText}>Add as Customer</Text>
                  </TouchableOpacity>
                </View>
              </ScrollView>
            ) : sendStep === 'lpo_list' ? (
              <ScrollView style={{ maxHeight: 360 }}>
                <Text style={styles.promptText}>Select an LPO to send</Text>
                {lpos.length === 0 ? (
                  <Text style={styles.emptyText}>No Draft or Sent LPOs found.</Text>
                ) : (
                  lpos.map((l) => (
                    <TouchableOpacity
                      key={l.id}
                      onPress={() => {
                        setSelectedLpo(l);
                        setSendStep('lpo_confirm');
                      }}
                      style={styles.lpoRow}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={styles.lpoNum}>{l.lpoNumber}</Text>
                        <Text style={styles.lpoMeta}>{l.supplierName} • {l.status}</Text>
                      </View>
                      <Text style={styles.lpoAmt}>{l.currencySymbol || '₦'}{Number(l.grandTotal || 0).toLocaleString('en-GB')}</Text>
                    </TouchableOpacity>
                  ))
                )}
                <TouchableOpacity onPress={() => setSendStep('menu')} style={[styles.secondaryBtn, { marginTop: 12 }]}>
                  <Text style={styles.secondaryBtnText}>Back</Text>
                </TouchableOpacity>
              </ScrollView>
            ) : sendStep === 'lpo_confirm' && selectedLpo ? (
              <View>
                <Text style={styles.confirmTitle}>
                  Send LPO {selectedLpo.lpoNumber} {selectedLpo.currencySymbol || '₦'}{Number(selectedLpo.grandTotal || 0).toLocaleString('en-GB')} to {receiver?.companyName}?
                </Text>
                <Text style={styles.manualLabel}>APPROVAL NAME *</Text>
                <TextInput
                  value={approvalName}
                  onChangeText={setApprovalName}
                  placeholder="Type your full name"
                  placeholderTextColor="#8AA99B"
                  style={styles.manualInput}
                />
                <View style={{ flexDirection: 'row', gap: 10, marginTop: 14 }}>
                  <TouchableOpacity onPress={() => setSendStep('lpo_list')} style={[styles.secondaryBtn, { flex: 1 }]}>
                    <Text style={styles.secondaryBtnText}>Back</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={handleConfirmSendLpo} disabled={sending} style={[styles.primaryBtn, { flex: 1 }]}>
                    {sending ? <ActivityIndicator color="#0B3B2E" /> : <Text style={styles.primaryBtnText}>Confirm Send</Text>}
                  </TouchableOpacity>
                </View>
              </View>
            ) : sendStep === 'file_confirm' && pickedFile ? (
              <View>
                <Text style={styles.confirmTitle}>
                  Send {pickedFile.name} to {receiver?.companyName}?
                </Text>
                <View style={{ flexDirection: 'row', gap: 10, marginTop: 14 }}>
                  <TouchableOpacity onPress={() => setSendStep('menu')} style={[styles.secondaryBtn, { flex: 1 }]}>
                    <Text style={styles.secondaryBtnText}>Back</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={handleConfirmSendFile} disabled={sending} style={[styles.primaryBtn, { flex: 1 }]}>
                    {sending ? <ActivityIndicator color="#0B3B2E" /> : <Text style={styles.primaryBtnText}>Send File</Text>}
                  </TouchableOpacity>
                </View>
              </View>
            ) : null}
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F241D' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#0B3B2E',
    paddingHorizontal: 16,
    paddingTop: 48,
    paddingBottom: 14,
  },
  iconBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#1E3A30',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { color: '#FDF6E9', fontSize: 18, fontWeight: '800' },
  tabs: { flexDirection: 'row', gap: 8, padding: 12, backgroundColor: '#0B3B2E' },
  tabBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 18,
    backgroundColor: '#1E3A30',
  },
  tabBtnActive: { backgroundColor: '#FDF6E9' },
  tabText: { color: '#8AA99B', fontSize: 13, fontWeight: '800' },
  tabTextActive: { color: '#0B3B2E' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  permTitle: { color: '#FDF6E9', fontSize: 17, fontWeight: '800', marginTop: 12, textAlign: 'center' },
  permSub: { color: '#8AA99B', fontSize: 13, textAlign: 'center', marginTop: 8, marginBottom: 16 },
  cameraWrap: { flex: 1, position: 'relative', overflow: 'hidden' },
  overlay: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.35)' },
  scanFrame: { width: 230, height: 230, borderWidth: 3, borderColor: '#F59E0B', borderRadius: 20 },
  alignText: { color: '#FDF6E9', fontSize: 14, fontWeight: '700', marginTop: 16 },
  torchBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#0B3B2E',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    marginTop: 14,
  },
  torchText: { color: '#FDF6E9', fontSize: 12, fontWeight: '700' },
  manualBox: { backgroundColor: '#0B3B2E', padding: 14, borderTopWidth: 1, borderTopColor: '#2A4A3E' },
  manualLabel: { color: '#8AA99B', fontSize: 11, fontWeight: '700', marginBottom: 6 },
  manualInput: {
    flex: 1,
    backgroundColor: '#1E3A30',
    color: '#FDF6E9',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: '#2A4A3E',
  },
  continueBtn: {
    backgroundColor: '#FDF6E9',
    borderRadius: 10,
    paddingHorizontal: 16,
    justifyContent: 'center',
    alignItems: 'center',
  },
  continueBtnText: { color: '#0B3B2E', fontWeight: '800', fontSize: 13 },
  myQrContent: { padding: 20, alignItems: 'center' },
  qrCard: {
    width: '100%',
    backgroundColor: '#1E3A30',
    borderRadius: 20,
    padding: 20,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#2A4A3E',
  },
  companyName: { color: '#FDF6E9', fontSize: 20, fontWeight: '800', textAlign: 'center' },
  ownerName: { color: '#8AA99B', fontSize: 13, marginTop: 4 },
  smartIdPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FDF6E9',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 16,
    marginTop: 12,
  },
  smartIdText: { color: '#0B3B2E', fontSize: 14, fontWeight: '800', letterSpacing: 1 },
  qrBox: { backgroundColor: '#FFFFFF', padding: 18, borderRadius: 18, marginTop: 18 },
  qrActions: { flexDirection: 'row', gap: 12, marginTop: 20, width: '100%' },
  primaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#FDF6E9',
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 12,
  },
  primaryBtnText: { color: '#0B3B2E', fontSize: 14, fontWeight: '800' },
  secondaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#0B3B2E',
    borderWidth: 1,
    borderColor: '#2A4A3E',
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 12,
  },
  secondaryBtnText: { color: '#FDF6E9', fontSize: 14, fontWeight: '700' },
  warningText: { color: '#F59E0B', fontSize: 12, marginTop: 16, textAlign: 'center' },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.75)', justifyContent: 'flex-end' },
  modalSheet: {
    backgroundColor: '#0B3B2E',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 20,
    maxHeight: '85%',
  },
  modalHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 14 },
  modalTitle: { color: '#FDF6E9', fontSize: 18, fontWeight: '800' },
  modalSub: { color: '#F59E0B', fontSize: 12, fontWeight: '700', marginTop: 2 },
  promptText: { color: '#8AA99B', fontSize: 13, fontWeight: '700', marginBottom: 10 },
  optionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#1E3A30',
    padding: 14,
    borderRadius: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#2A4A3E',
  },
  optionDisabled: { opacity: 0.55 },
  optionText: { color: '#FDF6E9', fontSize: 15, fontWeight: '700' },
  lpoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#1E3A30',
    padding: 12,
    borderRadius: 10,
    marginBottom: 8,
  },
  lpoNum: { color: '#FDF6E9', fontSize: 14, fontWeight: '800' },
  lpoMeta: { color: '#8AA99B', fontSize: 12, marginTop: 2 },
  lpoAmt: { color: '#F59E0B', fontSize: 14, fontWeight: '800' },
  emptyText: { color: '#8AA99B', fontSize: 13, textAlign: 'center', paddingVertical: 20 },
  confirmTitle: { color: '#FDF6E9', fontSize: 16, fontWeight: '800', marginBottom: 14 },
});
