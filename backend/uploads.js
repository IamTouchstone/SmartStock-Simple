// backend/uploads.js - Cloudinary Signed Upload & URL Security Hardening
const express = require('express');
const crypto = require('crypto');

const ALLOWED_UPLOAD_TYPES = {
  product: { folderPrefix: 'smartstock/products', allowedFormats: ['jpg', 'jpeg', 'png', 'webp'], allowPdf: false },
  store: { folderPrefix: 'smartstock/stores', allowedFormats: ['jpg', 'jpeg', 'png', 'webp'], allowPdf: false },
  listing: { folderPrefix: 'smartstock/listings', allowedFormats: ['jpg', 'jpeg', 'png', 'webp'], allowPdf: false },
  document: { folderPrefix: 'smartstock/documents', allowedFormats: ['jpg', 'jpeg', 'png', 'webp', 'pdf'], allowPdf: true },
};

const BLOCKED_EXT_RE = /\.(svg|html|htm|js|mjs|cjs|exe|bat|cmd|sh|php|zip|rar|7z)(\?|#|$)/i;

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

function createUploadsRouter({ verifyUser, handleRouteError }) {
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

      // Derive org/user folder strictly from verified auth token (ignore any frontend folder)
      const scopeId = String(user.org_id || user.uid || 'user').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
      const folder = `${cfg.folderPrefix}/${scopeId}`;
      const publicId = `${uploadType}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const timestamp = Math.floor(Date.now() / 1000);
      const cloudName = getCloudinaryCloudName();
      const allowedFormats = cfg.allowedFormats.join(',');

      const apiKey = String(process.env.CLOUDINARY_API_KEY || '').trim();
      const apiSecret = String(process.env.CLOUDINARY_API_SECRET || '').trim();

      if (!apiKey || !apiSecret) {
        return res.json({
          ok: true,
          success: true,
          signed: false,
          mode: 'unsigned_fallback',
          cloudName,
          uploadPreset: String(process.env.CLOUDINARY_UPLOAD_PRESET || 'smartstock_share'),
          folder,
          publicId,
          allowedFormats: cfg.allowedFormats,
        });
      }

      const signature = buildCloudinarySignature(
        {
          allowed_formats: allowedFormats,
          folder,
          public_id: publicId,
          timestamp,
        },
        apiSecret
      );

      return res.json({
        ok: true,
        success: true,
        signed: true,
        cloudName,
        apiKey,
        timestamp,
        folder,
        publicId,
        allowedFormats: cfg.allowedFormats,
        signature,
      });
    } catch (e) {
      return handleRouteError(res, e, 'UPLOAD_SIGN_FAILED');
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
};
