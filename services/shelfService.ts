import { collection, doc, setDoc, getDocs, query, where, orderBy } from 'firebase/firestore';
import { db } from '../firebaseConfig';
import { getLocalDb } from './localDb';

export const SHELF_LOCATIONS = ['Front Shelf', 'Counter Display', 'Promo Table', 'Back Shelf', 'Window Display', 'Fridge', 'Storage Shelf'];

export type ShelfPlacement = {
  id: string;
  org_id: string;
  productId: string;
  productName: string;
  sku: string;
  barcode: string;
  qty: number;
  shelfLocation: string;
  staffName: string;
  notes: string;
  type: 'PLACED' | 'REMOVED';
  placedAt: string;
  clientId?: string;
};

export type PlaceOnShelfInput = {
  org_id: string;
  productId: string;
  productName: string;
  sku: string;
  barcode: string;
  qty: number;
  shelfLocation: string;
  staffName: string;
  notes: string;
  clientId?: string;
  placedAt?: string;
};

async function ensureTable(): Promise<void> {
  const dbLocal = await getLocalDb();
  await dbLocal.execAsync(`CREATE TABLE IF NOT EXISTS shelf_history (id TEXT PRIMARY KEY, org_id TEXT, productId TEXT, productName TEXT, sku TEXT, barcode TEXT, qty REAL, shelfLocation TEXT, staffName TEXT, notes TEXT, type TEXT, placedAt TEXT, clientId TEXT)`);
}

async function saveLocal(row: ShelfPlacement): Promise<void> {
  await ensureTable();
  const dbLocal = await getLocalDb();
  await dbLocal.runAsync(
    'INSERT OR IGNORE INTO shelf_history (id, org_id, productId, productName, sku, barcode, qty, shelfLocation, staffName, notes, type, placedAt, clientId) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [row.id, row.org_id, row.productId, row.productName, row.sku, row.barcode, row.qty, row.shelfLocation, row.staffName, row.notes, row.type, row.placedAt, row.clientId || row.id]
  );
}

async function getLocalHistory(orgId: string): Promise<ShelfPlacement[]> {
  try {
    await ensureTable();
    const dbLocal = await getLocalDb();
    const rows: any[] = await dbLocal.getAllAsync('SELECT * FROM shelf_history WHERE org_id = ? ORDER BY placedAt DESC', [orgId]);
    return rows.map((r: any) => ({
      id: String(r.id || ''),
      org_id: String(r.org_id || ''),
      productId: String(r.productId || ''),
      productName: String(r.productName || ''),
      sku: String(r.sku || ''),
      barcode: String(r.barcode || ''),
      qty: Number(r.qty) || 0,
      shelfLocation: String(r.shelfLocation || ''),
      staffName: String(r.staffName || ''),
      notes: String(r.notes || ''),
      type: r.type === 'REMOVED' ? 'REMOVED' : 'PLACED',
      placedAt: String(r.placedAt || ''),
      clientId: String(r.clientId || ''),
    }));
  } catch {
    return [];
  }
}

export async function placeOnShelf(input: PlaceOnShelfInput): Promise<{ success: boolean; error?: string; id?: string }> {
  try {
    if (!input.org_id?.trim()) return { success: false, error: 'Not logged in. Please log in again.' };
    if (!input.productName?.trim()) return { success: false, error: 'Select product first.' };
    if (!input.staffName?.trim()) return { success: false, error: 'Staff name required.' };
    if (!input.qty || Number(input.qty) <= 0) return { success: false, error: 'Quantity must be above 0.' };
    const clientId = input.clientId || `shelf-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const placedAt = input.placedAt || new Date().toISOString();
    const row: ShelfPlacement = {
      id: clientId,
      org_id: String(input.org_id),
      productId: String(input.productId || ''),
      productName: String(input.productName),
      sku: String(input.sku || ''),
      barcode: String(input.barcode || ''),
      qty: Number(input.qty),
      shelfLocation: String(input.shelfLocation || SHELF_LOCATIONS[0]),
      staffName: String(input.staffName.trim()),
      notes: String(input.notes || ''),
      type: 'PLACED',
      placedAt,
      clientId,
    };
    try {
      await setDoc(doc(db, 'shelf_history', clientId), { ...row, created_at: placedAt });
    } catch {}
    await saveLocal(row);
    return { success: true, id: clientId };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Could not save shelf placement.' };
  }
}

export async function getShelfHistory(orgId: string): Promise<ShelfPlacement[]> {
  try {
    const q = query(collection(db, 'shelf_history'), where('org_id', '==', orgId), orderBy('placedAt', 'desc'));
    const snap = await getDocs(q);
    if (!snap.empty) {
      const list = snap.docs.map((d: any) => {
        const r: any = d.data() || {};
        return {
          id: String(r.id || d.id),
          org_id: String(r.org_id || ''),
          productId: String(r.productId || ''),
          productName: String(r.productName || ''),
          sku: String(r.sku || ''),
          barcode: String(r.barcode || ''),
          qty: Number(r.qty) || 0,
          shelfLocation: String(r.shelfLocation || ''),
          staffName: String(r.staffName || ''),
          notes: String(r.notes || ''),
          type: r.type === 'REMOVED' ? 'REMOVED' : 'PLACED',
          placedAt: String(r.placedAt || ''),
          clientId: String(r.clientId || d.id),
        } as ShelfPlacement;
      });
      return list;
    }
    return await getLocalHistory(orgId);
  } catch {
    return await getLocalHistory(orgId);
  }
}

export function getLiveShelf(history: ShelfPlacement[]): { productName: string; shelfLocation: string; qty: number; lastStaff: string; lastPlacedAt: string }[] {
  const map = new Map<string, { productName: string; shelfLocation: string; qty: number; lastStaff: string; lastPlacedAt: string }>();
  for (const h of history) {
    const key = `${h.productName}||${h.shelfLocation}`;
    const existing = map.get(key);
    const delta = h.type === 'PLACED' ? Number(h.qty || 0) : -Number(h.qty || 0);
    if (!existing) {
      map.set(key, { productName: h.productName, shelfLocation: h.shelfLocation, qty: delta, lastStaff: h.staffName, lastPlacedAt: h.placedAt });
    } else {
      existing.qty += delta;
      if (String(h.placedAt) > String(existing.lastPlacedAt)) {
        existing.lastStaff = h.staffName;
        existing.lastPlacedAt = h.placedAt;
      }
    }
  }
  return Array.from(map.values()).filter((x) => x.qty > 0).sort((a, b) => String(b.lastPlacedAt).localeCompare(String(a.lastPlacedAt)));
}