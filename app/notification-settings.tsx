import React, { useState, useCallback, useEffect } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  ScrollView,
  Switch,
  TextInput,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { auth, db } from '../firebaseConfig';
import {
  getAuthSession,
  saveAuthSession,
  getNotificationPreferences,
  saveNotificationPreferences,
  sendTestNotification,
  registerPushToken,
  NotificationPreferences,
  NotificationPreferencesMeta,
} from '../services/inventoryService';

export function normalizePhoneE164Client(raw: string): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/[\s\-().]/g, '');
  if (!cleaned) return null;
  if (cleaned.startsWith('+')) {
    const digits = cleaned.slice(1);
    return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
  }
  if (cleaned.startsWith('00')) {
    const digits = cleaned.slice(2);
    return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
  }
  if (/^0\d{10}$/.test(cleaned)) {
    return `+234${cleaned.slice(1)}`;
  }
  if (/^234\d{10}$/.test(cleaned)) {
    return `+${cleaned}`;
  }
  if (/^[789]\d{9}$/.test(cleaned)) {
    return `+234${cleaned}`;
  }
  return null;
}

export default function NotificationSettingsScreen() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [orgId, setOrgId] = useState('');
  const [userEmail, setUserEmail] = useState('');
  const [emailVerified, setEmailVerified] = useState(false);
  const [prefs, setPrefs] = useState<NotificationPreferences>({
    uid: '',
    org_id: '',
    email: true,
    sms: false,
    whatsapp: false,
    push: true,
    sms_opt_in: false,
    whatsapp_opt_in: false,
    low_stock: true,
    expired: true,
    expiring: true,
  });
  const [meta, setMeta] = useState<NotificationPreferencesMeta | null>(null);
  const [phoneInput, setPhoneInput] = useState('');
  const [backendError, setBackendError] = useState<string | null>(null);
  const [testOutput, setTestOutput] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    try {
      setBackendError(null);
      const { token, user } = await getAuthSession();
      if (!user) {
        router.replace('/phone-login');
        return;
      }
      setOrgId(user.org_id || '');

      if (auth && !auth.currentUser) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => { unsub(); resolve(); }, 1500);
          const unsub = onAuthStateChanged(auth, () => {
            clearTimeout(timer);
            unsub();
            resolve();
          });
        }).catch(() => {});
      }

      if (auth?.currentUser) {
        await auth.currentUser.reload().catch(() => {});
      }

      const uid = auth?.currentUser?.uid || user.uid;
      let firestoreUser: any = null;
      if (uid) {
        try {
          const snap = await getDoc(doc(db, 'users', uid));
          if (snap.exists()) firestoreUser = snap.data();
        } catch (e: any) {
          console.warn('Firestore users/{uid} read notice:', e?.message || e);
        }
      }

      const realEmail = String(
        auth?.currentUser?.email ||
        firestoreUser?.email ||
        user.email ||
        ''
      ).trim();
      const realEmailVerified = Boolean(
        auth?.currentUser
          ? auth.currentUser.emailVerified
          : user.emailVerified
      );
      const realPhone = String(
        firestoreUser?.phone ||
        firestoreUser?.phone_number ||
        firestoreUser?.phoneNumber ||
        firestoreUser?.whatsapp ||
        user.phone ||
        ''
      ).trim();

      setUserEmail(realEmail);
      setEmailVerified(realEmailVerified);
      setPhoneInput(realPhone);

      const res = await getNotificationPreferences(user.org_id);
      if (res.success) {
        if (res.preferences) setPrefs(res.preferences);
        if (res.meta) {
          setMeta(res.meta);
          if (!realEmail && res.meta.email) setUserEmail(res.meta.email);
          if (!auth?.currentUser && res.meta.emailVerified !== undefined) {
            setEmailVerified(!!res.meta.emailVerified);
          }
          const resolvedPhone = realPhone || String(res.meta.phone || '').trim();
          if (resolvedPhone && !realPhone) {
            setPhoneInput(resolvedPhone);
          }
          if (token && (resolvedPhone || realEmail)) {
            await saveAuthSession(token, {
              ...user,
              ...(realEmail ? { email: realEmail } : {}),
              emailVerified: realEmailVerified,
              ...(resolvedPhone ? { phone: resolvedPhone } : {}),
            }).catch(() => {});
          }
        }
      } else {
        setBackendError(res.error || 'Could not load server notification status.');
      }
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'Could not load notification settings.');
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  const emailConfigured = Boolean(meta?.providers?.email?.configured);
  const smsConfigured = Boolean(meta?.providers?.sms?.configured);
  const whatsappConfigured = Boolean(meta?.providers?.whatsapp?.configured);
  const pushConfigured = meta?.providers?.push ? Boolean(meta.providers.push.configured) : true;

  const handleToggleSms = (val: boolean) => {
    if (!smsConfigured) {
      Alert.alert('SMS Provider Missing', 'Twilio environment variables are not configured on the backend server.');
      return;
    }
    if (val && !prefs.sms_opt_in) {
      Alert.alert(
        'SMS Opt-In Required',
        'Phone numbers are unverified. Confirm you own this number and want to receive automated SMS stock alerts.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Opt In & Enable',
            onPress: () => setPrefs((p) => ({ ...p, sms_opt_in: true, sms: true })),
          },
        ]
      );
      return;
    }
    setPrefs((p) => ({ ...p, sms: val }));
  };

  const handleToggleWhatsApp = (val: boolean) => {
    if (!whatsappConfigured) {
      Alert.alert('WhatsApp Provider Missing', 'WhatsApp Cloud API environment variables are not configured on the backend server.');
      return;
    }
    if (val && !prefs.whatsapp_opt_in) {
      Alert.alert(
        'WhatsApp Opt-In Required',
        'Phone numbers are unverified. Confirm you own this WhatsApp number and opt in to receive business-initiated template alerts.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Opt In & Enable',
            onPress: () => setPrefs((p) => ({ ...p, whatsapp_opt_in: true, whatsapp: true })),
          },
        ]
      );
      return;
    }
    setPrefs((p) => ({ ...p, whatsapp: val }));
  };

  const handleSave = async () => {
    if (!orgId) return;
    const rawPhone = phoneInput.trim();
    let normalizedPhone = '';
    if (rawPhone) {
      const e164 = normalizePhoneE164Client(rawPhone);
      if (!e164) {
        Alert.alert(
          'Invalid Phone Number',
          'Enter a valid phone number in E.164 format (e.g. +234... or local 080...).'
        );
        return;
      }
      normalizedPhone = e164;
      setPhoneInput(e164);
    }

    if ((prefs.sms && !smsConfigured) || (prefs.whatsapp && !whatsappConfigured)) {
      Alert.alert('Provider Missing', 'Cannot enable SMS or WhatsApp while provider environment variables are missing on the server.');
      return;
    }

    setSaving(true);
    try {
      const res = await saveNotificationPreferences(orgId, {
        ...prefs,
        email: emailConfigured ? prefs.email : false,
        sms: smsConfigured ? prefs.sms : false,
        whatsapp: whatsappConfigured ? prefs.whatsapp : false,
        phone: normalizedPhone,
      });
      if (!res.success) {
        Alert.alert('Save Failed', res.error || 'Could not save notification preferences.');
        return;
      }
      const savedPhone = res.phone !== undefined ? res.phone : normalizedPhone;
      const { token, user } = await getAuthSession();
      const uid = auth?.currentUser?.uid || user?.uid;
      if (savedPhone && uid) {
        await setDoc(
          doc(db, 'users', uid),
          {
            phone: savedPhone,
            phone_number: savedPhone,
            phoneNumber: savedPhone,
            whatsapp: savedPhone,
            updated_at: new Date().toISOString(),
          },
          { merge: true }
        ).catch(() => {});
      }
      if (token && user && savedPhone) {
        await saveAuthSession(token, { ...user, phone: savedPhone }).catch(() => {});
      }
      if (res.preferences) setPrefs(res.preferences);
      if (res.phone !== undefined) setPhoneInput(res.phone);
      if (prefs.push) {
        await registerPushToken(orgId).catch(() => {});
      }
      Alert.alert('Saved', 'Notification preferences updated.');
      loadSettings();
    } catch (e: any) {
      Alert.alert('Save Failed', e?.message || 'Could not save preferences.');
    } finally {
      setSaving(false);
    }
  };

  const handleSendTest = async () => {
    if (!orgId || testing) return;
    setTesting(true);
    setTestOutput(null);
    try {
      const res = await sendTestNotification(orgId);
      if (!res.configured) {
        const missingList = (res.missing || []).join(', ') || 'Provider env vars missing';
        const msg = `Providers not configured on backend. Missing: ${missingList}`;
        setTestOutput(msg);
        Alert.alert('Providers Not Configured', msg);
        return;
      }
      const lines = (res.results || []).map(
        (r: any) => `${String(r.channel || '').toUpperCase()}: ${r.ok ? `SENT (${r.provider_id || 'ok'})` : `${r.status || 'FAILED'} - ${r.error || (r.missing || []).join(', ')}`}`
      );
      const summary = lines.join('\n') || (res.error || 'No channels delivered.');
      setTestOutput(summary);
      Alert.alert(res.success ? 'Test Sent' : 'Test Delivery Report', summary);
    } catch (e: any) {
      const msg = e?.message || 'Test request failed.';
      setTestOutput(msg);
      Alert.alert('Test Failed', msg);
    } finally {
      setTesting(false);
    }
  };

  if (loading) {
    return (
      <View style={[styles.container, styles.center]}>
        <ActivityIndicator size="large" color="#FDF6E9" />
        <Text style={styles.subText}>Loading preferences...</Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <StatusBar style="light" />
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.iconBtn}>
          <Ionicons name="arrow-back" size={20} color="#FDF6E9" />
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={styles.headerTitle}>Notification Settings</Text>
          <Text style={styles.headerSub}>Channels, opt-in & alert types</Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        {backendError ? (
          <View style={styles.errorBox}>
            <Ionicons name="warning-outline" size={16} color="#FCA5A5" />
            <Text style={styles.errorText}>{backendError}</Text>
          </View>
        ) : null}

        <Text style={styles.sectionTitle}>CONTACT & VERIFICATION</Text>
        <View style={styles.card}>
          <View style={styles.infoRow}>
            <Text style={styles.label}>Email</Text>
            <Text style={styles.value} numberOfLines={1}>{userEmail || 'Not set'}</Text>
          </View>
          <View style={styles.infoRow}>
            <Text style={styles.label}>Email Status</Text>
            <Text style={[styles.value, { color: emailVerified ? '#34D399' : '#F59E0B' }]}>
              {emailVerified ? 'Verified' : 'Unverified (verify via email link)'}
            </Text>
          </View>
          <Text style={[styles.label, { marginTop: 12, marginBottom: 6 }]}>
            Phone / WhatsApp (E.164, e.g. 080... or +234...)
          </Text>
          <TextInput
            value={phoneInput}
            onChangeText={setPhoneInput}
            placeholder="Enter phone number"
            placeholderTextColor="#8AA99B"
            keyboardType="phone-pad"
            style={styles.input}
          />
          <Text style={styles.hint}>
            Phone numbers are unverified, so SMS & WhatsApp stay disabled until you explicitly opt in and server credentials are configured.
          </Text>
        </View>

        <Text style={styles.sectionTitle}>DELIVERY CHANNELS</Text>
        <View style={styles.card}>
          <View style={styles.toggleRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.toggleTitle}>Push Notifications</Text>
              <Text style={styles.toggleSub}>
                {pushConfigured ? 'Expo Push to this device' : 'Missing push config'}
              </Text>
            </View>
            <Switch
              value={prefs.push}
              disabled={!pushConfigured}
              onValueChange={(v) => setPrefs((p) => ({ ...p, push: v }))}
              trackColor={{ false: '#2A4A3E', true: '#F59E0B' }}
            />
          </View>

          <View style={styles.divider} />

          <View style={styles.toggleRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.toggleTitle}>Email Alerts (Resend)</Text>
              <Text style={[styles.toggleSub, !emailConfigured && { color: '#FCA5A5' }]}>
                {emailConfigured
                  ? 'Configured'
                  : `Missing (${(meta?.providers?.email?.missing || ['RESEND_API_KEY']).join(', ')})`}
              </Text>
            </View>
            <Switch
              value={emailConfigured ? prefs.email : false}
              disabled={!emailConfigured}
              onValueChange={(v) => setPrefs((p) => ({ ...p, email: v }))}
              trackColor={{ false: '#2A4A3E', true: '#F59E0B' }}
            />
          </View>

          <View style={styles.divider} />

          <View style={styles.toggleRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.toggleTitle}>SMS Alerts (Twilio)</Text>
              <Text style={[styles.toggleSub, !smsConfigured && { color: '#FCA5A5' }]}>
                {smsConfigured
                  ? (prefs.sms_opt_in ? 'Configured • Opted in' : 'Configured • Opt-in required')
                  : `Missing (${(meta?.providers?.sms?.missing || ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER']).join(', ')})`}
              </Text>
            </View>
            <Switch
              value={smsConfigured ? prefs.sms : false}
              disabled={!smsConfigured}
              onValueChange={handleToggleSms}
              trackColor={{ false: '#2A4A3E', true: '#F59E0B' }}
            />
          </View>

          <View style={styles.divider} />

          <View style={styles.toggleRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.toggleTitle}>WhatsApp Business Alerts</Text>
              <Text style={[styles.toggleSub, !whatsappConfigured && { color: '#FCA5A5' }]}>
                {whatsappConfigured
                  ? (prefs.whatsapp_opt_in ? 'Configured • Opted in (template alerts)' : 'Configured • Opt-in required')
                  : `Missing (${(meta?.providers?.whatsapp?.missing || ['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_BUSINESS_ACCOUNT_ID']).join(', ')})`}
              </Text>
            </View>
            <Switch
              value={whatsappConfigured ? prefs.whatsapp : false}
              disabled={!whatsappConfigured}
              onValueChange={handleToggleWhatsApp}
              trackColor={{ false: '#2A4A3E', true: '#F59E0B' }}
            />
          </View>
        </View>

        <Text style={styles.sectionTitle}>ALERT TYPES</Text>
        <View style={styles.card}>
          <View style={styles.toggleRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.toggleTitle}>Low Stock</Text>
              <Text style={styles.toggleSub}>When total stock falls at or below safety threshold</Text>
            </View>
            <Switch
              value={prefs.low_stock}
              onValueChange={(v) => setPrefs((p) => ({ ...p, low_stock: v }))}
              trackColor={{ false: '#2A4A3E', true: '#F59E0B' }}
            />
          </View>

          <View style={styles.divider} />

          <View style={styles.toggleRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.toggleTitle}>Expired Products</Text>
              <Text style={styles.toggleSub}>When expiry date has passed</Text>
            </View>
            <Switch
              value={prefs.expired}
              onValueChange={(v) => setPrefs((p) => ({ ...p, expired: v }))}
              trackColor={{ false: '#2A4A3E', true: '#F59E0B' }}
            />
          </View>

          <View style={styles.divider} />

          <View style={styles.toggleRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.toggleTitle}>Expiring Soon (90d / 30d / 7d / 1d)</Text>
              <Text style={styles.toggleSub}>Milestone warnings before product expiry</Text>
            </View>
            <Switch
              value={prefs.expiring}
              onValueChange={(v) => setPrefs((p) => ({ ...p, expiring: v }))}
              trackColor={{ false: '#2A4A3E', true: '#F59E0B' }}
            />
          </View>
        </View>

        <TouchableOpacity
          onPress={handleSave}
          disabled={saving}
          style={[styles.primaryBtn, saving && { opacity: 0.6 }]}
        >
          {saving ? (
            <ActivityIndicator color="#0B3B2E" />
          ) : (
            <Text style={styles.primaryBtnText}>Save Preferences</Text>
          )}
        </TouchableOpacity>

        <TouchableOpacity
          onPress={handleSendTest}
          disabled={testing}
          style={[styles.secondaryBtn, testing && { opacity: 0.6 }]}
        >
          {testing ? (
            <ActivityIndicator color="#FDF6E9" />
          ) : (
            <Text style={styles.secondaryBtnText}>Send Real Test Notification</Text>
          )}
        </TouchableOpacity>

        {testOutput ? (
          <View style={styles.testResultBox}>
            <Text style={styles.testResultTitle}>Last Test Result</Text>
            <Text style={styles.testResultText}>{testOutput}</Text>
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F241D' },
  center: { alignItems: 'center', justifyContent: 'center' },
  subText: { color: '#8AA99B', marginTop: 10 },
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
  content: { padding: 16, paddingBottom: 48 },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#7F1D1D',
    borderRadius: 10,
    padding: 12,
    marginBottom: 8,
  },
  errorText: { color: '#FCA5A5', fontSize: 12, flex: 1 },
  sectionTitle: {
    color: '#8AA99B',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
    marginTop: 14,
    marginBottom: 8,
  },
  card: {
    backgroundColor: '#1E3A30',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#2A4A3E',
    marginBottom: 8,
  },
  infoRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4, gap: 10 },
  label: { color: '#8AA99B', fontSize: 12, fontWeight: '700' },
  value: { color: '#FDF6E9', fontSize: 12, fontWeight: '700', flexShrink: 1, textAlign: 'right' },
  input: {
    backgroundColor: '#0B3B2E',
    color: '#FDF6E9',
    borderWidth: 1,
    borderColor: '#2A4A3E',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  hint: { color: '#8AA99B', fontSize: 11, marginTop: 8, lineHeight: 16 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6 },
  toggleTitle: { color: '#FDF6E9', fontSize: 14, fontWeight: '700' },
  toggleSub: { color: '#8AA99B', fontSize: 11, marginTop: 2 },
  divider: { height: 1, backgroundColor: '#2A4A3E', marginVertical: 8 },
  primaryBtn: {
    backgroundColor: '#FDF6E9',
    paddingVertical: 15,
    borderRadius: 12,
    alignItems: 'center',
    marginTop: 18,
  },
  primaryBtnText: { color: '#0B3B2E', fontSize: 15, fontWeight: '800' },
  secondaryBtn: {
    backgroundColor: '#0B3B2E',
    borderWidth: 1,
    borderColor: '#F59E0B',
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
    marginTop: 12,
  },
  secondaryBtnText: { color: '#F59E0B', fontSize: 14, fontWeight: '800' },
  testResultBox: {
    backgroundColor: '#1E3A30',
    borderWidth: 1,
    borderColor: '#2A4A3E',
    borderRadius: 12,
    padding: 14,
    marginTop: 14,
  },
  testResultTitle: { color: '#F59E0B', fontSize: 12, fontWeight: '800', marginBottom: 6 },
  testResultText: { color: '#FDF6E9', fontSize: 12, lineHeight: 18 },
});
