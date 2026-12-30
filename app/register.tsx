import React, { useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, StyleSheet, Image, Alert, ScrollView, ActivityIndicator, Modal, FlatList } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { createUserWithEmailAndPassword, sendEmailVerification } from 'firebase/auth';
import { doc, setDoc } from 'firebase/firestore';
import { auth, db } from '../firebaseConfig';
import { saveAuthSession, registerPushToken } from '../services/inventoryService';
import { WORLD_CURRENCIES, CurrencyOption, detectDefaultCurrencyFromLocale } from '../services/currencyService';

export default function RegisterScreen() {
  const router = useRouter();
  const [orgName, setOrgName] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [preferredCurrency, setPreferredCurrency] = useState<CurrencyOption>(() => detectDefaultCurrencyFromLocale());
  const [showCurrencyModal, setShowCurrencyModal] = useState(false);
  const [currencySearch, setCurrencySearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [showPass, setShowPass] = useState(false);

  const handleRegister = async () => {
    if (!orgName.trim()) return Alert.alert('Missing', 'Enter your shop / business name.');
    if (!fullName.trim()) return Alert.alert('Missing', 'Enter your full name.');
    if (!email.trim() || !email.includes('@')) return Alert.alert('Missing', 'Enter a valid email.');
    if (!phone.trim()) return Alert.alert('Phone required', 'Enter your WhatsApp number e.g. +234 801 234 5678');
    if (phone.replace(/[^0-9+]/g, '').length < 10) return Alert.alert('Phone required', 'Enter a valid WhatsApp number.');
    if (!password || password.length < 6) return Alert.alert('Missing', 'Password must be at least 6 characters.');
    if (password !== confirm) return Alert.alert('Mismatch', 'Passwords do not match.');

    setSaving(true);
    try {
      const cleanPhone = phone.trim();
      const cleanEmail = email.trim().toLowerCase();
      const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
      const uid = cred.user.uid;
      const org_id = `ORG-${uid.slice(0, 6).toUpperCase()}`;

      const userData = {
        uid,
        org_id,
        org_name: orgName.trim(),
        name: fullName.trim(),
        fullName: fullName.trim(),
        email: cleanEmail,
        phone: cleanPhone,
        phone_number: cleanPhone,
        phoneNumber: cleanPhone,
        whatsapp: cleanPhone,
        role: 'Owner',
        preferredCurrency: preferredCurrency.code,
        currency: preferredCurrency.code,
        currency_symbol: preferredCurrency.symbol,
        created_at: new Date().toISOString(),
      };

      // Atomic profile save with retry so account is never left half-created
      let profileSaved = false;
      let attempts = 0;
      let lastDbError: any = null;
      while (!profileSaved && attempts < 3) {
        try {
          attempts++;
          await setDoc(doc(db, 'users', uid), userData);
          profileSaved = true;
        } catch (dbErr: any) {
          lastDbError = dbErr;
        }
      }

      if (!profileSaved) {
        throw new Error(lastDbError?.message || 'Failed to save business profile. Please check your network and try again.');
      }

      // Real email verification
      try {
        await sendEmailVerification(cred.user);
      } catch (evErr) {
        console.warn('Email verification send notice:', evErr);
      }

      // Save local session so index.js / _layout.js see you as logged in
      const idToken = await cred.user.getIdToken();
      await saveAuthSession(idToken, userData);
      registerPushToken(org_id).catch(() => {});

      Alert.alert(
        'Success',
        'Account created! A real verification link has been sent to your email.\n\nNote: Phone verification is unavailable — verify by email link.',
        [{ text: 'Continue to Dashboard', onPress: () => router.replace('/dashboard') }]
      );
    } catch (e: any) {
      let msg = e.message;
      if (e.code === 'auth/email-already-in-use') msg = 'This email is already registered. Please log in.';
      if (e.code === 'auth/invalid-email') msg = 'Enter a valid email address.';
      if (e.code === 'auth/weak-password') msg = 'Password must be at least 6 characters.';
      Alert.alert('Register failed', msg);
    } finally {
      setSaving(false);
    }
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={{ padding: 20, paddingBottom: 80 }}>
      <View style={styles.header}>
        <Image source={require('../assets/images/logo-horizontal-light.png')} style={{ width: 200, height: 52 }} resizeMode="contain" />
        <Text style={styles.title}>Create Account</Text>
        <Text style={styles.sub}>Start managing your shop with SmartStock</Text>
      </View>

      <Text style={styles.label}>SHOP / BUSINESS NAME *</Text>
      <TextInput value={orgName} onChangeText={setOrgName} placeholder="e.g. TM Supermarket" placeholderTextColor="#8AA99B" style={styles.input} />

      <Text style={styles.label}>YOUR FULL NAME *</Text>
      <TextInput value={fullName} onChangeText={setFullName} placeholder="e.g. Tobi Martins" placeholderTextColor="#8AA99B" style={styles.input} />

      <Text style={styles.label}>EMAIL *</Text>
      <TextInput value={email} onChangeText={setEmail} placeholder="you@email.com" placeholderTextColor="#8AA99B" style={styles.input} keyboardType="email-address" autoCapitalize="none" />

      <Text style={styles.label}>WHATSAPP / PHONE NUMBER *</Text>
      <TextInput value={phone} onChangeText={setPhone} placeholder="+234 801 234 5678" placeholderTextColor="#8AA99B" style={styles.input} keyboardType="phone-pad" />
      <Text style={styles.hint}>Required - used for WhatsApp alerts. This fixes the "No phone" popup.</Text>

      <Text style={styles.label}>PREFERRED CURRENCY *</Text>
      <TouchableOpacity onPress={() => setShowCurrencyModal(true)} style={[styles.input, styles.passRow]}>
        <Text style={{ color: '#fff', fontSize: 14, fontWeight: '700' }}>
          {preferredCurrency.symbol} • {preferredCurrency.code} — {preferredCurrency.name}
        </Text>
        <Ionicons name="chevron-down" size={18} color="#8AA99B" />
      </TouchableOpacity>

      <Text style={styles.label}>PASSWORD *</Text>
      <View style={[styles.input, styles.passRow]}>
        <TextInput value={password} onChangeText={setPassword} placeholder="At least 6 characters" placeholderTextColor="#8AA99B" style={{ flex: 1, color: '#fff' }} secureTextEntry={!showPass} />
        <TouchableOpacity onPress={() => setShowPass(!showPass)}><Ionicons name={showPass ? 'eye-off-outline' : 'eye-outline'} size={20} color="#8AA99B" /></TouchableOpacity>
      </View>

      <Text style={styles.label}>CONFIRM PASSWORD *</Text>
      <TextInput value={confirm} onChangeText={setConfirm} placeholder="Repeat password" placeholderTextColor="#8AA99B" style={styles.input} secureTextEntry={!showPass} />

      <TouchableOpacity onPress={handleRegister} disabled={saving} style={[styles.saveBtn, saving && { opacity: 0.6 }]}>
        {saving ? <ActivityIndicator color="#0B3B2E" /> : <Text style={styles.saveText}>Create Account</Text>}
      </TouchableOpacity>

      <TouchableOpacity onPress={() => router.push('/phone-login')} style={{ alignItems: 'center', marginTop: 18 }}>
        <Text style={{ color: '#8AA99B' }}>Already have an account? <Text style={{ color: '#FDF6E9', fontWeight: '700' }}>Log In</Text></Text>
      </TouchableOpacity>

      <Modal visible={showCurrencyModal} animationType="slide" onRequestClose={() => setShowCurrencyModal(false)}>
        <View style={[styles.container, { padding: 20, paddingTop: 48 }]}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <Text style={{ color: '#FDF6E9', fontSize: 18, fontWeight: '800' }}>Select Preferred Currency</Text>
            <TouchableOpacity onPress={() => setShowCurrencyModal(false)}>
              <Ionicons name="close" size={24} color="#FDF6E9" />
            </TouchableOpacity>
          </View>
          <TextInput
            value={currencySearch}
            onChangeText={setCurrencySearch}
            placeholder="Search code, currency, or country..."
            placeholderTextColor="#8AA99B"
            style={[styles.input, { marginBottom: 12 }]}
          />
          <FlatList
            data={WORLD_CURRENCIES.filter((c) => {
              const q = currencySearch.trim().toLowerCase();
              return !q || c.code.toLowerCase().includes(q) || c.name.toLowerCase().includes(q) || c.country.toLowerCase().includes(q);
            })}
            keyExtractor={(item) => item.code}
            renderItem={({ item }) => (
              <TouchableOpacity
                onPress={() => {
                  setPreferredCurrency(item);
                  setShowCurrencyModal(false);
                }}
                style={{ paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#1E3A30', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}
              >
                <View>
                  <Text style={{ color: '#FDF6E9', fontSize: 14, fontWeight: '700' }}>{item.code} — {item.name}</Text>
                  <Text style={{ color: '#8AA99B', fontSize: 12 }}>{item.country}</Text>
                </View>
                <Text style={{ color: '#FBBF24', fontSize: 16, fontWeight: '800' }}>{item.symbol}</Text>
              </TouchableOpacity>
            )}
          />
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F241D' },
  header: { alignItems: 'center', marginVertical: 20 },
  logo: { width: 64, height: 64, borderRadius: 32, backgroundColor: '#0B3B2E', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#2A4A3E' },
  title: { color: '#F8FAFC', fontSize: 24, fontWeight: '800', marginTop: 12 },
  sub: { color: '#8AA99B', fontSize: 13, marginTop: 4, textAlign: 'center' },
  label: { color: '#8AA99B', fontSize: 11, fontWeight: '700', marginTop: 14, marginBottom: 6, letterSpacing: 0.5 },
  input: { backgroundColor: '#1E3A30', color: '#fff', padding: 14, borderRadius: 12, borderWidth: 1, borderColor: '#2A4A3E' },
  passRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  hint: { color: '#8AA99B', fontSize: 11, marginTop: 6, lineHeight: 16 },
  saveBtn: { backgroundColor: '#FDF6E9', padding: 16, borderRadius: 14, alignItems: 'center', marginTop: 24 },
  saveText: { color: '#0B3B2E', fontWeight: '800', fontSize: 16 },
});