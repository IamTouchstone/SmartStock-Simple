import React, { useEffect, useState } from 'react';
import { View, Image, StyleSheet, Text, TouchableOpacity } from 'react-native';
import { useRouter } from 'expo-router';

/**
 * Branded entry route matching the native splash screen (#0B3B2E).
 * RootLayout owns the single Firebase auth listener and redirects straight to
 * /dashboard or /phone-login, so no duplicate listener or full-screen spinner runs here.
 */
export default function IndexScreen() {
  const router = useRouter();
  const [takingLong, setTakingLong] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setTakingLong(true);
    }, 4000);
    return () => clearTimeout(timer);
  }, []);

  return (
    <View style={styles.container}>
      <Image
        source={require('../assets/images/icon-192.png')}
        style={styles.logo}
        resizeMode="contain"
      />
      {takingLong && (
        <View style={styles.fallbackBox}>
          <Text style={styles.fallbackText}>Taking longer than expected</Text>
          <TouchableOpacity
            style={styles.retryBtn}
            onPress={() => router.replace('/phone-login')}
          >
            <Text style={styles.retryText}>Continue</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0B3B2E',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  logo: {
    width: 96,
    height: 96,
    borderRadius: 20,
  },
  fallbackBox: {
    marginTop: 24,
    alignItems: 'center',
  },
  fallbackText: {
    color: '#8AA99B',
    fontSize: 14,
    marginBottom: 14,
    textAlign: 'center',
  },
  retryBtn: {
    backgroundColor: '#0F241D',
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#2A4A3E',
  },
  retryText: {
    color: '#FDF6E9',
    fontWeight: '700',
    fontSize: 15,
  },
});
