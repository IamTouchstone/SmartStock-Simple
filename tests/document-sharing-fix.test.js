const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('../backend/node_modules/express');
const {
  createUploadsRouter,
  resolveCloudinaryResourceType,
  parseCloudinaryUrlInfo,
} = require('../backend/uploads');
const { createFileShareService } = require('../backend/fileShares');

function createMockDb(seed = {}) {
  const cols = new Map();
  for (const [colName, entries] of Object.entries(seed)) {
    const m = new Map();
    for (const [id, data] of Object.entries(entries)) {
      m.set(id, { ...data });
    }
    cols.set(colName, m);
  }
  let seq = 1;
  return {
    collection(name) {
      if (!cols.has(name)) cols.set(name, new Map());
      const m = cols.get(name);
      return {
        doc(id) {
          const docId = id || `${name}-${seq++}`;
          return {
            id: docId,
            async get() {
              const val = m.get(docId);
              return { id: docId, exists: val !== undefined, data: () => val };
            },
            async set(data, opts) {
              if (opts?.merge && m.has(docId)) {
                m.set(docId, { ...m.get(docId), ...data });
              } else {
                m.set(docId, { ...data });
              }
            },
            async update(patch) {
              m.set(docId, { ...(m.get(docId) || {}), ...patch });
            },
          };
        },
        async add(data) {
          const docId = `${name}-${seq++}`;
          m.set(docId, { ...data });
          return { id: docId };
        },
        where(field, op, val) {
          const filters = [{ field, op, val }];
          const q = {
            limit() { return q; },
            async get() {
              const docs = [];
              for (const [id, data] of m.entries()) {
                if (filters.every((f) => (f.op === '==' ? data[f.field] === f.val : true))) {
                  docs.push({ id, data: () => data, ref: { update: async (p) => m.set(id, { ...data, ...p }) } });
                }
              }
              return { empty: docs.length === 0, docs };
            },
          };
          return q;
        },
      };
    },
  };
}

async function callApi(app, urlPath, body, token) {
  const srv = app.listen(0);
  const { port } = srv.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body || {}),
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  } finally {
    srv.close();
  }
}

test('Cloudinary resource_type selection by extension & mime type (PDF/DOCX/XLSX -> raw, images -> image)', () => {
  assert.equal(resolveCloudinaryResourceType({ uploadType: 'document', fileName: 'INV-202612.pdf', mimeType: 'application/pdf' }).resourceType, 'raw');
  assert.equal(resolveCloudinaryResourceType({ uploadType: 'document', fileName: 'LPO-01.docx' }).resourceType, 'raw');
  assert.equal(resolveCloudinaryResourceType({ uploadType: 'document', fileName: 'Ledger.xlsx' }).resourceType, 'raw');
  assert.equal(resolveCloudinaryResourceType({ uploadType: 'document', fileName: 'receipt.jpg', mimeType: 'image/jpeg' }).resourceType, 'image');
  assert.equal(resolveCloudinaryResourceType({ uploadType: 'product', fileName: 'item.pdf' }).resourceType, 'image');

  const legacy = parseCloudinaryUrlInfo('https://res.cloudinary.com/rv1pz3by/image/upload/v123/smartstock_documents/ORG-1/doc_LPO.pdf');
  assert.equal(legacy.isLegacyImagePdf, true);
  assert.equal(legacy.publicId, 'smartstock_documents/ORG-1/doc_LPO');
});

test('Signed upload & signed-url permission enforcement (PDF/DOCX/XLSX, unrelated user blocked, expired blocked)', async () => {
  const prevKey = process.env.CLOUDINARY_API_KEY;
  const prevSec = process.env.CLOUDINARY_API_SECRET;
  process.env.CLOUDINARY_API_KEY = 'test_key';
  process.env.CLOUDINARY_API_SECRET = 'test_secret';

  try {
    const db = createMockDb({
      file_shares: {
        'share-ok': {
          id: 'share-ok',
          org_id: 'ORG-A',
          sender_uid: 'user-a',
          recipient_uid: 'user-b',
          recipient_org_id: 'ORG-B',
          public_id: 'smartstock/documents/ORG-A/doc_1.pdf',
          resource_type: 'raw',
          delivery_type: 'authenticated',
          format: 'pdf',
          storage_path: 'https://res.cloudinary.com/rv1pz3by/raw/authenticated/v1/smartstock/documents/ORG-A/doc_1.pdf',
          expires_at: new Date(Date.now() + 86400000).toISOString(),
          revoked: false,
        },
        'share-exp': {
          id: 'share-exp',
          org_id: 'ORG-A',
          sender_uid: 'user-a',
          recipient_uid: 'user-b',
          recipient_org_id: 'ORG-B',
          public_id: 'smartstock/documents/ORG-A/doc_2.pdf',
          resource_type: 'raw',
          delivery_type: 'authenticated',
          expires_at: new Date(Date.now() - 86400000).toISOString(),
          revoked: false,
        },
      },
    });

    const users = {
      'tok-a': { uid: 'user-a', org_id: 'ORG-A', email: 'a@shop.com' },
      'tok-b': { uid: 'user-b', org_id: 'ORG-B', email: 'b@shop.com' },
      'tok-c': { uid: 'user-c', org_id: 'ORG-C', email: 'c@other.com' },
    };

    const app = express();
    app.use(express.json());
    app.use('/api/uploads', createUploadsRouter({
      getDb: () => db,
      verifyUser: async (req) => {
        const tok = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
        if (!users[tok]) {
          const e = new Error('NO_TOKEN');
          e.statusCode = 401;
          throw e;
        }
        return users[tok];
      },
      handleRouteError: (res, err, code) => res.status(err?.statusCode || 500).json({ ok: false, code, error: err?.message }),
    }));

    // Unauthenticated rejected
    const noAuthSign = await callApi(app, '/api/uploads/sign', { uploadType: 'document', fileName: 'INV.pdf' });
    assert.equal(noAuthSign.status, 401);
    const noAuthUrl = await callApi(app, '/api/uploads/signed-url', { shareId: 'share-ok' });
    assert.equal(noAuthUrl.status, 401);

    // PDF/DOCX/XLSX sign returns resourceType='raw', deliveryType='authenticated', /raw/upload endpoint
    for (const fn of ['INV.pdf', 'LPO.docx', 'Report.xlsx']) {
      const s = await callApi(app, '/api/uploads/sign', { uploadType: 'document', fileName: fn, fileSize: 50000 }, 'tok-a');
      assert.equal(s.status, 200);
      assert.equal(s.data.signed, true);
      assert.equal(s.data.resourceType, 'raw');
      assert.equal(s.data.deliveryType, 'authenticated');
      assert.ok(s.data.uploadEndpoint.endsWith('/raw/upload'));
    }

    // Blocked executable rejected
    const exeRes = await callApi(app, '/api/uploads/sign', { uploadType: 'document', fileName: 'evil.exe', fileSize: 1000 }, 'tok-a');
    assert.equal(exeRes.status, 400);

    // Recipient gets fresh signed URL, unrelated user gets 403, expired share gets 410
    const recOk = await callApi(app, '/api/uploads/signed-url', { shareId: 'share-ok' }, 'tok-b');
    assert.equal(recOk.status, 200);
    assert.ok(recOk.data.signedUrl.includes('/raw/download?'));

    const otherUser = await callApi(app, '/api/uploads/signed-url', { shareId: 'share-ok' }, 'tok-c');
    assert.equal(otherUser.status, 403);

    const expired = await callApi(app, '/api/uploads/signed-url', { shareId: 'share-exp' }, 'tok-b');
    assert.equal(expired.status, 410);
  } finally {
    if (prevKey === undefined) delete process.env.CLOUDINARY_API_KEY;
    else process.env.CLOUDINARY_API_KEY = prevKey;
    if (prevSec === undefined) delete process.env.CLOUDINARY_API_SECRET;
    else process.env.CLOUDINARY_API_SECRET = prevSec;
  }
});

test('fileShares validates PDF/DOCX/XLSX metadata and ShareDocumentModal dedupe logic is wired', () => {
  const svc = createFileShareService({
    getDb: () => createMockDb(),
    getAdmin: () => null,
    getBucket: () => null,
    notificationService: {},
    safeClientDocId: (o, c) => `${o}_${c}`,
  });

  for (const [name, mime] of [
    ['INV-1.pdf', 'application/pdf'],
    ['LPO-1.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['Sheet-1.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ]) {
    const chk = svc.validateFileInput({
      file_name: name,
      file_type: mime,
      file_size: 4096,
      storage_path: `https://res.cloudinary.com/rv1pz3by/raw/authenticated/v1/smartstock/documents/ORG-A/${name}`,
      org_id: 'ORG-A',
    });
    assert.equal(chk.ok, true, `${name} should pass validation`);
  }

  const modalSrc = fs.readFileSync(path.join(__dirname, '..', 'components', 'ShareDocumentModal.tsx'), 'utf8');
  assert.ok(modalSrc.includes('export function dedupeShareRecipients'), 'ShareDocumentModal must export dedupeShareRecipients');

  const srvSrc = fs.readFileSync(path.join(__dirname, '..', 'backend', 'server.js'), 'utf8');
  assert.ok(srvSrc.includes('dedupeTokens'), 'backend /api/share/recipients/search must dedupe users');
});

test('Invoice/Receipt sheet UX: View PDF action, attachment visibility metadata, and clean separators (no bullet/mojibake glyphs)', () => {
  const docSvcSrc = fs.readFileSync(path.join(__dirname, '..', 'services', 'documentService.ts'), 'utf8');
  assert.ok(docSvcSrc.includes('export function hasRealUploadedAttachment'), 'hasRealUploadedAttachment helper must exist');

  const docsSrc = fs.readFileSync(path.join(__dirname, '..', 'app', 'documents.tsx'), 'utf8');
  assert.ok(docsSrc.includes('View PDF'), 'Invoice/Receipt detail sheet must include View PDF action');
  assert.ok(docsSrc.includes('hasRealUploadedAttachment('), 'View Attachment must be gated by hasRealUploadedAttachment');
  assert.ok(!docsSrc.includes('•'), 'documents.tsx must not contain bullet glyph separators');

  for (const rel of ['app/documents.tsx', 'components/ShareDocumentModal.tsx', 'app/shared-files.tsx']) {
    const src = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
    assert.ok(!src.includes('•'), `${rel} must not contain bullet glyph separators`);
    assert.ok(!/[â€ðŸÃ\uFFFD]/.test(src.replace(/[^\x00-\x7F]/g, (c) => (c === '₦' || c === '✓' ? '' : c))), `${rel} must not contain mojibake/replacement glyphs`);
  }
});
