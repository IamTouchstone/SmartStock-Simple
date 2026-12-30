// backend/currency.js - Global ISO 4217 Currency & Paystack Subunit Helpers

const ZERO_DECIMAL_CURRENCIES = new Set(['JPY', 'KRW', 'UGX', 'XOF', 'XAF', 'RWF']);

const PAYSTACK_SUPPORTED_CURRENCIES = new Set(['NGN', 'GHS', 'KES', 'ZAR', 'USD']);

const PAYSTACK_COUNTRIES = {
  NGN: { country: 'nigeria', code: 'NG', name: 'Nigeria' },
  GHS: { country: 'ghana', code: 'GH', name: 'Ghana' },
  KES: { country: 'kenya', code: 'KE', name: 'Kenya' },
  ZAR: { country: 'south africa', code: 'ZA', name: 'South Africa' },
};

function normalizeCurrencyCode(raw, fallback = 'NGN') {
  const s = String(raw || '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(s) ? s : fallback;
}

function getCurrencyDecimals(code) {
  return ZERO_DECIMAL_CURRENCIES.has(normalizeCurrencyCode(code)) ? 0 : 2;
}

function toSubunits(amount, code) {
  const num = Number(amount) || 0;
  const decimals = getCurrencyDecimals(code);
  const factor = decimals === 0 ? 1 : 100;
  return Math.round(num * factor);
}

function fromSubunits(subunits, code) {
  const num = Number(subunits) || 0;
  const decimals = getCurrencyDecimals(code);
  const factor = decimals === 0 ? 1 : 100;
  return Math.round((num / factor) * 100) / 100;
}

function isPaystackCurrencySupported(code) {
  return PAYSTACK_SUPPORTED_CURRENCIES.has(normalizeCurrencyCode(code, ''));
}

function getPaystackMode() {
  const secret = String(process.env.PAYSTACK_SECRET_KEY || '').trim();
  if (!secret) return 'not_configured';
  if (secret.startsWith('sk_live_')) return 'live';
  if (secret.startsWith('sk_test_')) return 'test';
  return 'configured';
}

module.exports = {
  ZERO_DECIMAL_CURRENCIES,
  PAYSTACK_SUPPORTED_CURRENCIES,
  PAYSTACK_COUNTRIES,
  normalizeCurrencyCode,
  getCurrencyDecimals,
  toSubunits,
  fromSubunits,
  isPaystackCurrencySupported,
  getPaystackMode,
};
