// services/lpoExportService.ts
// Offline-first professional LPO document exporter.
// Generates genuine PDF, editable Word (.docx), and editable Excel (.xlsx) files
// with zero extra native dependencies (0 bytes added to native Android APK size).
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import * as FileSystem from 'expo-file-system/legacy';
import { Platform } from 'react-native';
import type { Lpo, LpoItem } from './lpoService';

export type LpoExportFormat = 'pdf' | 'docx' | 'xlsx';

export interface ExportedLpoFile {
  uri: string;
  filename: string;
  mimeType: string;
  format: LpoExportFormat;
  base64?: string;
}

const MIME_TYPES: Record<LpoExportFormat, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

const UTI_TYPES: Record<LpoExportFormat, string> = {
  pdf: 'com.adobe.pdf',
  docx: 'org.openxmlformats.wordprocessingml.document',
  xlsx: 'org.openxmlformats.spreadsheetml.sheet',
};

function sanitizeFilename(raw: string): string {
  return String(raw || 'LPO').replace(/[^a-zA-Z0-9._-]/g, '_') || 'LPO';
}

function escHtml(value: any): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escXml(value: any): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function fmtMoney(amount: number, symbol: string): string {
  const num = Number(amount) || 0;
  return `${symbol}${num.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtDate(raw?: string): string {
  if (!raw) return '—';
  const d = new Date(raw);
  if (isNaN(d.getTime())) return String(raw);
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function getItemCode(it: LpoItem): string {
  return (it.sku || it.barcode || '').trim() || '—';
}

function getItemUnit(it: LpoItem): string {
  return (it.size || '').trim() || 'Unit';
}

// ============================================================
// PDF HTML Builder & Printer (works offline via expo-print)
// ============================================================
export function buildLpoPdfHtml(lpo: Lpo): string {
  const sym = lpo.currencySymbol || '₦';
  const items = Array.isArray(lpo.items) ? lpo.items : [];
  const subtotal = Number(lpo.subtotal) || 0;
  const discount = Number(lpo.discount) || 0;
  const deliveryFee = Number(lpo.deliveryFee) || 0;
  const grandTotal = Number(lpo.grandTotal) || 0;

  const logoOrLetterhead = lpo.buyerLetterheadUri
    ? `<img src="${escHtml(lpo.buyerLetterheadUri)}" style="width:100%;max-height:110px;object-fit:contain;margin-bottom:8px;" />`
    : `<div style="display:flex;align-items:center;gap:14px;">
        ${lpo.buyerLogoUri ? `<img src="${escHtml(lpo.buyerLogoUri)}" style="width:56px;height:56px;object-fit:contain;border-radius:8px;border:1px solid #e2e8f0;" />` : ''}
        <div>
          <div style="font-size:22px;font-weight:800;color:#0B3B2E;letter-spacing:0.3px;">${escHtml(lpo.buyerName || 'SmartStock')}</div>
          <div style="font-size:11px;color:#475569;margin-top:2px;">
            ${lpo.buyerAddress ? escHtml(lpo.buyerAddress) + '<br/>' : ''}
            ${[lpo.buyerPhone, lpo.buyerEmail, lpo.buyerRcNumber ? `RC: ${lpo.buyerRcNumber}` : ''].filter(Boolean).map(escHtml).join(' &bull; ')}
          </div>
        </div>
      </div>`;

  const rowsHtml =
    items.length === 0
      ? `<tr><td colspan="7" style="padding:14px;text-align:center;color:#64748b;border-bottom:1px solid #e2e8f0;">No items listed</td></tr>`
      : items
          .map(
            (it, idx) => `
          <tr style="background:${idx % 2 === 1 ? '#f8fafc' : '#ffffff'};">
            <td style="padding:9px 8px;border-bottom:1px solid #e2e8f0;text-align:center;font-size:12px;">${idx + 1}</td>
            <td style="padding:9px 8px;border-bottom:1px solid #e2e8f0;font-size:12px;font-weight:600;color:#0f172a;">${escHtml(it.name)}</td>
            <td style="padding:9px 8px;border-bottom:1px solid #e2e8f0;font-size:11px;color:#475569;">${escHtml(getItemCode(it))}</td>
            <td style="padding:9px 8px;border-bottom:1px solid #e2e8f0;text-align:center;font-size:12px;">${Number(it.quantity) || 0}</td>
            <td style="padding:9px 8px;border-bottom:1px solid #e2e8f0;text-align:center;font-size:12px;color:#475569;">${escHtml(getItemUnit(it))}</td>
            <td style="padding:9px 8px;border-bottom:1px solid #e2e8f0;text-align:right;font-size:12px;">${escHtml(fmtMoney(it.unitPrice, sym))}</td>
            <td style="padding:9px 8px;border-bottom:1px solid #e2e8f0;text-align:right;font-size:12px;font-weight:700;color:#0f172a;">${escHtml(fmtMoney(it.total, sym))}</td>
          </tr>`
          )
          .join('');

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <style>
    @page { margin: 18mm 14mm; }
    body { font-family: Arial, Helvetica, sans-serif; color: #0f172a; margin: 0; padding: 20px; font-size: 12px; line-height: 1.45; }
    .divider { height: 3px; background: #0B3B2E; margin: 14px 0 16px 0; border-radius: 2px; }
    .card { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px 14px; flex: 1; }
    .label { font-size: 10px; font-weight: 700; color: #64748b; text-transform: uppercase; letter-spacing: 0.6px; margin-bottom: 4px; }
    .badge { display: inline-block; padding: 3px 10px; border-radius: 12px; font-size: 11px; font-weight: 700; background: #0B3B2E; color: #FDF6E9; }
    table { width: 100%; border-collapse: collapse; margin-top: 16px; }
    thead th { background: #0B3B2E; color: #FDF6E9; font-size: 11px; text-transform: uppercase; letter-spacing: 0.4px; padding: 10px 8px; }
    .summary-table { width: 300px; margin-left: auto; margin-top: 14px; border-collapse: collapse; }
    .summary-table td { padding: 6px 8px; font-size: 12px; border-bottom: 1px solid #e2e8f0; }
    .grand-row td { background: #0B3B2E; color: #FDF6E9; font-size: 14px; font-weight: 800; padding: 10px 8px; border-bottom: none; }
    .sig-row { display: flex; justify-content: space-between; gap: 32px; margin-top: 34px; }
    .sig-box { flex: 1; }
    .sig-line { border-bottom: 1px solid #334155; height: 28px; margin-bottom: 6px; }
  </style>
</head>
<body>
  <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;">
    <div style="flex:1;">${logoOrLetterhead}</div>
    <div style="text-align:right;">
      <div style="font-size:18px;font-weight:800;color:#0B3B2E;">LOCAL PURCHASE ORDER</div>
      <div style="font-size:13px;font-weight:700;margin-top:3px;">${escHtml(lpo.lpoNumber)}</div>
      <div style="margin-top:6px;"><span class="badge">${escHtml(lpo.status)}</span></div>
    </div>
  </div>

  <div class="divider"></div>

  <div style="display:flex;gap:12px;margin-bottom:14px;">
    <div class="card">
      <div class="label">Buyer (Issued By)</div>
      <div style="font-size:13px;font-weight:700;">${escHtml(lpo.buyerName || '—')}</div>
      ${lpo.buyerAddress ? `<div>${escHtml(lpo.buyerAddress)}</div>` : ''}
      ${lpo.buyerPhone ? `<div>Tel: ${escHtml(lpo.buyerPhone)}</div>` : ''}
      ${lpo.buyerEmail ? `<div>Email: ${escHtml(lpo.buyerEmail)}</div>` : ''}
    </div>
    <div class="card">
      <div class="label">Supplier (Vendor)</div>
      <div style="font-size:13px;font-weight:700;">${escHtml(lpo.supplierName || '—')}</div>
      ${lpo.supplierAddress ? `<div>${escHtml(lpo.supplierAddress)}</div>` : ''}
      ${lpo.supplierPhone ? `<div>Tel: ${escHtml(lpo.supplierPhone)}</div>` : ''}
      ${lpo.supplierEmail ? `<div>Email: ${escHtml(lpo.supplierEmail)}</div>` : ''}
    </div>
  </div>

  <div style="display:flex;gap:12px;margin-bottom:10px;background:#f1f5f9;border-radius:8px;padding:10px 14px;">
    <div style="flex:1;"><div class="label">Date Created</div><div style="font-weight:700;">${escHtml(fmtDate(lpo.createdAt))}</div></div>
    <div style="flex:1;"><div class="label">Delivery Date</div><div style="font-weight:700;">${escHtml(lpo.deliveryDate ? fmtDate(lpo.deliveryDate) : '—')}</div></div>
    <div style="flex:1.4;"><div class="label">Delivery Location</div><div style="font-weight:700;">${escHtml(lpo.deliveryLocation || '—')}</div></div>
    <div style="flex:0.8;"><div class="label">Currency</div><div style="font-weight:700;">${escHtml(sym)}</div></div>
  </div>

  <table>
    <thead>
      <tr>
        <th style="text-align:center;width:36px;">#</th>
        <th style="text-align:left;">Product Name</th>
        <th style="text-align:left;width:96px;">SKU / Barcode</th>
        <th style="text-align:center;width:54px;">Qty</th>
        <th style="text-align:center;width:66px;">Unit</th>
        <th style="text-align:right;width:100px;">Unit Price</th>
        <th style="text-align:right;width:108px;">Item Total</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>

  <table class="summary-table">
    <tr><td>Subtotal</td><td style="text-align:right;font-weight:600;">${escHtml(fmtMoney(subtotal, sym))}</td></tr>
    ${discount > 0 ? `<tr><td>Discount</td><td style="text-align:right;color:#b91c1c;">-${escHtml(fmtMoney(discount, sym))}</td></tr>` : ''}
    ${deliveryFee > 0 ? `<tr><td>Delivery Charges</td><td style="text-align:right;">${escHtml(fmtMoney(deliveryFee, sym))}</td></tr>` : ''}
    <tr class="grand-row"><td>Grand Total</td><td style="text-align:right;">${escHtml(fmtMoney(grandTotal, sym))}</td></tr>
  </table>

  <div style="margin-top:18px;display:flex;gap:12px;">
    <div class="card">
      <div class="label">Payment Terms</div>
      <div>${escHtml(lpo.paymentTerms || '—')}</div>
      ${lpo.paymentMethod ? `<div style="margin-top:6px;"><strong>Payment Method:</strong> ${escHtml(lpo.paymentMethod)}${lpo.paymentReference ? ` &bull; Ref: ${escHtml(lpo.paymentReference)}` : ''}</div>` : ''}
      ${lpo.invoiceNumber ? `<div style="margin-top:4px;"><strong>Invoice No:</strong> ${escHtml(lpo.invoiceNumber)}</div>` : ''}
    </div>
    <div class="card">
      <div class="label">Delivery Instructions / Notes</div>
      <div>${escHtml(lpo.notes || lpo.deliveryNote || '—')}</div>
    </div>
  </div>

  <div style="margin-top:14px;font-size:10.5px;color:#475569;border-top:1px solid #e2e8f0;padding-top:10px;">
    <strong>Terms &amp; Conditions:</strong> This Local Purchase Order authorizes the supplier to supply the exact items, quantities, and unit prices stated above. Goods must be delivered in good condition to the specified delivery location. This LPO is an authorization to supply and does not constitute proof of payment.
  </div>

  <div class="sig-row">
    <div class="sig-box">
      <div class="label">Prepared By</div>
      <div class="sig-line"></div>
      <div style="font-size:11px;font-weight:700;">${escHtml(lpo.createdByName || '—')}</div>
    </div>
    <div class="sig-box">
      <div class="label">Approved By (Buyer)</div>
      <div class="sig-line"></div>
      <div style="font-size:11px;font-weight:700;">${escHtml(lpo.approvedByName || '—')}</div>
    </div>
    <div class="sig-box">
      <div class="label">Supplier Acceptance</div>
      <div class="sig-line"></div>
      <div style="font-size:11px;font-weight:700;">${escHtml(lpo.supplierName || '—')}</div>
    </div>
  </div>

  <div style="margin-top:22px;text-align:center;font-size:10px;color:#94a3b8;">
    Generated offline by SmartStock &bull; ${escHtml(lpo.lpoNumber)}
  </div>
</body>
</html>`;
}

function getWritableDir(): string {
  const dir = FileSystem.cacheDirectory || FileSystem.documentDirectory;
  if (!dir) {
    throw new Error('No writable local storage directory is available on this device.');
  }
  return dir.endsWith('/') ? dir : `${dir}/`;
}

export async function createVerifiedPdfFromHtml(html: string, rawFilename: string): Promise<{ uri: string; filename: string; base64?: string }> {
  const filename = rawFilename.toLowerCase().endsWith('.pdf')
    ? sanitizeFilename(rawFilename)
    : `${sanitizeFilename(rawFilename)}.pdf`;
  const targetUri = `${getWritableDir()}${filename}`;

  const printRes = await Print.printToFileAsync({ html, base64: true });
  const srcUri = printRes?.uri || '';
  let base64 = printRes?.base64 || '';

  await FileSystem.deleteAsync(targetUri, { idempotent: true }).catch(() => {});

  if (base64) {
    await FileSystem.writeAsStringAsync(targetUri, base64, {
      encoding: FileSystem.EncodingType.Base64,
    });
  } else if (srcUri.startsWith('http://') || srcUri.startsWith('https://')) {
    await FileSystem.downloadAsync(srcUri, targetUri);
  } else if (srcUri) {
    try {
      await FileSystem.copyAsync({ from: srcUri, to: targetUri });
    } catch {
      // Fallback: if Print/ cache URI rejects copyAsync on Android Expo Go, read or use srcUri directly
      try {
        base64 = await FileSystem.readAsStringAsync(srcUri, {
          encoding: FileSystem.EncodingType.Base64,
        });
        await FileSystem.writeAsStringAsync(targetUri, base64, {
          encoding: FileSystem.EncodingType.Base64,
        });
      } catch {
        const srcInfo = await FileSystem.getInfoAsync(srcUri).catch(() => ({ exists: false } as any));
        if (srcInfo?.exists) {
          return { uri: srcUri, filename };
        }
        throw new Error('Generated PDF file could not be read from temporary print cache.');
      }
    }
  } else {
    throw new Error('PDF generator did not return a file URI.');
  }

  const info = await FileSystem.getInfoAsync(targetUri).catch(() => ({ exists: false } as any));
  if (!info?.exists || (typeof info.size === 'number' && info.size <= 0)) {
    throw new Error('Generated PDF file could not be verified on disk.');
  }

  if (!base64) {
    base64 = await FileSystem.readAsStringAsync(targetUri, {
      encoding: FileSystem.EncodingType.Base64,
    }).catch(() => '');
  }

  return { uri: targetUri, filename, base64: base64 || undefined };
}

export async function generateLpoPdfFile(lpo: Lpo): Promise<ExportedLpoFile> {
  const html = buildLpoPdfHtml(lpo);
  const res = await createVerifiedPdfFromHtml(html, `${lpo.lpoNumber || 'LPO'}.pdf`);
  return { uri: res.uri, filename: res.filename, mimeType: MIME_TYPES.pdf, format: 'pdf', base64: res.base64 };
}

export async function printLpoDocument(lpo: Lpo): Promise<void> {
  const html = buildLpoPdfHtml(lpo);
  await Print.printAsync({ html });
}

// ============================================================
// Minimal pure-JS ZIP (STORE method) + CRC32 + Base64 encoder
// Produces 100% spec-compliant .docx and .xlsx ZIP archives
// with zero external dependencies and 0 native APK bloat.
// ============================================================
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function utf8ToBytes(str: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(++i);
      const cp = 0x10000 + (((code - 0xd800) << 10) | (next - 0xdc00));
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f)
      );
    } else {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return new Uint8Array(out);
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function bytesToBase64(bytes: Uint8Array): string {
  let result = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < len ? bytes[i + 1] : 0;
    const b2 = i + 2 < len ? bytes[i + 2] : 0;
    result += B64_CHARS[b0 >> 2];
    result += B64_CHARS[((b0 & 3) << 4) | (b1 >> 4)];
    result += i + 1 < len ? B64_CHARS[((b1 & 15) << 2) | (b2 >> 6)] : '=';
    result += i + 2 < len ? B64_CHARS[b2 & 63] : '=';
  }
  return result;
}

function writeU16(arr: number[], v: number) {
  arr.push(v & 0xff, (v >>> 8) & 0xff);
}
function writeU32(arr: number[], v: number) {
  arr.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
}

export function buildZipBase64(files: Array<{ name: string; content: string }>): string {
  const localParts: number[] = [];
  const centralParts: number[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = utf8ToBytes(f.name);
    const dataBytes = utf8ToBytes(f.content);
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    // Local file header (30 bytes + name + data)
    writeU32(localParts, 0x04034b50);
    writeU16(localParts, 20); // version needed
    writeU16(localParts, 0x0800); // UTF-8 flag
    writeU16(localParts, 0); // method: STORE
    writeU16(localParts, 0); // mod time
    writeU16(localParts, 0x5421); // mod date
    writeU32(localParts, crc);
    writeU32(localParts, size);
    writeU32(localParts, size);
    writeU16(localParts, nameBytes.length);
    writeU16(localParts, 0); // extra length
    for (let i = 0; i < nameBytes.length; i++) localParts.push(nameBytes[i]);
    for (let i = 0; i < dataBytes.length; i++) localParts.push(dataBytes[i]);

    // Central directory header (46 bytes + name)
    writeU32(centralParts, 0x02014b50);
    writeU16(centralParts, 20); // version made by
    writeU16(centralParts, 20); // version needed
    writeU16(centralParts, 0x0800); // UTF-8 flag
    writeU16(centralParts, 0); // method: STORE
    writeU16(centralParts, 0);
    writeU16(centralParts, 0x5421);
    writeU32(centralParts, crc);
    writeU32(centralParts, size);
    writeU32(centralParts, size);
    writeU16(centralParts, nameBytes.length);
    writeU16(centralParts, 0); // extra length
    writeU16(centralParts, 0); // comment length
    writeU16(centralParts, 0); // disk number
    writeU16(centralParts, 0); // internal attrs
    writeU32(centralParts, 0); // external attrs
    writeU32(centralParts, offset);
    for (let i = 0; i < nameBytes.length; i++) centralParts.push(nameBytes[i]);

    offset += 30 + nameBytes.length + size;
  }

  const centralSize = centralParts.length;
  const eocd: number[] = [];
  writeU32(eocd, 0x06054b50);
  writeU16(eocd, 0);
  writeU16(eocd, 0);
  writeU16(eocd, files.length);
  writeU16(eocd, files.length);
  writeU32(eocd, centralSize);
  writeU32(eocd, offset);
  writeU16(eocd, 0);

  const total = new Uint8Array(localParts.length + centralParts.length + eocd.length);
  total.set(localParts, 0);
  total.set(centralParts, localParts.length);
  total.set(eocd, localParts.length + centralParts.length);
  return bytesToBase64(total);
}

// ============================================================
// Genuine Editable Microsoft Word (.docx) Generator
// ============================================================
function wPara(text: string, opts?: { bold?: boolean; size?: number; color?: string; align?: 'left' | 'center' | 'right'; spaceAfter?: number }): string {
  const jc = opts?.align ? `<w:jc w:val="${opts.align}"/>` : '';
  const spacing = `<w:spacing w:after="${opts?.spaceAfter ?? 80}"/>`;
  const rPr = `${opts?.bold ? '<w:b/>' : ''}${opts?.size ? `<w:sz w:val="${opts.size}"/><w:szCs w:val="${opts.size}"/>` : '<w:sz w:val="20"/><w:szCs w:val="20"/>'}${opts?.color ? `<w:color w:val="${opts.color}"/>` : ''}`;
  return `<w:p><w:pPr>${jc}${spacing}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>${rPr}</w:rPr><w:t xml:space="preserve">${escXml(text)}</w:t></w:r></w:p>`;
}

function wCell(text: string, opts?: { width?: number; bold?: boolean; color?: string; fill?: string; align?: 'left' | 'center' | 'right'; size?: number }): string {
  const tcW = opts?.width ? `<w:tcW w:w="${opts.width}" w:type="dxa"/>` : '';
  const shd = opts?.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${opts.fill}"/>` : '';
  const mar = `<w:tcMar><w:top w:w="90" w:type="dxa"/><w:bottom w:w="90" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tcMar>`;
  return `<w:tc><w:tcPr>${tcW}${shd}${mar}</w:tcPr>${wPara(text, { bold: opts?.bold, color: opts?.color, align: opts?.align, size: opts?.size ?? 18, spaceAfter: 0 })}</w:tc>`;
}

export async function generateLpoDocxFile(lpo: Lpo): Promise<ExportedLpoFile> {
  const sym = lpo.currencySymbol || '₦';
  const items = Array.isArray(lpo.items) ? lpo.items : [];
  const subtotal = Number(lpo.subtotal) || 0;
  const discount = Number(lpo.discount) || 0;
  const deliveryFee = Number(lpo.deliveryFee) || 0;
  const grandTotal = Number(lpo.grandTotal) || 0;

  const tblBorders = `<w:tblBorders>
    <w:top w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
    <w:left w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
    <w:bottom w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
    <w:right w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
    <w:insideH w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
    <w:insideV w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
  </w:tblBorders>`;

  const itemRowsXml = items.map((it, i) => {
    const fill = i % 2 === 1 ? 'F8FAFC' : 'FFFFFF';
    return `<w:tr>
      ${wCell(String(i + 1), { width: 520, align: 'center', fill })}
      ${wCell(it.name || '', { width: 2900, bold: true, fill })}
      ${wCell(getItemCode(it), { width: 1300, fill, color: '475569' })}
      ${wCell(String(Number(it.quantity) || 0), { width: 760, align: 'center', fill })}
      ${wCell(getItemUnit(it), { width: 900, align: 'center', fill, color: '475569' })}
      ${wCell(fmtMoney(it.unitPrice, sym), { width: 1450, align: 'right', fill })}
      ${wCell(fmtMoney(it.total, sym), { width: 1550, bold: true, align: 'right', fill })}
    </w:tr>`;
  }).join('');

  const summaryRows: string[] = [
    `<w:tr>${wCell('Subtotal', { width: 2400, bold: true, align: 'left' })}${wCell(fmtMoney(subtotal, sym), { width: 1800, align: 'right' })}</w:tr>`,
  ];
  if (discount > 0) {
    summaryRows.push(`<w:tr>${wCell('Discount', { width: 2400, align: 'left' })}${wCell(`-${fmtMoney(discount, sym)}`, { width: 1800, align: 'right', color: 'B91C1C' })}</w:tr>`);
  }
  if (deliveryFee > 0) {
    summaryRows.push(`<w:tr>${wCell('Delivery Charges', { width: 2400, align: 'left' })}${wCell(fmtMoney(deliveryFee, sym), { width: 1800, align: 'right' })}</w:tr>`);
  }
  summaryRows.push(`<w:tr>${wCell('Grand Total', { width: 2400, bold: true, fill: '0B3B2E', color: 'FDF6E9', size: 20 })}${wCell(fmtMoney(grandTotal, sym), { width: 1800, bold: true, align: 'right', fill: '0B3B2E', color: 'FDF6E9', size: 20 })}</w:tr>`);

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${wPara(lpo.buyerName || 'SmartStock', { bold: true, size: 32, color: '0B3B2E', spaceAfter: 40 })}
    ${wPara([lpo.buyerAddress, lpo.buyerPhone, lpo.buyerEmail, lpo.buyerRcNumber ? `RC: ${lpo.buyerRcNumber}` : ''].filter(Boolean).join('  |  '), { size: 17, color: '475569', spaceAfter: 120 })}
    ${wPara('LOCAL PURCHASE ORDER', { bold: true, size: 28, color: '0B3B2E', spaceAfter: 40 })}
    ${wPara(`LPO Number: ${lpo.lpoNumber}   |   Status: ${lpo.status}   |   Date: ${fmtDate(lpo.createdAt)}   |   Delivery Date: ${lpo.deliveryDate ? fmtDate(lpo.deliveryDate) : '—'}`, { bold: true, size: 18, color: '334155', spaceAfter: 160 })}

    <w:tbl>
      <w:tblPr><w:tblW w:w="9380" w:type="dxa"/>${tblBorders}</w:tblPr>
      <w:tr>
        ${wCell('BUYER', { width: 4690, bold: true, fill: '0B3B2E', color: 'FDF6E9' })}
        ${wCell('SUPPLIER', { width: 4690, bold: true, fill: '0B3B2E', color: 'FDF6E9' })}
      </w:tr>
      <w:tr>
        ${wCell([lpo.buyerName, lpo.buyerAddress, lpo.buyerPhone ? `Tel: ${lpo.buyerPhone}` : '', lpo.buyerEmail ? `Email: ${lpo.buyerEmail}` : ''].filter(Boolean).join('\n') || '—', { width: 4690 })}
        ${wCell([lpo.supplierName, lpo.supplierAddress, lpo.supplierPhone ? `Tel: ${lpo.supplierPhone}` : '', lpo.supplierEmail ? `Email: ${lpo.supplierEmail}` : ''].filter(Boolean).join('\n') || '—', { width: 4690 })}
      </w:tr>
    </w:tbl>

    ${wPara(`Delivery Location: ${lpo.deliveryLocation || '—'}   |   Payment Terms: ${lpo.paymentTerms || '—'}   |   Currency: ${sym}`, { size: 18, spaceAfter: 140 })}

    <w:tbl>
      <w:tblPr><w:tblW w:w="9380" w:type="dxa"/>${tblBorders}</w:tblPr>
      <w:tr>
        ${wCell('#', { width: 520, bold: true, fill: '0B3B2E', color: 'FDF6E9', align: 'center' })}
        ${wCell('Product Name', { width: 2900, bold: true, fill: '0B3B2E', color: 'FDF6E9' })}
        ${wCell('SKU / Barcode', { width: 1300, bold: true, fill: '0B3B2E', color: 'FDF6E9' })}
        ${wCell('Qty', { width: 760, bold: true, fill: '0B3B2E', color: 'FDF6E9', align: 'center' })}
        ${wCell('Unit', { width: 900, bold: true, fill: '0B3B2E', color: 'FDF6E9', align: 'center' })}
        ${wCell('Unit Price', { width: 1450, bold: true, fill: '0B3B2E', color: 'FDF6E9', align: 'right' })}
        ${wCell('Item Total', { width: 1550, bold: true, fill: '0B3B2E', color: 'FDF6E9', align: 'right' })}
      </w:tr>
      ${itemRowsXml}
    </w:tbl>

    ${wPara('', { spaceAfter: 80 })}
    <w:tbl>
      <w:tblPr><w:tblW w:w="4200" w:type="dxa"/><w:jc w:val="right"/>${tblBorders}</w:tblPr>
      ${summaryRows.join('')}
    </w:tbl>

    ${wPara('', { spaceAfter: 120 })}
    ${wPara(`Notes / Delivery Instructions: ${lpo.notes || lpo.deliveryNote || '—'}`, { size: 18, spaceAfter: 80 })}
    ${wPara('Terms & Conditions: This Local Purchase Order authorizes supply of the exact items, quantities, and unit prices stated above. Goods must be delivered in good condition to the specified delivery location. This LPO is an authorization to supply, not proof of payment.', { size: 16, color: '475569', spaceAfter: 180 })}

    <w:tbl>
      <w:tblPr><w:tblW w:w="9380" w:type="dxa"/><w:tblBorders><w:top w:val="none"/><w:left w:val="none"/><w:bottom w:val="none"/><w:right w:val="none"/><w:insideH w:val="none"/><w:insideV w:val="none"/></w:tblBorders></w:tblPr>
      <w:tr>
        ${wCell(`Prepared By:\n\n______________________\n${lpo.createdByName || '—'}`, { width: 3120 })}
        ${wCell(`Approved By (Buyer):\n\n______________________\n${lpo.approvedByName || '—'}`, { width: 3120 })}
        ${wCell(`Supplier Acceptance:\n\n______________________\n${lpo.supplierName || '—'}`, { width: 3140 })}
      </w:tr>
    </w:tbl>

    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="20"/></w:rPr></w:rPrDefault></w:docDefaults>
</w:styles>`;

  const b64 = buildZipBase64([
    { name: '[Content_Types].xml', content: contentTypes },
    { name: '_rels/.rels', content: rootRels },
    { name: 'word/_rels/document.xml.rels', content: docRels },
    { name: 'word/styles.xml', content: stylesXml },
    { name: 'word/document.xml', content: documentXml },
  ]);

  const filename = `${sanitizeFilename(lpo.lpoNumber)}.docx`;
  const targetUri = `${getWritableDir()}${filename}`;
  await FileSystem.deleteAsync(targetUri, { idempotent: true }).catch(() => {});
  await FileSystem.writeAsStringAsync(targetUri, b64, { encoding: FileSystem.EncodingType.Base64 });
  const info = await FileSystem.getInfoAsync(targetUri).catch(() => ({ exists: false } as any));
  if (!info?.exists) {
    throw new Error('Generated Word (.docx) file could not be verified on disk.');
  }
  return { uri: targetUri, filename, mimeType: MIME_TYPES.docx, format: 'docx', base64: b64 };
}

// ============================================================
// Genuine Editable Microsoft Excel (.xlsx) Generator w/ Formulas
// ============================================================
function xCellStr(ref: string, value: string, style = 0): string {
  return `<c r="${ref}" t="inlineStr" s="${style}"><is><t>${escXml(value)}</t></is></c>`;
}
function xCellNum(ref: string, value: number, style = 0): string {
  return `<c r="${ref}" s="${style}"><v>${Number.isFinite(value) ? value : 0}</v></c>`;
}
function xCellFormula(ref: string, formula: string, cachedValue: number, style = 0): string {
  return `<c r="${ref}" s="${style}"><f>${escXml(formula)}</f><v>${Number.isFinite(cachedValue) ? cachedValue : 0}</v></c>`;
}

export async function generateLpoXlsxFile(lpo: Lpo): Promise<ExportedLpoFile> {
  const sym = lpo.currencySymbol || '₦';
  const items = Array.isArray(lpo.items) ? lpo.items : [];
  const subtotal = Number(lpo.subtotal) || 0;
  const discount = Number(lpo.discount) || 0;
  const deliveryFee = Number(lpo.deliveryFee) || 0;
  const grandTotal = Number(lpo.grandTotal) || 0;

  // Styles index:
  // 0 = normal, 1 = title (16pt bold green), 2 = section header (white bold on #0B3B2E),
  // 3 = bold text, 4 = bordered text, 5 = bordered number (#,##0.00), 6 = bordered center,
  // 7 = grand total label (white bold on #0B3B2E), 8 = grand total number (white bold on #0B3B2E, #,##0.00)
  const rows: string[] = [];
  rows.push(`<row r="1">${xCellStr('A1', lpo.buyerName || 'SmartStock', 1)}</row>`);
  rows.push(`<row r="2">${xCellStr('A2', `LOCAL PURCHASE ORDER — ${lpo.lpoNumber}`, 3)}</row>`);
  rows.push(`<row r="3">${xCellStr('A3', 'Status', 3)}${xCellStr('B3', lpo.status, 0)}${xCellStr('D3', 'Date Created', 3)}${xCellStr('E3', fmtDate(lpo.createdAt), 0)}${xCellStr('F3', 'Delivery Date', 3)}${xCellStr('G3', lpo.deliveryDate ? fmtDate(lpo.deliveryDate) : '—', 0)}</row>`);
  rows.push(`<row r="4">${xCellStr('A4', 'Buyer', 3)}${xCellStr('B4', lpo.buyerName || '—', 0)}${xCellStr('D4', 'Supplier', 3)}${xCellStr('E4', lpo.supplierName || '—', 0)}</row>`);
  rows.push(`<row r="5">${xCellStr('A5', 'Buyer Contact', 3)}${xCellStr('B5', [lpo.buyerPhone, lpo.buyerEmail].filter(Boolean).join(' | ') || '—', 0)}${xCellStr('D5', 'Supplier Contact', 3)}${xCellStr('E5', [lpo.supplierPhone, lpo.supplierEmail].filter(Boolean).join(' | ') || '—', 0)}</row>`);
  rows.push(`<row r="6">${xCellStr('A6', 'Delivery Location', 3)}${xCellStr('B6', lpo.deliveryLocation || '—', 0)}${xCellStr('D6', 'Payment Terms', 3)}${xCellStr('E6', lpo.paymentTerms || '—', 0)}${xCellStr('F6', 'Currency', 3)}${xCellStr('G6', sym, 0)}</row>`);
  rows.push(`<row r="7"></row>`);

  // Header row (Row 8)
  rows.push(`<row r="8" ht="22" customHeight="1">${xCellStr('A8', '#', 2)}${xCellStr('B8', 'Product Name', 2)}${xCellStr('C8', 'SKU / Barcode', 2)}${xCellStr('D8', 'Quantity', 2)}${xCellStr('E8', 'Unit', 2)}${xCellStr('F8', `Unit Price (${sym})`, 2)}${xCellStr('G8', `Item Total (${sym})`, 2)}</row>`);

  const firstItemRow = 9;
  items.forEach((it, idx) => {
    const r = firstItemRow + idx;
    const qty = Number(it.quantity) || 0;
    const price = Number(it.unitPrice) || 0;
    const total = qty * price;
    rows.push(`<row r="${r}">${xCellNum(`A${r}`, idx + 1, 6)}${xCellStr(`B${r}`, it.name || '', 4)}${xCellStr(`C${r}`, getItemCode(it), 4)}${xCellNum(`D${r}`, qty, 6)}${xCellStr(`E${r}`, getItemUnit(it), 6)}${xCellNum(`F${r}`, price, 5)}${xCellFormula(`G${r}`, `D${r}*F${r}`, total, 5)}</row>`);
  });

  const lastItemRow = items.length > 0 ? firstItemRow + items.length - 1 : firstItemRow;
  if (items.length === 0) {
    rows.push(`<row r="${firstItemRow}">${xCellStr(`B${firstItemRow}`, 'No items', 4)}${xCellNum(`G${firstItemRow}`, 0, 5)}</row>`);
  }

  let curRow = lastItemRow + 2;
  const subRow = curRow;
  rows.push(`<row r="${subRow}">${xCellStr(`F${subRow}`, 'Subtotal', 3)}${xCellFormula(`G${subRow}`, `SUM(G${firstItemRow}:G${lastItemRow})`, subtotal, 5)}</row>`);
  curRow++;

  const delRow = curRow;
  rows.push(`<row r="${delRow}">${xCellStr(`F${delRow}`, 'Delivery Charges', 0)}${xCellNum(`G${delRow}`, deliveryFee, 5)}</row>`);
  curRow++;

  const discRow = curRow;
  rows.push(`<row r="${discRow}">${xCellStr(`F${discRow}`, 'Discount', 0)}${xCellNum(`G${discRow}`, discount, 5)}</row>`);
  curRow++;

  const grandRow = curRow;
  rows.push(`<row r="${grandRow}" ht="22" customHeight="1">${xCellStr(`F${grandRow}`, `Grand Total (${sym})`, 7)}${xCellFormula(`G${grandRow}`, `MAX(0,G${subRow}+G${delRow}-G${discRow})`, grandTotal, 8)}</row>`);
  curRow += 2;

  rows.push(`<row r="${curRow}">${xCellStr(`A${curRow}`, 'Notes', 3)}${xCellStr(`B${curRow}`, lpo.notes || lpo.deliveryNote || '—', 0)}</row>`);
  curRow++;
  rows.push(`<row r="${curRow}">${xCellStr(`A${curRow}`, 'Prepared By', 3)}${xCellStr(`B${curRow}`, lpo.createdByName || '—', 0)}${xCellStr(`D${curRow}`, 'Approved By', 3)}${xCellStr(`E${curRow}`, lpo.approvedByName || '—', 0)}</row>`);

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cols>
    <col min="1" max="1" width="6" customWidth="1"/>
    <col min="2" max="2" width="34" customWidth="1"/>
    <col min="3" max="3" width="18" customWidth="1"/>
    <col min="4" max="4" width="12" customWidth="1"/>
    <col min="5" max="5" width="14" customWidth="1"/>
    <col min="6" max="6" width="18" customWidth="1"/>
    <col min="7" max="7" width="18" customWidth="1"/>
  </cols>
  <sheetData>
    ${rows.join('')}
  </sheetData>
</worksheet>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts>
  <fonts count="4">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="16"/><color rgb="FF0B3B2E"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FFFDF6E9"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0B3B2E"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="9">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="164" fontId="2" fillId="2" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
  </cellXfs>
</styleSheet>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="LPO" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`;

  const b64 = buildZipBase64([
    { name: '[Content_Types].xml', content: contentTypes },
    { name: '_rels/.rels', content: rootRels },
    { name: 'xl/_rels/workbook.xml.rels', content: workbookRels },
    { name: 'xl/workbook.xml', content: workbookXml },
    { name: 'xl/styles.xml', content: stylesXml },
    { name: 'xl/worksheets/sheet1.xml', content: sheetXml },
  ]);

  const filename = `${sanitizeFilename(lpo.lpoNumber)}.xlsx`;
  const targetUri = `${getWritableDir()}${filename}`;
  await FileSystem.deleteAsync(targetUri, { idempotent: true }).catch(() => {});
  await FileSystem.writeAsStringAsync(targetUri, b64, { encoding: FileSystem.EncodingType.Base64 });
  const info = await FileSystem.getInfoAsync(targetUri).catch(() => ({ exists: false } as any));
  if (!info?.exists) {
    throw new Error('Generated Excel (.xlsx) file could not be verified on disk.');
  }
  return { uri: targetUri, filename, mimeType: MIME_TYPES.xlsx, format: 'xlsx', base64: b64 };
}

export async function generateLpoFile(lpo: Lpo, format: LpoExportFormat): Promise<ExportedLpoFile> {
  if (format === 'pdf') return generateLpoPdfFile(lpo);
  if (format === 'docx') return generateLpoDocxFile(lpo);
  return generateLpoXlsxFile(lpo);
}

export async function shareLpoDocumentFile(file: ExportedLpoFile, title?: string): Promise<boolean> {
  const available = await Sharing.isAvailableAsync();
  if (!available) return false;
  await Sharing.shareAsync(file.uri, {
    mimeType: file.mimeType,
    UTI: UTI_TYPES[file.format],
    dialogTitle: title || file.filename,
  });
  return true;
}

export async function saveLpoDocumentToDevice(file: ExportedLpoFile): Promise<{ saved: boolean; uri?: string; cancelled?: boolean }> {
  const base64 =
    file.base64 ||
    (await FileSystem.readAsStringAsync(file.uri, { encoding: FileSystem.EncodingType.Base64 }));
  if (!base64) {
    throw new Error('Document data is empty and cannot be saved.');
  }

  if (Platform.OS === 'android' && FileSystem.StorageAccessFramework) {
    const perm = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
    if (!perm.granted) return { saved: false, cancelled: true };
    const destUri = await FileSystem.StorageAccessFramework.createFileAsync(perm.directoryUri, file.filename, file.mimeType);
    await FileSystem.writeAsStringAsync(destUri, base64, { encoding: FileSystem.EncodingType.Base64 });
    return { saved: true, uri: destUri };
  }

  const info = await FileSystem.getInfoAsync(file.uri).catch(() => ({ exists: false } as any));
  if (!info?.exists) {
    throw new Error('Saved document file could not be verified.');
  }
  return { saved: true, uri: file.uri };
}
