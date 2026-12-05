import { doc, setDoc, getDoc } from 'firebase/firestore';
import { db } from '../firebaseConfig';

function buildHeaders(config: any): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config?.apiKey) headers['Authorization'] = `Bearer ${config.apiKey}`;
  if (config?.authHeader && config?.authToken) headers[config.authHeader] = config.authToken;
  return headers;
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 10000): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

async function testHttpConnection(config: any): Promise<boolean> {
  if (!config?.apiUrl) throw new Error('Missing URL/Key');
  if (!config?.apiKey) throw new Error('Missing URL/Key');
  const res = await fetchWithTimeout(String(config.apiUrl), { method: 'GET', headers: buildHeaders(config) });
  if (!res.ok) throw new Error(`Connection failed: HTTP ${res.status}`);
  return true;
}

async function notImplemented(adapterName: string): Promise<never> {
  throw new Error(`${adapterName} sync is not implemented. Provide its API spec (pull / push endpoints and payload format) to enable it.`);
}

export const ADAPTERS: any = {
  iclass: {
    name: 'Iclass Business Manager',
    id: 'iclass',
    testConnection: async (config: any) => {
      return testHttpConnection(config);
    },
    pullStock: async () => {
      return notImplemented('Iclass Business Manager');
    },
    pushStock: async () => {
      return notImplemented('Iclass Business Manager');
    }
  },
  zoho: {
    name: 'Zoho Inventory',
    id: 'zoho',
    testConnection: async (config: any) => {
      return testHttpConnection(config);
    },
    pullStock: async () => {
      return notImplemented('Zoho Inventory');
    },
    pushStock: async () => {
      return notImplemented('Zoho Inventory');
    }
  },
  odoo: {
    name: 'Odoo',
    id: 'odoo',
    testConnection: async (config: any) => {
      return testHttpConnection(config);
    },
    pullStock: async () => {
      return notImplemented('Odoo');
    },
    pushStock: async () => {
      return notImplemented('Odoo');
    }
  },
  custom: {
    name: 'Custom API (Any Software)',
    id: 'custom',
    testConnection: async (config: any) => {
      if (!config?.apiUrl && !config?.pullUrl && !config?.pushUrl) throw new Error('Missing URL/Key');
      const url = String(config.pullUrl || config.apiUrl || config.pushUrl);
      const res = await fetchWithTimeout(url, { method: 'GET', headers: buildHeaders(config) });
      if (!res.ok) throw new Error(`Connection failed: HTTP ${res.status}`);
      return true;
    },
    pullStock: async (config: any) => {
      if (!config?.pullUrl) throw new Error('Missing pull URL. Set pullUrl in Custom API config.');
      const res = await fetchWithTimeout(String(config.pullUrl), { method: 'GET', headers: buildHeaders(config) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `Pull failed: HTTP ${res.status}`);
      const list = Array.isArray(data) ? data : data?.products || data?.items || data?.stock || [];
      return list;
    },
    pushStock: async (config: any, products: any[]) => {
      if (!config?.pushUrl) throw new Error('Missing push URL. Set pushUrl in Custom API config.');
      const res = await fetchWithTimeout(String(config.pushUrl), { method: 'POST', headers: buildHeaders(config), body: JSON.stringify({ products: products || [] }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `Push failed: HTTP ${res.status}`);
      return true;
    }
  },
};

export async function saveIntegrationConfig(orgId: string, adapterId: string, config: any) {
  const ref = doc(db, 'integrations', `${orgId}_${adapterId}`);
  await setDoc(ref, { org_id: orgId, adapter_id: adapterId, ...config, updated_at: new Date().toISOString() }, { merge: true });
}

export async function getIntegrationConfig(orgId: string, adapterId: string) {
  const ref = doc(db, 'integrations', `${orgId}_${adapterId}`);
  const snap = await getDoc(ref);
  return snap.exists() ? snap.data() : null;
}