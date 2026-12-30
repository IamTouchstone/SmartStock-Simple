import { Stack, useRouter, useSegments } from 'expo-router';
import { useEffect, useState, useRef } from 'react';
import * as SplashScreen from 'expo-splash-screen';
import * as Notifications from 'expo-notifications';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { onAuthStateChanged } from 'firebase/auth';
import app, { auth } from '../firebaseConfig';
import { startAutoSync, stopAutoSync } from '../services/syncService';
import { getAuthSession, registerPushToken, parseNotificationRoute } from '../services/inventoryService';
import OnboardingWalkthrough from '../components/OnboardingWalkthrough';

// Keep native splash screen visible until initial auth check completes
SplashScreen.preventAutoHideAsync().catch(() => {});

export default function RootLayout() {
  const router = useRouter();
  const segments = useSegments();
  const [isLoggedIn, setIsLoggedIn] = useState<boolean | null>(null);
  const authCheckedRef = useRef(false);
  const splashHiddenRef = useRef(false);

  const hideSplashOnce = () => {
    if (splashHiddenRef.current) return;
    splashHiddenRef.current = true;
    SplashScreen.hideAsync().catch(() => {});
  };

  useEffect(() => {
    let unsub = () => {};
    let cancelled = false;

    // Offline-first fast path: open cached session immediately without waiting on network
    getAuthSession()
      .then((sess) => {
        if (cancelled) return;
        if (sess?.user?.uid && !authCheckedRef.current) {
          authCheckedRef.current = true;
          setIsLoggedIn(true);
        }
      })
      .catch(() => {});

    try {
      if (!auth) {
        throw new Error('Firebase Auth instance is not available');
      }
      // Fast path: if Firebase already has a synchronous currentUser in memory
      if (auth.currentUser) {
        authCheckedRef.current = true;
        setIsLoggedIn(true);
      }
      unsub = onAuthStateChanged(
        auth,
        (user) => {
          authCheckedRef.current = true;
          if (user) {
            setIsLoggedIn(true);
          } else {
            // Only log out if no valid cached offline session exists
            getAuthSession()
              .then((sess) => {
                if (!cancelled) setIsLoggedIn(Boolean(sess?.user?.uid));
              })
              .catch(() => {
                if (!cancelled) setIsLoggedIn(false);
              });
          }
        },
        (error) => {
          console.error('[RootLayout] onAuthStateChanged error:', error);
          authCheckedRef.current = true;
          getAuthSession()
            .then((sess) => {
              if (!cancelled) setIsLoggedIn(Boolean(sess?.user?.uid));
            })
            .catch(() => {
              if (!cancelled) setIsLoggedIn(false);
            });
        }
      );
    } catch (e) {
      console.error('[RootLayout] Failed to subscribe to onAuthStateChanged:', e);
      authCheckedRef.current = true;
      setIsLoggedIn(false);
    }

    // Safety timeout: if auth hasn't responded in 2.5s, don't trap the user
    const timer = setTimeout(() => {
      if (!authCheckedRef.current) {
        console.warn('[RootLayout] Auth check timed out after 2.5s, checking cached session');
        authCheckedRef.current = true;
        getAuthSession()
          .then((sess) => {
            if (!cancelled) setIsLoggedIn(Boolean(sess?.user?.uid));
          })
          .catch(() => {
            if (!cancelled) setIsLoggedIn(false);
          });
      }
    }, 2500);

    return () => {
      cancelled = true;
      unsub();
      clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (isLoggedIn === null) return;
    const currentRoute = String(segments[0] || 'index');
    const isPublicRoute = currentRoute === 'share' || currentRoute.startsWith('share/') || currentRoute === 'lpo-public';
    const isAuthRoute = currentRoute === 'phone-login' || currentRoute === 'register';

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
    // Hide splash once target route is decided so user never sees a blank/spinner transition
    hideSplashOnce();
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
        <Stack.Screen name="documents" />
        <Stack.Screen name="marketplace" />
        <Stack.Screen name="marketplace-store" />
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
