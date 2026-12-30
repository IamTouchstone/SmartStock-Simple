import React, { useState, useCallback } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  TextInput,
  StyleSheet,
  Alert,
  ActivityIndicator,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useRouter, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import {
  MarketplaceReportRecord,
  fetchAdminReports,
  reviewAdminReport,
} from '../services/marketplaceService';

const ADMIN_STATES: Array<'Under Review' | 'Resolved' | 'Dismissed' | 'Action Taken'> = [
  'Under Review',
  'Resolved',
  'Dismissed',
  'Action Taken',
];

const ADMIN_ACTIONS = [
  { key: 'NONE', label: 'No Store Action' },
  { key: 'WARN', label: 'Warn' },
  { key: 'RESTRICT_SELLING', label: 'Restrict Selling' },
  { key: 'SUSPEND_STORE', label: 'Suspend Store' },
  { key: 'CONFIRM_SCAM_ALERT', label: 'Confirm Scam Alert' },
  { key: 'CLEAR_SCAM_ALERT', label: 'Clear Scam Alert' },
];

export default function AdminReportsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [loading, setLoading] = useState(true);
  const [reports, setReports] = useState<MarketplaceReportRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadReports = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await fetchAdminReports();
    setLoading(false);
    if (!res.success) {
      setError(res.error || 'Admin access required.');
      return;
    }
    setReports(res.reports);
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadReports();
    }, [loadReports])
  );

  const handleReview = async (
    rep: MarketplaceReportRecord,
    status: 'Under Review' | 'Resolved' | 'Dismissed' | 'Action Taken',
    action: string
  ) => {
    if (busyId) return;
    setBusyId(rep.id);
    const res = await reviewAdminReport({
      reportId: rep.id,
      status,
      action,
      adminNote: notes[rep.id] || '',
    });
    setBusyId(null);
    if (!res.success || !res.report) {
      Alert.alert('Review Failed', res.error || 'Could not update report.');
      return;
    }
    setReports((prev) => prev.map((r) => (r.id === rep.id ? res.report! : r)));
    Alert.alert('Updated', `Report marked ${status} (${action}).`);
  };

  return (
    <View style={styles.container}>
      <StatusBar style="light" />
      <View style={[styles.header, { paddingTop: Math.max(insets.top, 14) + 6 }]}>
        <TouchableOpacity onPress={() => router.back()} style={styles.iconBtn}>
          <Ionicons name="arrow-back" size={20} color="#FDF6E9" />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Admin Reports & Scam Review</Text>
        <TouchableOpacity onPress={loadReports} style={styles.iconBtn}>
          <Ionicons name="refresh" size={18} color="#F59E0B" />
        </TouchableOpacity>
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color="#F59E0B" />
        </View>
      ) : error ? (
        <View style={styles.center}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: Math.max(insets.bottom, 20) + 20 }}>
          {reports.length === 0 ? (
            <Text style={styles.meta}>No marketplace reports found.</Text>
          ) : (
            reports.map((rep) => (
              <View key={rep.id} style={styles.card}>
                <Text style={styles.title}>{rep.category.toUpperCase()} • {rep.status}</Text>
                <Text style={styles.meta}>Store: {rep.storeId || '-'} • Order: {rep.orderReference || rep.orderId || '-'}</Text>
                <Text style={styles.body}>{rep.description}</Text>
                {rep.appealText ? (
                  <View style={styles.appealBox}>
                    <Text style={styles.appealLabel}>APPEAL SUBMITTED</Text>
                    <Text style={styles.body}>{rep.appealText}</Text>
                  </View>
                ) : null}
                <TextInput
                  style={styles.input}
                  value={notes[rep.id] ?? rep.adminNote ?? ''}
                  onChangeText={(t) => setNotes((p) => ({ ...p, [rep.id]: t }))}
                  placeholder="Admin review note..."
                  placeholderTextColor="#8AA99B"
                />
                <View style={styles.chipRow}>
                  {ADMIN_STATES.map((st) => (
                    <TouchableOpacity
                      key={st}
                      disabled={busyId === rep.id}
                      onPress={() => handleReview(rep, st, rep.adminAction || 'NONE')}
                      style={styles.chip}
                    >
                      <Text style={styles.chipText}>{st}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <View style={styles.chipRow}>
                  {ADMIN_ACTIONS.map((act) => (
                    <TouchableOpacity
                      key={act.key}
                      disabled={busyId === rep.id}
                      onPress={() =>
                        handleReview(
                          rep,
                          act.key === 'NONE' ? 'Resolved' : 'Action Taken',
                          act.key
                        )
                      }
                      style={[
                        styles.chip,
                        act.key === 'CONFIRM_SCAM_ALERT' && { borderColor: '#EF4444', backgroundColor: '#7F1D1D' },
                      ]}
                    >
                      <Text style={styles.chipText}>{act.label}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            ))
          )}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#090D16' },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingBottom: 12, backgroundColor: '#0B3B2E' },
  iconBtn: { width: 36, height: 36, borderRadius: 10, backgroundColor: '#1E3A30', alignItems: 'center', justifyContent: 'center' },
  headerTitle: { color: '#FDF6E9', fontSize: 16, fontWeight: '800' },
  errorText: { color: '#FCA5A5', fontSize: 14, textAlign: 'center' },
  card: { backgroundColor: '#111827', borderRadius: 14, padding: 14, marginBottom: 12, borderWidth: 1, borderColor: '#1E293B' },
  title: { color: '#F59E0B', fontSize: 13, fontWeight: '800' },
  meta: { color: '#94A3B8', fontSize: 12, marginTop: 4 },
  body: { color: '#F8FAFC', fontSize: 13, marginTop: 6 },
  appealBox: { backgroundColor: '#0F172A', padding: 10, borderRadius: 10, marginTop: 8, borderWidth: 1, borderColor: '#334155' },
  appealLabel: { color: '#38BDF8', fontSize: 11, fontWeight: '800' },
  input: { backgroundColor: '#0F172A', color: '#F8FAFC', borderWidth: 1, borderColor: '#334155', borderRadius: 10, padding: 10, fontSize: 13, marginTop: 10 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  chip: { backgroundColor: '#1E293B', borderWidth: 1, borderColor: '#334155', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 },
  chipText: { color: '#FDF6E9', fontSize: 11, fontWeight: '700' },
});
