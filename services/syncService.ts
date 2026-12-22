import { AppState, AppStateStatus } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { getAuthSession } from './inventoryService';
import {
  getPendingOutbox,
  markOutboxDone,
  markOutboxFailed,
  getLastSyncAtForOrg,
  setLastSyncAtForOrg,
  saveProductsLocal,
} from './localDb';

const BACKEND_URL = 'https://smartstock-simple-backend.vercel.app';
const MAX_RETRY_ATTEMPTS = 10;

export type SyncState = 'idle' | 'offline' | 'syncing' | 'synced' | 'error';
export type SyncStatus = {
  state: SyncState;
  pendingCount: number;
  lastSyncedAt: string | null;
  lastError: string | null;
};

let currentSyncStatus: SyncStatus = {
  state: 'idle',
  pendingCount: 0,
  lastSyncedAt: null,
  lastError: null,
};
const syncStatusListeners = new Set<(status: SyncStatus) => void>();

function emitSyncStatus(patch: Partial<SyncStatus>) {
  currentSyncStatus = { ...currentSyncStatus, ...patch };
  syncStatusListeners.forEach((fn) => {
    try { fn(currentSyncStatus); } catch {}
  });
}

export function getSyncStatus(): SyncStatus {
  return currentSyncStatus;
}

export function subscribeSyncStatus(listener: (status: SyncStatus) => void): () => void {
  syncStatusListeners.add(listener);
  try { listener(currentSyncStatus); } catch {}
  return () => {
    syncStatusListeners.delete(listener);
  };
}

let activeSyncPromise: Promise<{ success: boolean; offline?: boolean; pushed?: number; failed?: number; pulled?: number; error?: string }> | null = null;
let stopListeners: (() => void) | null = null;

async function isOnline(): Promise<boolean> {
  try {
    const state = await NetInfo.fetch();
    return !!state.isConnected && state.isInternetReachable !== false;
  } catch {
    return true;
  }
}

function isPermanentClientError(status: number, errorMsg?: string): boolean {
  if (status === 400 || status === 409 || status === 422) return true;
  if (status === 404 && ['PRODUCT_NOT_FOUND', 'SUPPLY_NOT_FOUND', 'RECEIPT_NOT_FOUND'].includes(String(errorMsg || ''))) {
    return true;
  }
  if (status === 403 && ['WRONG_ORG', 'WRONG_BRANCH', 'NOT_YOUR_PO', 'NOT_INTENDED_BUYER'].includes(String(errorMsg || ''))) {
    return true;
  }
  return false;
}

export async function pushOutbox(orgId: string): Promise<{ pushed: number; failed: number }> {
  const pending = await getPendingOutbox();
  if (pending.length === 0) return { pushed: 0, failed: 0 };
  const { token } = await getAuthSession();
  let pushed = 0;
  let failed = 0;

  for (const item of pending) {
    if (item.org_id && item.org_id !== orgId) continue;
    if (!item.endpoint || typeof item.endpoint !== 'string' || !item.endpoint.startsWith('/api/')) {
      await markOutboxDone(item.id);
      continue;
    }
    if (!item.payload || typeof item.payload !== 'object') {
      await markOutboxDone(item.id);
      continue;
    }
    if ((Number(item.attempts) || 0) >= MAX_RETRY_ATTEMPTS) {
      failed++;
      continue;
    }
    const payload = { ...item.payload, clientId: item.payload.clientId || item.clientId || item.id };
    try {
      const res = await fetch(`${BACKEND_URL}${item.endpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && (data?.ok || data?.success || data?.deduped || data?.alreadyReceived)) {
        await markOutboxDone(item.id);
        pushed++;
      } else if (isPermanentClientError(res.status, data?.error)) {
        // Poison pill protection: prevent permanent 4xx errors from blocking subsequent queued items
        await markOutboxFailed(item.id, `PERMANENT_${res.status}: ${data?.error || 'Rejected'}`);
        await markOutboxDone(item.id);
        failed++;
      } else {
        await markOutboxFailed(item.id, data?.error || `HTTP ${res.status}`);
        failed++;
        if (res.status === 401) break; // Token expired; stop until re-auth
      }
    } catch (e: any) {
      await markOutboxFailed(item.id, e?.message || 'Network failed');
      failed++;
      break;
    }
  }
  return { pushed, failed };
}

async function pullDelta(orgId: string): Promise<{ pulled: number }> {
  const { token } = await getAuthSession();
  const since = await getLastSyncAtForOrg(orgId);
  const res = await fetch(`${BACKEND_URL}/api/inventory/list`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ org_id: orgId, since }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `Pull failed (${res.status})`);
  const products = data?.products || [];
  if (products.length > 0) await saveProductsLocal(orgId, products);
  await setLastSyncAtForOrg(orgId, new Date().toISOString());
  return { pulled: products.length };
}

export async function syncAll(): Promise<{ success: boolean; offline?: boolean; pushed?: number; failed?: number; pulled?: number; error?: string }> {
  if (activeSyncPromise) return activeSyncPromise;
  activeSyncPromise = (async () => {
    try {
      const online = await isOnline();
      if (!online) {
        const pending = await getPendingOutbox().catch(() => []);
        emitSyncStatus({ state: 'offline', pendingCount: pending.length, lastError: null });
        return { success: false, offline: true, error: 'Offline - saved locally, will sync when online.' };
      }
      const { user } = await getAuthSession();
      const orgId = user?.org_id || '';
      if (!orgId) return { success: false, error: 'Not logged in.' };
      emitSyncStatus({ state: 'syncing', lastError: null });
      const push = await pushOutbox(orgId);
      const pull = await pullDelta(orgId);
      const remaining = await getPendingOutbox().catch(() => []);
      if (push.failed > 0 && remaining.length > 0) {
        emitSyncStatus({
          state: 'error',
          pendingCount: remaining.length,
          lastError: `${push.failed} pending item(s) failed to sync`,
        });
      } else {
        emitSyncStatus({
          state: 'synced',
          pendingCount: remaining.length,
          lastSyncedAt: new Date().toISOString(),
          lastError: null,
        });
      }
      return { success: true, pushed: push.pushed, failed: push.failed, pulled: pull.pulled };
    } catch (e: any) {
      const pending = await getPendingOutbox().catch(() => []);
      emitSyncStatus({ state: 'error', pendingCount: pending.length, lastError: e?.message || 'Sync failed.' });
      return { success: false, error: e?.message || 'Sync failed.' };
    } finally {
      activeSyncPromise = null;
    }
  })();
  return activeSyncPromise;
}

export async function syncOutboxOnly(): Promise<{ success: boolean; offline?: boolean; pushed?: number; failed?: number; error?: string }> {
  try {
    const online = await isOnline();
    if (!online) return { success: false, offline: true, error: 'Offline.' };
    const { user } = await getAuthSession();
    const orgId = user?.org_id || '';
    if (!orgId) return { success: false, error: 'Not logged in.' };
    const push = await pushOutbox(orgId);
    return { success: true, pushed: push.pushed, failed: push.failed };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Sync failed.' };
  }
}

/**
 * Starts foreground, reconnection, and periodic Outbox sync listeners.
 */
export function startAutoSync(onSynced?: (res: { pushed?: number; pulled?: number }) => void): () => void {
  if (stopListeners) stopListeners();
  let wasConnected = true;

  const trigger = () => {
    syncAll()
      .then((res) => {
        if (res.success && ((res.pushed || 0) > 0 || (res.pulled || 0) > 0)) {
          onSynced?.(res);
        }
      })
      .catch(() => {});
  };

  trigger();

  const unsubNet = NetInfo.addEventListener((state) => {
    const connected = !!state.isConnected && state.isInternetReachable !== false;
    if (!connected) {
      emitSyncStatus({ state: 'offline' });
    } else if (!wasConnected) {
      trigger();
    }
    wasConnected = connected;
  });

  const appStateSub = AppState.addEventListener('change', (nextState: AppStateStatus) => {
    if (nextState === 'active') {
      trigger();
    }
  });

  const intervalId = setInterval(() => {
    if (AppState.currentState === 'active') {
      syncOutboxOnly().catch(() => {});
    }
  }, 60000);

  const stop = () => {
    unsubNet();
    appStateSub.remove();
    clearInterval(intervalId);
    if (stopListeners === stop) stopListeners = null;
  };
  stopListeners = stop;
  return stop;
}

export function stopAutoSync(): void {
  if (stopListeners) stopListeners();
}
