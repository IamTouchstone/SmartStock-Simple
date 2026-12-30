// services/historyService.ts
// Writes Time History via Vercel so Inventory > History modal can show it.
// Kept compatible with existing calls: logProductHistory(orgId, { action, productName, sku, details })
import { getAuthSession } from './inventoryService';
import { addToOutbox } from './localDb';

const BACKEND_URL = 'https://smartstock-simple-backend.vercel.app';

type HistoryEntry = {
  action?: string;
  productName?: string;
  product_name?: string;
  sku?: string;
  details?: string;
  [key: string]: any;
};

export const logProductHistory = async (orgIdOrProductId: string, entry: HistoryEntry | any): Promise<{ success: boolean; offline?: boolean }> => {
  if (!orgIdOrProductId) return { success: false };
  try {
    const e = entry || {};
    const orgId = e.org_id || e.orgId || orgIdOrProductId;
    const productName = e.productName || e.product_name || e.name || '';
    const action = e.action || e.type || 'UPDATED';
    const sku = e.sku || e.productId || '';
    const details = e.details || e.message || (typeof e.changes === 'string' ? e.changes : JSON.stringify(e.changes || e).slice(0, 500));

    const { token } = await getAuthSession();
    const payload: any = {
      org_id: orgId,
      action,
      productName,
      product_name: productName,
      sku,
      details,
      clientId: e.clientId || `hist-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`,
      created_at: new Date().toISOString(),
    };

    try {
      const res = await fetch(`${BACKEND_URL}/api/history/log`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && (data?.ok || data?.success || data?.deduped)) return { success: true };
      throw new Error(data?.error || `HTTP ${res.status}`);
    } catch (err) {
      // Offline - queue, syncService will replay to /api/history/log
      await addToOutbox(orgId, '/api/history/log', payload, payload.clientId);
      return { success: true, offline: true };
    }
  } catch (err) {
    console.log('history log failed', err);
    return { success: false };
  }
};

export const getProductHistory = async (orgId: string): Promise<any[]> => {
  try {
    const { token } = await getAuthSession();
    const res = await fetch(`${BACKEND_URL}/api/history/list`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ org_id: orgId }),
    });
    const data = await res.json().catch(() => ({}));
    const raw = (data?.history || data?.items || []) as any[];
    // FIX: /api/history/list now merges product_history + expiry_history.
    // Activity History must show product actions only — disposals always have qty_expired, product logs never do.
    const list = raw.filter((r) => r.qty_expired === undefined && r.qtyExpired === undefined);
    list.sort((a, b) => String(b.created_at || b.disposed_at || '').localeCompare(String(a.created_at || a.disposed_at || '')));
    return list;
  } catch {
    return [];
  }
};

export interface ActivityChange {
  field: string;
  oldValue: string | null;
  newValue: string | null;
}

export interface ActivityRecord {
  id: string;
  orgId: string;
  actorUid: string;
  actorName: string;
  actorRole: string;
  module: string;
  action: string;
  entityType: string;
  entityId: string;
  entityTitle: string;
  summary: string;
  changes: ActivityChange[];
  visibility: 'private' | 'org' | 'public';
  createdAt: string;
}

export function formatActivityDateTime(iso?: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  const formatted = d.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
  const diffMin = Math.floor((Date.now() - d.getTime()) / 60000);
  if (diffMin >= 0 && diffMin < 1) return `${formatted} (Just now)`;
  if (diffMin >= 1 && diffMin < 60) return `${formatted} (${diffMin}m ago)`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr >= 1 && diffHr < 24) return `${formatted} (${diffHr}h ago)`;
  return formatted;
}

export async function fetchActivityHistory(params?: {
  module?: string;
  search?: string;
  dateRange?: 'today' | 'week' | 'month' | 'all';
  limit?: number;
  cursorCreatedAt?: string | null;
}): Promise<{ success: boolean; items: ActivityRecord[]; hasMore: boolean; nextCursor: string | null; error?: string }> {
  try {
    const { token } = await getAuthSession();
    if (!token) return { success: false, items: [], hasMore: false, nextCursor: null, error: 'Session expired. Please log in again.' };
    const res = await fetch(`${BACKEND_URL}/api/activity/list`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        module: params?.module || 'All',
        search: params?.search || '',
        dateRange: params?.dateRange || 'all',
        limit: params?.limit || 50,
        ...(params?.cursorCreatedAt ? { cursorCreatedAt: params.cursorCreatedAt } : {}),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && Array.isArray(data?.items)) {
      return {
        success: true,
        items: data.items,
        hasMore: Boolean(data.hasMore),
        nextCursor: data.nextCursor || null,
      };
    }
    return { success: false, items: [], hasMore: false, nextCursor: null, error: data?.error || 'Could not load activity.' };
  } catch {
    return { success: false, items: [], hasMore: false, nextCursor: null, error: 'Could not load activity.' };
  }
}

export async function fetchEntityHistory(
  entityType: string,
  entityId: string
): Promise<{ success: boolean; items: ActivityRecord[]; error?: string }> {
  try {
    const { token } = await getAuthSession();
    if (!token) return { success: false, items: [], error: 'Session expired. Please log in again.' };
    const res = await fetch(`${BACKEND_URL}/api/activity/entity`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ entityType, entityId }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && Array.isArray(data?.items)) {
      return { success: true, items: data.items };
    }
    return { success: false, items: [], error: data?.error || 'Could not load history.' };
  } catch {
    return { success: false, items: [], error: 'Could not load history.' };
  }
}