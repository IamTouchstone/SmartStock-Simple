import React, { useEffect, useState, useRef, useCallback } from 'react';
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

export const ONBOARDING_SEEN_KEY = 'smartstock_onboarding_seen';

type WalkthroughStep = {
  key: string;
  title: string;
  body: string;
  nextLabel: string;
  skipLabel?: string;
  showBack?: boolean;
  tabArrow?: string;
};

const STEPS: WalkthroughStep[] = [
  {
    key: 'welcome',
    title: 'Welcome to SmartStock',
    body: "Your shop in your pocket. Let's take a 30-second tour.",
    nextLabel: 'Next',
    skipLabel: 'Skip tour',
    showBack: false,
  },
  {
    key: 'home',
    title: 'Home is your dashboard',
    body: 'See alerts, low stock, expired items, and sales at a glance.',
    nextLabel: 'Next',
    skipLabel: 'Skip',
    showBack: true,
    tabArrow: '↓ Look for the Home tab at the bottom left',
  },
  {
    key: 'quick-actions',
    title: 'Quick Actions get you there fast',
    body: 'Add Item, Market List, LPO, Requests, Shelf, Expiry, Activity, Company — tap one to jump straight there.',
    nextLabel: 'Next',
    skipLabel: 'Skip',
    showBack: true,
  },
  {
    key: 'stock',
    title: 'Stock is your catalogue',
    body: 'Search, filter by Low / Expired / Expiring, edit price, and check history.',
    nextLabel: 'Next',
    skipLabel: 'Skip',
    showBack: true,
    tabArrow: '↓ Look for the Stock tab next to Home',
  },
  {
    key: 'sell',
    title: 'Sell is your POS',
    body: 'Tap items, charge, and print a receipt. This is where money happens.',
    nextLabel: 'Next',
    skipLabel: 'Skip',
    showBack: true,
    tabArrow: '↓ Look for the center Sell button below',
  },
  {
    key: 'agent',
    title: 'Agent is your AI assistant',
    body: "Type or tap the mic to talk. Tap Interrupt anytime while it's speaking — it stops and listens to you.",
    nextLabel: 'Next',
    skipLabel: 'Skip',
    showBack: true,
    tabArrow: '↓ Look for the Agent tab below',
  },
  {
    key: 'me',
    title: 'Me is your settings',
    body: 'Change your shop name, currency, and logo in Company Settings.',
    nextLabel: 'Start using SmartStock',
    showBack: true,
    tabArrow: '↓ Look for the Me tab at the bottom right',
  },
];

const replayListeners = new Set<() => void>();

export async function replayOnboardingTour(): Promise<void> {
  try {
    await AsyncStorage.removeItem(ONBOARDING_SEEN_KEY);
  } catch {}
  replayListeners.forEach((listener) => {
    try {
      listener();
    } catch {}
  });
}

interface OnboardingWalkthroughProps {
  isLoggedIn: boolean;
  onComplete?: () => void;
}

export default function OnboardingWalkthrough({
  isLoggedIn,
  onComplete,
}: OnboardingWalkthroughProps) {
  const [visible, setVisible] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const checkedForSessionRef = useRef(false);

  useEffect(() => {
    const handleReplay = () => {
      checkedForSessionRef.current = true;
      setStepIndex(0);
      setVisible(true);
    };
    replayListeners.add(handleReplay);
    return () => {
      replayListeners.delete(handleReplay);
    };
  }, []);

  useEffect(() => {
    if (!isLoggedIn) {
      checkedForSessionRef.current = false;
      setVisible(false);
      return;
    }
    if (checkedForSessionRef.current) return;
    checkedForSessionRef.current = true;

    let cancelled = false;
    (async () => {
      try {
        const seen = await AsyncStorage.getItem(ONBOARDING_SEEN_KEY);
        if (!cancelled && seen !== '1') {
          setStepIndex(0);
          setVisible(true);
        }
      } catch {}
    })();

    return () => {
      cancelled = true;
    };
  }, [isLoggedIn]);

  const finishAndPersist = useCallback(async () => {
    setVisible(false);
    try {
      await AsyncStorage.setItem(ONBOARDING_SEEN_KEY, '1');
    } catch {}
    onComplete?.();
  }, [onComplete]);

  const handleNext = () => {
    if (stepIndex < STEPS.length - 1) {
      setStepIndex((prev) => prev + 1);
    } else {
      finishAndPersist();
    }
  };

  const handleBack = () => {
    if (stepIndex > 0) {
      setStepIndex((prev) => prev - 1);
    }
  };

  if (!isLoggedIn || !visible) {
    return null;
  }

  const current = STEPS[stepIndex];

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={finishAndPersist}
    >
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.topRow}>
            <Text style={styles.stepBadge}>
              {stepIndex + 1}/{STEPS.length}
            </Text>
            <Pressable
              onPress={finishAndPersist}
              style={styles.closeBtn}
              accessibilityRole="button"
              accessibilityLabel="Close tour"
            >
              <Text style={styles.closeBtnText}>✕</Text>
            </Pressable>
          </View>

          <Text style={styles.title}>{current.title}</Text>
          <Text style={styles.body}>{current.body}</Text>

          {current.tabArrow ? (
            <View style={styles.arrowBox}>
              <Text style={styles.arrowText}>{current.tabArrow}</Text>
            </View>
          ) : null}

          <View style={styles.actions}>
            <Pressable
              onPress={handleNext}
              style={styles.primaryBtn}
              accessibilityRole="button"
            >
              <Text style={styles.primaryBtnText}>{current.nextLabel}</Text>
            </Pressable>

            <View style={styles.secondaryRow}>
              {current.showBack ? (
                <Pressable
                  onPress={handleBack}
                  style={styles.secondaryBtn}
                  accessibilityRole="button"
                >
                  <Text style={styles.secondaryBtnText}>Back</Text>
                </Pressable>
              ) : null}

              {current.skipLabel ? (
                <Pressable
                  onPress={finishAndPersist}
                  style={styles.skipBtn}
                  accessibilityRole="button"
                >
                  <Text style={styles.skipBtnText}>{current.skipLabel}</Text>
                </Pressable>
              ) : null}
            </View>
          </View>

          <View style={styles.footer}>
            <View style={styles.dotsRow}>
              {STEPS.map((s, idx) => (
                <View
                  key={s.key}
                  style={[styles.dot, idx === stepIndex && styles.dotActive]}
                />
              ))}
            </View>
            <Text style={styles.progressText}>
              {stepIndex + 1}/{STEPS.length}
            </Text>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(11, 59, 46, 0.86)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  card: {
    width: '80%',
    maxWidth: 360,
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 20,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.25,
    shadowRadius: 16,
    elevation: 10,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  stepBadge: {
    color: '#0B3B2E',
    backgroundColor: '#ECFDF5',
    fontSize: 13,
    fontWeight: '800',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    overflow: 'hidden',
  },
  closeBtn: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 22,
  },
  closeBtnText: {
    color: '#475569',
    fontSize: 18,
    fontWeight: '700',
  },
  title: {
    color: '#0B3B2E',
    fontSize: 20,
    fontWeight: '800',
    marginBottom: 10,
  },
  body: {
    color: '#1E293B',
    fontSize: 15,
    lineHeight: 22,
    marginBottom: 14,
  },
  arrowBox: {
    backgroundColor: '#FEF3C7',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 14,
  },
  arrowText: {
    color: '#92400E',
    fontSize: 15,
    fontWeight: '700',
  },
  actions: {
    gap: 8,
  },
  primaryBtn: {
    minHeight: 46,
    backgroundColor: '#0B3B2E',
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  primaryBtnText: {
    color: '#FDF6E9',
    fontSize: 16,
    fontWeight: '800',
    textAlign: 'center',
  },
  secondaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 8,
  },
  secondaryBtn: {
    flex: 1,
    minHeight: 44,
    backgroundColor: '#F1F5F9',
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  secondaryBtnText: {
    color: '#0B3B2E',
    fontSize: 15,
    fontWeight: '700',
  },
  skipBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  skipBtnText: {
    color: '#64748B',
    fontSize: 15,
    fontWeight: '700',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 16,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
  },
  dotsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#CBD5E1',
  },
  dotActive: {
    width: 18,
    backgroundColor: '#0B3B2E',
  },
  progressText: {
    color: '#475569',
    fontSize: 13,
    fontWeight: '700',
  },
});
