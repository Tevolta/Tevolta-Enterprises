import { GstCustomerSegment, GstMtrRecord, MtrTransactionType, Product } from '../types';

/**
 * RFC-4180 compliant CSV parser handling quoted fields, embedded commas, and CRLF/LF.
 */
export function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  const cleanText = csvText.replace(/^\uFEFF/, ''); // Strip UTF-8 BOM if present

  for (let i = 0; i < cleanText.length; i++) {
    const char = cleanText[i];
    const nextChar = cleanText[i + 1];

    if (inQuotes) {
      if (char === '"' && nextChar === '"') {
        currentField += '"';
        i++;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        currentField += char;
      }
    } else {
      if (char === '"') {
        inQuotes = true;
      } else if (char === ',') {
        currentRow.push(currentField);
        currentField = '';
      } else if (char === '\r' && nextChar === '\n') {
        currentRow.push(currentField);
        if (currentRow.some(cell => cell.trim() !== '')) {
          rows.push(currentRow);
        }
        currentRow = [];
        currentField = '';
        i++;
      } else if (char === '\n' || char === '\r') {
        currentRow.push(currentField);
        if (currentRow.some(cell => cell.trim() !== '')) {
          rows.push(currentRow);
        }
        currentRow = [];
        currentField = '';
      } else {
        currentField += char;
      }
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    if (currentRow.some(cell => cell.trim() !== '')) {
      rows.push(currentRow);
    }
  }

  return rows;
}

export function toTitleCase(value: string): string {
  const trimmed = (value || '').trim().replace(/\s+/g, ' ');
  if (!trimmed) return '';
  return trimmed
    .toLowerCase()
    .split(' ')
    .map(word => {
      if (word === '&') return '&';
      if (word === 'and') return 'and';
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
}

export function deriveProductLabel(description: string, sku: string, asin: string, catalogProducts: Product[] = []): string {
  const cleanSku = (sku || '').trim();
  const cleanDesc = (description || '').trim();

  // Check if SKU matches a known catalog product or known Tevolta SKU pattern
  if (/50w/i.test(cleanDesc) || cleanSku === 'BN-15A7-94QS') {
    return 'VoltPrime 50W LED Flood Light';
  }
  if (/100w/i.test(cleanDesc) || cleanSku === 'LL-7NJD-YCM5') {
    return 'VoltPrime 100W LED Flood Light';
  }
  if (/200w/i.test(cleanDesc) || cleanSku === 'PO-BR9U-G3DD') {
    return 'VoltPrime 200W LED Flood Light';
  }
  if (/day night|photocell|dusk to dawn/i.test(cleanDesc) || cleanSku === 'QD-M2VB-R1BK' || cleanSku === 'U2-DTH3-MW9W') {
    if (cleanSku === 'QD-M2VB-R1BK') return 'Auto Day Night Switch 5A (Premium)';
    if (cleanSku === 'U2-DTH3-MW9W') return 'Auto Day Night Switch 5A (Standard)';
    return 'Auto Day Night Switch 5A';
  }

  const matchedCatalog = catalogProducts.find(
    p => p.id.toLowerCase() === cleanSku.toLowerCase()
  );
  if (matchedCatalog) {
    return matchedCatalog.watts ? `${matchedCatalog.name} (${matchedCatalog.watts})` : matchedCatalog.name;
  }

  if (cleanDesc) {
    return cleanDesc.length > 48 ? cleanDesc.slice(0, 48).trim() + '...' : cleanDesc;
  }

  return cleanSku || asin || 'Unknown Item';
}

const MONTH_NAME_MAP: Record<string, string> = {
  jan: '01', january: '01',
  feb: '02', february: '02',
  mar: '03', march: '03',
  apr: '04', april: '04',
  may: '05',
  jun: '06', june: '06',
  jul: '07', july: '07',
  aug: '08', august: '08',
  sep: '09', sept: '09', september: '09',
  oct: '10', october: '10',
  nov: '11', november: '11',
  dec: '12', december: '12'
};

function inferMonthFromFileName(fileName: string): { dateKey: string; monthKey: string } {
  const clean = (fileName || '').toLowerCase();
  const ymMatch = clean.match(/(20\d{2})[-_ ]?(0[1-9]|1[0-2])/);
  if (ymMatch) {
    const monthKey = `${ymMatch[1]}-${ymMatch[2]}`;
    return { dateKey: `${monthKey}-01`, monthKey };
  }
  const monthNameMatch = clean.match(/(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)[^0-9]*(20\d{2})/);
  if (monthNameMatch) {
    const m = MONTH_NAME_MAP[monthNameMatch[1]];
    if (m) {
      const monthKey = `${monthNameMatch[2]}-${m}`;
      return { dateKey: `${monthKey}-01`, monthKey };
    }
  }
  return { dateKey: '', monthKey: '' };
}

function parseDateKeys(rawDate: string): { dateKey: string; monthKey: string } {
  const trimmed = (rawDate || '').trim();
  if (!trimmed) return { dateKey: '', monthKey: '' };

  // Handle "YYYY-MM-DD..." or "YYYY/MM/DD..."
  const isoMatch = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    const y = isoMatch[1];
    const m = isoMatch[2].padStart(2, '0');
    const d = isoMatch[3].padStart(2, '0');
    if (Number(m) >= 1 && Number(m) <= 12) {
      return { dateKey: `${y}-${m}-${d}`, monthKey: `${y}-${m}` };
    }
  }

  // Handle "DD-MM-YYYY..." or "DD/MM/YYYY..." (or MM/DD/YYYY if second > 12)
  const dmyMatch = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmyMatch) {
    const first = Number(dmyMatch[1]);
    const second = Number(dmyMatch[2]);
    const y = dmyMatch[3];
    const [dayNum, monNum] = second > 12 && first <= 12 ? [second, first] : [first, second];
    if (monNum >= 1 && monNum <= 12) {
      const m = String(monNum).padStart(2, '0');
      const d = String(dayNum).padStart(2, '0');
      return { dateKey: `${y}-${m}-${d}`, monthKey: `${y}-${m}` };
    }
  }

  // Handle "DD-MMM-YYYY" or "DD MMM YYYY"
  const namedMatch = trimmed.match(/^(\d{1,2})[-\s/]([A-Za-z]{3,9})[-\s/](\d{2,4})/);
  if (namedMatch) {
    const mon = MONTH_NAME_MAP[namedMatch[2].toLowerCase()];
    if (mon) {
      const rawYear = namedMatch[3];
      const y = rawYear.length === 2 ? `20${rawYear}` : rawYear;
      const d = namedMatch[1].padStart(2, '0');
      return { dateKey: `${y}-${mon}-${d}`, monthKey: `${y}-${mon}` };
    }
  }

  const parsed = new Date(trimmed);
  if (!isNaN(parsed.getTime())) {
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    const d = String(parsed.getDate()).padStart(2, '0');
    return { dateKey: `${y}-${m}-${d}`, monthKey: `${y}-${m}` };
  }

  return { dateKey: '', monthKey: '' };
}

function toNum(value: string | undefined): number {
  if (!value) return 0;
  const cleaned = value.replace(/[₹,\s]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function normalizeTxnType(raw: string): MtrTransactionType {
  const lower = (raw || '').trim().toLowerCase();
  if (lower.includes('refund')) return 'Refund';
  if (lower.includes('cancel')) return 'Cancel';
  if (lower.includes('free')) return 'FreeReplacement';
  return 'Shipment';
}

export interface ParsedMtrResult {
  segment: GstCustomerSegment;
  records: GstMtrRecord[];
  fileName: string;
}

export function parseAmazonMtrCsv(
  csvText: string,
  fileName: string,
  forcedSegment?: GstCustomerSegment,
  catalogProducts: Product[] = []
): ParsedMtrResult {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) {
    throw new Error(`File "${fileName}" does not contain any data rows.`);
  }

  const headers = rows[0].map(h => h.trim().toLowerCase());
  const colIndex = new Map<string, number>();
  headers.forEach((h, idx) => colIndex.set(h, idx));

  const get = (row: string[], ...candidates: string[]): string => {
    for (const name of candidates) {
      const idx = colIndex.get(name.toLowerCase());
      if (idx !== undefined && idx < row.length) {
        return (row[idx] || '').trim();
      }
    }
    return '';
  };

  // Detect B2B vs B2C via presence of Customer Bill To Gstid / Buyer Name columns
  const hasB2bHeaders =
    colIndex.has('customer bill to gstid') ||
    colIndex.has('buyer name') ||
    colIndex.has('customer ship to gstid');

  const detectedSegment: GstCustomerSegment =
    forcedSegment ||
    (hasB2bHeaders || /b2b/i.test(fileName) ? 'B2B' : 'B2C');

  // First pass: map SKU/ASIN to any non-empty Item Description so Cancel rows inherit clean product names
  const skuDescMap = new Map<string, string>();
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const sku = get(row, 'sku');
    const desc = get(row, 'item description');
    if (sku && desc && !skuDescMap.has(sku)) {
      skuDescMap.set(sku, desc);
    }
  }

  const records: GstMtrRecord[] = [];

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const orderId = get(row, 'order id');
    const transactionTypeRaw = get(row, 'transaction type');
    if (!orderId && !transactionTypeRaw) continue;

    const transactionType = normalizeTxnType(transactionTypeRaw);
    const invoiceNumber = get(row, 'invoice number');
    const invoiceDate = get(row, 'invoice date');
    const orderDate = get(row, 'order date');
    const shipmentDate = get(row, 'shipment date');
    const shipmentId = get(row, 'shipment id');
    const shipmentItemId = get(row, 'shipment item id');
    const creditNoteNo = get(row, 'credit note no');
    const creditNoteDate = get(row, 'credit note date');

    const fallbackFileDates = inferMonthFromFileName(fileName);
    const parsedDates = parseDateKeys(
      transactionType === 'Refund' && creditNoteDate
        ? creditNoteDate
        : invoiceDate || orderDate || shipmentDate || creditNoteDate
    );
    const dateKey = parsedDates.dateKey || fallbackFileDates.dateKey;
    const monthKey = parsedDates.monthKey || fallbackFileDates.monthKey;

    const sku = get(row, 'sku');
    const asin = get(row, 'asin');
    const rawDesc = get(row, 'item description') || skuDescMap.get(sku) || '';
    const productLabel = deriveProductLabel(rawDesc, sku, asin, catalogProducts);

    const qtyRaw = Math.abs(toNum(get(row, 'quantity')));
    const signedQty =
      transactionType === 'Refund'
        ? -qtyRaw
        : transactionType === 'Cancel'
          ? 0
          : qtyRaw;

    const rawInvAmt = toNum(get(row, 'invoice amount'));
    const rawTaxExcl = toNum(get(row, 'tax exclusive gross'));
    const rawTotalTax = toNum(get(row, 'total tax amount'));

    const invoiceAmount =
      transactionType === 'Refund'
        ? -Math.abs(rawInvAmt)
        : transactionType === 'Cancel'
          ? 0
          : rawInvAmt;
    const taxExclusiveGross =
      transactionType === 'Refund'
        ? -Math.abs(rawTaxExcl)
        : transactionType === 'Cancel'
          ? 0
          : rawTaxExcl;
    const totalTaxAmount =
      transactionType === 'Refund'
        ? -Math.abs(rawTotalTax)
        : transactionType === 'Cancel'
          ? 0
          : rawTotalTax;

    const shipToState = toTitleCase(get(row, 'ship to state', 'bill to state')) || 'Unknown';
    const shipToCity = toTitleCase(get(row, 'ship to city', 'bill to city')) || 'Unknown';
    const shipToPostalCode = get(row, 'ship to postal code', 'bill to postalcode', 'bill to postal code');

    const buyerName = get(row, 'buyer name');
    const customerBillToGstid = get(row, 'customer bill to gstid');
    const customerShipToGstid = get(row, 'customer ship to gstid');

    const rowSegment: GstCustomerSegment =
      forcedSegment ||
      (buyerName || customerBillToGstid || customerShipToGstid ? 'B2B' : detectedSegment);

    const compositeId = [
      rowSegment,
      transactionType,
      orderId,
      shipmentId,
      shipmentItemId || sku || String(i),
      invoiceNumber,
      creditNoteNo
    ]
      .join('|')
      .toLowerCase();

    records.push({
      id: compositeId,
      segment: rowSegment,
      sellerGstin: get(row, 'seller gstin'),
      invoiceNumber,
      invoiceDate,
      orderDate,
      shipmentDate,
      dateKey,
      monthKey,
      transactionType,
      orderId,
      shipmentId,
      shipmentItemId,
      quantity: signedQty,
      itemDescription: rawDesc,
      productLabel,
      asin,
      hsnSac: get(row, 'hsn/sac'),
      sku,
      shipToCity,
      shipToState,
      shipToPostalCode,
      invoiceAmount,
      taxExclusiveGross,
      totalTaxAmount,
      cgstTax: toNum(get(row, 'cgst tax')),
      sgstTax: toNum(get(row, 'sgst tax')),
      igstTax: toNum(get(row, 'igst tax')),
      utgstTax: toNum(get(row, 'utgst tax')),
      warehouseId: get(row, 'warehouse id'),
      fulfillmentChannel: get(row, 'fulfillment channel') || 'Unknown',
      paymentMethodCode: get(row, 'payment method code'),
      billToCity: toTitleCase(get(row, 'bill to city')),
      billToState: toTitleCase(get(row, 'bill to state')),
      billToPostalCode: get(row, 'bill to postalcode', 'bill to postal code'),
      customerBillToGstid,
      customerShipToGstid,
      buyerName,
      creditNoteNo,
      creditNoteDate,
      sourceFileName: fileName
    });
  }

  return {
    segment: detectedSegment,
    records,
    fileName
  };
}
