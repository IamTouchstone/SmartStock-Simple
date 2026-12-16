const crypto = require('crypto');

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const EXPIRY_MILESTONES = [
  { days: 90, type: 'EXPIRING_90D', stage: '90D' },
  { days: 30, type: 'EXPIRING_30D', stage: '30D' },
  { days: 7, type: 'EXPIRING_7D', stage: '7D' },
  { days: 1, type: 'EXPIRING_1D', stage: '1D' },
];

const WHATSAPP_TEMPLATES = {
  LOW_STOCK: {
    name: 'smartstock_low_stock',
    language: 'en',
    params: ['product_name', 'qty', 'threshold', 'org_branch'],
    description: 'Body: SmartStock Alert: {{1}} is LOW STOCK ({{2}} left, threshold {{3}}) at {{4}}. Open SmartStock to reorder.',
  },
  EXPIRED: {
    name: 'smartstock_expired',
    language: 'en',
    params: ['product_name', 'expiry_date', 'qty', 'org_branch'],
    description: 'Body: SmartStock Alert: {{1}} EXPIRED on {{2}} ({{3}} units at {{4}}). Remove from shelf and record disposal.',
  },
  EXPIRING: {
    name: 'smartstock_expiring',
    language: 'en',
    params: ['product_name', 'stage', 'expiry_date', 'org_branch'],
    description: 'Body: SmartStock Alert: {{1}} expires in {{2}} ({{3}}) at {{4}}. Prioritize sales or check stock.',
  },
  FILE_SHARED: {
    name: 'smartstock_file_shared',
    language: 'en',
    params: ['sender_name', 'file_name', 'link'],
    description: 'Body: SmartStock: {{1}} sent you {{2}}. View or download securely: {{3}}',
  },
};

function startOfDay(date) {
  const c = new Date(date);
  c.setHours(0, 0, 0, 0);
  return c;
}

function parseDate(raw) {
  if (!raw) return null;
  if (raw instanceof Date) return isNaN(raw.getTime()) ? null : raw;
  if (typeof raw?.toDate === 'function') {
    const d = raw.toDate();
    return isNaN(d.getTime()) ? null : d;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (ymd) {
      const d = new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]));
      return isNaN(d.getTime()) ? null : d;
    }
    const d = new Date(trimmed);
    return isNaN(d.getTime()) ? null : d;
  }
  if (typeof raw === 'number') {
    const d = new Date(raw);
    return isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function expiryDay(raw) {
  const d = parseDate(raw);
  return d ? startOfDay(d) : null;
}

function formatYmd(raw) {
  const d = expiryDay(raw);
  if (!d) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function isValidEmail(email) {
  const s = String(email || '').trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s);
}

/**
 * Normalize phone numbers to E.164 format.
 * Converts Nigerian local numbers (e.g. 08012345678 -> +2348012345678).
 * Returns null if invalid.
 */
function normalizeE164Phone(raw) {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/[\s\-().]/g, '');
  if (!cleaned) return null;

  if (cleaned.startsWith('+')) {
    const digits = cleaned.slice(1);
    if (/^[1-9]\d{7,14}$/.test(digits)) return `+${digits}`;
    return null;
  }
  if (cleaned.startsWith('00')) {
    const digits = cleaned.slice(2);
    if (/^[1-9]\d{7,14}$/.test(digits)) return `+${digits}`;
    return null;
  }
  if (/^0\d{10}$/.test(cleaned)) {
    return `+234${cleaned.slice(1)}`;
  }
  if (/^234\d{10}$/.test(cleaned)) {
    return `+${cleaned}`;
  }
  if (/^[789]\d{9}$/.test(cleaned)) {
    return `+234${cleaned}`;
  }
  return null;
}

function isValidExpoPushToken(token) {
  const t = String(token || '').trim();
  return /^(ExponentPushToken|ExpoPushToken)\[[^\]]+\]$/.test(t);
}

function buildDedupeKey(org_id, sku, type, stage, expiryDate) {
  const cleanOrg = String(org_id || '').trim().toUpperCase();
  const cleanSku = String(sku || '').trim().toUpperCase();
  const cleanExp = formatYmd(expiryDate) || 'none';
  return `${cleanOrg}_${cleanSku}_${type}_${stage}_${cleanExp}`;
}

function safeDocKey(str) {
  return String(str || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 140);
}

function evaluateProductAlerts(product, totalStock, now = new Date()) {
  const today = startOfDay(now);
  const safety = Number(product.safety_stock) || 10;
  const alerts = [];
  const expiryStr = formatYmd(product.expiry_date);

  if (totalStock <= safety) {
    alerts.push({
      type: 'LOW_STOCK',
      stage: 'LOW_STOCK',
      qty: totalStock,
      threshold: safety,
      expiry_date: expiryStr || null,
      dedupeKey: buildDedupeKey(product.org_id, product.sku, 'LOW_STOCK', 'LOW_STOCK', null),
    });
  }

  const exp = expiryDay(product.expiry_date);
  if (exp) {
    const diffDays = Math.round((exp.getTime() - today.getTime()) / MS_PER_DAY);
    if (diffDays < 0) {
      alerts.push({
        type: 'EXPIRED',
        stage: 'EXPIRED',
        qty: totalStock,
        threshold: safety,
        expiry_date: expiryStr,
        dedupeKey: buildDedupeKey(product.org_id, product.sku, 'EXPIRED', 'EXPIRED', expiryStr),
      });
    } else {
      for (const m of EXPIRY_MILESTONES) {
        if (diffDays === m.days) {
          alerts.push({
            type: m.type,
            stage: m.stage,
            qty: totalStock,
            threshold: safety,
            expiry_date: expiryStr,
            dedupeKey: buildDedupeKey(product.org_id, product.sku, m.type, m.stage, expiryStr),
          });
          break;
        }
      }
    }
  }

  return alerts;
}

function getDefaultPreferences(uid, org_id) {
  return {
    uid,
    org_id,
    email: true,
    sms: false,
    whatsapp: false,
    push: true,
    sms_opt_in: false,
    whatsapp_opt_in: false,
    low_stock: true,
    expired: true,
    expiring: true,
    updated_at: null,
  };
}

function isAlertTypeEnabled(prefs, alertType) {
  if (alertType === 'LOW_STOCK') return prefs.low_stock !== false;
  if (alertType === 'EXPIRED') return prefs.expired !== false;
  if (String(alertType || '').startsWith('EXPIRING_')) return prefs.expiring !== false;
  return true;
}

function getProductBranches(invDocs, fallbackBranch = 'Main Warehouse') {
  const list = [];
  for (const d of invDocs) {
    const b = String(d.branch || '').trim();
    if (b) list.push(b);
  }
  if (list.length === 0) list.push(fallbackBranch);
  return Array.from(new Set(list));
}

function isRecipientEligibleForProduct(userProfile, productOrgId, productBranches) {
  if (!userProfile) return false;
  const userOrg = String(userProfile.org_id || '').trim().toUpperCase();
  const targetOrg = String(productOrgId || '').trim().toUpperCase();
  if (!userOrg || !targetOrg || userOrg !== targetOrg) return false;

  const role = String(userProfile.role || '').trim();
  if (['Owner', 'Admin', 'Manager'].includes(role)) return true;

  if (role === 'Staff') {
    const assigned = String(userProfile.assigned_branch || userProfile.branch || '').trim().toLowerCase();
    if (!assigned) return false;
    return (productBranches || []).some((b) => String(b || '').trim().toLowerCase() === assigned);
  }

  return false;
}

function getDeepLinkForAlert(type) {
  if (type === 'FILE_SHARED') return { screen: '/shared-files', filter: '', url: 'smartstock://shared-files' };
  if (type === 'LOW_STOCK') return { screen: '/inventory?filter=lowstock', filter: 'lowstock', url: 'smartstock://inventory?filter=lowstock' };
  if (type === 'EXPIRED') return { screen: '/inventory?filter=expired', filter: 'expired', url: 'smartstock://inventory?filter=expired' };
  if (type === 'EXPIRING_7D' || type === 'EXPIRING_1D') return { screen: '/inventory?filter=expiring7', filter: 'expiring7', url: 'smartstock://inventory?filter=expiring7' };
  if (type === 'EXPIRING_30D') return { screen: '/inventory?filter=expiring30', filter: 'expiring30', url: 'smartstock://inventory?filter=expiring30' };
  if (type === 'EXPIRING_90D') return { screen: '/inventory?filter=expiring90', filter: 'expiring90', url: 'smartstock://inventory?filter=expiring90' };
  return { screen: '/dashboard', filter: '', url: 'smartstock://dashboard' };
}

function getMissingEnvVars() {
  const missing = [];
  if (!process.env.RESEND_API_KEY) missing.push('RESEND_API_KEY');
  if (!process.env.TWILIO_ACCOUNT_SID) missing.push('TWILIO_ACCOUNT_SID');
  if (!process.env.TWILIO_AUTH_TOKEN) missing.push('TWILIO_AUTH_TOKEN');
  if (!process.env.TWILIO_PHONE_NUMBER) missing.push('TWILIO_PHONE_NUMBER');
  if (!process.env.WHATSAPP_TOKEN) missing.push('WHATSAPP_TOKEN');
  if (!process.env.WHATSAPP_PHONE_NUMBER_ID) missing.push('WHATSAPP_PHONE_NUMBER_ID');
  if (!process.env.WHATSAPP_BUSINESS_ACCOUNT_ID) missing.push('WHATSAPP_BUSINESS_ACCOUNT_ID');
  return missing;
}

function getProviderConfigStatus() {
  const missing = getMissingEnvVars();
  return {
    email: { configured: !!process.env.RESEND_API_KEY, missing: process.env.RESEND_API_KEY ? [] : ['RESEND_API_KEY'] },
    sms: {
      configured: !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_PHONE_NUMBER),
      missing: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER'].filter((k) => !process.env[k]),
    },
    whatsapp: {
      configured: !!(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID && process.env.WHATSAPP_BUSINESS_ACCOUNT_ID),
      missing: ['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_BUSINESS_ACCOUNT_ID'].filter((k) => !process.env[k]),
    },
    push: { configured: true, missing: [] },
    allMissing: missing,
  };
}

function buildEmailContent(notification, orgName) {
  const deep = getDeepLinkForAlert(notification.type);
  const webBase = String(process.env.APP_BASE_URL || 'https://smartstock-main.vercel.app').replace(/\/+$/, '');
  const orgLabel = orgName || notification.org_id;
  const branchLabel = notification.branch || 'Main Warehouse';
  const dateLabel = new Date(notification.created_at || Date.now()).toISOString().slice(0, 10);

  let headline = 'Inventory Alert';
  let statusLine = '';
  if (notification.type === 'LOW_STOCK') {
    headline = `Low Stock Alert: ${notification.product_name}`;
    statusLine = `Current stock is ${notification.qty} units (safety threshold: ${notification.threshold} units).`;
  } else if (notification.type === 'EXPIRED') {
    headline = `Expired Product Alert: ${notification.product_name}`;
    statusLine = `Expired on ${notification.expiry_date || 'N/A'} (${notification.qty} units currently recorded).`;
  } else {
    headline = `Expiring Soon (${notification.stage}): ${notification.product_name}`;
    statusLine = `Expires on ${notification.expiry_date || 'N/A'} (${notification.qty} units in stock).`;
  }

  const subject = `[SmartStock] ${headline} (${orgLabel})`;
  const text = [
    `SmartStock Automated Inventory Alert`,
    ``,
    `${headline}`,
    `${statusLine}`,
    ``,
    `Organization: ${orgLabel} (${notification.org_id})`,
    `Branch: ${branchLabel}`,
    `SKU: ${notification.sku}`,
    notification.batch_no ? `Batch: ${notification.batch_no}` : null,
    `Date: ${dateLabel}`,
    ``,
    `Open in SmartStock: ${deep.url}`,
    `Web Portal: ${webBase}`,
  ].filter((l) => l !== null).join('\n');

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; background:#0F241D; color:#FDF6E9; padding:24px; border-radius:12px; max-width:600px; margin:0 auto; border:1px solid #2A4A3E;">
      <div style="border-bottom:2px solid #F59E0B; padding-bottom:12px; margin-bottom:18px;">
        <h2 style="margin:0; color:#FDF6E9;">SmartStock</h2>
        <p style="margin:4px 0 0 0; color:#8AA99B; font-size:13px;">Automated Inventory Notification</p>
      </div>
      <h3 style="margin:0 0 8px 0; color:#F59E0B;">${escapeHtml(headline)}</h3>
      <p style="margin:0 0 16px 0; color:#FDF6E9; font-size:14px; line-height:1.5;">${escapeHtml(statusLine)}</p>
      <table style="width:100%; border-collapse:collapse; background:#1E3A30; border-radius:8px; margin-bottom:18px;">
        <tr><td style="padding:8px 12px; color:#8AA99B; font-size:13px;">Organization</td><td style="padding:8px 12px; color:#FDF6E9; font-size:13px; font-weight:700;">${escapeHtml(orgLabel)}</td></tr>
        <tr><td style="padding:8px 12px; color:#8AA99B; font-size:13px;">Branch</td><td style="padding:8px 12px; color:#FDF6E9; font-size:13px;">${escapeHtml(branchLabel)}</td></tr>
        <tr><td style="padding:8px 12px; color:#8AA99B; font-size:13px;">Product / SKU</td><td style="padding:8px 12px; color:#FDF6E9; font-size:13px;">${escapeHtml(notification.product_name)} (${escapeHtml(notification.sku)})</td></tr>
        <tr><td style="padding:8px 12px; color:#8AA99B; font-size:13px;">Quantity</td><td style="padding:8px 12px; color:#FDF6E9; font-size:13px;">${notification.qty}</td></tr>
        <tr><td style="padding:8px 12px; color:#8AA99B; font-size:13px;">${notification.type === 'LOW_STOCK' ? 'Safety Threshold' : 'Expiry Date'}</td><td style="padding:8px 12px; color:#FDF6E9; font-size:13px;">${notification.type === 'LOW_STOCK' ? notification.threshold : escapeHtml(notification.expiry_date || 'N/A')}</td></tr>
        <tr><td style="padding:8px 12px; color:#8AA99B; font-size:13px;">Date</td><td style="padding:8px 12px; color:#FDF6E9; font-size:13px;">${escapeHtml(dateLabel)}</td></tr>
      </table>
      <a href="${escapeHtml(deep.url)}" style="display:inline-block; background:#F59E0B; color:#0B3B2E; text-decoration:none; font-weight:800; padding:12px 20px; border-radius:8px; font-size:14px;">Open SmartStock App</a>
      <p style="margin:16px 0 0 0; color:#8AA99B; font-size:11px;">Deep link: ${escapeHtml(deep.url)}</p>
    </div>
  `;

  return { subject, text, html };
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildSmsBody(notification, orgName) {
  const orgBranch = `${orgName || notification.org_id}/${notification.branch || 'Main Warehouse'}`;
  if (notification.type === 'LOW_STOCK') {
    return `SmartStock: ${notification.product_name} LOW STOCK - ${notification.qty} left (threshold ${notification.threshold}) - ${orgBranch}. Open app to reorder.`;
  }
  if (notification.type === 'EXPIRED') {
    return `SmartStock: ${notification.product_name} EXPIRED (${notification.expiry_date || 'N/A'}) - ${notification.qty} units - ${orgBranch}. Open app to dispose.`;
  }
  return `SmartStock: ${notification.product_name} EXPIRING in ${notification.stage} (${notification.expiry_date || 'N/A'}) - ${notification.qty} units - ${orgBranch}. Open app to act.`;
}

function buildPushPayload(notification, token) {
  const deep = getDeepLinkForAlert(notification.type);
  let title = `SmartStock: ${notification.product_name}`;
  let body = '';
  if (notification.type === 'LOW_STOCK') {
    title = `Low Stock: ${notification.product_name}`;
    body = `${notification.qty} left (threshold ${notification.threshold}) in ${notification.branch || 'Main Warehouse'}.`;
  } else if (notification.type === 'EXPIRED') {
    title = `Expired: ${notification.product_name}`;
    body = `Expired on ${notification.expiry_date || 'N/A'} (${notification.qty} units). Tap to dispose.`;
  } else {
    title = `Expiring (${notification.stage}): ${notification.product_name}`;
    body = `Expires on ${notification.expiry_date || 'N/A'} (${notification.qty} units). Tap to view.`;
  }
  return {
    to: token,
    title,
    body,
    sound: 'default',
    data: {
      notificationId: notification.id || '',
      type: notification.type,
      sku: notification.sku,
      filter: deep.filter,
      screen: deep.screen,
      url: deep.url,
    },
  };
}

function getWhatsAppTemplateCall(notification, orgName) {
  const orgBranch = `${orgName || notification.org_id} / ${notification.branch || 'Main Warehouse'}`;
  if (notification.type === 'LOW_STOCK') {
    return {
      templateName: WHATSAPP_TEMPLATES.LOW_STOCK.name,
      language: WHATSAPP_TEMPLATES.LOW_STOCK.language,
      parameters: [
        { type: 'text', text: String(notification.product_name || notification.sku) },
        { type: 'text', text: String(notification.qty) },
        { type: 'text', text: String(notification.threshold) },
        { type: 'text', text: orgBranch },
      ],
    };
  }
  if (notification.type === 'EXPIRED') {
    return {
      templateName: WHATSAPP_TEMPLATES.EXPIRED.name,
      language: WHATSAPP_TEMPLATES.EXPIRED.language,
      parameters: [
        { type: 'text', text: String(notification.product_name || notification.sku) },
        { type: 'text', text: String(notification.expiry_date || 'N/A') },
        { type: 'text', text: String(notification.qty) },
        { type: 'text', text: orgBranch },
      ],
    };
  }
  return {
    templateName: WHATSAPP_TEMPLATES.EXPIRING.name,
    language: WHATSAPP_TEMPLATES.EXPIRING.language,
    parameters: [
      { type: 'text', text: String(notification.product_name || notification.sku) },
      { type: 'text', text: String(notification.stage || '') },
      { type: 'text', text: String(notification.expiry_date || 'N/A') },
      { type: 'text', text: orgBranch },
    ],
  };
}

function defaultDelay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sendWithRetry(fn, opts = {}) {
  const maxAttempts = opts.maxAttempts || 3;
  const baseDelayMs = opts.baseDelayMs !== undefined ? opts.baseDelayMs : 400;
  const delayFn = opts.delayFn || defaultDelay;
  let lastResult = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fn(attempt);
      lastResult = { ...res, attempts: attempt };
      if (res.ok || res.retryable === false) {
        return lastResult;
      }
    } catch (err) {
      lastResult = {
        ok: false,
        status: 'FAILED',
        error: err?.message || 'PROVIDER_ERROR',
        retryable: err?.retryable !== false,
        attempts: attempt,
      };
      if (lastResult.retryable === false) {
        return lastResult;
      }
    }
    if (attempt < maxAttempts && baseDelayMs > 0) {
      await delayFn(baseDelayMs * Math.pow(2, attempt - 1));
    }
  }
  return lastResult || { ok: false, status: 'FAILED', error: 'MAX_RETRIES_EXCEEDED', attempts: maxAttempts };
}

function createNotificationService(deps) {
  const {
    getDb,
    getAdmin,
    fetchImpl = (...args) => fetch(...args),
    delayFn = defaultDelay,
    retryBaseDelayMs = 400,
  } = deps;

  async function sendEmailViaResend(toEmail, notification, orgName) {
    const apiKey = process.env.RESEND_API_KEY || '';
    const fromEmail = process.env.RESEND_FROM_EMAIL || 'SmartStock <noreply@yourdomain.com>';
    if (!apiKey) {
      return { ok: false, status: 'FAILED', retryable: false, error: 'PROVIDER_NOT_CONFIGURED: Missing RESEND_API_KEY' };
    }
    if (!isValidEmail(toEmail)) {
      return { ok: false, status: 'FAILED', retryable: false, error: 'INVALID_EMAIL' };
    }

    const { subject, text, html } = buildEmailContent(notification, orgName);
    const res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [toEmail],
        subject,
        text,
        html,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const retryable = res.status >= 500 || res.status === 429;
      return {
        ok: false,
        status: 'FAILED',
        retryable,
        error: data?.message || data?.error || `RESEND_HTTP_${res.status}`,
        provider_response: data,
      };
    }
    return {
      ok: true,
      status: 'SENT',
      provider_id: data?.id || '',
      provider_response: data,
    };
  }

  async function sendSmsViaTwilio(toPhoneE164, notification, orgName) {
    const sid = process.env.TWILIO_ACCOUNT_SID || '';
    const authToken = process.env.TWILIO_AUTH_TOKEN || '';
    const fromNumber = process.env.TWILIO_PHONE_NUMBER || '';
    if (!sid || !authToken || !fromNumber) {
      return {
        ok: false,
        status: 'FAILED',
        retryable: false,
        error: 'PROVIDER_NOT_CONFIGURED: Missing TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, or TWILIO_PHONE_NUMBER',
      };
    }
    const normalizedTo = normalizeE164Phone(toPhoneE164);
    if (!normalizedTo) {
      return { ok: false, status: 'FAILED', retryable: false, error: 'INVALID_E164_PHONE' };
    }

    const bodyText = buildSmsBody(notification, orgName);
    const params = new URLSearchParams({
      To: normalizedTo,
      From: fromNumber,
      Body: bodyText,
    });
    const basic = Buffer.from(`${sid}:${authToken}`).toString('base64');
    const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const retryable = res.status >= 500 || res.status === 429;
      return {
        ok: false,
        status: 'FAILED',
        retryable,
        error: data?.message || `TWILIO_HTTP_${res.status}`,
        provider_response: data,
      };
    }
    return {
      ok: true,
      status: 'SENT',
      provider_id: data?.sid || '',
      provider_response: data,
    };
  }

  async function verifyWhatsAppTemplateApproved(templateName, templateCache) {
    const token = process.env.WHATSAPP_TOKEN || '';
    const wabaId = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '';
    if (templateCache && templateCache.has(templateName)) {
      return templateCache.get(templateName);
    }

    const url = `https://graph.facebook.com/v21.0/${encodeURIComponent(wabaId)}/message_templates?name=${encodeURIComponent(templateName)}`;
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const result = {
        approved: false,
        status: 'FAILED',
        retryable: res.status >= 500 || res.status === 429,
        error: data?.error?.message || `WHATSAPP_TEMPLATE_CHECK_HTTP_${res.status}`,
        provider_response: data,
      };
      if (!result.retryable && templateCache) templateCache.set(templateName, result);
      return result;
    }

    const list = Array.isArray(data?.data) ? data.data : [];
    const match = list.find((t) => t?.name === templateName);
    const approved = !!(match && String(match.status || '').toUpperCase() === 'APPROVED');
    const result = approved
      ? { approved: true }
      : {
          approved: false,
          status: 'BLOCKED_MISSING_TEMPLATE',
          retryable: false,
          error: `BLOCKED_MISSING_TEMPLATE: WhatsApp template "${templateName}" is ${match?.status || 'not found'}`,
          provider_response: data,
        };
    if (templateCache) templateCache.set(templateName, result);
    return result;
  }

  async function sendWhatsAppViaCloudApi(toPhoneE164, notification, orgName, templateCache) {
    const token = process.env.WHATSAPP_TOKEN || '';
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID || '';
    const wabaId = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '';
    if (!token || !phoneNumberId || !wabaId) {
      return {
        ok: false,
        status: 'FAILED',
        retryable: false,
        error: 'PROVIDER_NOT_CONFIGURED: Missing WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, or WHATSAPP_BUSINESS_ACCOUNT_ID',
      };
    }

    const normalizedTo = normalizeE164Phone(toPhoneE164);
    if (!normalizedTo) {
      return { ok: false, status: 'FAILED', retryable: false, error: 'INVALID_E164_PHONE' };
    }

    const tpl = getWhatsAppTemplateCall(notification, orgName);
    const tplCheck = await verifyWhatsAppTemplateApproved(tpl.templateName, templateCache);
    if (!tplCheck.approved) {
      return {
        ok: false,
        status: tplCheck.status || 'BLOCKED_MISSING_TEMPLATE',
        retryable: !!tplCheck.retryable,
        error: tplCheck.error,
        provider_response: tplCheck.provider_response || null,
      };
    }

    const waTo = normalizedTo.replace(/^\+/, '');
    const res = await fetchImpl(`https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: waTo,
        type: 'template',
        template: {
          name: tpl.templateName,
          language: { code: tpl.language },
          components: [
            {
              type: 'body',
              parameters: tpl.parameters,
            },
          ],
        },
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const retryable = res.status >= 500 || res.status === 429;
      return {
        ok: false,
        status: 'FAILED',
        retryable,
        error: data?.error?.message || `WHATSAPP_HTTP_${res.status}`,
        provider_response: data,
      };
    }

    const msgId = data?.messages?.[0]?.id || '';
    return {
      ok: true,
      status: 'SENT',
      provider_id: msgId,
      provider_response: data,
    };
  }

  async function sendExpoPush(tokenDoc, notification) {
    const db = getDb();
    const token = String(tokenDoc?.token || '').trim();
    if (!isValidExpoPushToken(token)) {
      return { ok: false, status: 'FAILED', retryable: false, error: 'INVALID_EXPO_PUSH_TOKEN' };
    }

    const payload = buildPushPayload(notification, token);
    const headers = {
      Accept: 'application/json',
      'Accept-Encoding': 'gzip, deflate',
      'Content-Type': 'application/json',
    };
    if (process.env.EXPO_ACCESS_TOKEN) {
      headers.Authorization = `Bearer ${process.env.EXPO_ACCESS_TOKEN}`;
    }

    const res = await fetchImpl('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const retryable = res.status >= 500 || res.status === 429;
      return {
        ok: false,
        status: 'FAILED',
        retryable,
        error: data?.errors?.[0]?.message || `EXPO_PUSH_HTTP_${res.status}`,
        provider_response: data,
      };
    }

    const ticket = Array.isArray(data?.data) ? data.data[0] : data?.data;
    if (ticket?.status === 'error') {
      const errCode = ticket?.details?.error || '';
      if (errCode === 'DeviceNotRegistered' && tokenDoc?.id) {
        await db.collection('push_tokens').doc(tokenDoc.id).delete().catch(() => {});
      }
      return {
        ok: false,
        status: 'FAILED',
        retryable: false,
        error: ticket?.message || errCode || 'EXPO_PUSH_TICKET_ERROR',
        provider_response: data,
      };
    }

    return {
      ok: true,
      status: 'SENT',
      provider_id: ticket?.id || '',
      provider_response: data,
    };
  }

  async function isAuthEmailVerified(uid) {
    const admin = getAdmin();
    try {
      const userRecord = await admin.auth().getUser(uid);
      return userRecord?.emailVerified === true;
    } catch {
      return false;
    }
  }

  async function getUserPreferences(uid, org_id) {
    const db = getDb();
    const docSnap = await db.collection('notification_preferences').doc(uid).get();
    const defaults = getDefaultPreferences(uid, org_id);
    if (!docSnap.exists) return defaults;
    return { ...defaults, ...docSnap.data(), uid, org_id };
  }

  async function recordDelivery(delivery) {
    const db = getDb();
    const now = new Date().toISOString();
    const docData = {
      notification_id: delivery.notification_id,
      org_id: delivery.org_id,
      channel: delivery.channel,
      recipient_uid: delivery.recipient_uid,
      recipient_email: delivery.recipient_email || null,
      recipient_phone: delivery.recipient_phone || null,
      status: delivery.status,
      provider_id: delivery.provider_id || null,
      provider_response: delivery.provider_response || null,
      attempts: delivery.attempts || 1,
      last_attempt_at: now,
      error: delivery.error || null,
    };
    const ref = await db.collection('notification_deliveries').add(docData);
    return { id: ref.id, ...docData };
  }

  async function dispatchNotificationToOrg(notification, orgName, productBranches) {
    const db = getDb();
    const usersSnap = await db.collection('users').where('org_id', '==', notification.org_id).get();
    const tokenSnap = await db.collection('push_tokens').where('org_id', '==', notification.org_id).get();

    const tokensByUid = new Map();
    tokenSnap.forEach((d) => {
      const t = { id: d.id, ...d.data() };
      if (!tokensByUid.has(t.uid)) tokensByUid.set(t.uid, []);
      tokensByUid.get(t.uid).push(t);
    });

    const templateCache = new Map();
    let sentCount = 0;
    let failedCount = 0;
    const deliveries = [];

    for (const userDoc of usersSnap.docs) {
      const u = userDoc.data() || {};
      const uid = u.uid || userDoc.id;
      if (!isRecipientEligibleForProduct({ ...u, uid }, notification.org_id, productBranches)) {
        continue;
      }

      const prefs = await getUserPreferences(uid, notification.org_id);
      if (!isAlertTypeEnabled(prefs, notification.type)) {
        continue;
      }

      // 1. EMAIL: requires user.email + Firebase Auth emailVerified == true + prefs.email == true
      const userEmail = String(u.email || '').trim();
      if (prefs.email === true && isValidEmail(userEmail)) {
        const verified = await isAuthEmailVerified(uid);
        if (verified) {
          const res = await sendWithRetry(() => sendEmailViaResend(userEmail, notification, orgName), {
            baseDelayMs: retryBaseDelayMs,
            delayFn,
          });
          const rec = await recordDelivery({
            notification_id: notification.id,
            org_id: notification.org_id,
            channel: 'email',
            recipient_uid: uid,
            recipient_email: userEmail,
            ...res,
          });
          deliveries.push(rec);
          if (res.ok) sentCount++;
          else failedCount++;
        }
      }

      // 2. SMS: requires valid E.164 phone + prefs.sms == true + explicit sms_opt_in == true
      const rawPhone = u.phone || u.phone_number || u.phoneNumber || '';
      const e164Phone = normalizeE164Phone(rawPhone);
      if (prefs.sms === true && prefs.sms_opt_in === true && e164Phone) {
        const res = await sendWithRetry(() => sendSmsViaTwilio(e164Phone, notification, orgName), {
          baseDelayMs: retryBaseDelayMs,
          delayFn,
        });
        const rec = await recordDelivery({
          notification_id: notification.id,
          org_id: notification.org_id,
          channel: 'sms',
          recipient_uid: uid,
          recipient_phone: e164Phone,
          ...res,
        });
        deliveries.push(rec);
        if (res.ok) sentCount++;
        else failedCount++;
      }

      // 3. WHATSAPP: requires valid E.164 phone + prefs.whatsapp == true + explicit whatsapp_opt_in == true
      const waRawPhone = u.whatsapp || rawPhone;
      const waPhone = normalizeE164Phone(waRawPhone);
      if (prefs.whatsapp === true && prefs.whatsapp_opt_in === true && waPhone) {
        const res = await sendWithRetry(
          () => sendWhatsAppViaCloudApi(waPhone, notification, orgName, templateCache),
          { baseDelayMs: retryBaseDelayMs, delayFn }
        );
        const rec = await recordDelivery({
          notification_id: notification.id,
          org_id: notification.org_id,
          channel: 'whatsapp',
          recipient_uid: uid,
          recipient_phone: waPhone,
          ...res,
        });
        deliveries.push(rec);
        if (res.ok) sentCount++;
        else failedCount++;
      }

      // 4. PUSH: Expo Push API for registered tokens belonging to this user
      if (prefs.push !== false) {
        const userTokens = tokensByUid.get(uid) || [];
        for (const tokenDoc of userTokens) {
          const res = await sendWithRetry(() => sendExpoPush(tokenDoc, notification), {
            baseDelayMs: retryBaseDelayMs,
            delayFn,
          });
          const rec = await recordDelivery({
            notification_id: notification.id,
            org_id: notification.org_id,
            channel: 'push',
            recipient_uid: uid,
            ...res,
          });
          deliveries.push(rec);
          if (res.ok) sentCount++;
          else failedCount++;
        }
      }
    }

    let nextStatus = 'PENDING';
    if (sentCount > 0) nextStatus = 'SENT';
    else if (failedCount > 0) nextStatus = 'FAILED';

    await db.collection('notifications').doc(notification.id).update({
      status: nextStatus,
      updated_at: new Date().toISOString(),
    });

    return { status: nextStatus, sentCount, failedCount, deliveries };
  }

  async function resolveNotificationsForSku(org_id, sku, options = {}) {
    const db = getDb();
    const cleanOrg = String(org_id || '').trim().toUpperCase();
    const cleanSku = String(sku || '').trim().toUpperCase();
    if (!cleanOrg || !cleanSku) return 0;

    const snap = await db.collection('notifications')
      .where('org_id', '==', cleanOrg)
      .where('sku', '==', cleanSku)
      .get();

    const now = new Date().toISOString();
    const types = options.types || null;
    let resolved = 0;

    for (const d of snap.docs) {
      const data = d.data() || {};
      if (data.status === 'RESOLVED') continue;
      if (types && !types.includes(data.type)) continue;
      await d.ref.update({ status: 'RESOLVED', resolved_at: now, updated_at: now });
      resolved++;
    }
    return resolved;
  }

  async function resolveLowStockIfReplenished(org_id, sku, safetyStockOverride) {
    const db = getDb();
    const cleanOrg = String(org_id || '').trim().toUpperCase();
    const cleanSku = String(sku || '').trim().toUpperCase();
    if (!cleanOrg || !cleanSku) return 0;

    const [prodSnap, invSnap] = await Promise.all([
      db.collection('products').where('org_id', '==', cleanOrg).where('sku', '==', cleanSku).limit(1).get(),
      db.collection('inventory').where('org_id', '==', cleanOrg).where('sku', '==', cleanSku).get(),
    ]);
    if (prodSnap.empty) return 0;

    const safety = safetyStockOverride !== undefined
      ? Number(safetyStockOverride) || 10
      : Number(prodSnap.docs[0].data()?.safety_stock) || 10;
    let total = 0;
    invSnap.forEach((d) => { total += Number(d.data()?.quantity) || 0; });

    if (total > safety) {
      return resolveNotificationsForSku(cleanOrg, cleanSku, { types: ['LOW_STOCK'] });
    }
    return 0;
  }

  async function resolveExpiryIfZeroStock(org_id, sku) {
    const db = getDb();
    const cleanOrg = String(org_id || '').trim().toUpperCase();
    const cleanSku = String(sku || '').trim().toUpperCase();
    if (!cleanOrg || !cleanSku) return 0;

    const invSnap = await db.collection('inventory').where('org_id', '==', cleanOrg).where('sku', '==', cleanSku).get();
    let total = 0;
    invSnap.forEach((d) => { total += Number(d.data()?.quantity) || 0; });
    if (total <= 0) {
      return resolveNotificationsForSku(cleanOrg, cleanSku, {
        types: ['EXPIRED', 'EXPIRING_90D', 'EXPIRING_30D', 'EXPIRING_7D', 'EXPIRING_1D'],
      });
    }
    return 0;
  }

  async function createNotificationDeduped(notifData, clientId) {
    const db = getDb();
    const now = new Date().toISOString();
    const existingQuery = db.collection('notifications')
      .where('org_id', '==', notifData.org_id)
      .where('dedupeKey', '==', notifData.dedupeKey);

    return db.runTransaction(async (t) => {
      const snap = await t.get(existingQuery);
      for (const docSnap of snap.docs) {
        const existing = docSnap.data() || {};
        if (existing.status !== 'RESOLVED') {
          return { created: false, deduped: true, notification: { id: docSnap.id, ...existing } };
        }
      }

      const ref = db.collection('notifications').doc();
      const docPayload = {
        id: ref.id,
        org_id: notifData.org_id,
        branch: notifData.branch || 'Main Warehouse',
        sku: notifData.sku,
        product_name: notifData.product_name || notifData.sku,
        type: notifData.type,
        stage: notifData.stage,
        dedupeKey: notifData.dedupeKey,
        qty: Number(notifData.qty) || 0,
        threshold: Number(notifData.threshold) || 10,
        expiry_date: notifData.expiry_date || null,
        batch_no: notifData.batch_no || '',
        status: 'PENDING',
        read: false,
        read_at: null,
        clientId: clientId || `cron-${safeDocKey(notifData.dedupeKey)}-${Date.now()}`,
        created_at: now,
        updated_at: now,
        resolved_at: null,
      };
      t.set(ref, docPayload);
      return { created: true, deduped: false, notification: docPayload };
    });
  }

  async function fetchAllProductsPaginated(orgFilter = null) {
    const db = getDb();
    const admin = getAdmin();
    const pageSize = 200;
    const baseQuery = orgFilter
      ? db.collection('products').where('org_id', '==', orgFilter)
      : db.collection('products');

    if (typeof baseQuery.startAfter === 'function' && admin?.firestore?.FieldPath) {
      const allDocs = [];
      let lastDoc = null;
      while (true) {
        let q = baseQuery.orderBy(admin.firestore.FieldPath.documentId()).limit(pageSize);
        if (lastDoc) q = q.startAfter(lastDoc);
        const snap = await q.get();
        if (snap.empty) break;
        allDocs.push(...snap.docs);
        if (snap.docs.length < pageSize) break;
        lastDoc = snap.docs[snap.docs.length - 1];
      }
      return allDocs;
    }

    const snap = await baseQuery.get();
    return snap.docs || [];
  }

  async function runNotificationCheck({ org_id = null, now = new Date() } = {}) {
    const db = getDb();
    const cleanOrgFilter = org_id ? String(org_id).trim().toUpperCase() : null;
    const prodDocs = await fetchAllProductsPaginated(cleanOrgFilter);

    const invQuery = cleanOrgFilter
      ? db.collection('inventory').where('org_id', '==', cleanOrgFilter)
      : db.collection('inventory');
    const invSnap = await invQuery.get();

    const invByOrgSku = new Map();
    invSnap.forEach((d) => {
      const data = d.data() || {};
      const o = String(data.org_id || '').trim().toUpperCase();
      const s = String(data.sku || '').trim().toUpperCase();
      if (!o || !s) return;
      const key = `${o}__${s}`;
      if (!invByOrgSku.has(key)) invByOrgSku.set(key, []);
      invByOrgSku.get(key).push(data);
    });

    const orgProductsMap = new Map();
    const orgNames = new Map();

    const summary = {
      checkedProducts: prodDocs.length,
      created: 0,
      deduped: 0,
      resolved: 0,
      sent: 0,
      failed: 0,
      notifications: [],
    };

    for (const pDoc of prodDocs) {
      const p = pDoc.data() || {};
      const prodOrg = String(p.org_id || '').trim().toUpperCase();
      const sku = String(p.sku || '').trim().toUpperCase();
      if (!prodOrg || !sku) continue;

      const key = `${prodOrg}__${sku}`;
      const invDocs = invByOrgSku.get(key) || [];
      const totalStock = invDocs.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
      const branches = getProductBranches(invDocs, p.receiver_branch || 'Main Warehouse');
      const primaryBranch = branches[0] || 'Main Warehouse';

      orgProductsMap.set(key, { product: { ...p, org_id: prodOrg, sku }, totalStock, branches });

      if (!orgNames.has(prodOrg)) {
        try {
          const cs = await db.collection('company_settings').doc(prodOrg).get();
          orgNames.set(prodOrg, cs.exists ? (cs.data()?.companyName || prodOrg) : prodOrg);
        } catch {
          orgNames.set(prodOrg, prodOrg);
        }
      }

      const alerts = evaluateProductAlerts({ ...p, org_id: prodOrg, sku }, totalStock, now);
      for (const alert of alerts) {
        const txRes = await createNotificationDeduped({
          org_id: prodOrg,
          branch: primaryBranch,
          sku,
          product_name: p.name || sku,
          type: alert.type,
          stage: alert.stage,
          dedupeKey: alert.dedupeKey,
          qty: alert.qty,
          threshold: alert.threshold,
          expiry_date: alert.expiry_date,
          batch_no: p.batch_no || p.batchNo || '',
        });

        if (txRes.deduped) {
          summary.deduped++;
          continue;
        }

        summary.created++;
        const dispatch = await dispatchNotificationToOrg(
          txRes.notification,
          orgNames.get(prodOrg) || prodOrg,
          branches
        );
        if (dispatch.status === 'SENT') summary.sent++;
        else if (dispatch.status === 'FAILED') summary.failed++;
        summary.notifications.push({
          ...txRes.notification,
          status: dispatch.status,
          sentCount: dispatch.sentCount,
          failedCount: dispatch.failedCount,
        });
      }
    }

    // Resolve notifications whose underlying condition cleared (replenished, deleted, or disposed to 0)
    const activeNotifQuery = cleanOrgFilter
      ? db.collection('notifications').where('org_id', '==', cleanOrgFilter)
      : db.collection('notifications');
    const activeNotifSnap = await activeNotifQuery.get();
    const resolveTime = new Date().toISOString();

    for (const nDoc of activeNotifSnap.docs) {
      const n = nDoc.data() || {};
      if (n.status === 'RESOLVED') continue;
      const nOrg = String(n.org_id || '').trim().toUpperCase();
      const nSku = String(n.sku || '').trim().toUpperCase();
      const entry = orgProductsMap.get(`${nOrg}__${nSku}`);

      let shouldResolve = false;
      if (!entry) {
        // Product deleted
        shouldResolve = true;
      } else if (n.type === 'LOW_STOCK') {
        const safety = Number(entry.product.safety_stock) || 10;
        if (entry.totalStock > safety) shouldResolve = true;
      } else if (n.type === 'EXPIRED' || String(n.type || '').startsWith('EXPIRING_')) {
        const curExpiry = formatYmd(entry.product.expiry_date);
        if (entry.totalStock <= 0 || !curExpiry || (n.expiry_date && curExpiry !== n.expiry_date)) {
          shouldResolve = true;
        }
      }

      if (shouldResolve) {
        await nDoc.ref.update({ status: 'RESOLVED', resolved_at: resolveTime, updated_at: resolveTime });
        summary.resolved++;
      }
    }

    return summary;
  }

  async function sendTestToUser(user, requestedChannel = null) {
    const db = getDb();
    const status = getProviderConfigStatus();
    const channelsToRun = requestedChannel
      ? [String(requestedChannel).toLowerCase()]
      : ['email', 'sms', 'whatsapp', 'push'];

    if (requestedChannel && !['email', 'sms', 'whatsapp', 'push'].includes(channelsToRun[0])) {
      return { ok: false, configured: false, missing: [], error: 'INVALID_CHANNEL' };
    }

    if (requestedChannel && requestedChannel !== 'push') {
      const chStatus = status[requestedChannel];
      if (!chStatus.configured) {
        return { ok: false, configured: false, missing: chStatus.missing, results: [] };
      }
    }

    const tokenSnap = await db.collection('push_tokens').where('uid', '==', user.uid).get();
    const userTokens = tokenSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

    if (!requestedChannel && status.allMissing.length === 7 && userTokens.length === 0) {
      return { ok: false, configured: false, missing: status.allMissing, results: [] };
    }
    if (requestedChannel === 'push' && userTokens.length === 0) {
      return { ok: false, configured: false, missing: ['PUSH_TOKEN_NOT_REGISTERED'], results: [] };
    }

    const now = new Date().toISOString();
    const testNotif = {
      id: `test-${user.uid}-${Date.now()}`,
      org_id: user.org_id,
      branch: user?.profile?.assigned_branch || user?.profile?.branch || 'Main Warehouse',
      sku: 'TEST-SKU',
      product_name: 'SmartStock Test Alert',
      type: 'LOW_STOCK',
      stage: 'LOW_STOCK',
      qty: 3,
      threshold: 10,
      expiry_date: null,
      created_at: now,
    };

    const orgName = user?.profile?.org_name || user.org_id;
    const results = [];

    for (const ch of channelsToRun) {
      if (ch === 'email') {
        if (!status.email.configured) {
          results.push({ channel: 'email', ok: false, status: 'NOT_CONFIGURED', missing: status.email.missing });
          continue;
        }
        const email = String(user.email || user?.profile?.email || '').trim();
        const verified = await isAuthEmailVerified(user.uid);
        if (!isValidEmail(email)) {
          results.push({ channel: 'email', ok: false, status: 'FAILED', error: 'USER_EMAIL_MISSING_OR_INVALID' });
        } else if (!verified) {
          results.push({ channel: 'email', ok: false, status: 'FAILED', error: 'EMAIL_NOT_VERIFIED' });
        } else {
          const r = await sendWithRetry(() => sendEmailViaResend(email, testNotif, orgName), {
            baseDelayMs: retryBaseDelayMs,
            delayFn,
          });
          results.push({ channel: 'email', ...r });
        }
      } else if (ch === 'sms') {
        if (!status.sms.configured) {
          results.push({ channel: 'sms', ok: false, status: 'NOT_CONFIGURED', missing: status.sms.missing });
          continue;
        }
        const prefs = await getUserPreferences(user.uid, user.org_id);
        const phone = normalizeE164Phone(user?.profile?.phone || user?.profile?.phone_number || '');
        if (!prefs.sms_opt_in) {
          results.push({ channel: 'sms', ok: false, status: 'FAILED', error: 'SMS_OPT_IN_REQUIRED' });
        } else if (!phone) {
          results.push({ channel: 'sms', ok: false, status: 'FAILED', error: 'USER_PHONE_MISSING_OR_INVALID' });
        } else {
          const r = await sendWithRetry(() => sendSmsViaTwilio(phone, testNotif, orgName), {
            baseDelayMs: retryBaseDelayMs,
            delayFn,
          });
          results.push({ channel: 'sms', ...r });
        }
      } else if (ch === 'whatsapp') {
        if (!status.whatsapp.configured) {
          results.push({ channel: 'whatsapp', ok: false, status: 'NOT_CONFIGURED', missing: status.whatsapp.missing });
          continue;
        }
        const prefs = await getUserPreferences(user.uid, user.org_id);
        const phone = normalizeE164Phone(user?.profile?.whatsapp || user?.profile?.phone || '');
        if (!prefs.whatsapp_opt_in) {
          results.push({ channel: 'whatsapp', ok: false, status: 'FAILED', error: 'WHATSAPP_OPT_IN_REQUIRED' });
        } else if (!phone) {
          results.push({ channel: 'whatsapp', ok: false, status: 'FAILED', error: 'USER_PHONE_MISSING_OR_INVALID' });
        } else {
          const r = await sendWithRetry(() => sendWhatsAppViaCloudApi(phone, testNotif, orgName, new Map()), {
            baseDelayMs: retryBaseDelayMs,
            delayFn,
          });
          results.push({ channel: 'whatsapp', ...r });
        }
      } else if (ch === 'push') {
        if (userTokens.length === 0) {
          results.push({ channel: 'push', ok: false, status: 'FAILED', error: 'PUSH_TOKEN_NOT_REGISTERED' });
        } else {
          for (const t of userTokens) {
            const r = await sendWithRetry(() => sendExpoPush(t, testNotif), {
              baseDelayMs: retryBaseDelayMs,
              delayFn,
            });
            results.push({ channel: 'push', ...r });
          }
        }
      }
    }

    const anySent = results.some((r) => r.ok);
    const allUnconfigured = results.length > 0 && results.every((r) => r.status === 'NOT_CONFIGURED');
    return {
      ok: anySent,
      configured: !allUnconfigured,
      missing: status.allMissing,
      results,
    };
  }

  function verifyCronSecret(req) {
    const secret = process.env.CRON_SECRET || '';
    if (!secret) return false;
    const headerSecret = String(req.headers['x-cron-secret'] || '').trim();
    const authHeader = String(req.headers.authorization || '').trim();
    const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
    const candidate = headerSecret || bearer;
    if (!candidate) return false;
    const a = Buffer.from(candidate);
    const b = Buffer.from(secret);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  function verifyWhatsAppWebhookSignature(req) {
    const appSecret = process.env.WHATSAPP_APP_SECRET || '';
    if (!appSecret) return { ok: false, code: 'WEBHOOK_NOT_CONFIGURED' };
    const sigHeader = String(req.headers['x-hub-signature-256'] || '').trim();
    if (!sigHeader.startsWith('sha256=')) return { ok: false, code: 'INVALID_SIGNATURE' };
    const rawBuf = req.rawBody
      ? (Buffer.isBuffer(req.rawBody) ? req.rawBody : Buffer.from(String(req.rawBody)))
      : Buffer.from(JSON.stringify(req.body || {}));
    const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBuf).digest('hex');
    const a = Buffer.from(sigHeader);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { ok: false, code: 'INVALID_SIGNATURE' };
    }
    return { ok: true };
  }

  async function processWhatsAppWebhookPayload(payload) {
    const db = getDb();
    const entries = Array.isArray(payload?.entry) ? payload.entry : [];
    let updated = 0;
    const now = new Date().toISOString();

    for (const entry of entries) {
      const changes = Array.isArray(entry?.changes) ? entry.changes : [];
      for (const change of changes) {
        const statuses = Array.isArray(change?.value?.statuses) ? change.value.statuses : [];
        for (const st of statuses) {
          const messageId = st?.id;
          if (!messageId) continue;
          const snap = await db.collection('notification_deliveries')
            .where('channel', '==', 'whatsapp')
            .where('provider_id', '==', messageId)
            .get();
          const rawStatus = String(st.status || '').toUpperCase();
          const mappedStatus = rawStatus === 'FAILED'
            ? 'FAILED'
            : rawStatus === 'DELIVERED' || rawStatus === 'READ' || rawStatus === 'SENT'
              ? rawStatus
              : rawStatus || 'UPDATED';
          const errMsg = Array.isArray(st.errors) && st.errors.length
            ? st.errors.map((e) => e.title || e.message || e.code).join('; ')
            : null;

          for (const d of snap.docs) {
            await d.ref.update({
              status: mappedStatus,
              provider_status: st.status || '',
              provider_response: st,
              ...(errMsg ? { error: errMsg } : {}),
              updated_at: now,
            });
            updated++;
          }
        }
      }
    }
    return { updated };
  }

  return {
    WHATSAPP_TEMPLATES,
    startOfDay,
    parseDate,
    expiryDay,
    formatYmd,
    isValidEmail,
    normalizeE164Phone,
    isValidExpoPushToken,
    buildDedupeKey,
    evaluateProductAlerts,
    getDefaultPreferences,
    isRecipientEligibleForProduct,
    getDeepLinkForAlert,
    getProviderConfigStatus,
    sendWithRetry,
    runNotificationCheck,
    resolveNotificationsForSku,
    resolveLowStockIfReplenished,
    resolveExpiryIfZeroStock,
    sendTestToUser,
    verifyCronSecret,
    verifyWhatsAppWebhookSignature,
    processWhatsAppWebhookPayload,
    getUserPreferences,
    sendEmailViaResend,
    sendSmsViaTwilio,
    sendWhatsAppViaCloudApi,
    verifyWhatsAppTemplateApproved,
    sendExpoPush,
    recordDelivery,
    isAuthEmailVerified,
    fetchImpl,
    delayFn,
    retryBaseDelayMs,
  };
}

module.exports = {
  createNotificationService,
  WHATSAPP_TEMPLATES,
  startOfDay,
  parseDate,
  expiryDay,
  formatYmd,
  isValidEmail,
  normalizeE164Phone,
  isValidExpoPushToken,
  buildDedupeKey,
  evaluateProductAlerts,
  getDefaultPreferences,
  isRecipientEligibleForProduct,
  getDeepLinkForAlert,
  getProviderConfigStatus,
  sendWithRetry,
};
