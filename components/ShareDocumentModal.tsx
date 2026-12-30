import React, { useState, useEffect } from 'react';
import {
  Modal,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  Alert,
  StyleSheet,
  Switch,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import { SMARTSTOCK_DOWNLOAD_INVITE } from '../constants/config';
import {
  getAuthSession,
  searchShareRecipients,
  sendFileShare,
  cleanShareFileName,
  formatShareFileSize,
  FileShareRecipient,
} from '../services/inventoryService';

export function dedupeShareRecipients(list: FileShareRecipient[]): FileShareRecipient[] {
  const out: FileShareRecipient[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(list) ? list : []) {
    if (!item) continue;
    const uid = String(item.uid || '').trim();
    const email = String(item.email || '').trim().toLowerCase();
    const phone = String(item.phone || '').replace(/[^\d+]/g, '').trim();
    const keys = [
      uid ? `uid:${uid}` : '',
      email ? `email:${email}` : '',
      phone ? `phone:${phone}` : '',
    ].filter(Boolean);
    if (keys.some((k) => seen.has(k))) continue;
    keys.forEach((k) => seen.add(k));
    out.push(item);
  }
  return out;
}

export interface ShareDocumentModalProps {
  visible: boolean;
  onClose: () => void;
  onShared?: (shareUrl: string) => void;
  docType?: 'Invoice' | 'Receipt' | 'LPO' | 'Document';
  invoiceId?: string;
  orderId?: string;
  sku?: string;
  amount?: number;
  currencySymbol?: string;
  defaultRecipientName?: string;
  defaultRecipientPhone?: string;
  defaultRecipientEmail?: string;
  defaultNote?: string;
  generatedPdfLabel?: string;
  onGeneratePdfUri?: () => Promise<{ uri: string; fileName: string }>;
}

export default function ShareDocumentModal(props: ShareDocumentModalProps) {
  const {
    visible,
    onClose,
    onShared,
    docType = 'Document',
    invoiceId,
    orderId,
    sku,
    amount,
    currencySymbol,
    defaultRecipientName = '',
    defaultRecipientPhone = '',
    defaultRecipientEmail = '',
    defaultNote = '',
    generatedPdfLabel,
    onGeneratePdfUri,
  } = props;

  const [orgId, setOrgId] = useState('');
  const [mode, setMode] = useState<'smartstock' | 'external'>('smartstock');
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<FileShareRecipient[]>([]);
  const [selectedUser, setSelectedUser] = useState<FileShareRecipient | null>(null);

  const [extName, setExtName] = useState(defaultRecipientName);
  const [extPhone, setExtPhone] = useState(defaultRecipientPhone);
  const [extEmail, setExtEmail] = useState(defaultRecipientEmail);
  const [extChannel, setExtChannel] = useState<'whatsapp' | 'sms' | 'email'>('whatsapp');

  const [note, setNote] = useState(defaultNote);
  const [includeDownloadInvite, setIncludeDownloadInvite] = useState(false);
  const [useGeneratedPdf, setUseGeneratedPdf] = useState(!!onGeneratePdfUri);
  const [pickedFile, setPickedFile] = useState<{
    uri: string;
    name: string;
    mimeType: string;
    size?: number;
  } | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setExtName(defaultRecipientName || '');
    setExtPhone(defaultRecipientPhone || '');
    setExtEmail(defaultRecipientEmail || '');
    setNote(defaultNote || '');
    setIncludeDownloadInvite(false);
    setUseGeneratedPdf(!!onGeneratePdfUri);
    setPickedFile(null);
    setSelectedUser(null);
    setResults([]);
    setSearchQuery('');
    getAuthSession().then(({ user }) => {
      if (user?.org_id) setOrgId(user.org_id);
    }).catch(() => {});
  }, [visible, defaultRecipientName, defaultRecipientPhone, defaultRecipientEmail, defaultNote, onGeneratePdfUri]);

  const handleSearch = async () => {
    if (!orgId || searchQuery.trim().length < 2) {
      Alert.alert('Search', 'Enter at least 2 characters (phone, email, or org name/ID).');
      return;
    }
    setSearching(true);
    try {
      const rawList = await searchShareRecipients(orgId, searchQuery);
      const list = dedupeShareRecipients(rawList);
      setResults(list);
      if (list.length === 1) {
        setSelectedUser(list[0]);
      } else {
        setSelectedUser(null);
      }
      if (list.length === 0) {
        Alert.alert('No User Found', 'No SmartStock user matched that phone, email, or organization.');
      }
    } finally {
      setSearching(false);
    }
  };

  const handlePickDocument = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: [
          'application/pdf',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'image/*',
        ],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (res.canceled || !res.assets?.length) return;
      const asset = res.assets[0];
      const cleanName = cleanShareFileName(asset.name || 'document');
      const lowerName = cleanName.toLowerCase();
      const mime = asset.mimeType || (
        lowerName.endsWith('.pdf')
          ? 'application/pdf'
          : lowerName.endsWith('.docx')
          ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          : lowerName.endsWith('.xlsx')
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          : 'image/jpeg'
      );

      let detectedSize = Number(asset.size) || 0;
      try {
        const resp = await fetch(asset.uri);
        const blob = await resp.blob();
        if (blob?.size > 0) detectedSize = blob.size;
      } catch {}

      if (detectedSize > 10 * 1024 * 1024) {
        Alert.alert('File Too Large', 'Maximum allowed file size is 10MB.');
        return;
      }

      setPickedFile({
        uri: asset.uri,
        name: cleanName,
        mimeType: mime,
        size: detectedSize,
      });
      setUseGeneratedPdf(false);
    } catch (e: any) {
      Alert.alert('File Picker Error', e?.message || 'Could not pick file.');
    }
  };

  const handleSend = async () => {
    if (!orgId) {
      Alert.alert('Not Logged In', 'Please log in again.');
      return;
    }
    if (mode === 'smartstock' && !selectedUser) {
      Alert.alert('Recipient Required', 'Search and select a SmartStock user.');
      return;
    }
    if (mode === 'external') {
      if (!extName.trim()) {
        Alert.alert('Name Required', 'Enter buyer name.');
        return;
      }
      if (extChannel === 'email' && !extEmail.trim()) {
        Alert.alert('Email Required', 'Enter buyer email address.');
        return;
      }
      if ((extChannel === 'sms' || extChannel === 'whatsapp') && !extPhone.trim()) {
        Alert.alert('Phone Required', 'Enter buyer phone number.');
        return;
      }
    }
    if (!useGeneratedPdf && !pickedFile) {
      Alert.alert('File Required', 'Select a PDF, JPG, or PNG file to share.');
      return;
    }

    setSending(true);
    try {
      let targetUri = pickedFile?.uri || '';
      let targetName = pickedFile?.name || '';
      let targetMime = pickedFile?.mimeType || 'application/pdf';

      if (useGeneratedPdf && onGeneratePdfUri) {
        const gen = await onGeneratePdfUri();
        targetUri = gen.uri;
        targetName = cleanShareFileName(gen.fileName);
        targetMime = 'application/pdf';
      }

      const trimmedNote = note.trim();
      const finalNote = includeDownloadInvite
        ? (trimmedNote ? `${trimmedNote}\n\n${SMARTSTOCK_DOWNLOAD_INVITE}` : SMARTSTOCK_DOWNLOAD_INVITE)
        : trimmedNote;

      const res = await sendFileShare({
        org_id: orgId,
        ...(mode === 'smartstock' && selectedUser
          ? {
              recipient_uid: selectedUser.uid,
              recipient_name: selectedUser.name,
            }
          : {
              recipient_name: extName.trim(),
              recipient_phone: extPhone.trim() || undefined,
              recipient_email: extEmail.trim() || undefined,
              channel: extChannel,
            }),
        file_uri: targetUri,
        file_name: targetName,
        file_type: targetMime,
        file_size: useGeneratedPdf ? undefined : pickedFile?.size,
        doc_type: docType,
        invoice_id: invoiceId,
        order_id: orderId,
        sku,
        amount,
        currency_symbol: currencySymbol,
        note: finalNote,
      });

      if (!res.success) {
        Alert.alert('Share Failed', res.error || 'Could not share file.');
        return;
      }

      const url = res.shareUrl || '';
      Alert.alert(
        'File Shared',
        mode === 'smartstock'
          ? `Sent to ${selectedUser?.name} (${selectedUser?.org_name || selectedUser?.org_id}).`
          : `Sent via ${extChannel.toUpperCase()}.\n\nSecure link:\n${url}`
      );
      if (onShared) onShared(url);
      onClose();
    } catch (e: any) {
      Alert.alert('Share Failed', e?.message || 'Could not prepare or send file.');
    } finally {
      setSending(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={styles.sheet}>
          <View style={styles.sheetHeader}>
            <Text style={styles.sheetTitle}>Share {docType} Securely</Text>
            <TouchableOpacity onPress={onClose}>
              <Ionicons name="close" size={22} color="#FDF6E9" />
            </TouchableOpacity>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 24 }}>
            <Text style={styles.label}>RECIPIENT TYPE</Text>
            <View style={styles.modeRow}>
              <TouchableOpacity
                onPress={() => setMode('smartstock')}
                style={[styles.modeBtn, mode === 'smartstock' && styles.modeBtnActive]}
              >
                <Text style={[styles.modeText, mode === 'smartstock' && styles.modeTextActive]}>
                  SmartStock User
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => setMode('external')}
                style={[styles.modeBtn, mode === 'external' && styles.modeBtnActive]}
              >
                <Text style={[styles.modeText, mode === 'external' && styles.modeTextActive]}>
                  External Buyer
                </Text>
              </TouchableOpacity>
            </View>

            {mode === 'smartstock' ? (
              <View style={styles.box}>
                <Text style={styles.label}>SEARCH BY PHONE, EMAIL, OR ORG</Text>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <TextInput
                    value={searchQuery}
                    onChangeText={setSearchQuery}
                    placeholder="Phone, email, or org name..."
                    placeholderTextColor="#8AA99B"
                    style={[styles.input, { flex: 1 }]}
                    autoCapitalize="none"
                  />
                  <TouchableOpacity onPress={handleSearch} style={styles.searchBtn}>
                    {searching ? (
                      <ActivityIndicator color="#0B3B2E" size="small" />
                    ) : (
                      <Text style={styles.searchBtnText}>Find</Text>
                    )}
                  </TouchableOpacity>
                </View>

                {selectedUser ? (
                  <View style={styles.selectedPill}>
                    <Ionicons name="checkmark-circle" size={18} color="#10B981" style={{ marginRight: 8 }} />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.selectedName}>
                        Selected: {selectedUser.name} - {selectedUser.email || selectedUser.phone}
                      </Text>
                      <Text style={styles.selectedMeta}>
                        {selectedUser.org_name || selectedUser.org_id}
                      </Text>
                    </View>
                    <TouchableOpacity onPress={() => setSelectedUser(null)}>
                      <Ionicons name="close-circle" size={18} color="#34D399" />
                    </TouchableOpacity>
                  </View>
                ) : null}

                {results.length > 1 || (results.length === 1 && !selectedUser) ? results.map((u) => (
                  <TouchableOpacity
                    key={u.uid}
                    onPress={() => setSelectedUser(u)}
                    style={[
                      styles.resultRow,
                      selectedUser?.uid === u.uid && { borderColor: '#10B981', backgroundColor: '#064E3B' },
                    ]}
                  >
                    <Text style={styles.resultName}>{u.name}</Text>
                    <Text style={styles.resultMeta}>
                      {u.org_name || u.org_id} | {u.email || u.phone}
                    </Text>
                  </TouchableOpacity>
                )) : null}
              </View>
            ) : (
              <View style={styles.box}>
                <Text style={styles.label}>BUYER NAME *</Text>
                <TextInput
                  value={extName}
                  onChangeText={setExtName}
                  placeholder="Buyer or company name"
                  placeholderTextColor="#8AA99B"
                  style={styles.input}
                />

                <Text style={styles.label}>DELIVERY CHANNEL</Text>
                <View style={styles.modeRow}>
                  {(['whatsapp', 'sms', 'email'] as const).map((ch) => (
                    <TouchableOpacity
                      key={ch}
                      onPress={() => setExtChannel(ch)}
                      style={[styles.modeBtn, extChannel === ch && styles.modeBtnActive]}
                    >
                      <Text style={[styles.modeText, extChannel === ch && styles.modeTextActive]}>
                        {ch.toUpperCase()}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>

                {(extChannel === 'whatsapp' || extChannel === 'sms') ? (
                  <>
                    <Text style={styles.label}>BUYER PHONE (E.164, e.g. 080... or +234...) *</Text>
                    <TextInput
                      value={extPhone}
                      onChangeText={setExtPhone}
                      placeholder="Enter phone number"
                      placeholderTextColor="#8AA99B"
                      keyboardType="phone-pad"
                      style={styles.input}
                    />
                  </>
                ) : (
                  <>
                    <Text style={styles.label}>BUYER EMAIL *</Text>
                    <TextInput
                      value={extEmail}
                      onChangeText={setExtEmail}
                      placeholder="buyer@email.com"
                      placeholderTextColor="#8AA99B"
                      keyboardType="email-address"
                      autoCapitalize="none"
                      style={styles.input}
                    />
                  </>
                )}
              </View>
            )}

            <Text style={styles.label}>FILE (PDF, DOCX, XLSX, JPG, PNG - MAX 10MB)</Text>
            {onGeneratePdfUri ? (
              <TouchableOpacity
                onPress={() => {
                  setUseGeneratedPdf(true);
                  setPickedFile(null);
                }}
                style={[styles.fileBtn, useGeneratedPdf && styles.fileBtnActive]}
              >
                <Ionicons name="document-text-outline" size={16} color={useGeneratedPdf ? '#0B3B2E' : '#FDF6E9'} />
                <Text style={[styles.fileBtnText, useGeneratedPdf && { color: '#0B3B2E' }]}>
                  {generatedPdfLabel || `Use Generated ${docType} PDF`}
                </Text>
              </TouchableOpacity>
            ) : null}

            <TouchableOpacity
              onPress={handlePickDocument}
              style={[styles.fileBtn, !useGeneratedPdf && pickedFile && styles.fileBtnActive]}
            >
              <Ionicons name="cloud-upload-outline" size={16} color={!useGeneratedPdf && pickedFile ? '#0B3B2E' : '#FDF6E9'} />
              <Text style={[styles.fileBtnText, !useGeneratedPdf && pickedFile && { color: '#0B3B2E' }]} numberOfLines={1}>
                {pickedFile
                  ? `${pickedFile.name}${pickedFile.size ? ` (${formatShareFileSize(pickedFile.size)})` : ''}`
                  : 'Upload PDF / JPG / PNG from Device'}
              </Text>
            </TouchableOpacity>

            <Text style={styles.label}>NOTE (OPTIONAL)</Text>
            <TextInput
              value={note}
              onChangeText={setNote}
              placeholder="e.g. Invoice for 20 cartons - due 20 Dec"
              placeholderTextColor="#8AA99B"
              style={[styles.input, { minHeight: 60, textAlignVertical: 'top' }]}
              multiline
            />

            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 12, marginBottom: 4 }}>
              <Text style={{ color: '#D1FAE5', fontSize: 12, flex: 1, paddingRight: 10 }}>
                Include optional SmartStock download invitation
              </Text>
              <Switch
                value={includeDownloadInvite}
                onValueChange={setIncludeDownloadInvite}
                trackColor={{ false: '#1E3A30', true: '#F59E0B' }}
                thumbColor="#FDF6E9"
              />
            </View>

            <TouchableOpacity
              onPress={handleSend}
              disabled={sending}
              style={[styles.sendBtn, sending && { opacity: 0.6 }]}
            >
              {sending ? (
                <ActivityIndicator color="#0B3B2E" />
              ) : (
                <Text style={styles.sendBtnText}>Send File Securely</Text>
              )}
            </TouchableOpacity>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.75)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: '#0B3B2E',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 18,
    maxHeight: '90%',
  },
  sheetHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  sheetTitle: { color: '#FDF6E9', fontSize: 17, fontWeight: '800' },
  label: {
    color: '#8AA99B',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
    marginTop: 12,
    marginBottom: 6,
  },
  modeRow: { flexDirection: 'row', gap: 8 },
  modeBtn: {
    flex: 1,
    backgroundColor: '#1E3A30',
    borderWidth: 1,
    borderColor: '#2A4A3E',
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
  },
  modeBtnActive: { backgroundColor: '#F59E0B', borderColor: '#F59E0B' },
  modeText: { color: '#8AA99B', fontSize: 12, fontWeight: '800' },
  modeTextActive: { color: '#0B3B2E' },
  box: { marginTop: 4 },
  input: {
    backgroundColor: '#1E3A30',
    color: '#FDF6E9',
    borderWidth: 1,
    borderColor: '#2A4A3E',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  searchBtn: {
    backgroundColor: '#FDF6E9',
    paddingHorizontal: 16,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchBtnText: { color: '#0B3B2E', fontWeight: '800', fontSize: 13 },
  selectedPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#064E3B',
    borderWidth: 1,
    borderColor: '#10B981',
    borderRadius: 10,
    padding: 10,
    marginTop: 8,
  },
  selectedName: { color: '#ECFDF5', fontSize: 13, fontWeight: '800' },
  selectedMeta: { color: '#6EE7B7', fontSize: 11, marginTop: 2 },
  resultRow: {
    backgroundColor: '#1E3A30',
    borderWidth: 1,
    borderColor: '#2A4A3E',
    borderRadius: 10,
    padding: 10,
    marginTop: 6,
  },
  resultName: { color: '#FDF6E9', fontSize: 13, fontWeight: '700' },
  resultMeta: { color: '#8AA99B', fontSize: 11, marginTop: 2 },
  fileBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#1E3A30',
    borderWidth: 1,
    borderColor: '#2A4A3E',
    paddingVertical: 12,
    borderRadius: 10,
    marginTop: 6,
  },
  fileBtnActive: { backgroundColor: '#FDF6E9', borderColor: '#FDF6E9' },
  fileBtnText: { color: '#FDF6E9', fontSize: 12, fontWeight: '700' },
  sendBtn: {
    backgroundColor: '#FDF6E9',
    paddingVertical: 15,
    borderRadius: 12,
    alignItems: 'center',
    marginTop: 18,
  },
  sendBtnText: { color: '#0B3B2E', fontSize: 15, fontWeight: '800' },
});
