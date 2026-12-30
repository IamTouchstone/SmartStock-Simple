import React, { useState, useEffect, useCallback } from 'react';
import { StyleSheet, Text, View, TouchableOpacity, Alert, ScrollView, ActivityIndicator, Image, Modal, TextInput, FlatList } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import Constants from 'expo-constants';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useRouter, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { signOut, sendEmailVerification, sendPasswordResetEmail } from 'firebase/auth';
import { auth } from '../../firebaseConfig';
import { BACKEND_URL, getAuthSession, saveAuthSession, clearAuthSession, getCompanySettings, CompanySettingsData } from '../../services/inventoryService';
import { WORLD_CURRENCIES, getCurrencyInfo, CurrencyOption } from '../../services/currencyService';
import { getCompanyProfile } from '../../services/companyService';
import { replayOnboardingTour } from '../../components/OnboardingWalkthrough';

export default function ProfileScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [user, setUser] = useState<any>(null);
  const [companySettings, setCompanySettings] = useState<CompanySettingsData | null>(null);
  const [companyLogoUri, setCompanyLogoUri] = useState<string | null>(null);
  const [loadingAction, setLoadingAction] = useState(false);
  const [showPrefCurrency, setShowPrefCurrency] = useState(false);
  const [prefSearch, setPrefSearch] = useState('');

  const handleSelectPreferredCurrency = async (curr: CurrencyOption) => {
    setShowPrefCurrency(false);
    try {
      const { token, user: curUser } = await getAuthSession();
      if (token) {
        await fetch(`${BACKEND_URL}/api/auth/preferred-currency`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ preferredCurrency: curr.code, currencySymbol: curr.symbol }),
        }).catch(() => {});
      }
      if (curUser) {
        const updated = { ...curUser, preferredCurrency: curr.code, preferredCurrencySymbol: curr.symbol };
        await saveAuthSession(token || '', updated).catch(() => {});
        setUser(updated);
      }
      Alert.alert('Preferred Currency Updated', `Display preference set to ${curr.code} (${curr.symbol}). Existing historical records keep their saved currency.`);
    } catch {}
  };

  const loadProfile = useCallback(async () => {
    try {
      const session = await getAuthSession();
      const sessionUser = session?.user || null;
      setUser(sessionUser);
      const orgId = sessionUser?.org_id;
      if (orgId) {
        const [settings, profile] = await Promise.all([
          getCompanySettings(orgId).catch(() => null),
          getCompanyProfile(orgId).catch(() => null),
        ]);
        setCompanySettings(settings);
        setCompanyLogoUri(profile?.logoUri || null);
      } else {
        setCompanySettings(null);
        setCompanyLogoUri(null);
      }
    } catch {}
  }, []);

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);

  useFocusEffect(
    useCallback(() => {
      loadProfile();
    }, [loadProfile])
  );

  const handleResendVerification = async () => {
    if (!auth?.currentUser) {
      Alert.alert('Notice', 'No active Firebase user found.');
      return;
    }
    setLoadingAction(true);
    try {
      await sendEmailVerification(auth.currentUser);
      Alert.alert('Verification Sent', `A new verification email has been sent to ${auth.currentUser.email}.`);
    } catch (err: any) {
      Alert.alert('Notice', err.message || 'Unable to send verification email at this time.');
    } finally {
      setLoadingAction(false);
    }
  };

  const handlePasswordReset = async () => {
    const targetEmail = user?.email || auth?.currentUser?.email;
    if (!targetEmail) return;

    Alert.alert(
      'Reset Password',
      `Send password reset link to ${targetEmail}?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Send',
          onPress: async () => {
            setLoadingAction(true);
            try {
              await sendPasswordResetEmail(auth, targetEmail);
              Alert.alert('Success', `Reset link sent to ${targetEmail}.`);
            } catch (err: any) {
              Alert.alert('Error', err.message || 'Failed to send reset email.');
            } finally {
              setLoadingAction(false);
            }
          }
        }
      ]
    );
  };

  const handleLogout = () => {
    Alert.alert('Sign Out', 'Are you sure you want to sign out from SmartStock?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Sign Out',
        style: 'destructive',
        onPress: async () => {
          try {
            await signOut(auth);
          } catch (e) {
            console.warn('Sign out warning:', e);
          }
          await clearAuthSession();
          router.replace('/phone-login');
        }
      }
    ]);
  };

  const isEmailVerified = Boolean(auth?.currentUser?.emailVerified || user?.emailVerified);
  const displayShopName = companySettings?.companyName || user?.org_name || 'SmartStock';
  const currencyCode = user?.currency || companySettings?.currency || 'NGN';
  const currencySymbol = user?.currency_symbol || companySettings?.currency_symbol || '₦';
  const currencyDisplay = currencyCode ? `${currencyCode} (${currencySymbol})` : currencySymbol;

  return (
    <View style={styles.container}>
      <StatusBar style="light" />
      
      <View style={[styles.header, { paddingTop: Math.max(insets.top, 12) + 8 }]}>
        <Text style={styles.title}>Account Profile</Text>
      </View>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={[
          styles.content,
          { paddingTop: 20, paddingBottom: Math.max(insets.bottom, 16) + 32 },
        ]}
      >
        {/* User Card */}
        <View style={styles.userCard}>
          <Image
            source={companyLogoUri ? { uri: companyLogoUri } : require('../../assets/images/icon-192.png')}
            style={styles.avatarLogo}
            resizeMode="contain"
          />
          <Text style={styles.userName}>{user?.fullName || user?.name || 'SmartStock'}</Text>
          <Text style={styles.userEmail}>{user?.email || auth?.currentUser?.email || '—'}</Text>

          <View style={styles.badgeRow}>
            <View style={styles.roleBadge}>
              <Text style={styles.roleBadgeText}>{user?.role || 'Owner'}</Text>
            </View>
            <View style={styles.orgBadge}>
              <Text style={styles.orgBadgeText}>{displayShopName}</Text>
            </View>
          </View>

          {/* Email Verification Status */}
          <View style={styles.verificationRow}>
            {isEmailVerified ? (
              <View style={styles.verifiedPill}>
                <Text style={styles.verifiedPillText}>✓ Email Verified</Text>
              </View>
            ) : (
              <TouchableOpacity 
                style={styles.unverifiedPill}
                onPress={handleResendVerification}
                disabled={loadingAction}
              >
                <Text style={styles.unverifiedPillText}>
                  ⚠️ Unverified • Tap to Resend Link
                </Text>
              </TouchableOpacity>
            )}
          </View>
        </View>

        {/* Security & Organization */}
        <View style={styles.infoCard}>
          <Text style={styles.infoTitle}>SECURITY & SESSION</Text>
          <TouchableOpacity 
            style={styles.actionRow}
            onPress={handlePasswordReset}
            disabled={loadingAction}
          >
            <Text style={styles.actionLabel}>Change / Reset Password</Text>
            <Text style={styles.actionArrow}>›</Text>
          </TouchableOpacity>
          <View style={styles.rowDivider} />
          <TouchableOpacity style={styles.actionRow} onPress={() => router.push('/company-settings' as any)}>
            <Text style={styles.actionLabel}>Company Settings</Text>
            <Text style={styles.actionArrow}>›</Text>
          </TouchableOpacity>
        </View>
        {/* Help */}
        <View style={styles.infoCard}>
          <Text style={styles.infoTitle}>HELP</Text>
          <TouchableOpacity
            style={styles.actionRow}
            onPress={async () => {
              try {
                await AsyncStorage.removeItem('smartstock_agent_tip_seen');
              } catch {}
              await replayOnboardingTour();
            }}
          >
            <Text style={styles.actionLabel}>Replay Tour</Text>
            <Text style={styles.actionArrow}>›</Text>
          </TouchableOpacity>
        </View>
        {/* System Info */}
        <View style={styles.infoCard}>
          <Text style={styles.infoTitle}>APPLICATION INFO</Text>
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>App Name</Text>
            <Text style={styles.infoValue}>SmartStock</Text>
          </View>
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>Version</Text>
            <Text style={styles.infoValue}>{Constants.expoConfig?.version ?? "1.2.1"} (Production Release)</Text>
          </View>
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>Database</Text>
            <Text style={styles.infoValue}>Google Firestore</Text>
          </View>
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>Package ID</Text>
            <Text style={styles.infoValue}>com.smartstock.app</Text>
          </View>
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>Organization ID</Text>
            <Text style={styles.infoValue}>{user?.org_id || '—'}</Text>
          </View>
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>Base Currency</Text>
            <Text style={styles.infoValue}>{currencyDisplay}</Text>
          </View>
          <TouchableOpacity style={styles.infoRow} onPress={() => setShowPrefCurrency(true)}>
            <Text style={styles.infoLabel}>Preferred Currency</Text>
            <Text style={[styles.infoValue, { color: '#FBBF24' }]}>
              {getCurrencyInfo(user?.preferredCurrency || currencyCode).code} ({getCurrencyInfo(user?.preferredCurrency || currencyCode).symbol}) ›
            </Text>
          </TouchableOpacity>
        </View>

        {/* Logout Button */}
        <TouchableOpacity 
          style={styles.logoutBtn} 
          onPress={handleLogout}
          activeOpacity={0.8}
        >
          <Text style={styles.logoutBtnText}>Sign Out</Text>
        </TouchableOpacity>
        <Text style={styles.versionFooter}>SmartStock v{Constants.expoConfig?.version ?? "1.2.1"}</Text>

        <Modal visible={showPrefCurrency} animationType="slide" onRequestClose={() => setShowPrefCurrency(false)}>
          <View style={[styles.container, { padding: 20, paddingTop: 48 }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <Text style={{ color: '#FDF6E9', fontSize: 18, fontWeight: '800' }}>Preferred Currency</Text>
              <TouchableOpacity onPress={() => setShowPrefCurrency(false)}>
                <Text style={{ color: '#FBBF24', fontWeight: '700' }}>Close</Text>
              </TouchableOpacity>
            </View>
            <TextInput
              value={prefSearch}
              onChangeText={setPrefSearch}
              placeholder="Search code, name, or country..."
              placeholderTextColor="#8AA99B"
              style={{ backgroundColor: '#1E3A30', color: '#fff', padding: 12, borderRadius: 10, marginBottom: 10 }}
            />
            <FlatList
              data={WORLD_CURRENCIES.filter((c) => {
                const q = prefSearch.trim().toLowerCase();
                return !q || c.code.toLowerCase().includes(q) || c.name.toLowerCase().includes(q) || c.country.toLowerCase().includes(q);
              })}
              keyExtractor={(it) => it.code}
              renderItem={({ item }) => (
                <TouchableOpacity
                  onPress={() => handleSelectPreferredCurrency(item)}
                  style={{ paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#1E3A30', flexDirection: 'row', justifyContent: 'space-between' }}
                >
                  <Text style={{ color: '#FDF6E9', fontSize: 14, fontWeight: '700' }}>{item.code} — {item.name}</Text>
                  <Text style={{ color: '#FBBF24', fontWeight: '800' }}>{item.symbol}</Text>
                </TouchableOpacity>
              )}
            />
          </View>
        </Modal>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#090D16',
  },
  header: {
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 14,
    backgroundColor: '#0F172A',
    borderBottomWidth: 1,
    borderBottomColor: '#1E293B',
  },
  title: {
    color: '#F8FAFC',
    fontSize: 22,
    fontWeight: '800',
  },
  content: {
    padding: 20,
  },
  userCard: {
    backgroundColor: '#0F172A',
    borderRadius: 16,
    padding: 24,
    alignItems: 'center',
    marginBottom: 20,
    borderWidth: 1,
    borderColor: '#1E293B',
  },
  avatarLogo: {
    width: 68,
    height: 68,
    borderRadius: 16,
    marginBottom: 12,
  },
  userName: {
    color: '#F8FAFC',
    fontSize: 18,
    fontWeight: '700',
  },
  userEmail: {
    color: '#94A3B8',
    fontSize: 13,
    marginTop: 2,
    marginBottom: 12,
  },
  badgeRow: {
    flexDirection: 'row',
    gap: 8,
    flexWrap: 'wrap',
    justifyContent: 'center',
  },
  roleBadge: {
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#64ffda',
    paddingVertical: 4,
    paddingHorizontal: 12,
    borderRadius: 8,
  },
  roleBadgeText: {
    color: '#64ffda',
    fontSize: 12,
    fontWeight: '700',
  },
  orgBadge: {
    backgroundColor: '#064E3B',
    paddingVertical: 4,
    paddingHorizontal: 12,
    borderRadius: 8,
  },
  orgBadgeText: {
    color: '#34D399',
    fontSize: 12,
    fontWeight: '700',
  },
  verificationRow: {
    marginTop: 14,
  },
  verifiedPill: {
    backgroundColor: 'rgba(52, 211, 153, 0.1)',
    borderWidth: 1,
    borderColor: '#059669',
    paddingVertical: 4,
    paddingHorizontal: 12,
    borderRadius: 12,
  },
  verifiedPillText: {
    color: '#34D399',
    fontSize: 11,
    fontWeight: '600',
  },
  unverifiedPill: {
    backgroundColor: 'rgba(245, 158, 11, 0.1)',
    borderWidth: 1,
    borderColor: '#D97706',
    paddingVertical: 5,
    paddingHorizontal: 12,
    borderRadius: 12,
  },
  unverifiedPillText: {
    color: '#FBBF24',
    fontSize: 11,
    fontWeight: '600',
  },
  infoCard: {
    backgroundColor: '#0F172A',
    borderRadius: 14,
    padding: 18,
    marginBottom: 20,
    borderWidth: 1,
    borderColor: '#1E293B',
  },
  infoTitle: {
    color: '#64748B',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
    marginBottom: 12,
  },
  actionRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
  },
  rowDivider: {
    height: 1,
    backgroundColor: '#1E293B',
    marginVertical: 4,
  },
  actionLabel: {
    color: '#64ffda',
    fontSize: 14,
    fontWeight: '600',
  },
  actionArrow: {
    color: '#64ffda',
    fontSize: 18,
    fontWeight: 'bold',
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#1E293B',
  },
  infoLabel: {
    color: '#94A3B8',
    fontSize: 13,
  },
  infoValue: {
    color: '#F1F5F9',
    fontSize: 13,
    fontWeight: '600',
  },
  logoutBtn: {
    backgroundColor: '#DC2626',
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
    marginBottom: 16,
  },
  logoutBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  versionFooter: {
    color: '#64748B',
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
    marginBottom: 32,
  },
});
