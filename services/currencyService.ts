// services/currencyService.ts - Global ISO 4217 Currency Formatting & Locale Helpers

export interface CurrencyOption {
  code: string;
  name: string;
  symbol: string;
  country: string;
  decimals?: number;
}

export const WORLD_CURRENCIES: CurrencyOption[] = [
  { code: 'NGN', name: 'Nigerian Naira', symbol: '₦', country: 'Nigeria', decimals: 2 },
  { code: 'USD', name: 'US Dollar', symbol: '$', country: 'United States', decimals: 2 },
  { code: 'EUR', name: 'Euro', symbol: '€', country: 'Europe', decimals: 2 },
  { code: 'GBP', name: 'British Pound', symbol: '£', country: 'United Kingdom', decimals: 2 },
  { code: 'KES', name: 'Kenyan Shilling', symbol: 'KSh', country: 'Kenya', decimals: 2 },
  { code: 'GHS', name: 'Ghana Cedi', symbol: 'GH₵', country: 'Ghana', decimals: 2 },
  { code: 'ZAR', name: 'South African Rand', symbol: 'R', country: 'South Africa', decimals: 2 },
  { code: 'INR', name: 'Indian Rupee', symbol: '₹', country: 'India', decimals: 2 },
  { code: 'AED', name: 'UAE Dirham', symbol: 'د.إ', country: 'UAE', decimals: 2 },
  { code: 'SAR', name: 'Saudi Riyal', symbol: '﷼', country: 'Saudi Arabia', decimals: 2 },
  { code: 'CAD', name: 'Canadian Dollar', symbol: 'CA$', country: 'Canada', decimals: 2 },
  { code: 'AUD', name: 'Australian Dollar', symbol: 'A$', country: 'Australia', decimals: 2 },
  { code: 'JPY', name: 'Japanese Yen', symbol: '¥', country: 'Japan', decimals: 0 },
  { code: 'CNY', name: 'Chinese Yuan', symbol: '¥', country: 'China', decimals: 2 },
  { code: 'BRL', name: 'Brazilian Real', symbol: 'R$', country: 'Brazil', decimals: 2 },
  { code: 'UGX', name: 'Ugandan Shilling', symbol: 'USh', country: 'Uganda', decimals: 0 },
  { code: 'TZS', name: 'Tanzanian Shilling', symbol: 'TSh', country: 'Tanzania', decimals: 2 },
  { code: 'XOF', name: 'West African CFA', symbol: 'CFA', country: 'West Africa', decimals: 0 },
  { code: 'XAF', name: 'Central African CFA', symbol: 'FCFA', country: 'Central Africa', decimals: 0 },
  { code: 'EGP', name: 'Egyptian Pound', symbol: 'E£', country: 'Egypt', decimals: 2 },
  { code: 'MAD', name: 'Moroccan Dirham', symbol: 'DH', country: 'Morocco', decimals: 2 },
  { code: 'ETB', name: 'Ethiopian Birr', symbol: 'Br', country: 'Ethiopia', decimals: 2 },
  { code: 'RWF', name: 'Rwandan Franc', symbol: 'RF', country: 'Rwanda', decimals: 0 },
  { code: 'ZMW', name: 'Zambian Kwacha', symbol: 'ZK', country: 'Zambia', decimals: 2 },
  { code: 'BWP', name: 'Botswana Pula', symbol: 'P', country: 'Botswana', decimals: 2 },
  { code: 'NAD', name: 'Namibian Dollar', symbol: 'N$', country: 'Namibia', decimals: 2 },
  { code: 'CHF', name: 'Swiss Franc', symbol: 'CHF', country: 'Switzerland', decimals: 2 },
  { code: 'SEK', name: 'Swedish Krona', symbol: 'kr', country: 'Sweden', decimals: 2 },
  { code: 'NOK', name: 'Norwegian Krone', symbol: 'kr', country: 'Norway', decimals: 2 },
  { code: 'DKK', name: 'Danish Krone', symbol: 'kr', country: 'Denmark', decimals: 2 },
  { code: 'SGD', name: 'Singapore Dollar', symbol: 'S$', country: 'Singapore', decimals: 2 },
  { code: 'MYR', name: 'Malaysian Ringgit', symbol: 'RM', country: 'Malaysia', decimals: 2 },
  { code: 'PKR', name: 'Pakistani Rupee', symbol: '₨', country: 'Pakistan', decimals: 2 },
  { code: 'BDT', name: 'Bangladeshi Taka', symbol: '৳', country: 'Bangladesh', decimals: 2 },
  { code: 'PHP', name: 'Philippine Peso', symbol: '₱', country: 'Philippines', decimals: 2 },
  { code: 'IDR', name: 'Indonesian Rupiah', symbol: 'Rp', country: 'Indonesia', decimals: 2 },
  { code: 'THB', name: 'Thai Baht', symbol: '฿', country: 'Thailand', decimals: 2 },
  { code: 'KRW', name: 'South Korean Won', symbol: '₩', country: 'South Korea', decimals: 0 },
  { code: 'MXN', name: 'Mexican Peso', symbol: 'MX$', country: 'Mexico', decimals: 2 },
];

export const PAYSTACK_ONLINE_CURRENCIES = new Set(['NGN', 'GHS', 'KES', 'ZAR', 'USD']);
export const ZERO_DECIMAL_CURRENCIES = new Set(['JPY', 'KRW', 'UGX', 'XOF', 'XAF', 'RWF']);

const SYMBOL_MAP: Record<string, string> = WORLD_CURRENCIES.reduce((acc, c) => {
  acc[c.code] = c.symbol;
  return acc;
}, {} as Record<string, string>);

export function getCurrencyInfo(codeOrSymbol?: string | null): CurrencyOption {
  const raw = String(codeOrSymbol || '').trim().toUpperCase();
  const byCode = WORLD_CURRENCIES.find((c) => c.code === raw);
  if (byCode) return byCode;
  const bySym = WORLD_CURRENCIES.find((c) => c.symbol.toUpperCase() === raw);
  if (bySym) return bySym;
  return WORLD_CURRENCIES[0];
}

export function getCurrencySymbol(code?: string | null, fallbackSymbol?: string | null): string {
  const upper = String(code || '').trim().toUpperCase();
  if (upper && SYMBOL_MAP[upper]) return SYMBOL_MAP[upper];
  if (fallbackSymbol && String(fallbackSymbol).trim()) return String(fallbackSymbol).trim();
  return '₦';
}

export function getCurrencyDecimals(code?: string | null): number {
  const upper = String(code || 'NGN').trim().toUpperCase();
  return ZERO_DECIMAL_CURRENCIES.has(upper) ? 0 : 2;
}

export function toSubunits(amount: number, currencyCode = 'NGN'): number {
  const dec = getCurrencyDecimals(currencyCode);
  return Math.round((Number(amount) || 0) * (dec === 0 ? 1 : 100));
}

export function isPaystackCurrencySupported(code?: string | null): boolean {
  return PAYSTACK_ONLINE_CURRENCIES.has(String(code || '').trim().toUpperCase());
}

export function formatMoney(amount: number | string | null | undefined, currencyCode = 'NGN'): string {
  const num = Number(amount) || 0;
  const code = /^[A-Z]{3}$/.test(String(currencyCode || '').trim().toUpperCase())
    ? String(currencyCode).trim().toUpperCase()
    : 'NGN';
  const decimals = getCurrencyDecimals(code);
  const symbol = getCurrencySymbol(code);
  const hasFraction = decimals > 0 && Math.abs(num % 1) > 0.0001;
  const minFrac = hasFraction ? decimals : 0;
  const maxFrac = decimals;

  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: code,
      minimumFractionDigits: minFrac,
      maximumFractionDigits: maxFrac,
    }).format(num);
  } catch {
    const formatted = num.toLocaleString('en-US', {
      minimumFractionDigits: minFrac,
      maximumFractionDigits: maxFrac,
    });
    return `${symbol}${formatted}`;
  }
}

export function detectDefaultCurrencyFromLocale(): CurrencyOption {
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale || '';
    const region = (locale.split(/[-_]/)[1] || '').toUpperCase();
    const map: Record<string, string> = {
      NG: 'NGN',
      GH: 'GHS',
      KE: 'KES',
      ZA: 'ZAR',
      US: 'USD',
      GB: 'GBP',
      CA: 'CAD',
      AU: 'AUD',
      IN: 'INR',
      AE: 'AED',
      SA: 'SAR',
      JP: 'JPY',
      CN: 'CNY',
      BR: 'BRL',
      UG: 'UGX',
      TZ: 'TZS',
      EG: 'EGP',
      MA: 'MAD',
      ET: 'ETB',
      RW: 'RWF',
      ZM: 'ZMW',
      BW: 'BWP',
      NA: 'NAD',
      CH: 'CHF',
      SE: 'SEK',
      NO: 'NOK',
      DK: 'DKK',
      SG: 'SGD',
      MY: 'MYR',
      PK: 'PKR',
      BD: 'BDT',
      PH: 'PHP',
      ID: 'IDR',
      TH: 'THB',
      KR: 'KRW',
      MX: 'MXN',
    };
    if (region && map[region]) {
      return getCurrencyInfo(map[region]);
    }
  } catch {}
  return WORLD_CURRENCIES[0];
}
