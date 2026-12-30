import React, { useEffect, useState, useRef, useCallback } from 'react';
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useRouter } from 'expo-router';

export const ONBOARDING_SEEN_KEY = 'smartstock_onboarding_seen';

type WalkthroughStep = {
  key: string;
  title: string;
  body: string;
  route?: string;
  nextLabel: string;
  skipLabel?: string;
  showBack?: boolean;
  tabArrow?: string;
};

const STEPS: WalkthroughStep[] = [
  { key: 'dashboard', title: '1. Dashboard', body: 'Your command center for low stock, expiry alerts, sales, and Quick Actions.', route: '/(tabs)/dashboard', nextLabel: 'Next', skipLabel: 'Skip tour', showBack: false },
  { key: 'add-product', title: '2. Add Product', body: 'Register products with photos, cost price (private), selling price, and expiry dates.', route: '/(tabs)/add-item', nextLabel: 'Next', skipLabel: 'Skip', showBack: true },
  { key: 'inventory', title: '3. Inventory', body: 'Search, filter by Low/Expired/Expiring, edit items, or bulk-publish to Marketplace.', route: '/(tabs)/inventory', nextLabel: 'Next', skipLabel: 'Skip', showBack: true },
  { key: 'pos-sell', title: '4. POS / Sell', body: 'Select items, adjust quantities, choose payment method, and tap POST SALE even offline.', route: '/(tabs)/pos', nextLabel: 'Next', skipLabel: 'Skip', showBack: true },
  { key: 'barcode', title: '5. Barcode & QR Scan', body: 'Scan product barcodes, SmartStock IDs, or the official app download QR code.', route: '/scan', nextLabel: 'Next', skipLabel: 'Skip', showBack: true },
  { key: 'customers', title: '6. Customers & Requests', body: 'Record customer requests and track outstanding balances.', route: '/(tabs)/requests', nextLabel: 'Next', skipLabel: 'Skip', showBack: true },
  { key: 'expenses-list', title: '7. Make a List / Expenses', body: 'Plan market restocking lists and track purchase expenses offline.', route: '/make-list', nextLabel: 'Next', skipLabel: 'Skip', showBack: true },
  { key: 'invoices-receipts', title: '8. Invoices & Receipts', body: 'Create drafts, issue invoices, record payment receipts, attach files, and export PDF/DOCX/XLSX.', route: '/documents', nextLabel: 'Next', skipLabel: 'Skip', showBack: true },
  { key: 'reports', title: '9. Reports & Orders', body: 'Review sales history, LPOs, and transaction logs.', route: '/(tabs)/orders', nextLabel: 'Next', skipLabel: 'Skip', showBack: true },
  { key: 'staff', title: '10. Staff & Company', body: 'Manage business profile, branches, and staff roles.', route: '/company-settings', nextLabel: 'Next', skipLabel: 'Skip', showBack: true },
  { key: 'marketplace-shop', title: '11. Marketplace Shop', body: 'Browse real published products from verified sellers and filter by category or area.', route: '/marketplace', nextLabel: 'Next', skipLabel: 'Skip', showBack: true },
  { key: 'cart-checkout', title: '12. Cart & Checkout Payment', body: 'Choose Pickup or Delivery and pay via Direct Bank Transfer, Pay on Pickup, or Pay on Delivery.', route: '/marketplace', nextLabel: 'Next', skipLabel: 'Skip', showBack: true },
  { key: 'my-store', title: '13. My Store', body: 'Create or edit your store profile, logo, city, area, and WhatsApp.', route: '/marketplace-store', nextLabel: 'Next', skipLabel: 'Skip', showBack: true },
  { key: 'add-listing-photos', title: '14. Add Listing Photos', body: 'Add up to 6 photos per listing from camera or gallery, or publish straight from Inventory.', route: '/marketplace-store', nextLabel: 'Next', skipLabel: 'Skip', showBack: true },
  { key: 'payment-setup', title: '15. Payment Setup', body: 'Add your bank or wallet payout details so buyers can send Direct Bank Transfers.', route: '/marketplace-store', nextLabel: 'Next', skipLabel: 'Skip', showBack: true },
  { key: 'seller-options', title: '16. Seller Options', body: 'Configure accepted payment methods, fulfilment options, delivery fee, dispatch time, and return policy.', route: '/marketplace-store', nextLabel: 'Next', skipLabel: 'Skip', showBack: true },
  { key: 'orders-buyer', title: '17. Orders (Buyer)', body: 'Track your purchases, copy seller bank details, and chat on WhatsApp.', route: '/marketplace', nextLabel: 'Next', skipLabel: 'Skip', showBack: true },
  { key: 'orders-seller', title: '18. Orders (Seller)', body: 'Manage incoming sales orders, update Preparing/Dispatched status, and verify delivery codes.', route: '/marketplace', nextLabel: 'Next', skipLabel: 'Skip', showBack: true },
  { key: 'confirm-payment', title: '19. Confirm Payment', body: 'Buyers tap "I Have Paid" with optional proof; sellers confirm "Payment Received" or reject with reason.', route: '/marketplace', nextLabel: 'Next', skipLabel: 'Skip', showBack: true },
  { key: 'confirm-receipt', title: '20. Confirm Receipt', body: 'Buyers tap "Item Received" or share their 6-digit code to complete the order and unlock ratings.', route: '/marketplace', nextLabel: 'Next', skipLabel: 'Skip', showBack: true },
  { key: 'report-appeal', title: '21. Report & Appeal', body: 'Report problems with photo evidence; reported users receive notice and can submit an appeal.', route: '/marketplace', nextLabel: 'Next', skipLabel: 'Skip', showBack: true },
  { key: 'currency', title: '22. Global Currency', body: 'Set your preferred currency on Profile or Company Settings without altering historical records.', route: '/company-settings', nextLabel: 'Next', skipLabel: 'Skip', showBack: true },
  { key: 'backup-sync', title: '23. Offline & Backup Sync', body: 'SmartStock works offline! Pending sales, invoices, and store edits sync automatically when online.', route: '/(tabs)/profile', nextLabel: 'Next', skipLabel: 'Skip', showBack: true },
  { key: 'profile', title: '24. Profile & User Guide', body: 'Replay this full User Guide anytime from Profile > User Guide.', route: '/(tabs)/profile', nextLabel: 'Finish Tour', showBack: true },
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
  const router = useRouter();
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
              Step {stepIndex + 1} of {STEPS.length}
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

          {current.route ? (
            <Pressable
              onPress={() => {
                const target = current.route!;
                setVisible(false);
                try {
                  router.push(target as any);
                } catch {}
              }}
              style={[styles.secondaryBtn, { marginBottom: 12, borderColor: '#F59E0B', backgroundColor: '#133A2E' }]}
              accessibilityRole="button"
            >
              <Text style={[styles.secondaryBtnText, { color: '#F59E0B' }]}>Open This Screen</Text>
            </Pressable>
          ) : null}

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
