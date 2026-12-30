import * as Print from 'expo-print';
import * as FileSystem from 'expo-file-system/legacy';
import {
  buildZipBase64,
  shareLpoDocumentFile,
  saveLpoDocumentToDevice,
  ExportedLpoFile,
  LpoExportFormat,
} from './lpoExportService';
import type { InvoiceRecord, PaymentReceiptRecord, InvoiceLineItem } from './documentService';
import type { PosTransactionRecord } from './posService';

export type DocumentKind = 'invoice' | 'receipt';
export type DocumentExportFormat = LpoExportFormat;
export type ExportedDocumentFile = ExportedLpoFile;

export interface BusinessHeaderInfo {
  businessName: string;
  address?: string;
  phone?: string;
  email?: string;
  branch?: string;
}

const MIME_TYPES: Record<DocumentExportFormat, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

function sanitizeFilename(raw: string): string {
  return String(raw || 'SmartStock_Doc').replace(/[^a-zA-Z0-9._-]/g, '_') || 'SmartStock_Doc';
}

function escHtml(v: any): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escXml(v: any): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function fmtMoney(amount: number, sym: string): string {
  return `${sym}${(Number(amount) || 0).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function getWritableDir(): string {
  return FileSystem.documentDirectory || FileSystem.cacheDirectory || '';
}

export function buildInvoicePdfHtml(inv: InvoiceRecord, biz: BusinessHeaderInfo): string {
  const sym = inv.currencySymbol || '₦';
  const items = Array.isArray(inv.items) ? inv.items : [];
  const rows = items.length
    ? items
        .map(
          (it, idx) => `<tr>
            <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:center;">${idx + 1}</td>
            <td style="padding:8px;border-bottom:1px solid #e2e8f0;font-weight:600;">${escHtml(it.description)}</td>
            <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:center;">${Number(it.quantity) || 0}</td>
            <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:right;">${escHtml(fmtMoney(it.unitPrice, sym))}</td>
            <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700;">${escHtml(fmtMoney(it.total, sym))}</td>
          </tr>`
        )
        .join('')
    : `<tr><td colspan="5" style="padding:12px;text-align:center;color:#64748b;">No line items</td></tr>`;

  return `<!DOCTYPE html><html><head><meta charset="utf-8" />
  <style>body{font-family:Arial,sans-serif;color:#0f172a;padding:24px;font-size:12px;} .hdr{display:flex;justify-content:space-between;border-bottom:3px solid #0B3B2E;padding-bottom:12px;margin-bottom:16px;} .title{font-size:22px;font-weight:800;color:#0B3B2E;} .box{background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px;margin-bottom:14px;} table{width:100%;border-collapse:collapse;margin-top:10px;} th{background:#0B3B2E;color:#FDF6E9;padding:8px;text-align:left;font-size:11px;} .tot{width:260px;margin-left:auto;margin-top:14px;} .tot-row{display:flex;justify-content:space-between;padding:4px 0;} .grand{font-size:15px;font-weight:800;color:#0B3B2E;border-top:2px solid #0B3B2E;padding-top:6px;margin-top:6px;}</style>
  </head><body>
  <div class="hdr">
    <div>
      <div style="font-size:20px;font-weight:800;color:#0B3B2E;">${escHtml(biz.businessName || 'SmartStock Business')}</div>
      <div style="color:#475569;margin-top:4px;">${escHtml([biz.branch || inv.branch, biz.address, biz.phone, biz.email].filter(Boolean).join(' • '))}</div>
    </div>
    <div style="text-align:right;">
      <div class="title">INVOICE</div>
      <div><strong>No:</strong> ${escHtml(inv.invoiceNumber)}</div>
      <div><strong>Status:</strong> ${escHtml(inv.status)}</div>
      <div><strong>Date:</strong> ${escHtml(inv.invoiceDate)}</div>
      ${inv.dueDate ? `<div><strong>Due Date:</strong> ${escHtml(inv.dueDate)}</div>` : ''}
    </div>
  </div>
  <div class="box">
    <strong>Bill To:</strong> ${escHtml(inv.customerName)}<br/>
    ${[inv.customerPhone, inv.customerEmail, inv.customerAddress].filter(Boolean).map(escHtml).join(' • ')}
  </div>
  <table><thead><tr><th style="text-align:center;">#</th><th>Description</th><th style="text-align:center;">Qty</th><th style="text-align:right;">Unit Price</th><th style="text-align:right;">Total</th></tr></thead><tbody>${rows}</tbody></table>
  <div class="tot">
    <div class="tot-row"><span>Subtotal</span><span>${escHtml(fmtMoney(inv.subtotal, sym))}</span></div>
    <div class="tot-row"><span>Discount</span><span>-${escHtml(fmtMoney(inv.discount, sym))}</span></div>
    <div class="tot-row"><span>Tax (${Number(inv.taxRate) || 0}%)</span><span>${escHtml(fmtMoney(inv.taxAmount, sym))}</span></div>
    <div class="tot-row grand"><span>Total</span><span>${escHtml(fmtMoney(inv.total, sym))}</span></div>
    <div class="tot-row"><span>Amount Paid</span><span>${escHtml(fmtMoney(inv.amountPaid, sym))}</span></div>
    <div class="tot-row" style="font-weight:700;color:#b45309;"><span>Outstanding Balance</span><span>${escHtml(fmtMoney(inv.outstandingBalance, sym))}</span></div>
  </div>
  ${inv.notes ? `<div class="box" style="margin-top:14px;"><strong>Notes:</strong> ${escHtml(inv.notes)}</div>` : ''}
  <div style="margin-top:24px;font-size:11px;color:#64748b;border-top:1px solid #e2e8f0;padding-top:8px;">Powered by SmartStock • ${inv.issuedByName ? `Issued by ${escHtml(inv.issuedByName)}` : 'Draft'}</div>
  </body></html>`;
}

export function buildReceiptPdfHtml(rcpt: PaymentReceiptRecord, biz: BusinessHeaderInfo): string {
  const sym = rcpt.currencySymbol || '₦';
  const items = Array.isArray(rcpt.items) ? rcpt.items : [];
  const itemsSection = items.length
    ? `<table><thead><tr><th style="text-align:center;">#</th><th>Description</th><th style="text-align:center;">Qty</th><th style="text-align:right;">Total</th></tr></thead><tbody>${items
        .map(
          (it, idx) =>
            `<tr><td style="padding:7px;border-bottom:1px solid #e2e8f0;text-align:center;">${idx + 1}</td><td style="padding:7px;border-bottom:1px solid #e2e8f0;">${escHtml(it.description)}</td><td style="padding:7px;border-bottom:1px solid #e2e8f0;text-align:center;">${Number(it.quantity) || 0}</td><td style="padding:7px;border-bottom:1px solid #e2e8f0;text-align:right;">${escHtml(fmtMoney(it.total, sym))}</td></tr>`
        )
        .join('')}</tbody></table>`
    : '';

  return `<!DOCTYPE html><html><head><meta charset="utf-8" />
  <style>body{font-family:Arial,sans-serif;color:#0f172a;padding:24px;font-size:12px;} .hdr{display:flex;justify-content:space-between;border-bottom:3px solid #0B3B2E;padding-bottom:12px;margin-bottom:16px;} .title{font-size:22px;font-weight:800;color:#0B3B2E;} .box{background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px;margin-bottom:14px;} table{width:100%;border-collapse:collapse;margin-top:10px;} th{background:#0B3B2E;color:#FDF6E9;padding:8px;text-align:left;font-size:11px;} .paid-badge{display:inline-block;background:#dcfce7;color:#166534;font-weight:800;padding:4px 10px;border-radius:12px;font-size:11px;margin-top:4px;}</style>
  </head><body>
  <div class="hdr">
    <div>
      <div style="font-size:20px;font-weight:800;color:#0B3B2E;">${escHtml(biz.businessName || 'SmartStock Business')}</div>
      <div style="color:#475569;margin-top:4px;">${escHtml([biz.branch || rcpt.branch, biz.address, biz.phone, biz.email].filter(Boolean).join(' • '))}</div>
    </div>
    <div style="text-align:right;">
      <div class="title">PAYMENT RECEIPT</div>
      <div><strong>Receipt No:</strong> ${escHtml(rcpt.receiptNumber)}</div>
      <div><strong>Date:</strong> ${escHtml(rcpt.paymentDate)}</div>
      <div class="paid-badge">PAYMENT RECEIVED</div>
    </div>
  </div>
  <div class="box">
    <strong>Received From:</strong> ${escHtml(rcpt.payerName)}<br/>
    ${[rcpt.payerPhone, rcpt.payerEmail].filter(Boolean).map(escHtml).join(' • ')}<br/>
    ${rcpt.invoiceNumber ? `<strong>Linked Invoice:</strong> ${escHtml(rcpt.invoiceNumber)}<br/>` : ''}
    ${rcpt.saleReference ? `<strong>Sale Ref:</strong> ${escHtml(rcpt.saleReference)}<br/>` : ''}
    <strong>Method:</strong> ${escHtml(rcpt.paymentMethod)} ${rcpt.paymentReference ? `(Ref: ${escHtml(rcpt.paymentReference)})` : ''}
  </div>
  ${itemsSection}
  <div class="box" style="margin-top:14px;">
    <div><strong>Invoice / Expected Total:</strong> ${escHtml(fmtMoney(rcpt.invoiceTotal, sym))}</div>
    <div style="font-size:16px;font-weight:800;color:#166534;margin:6px 0;"><strong>Amount Paid:</strong> ${escHtml(fmtMoney(rcpt.amountReceived, sym))}</div>
    <div><strong>Remaining Balance:</strong> ${escHtml(fmtMoney(rcpt.remainingBalance, sym))}</div>
  </div>
  ${rcpt.notes ? `<div class="box"><strong>Notes:</strong> ${escHtml(rcpt.notes)}</div>` : ''}
  <div style="margin-top:24px;font-size:11px;color:#64748b;border-top:1px solid #e2e8f0;padding-top:8px;">Powered by SmartStock • Recorded by ${escHtml(rcpt.recordedByName)}</div>
  </body></html>`;
}

function buildDocxBase64(title: string, lines: string[]): string {
  const paras = [title, ...lines]
    .map((line) => `<w:p><w:r><w:t xml:space="preserve">${escXml(line)}</w:t></w:r></w:p>`)
    .join('');
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paras}<w:sectPr/></w:body></w:document>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
  return buildZipBase64([
    { name: '[Content_Types].xml', content: contentTypes },
    { name: '_rels/.rels', content: rels },
    { name: 'word/document.xml', content: documentXml },
  ]);
}

function buildXlsxBase64(sheetName: string, headerLines: string[], items: InvoiceLineItem[], summaryRows: Array<[string, number]>): string {
  const rowsXml: string[] = [];
  let r = 1;
  for (const h of headerLines) {
    rowsXml.push(`<row r="${r}"><c r="A${r}" t="inlineStr"><is><t>${escXml(h)}</t></is></c></row>`);
    r++;
  }
  r++;
  rowsXml.push(
    `<row r="${r}">` +
      `<c r="A${r}" t="inlineStr"><is><t>Description</t></is></c>` +
      `<c r="B${r}" t="inlineStr"><is><t>Qty</t></is></c>` +
      `<c r="C${r}" t="inlineStr"><is><t>Unit Price</t></is></c>` +
      `<c r="D${r}" t="inlineStr"><is><t>Line Total</t></is></c>` +
      `</row>`
  );
  r++;
  const firstItemRow = r;
  for (const it of items) {
    rowsXml.push(
      `<row r="${r}">` +
        `<c r="A${r}" t="inlineStr"><is><t>${escXml(it.description)}</t></is></c>` +
        `<c r="B${r}"><v>${Number(it.quantity) || 0}</v></c>` +
        `<c r="C${r}"><v>${Number(it.unitPrice) || 0}</v></c>` +
        `<c r="D${r}"><f>B${r}*C${r}</f><v>${Number(it.total) || 0}</v></c>` +
        `</row>`
    );
    r++;
  }
  const lastItemRow = Math.max(firstItemRow, r - 1);
  if (items.length > 0) {
    rowsXml.push(
      `<row r="${r}"><c r="C${r}" t="inlineStr"><is><t>Items Subtotal</t></is></c><c r="D${r}"><f>SUM(D${firstItemRow}:D${lastItemRow})</f></c></row>`
    );
    r++;
  }
  for (const [label, val] of summaryRows) {
    rowsXml.push(
      `<row r="${r}"><c r="C${r}" t="inlineStr"><is><t>${escXml(label)}</t></is></c><c r="D${r}"><v>${Number(val) || 0}</v></c></row>`
    );
    r++;
  }

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml.join('')}</sheetData></worksheet>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;
  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`;
  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="${escXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;
  return buildZipBase64([
    { name: '[Content_Types].xml', content: contentTypes },
    { name: '_rels/.rels', content: rootRels },
    { name: 'xl/_rels/workbook.xml.rels', content: workbookRels },
    { name: 'xl/workbook.xml', content: workbookXml },
    { name: 'xl/worksheets/sheet1.xml', content: sheetXml },
  ]);
}

export async function exportBusinessDocument(
  doc: InvoiceRecord | PaymentReceiptRecord,
  kind: DocumentKind,
  format: DocumentExportFormat,
  biz: BusinessHeaderInfo
): Promise<ExportedDocumentFile> {
  const docNo = kind === 'invoice' ? (doc as InvoiceRecord).invoiceNumber : (doc as PaymentReceiptRecord).receiptNumber;
  const baseName = sanitizeFilename(docNo);

  if (format === 'pdf') {
    const html = kind === 'invoice' ? buildInvoicePdfHtml(doc as InvoiceRecord, biz) : buildReceiptPdfHtml(doc as PaymentReceiptRecord, biz);
    const { uri } = await Print.printToFileAsync({ html });
    const filename = `${baseName}.pdf`;
    const targetUri = `${getWritableDir()}${filename}`;
    await FileSystem.deleteAsync(targetUri, { idempotent: true }).catch(() => {});
    await FileSystem.copyAsync({ from: uri, to: targetUri });
    return { uri: targetUri, filename, mimeType: MIME_TYPES.pdf, format: 'pdf' };
  }

  let b64 = '';
  if (format === 'docx') {
    if (kind === 'invoice') {
      const inv = doc as InvoiceRecord;
      const lines = [
        `Business: ${biz.businessName} (${biz.branch || inv.branch})`,
        `Invoice No: ${inv.invoiceNumber} | Status: ${inv.status}`,
        `Customer: ${inv.customerName} ${inv.customerPhone || ''}`,
        `Date: ${inv.invoiceDate} | Due: ${inv.dueDate || '-'}`,
        '--- Line Items ---',
        ...inv.items.map((it, i) => `${i + 1}. ${it.description} — ${it.quantity} x ${fmtMoney(it.unitPrice, inv.currencySymbol)} = ${fmtMoney(it.total, inv.currencySymbol)}`),
        `Subtotal: ${fmtMoney(inv.subtotal, inv.currencySymbol)}`,
        `Discount: -${fmtMoney(inv.discount, inv.currencySymbol)}`,
        `Tax (${inv.taxRate}%): ${fmtMoney(inv.taxAmount, inv.currencySymbol)}`,
        `Total: ${fmtMoney(inv.total, inv.currencySymbol)}`,
        `Amount Paid: ${fmtMoney(inv.amountPaid, inv.currencySymbol)}`,
        `Outstanding Balance: ${fmtMoney(inv.outstandingBalance, inv.currencySymbol)}`,
      ];
      b64 = buildDocxBase64(`SMARTSTOCK INVOICE - ${inv.invoiceNumber}`, lines);
    } else {
      const r = doc as PaymentReceiptRecord;
      const lines = [
        `Business: ${biz.businessName} (${biz.branch || r.branch})`,
        `Receipt No: ${r.receiptNumber}`,
        `Received From: ${r.payerName} ${r.payerPhone || ''}`,
        `Payment Date: ${r.paymentDate} | Method: ${r.paymentMethod}`,
        r.invoiceNumber ? `Linked Invoice: ${r.invoiceNumber}` : '',
        `Invoice/Expected Total: ${fmtMoney(r.invoiceTotal, r.currencySymbol)}`,
        `Amount Paid: ${fmtMoney(r.amountReceived, r.currencySymbol)}`,
        `Remaining Balance: ${fmtMoney(r.remainingBalance, r.currencySymbol)}`,
        `Recorded By: ${r.recordedByName}`,
      ].filter(Boolean);
      b64 = buildDocxBase64(`SMARTSTOCK PAYMENT RECEIPT - ${r.receiptNumber}`, lines);
    }
  } else {
    if (kind === 'invoice') {
      const inv = doc as InvoiceRecord;
      b64 = buildXlsxBase64(
        'Invoice',
        [`SmartStock Invoice: ${inv.invoiceNumber}`, `Business: ${biz.businessName}`, `Customer: ${inv.customerName}`, `Date: ${inv.invoiceDate}`],
        inv.items,
        [
          ['Discount', inv.discount],
          ['Tax', inv.taxAmount],
          ['Total', inv.total],
          ['Amount Paid', inv.amountPaid],
          ['Outstanding Balance', inv.outstandingBalance],
        ]
      );
    } else {
      const r = doc as PaymentReceiptRecord;
      b64 = buildXlsxBase64(
        'Receipt',
        [`SmartStock Payment Receipt: ${r.receiptNumber}`, `Business: ${biz.businessName}`, `Payer: ${r.payerName}`, `Method: ${r.paymentMethod}`],
        r.items || [],
        [
          ['Expected Total', r.invoiceTotal],
          ['Amount Paid', r.amountReceived],
          ['Remaining Balance', r.remainingBalance],
        ]
      );
    }
  }

  const filename = `${baseName}.${format}`;
  const targetUri = `${getWritableDir()}${filename}`;
  await FileSystem.deleteAsync(targetUri, { idempotent: true }).catch(() => {});
  await FileSystem.writeAsStringAsync(targetUri, b64, { encoding: 'base64' as any });
  return { uri: targetUri, filename, mimeType: MIME_TYPES[format], format, base64: b64 };
}

export async function printBusinessDocument(
  doc: InvoiceRecord | PaymentReceiptRecord,
  kind: DocumentKind,
  biz: BusinessHeaderInfo
): Promise<void> {
  const html = kind === 'invoice' ? buildInvoicePdfHtml(doc as InvoiceRecord, biz) : buildReceiptPdfHtml(doc as PaymentReceiptRecord, biz);
  await Print.printAsync({ html });
}

export function buildPosReceiptPdfHtml(txn: PosTransactionRecord, biz: BusinessHeaderInfo): string {
  const sym = txn.currencySymbol || '₦';
  const items = Array.isArray(txn.items) ? txn.items : [];
  const rows = items
    .map(
      (it, idx) => `<tr>
        <td style="padding:7px;border-bottom:1px solid #e2e8f0;text-align:center;">${idx + 1}</td>
        <td style="padding:7px;border-bottom:1px solid #e2e8f0;font-weight:600;">${escHtml(it.name)}<div style="font-size:10px;color:#64748b;">${escHtml(it.sku)}</div></td>
        <td style="padding:7px;border-bottom:1px solid #e2e8f0;text-align:center;">${Number(it.qty) || 0}</td>
        <td style="padding:7px;border-bottom:1px solid #e2e8f0;text-align:right;">${escHtml(fmtMoney(it.unitPrice, sym))}</td>
        <td style="padding:7px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700;">${escHtml(fmtMoney(it.lineTotal, sym))}</td>
      </tr>`
    )
    .join('');

  return `<!DOCTYPE html><html><head><meta charset="utf-8" />
  <style>body{font-family:Arial,sans-serif;color:#0f172a;padding:24px;font-size:12px;} .hdr{display:flex;justify-content:space-between;border-bottom:3px solid #0B3B2E;padding-bottom:12px;margin-bottom:14px;} .title{font-size:20px;font-weight:800;color:#0B3B2E;} .box{background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:10px;margin-bottom:12px;} table{width:100%;border-collapse:collapse;} th{background:#0B3B2E;color:#FDF6E9;padding:8px;text-align:left;font-size:11px;} .tot{width:260px;margin-left:auto;margin-top:12px;} .tot-row{display:flex;justify-content:space-between;padding:3px 0;} .grand{font-size:15px;font-weight:800;color:#0B3B2E;border-top:2px solid #0B3B2E;padding-top:6px;margin-top:6px;}</style>
  </head><body>
  <div class="hdr">
    <div>
      <div style="font-size:19px;font-weight:800;color:#0B3B2E;">${escHtml(biz.businessName || 'SmartStock Business')}</div>
      <div style="color:#475569;margin-top:3px;">${escHtml([txn.branch || biz.branch, biz.address, biz.phone].filter(Boolean).join(' • '))}</div>
    </div>
    <div style="text-align:right;">
      <div class="title">SALES RECEIPT</div>
      <div><strong>Receipt No:</strong> ${escHtml(txn.receiptNumber)}</div>
      <div><strong>Txn ID:</strong> ${escHtml(txn.transactionId)}</div>
      <div><strong>Date:</strong> ${escHtml(String(txn.createdAt || '').slice(0, 19).replace('T', ' '))}</div>
    </div>
  </div>
  <div class="box">
    <strong>Cashier:</strong> ${escHtml(txn.cashierName)} &nbsp;|&nbsp; <strong>Branch:</strong> ${escHtml(txn.branch)}<br/>
    ${txn.customerName ? `<strong>Customer:</strong> ${escHtml(txn.customerName)}<br/>` : ''}
    <strong>Payment:</strong> ${escHtml(txn.paymentMethod)} ${txn.paymentReference ? `(Ref: ${escHtml(txn.paymentReference)})` : ''} &nbsp;|&nbsp; <strong>Status:</strong> ${escHtml(txn.status)}
  </div>
  <table><thead><tr><th style="text-align:center;">#</th><th>Item</th><th style="text-align:center;">Qty</th><th style="text-align:right;">Price</th><th style="text-align:right;">Total</th></tr></thead><tbody>${rows}</tbody></table>
  <div class="tot">
    <div class="tot-row"><span>Subtotal</span><span>${escHtml(fmtMoney(txn.subtotal, sym))}</span></div>
    <div class="tot-row"><span>Discount</span><span>-${escHtml(fmtMoney(txn.discount, sym))}</span></div>
    <div class="tot-row"><span>Tax (${Number(txn.taxRate) || 0}%)</span><span>${escHtml(fmtMoney(txn.taxAmount, sym))}</span></div>
    <div class="tot-row grand"><span>Total</span><span>${escHtml(fmtMoney(txn.total, sym))}</span></div>
    <div class="tot-row"><span>Amount Paid</span><span>${escHtml(fmtMoney(txn.amountPaid, sym))}</span></div>
    ${txn.outstandingBalance > 0 ? `<div class="tot-row" style="color:#b45309;font-weight:700;"><span>Outstanding</span><span>${escHtml(fmtMoney(txn.outstandingBalance, sym))}</span></div>` : ''}
  </div>
  <div style="margin-top:20px;font-size:11px;color:#64748b;border-top:1px solid #e2e8f0;padding-top:8px;">Thank you for your business! • Powered by SmartStock</div>
  </body></html>`;
}

export async function exportPosReceiptPdf(txn: PosTransactionRecord, biz: BusinessHeaderInfo): Promise<ExportedDocumentFile> {
  const html = buildPosReceiptPdfHtml(txn, biz);
  const { uri } = await Print.printToFileAsync({ html });
  const filename = `${sanitizeFilename(txn.receiptNumber || txn.transactionId)}.pdf`;
  const targetUri = `${getWritableDir()}${filename}`;
  await FileSystem.deleteAsync(targetUri, { idempotent: true }).catch(() => {});
  await FileSystem.copyAsync({ from: uri, to: targetUri });
  return { uri: targetUri, filename, mimeType: MIME_TYPES.pdf, format: 'pdf' };
}

export async function printPosReceipt(txn: PosTransactionRecord, biz: BusinessHeaderInfo): Promise<void> {
  const html = buildPosReceiptPdfHtml(txn, biz);
  await Print.printAsync({ html });
}

export const shareExportedBusinessDocument = shareLpoDocumentFile;
export const saveExportedBusinessDocument = saveLpoDocumentToDevice;
