const crypto = require('crypto');
const {
  getCloudinaryCloudName,
  parseCloudinaryUrlInfo,
  buildCloudinarySignedDownloadUrl,
  resolveCloudinaryResourceType,
} = require('./uploads');

const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'image/jpeg',
  'image/png',
  'image/webp',
]);
const EXT_TO_MIME = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

function isRemoteUrl(value) {
  const s = String(value || '').trim();
  return s.startsWith('http://') || s.startsWith('https://');
}

function sanitizeFileName(name) {
  const onlyBase = String(name || 'document.pdf').split(/[\\/]/).pop() || 'document.pdf';
  const cleanedHost = onlyBase.replace(/_host\.exp\.exponent(?=\.[^.]+$)/i, '');
  const base = cleanedHost.replace(/[^a-zA-Z0-9._-]/g, '_');
  return base.slice(0, 120) || 'document.pdf';
}

function normalizeMimeType(fileType, fileName) {
  const raw = String(fileType || '').trim().toLowerCase();
  if (raw === 'image/jpg') return 'image/jpeg';
  if (ALLOWED_MIME_TYPES.has(raw)) return raw;
  const lowerName = String(fileName || '').trim().toLowerCase();
  for (const [ext, mime] of Object.entries(EXT_TO_MIME)) {
    if (lowerName.endsWith(ext)) return mime;
  }
  return null;
}

function validateFileInput({ file_name, file_type, file_size, file_base64, file_buffer, storage_path, file_url, org_id }) {
  const cleanName = sanitizeFileName(file_name);
  const mime = normalizeMimeType(file_type, cleanName);
  if (!mime || !ALLOWED_MIME_TYPES.has(mime)) {
    return { ok: false, error: 'INVALID_FILE_TYPE: Only PDF, DOCX, XLSX, JPG, PNG, and WEBP files are allowed.' };
  }

  // CLOUDINARY FIX: frontend already uploaded to Cloudinary.
  // storage_path / file_url is a full https:// URL. No buffer, no Firebase path check.
  const remoteUrl = isRemoteUrl(storage_path) ? String(storage_path).trim() : (isRemoteUrl(file_url) ? String(file_url).trim() : null);
  if (remoteUrl) {
    const actualSize = Number(file_size) || 0;
    if (actualSize <= 0) {
      return { ok: false, error: 'EMPTY_FILE' };
    }
    if (actualSize > MAX_FILE_SIZE_BYTES) {
      return { ok: false, error: 'FILE_TOO_LARGE: Max file size is 10MB.' };
    }
    return {
      ok: true,
      file_name: cleanName,
      file_type: mime,
      file_size: actualSize,
      buffer: null,
      storage_path: remoteUrl,
      file_url: remoteUrl,
      isRemoteUrl: true,
    };
  }

  let buffer = null;
  let actualSize = Number(file_size) || 0;

  if (Buffer.isBuffer(file_buffer)) {
    buffer = file_buffer;
    actualSize = buffer.length;
  } else if (file_base64) {
    const cleanedB64 = String(file_base64).replace(/^data:[^;]+;base64,/, '').trim();
    buffer = Buffer.from(cleanedB64, 'base64');
    actualSize = buffer.length;
  } else if (storage_path) {
    const cleanPath = String(storage_path).trim();
    if (!cleanPath.startsWith(`shared_files/${org_id}/`)) {
      return { ok: false, error: 'INVALID_STORAGE_PATH' };
    }
  } else {
    return { ok: false, error: 'MISSING_FILE_DATA' };
  }

  if (actualSize <= 0) {
    return { ok: false, error: 'EMPTY_FILE' };
  }
  if (actualSize > MAX_FILE_SIZE_BYTES) {
    return { ok: false, error: 'FILE_TOO_LARGE: Max file size is 10MB.' };
  }

  return {
    ok: true,
    file_name: cleanName,
    file_type: mime,
    file_size: actualSize,
    buffer,
    isRemoteUrl: false,
  };
}

function parseMultipartFormData(rawBuffer, contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(String(contentType || ''));
  if (!match || !Buffer.isBuffer(rawBuffer)) return null;
  const boundary = match[1] || match[2];
  const boundaryBuf = Buffer.from(`--${boundary}`);
  const headerSep = Buffer.from('\r\n\r\n');

  const fields = {};
  let file = null;

  let pos = rawBuffer.indexOf(boundaryBuf);
  while (pos !== -1) {
    let start = pos + boundaryBuf.length;
    // End boundary `--boundary--`
    if (rawBuffer.slice(start, start + 2).toString('utf8') === '--') break;
    if (rawBuffer.slice(start, start + 2).toString('utf8') === '\r\n') start += 2;

    const nextPos = rawBuffer.indexOf(boundaryBuf, start);
    if (nextPos === -1) break;

    let partEnd = nextPos;
    if (rawBuffer.slice(partEnd - 2, partEnd).toString('utf8') === '\r\n') {
      partEnd -= 2;
    }

    const headerEnd = rawBuffer.indexOf(headerSep, start);
    if (headerEnd !== -1 && headerEnd < partEnd) {
      const headersStr = rawBuffer.slice(start, headerEnd).toString('utf8');
      const bodyBuf = rawBuffer.slice(headerEnd + 4, partEnd);
      const nameMatch = /name="([^"]+)"/i.exec(headersStr);
      const fileMatch = /filename="([^"]*)"/i.exec(headersStr);
      const ctMatch = /content-type:\s*([^\r\n;]+)/i.exec(headersStr);
      if (nameMatch) {
        const fieldName = nameMatch[1];
        if (fileMatch) {
          file = {
            fieldName,
            fileName: fileMatch[1] || 'document',
            mimeType: ctMatch ? ctMatch[1].trim() : '',
            buffer: bodyBuf,
          };
        } else {
          fields[fieldName] = bodyBuf.toString('utf8');
        }
      }
    }
    pos = nextPos;
  }

  return { fields, file };
}

function buildPublicShareUrl(shareToken) {
  const base = String(
    process.env.FILE_SHARE_BASE_URL ||
    process.env.APP_BASE_URL ||
    ''
  ).replace(/\/+$/, '');
  return base ? `${base}/share/${encodeURIComponent(shareToken)}` : `/share/${encodeURIComponent(shareToken)}`;
}

const DEFAULT_APP_DOWNLOAD_URL = 'https://web.lwappstore.com/share/lW-APP-Y26-HI5752';

function getAppDownloadUrl() {
  return String(process.env.SMARTSTOCK_APP_DOWNLOAD_URL || DEFAULT_APP_DOWNLOAD_URL).trim();
}

function getShareExpiryDays() {
  const n = Number(process.env.FILE_SHARE_EXPIRY_DAYS);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 365) : 30;
}

function createFileShareService(deps) {
  const {
    getDb,
    getAdmin,
    getBucket,
    notificationService,
    safeClientDocId,
  } = deps;

  const tokenRateLimits = new Map();

  function isTokenRateLimited(token, limitPerHour = 20) {
    const now = Date.now();
    const oneHourAgo = now - 60 * 60 * 1000;
    const list = (tokenRateLimits.get(token) || []).filter((ts) => ts > oneHourAgo);
    if (list.length >= limitPerHour) {
      tokenRateLimits.set(token, list);
      return true;
    }
    list.push(now);
    tokenRateLimits.set(token, list);
    return false;
  }

  async function uploadOrVerifyStorage({ org_id, shareId, file_name, file_type, buffer, storage_path }) {
    // CLOUDINARY FIX: remote URL needs no Firebase Storage at all.
    if (isRemoteUrl(storage_path)) {
      return { storage_path: String(storage_path).trim(), uploadedByBackend: false, isRemoteUrl: true };
    }
    const bucket = getBucket();
    if (!bucket) {
      throw new Error('STORAGE_NOT_CONFIGURED');
    }
    if (buffer) {
      const targetPath = `shared_files/${org_id}/${shareId}/${file_name}`;
      const fileObj = bucket.file(targetPath);
      await fileObj.save(buffer, {
        metadata: { contentType: file_type },
        resumable: false,
      });
      return { storage_path: targetPath, uploadedByBackend: true };
    }
    const fileObj = bucket.file(storage_path);
    const [exists] = await fileObj.exists();
    if (!exists) {
      throw new Error('STORAGE_FILE_NOT_FOUND');
    }
    return { storage_path, uploadedByBackend: false };
  }

  async function deleteStorageQuietly(storagePath) {
    // CLOUDINARY FIX: never try to delete a remote URL from Firebase bucket.
    if (!storagePath || isRemoteUrl(storagePath)) return;
    try {
      const bucket = getBucket();
      if (bucket && storagePath) {
        await bucket.file(storagePath).delete({ ignoreNotFound: true });
      }
    } catch {}
  }

  async function createSignedReadUrl(shareOrPath, expiresMinutes = 15) {
    const shareObj = typeof shareOrPath === 'object' && shareOrPath !== null ? shareOrPath : null;
    const storagePath = shareObj ? (shareObj.storage_path || shareObj.file_url || '') : String(shareOrPath || '');
    if (isRemoteUrl(storagePath)) {
      const apiKey = String(process.env.CLOUDINARY_API_KEY || '').trim();
      const apiSecret = String(process.env.CLOUDINARY_API_SECRET || '').trim();
      const parsed = parseCloudinaryUrlInfo(storagePath);
      const publicId = shareObj?.public_id || parsed?.publicId || '';
      const resourceType = shareObj?.resource_type || parsed?.resourceType || 'raw';
      const deliveryType = shareObj?.delivery_type || parsed?.deliveryType || 'authenticated';
      const format = shareObj?.format || parsed?.format || '';
      if (apiKey && apiSecret && publicId) {
        const signed = buildCloudinarySignedDownloadUrl({
          cloudName: parsed?.cloudName || getCloudinaryCloudName(),
          apiKey,
          apiSecret,
          publicId,
          resourceType,
          deliveryType,
          format,
          expiresInSeconds: Math.max(60, Number(expiresMinutes || 15) * 60),
        });
        if (signed) return signed;
      }
      return String(storagePath).trim();
    }
    const bucket = getBucket();
    if (!bucket) throw new Error('STORAGE_NOT_CONFIGURED');
    const [url] = await bucket.file(storagePath).getSignedUrl({
      version: 'v4',
      action: 'read',
      expires: Date.now() + expiresMinutes * 60 * 1000,
    });
    return url;
  }

  async function sendExternalShareMessage({ channel, toEmail, toPhone, shareDoc, shareUrl }) {
    const senderLabel = shareDoc.sender_org_name || shareDoc.sender_name || shareDoc.org_id;
    const amountSuffix = shareDoc.amount
      ? ` (${shareDoc.currency_symbol || '₦'}${Number(shareDoc.amount).toLocaleString('en-GB')})`
      : '';
    const fileLabel = `${shareDoc.invoice_id ? `Invoice ${shareDoc.invoice_id}` : shareDoc.file_name}${amountSuffix}`;
    const appUrl = getAppDownloadUrl();

    if (channel === 'email') {
      const apiKey = process.env.RESEND_API_KEY || '';
      const fromEmail = process.env.RESEND_FROM_EMAIL || 'SmartStock <noreply@yourdomain.com>';
      if (!apiKey) {
        return { ok: false, status: 'FAILED', error: 'PROVIDER_NOT_CONFIGURED: Missing RESEND_API_KEY', missing: ['RESEND_API_KEY'] };
      }
      if (!notificationService.isValidEmail(toEmail)) {
        return { ok: false, status: 'FAILED', error: 'INVALID_RECIPIENT_EMAIL' };
      }
      const subject = `[SmartStock] ${senderLabel} sent you ${fileLabel}`;
      const text = [
        `SmartStock Document Share`,
        ``,
        `${senderLabel} sent you ${fileLabel}.`,
        shareDoc.note ? `Note: ${shareDoc.note}` : null,
        ``,
        `View / Download file (no app required): ${shareUrl}`,
        `Link expires on ${String(shareDoc.expires_at).slice(0, 10)}.`,
        appUrl ? `` : null,
        appUrl ? `Optional: Get SmartStock App: ${appUrl}` : null,
      ].filter((l) => l !== null).join('\n');

      const html = `
        <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;background:#0F241D;color:#FDF6E9;padding:24px;border-radius:12px;max-width:600px;margin:0 auto;border:1px solid #2A4A3E;">
          <h2 style="margin:0 0 6px 0;color:#FDF6E9;">SmartStock Document Share</h2>
          <p style="margin:0 0 16px 0;color:#8AA99B;font-size:13px;">${escapeHtml(senderLabel)} shared a ${escapeHtml(shareDoc.doc_type || 'document')} with you.</p>
          <div style="background:#1E3A30;padding:14px;border-radius:8px;border:1px solid #2A4A3E;margin-bottom:18px;">
            <div style="color:#F59E0B;font-weight:800;font-size:15px;">${escapeHtml(fileLabel)}</div>
            <div style="color:#8AA99B;font-size:12px;margin-top:4px;">File: ${escapeHtml(shareDoc.file_name)}</div>
            ${shareDoc.note ? `<div style="color:#FDF6E9;font-size:13px;margin-top:8px;">Note: ${escapeHtml(shareDoc.note)}</div>` : ''}
          </div>
          <a href="${escapeHtml(shareUrl)}" style="display:inline-block;background:#F59E0B;color:#0B3B2E;text-decoration:none;font-weight:800;padding:12px 20px;border-radius:8px;font-size:14px;">View & Download File</a>
          <p style="margin:16px 0 0 0;color:#8AA99B;font-size:11px;">No SmartStock account needed.${appUrl ? ` Optional: <a href="${escapeHtml(appUrl)}" style="color:#FDF6E9;">Get SmartStock App</a>` : ''}</p>
        </div>
      `;

      const res = await notificationService.fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ from: fromEmail, to: [toEmail], subject, text, html }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { ok: false, status: 'FAILED', error: data?.message || `RESEND_HTTP_${res.status}`, provider_response: data };
      }
      return { ok: true, status: 'SENT', provider_id: data?.id || '', provider_response: data };
    }

    if (channel === 'sms') {
      const sid = process.env.TWILIO_ACCOUNT_SID || '';
      const authToken = process.env.TWILIO_AUTH_TOKEN || '';
      const fromNumber = process.env.TWILIO_PHONE_NUMBER || '';
      if (!sid || !authToken || !fromNumber) {
        return {
          ok: false,
          status: 'FAILED',
          error: 'PROVIDER_NOT_CONFIGURED: Missing Twilio env vars',
          missing: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER'].filter((k) => !process.env[k]),
        };
      }
      const e164 = notificationService.normalizeE164Phone(toPhone);
      if (!e164) return { ok: false, status: 'FAILED', error: 'INVALID_E164_PHONE' };

      const smsText = `SmartStock: ${senderLabel} sent you ${fileLabel}. View file: ${shareUrl}`;
      const params = new URLSearchParams({ To: e164, From: fromNumber, Body: smsText });
      const basic = Buffer.from(`${sid}:${authToken}`).toString('base64');
      const res = await notificationService.fetchImpl(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`,
        {
          method: 'POST',
          headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: params.toString(),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { ok: false, status: 'FAILED', error: data?.message || `TWILIO_HTTP_${res.status}`, provider_response: data };
      }
      return { ok: true, status: 'SENT', provider_id: data?.sid || '', provider_response: data };
    }

    if (channel === 'whatsapp') {
      const token = process.env.WHATSAPP_TOKEN || '';
      const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID || '';
      const wabaId = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '';
      if (!token || !phoneNumberId || !wabaId) {
        return {
          ok: false,
          status: 'FAILED',
          error: 'PROVIDER_NOT_CONFIGURED: Missing WhatsApp Cloud API env vars',
          missing: ['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_BUSINESS_ACCOUNT_ID'].filter((k) => !process.env[k]),
        };
      }
      const e164 = notificationService.normalizeE164Phone(toPhone);
      if (!e164) return { ok: false, status: 'FAILED', error: 'INVALID_E164_PHONE' };

      const tplName = notificationService.WHATSAPP_TEMPLATES.FILE_SHARED.name;
      const tplCheck = await notificationService.verifyWhatsAppTemplateApproved(tplName, new Map());
      if (!tplCheck.approved) {
        return {
          ok: false,
          status: tplCheck.status || 'BLOCKED_MISSING_TEMPLATE',
          error: tplCheck.error,
          provider_response: tplCheck.provider_response || null,
        };
      }

      const waTo = e164.replace(/^\+/, '');
      const res = await notificationService.fetchImpl(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: waTo,
            type: 'template',
            template: {
              name: tplName,
              language: { code: 'en' },
              components: [
                {
                  type: 'body',
                  parameters: [
                    { type: 'text', text: String(senderLabel) },
                    { type: 'text', text: String(fileLabel) },
                    { type: 'text', text: String(shareUrl) },
                  ],
                },
              ],
            },
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { ok: false, status: 'FAILED', error: data?.error?.message || `WHATSAPP_HTTP_${res.status}`, provider_response: data };
      }
      return { ok: true, status: 'SENT', provider_id: data?.messages?.[0]?.id || '', provider_response: data };
    }

    return { ok: false, status: 'FAILED', error: 'INVALID_DELIVERY_CHANNEL' };
  }

  async function sendShare({ user, body }) {
    const db = getDb();
    const org_id = String(user.org_id || '').trim().toUpperCase();
    const now = new Date().toISOString();

    if (body.clientId) {
      const existingDoc = await db.collection('file_shares').doc(safeClientDocId(org_id, body.clientId)).get();
      if (existingDoc.exists) {
        const d = existingDoc.data();
        return { ok: true, deduped: true, share: d, shareUrl: buildPublicShareUrl(d.shareToken) };
      }
    }

    let fileCheck = { ok: true, file_name: sanitizeFileName(body.file_name || 'document.pdf'), file_type: 'application/pdf', file_size: 0, buffer: null, storage_path: '', isRemoteUrl: false };
    const isLpoShareWithoutFile = String(body.doc_type || '').toLowerCase() === 'lpo' && !!body.order_id && !body.file_base64 && !body.file_buffer && !body.storage_path && !body.file_url;
    if (!isLpoShareWithoutFile) {
      fileCheck = validateFileInput({
        file_name: body.file_name,
        file_type: body.file_type,
        file_size: body.file_size,
        file_base64: body.file_base64,
        file_buffer: body.file_buffer,
        storage_path: body.storage_path,
        file_url: body.file_url,
        org_id,
      });
      if (!fileCheck.ok) {
        const err = new Error(fileCheck.error);
        err.statusCode = 400;
        throw err;
      }
    }

    let recipient_uid = body.recipient_uid ? String(body.recipient_uid).trim() : null;
    let recipient_org_id = body.recipient_org_id ? String(body.recipient_org_id).trim().toUpperCase() : null;
    let recipient_name = String(body.recipient_name || '').trim();
    let recipient_phone = body.recipient_phone ? notificationService.normalizeE164Phone(body.recipient_phone) : null;
    let recipient_email = body.recipient_email ? String(body.recipient_email).trim().toLowerCase() : null;

    if (body.recipient_phone && !recipient_phone) {
      const err = new Error('INVALID_RECIPIENT_PHONE');
      err.statusCode = 400;
      throw err;
    }
    if (recipient_email && !notificationService.isValidEmail(recipient_email)) {
      const err = new Error('INVALID_RECIPIENT_EMAIL');
      err.statusCode = 400;
      throw err;
    }

    if (recipient_uid) {
      const recSnap = await db.collection('users').doc(recipient_uid).get();
      if (!recSnap.exists) {
        const err = new Error('RECIPIENT_USER_NOT_FOUND');
        err.statusCode = 404;
        throw err;
      }
      const recData = recSnap.data() || {};
      recipient_org_id = String(recData.org_id || '').trim().toUpperCase() || null;
      recipient_name = recipient_name || recData.fullName || recData.name || recData.org_name || 'SmartStock User';
      recipient_email = recipient_email || (recData.email ? String(recData.email).trim().toLowerCase() : null);
      recipient_phone = recipient_phone || notificationService.normalizeE164Phone(recData.phone || recData.phone_number || recData.whatsapp || '');
    } else if (recipient_org_id) {
      recipient_name = recipient_name || recipient_org_id;
    } else {
      if (!recipient_name) {
        const err = new Error('MISSING_RECIPIENT_NAME');
        err.statusCode = 400;
        throw err;
      }
      if (!recipient_phone && !recipient_email) {
        const err = new Error('MISSING_RECIPIENT_CONTACT');
        err.statusCode = 400;
        throw err;
      }
    }

    const deliveryChannel = body.channel ? String(body.channel).toLowerCase() : ((recipient_uid || recipient_org_id) ? 'push' : (recipient_phone ? 'whatsapp' : 'email'));
    if (!recipient_uid && !recipient_org_id && !['sms', 'whatsapp', 'email'].includes(deliveryChannel)) {
      const err = new Error('INVALID_DELIVERY_CHANNEL');
      err.statusCode = 400;
      throw err;
    }
    if (!recipient_uid && !recipient_org_id && deliveryChannel === 'email' && !recipient_email) {
      const err = new Error('MISSING_RECIPIENT_EMAIL');
      err.statusCode = 400;
      throw err;
    }
    if (!recipient_uid && !recipient_org_id && (deliveryChannel === 'sms' || deliveryChannel === 'whatsapp') && !recipient_phone) {
      const err = new Error('MISSING_RECIPIENT_PHONE');
      err.statusCode = 400;
      throw err;
    }

    const shareRef = body.clientId
      ? db.collection('file_shares').doc(safeClientDocId(org_id, body.clientId))
      : db.collection('file_shares').doc();
    const shareId = shareRef.id;
    const shareToken = crypto.randomBytes(16).toString('hex');
    const expiryDays = getShareExpiryDays();
    const expires_at = new Date(Date.now() + expiryDays * 24 * 60 * 60 * 1000).toISOString();

    const uploadRes = isLpoShareWithoutFile
      ? { storage_path: '', uploadedByBackend: false, isRemoteUrl: false }
      : await uploadOrVerifyStorage({
          org_id,
          shareId,
          file_name: fileCheck.file_name,
          file_type: fileCheck.file_type,
          buffer: fileCheck.buffer,
          storage_path: fileCheck.storage_path || body.storage_path,
        });

    const sender_name = String(user?.profile?.fullName || user?.profile?.name || user?.email || 'Sender').trim();
    const sender_org_name = String(user?.profile?.org_name || org_id).trim();
    const shareUrl = buildPublicShareUrl(shareToken);

    const inferredMeta = resolveCloudinaryResourceType({
      uploadType: 'document',
      fileName: fileCheck.file_name,
      mimeType: fileCheck.file_type,
    });
    const parsedRemote = isRemoteUrl(uploadRes.storage_path) ? parseCloudinaryUrlInfo(uploadRes.storage_path) : null;

    const shareDoc = {
      id: shareId,
      org_id,
      sender_uid: user.uid,
      sender_name,
      sender_org_name,
      recipient_uid: recipient_uid || null,
      recipient_name,
      recipient_phone: recipient_phone || null,
      recipient_email: recipient_email || null,
      recipient_org_id: recipient_org_id || null,
      file_name: fileCheck.file_name,
      original_filename: String(body.original_filename || fileCheck.file_name).slice(0, 180),
      file_type: fileCheck.file_type,
      file_size: fileCheck.file_size,
      bytes: Number(body.bytes) || fileCheck.file_size,
      resource_type: String(body.resource_type || parsedRemote?.resourceType || inferredMeta.resourceType),
      delivery_type: String(body.delivery_type || parsedRemote?.deliveryType || 'upload'),
      public_id: body.public_id ? String(body.public_id).trim().slice(0, 240) : (parsedRemote?.publicId || null),
      format: String(body.format || parsedRemote?.format || inferredMeta.format || ''),
      doc_type: String(body.doc_type || (body.invoice_id ? 'Invoice' : body.order_id ? 'LPO' : 'Document')).trim(),
      storage_path: uploadRes.storage_path,
      file_url: uploadRes.storage_path,
      shareToken,
      invoice_id: body.invoice_id ? String(body.invoice_id).trim() : null,
      order_id: body.order_id ? String(body.order_id).trim() : null,
      sku: body.sku ? String(body.sku).trim().toUpperCase() : null,
      amount: body.amount !== undefined && body.amount !== null ? Number(body.amount) || 0 : null,
      currency_symbol: body.currency_symbol ? String(body.currency_symbol).trim() : (user?.profile?.currency_symbol || '₦'),
      note: String(body.note || '').trim().slice(0, 500),
      status: 'New',
      view_count: 0,
      download_count: 0,
      expires_at,
      revoked: false,
      clientId: body.clientId || null,
      created_at: now,
      updated_at: now,
    };

    let deliveryResult = { ok: true, status: 'IN_APP', provider_id: null };
    if (!recipient_uid && !recipient_org_id) {
      deliveryResult = await sendExternalShareMessage({
        channel: deliveryChannel,
        toEmail: recipient_email,
        toPhone: recipient_phone,
        shareDoc,
        shareUrl,
      });

      if (!deliveryResult.ok) {
        if (uploadRes.uploadedByBackend) {
          await deleteStorageQuietly(uploadRes.storage_path);
        }
        const err = new Error(deliveryResult.error || 'EXTERNAL_DELIVERY_FAILED');
        err.statusCode = deliveryResult.missing?.length ? 503 : 502;
        err.missing = deliveryResult.missing || [];
        err.deliveryStatus = deliveryResult.status || 'FAILED';
        throw err;
      }
    }

    await shareRef.set(shareDoc);
    await db.collection('file_share_events').add({
      share_id: shareId,
      org_id,
      actor: user.uid,
      action: 'SENT',
      channel: deliveryChannel,
      created_at: now,
    });

    // Notification integration: FILE_SHARED notification doc
    const targetOrgForNotif = recipient_org_id || org_id;
    const notifRef = db.collection('notifications').doc();
    const notifDoc = {
      id: notifRef.id,
      org_id: targetOrgForNotif,
      branch: 'Main Warehouse',
      sku: shareDoc.sku || shareDoc.invoice_id || shareDoc.order_id || 'FILE',
      product_name: `${shareDoc.doc_type}: ${shareDoc.file_name}`,
      type: 'FILE_SHARED',
      stage: 'FILE_SHARED',
      dedupeKey: `${targetOrgForNotif}_${shareId}_FILE_SHARED_SENT_none`,
      qty: 1,
      threshold: 0,
      expiry_date: null,
      batch_no: '',
      share_id: shareId,
      sender_org_name,
      status: recipient_uid ? 'PENDING' : 'SENT',
      read: false,
      read_at: null,
      clientId: body.clientId ? `${body.clientId}-notif` : null,
      created_at: now,
      updated_at: now,
      resolved_at: null,
    };
    await notifRef.set(notifDoc);

    if (!recipient_uid) {
      await notificationService.recordDelivery({
        notification_id: notifRef.id,
        org_id,
        channel: deliveryChannel,
        recipient_uid: 'external',
        recipient_email: deliveryChannel === 'email' ? recipient_email : null,
        recipient_phone: deliveryChannel !== 'email' ? recipient_phone : null,
        status: deliveryResult.status || 'SENT',
        provider_id: deliveryResult.provider_id || null,
        provider_response: deliveryResult.provider_response || null,
        attempts: 1,
      });
    } else {
      const prefs = await notificationService.getUserPreferences(recipient_uid, recipient_org_id || org_id);
      let anySent = false;
      let anyFailed = false;

      if (prefs.push !== false) {
        const tokenSnap = await db.collection('push_tokens').where('uid', '==', recipient_uid).get();
        for (const tDoc of tokenSnap.docs) {
          const pushToken = tDoc.data()?.token;
          if (!notificationService.isValidExpoPushToken(pushToken)) continue;
          const res = await notificationService.sendExpoPush(
            { id: tDoc.id, ...tDoc.data() },
            {
              id: notifRef.id,
              org_id: recipient_org_id || org_id,
              branch: 'Main Warehouse',
              sku: shareDoc.sku || 'FILE',
              product_name: `${sender_org_name} sent ${shareDoc.file_name}`,
              type: 'FILE_SHARED',
              stage: 'FILE_SHARED',
              qty: 1,
              threshold: 0,
              expiry_date: null,
            }
          );
          await notificationService.recordDelivery({
            notification_id: notifRef.id,
            org_id: recipient_org_id || org_id,
            channel: 'push',
            recipient_uid,
            ...res,
          });
          if (res.ok) anySent = true;
          else anyFailed = true;
        }
      }

      if (prefs.email === true && recipient_email && process.env.RESEND_API_KEY) {
        const verified = await notificationService.isAuthEmailVerified(recipient_uid);
        if (verified) {
          const emailRes = await sendExternalShareMessage({
            channel: 'email',
            toEmail: recipient_email,
            toPhone: null,
            shareDoc,
            shareUrl,
          });
          await notificationService.recordDelivery({
            notification_id: notifRef.id,
            org_id: recipient_org_id || org_id,
            channel: 'email',
            recipient_uid,
            recipient_email,
            ...emailRes,
          });
          if (emailRes.ok) anySent = true;
          else anyFailed = true;
        }
      }

      await notifRef.update({
        status: anySent ? 'SENT' : (anyFailed ? 'FAILED' : 'SENT'),
        updated_at: new Date().toISOString(),
      });
    }

    return {
      ok: true,
      deduped: false,
      share: sanitizeShareForOwner(shareDoc),
      shareUrl,
      delivery: {
        channel: deliveryChannel,
        status: deliveryResult.status,
        provider_id: deliveryResult.provider_id || null,
      },
    };
  }

  function sanitizeShareForOwner(s) {
    const copy = { ...s };
    delete copy.storage_path;
    delete copy.file_url;
    return copy;
  }

  function sanitizeShareForRecipient(s) {
    const copy = { ...s };
    delete copy.storage_path;
    delete copy.file_url;
    delete copy.shareToken;
    return copy;
  }

  async function listInbox(user) {
    const db = getDb();
    const uid = user.uid;
    const rawOrg = String(user.org_id || '').trim();
    const org_id = rawOrg.toUpperCase();

    const queries = [
      db.collection('file_shares').where('recipient_uid', '==', uid).get(),
      db.collection('file_shares').where('recipient_org_id', '==', org_id).get(),
      db.collection('file_shares').where('org_id', '==', org_id).get(),
      db.collection('file_shares').where('sender_uid', '==', uid).get(),
    ];
    if (rawOrg && rawOrg !== org_id) {
      queries.push(db.collection('file_shares').where('org_id', '==', rawOrg).get());
    }

    const [byUidSnap, byRecOrgSnap, bySentOrgSnap, bySenderUidSnap, byRawOrgSnap] = await Promise.all(queries);

    const receivedMap = new Map();
    for (const d of [...byUidSnap.docs, ...byRecOrgSnap.docs]) {
      const data = d.data() || {};
      const recOrg = String(data.recipient_org_id || '').trim().toUpperCase();
      if (data.recipient_uid === uid || (recOrg && recOrg === org_id)) {
        receivedMap.set(d.id, sanitizeShareForRecipient({ id: d.id, ...data }));
      }
    }

    const sentMap = new Map();
    const sentDocs = [
      ...bySentOrgSnap.docs,
      ...bySenderUidSnap.docs,
      ...(byRawOrgSnap ? byRawOrgSnap.docs : []),
    ];
    for (const d of sentDocs) {
      const data = d.data() || {};
      const shareOrg = String(data.org_id || '').trim().toUpperCase();
      if (shareOrg === org_id) {
        sentMap.set(d.id, sanitizeShareForOwner({ id: d.id, ...data }));
      }
    }

    const sent = Array.from(sentMap.values())
      .sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime());

    const received = Array.from(receivedMap.values())
      .sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime());

    return { received, sent };
  }

  async function getPublicShareByToken(token, clientIp = 'unknown') {
    const db = getDb();
    const cleanToken = String(token || '').trim();
    if (!cleanToken || cleanToken.length < 16) {
      return { status: 404, body: { ok: false, error: 'SHARE_NOT_FOUND' } };
    }

    if (isTokenRateLimited(cleanToken, 20)) {
      return { status: 429, body: { ok: false, error: 'RATE_LIMITED: Too many views for this link. Try again later.' } };
    }

    const snap = await db.collection('file_shares').where('shareToken', '==', cleanToken).limit(1).get();
    if (snap.empty) {
      return { status: 404, body: { ok: false, error: 'SHARE_NOT_FOUND' } };
    }

    const docSnap = snap.docs[0];
    const share = { id: docSnap.id, ...docSnap.data() };

    if (share.revoked) {
      return { status: 410, body: { ok: false, error: 'SHARE_REVOKED', message: 'This share link has been revoked by the sender.' } };
    }
    if (share.expires_at && new Date(share.expires_at).getTime() <= Date.now()) {
      return { status: 410, body: { ok: false, error: 'SHARE_EXPIRED', message: 'Link expired - ask sender to resend.' } };
    }

    const downloadUrl = await createSignedReadUrl(share, 15);
    const now = new Date().toISOString();
    const nextStatus = share.status === 'New' ? 'Viewed' : share.status;

    await docSnap.ref.update({
      view_count: (Number(share.view_count) || 0) + 1,
      status: nextStatus,
      updated_at: now,
    });
    await db.collection('file_share_events').add({
      share_id: share.id,
      org_id: share.org_id,
      actor: 'public',
      ip: String(clientIp || 'unknown'),
      action: 'VIEWED',
      created_at: now,
    });

    return {
      status: 200,
      body: {
        ok: true,
        share: {
          id: share.id,
          sender_name: share.sender_name,
          sender_org_name: share.sender_org_name,
          recipient_name: share.recipient_name,
          file_name: share.file_name,
          file_type: share.file_type,
          file_size: share.file_size,
          doc_type: share.doc_type,
          invoice_id: share.invoice_id || null,
          order_id: share.order_id || null,
          amount: share.amount ?? null,
          currency_symbol: share.currency_symbol || '₦',
          note: share.note || '',
          created_at: share.created_at,
          expires_at: share.expires_at,
        },
        downloadUrl,
        appDownloadUrl: getAppDownloadUrl(),
      },
    };
  }

  async function revokeShare({ user, shareId }) {
    const db = getDb();
    const ref = db.collection('file_shares').doc(String(shareId || '').trim());
    const snap = await ref.get();
    if (!snap.exists) {
      const err = new Error('SHARE_NOT_FOUND');
      err.statusCode = 404;
      throw err;
    }
    const share = snap.data() || {};
    if (String(share.org_id || '').toUpperCase() !== String(user.org_id || '').toUpperCase()) {
      const err = new Error('WRONG_ORG');
      err.statusCode = 403;
      throw err;
    }
    if (share.sender_uid !== user.uid) {
      const err = new Error('ONLY_SENDER_CAN_REVOKE');
      err.statusCode = 403;
      throw err;
    }
    const now = new Date().toISOString();
    await ref.update({ revoked: true, status: 'Revoked', updated_at: now });
    await db.collection('file_share_events').add({
      share_id: snap.id,
      org_id: user.org_id,
      actor: user.uid,
      action: 'REVOKED',
      created_at: now,
    });
    return { ok: true, id: snap.id, status: 'Revoked' };
  }

  async function markViewedOrDownloaded({ user, shareId, shareToken, action = 'VIEWED', includeSignedUrl = false, clientIp = 'unknown' }) {
    const db = getDb();
    const act = String(action || 'VIEWED').toUpperCase() === 'DOWNLOADED' ? 'DOWNLOADED' : 'VIEWED';
    let docSnap = null;

    if (shareToken && !user) {
      const snap = await db.collection('file_shares').where('shareToken', '==', String(shareToken).trim()).limit(1).get();
      if (snap.empty) {
        const err = new Error('SHARE_NOT_FOUND');
        err.statusCode = 404;
        throw err;
      }
      docSnap = snap.docs[0];
    } else if (user && shareId) {
      const s = await db.collection('file_shares').doc(String(shareId).trim()).get();
      if (!s.exists) {
        const err = new Error('SHARE_NOT_FOUND');
        err.statusCode = 404;
        throw err;
      }
      docSnap = s;
    } else if (recipient_org_id) {
      recipient_name = recipient_name || recipient_org_id;
    } else {
      const err = new Error('MISSING_SHARE_IDENTIFIER');
      err.statusCode = 400;
      throw err;
    }

    const share = docSnap.data() || {};
    if (user) {
      const userOrg = String(user.org_id || '').toUpperCase();
      const recOrg = String(share.recipient_org_id || '').toUpperCase();
      const shareOrg = String(share.org_id || '').toUpperCase();
      const isRecipient = share.recipient_uid === user.uid || (recOrg && recOrg === userOrg);
      const isSenderOrg = shareOrg === userOrg;
      if (!isRecipient && !isSenderOrg) {
        const err = new Error('WRONG_ORG');
        err.statusCode = 403;
        throw err;
      }
    } else {
      if (share.revoked) {
        const err = new Error('SHARE_REVOKED');
        err.statusCode = 410;
        throw err;
      }
      if (share.expires_at && new Date(share.expires_at).getTime() <= Date.now()) {
        const err = new Error('SHARE_EXPIRED');
        err.statusCode = 410;
        throw err;
      }
    }

    const now = new Date().toISOString();
    const nextStatus = act === 'DOWNLOADED'
      ? 'Downloaded'
      : (share.status === 'New' ? 'Viewed' : share.status);

    await docSnap.ref.update({
      status: nextStatus,
      ...(act === 'DOWNLOADED'
        ? { download_count: (Number(share.download_count) || 0) + 1 }
        : { view_count: (Number(share.view_count) || 0) + 1 }),
      updated_at: now,
    });

    await db.collection('file_share_events').add({
      share_id: docSnap.id,
      org_id: share.org_id,
      actor: user ? user.uid : 'public',
      ...(user ? {} : { ip: String(clientIp || 'unknown') }),
      action: act,
      created_at: now,
    });

    let signedUrl = null;
    if (includeSignedUrl) {
      if (share.revoked) {
        const err = new Error('SHARE_REVOKED');
        err.statusCode = 410;
        throw err;
      }
      signedUrl = await createSignedReadUrl(share, 15);
    }

    return { ok: true, id: docSnap.id, status: nextStatus, ...(signedUrl ? { signedUrl } : {}) };
  }

  async function respondToShare({ user, shareId, action, approvedByName }) {
    const db = getDb();
    const cleanAction = String(action || '').trim();
    if (cleanAction !== 'Accepted' && cleanAction !== 'Declined') {
      const err = new Error('INVALID_ACTION');
      err.statusCode = 400;
      throw err;
    }
    const ref = db.collection('file_shares').doc(String(shareId || '').trim());
    const snap = await ref.get();
    if (!snap.exists) {
      const err = new Error('SHARE_NOT_FOUND');
      err.statusCode = 404;
      throw err;
    }
    const share = snap.data() || {};
    const userOrg = String(user.org_id || '').trim().toUpperCase();
    const shareOrg = String(share.org_id || '').trim().toUpperCase();
    const recOrg = String(share.recipient_org_id || '').trim().toUpperCase();

    if (shareOrg === userOrg) {
      const err = new Error('SENDER_CANNOT_RESPOND');
      err.statusCode = 403;
      throw err;
    }
    const isReceiver = share.recipient_uid === user.uid || (recOrg && recOrg === userOrg);
    if (!isReceiver) {
      const err = new Error('WRONG_ORG');
      err.statusCode = 403;
      throw err;
    }
    if (share.revoked) {
      const err = new Error('SHARE_REVOKED');
      err.statusCode = 410;
      throw err;
    }
    if (share.expires_at && new Date(share.expires_at).getTime() <= Date.now()) {
      const err = new Error('SHARE_EXPIRED');
      err.statusCode = 410;
      throw err;
    }

    const now = new Date().toISOString();
    const byName = String(approvedByName || user?.profile?.fullName || user?.profile?.name || user?.email || 'Receiver').trim();
    await ref.update({
      status: cleanAction,
      responded_at: now,
      responded_by_name: byName,
      updated_at: now,
    });

    if (share.order_id) {
      const lpoRef = db.collection('lpos').doc(String(share.order_id).trim());
      const lpoSnap = await lpoRef.get();
      if (lpoSnap.exists) {
        const lpoData = lpoSnap.data() || {};
        const prevHistory = Array.isArray(lpoData.history) ? lpoData.history : [];
        await lpoRef.set(
          {
            status: cleanAction,
            approvedByName: byName,
            updatedAt: now,
            history: [
              ...prevHistory,
              { at: now, status: cleanAction, byName, note: `LPO ${cleanAction} via SmartStock` },
            ],
          },
          { merge: true }
        );
      }
    }

    await db.collection('file_share_events').add({
      share_id: snap.id,
      org_id: share.org_id,
      actor: user.uid,
      action: cleanAction.toUpperCase(),
      created_at: now,
    });

    // Notify sender org
    const notifRef = db.collection('notifications').doc();
    await notifRef.set({
      id: notifRef.id,
      org_id: shareOrg,
      branch: 'Main Warehouse',
      sku: share.order_id || share.invoice_id || 'SHARE',
      product_name: `${user?.profile?.org_name || userOrg} ${cleanAction.toLowerCase()} ${share.file_name || share.doc_type || 'shared item'}`,
      type: 'FILE_SHARED',
      stage: `SHARE_${cleanAction.toUpperCase()}`,
      dedupeKey: `${shareOrg}_${snap.id}_${cleanAction}`,
      qty: 1,
      threshold: 0,
      expiry_date: null,
      batch_no: '',
      share_id: snap.id,
      status: 'SENT',
      read: false,
      read_at: null,
      created_at: now,
      updated_at: now,
      resolved_at: null,
    });

    return { ok: true, id: snap.id, status: cleanAction };
  }

  return {
    MAX_FILE_SIZE_BYTES,
    validateFileInput,
    sendShare,
    listInbox,
    getPublicShareByToken,
    revokeShare,
    markViewedOrDownloaded,
    respondToShare,
    buildPublicShareUrl,
    getAppDownloadUrl,
  };
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

module.exports = {
  createFileShareService,
  validateFileInput,
  parseMultipartFormData,
  MAX_FILE_SIZE_BYTES,
  buildPublicShareUrl,
  getAppDownloadUrl,
};