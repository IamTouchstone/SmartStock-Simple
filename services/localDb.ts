import * as SQLite from 'expo-sqlite';

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

export async function getLocalDb(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = await SQLite.openDatabaseAsync('smartstock.db');
      await db.execAsync(`
        CREATE TABLE IF NOT EXISTS products (
          id TEXT PRIMARY KEY,
          sku TEXT,
          name TEXT,
          category TEXT,
          price REAL,
          cost REAL,
          safety_stock REAL,
          barcode TEXT,
          expiry_date TEXT,
          item_size TEXT,
          customer_requested INTEGER,
          customer_name TEXT,
          market_dates TEXT,
          image_url TEXT,
          org_id TEXT,
          created_at TEXT,
          updated_at TEXT
        );
        CREATE TABLE IF NOT EXISTS inventory (
          id TEXT PRIMARY KEY,
          sku TEXT,
          branch TEXT,
          quantity REAL,
          org_id TEXT,
          updated_at TEXT
        );
        CREATE TABLE IF NOT EXISTS outbox (
          id TEXT PRIMARY KEY,
          clientId TEXT UNIQUE,
          endpoint TEXT,
          payload TEXT,
          org_id TEXT,
          created_at TEXT,
          attempts INTEGER DEFAULT 0,
          last_error TEXT
        );
        CREATE TABLE IF NOT EXISTS supplies (
          id TEXT PRIMARY KEY,
          receiptNo TEXT,
          shareCode TEXT,
          data TEXT,
          org_id TEXT,
          updated_at TEXT
        );
        CREATE TABLE IF NOT EXISTS receipts (
          id TEXT PRIMARY KEY,
          data TEXT,
          org_id TEXT,
          updated_at TEXT
        );
        CREATE TABLE IF NOT EXISTS expiry_history (
          id TEXT PRIMARY KEY,
          data TEXT,
          org_id TEXT,
          disposed_at TEXT
        );
        CREATE TABLE IF NOT EXISTS sync_meta (
          key TEXT PRIMARY KEY,
          value TEXT
        );
        CREATE TABLE IF NOT EXISTS market_checklist (
          id TEXT PRIMARY KEY,
          org_id TEXT,
          itemKey TEXT,
          checked INTEGER DEFAULT 0,
          updated_at TEXT
        );
      `);
      try { await db.execAsync('ALTER TABLE products ADD COLUMN total_stock REAL DEFAULT 0'); } catch {}
      try { await db.execAsync("ALTER TABLE products ADD COLUMN branches TEXT DEFAULT '[]'"); } catch {}
      try { await db.execAsync('ALTER TABLE products ADD COLUMN sales_count REAL DEFAULT 0'); } catch {}
      try { await db.execAsync('ALTER TABLE products ADD COLUMN last_sold_date TEXT'); } catch {}
      try { await db.execAsync('ALTER TABLE products ADD COLUMN customer_description TEXT'); } catch {}
      try { await db.execAsync("ALTER TABLE products ADD COLUMN images TEXT DEFAULT '[]'"); } catch {}
      // Indexes for fast offline search, barcode lookup, and org-scoped reads
      await db.execAsync(`
        CREATE INDEX IF NOT EXISTS idx_products_org ON products (org_id);
        CREATE INDEX IF NOT EXISTS idx_products_org_sku ON products (org_id, sku);
        CREATE INDEX IF NOT EXISTS idx_products_org_barcode ON products (org_id, barcode);
        CREATE INDEX IF NOT EXISTS idx_inventory_org_sku ON inventory (org_id, sku);
        CREATE INDEX IF NOT EXISTS idx_supplies_org ON supplies (org_id);
        CREATE INDEX IF NOT EXISTS idx_receipts_org ON receipts (org_id);
        CREATE INDEX IF NOT EXISTS idx_expiry_org ON expiry_history (org_id);
        CREATE INDEX IF NOT EXISTS idx_outbox_org ON outbox (org_id);
      `);
      return db;
    })();
  }
  return dbPromise;
}

export async function getLastSyncAt(): Promise<string | null> {
  const db = await getLocalDb();
  const row: any = await db.getFirstAsync('SELECT value FROM sync_meta WHERE key = ?', ['lastSyncAt']);
  return row?.value || null;
}

export async function setLastSyncAt(iso: string): Promise<void> {
  const db = await getLocalDb();
  await db.runAsync('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)', ['lastSyncAt', iso]);
}

export async function getLastSyncAtForOrg(orgId: string): Promise<string | null> {
  const db = await getLocalDb();
  const row: any = await db.getFirstAsync('SELECT value FROM sync_meta WHERE key = ?', [`lastSyncAt_${orgId}`]);
  return row?.value || null;
}

export async function setLastSyncAtForOrg(orgId: string, iso: string): Promise<void> {
  const db = await getLocalDb();
  await db.runAsync('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)', [`lastSyncAt_${orgId}`, iso]);
}

export async function saveProductsLocal(orgId: string, products: any[]): Promise<void> {
  if (!products || products.length === 0) return;
  const db = await getLocalDb();
  const nowIso = new Date().toISOString();
  await db.withTransactionAsync(async () => {
    for (const p of products) {
      const sku = String(p.sku || '');
      const branches = Array.isArray(p.branches) ? p.branches : [];
      const branchesNormalized = branches.map((b: any) => ({ branch: String(b.branch || b.name || 'Main Warehouse'), quantity: Number(b.quantity) || 0 }));
      const totalFromBranches = branchesNormalized.reduce((s: number, b: any) => s + b.quantity, 0);
      const total_stock = p.total_stock !== undefined && p.total_stock !== null ? Number(p.total_stock) || 0 : totalFromBranches;
      const finalBranches = branchesNormalized.length > 0 ? branchesNormalized : (total_stock > 0 ? [{ branch: 'Main Warehouse', quantity: total_stock }] : []);
      const images = Array.isArray(p.images) ? p.images.filter(Boolean) : (p.image_url ? [p.image_url] : []);
      await db.runAsync(
        `INSERT OR REPLACE INTO products (id, sku, name, category, price, cost, safety_stock, barcode, expiry_date, item_size, customer_requested, customer_name, market_dates, image_url, images, org_id, created_at, updated_at, total_stock, branches, sales_count, last_sold_date, customer_description)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          String(p.id || p.sku || ''),
          sku,
          String(p.name || ''),
          String(p.category || 'General'),
          Number(p.price) || 0,
          Number(p.cost) || 0,
          Number(p.safety_stock) || 10,
          String(p.barcode || ''),
          String(p.expiry_date || ''),
          String(p.item_size || p.itemSize || ''),
          p.customer_requested || p.customerRequested ? 1 : 0,
          String(p.customer_name || p.customerName || ''),
          JSON.stringify(p.market_dates || p.marketDates || []),
          String(p.image_url || images[0] || ''),
          JSON.stringify(images),
          String(orgId),
          String(p.created_at || nowIso),
          nowIso,
          total_stock,
          JSON.stringify(finalBranches),
          Number(p.sales_count) || 0,
          String(p.last_sold_date || ''),
          String(p.customer_description || p.customerDescription || ''),
        ]
      );
      await db.runAsync('DELETE FROM inventory WHERE org_id = ? AND sku = ?', [String(orgId), sku]);
      for (const b of finalBranches) {
        const invId = `${orgId}_${sku}_${String(b.branch).replace(/\s+/g, '_')}`;
        await db.runAsync(
          'INSERT OR REPLACE INTO inventory (id, sku, branch, quantity, org_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
          [invId, sku, b.branch, Number(b.quantity) || 0, String(orgId), nowIso]
        );
      }
    }
  });
}

export async function getProductsLocal(orgId: string): Promise<any[]> {
  const db = await getLocalDb();
  const rows: any[] = await db.getAllAsync('SELECT * FROM products WHERE org_id = ? ORDER BY name ASC', [orgId]);
  const invRows: any[] = await db.getAllAsync('SELECT * FROM inventory WHERE org_id = ?', [orgId]);
  const bySku: Record<string, any[]> = {};
  for (const inv of invRows) {
    const sku = String(inv.sku || '').toUpperCase();
    if (!bySku[sku]) bySku[sku] = [];
    bySku[sku].push({ branch: inv.branch || 'Main Warehouse', quantity: Number(inv.quantity) || 0 });
  }
  return rows.map((r) => {
    const skuUpper = String(r.sku || '').toUpperCase();
    let branches: any[] = [];
    try { branches = r.branches ? JSON.parse(r.branches) : []; } catch { branches = []; }
    if (bySku[skuUpper] && bySku[skuUpper].length > 0) branches = bySku[skuUpper];
    const total_stock = branches.length > 0 ? branches.reduce((s: number, b: any) => s + (Number(b.quantity) || 0), 0) : (Number(r.total_stock) || 0);
    let images: string[] = [];
    try { images = r.images ? JSON.parse(r.images) : (r.image_url ? [r.image_url] : []); } catch { images = r.image_url ? [r.image_url] : []; }
    let marketDates: any[] = [];
    try { marketDates = r.market_dates ? JSON.parse(r.market_dates) : []; } catch { marketDates = []; }
    return {
      ...r,
      branches,
      total_stock,
      images,
      image_url: r.image_url || images[0] || '',
      market_dates: marketDates,
      marketDates,
      customer_requested: !!r.customer_requested,
      customerRequested: !!r.customer_requested,
      isCustomerRequested: !!r.customer_requested,
      customer_name: r.customer_name,
      customerName: r.customer_name,
      customer_description: r.customer_description || '',
      customerDescription: r.customer_description || '',
      item_size: r.item_size,
      itemSize: r.item_size,
      sales_count: Number(r.sales_count) || 0,
      last_sold_date: r.last_sold_date || null,
    };
  });
}

export async function getProductBySkuLocal(orgId: string, sku: string): Promise<any | null> {
  const db = await getLocalDb();
  const row: any = await db.getFirstAsync('SELECT * FROM products WHERE org_id = ? AND sku = ?', [orgId, sku.toUpperCase()]);
  if (!row) return null;
  const invRows: any[] = await db.getAllAsync('SELECT * FROM inventory WHERE org_id = ? AND sku = ?', [orgId, sku.toUpperCase()]);
  let branches: any[] = [];
  try { branches = row.branches ? JSON.parse(row.branches) : []; } catch { branches = []; }
  if (invRows.length > 0) branches = invRows.map((inv: any) => ({ branch: inv.branch || 'Main Warehouse', quantity: Number(inv.quantity) || 0 }));
  const total_stock = branches.length > 0 ? branches.reduce((s: number, b: any) => s + (Number(b.quantity) || 0), 0) : (Number(row.total_stock) || 0);
  return { ...row, branches, total_stock };
}

export async function saveInventoryLocal(orgId: string, sku: string, branch: string, quantity: number): Promise<void> {
  const db = await getLocalDb();
  const id = `${orgId}_${sku}_${String(branch).replace(/\s+/g, '_')}`;
  await db.runAsync(
    'INSERT OR REPLACE INTO inventory (id, sku, branch, quantity, org_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    [id, sku, branch, Number(quantity) || 0, orgId, new Date().toISOString()]
  );
  const invRows: any[] = await db.getAllAsync('SELECT * FROM inventory WHERE org_id = ? AND sku = ?', [orgId, sku]);
  const branches = invRows.map((r: any) => ({ branch: r.branch || 'Main Warehouse', quantity: Number(r.quantity) || 0 }));
  const total_stock = branches.reduce((s: number, b: any) => s + b.quantity, 0);
  await db.runAsync('UPDATE products SET branches = ?, total_stock = ?, updated_at = ? WHERE org_id = ? AND sku = ?', [JSON.stringify(branches), total_stock, new Date().toISOString(), orgId, sku]);
}

export async function getInventoryLocal(orgId: string): Promise<any[]> {
  const db = await getLocalDb();
  return await db.getAllAsync('SELECT * FROM inventory WHERE org_id = ?', [orgId]);
}

export async function addToOutbox(orgId: string, endpoint: string, payload: any, clientId?: string): Promise<string> {
  const db = await getLocalDb();
  const id = clientId || `local-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;
  const finalClientId = payload?.clientId || id;
  const finalPayload = { ...payload, clientId: finalClientId };
  await db.runAsync(
    'INSERT OR IGNORE INTO outbox (id, clientId, endpoint, payload, org_id, created_at, attempts) VALUES (?, ?, ?, ?, ?, ?, 0)',
    [id, finalClientId, endpoint, JSON.stringify(finalPayload), orgId, new Date().toISOString()]
  );
  return finalClientId;
}

export async function getPendingOutbox(): Promise<any[]> {
  const db = await getLocalDb();
  const rows: any[] = await db.getAllAsync('SELECT * FROM outbox ORDER BY created_at ASC');
  return rows.map((r) => ({ ...r, payload: JSON.parse(r.payload || '{}') }));
}

export async function markOutboxDone(id: string): Promise<void> {
  const db = await getLocalDb();
  await db.runAsync('DELETE FROM outbox WHERE id = ?', [id]);
}

export async function markOutboxFailed(id: string, error: string): Promise<void> {
  const db = await getLocalDb();
  await db.runAsync('UPDATE outbox SET attempts = attempts + 1, last_error = ? WHERE id = ?', [String(error).slice(0, 500), id]);
}

export async function getOutboxCount(): Promise<number> {
  const db = await getLocalDb();
  const row: any = await db.getFirstAsync('SELECT COUNT(*) as c FROM outbox');
  return Number(row?.c) || 0;
}

export async function saveSupplyLocal(orgId: string, supply: any): Promise<void> {
  const db = await getLocalDb();
  await db.runAsync(
    'INSERT OR REPLACE INTO supplies (id, receiptNo, shareCode, data, org_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    [String(supply.id || ''), String(supply.receiptNo || ''), String(supply.shareCode || ''), JSON.stringify(supply), orgId, new Date().toISOString()]
  );
}

export async function getSuppliesLocal(orgId: string): Promise<any[]> {
  const db = await getLocalDb();
  const rows: any[] = await db.getAllAsync('SELECT * FROM supplies WHERE org_id = ? ORDER BY updated_at DESC', [orgId]);
  return rows.map((r) => JSON.parse(r.data || '{}'));
}

export async function saveReceiptLocal(orgId: string, receipt: any): Promise<void> {
  const db = await getLocalDb();
  await db.runAsync(
    'INSERT OR REPLACE INTO receipts (id, data, org_id, updated_at) VALUES (?, ?, ?, ?)',
    [String(receipt.id || ''), JSON.stringify(receipt), orgId, new Date().toISOString()]
  );
}

export async function deleteProductLocal(orgId: string, sku: string): Promise<void> {
  const db = await getLocalDb();
  const cleanSku = String(sku || '').trim().toUpperCase();
  await db.runAsync('DELETE FROM products WHERE org_id = ? AND sku = ?', [orgId, cleanSku]);
  await db.runAsync('DELETE FROM inventory WHERE org_id = ? AND sku = ?', [orgId, cleanSku]);
}

export async function adjustInventoryLocal(orgId: string, sku: string, branch: string, delta: number): Promise<void> {
  const db = await getLocalDb();
  const cleanSku = String(sku || '').trim().toUpperCase();
  const targetBranch = branch || 'Main Warehouse';
  const id = `${orgId}_${cleanSku}_${String(targetBranch).replace(/\s+/g, '_')}`;
  const row: any = await db.getFirstAsync('SELECT quantity FROM inventory WHERE id = ?', [id]);
  const cur = Number(row?.quantity) || 0;
  const next = Math.max(0, cur + Number(delta || 0));
  await saveInventoryLocal(orgId, cleanSku, targetBranch, next);
}

export async function setMarketChecklistLocal(orgId: string, itemKey: string, checked: boolean): Promise<void> {
  const db = await getLocalDb();
  const id = `${orgId}_${itemKey}`;
  await db.runAsync(
    'INSERT OR REPLACE INTO market_checklist (id, org_id, itemKey, checked, updated_at) VALUES (?, ?, ?, ?, ?)',
    [id, orgId, itemKey, checked ? 1 : 0, new Date().toISOString()]
  );
}

export async function getMarketChecklistLocal(orgId: string): Promise<Record<string, boolean>> {
  const db = await getLocalDb();
  const rows: any[] = await db.getAllAsync('SELECT itemKey, checked FROM market_checklist WHERE org_id = ?', [orgId]);
  const map: Record<string, boolean> = {};
  for (const r of rows) {
    if (r?.itemKey) map[String(r.itemKey)] = !!r.checked;
  }
  return map;
}

export async function getOutboxByOrg(orgId: string): Promise<any[]> {
  const db = await getLocalDb();
  const rows: any[] = await db.getAllAsync('SELECT * FROM outbox WHERE org_id = ? ORDER BY created_at ASC', [orgId]);
  return rows.map((r) => ({ ...r, payload: JSON.parse(r.payload || '{}') }));
}