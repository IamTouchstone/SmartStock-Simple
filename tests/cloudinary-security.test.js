const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

function createCloudinaryTestApp() {
  const store = {
    users: new Map([
      ['uid-a', { uid: 'uid-a', org_id: 'ORG-A', role: 'Owner', fullName: 'Alice Owner' }],
    ]),
    stores: new Map([
      ['ORG-A', {
        id: 'ORG-A',
        ownerId: 'uid-a',
        org_id: 'ORG-A',
        name: 'Alpha Shop',
        category: 'Supermarket',
        city: 'Lagos',
        area: 'Ikeja',
        whatsapp: '+2348011111111',
        deliveryOption: 'Pickup only',
        logoUrl: 'https://res.cloudinary.com/rv1pz3by/image/upload/v1/smartstock_products/ORG-A/logo.jpg',
      }],
    ]),
    listings: new Map([
      ['man-legacy', {
        id: 'man-legacy',
        storeId: 'ORG-A',
        org_id: 'ORG-A',
        ownerId: 'uid-a',
        inventoryItemId: null,
        title: 'Legacy Product',
        photoUrl: 'https://res.cloudinary.com/rv1pz3by/image/upload/v1/smartstock_products/ORG-A/old.jpg',
        publicPrice: 2500,
        priceOnRequest: false,
        category: 'Supermarket',
        type: 'Product',
        city: 'Lagos',
        area: 'Ikeja',
        stockStatus: 'In Stock',
        isPublished: true,
      }],
    ]),
    invoices: new Map(),
    activity_history: new Map(),
  };

  let autoId = 1;
  const makeQuery = (map, filters = []) => ({
    where(field, _op, val) { return makeQuery(map, [...filters, { field, val }]); },
    limit() {
      return {
        async get() {
          const docs = [];
          for (const [k, v] of map.entries()) {
            if (filters.every((f) => v && v[f.field] === f.val)) {
              docs.push({ id: k, data: () => ({ ...v }) });
            }
          }
          return { empty: docs.length === 0, docs };
        },
      };
    },
  });

  const mockDb = {
    collection(name) {
      const map = store[name] || (store[name] = new Map());
      return {
        doc(id) {
          const docId = id || `${name}-${autoId++}`;
          return {
            id: docId,
            async get() {
              const d = map.get(docId);
              return { exists: !!d, id: docId, data: () => (d ? { ...d } : undefined) };
            },
            async set(val, opts) {
              const prev = opts?.merge ? (map.get(docId) || {}) : {};
              map.set(docId, { ...prev, ...val });
            },
          };
        },
        where(f, o, v) { return makeQuery(map, [{ field: f, val: v }]); },
        limit() { return makeQuery(map, []).limit(); },
      };
    },
    async runTransaction(fn) {
      return await fn({
        async get(ref) { return await ref.get(); },
        set(ref, val, opts) { return ref.set(val, opts); },
      });
    },
  };

  const verifyUser = async (req) => {
    const hdr = req.headers.authorization || '';
    const tok = hdr.startsWith('Bearer ') ? hdr.slice(7) : '';
    if (tok === 'tok-a') return { uid: 'uid-a', org_id: 'ORG-A', role: 'Owner', profile: store.users.get('uid-a') };
    throw new Error('NO_TOKEN');
  };
  const assertOrgMatch = (u) => u.org_id;
  const handleRouteError = (res, e) =>
    res.status(e.message === 'NO_TOKEN' ? 401 : e.message === 'WRONG_ORG' ? 403 : 500).json({ ok: false, error: e.message });

  const express = require(path.resolve(__dirname, '../backend/node_modules/express'));
  const { createUploadsRouter } = require(path.resolve(__dirname, '../backend/uploads.js'));
  const { createMarketplaceRouter } = require(path.resolve(__dirname, '../backend/marketplace.js'));
  const { createDocumentsRouter } = require(path.resolve(__dirname, '../backend/documents.js'));

  const app = express();
  app.use(express.json());
  app.use('/api/uploads', createUploadsRouter({ verifyUser, handleRouteError }));
  app.use('/api/marketplace', createMarketplaceRouter({ getDb: () => mockDb, verifyUser, handleRouteError }));
  app.use('/api/documents', createDocumentsRouter({
    getDb: () => mockDb,
    verifyUser,
    assertOrgMatch,
    handleRouteError,
    safeClientDocId: (o, c) => `${o}_${c}`,
  }));

  return { app };
}

async function callApi(app, urlPath, body, token) {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('Cloudinary Security Audit & Hardening (6 checks)', async () => {
  const prevKey = process.env.CLOUDINARY_API_KEY;
  const prevSecret = process.env.CLOUDINARY_API_SECRET;
  process.env.CLOUDINARY_API_KEY = 'test_cld_key';
  process.env.CLOUDINARY_API_SECRET = 'test_cld_secret_never_exposed';

  try {
    const { app } = createCloudinaryTestApp();

    // 1. Frontend repo search finds no Cloudinary API secret
    const filesToScan = [
      path.resolve(__dirname, '../app.json'),
      path.resolve(__dirname, '../services/inventoryService.ts'),
      path.resolve(__dirname, '../services/marketplaceService.ts'),
      path.resolve(__dirname, '../services/documentService.ts'),
    ];
    for (const f of filesToScan) {
      const txt = fs.readFileSync(f, 'utf8');
      assert.equal(/CLOUDINARY_API_SECRET|api_secret/i.test(txt), false, `Found secret reference in ${f}`);
    }

    // 2. Backend rejects non-Cloudinary image URL for listing/store/document
    const badHostListing = await callApi(app, '/api/marketplace/listings/save-manual', {
      type: 'Product',
      title: 'External URL Product',
      publicPrice: 1000,
      category: 'Supermarket',
      city: 'Lagos',
      area: 'Ikeja',
      photoUrl: 'https://evil-cdn.example.com/pic.jpg',
    }, 'tok-a');
    assert.equal(badHostListing.status, 400);
    assert.equal(badHostListing.data.code, 'UNTRUSTED_MEDIA_HOST');

    const badHostDoc = await callApi(app, '/api/documents/invoices/save-draft', {
      org_id: 'ORG-A',
      customerName: 'Test',
      items: [{ description: 'Item', quantity: 1, unitPrice: 1000 }],
      attachmentUrl: 'https://evil-cdn.example.com/doc.pdf',
      attachmentName: 'doc.pdf',
      attachmentType: 'application/pdf',
      attachmentSize: 1024,
    }, 'tok-a');
    assert.equal(badHostDoc.status, 400);
    assert.equal(badHostDoc.data.code, 'UNTRUSTED_MEDIA_HOST');

    // 3. Backend rejects svg/html/js/exe upload URL
    for (const ext of ['svg', 'html', 'js', 'exe']) {
      const badExt = await callApi(app, '/api/marketplace/store/save', {
        name: 'Alpha Shop',
        category: 'Supermarket',
        city: 'Lagos',
        area: 'Ikeja',
        whatsapp: '08011111111',
        deliveryOption: 'Pickup only',
        logoUrl: `https://res.cloudinary.com/rv1pz3by/image/upload/v1/test.${ext}`,
      }, 'tok-a');
      assert.equal(badExt.status, 400);
      assert.equal(badExt.data.code, 'UNSAFE_FILE_TYPE');
    }

    // 4. PDF rejected for listing photo, allowed only for document attachment
    const pdfListing = await callApi(app, '/api/marketplace/listings/save-manual', {
      type: 'Product',
      title: 'PDF Product',
      publicPrice: 1000,
      category: 'Supermarket',
      city: 'Lagos',
      area: 'Ikeja',
      photoUrl: 'https://res.cloudinary.com/rv1pz3by/raw/upload/v1/test.pdf',
    }, 'tok-a');
    assert.equal(pdfListing.status, 400);
    assert.equal(pdfListing.data.code, 'PDF_NOT_ALLOWED_FOR_IMAGE');

    const pdfDoc = await callApi(app, '/api/documents/invoices/save-draft', {
      org_id: 'ORG-A',
      customerName: 'Test',
      items: [{ description: 'Item', quantity: 1, unitPrice: 1000 }],
      attachmentUrl: 'https://res.cloudinary.com/rv1pz3by/raw/upload/v1/smartstock/documents/ORG-A/doc.pdf',
      attachmentName: 'doc.pdf',
      attachmentType: 'application/pdf',
      attachmentSize: 2048,
    }, 'tok-a');
    assert.equal(pdfDoc.status, 200);

    // 5. Signed upload endpoint: unauthenticated 401, authenticated returns signature without secret, wrong type 400, folder locked to user org
    const unauthSign = await callApi(app, '/api/uploads/sign', { uploadType: 'listing' });
    assert.equal(unauthSign.status, 401);

    const badTypeSign = await callApi(app, '/api/uploads/sign', { uploadType: 'arbitrary' }, 'tok-a');
    assert.equal(badTypeSign.status, 400);
    assert.equal(badTypeSign.data.code, 'INVALID_UPLOAD_TYPE');

    const okSign = await callApi(app, '/api/uploads/sign', { uploadType: 'listing', folder: 'smartstock/products/ORG-B' }, 'tok-a');
    assert.equal(okSign.status, 200);
    assert.equal(okSign.data.signed, true);
    assert.ok(okSign.data.signature);
    assert.equal(okSign.data.folder, 'smartstock/listings/ORG-A'); // frontend folder override ignored
    assert.equal(JSON.stringify(okSign.data).includes('test_cld_secret_never_exposed'), false);

    // 6. Existing product image URL still loads in Shop
    const shopRes = await callApi(app, '/api/marketplace/shop/listings', {});
    assert.equal(shopRes.status, 200);
    assert.equal(shopRes.data.listings[0].photoUrl, 'https://res.cloudinary.com/rv1pz3by/image/upload/v1/smartstock_products/ORG-A/old.jpg');
  } finally {
    if (prevKey === undefined) delete process.env.CLOUDINARY_API_KEY;
    else process.env.CLOUDINARY_API_KEY = prevKey;
    if (prevSecret === undefined) delete process.env.CLOUDINARY_API_SECRET;
    else process.env.CLOUDINARY_API_SECRET = prevSecret;
  }
});
