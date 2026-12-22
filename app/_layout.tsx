import { Stack, useRouter, useSegments } from 'expo-router';
import { useEffect, useState, useRef } from 'react';
import * as SplashScreen from 'expo-splash-screen';
import * as Notifications from 'expo-notifications';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { onAuthStateChanged } from 'firebase/auth';
import app, { auth } from '../firebaseConfig';
import { startAutoSync, stopAutoSync } from '../services/syncService';
import { registerPushToken, parseNotificationRoute } from '../services/inventoryService';
import OnboardingWalkthrough from '../components/OnboardingWalkthrough';

export default function RootLayout() {
  const router = useRouter();
  const segments = useSegments();
  const [isLoggedIn, setIsLoggedIn] = useState<boolean | null>(null);
  const authCheckedRef = useRef(false);

  useEffect(() => {
    // Immediately hide native splash so splash never blocks on network/Firebase
    SplashScreen.hideAsync().catch(() => {});

    console.log('[RootLayout] Firebase app loaded, initializing auth listener...');
    let unsub = () => {};

    try {
      if (!auth) {
        throw new Error('Firebase Auth instance is not available');
      }
      unsub = onAuthStateChanged(
        auth,
        (user) => {
          console.log('[RootLayout] onAuthStateChanged fired, loggedIn:', !!user);
          authCheckedRef.current = true;
          setIsLoggedIn(!!user);
        },
        (error) => {
          console.error('[RootLayout] onAuthStateChanged error:', error);
          authCheckedRef.current = true;
          setIsLoggedIn(false);
        }
      );
    } catch (e) {
      console.error('[RootLayout] Failed to subscribe to onAuthStateChanged:', e);
      authCheckedRef.current = true;
      setIsLoggedIn(false);
    }

    // Safety timeout: if auth hasn't responded in 3.5s, don't trap the user
    const timer = setTimeout(() => {
      if (!authCheckedRef.current) {
        console.warn('[RootLayout] Auth check timed out after 3.5s, defaulting to loggedOut');
        authCheckedRef.current = true;
        setIsLoggedIn(false);
      }
    }, 3500);

    return () => {
      unsub();
      clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (isLoggedIn === null) return;
    const currentRoute = String(segments[0] || 'index');
    const isPublicRoute = currentRoute === 'share' || currentRoute.startsWith('share/') || currentRoute === 'lpo-public';
    const isAuthRoute = currentRoute === 'phone-login' || currentRoute === 'register';

    console.log(`[RootLayout] Routing check: route=${currentRoute}, loggedIn=${isLoggedIn}`);

    if (!isLoggedIn && !isAuthRoute && !isPublicRoute) {
      stopAutoSync();
      router.replace('/phone-login');
    } else if (isLoggedIn) {
      startAutoSync();
      registerPushToken().catch(() => {});
      if (isAuthRoute || currentRoute === 'index') {
        router.replace('/dashboard');
      }
    }
  }, [isLoggedIn, segments]);

  useEffect(() => {
    const navigateFromNotification = (response: Notifications.NotificationResponse | null | undefined) => {
      const data = response?.notification?.request?.content?.data;
      if (!data) return;
      const target = parseNotificationRoute(data);
      if (target.params) {
        router.push({ pathname: target.pathname as any, params: target.params });
      } else {
        router.push(target.pathname as any);
      }
    };

    Notifications.getLastNotificationResponseAsync()
      .then((res) => { if (res) navigateFromNotification(res); })
      .catch(() => {});

    const sub = Notifications.addNotificationResponseReceivedListener((res) => {
      navigateFromNotification(res);
    });
    return () => {
      sub.remove();
    };
  }, [router]);

  const currentRoute = String(segments[0] || 'index');
  const isAuthRoute = currentRoute === 'phone-login' || currentRoute === 'register';
  const isPublicRoute = currentRoute === 'share' || currentRoute.startsWith('share/') || currentRoute === 'lpo-public';
  const canShowOnboarding = isLoggedIn === true && !isAuthRoute && !isPublicRoute && currentRoute !== 'index';

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <Stack id="root" screenOptions={{ headerShown: false }}>
        <Stack.Screen name="index" />
        <Stack.Screen name="phone-login" />
        <Stack.Screen name="register" />
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="notifications" />
        <Stack.Screen name="notification-settings" />
        <Stack.Screen name="shared-files" />
        <Stack.Screen name="scan" />
        <Stack.Screen name="make-list" />
        <Stack.Screen name="share/[token]" />
      </Stack>
      <OnboardingWalkthrough
        isLoggedIn={canShowOnboarding}
        onComplete={() => {
          const activeTab = (segments as string[])[1];
          if (segments[0] !== '(tabs)' || activeTab !== 'dashboard') {
            router.navigate('/dashboard');
          }
        }}
      />
    </SafeAreaProvider>
  );
}
