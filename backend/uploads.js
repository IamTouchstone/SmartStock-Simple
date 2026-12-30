// backend/uploads.js - Cloudinary Signed Upload & URL Security Hardening
const express = require('express');
const crypto = require('crypto');

const ALLOWED_UPLOAD_TYPES = {
  product: { folderPrefix: 'smartstock/products', allowedFormats: ['jpg', 'jpeg', 'png', 'webp'], allowPdf: false },
  store: { folderPrefix: 'smartstock/stores', allowedFormats: ['jpg', 'jpeg', 'png', 'webp'], allowPdf: false },
  listing: { folderPrefix: 'smartstock/listings', allowedFormats: ['jpg', 'jpeg', 'png', 'webp'], allowPdf: false },
  document: {
    folderPrefix: 'smartstock/documents',
    allowedFormats: ['jpg', 'jpeg', 'png', 'webp', 'pdf', 'docx', 'xlsx'],
    allowPdf: true,
    allowDocs: true,
  },
};

const RAW_DOCUMENT_EXTENSIONS = new Set(['pdf', 'docx', 'xlsx']);
const RAW_DOCUMENT_MIMES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);
const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp']);
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

const BLOCKED_EXT_RE = /\.(svg|html|htm|js|mjs|cjs|exe|bat|cmd|sh|php|zip|rar|7z)(\?|#|$)/i;

function getFileExtension(fileName) {
  const clean = String(fileName || '').trim().toLowerCase().split(/[?#]/)[0];
  const idx = clean.lastIndexOf('.');
  return idx >= 0 ? clean.slice(idx + 1) : '';
}

function resolveCloudinaryResourceType({ uploadType, fileName, mimeType } = {}) {
  const typeKey = String(uploadType || '').trim().toLowerCase();
  if (typeKey !== 'document') {
    return { resourceType: 'image', format: getFileExtension(fileName) || undefined };
  }
  const ext = getFileExtension(fileName);
  const mime = String(mimeType || '').trim().toLowerCase();
  if (RAW_DOCUMENT_EXTENSIONS.has(ext) || RAW_DOCUMENT_MIMES.has(mime)) {
    const inferredFormat = RAW_DOCUMENT_EXTENSIONS.has(ext)
      ? ext
      : mime === 'application/pdf'
      ? 'pdf'
      : mime.includes('wordprocessingml')
      ? 'docx'
      : 'xlsx';
    return { resourceType: 'raw', format: inferredFormat };
  }
  return { resourceType: 'image', format: IMAGE_EXTENSIONS.has(ext) ? ext : undefined };
}

function parseCloudinaryUrlInfo(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.hostname.toLowerCase() !== 'res.cloudinary.com') return null;
    const parts = u.pathname.split('/').filter(Boolean);
    // Format: /<cloudName>/<resourceType>/<deliveryType>/[v<ver>/]<publicId...>
    if (parts.length < 4) return null;
    const [cloudName, resourceType, deliveryType, ...rest] = parts;
    const withoutVersion = /^v\d+$/i.test(rest[0] || '') ? rest.slice(1) : rest;
    const publicIdWithExt = withoutVersion.join('/');
    const ext = getFileExtension(publicIdWithExt);
    const isLegacyImagePdf = resourceType === 'image' && deliveryType === 'upload' && ext === 'pdf';
    const publicId = resourceType === 'image' && ext ? publicIdWithExt.slice(0, -(ext.length + 1)) : publicIdWithExt;
    return {
      cloudName,
      resourceType,
      deliveryType,
      publicId,
      publicIdWithExt,
      format: ext || '',
      isLegacyImagePdf,
    };
  } catch {
    return null;
  }
}

function buildCloudinarySignedDownloadUrl({
  cloudName,
  apiKey,
  apiSecret,
  publicId,
  resourceType = 'raw',
  deliveryType = 'authenticated',
  format = '',
  expiresInSeconds = 900,
}) {
  if (!cloudName || !apiKey || !apiSecret || !publicId) return null;
  const timestamp = Math.floor(Date.now() / 1000);
  const expiresAt = timestamp + Math.max(60, Math.min(3600, Number(expiresInSeconds) || 900));
  const cleanFormat = resourceType === 'raw' ? '' : String(format || '').trim();
  const paramsToSign = {
    expires_at: expiresAt,
    ...(cleanFormat ? { format: cleanFormat } : {}),
    public_id: publicId,
    timestamp,
    type: deliveryType || 'authenticated',
  };
  const signature = buildCloudinarySignature(paramsToSign, apiSecret);
  const qs = new URLSearchParams({
    api_key: apiKey,
    expires_at: String(expiresAt),
    ...(cleanFormat ? { format: cleanFormat } : {}),
    public_id: publicId,
    signature,
    timestamp: String(timestamp),
    type: deliveryType || 'authenticated',
  });
  return `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/${encodeURIComponent(resourceType)}/download?${qs.toString()}`;
}

function getCloudinaryCloudName() {
  return String(process.env.CLOUDINARY_CLOUD_NAME || process.env.EXPO_PUBLIC_CLOUDINARY_CLOUD_NAME || 'rv1pz3by').trim();
}

function validateCloudinaryMediaUrl(rawUrl, { allowPdf = false } = {}) {
  if (rawUrl === undefined || rawUrl === null || String(rawUrl).trim() === '') {
    return { ok: true, url: null };
  }
  if (typeof rawUrl !== 'string') {
    return { ok: false, code: 'VALIDATION_INVALID_URL', error: 'Media URL must be a string.' };
  }
  const s = rawUrl.trim();
  const lower = s.toLowerCase();

  if (lower.startsWith('data:') || lower.startsWith('javascript:') || lower.startsWith('file:')) {
    return { ok: false, code: 'UNSAFE_FILE_TYPE', error: 'Direct data or local URI uploads are not allowed. Upload via Cloudinary first.' };
  }
  if (BLOCKED_EXT_RE.test(lower)) {
    return { ok: false, code: 'UNSAFE_FILE_TYPE', error: 'Unsupported or unsafe file type (SVG/HTML/JS/EXE/ZIP blocked).' };
  }
  if (!allowPdf && (/\.pdf(\?|#|$)/i.test(lower) || lower.includes('/raw/upload/'))) {
    // Note: allow existing Cloudinary image URLs that don't end in .pdf; block explicit .pdf for images
    if (/\.pdf(\?|#|$)/i.test(lower)) {
      return { ok: false, code: 'PDF_NOT_ALLOWED_FOR_IMAGE', error: 'PDF files are only allowed for invoice and receipt attachments.' };
    }
  }

  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    return { ok: false, code: 'VALIDATION_INVALID_URL', error: 'Invalid media URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, code: 'VALIDATION_HTTPS_REQUIRED', error: 'Media URL must use https.' };
  }

  const cloudName = getCloudinaryCloudName().toLowerCase();
  const host = parsed.hostname.toLowerCase();
  const pathLower = parsed.pathname.toLowerCase();
  if (host !== 'res.cloudinary.com' || !pathLower.startsWith(`/${cloudName}/`)) {
    return {
      ok: false,
      code: 'UNTRUSTED_MEDIA_HOST',
      error: `Media URL must belong to SmartStock Cloudinary (${cloudName}).`,
    };
  }
  return { ok: true, url: s };
}

function buildCloudinarySignature(params, apiSecret) {
  const sorted = Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
  return crypto.createHash('sha1').update(`${sorted}${apiSecret}`).digest('hex');
}

async function queueOrDeleteCloudinaryAsset(db, publicId) {
  const cleanId = String(publicId || '').trim();
  if (!cleanId) return;
  const cloudName = getCloudinaryCloudName();
  const apiKey = String(process.env.CLOUDINARY_API_KEY || '').trim();
  const apiSecret = String(process.env.CLOUDINARY_API_SECRET || '').trim();

  if (apiKey && apiSecret) {
    try {
      const timestamp = Math.floor(Date.now() / 1000);
      const signature = buildCloudinarySignature({ public_id: cleanId, timestamp }, apiSecret);
      const form = new URLSearchParams({
        public_id: cleanId,
        timestamp: String(timestamp),
        api_key: apiKey,
        signature,
      });
      await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/destroy`, {
        method: 'POST',
        body: form,
      }).catch(() => {});
      return;
    } catch {}
  }

  if (db) {
    await db.collection('cloudinary_cleanup_queue').doc().set({
      publicId: cleanId,
      status: 'pending',
      createdAt: new Date().toISOString(),
    }).catch(() => {});
  }
}

function createUploadsRouter({ getDb, verifyUser, handleRouteError }) {
  const router = express.Router();

  router.post('/sign', async (req, res) => {
    try {
      const user = await verifyUser(req);
      const b = req.body || {};
      const uploadType = String(b.uploadType || '').trim().toLowerCase();
      const cfg = ALLOWED_UPLOAD_TYPES[uploadType];
      if (!cfg) {
        return res.status(400).json({
          ok: false,
          success: false,
          code: 'INVALID_UPLOAD_TYPE',
          error: 'uploadType must be one of: product, store, listing, document.',
        });
      }

      const fileName = String(b.fileName || '').trim();
      const mimeType = String(b.mimeType || '').trim().toLowerCase();
      if (fileName && BLOCKED_EXT_RE.test(fileName)) {
        return res.status(400).json({
          ok: false,
          success: false,
          code: 'UNSAFE_FILE_TYPE',
          error: 'Unsupported or unsafe file type.',
        });
      }
      if (b.fileSize !== undefined && b.fileSize !== null) {
        const sz = Number(b.fileSize);
        if (!Number.isFinite(sz) || sz <= 0 || sz > MAX_UPLOAD_BYTES) {
          return res.status(400).json({
            ok: false,
            success: false,
            code: 'VALIDATION_FILE_TOO_LARGE',
            error: 'File size must be between 1 byte and 10MB.',
          });
        }
      }

      const resolved = resolveCloudinaryResourceType({ uploadType, fileName, mimeType });
      const resourceType = resolved.resourceType;
      const ext = getFileExtension(fileName);
      if (fileName && ext && !cfg.allowedFormats.includes(ext)) {
        return res.status(400).json({
          ok: false,
          success: false,
          code: 'INVALID_FILE_FORMAT',
          error: `Unsupported format .${ext}. Allowed: ${cfg.allowedFormats.join(', ')}.`,
        });
      }

      // Derive org/user folder strictly from verified auth token (ignore any frontend folder)
      const scopeId = String(user.org_id || user.uid || 'user').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
      const folder = `${cfg.folderPrefix}/${scopeId}`;
      const rawExtSuffix = resourceType === 'raw' && resolved.format ? `.${resolved.format}` : '';
      const publicId = `${uploadType}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${rawExtSuffix}`;
      const timestamp = Math.floor(Date.now() / 1000);
      const cloudName = getCloudinaryCloudName();
      const deliveryType = uploadType === 'document' ? 'authenticated' : 'upload';

      const apiKey = String(process.env.CLOUDINARY_API_KEY || '').trim();
      const apiSecret = String(process.env.CLOUDINARY_API_SECRET || '').trim();

      if (!apiKey || !apiSecret) {
        return res.json({
          ok: true,
          success: true,
          signed: false,
          mode: 'unsigned_fallback',
          cloudName,
          resourceType,
          deliveryType: 'upload',
          uploadEndpoint: `https://api.cloudinary.com/v1_1/${cloudName}/${resourceType}/upload`,
          uploadPreset: String(process.env.CLOUDINARY_UPLOAD_PRESET || 'smartstock_share'),
          folder,
          publicId,
          allowedFormats: cfg.allowedFormats,
        });
      }

      const signParams = {
        folder,
        public_id: publicId,
        timestamp,
        ...(deliveryType !== 'upload' ? { type: deliveryType } : {}),
        ...(resourceType === 'image' ? { allowed_formats: ['jpg', 'jpeg', 'png', 'webp'].join(',') } : {}),
      };
      const signature = buildCloudinarySignature(signParams, apiSecret);

      return res.json({
        ok: true,
        success: true,
        signed: true,
        cloudName,
        apiKey,
        timestamp,
        folder,
        publicId,
        resourceType,
        deliveryType,
        uploadEndpoint: `https://api.cloudinary.com/v1_1/${cloudName}/${resourceType}/upload`,
        allowedFormats: resourceType === 'image' ? ['jpg', 'jpeg', 'png', 'webp'] : cfg.allowedFormats,
        signature,
      });
    } catch (e) {
      return handleRouteError(res, e, 'UPLOAD_SIGN_FAILED');
    }
  });

  // Fresh signed expiring download URL for authenticated/private documents
  router.post('/signed-url', async (req, res) => {
    try {
      const user = await verifyUser(req);
      const b = req.body || {};
      const db = typeof getDb === 'function' ? getDb() : null;
      const userOrg = String(user.org_id || '').trim().toUpperCase();

      let targetUrl = String(b.url || '').trim();
      let publicId = String(b.publicId || '').trim();
      let resourceType = String(b.resourceType || '').trim();
      let deliveryType = String(b.deliveryType || '').trim();
      let format = String(b.format || '').trim();

      if (b.shareId && db) {
        const sSnap = await db.collection('file_shares').doc(String(b.shareId).trim()).get();
        if (!sSnap.exists) {
          return res.status(404).json({ ok: false, success: false, code: 'SHARE_NOT_FOUND', error: 'Shared document not found.' });
        }
        const share = sSnap.data() || {};
        const isAllowed =
          share.sender_uid === user.uid ||
          share.recipient_uid === user.uid ||
          (userOrg && String(share.org_id || '').toUpperCase() === userOrg) ||
          (userOrg && String(share.recipient_org_id || '').toUpperCase() === userOrg);
        if (!isAllowed) {
          return res.status(403).json({ ok: false, success: false, code: 'WRONG_ORG', error: 'Access denied.' });
        }
        if (share.revoked) {
          return res.status(410).json({ ok: false, success: false, code: 'SHARE_REVOKED', error: 'This share link was revoked.' });
        }
        if (share.expires_at && new Date(share.expires_at).getTime() <= Date.now()) {
          return res.status(410).json({ ok: false, success: false, code: 'SHARE_EXPIRED', error: 'This share link has expired.' });
        }
        targetUrl = share.storage_path || share.file_url || targetUrl;
        publicId = share.public_id || publicId;
        resourceType = share.resource_type || resourceType;
        deliveryType = share.delivery_type || deliveryType;
        format = share.format || format;
      } else if ((b.invoiceId || b.receiptId) && db) {
        const col = b.invoiceId ? 'invoices' : 'receipts';
        const docId = String(b.invoiceId || b.receiptId).trim();
        const dSnap = await db.collection(col).doc(docId).get();
        if (!dSnap.exists) {
          return res.status(404).json({ ok: false, success: false, code: 'DOCUMENT_NOT_FOUND', error: 'Document not found.' });
        }
        const docData = dSnap.data() || {};
        if (userOrg && String(docData.org_id || '').toUpperCase() !== userOrg) {
          return res.status(403).json({ ok: false, success: false, code: 'WRONG_ORG', error: 'Access denied.' });
        }
        targetUrl = docData.attachmentUrl || targetUrl;
        publicId = docData.attachmentPublicId || publicId;
        resourceType = docData.attachmentResourceType || resourceType;
        deliveryType = docData.attachmentDeliveryType || deliveryType;
        format = docData.attachmentFormat || format;
      } else {
        const scopeId = String(user.org_id || user.uid || '').replace(/[^a-zA-Z0-9_-]/g, '_');
        const checkStr = publicId || targetUrl;
        if (!checkStr || (scopeId && !checkStr.includes(scopeId))) {
          return res.status(403).json({ ok: false, success: false, code: 'WRONG_ORG', error: 'Access denied.' });
        }
      }

      const parsed = targetUrl ? parseCloudinaryUrlInfo(targetUrl) : null;
      if (parsed?.isLegacyImagePdf && !publicId) {
        publicId = parsed.publicId;
        resourceType = 'image';
        deliveryType = 'upload';
        format = 'pdf';
      } else if (parsed) {
        publicId = publicId || parsed.publicId;
        resourceType = resourceType || parsed.resourceType;
        deliveryType = deliveryType || parsed.deliveryType;
        format = format || parsed.format;
      }

      const cloudName = parsed?.cloudName || getCloudinaryCloudName();
      const apiKey = String(process.env.CLOUDINARY_API_KEY || '').trim();
      const apiSecret = String(process.env.CLOUDINARY_API_SECRET || '').trim();

      if (parsed?.isLegacyImagePdf && (!apiKey || !apiSecret)) {
        return res.status(410).json({
          ok: false,
          success: false,
          code: 'LEGACY_ATTACHMENT_UNAVAILABLE',
          error: 'This older attachment cannot be opened. Please re-share or re-upload the document.',
        });
      }

      if (apiKey && apiSecret && publicId) {
        const signedUrl = buildCloudinarySignedDownloadUrl({
          cloudName,
          apiKey,
          apiSecret,
          publicId,
          resourceType: resourceType || 'raw',
          deliveryType: deliveryType || 'authenticated',
          format,
          expiresInSeconds: 900,
        });
        if (signedUrl) {
          return res.json({
            ok: true,
            success: true,
            signedUrl,
            expiresInSeconds: 900,
            resourceType: resourceType || 'raw',
            deliveryType: deliveryType || 'authenticated',
          });
        }
      }

      if (targetUrl && targetUrl.startsWith('https://')) {
        return res.json({ ok: true, success: true, signedUrl: targetUrl, expiresInSeconds: 900 });
      }
      return res.status(404).json({
        ok: false,
        success: false,
        code: 'ATTACHMENT_NOT_FOUND',
        error: 'This older attachment cannot be opened. Please re-share or re-upload the document.',
      });
    } catch (e) {
      return handleRouteError(res, e, 'SIGNED_URL_FAILED');
    }
  });

  return router;
}

module.exports = {
  createUploadsRouter,
  validateCloudinaryMediaUrl,
  queueOrDeleteCloudinaryAsset,
  getCloudinaryCloudName,
  buildCloudinarySignature,
  resolveCloudinaryResourceType,
  parseCloudinaryUrlInfo,
  buildCloudinarySignedDownloadUrl,
};
