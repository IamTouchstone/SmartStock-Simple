const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function loadTsModule(relPath, mocks = {}) {
  const fullPath = path.join(__dirname, '..', relPath);
  const src = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;

  const mod = { exports: {} };
  const localRequire = (id) => {
    if (mocks[id]) return mocks[id];
    if (id.startsWith('.')) return loadTsModule(path.join(path.dirname(relPath), id + '.ts'), mocks);
    return require(id);
  };
  const fn = new Function('require', 'module', 'exports', transpiled);
  fn(localRequire, mod, mod.exports);
  return mod.exports;
}

test('LPO export generates valid PDF HTML, DOCX ZIP, and XLSX ZIP with formulas offline', async () => {
  const writtenFiles = {};
  const lpoExport = loadTsModule('services/lpoExportService.ts', {
    'expo-print': {
      printToFileAsync: async ({ html, base64 }) => {
        writtenFiles['__last_html__'] = html;
        return {
          uri: 'file:///data/user/0/host.exp.exponent/cache/Print/test.pdf',
          base64: base64 ? Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF').toString('base64') : undefined,
        };
      },
      printAsync: async () => {},
    },
    'expo-sharing': {
      isAvailableAsync: async () => true,
      shareAsync: async () => {},
    },
    'expo-file-system/legacy': {
      cacheDirectory: 'file:///cache/',
      documentDirectory: 'file:///doc/',
      EncodingType: { Base64: 'base64' },
      deleteAsync: async () => {},
      getInfoAsync: async (uri) => ({
        exists: Boolean(writtenFiles[uri]),
        size: writtenFiles[uri] ? Buffer.from(writtenFiles[uri], 'base64').length : 0,
      }),
      copyAsync: async () => {
        throw new Error("Location 'file:///data/user/0/host.exp.exponent/cache/Print/test.pdf' isn't readable.");
      },
      downloadAsync: async (_url, to) => {
        writtenFiles[to] = 'PDF_BYTES';
      },
      writeAsStringAsync: async (uri, content) => {
        writtenFiles[uri] = content;
      },
      readAsStringAsync: async (uri) => writtenFiles[uri] || '',
      StorageAccessFramework: {
        requestDirectoryPermissionsAsync: async () => ({ granted: true, directoryUri: 'content://saf/Downloads' }),
        createFileAsync: async (dir, name) => `${dir}/${name}`,
      },
    },
    'react-native': { Platform: { OS: 'android' } },
  });

  const sampleLpo = {
    id: 'lpo-1',
    orgId: 'ORG-1',
    lpoNumber: 'LPO-2026-001',
    shareToken: 'tok-1',
    status: 'Sent',
    buyerName: 'Grace Supermarket',
    buyerAddress: '12 Market Road, Lagos',
    buyerPhone: '+2348012345678',
    buyerEmail: 'orders@grace.ng',
    buyerRcNumber: 'RC12345',
    buyerLogoUri: null,
    buyerLetterheadUri: null,
    supplierName: 'Dangote Distributors',
    supplierPhone: '+2348099999999',
    supplierEmail: 'sales@dangote.ng',
    supplierAddress: 'Apapa, Lagos',
    supplierIsSmartStockUser: false,
    supplierPhoneOrEmailForLink: '',
    items: [
      { id: '1', name: 'Refined Sugar 50kg', sku: 'SUG-50', size: 'Bag', quantity: 10, unitPrice: 45000, total: 450000 },
      { id: '2', name: 'Vegetable Oil 25L', barcode: '123456789', size: 'Keg', quantity: 5, unitPrice: 32000, total: 160000 },
    ],
    subtotal: 610000,
    deliveryFee: 15000,
    discount: 5000,
    grandTotal: 620000,
    currencySymbol: '₦',
    deliveryLocation: 'Main Warehouse',
    deliveryDate: '2026-12-28',
    paymentTerms: 'Net 14 Days',
    notes: 'Deliver before noon',
    invoiceNumber: '',
    invoiceUri: null,
    invoiceAmount: 0,
    paymentMethod: '',
    paymentDate: '',
    paymentReference: '',
    deliveryProofUri: null,
    deliveryNote: '',
    createdByName: 'Adaeze',
    approvedByName: 'Chinedu',
    createdAt: '2026-12-22T10:00:00Z',
    updatedAt: '2026-12-22T10:00:00Z',
    history: [],
  };

  // 1. PDF HTML, file & Android SAF save (even when Print cache rejects copyAsync)
  const pdfFile = await lpoExport.generateLpoFile(sampleLpo, 'pdf');
  assert.equal(pdfFile.filename, 'LPO-2026-001.pdf');
  assert.equal(pdfFile.mimeType, 'application/pdf');
  assert.ok(writtenFiles.__last_html__.includes('Grace Supermarket'));
  assert.ok(writtenFiles.__last_html__.includes('Refined Sugar 50kg'));
  assert.ok(writtenFiles.__last_html__.includes('SUG-50'));
  assert.ok(writtenFiles.__last_html__.includes('620,000.00'));
  const savedPdf = await lpoExport.saveLpoDocumentToDevice(pdfFile);
  assert.equal(savedPdf.saved, true);
  assert.equal(savedPdf.uri, 'content://saf/Downloads/LPO-2026-001.pdf');
  assert.ok(Buffer.from(writtenFiles[savedPdf.uri], 'base64').toString('utf8').startsWith('%PDF-1.4'));

  // 2. DOCX file (valid ZIP starting with PK\x03\x04 and containing word/document.xml)
  const docxFile = await lpoExport.generateLpoFile(sampleLpo, 'docx');
  assert.equal(docxFile.filename, 'LPO-2026-001.docx');
  assert.equal(docxFile.mimeType, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  const docxBuf = Buffer.from(writtenFiles[docxFile.uri], 'base64');
  assert.equal(docxBuf.subarray(0, 4).toString('binary'), 'PK\x03\x04');
  assert.ok(docxBuf.toString('utf8').includes('word/document.xml'));
  assert.ok(docxBuf.toString('utf8').includes('Refined Sugar 50kg'));

  // 3. XLSX file (valid ZIP starting with PK\x03\x04 and containing live Excel formulas)
  const xlsxFile = await lpoExport.generateLpoFile(sampleLpo, 'xlsx');
  assert.equal(xlsxFile.filename, 'LPO-2026-001.xlsx');
  assert.equal(xlsxFile.mimeType, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  const xlsxBuf = Buffer.from(writtenFiles[xlsxFile.uri], 'base64');
  assert.equal(xlsxBuf.subarray(0, 4).toString('binary'), 'PK\x03\x04');
  assert.ok(xlsxBuf.toString('utf8').includes('xl/worksheets/sheet1.xml'));
  assert.ok(xlsxBuf.toString('utf8').includes('D9*F9'));
  assert.ok(xlsxBuf.toString('utf8').includes('SUM(G9:G10)'));
});
