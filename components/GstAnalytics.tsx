import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import * as XLSX from 'xlsx';
import { GstCustomerSegment, GstMtrRecord, Order, Product } from '../types';
import { parseAmazonMtrCsv, toTitleCase } from '../services/gstCsvParser';

interface GstImportResult {
  added: number;
  updated: number;
  skipped: number;
  total: number;
  storedInDb: boolean;
}

interface GstAnalyticsProps {
  records: GstMtrRecord[];
  onImportRecords: (incoming: GstMtrRecord[]) => Promise<GstImportResult>;
  onClearRecords: () => Promise<number>;
  onDeleteMonthRecords: (yearMonth: string, segment?: GstCustomerSegment) => Promise<number>;
  onConnectCloud?: () => Promise<boolean>;
  products: Product[];
  orders: Order[];
  isCloudConnected?: boolean;
  isCloudSyncing?: boolean;
}

const MONTH_OPTIONS = [
  { value: '01', label: 'January', short: 'Jan' },
  { value: '02', label: 'February', short: 'Feb' },
  { value: '03', label: 'March', short: 'Mar' },
  { value: '04', label: 'April', short: 'Apr' },
  { value: '05', label: 'May', short: 'May' },
  { value: '06', label: 'June', short: 'Jun' },
  { value: '07', label: 'July', short: 'Jul' },
  { value: '08', label: 'August', short: 'Aug' },
  { value: '09', label: 'September', short: 'Sep' },
  { value: '10', label: 'October', short: 'Oct' },
  { value: '11', label: 'November', short: 'Nov' },
  { value: '12', label: 'December', short: 'Dec' }
];

type SegmentFilter = 'ALL' | 'B2B' | 'B2C';
type SubTab = 'overview' | 'product_state' | 'customers' | 'ledger';
type TimelineGranularity = 'daily' | 'weekly' | 'monthly';
type TimelineChartMode = 'products' | 'revenue' | 'segments';
type ScopeMode = 'net' | 'shipments';

const PRODUCT_COLORS = [
  '#2563eb',
  '#0d9488',
  '#d97706',
  '#7c3aed',
  '#e11d48',
  '#059669',
  '#475569'
];

function formatInr(amount: number): string {
  const abs = Math.abs(amount);
  const formatted = abs.toLocaleString('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2
  });
  return amount < 0 ? `-₹${formatted}` : `₹${formatted}`;
}

function getWeekStart(dateStr: string): string {
  if (!dateStr) return 'Unknown';
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return dateStr;
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  const day = d.getUTCDay();
  const diff = (day === 0 ? -6 : 1) - day; // Monday start
  d.setUTCDate(d.getUTCDate() + diff);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

function formatShortDate(dateKey: string): string {
  if (!dateKey || dateKey.length < 7) return dateKey || '—';
  if (dateKey.length === 7) {
    const [y, m] = dateKey.split('-');
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${months[Number(m) - 1] || m} ${y}`;
  }
  const [y, m, d] = dateKey.split('-');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d} ${months[Number(m) - 1] || m} '${y.slice(-2)}`;
}

function convertOrdersToGstRecords(orders: Order[], products: Product[]): GstMtrRecord[] {
  const rows: GstMtrRecord[] = [];
  for (const order of orders) {
    if (order.status === 'Cancelled') continue;
    const isB2B = Boolean(order.customerGstin && order.customerGstin.trim().length > 0);
    const segment: GstCustomerSegment = isB2B ? 'B2B' : 'B2C';
    const dateKey = (order.date || '').slice(0, 10);
    const monthKey = dateKey.slice(0, 7);
    const state = toTitleCase(order.customerState || '') || 'Unknown';
    const city = toTitleCase(order.customerAddress || '') || order.customerPhone || 'Direct';

    for (const item of order.items) {
      const catalog = products.find(p => p.id === item.productId);
      const label = catalog?.watts ? `${item.name} (${catalog.watts})` : item.name;
      const taxable = item.unitPrice * item.quantity;
      const tax = item.taxAmount || 0;
      const proportionalRatio = order.subtotal > 0 ? taxable / order.subtotal : 1 / Math.max(1, order.items.length);

      rows.push({
        id: `inapp|${order.id}|${item.id}`,
        segment,
        sellerGstin: 'IN-APP',
        invoiceNumber: order.serialNumber || order.id,
        invoiceDate: order.date,
        orderDate: order.date,
        shipmentDate: order.date,
        dateKey,
        monthKey,
        transactionType: 'Shipment',
        orderId: order.serialNumber || order.id,
        shipmentId: order.id,
        shipmentItemId: item.id,
        quantity: item.quantity,
        itemDescription: item.name,
        productLabel: label,
        asin: '',
        hsnSac: item.hsnCode || catalog?.hsnCode || '',
        sku: item.productId,
        shipToCity: city,
        shipToState: state,
        shipToPostalCode: order.customerPhone || 'Direct',
        invoiceAmount: taxable + tax,
        taxExclusiveGross: taxable,
        totalTaxAmount: tax,
        cgstTax: (order.cgst || 0) * proportionalRatio,
        sgstTax: (order.sgst || 0) * proportionalRatio,
        igstTax: (order.igst || 0) * proportionalRatio,
        utgstTax: 0,
        warehouseId: order.natureOfSale === 'Online' ? (order.platform || 'Online') : 'In-house',
        fulfillmentChannel: order.natureOfSale === 'Online' ? (order.platform || 'Online') : 'In-house',
        paymentMethodCode: 'Direct',
        billToCity: city,
        billToState: state,
        billToPostalCode: order.customerPhone || '',
        customerBillToGstid: order.customerGstin || '',
        customerShipToGstid: order.customerGstin || '',
        buyerName: order.customerName || 'Walk-in Customer',
        sourceFileName: 'In-App Bills'
      });
    }
  }
  return rows;
}

const GstAnalytics: React.FC<GstAnalyticsProps> = ({
  records,
  onImportRecords,
  onClearRecords,
  onDeleteMonthRecords,
  onConnectCloud,
  products,
  orders,
  isCloudConnected = false,
  isCloudSyncing = false
}) => {
  const autoFileRef = useRef<HTMLInputElement>(null);
  const b2bFileRef = useRef<HTMLInputElement>(null);
  const b2cFileRef = useRef<HTMLInputElement>(null);

  const [segmentFilter, setSegmentFilter] = useState<SegmentFilter>('ALL');
  const [subTab, setSubTab] = useState<SubTab>('overview');
  const [selectedYear, setSelectedYear] = useState<string>(() => localStorage.getItem('tevolta_gst_filter_year') || 'ALL');
  const [selectedMonth, setSelectedMonth] = useState<string>(() => localStorage.getItem('tevolta_gst_filter_month') || 'ALL');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [selectedState, setSelectedState] = useState<string>('ALL');
  const [selectedSku, setSelectedSku] = useState<string>('ALL');
  const [selectedChannel, setSelectedChannel] = useState<string>('ALL');
  const [scopeMode, setScopeMode] = useState<ScopeMode>('net');
  const [includeInAppOrders, setIncludeInAppOrders] = useState<boolean>(false);

  const [timelineGranularity, setTimelineGranularity] = useState<TimelineGranularity>('daily');
  const [timelineMode, setTimelineMode] = useState<TimelineChartMode>('products');
  const [repeatOnlyB2B, setRepeatOnlyB2B] = useState<boolean>(false);
  const [repeatOnlyB2C, setRepeatOnlyB2C] = useState<boolean>(false);
  const [selectedCustomerKey, setSelectedCustomerKey] = useState<string | null>(null);
  const [ledgerSearch, setLedgerSearch] = useState<string>('');
  const [ledgerPage, setLedgerPage] = useState<number>(1);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [confirmClear, setConfirmClear] = useState<boolean>(false);
  const [confirmDeleteMonth, setConfirmDeleteMonth] = useState<string | null>(null);
  const [isDbBusy, setIsDbBusy] = useState<boolean>(false);
  const [bannerMessage, setBannerMessage] = useState<{ text: string; tone: 'success' | 'error' | 'info' } | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem('tevolta_gst_filter_year', selectedYear);
      localStorage.setItem('tevolta_gst_filter_month', selectedMonth);
    } catch {
      // Ignore storage failures
    }
  }, [selectedYear, selectedMonth]);

  // Uploaded CSV counts per YYYY-MM (used for month-wise deletion)
  const csvPeriodsMap = useMemo(() => {
    const map = new Map<string, { total: number; b2b: number; b2c: number }>();
    for (const r of records) {
      const ym = r.monthKey || (r.dateKey ? r.dateKey.slice(0, 7) : '');
      if (!ym || !/^\d{4}-\d{2}$/.test(ym)) continue;
      const entry = map.get(ym) || { total: 0, b2b: 0, b2c: 0 };
      entry.total++;
      if (r.segment === 'B2B') entry.b2b++;
      else entry.b2c++;
      map.set(ym, entry);
    }
    return map;
  }, [records]);

  // Combine uploaded CSV records with optional in-app bills
  const combinedRecords = useMemo(() => {
    if (!includeInAppOrders) return records;
    const inApp = convertOrdersToGstRecords(orders, products);
    return [...records, ...inApp];
  }, [records, orders, products, includeInAppOrders]);

  // Filter options derived from full dataset
  const filterOptions = useMemo(() => {
    const yearCounts = new Map<string, number>();
    const monthCounts = new Map<string, { total: number; b2b: number; b2c: number }>();
    const periodMap = new Map<string, { ym: string; year: string; month: string; label: string; total: number; b2b: number; b2c: number }>();
    const stateSet = new Set<string>();
    const skuMap = new Map<string, string>();
    const channelSet = new Set<string>();

    for (const r of combinedRecords) {
      const ym = r.monthKey || (r.dateKey ? r.dateKey.slice(0, 7) : '');
      if (ym && /^\d{4}-\d{2}$/.test(ym)) {
        const y = ym.slice(0, 4);
        const m = ym.slice(5, 7);
        yearCounts.set(y, (yearCounts.get(y) || 0) + 1);

        if (selectedYear === 'ALL' || y === selectedYear) {
          const mc = monthCounts.get(m) || { total: 0, b2b: 0, b2c: 0 };
          mc.total++;
          if (r.segment === 'B2B') mc.b2b++;
          else mc.b2c++;
          monthCounts.set(m, mc);
        }

        const p = periodMap.get(ym) || {
          ym,
          year: y,
          month: m,
          label: formatShortDate(ym),
          total: 0,
          b2b: 0,
          b2c: 0
        };
        p.total++;
        if (r.segment === 'B2B') p.b2b++;
        else p.b2c++;
        periodMap.set(ym, p);
      }

      if (r.shipToState && r.shipToState !== 'Unknown') stateSet.add(r.shipToState);
      if (r.sku || r.productLabel) {
        const key = r.sku || r.productLabel;
        if (!skuMap.has(key)) skuMap.set(key, r.productLabel);
      }
      if (r.fulfillmentChannel) channelSet.add(r.fulfillmentChannel);
    }

    const years = Array.from(yearCounts.keys()).sort().reverse();
    const loadedPeriods = Array.from(periodMap.values()).sort((a, b) => b.ym.localeCompare(a.ym));

    return {
      years,
      yearCounts,
      monthCounts,
      loadedPeriods,
      states: Array.from(stateSet).sort(),
      products: Array.from(skuMap.entries())
        .map(([sku, label]) => ({ sku, label }))
        .sort((a, b) => a.label.localeCompare(b.label)),
      channels: Array.from(channelSet).sort()
    };
  }, [combinedRecords, selectedYear]);

  // If saved year no longer exists in loaded records (e.g., dataset was cleared), reset year filter cleanly
  useEffect(() => {
    if (selectedYear !== 'ALL' && filterOptions.years.length > 0 && !filterOptions.years.includes(selectedYear)) {
      setSelectedYear('ALL');
      setSelectedMonth('ALL');
    }
  }, [selectedYear, filterOptions.years]);

  // Filtered records
  const filteredRecords = useMemo(() => {
    return combinedRecords.filter(r => {
      if (segmentFilter !== 'ALL' && r.segment !== segmentFilter) return false;
      if (scopeMode === 'shipments' && r.transactionType !== 'Shipment') return false;
      const ym = r.monthKey || (r.dateKey ? r.dateKey.slice(0, 7) : '');
      const rYear = ym.slice(0, 4);
      const rMonth = ym.slice(5, 7);
      if (selectedYear !== 'ALL' && rYear !== selectedYear) return false;
      if (selectedMonth !== 'ALL' && rMonth !== selectedMonth) return false;
      if (dateFrom && r.dateKey && r.dateKey < dateFrom) return false;
      if (dateTo && r.dateKey && r.dateKey > dateTo) return false;
      if (selectedState !== 'ALL' && r.shipToState !== selectedState) return false;
      if (selectedSku !== 'ALL' && (r.sku || r.productLabel) !== selectedSku) return false;
      if (selectedChannel !== 'ALL' && r.fulfillmentChannel !== selectedChannel) return false;
      return true;
    });
  }, [
    combinedRecords,
    segmentFilter,
    scopeMode,
    selectedYear,
    selectedMonth,
    dateFrom,
    dateTo,
    selectedState,
    selectedSku,
    selectedChannel
  ]);

  // Segment counts (ignoring segmentFilter so user sees counts on toggle buttons)
  const segmentCounts = useMemo(() => {
    let b2b = 0;
    let b2c = 0;
    for (const r of combinedRecords) {
      if (r.segment === 'B2B') b2b++;
      else b2c++;
    }
    return { total: combinedRecords.length, b2b, b2c };
  }, [combinedRecords]);

  // Customer Analytics (computed separately for Business B2B and Regular B2C)
  // Repeat status is evaluated across ALL uploaded months & years (combinedRecords),
  // counting distinct shipped purchase orders (excluding Refunds and Cancellations).
  const customerAnalytics = useMemo(() => {
    interface AggregatedCustomer {
      key: string;
      segment: GstCustomerSegment;
      displayName: string;
      gstin: string;
      city: string;
      state: string;
      postalCode: string;
      purchaseOrderIds: Set<string>;
      activeMonths: Set<string>;
      netUnits: number;
      shippedUnits: number;
      refundedUnits: number;
      totalSpend: number;
      taxableSpend: number;
      lastDate: string;
      productCounts: Map<string, number>;
      rows: GstMtrRecord[];
      sourceTag: string;
    }

    const getCustomerDescriptor = (r: GstMtrRecord) => {
      if (r.segment === 'B2B') {
        const gstin = (r.customerBillToGstid || r.customerShipToGstid || '').trim().toUpperCase();
        const buyer = toTitleCase(r.buyerName || '') || (gstin ? `Business (${gstin})` : 'Unregistered Business');
        const key = `B2B|${gstin || `NAME:${buyer.toUpperCase()}`}`;
        return {
          key,
          segment: 'B2B' as GstCustomerSegment,
          displayName: buyer,
          gstin: gstin || '—',
          city: r.billToCity || r.shipToCity || '—',
          state: r.billToState || r.shipToState || '—',
          postalCode: r.billToPostalCode || r.shipToPostalCode || '',
          sourceTag: r.sourceFileName === 'In-App Bills' ? 'Direct Bill' : 'GSTIN Buyer'
        };
      }
      const isInApp = r.sourceFileName === 'In-App Bills';
      const pin = (r.shipToPostalCode || '').trim();
      const city = r.shipToCity || 'Unknown';
      const state = r.shipToState || 'Unknown';
      const key = isInApp
        ? `B2C|DIRECT:${(r.buyerName || 'Customer').trim().toUpperCase()}|${pin}`
        : `B2C|PIN:${pin || 'NOPIN'}|${city.trim().toUpperCase()}|${state.trim().toUpperCase()}`;
      const displayName = isInApp
        ? (r.buyerName || 'Walk-in Customer')
        : `${city}${pin ? ` (${pin})` : ''}`;
      return {
        key,
        segment: 'B2C' as GstCustomerSegment,
        displayName,
        gstin: isInApp && pin ? pin : 'Masked by Amazon',
        city,
        state,
        postalCode: pin,
        sourceTag: isInApp ? 'Direct Bill' : 'Pin Cluster'
      };
    };

    const accumulateRecord = (map: Map<string, AggregatedCustomer>, r: GstMtrRecord) => {
      if (r.transactionType === 'Cancel') return;
      const desc = getCustomerDescriptor(r);
      const existing = map.get(desc.key) || {
        ...desc,
        purchaseOrderIds: new Set<string>(),
        activeMonths: new Set<string>(),
        netUnits: 0,
        shippedUnits: 0,
        refundedUnits: 0,
        totalSpend: 0,
        taxableSpend: 0,
        lastDate: '',
        productCounts: new Map<string, number>(),
        rows: []
      };

      const isPurchase =
        (r.transactionType === 'Shipment' || r.transactionType === 'FreeReplacement') && r.quantity > 0;
      if (isPurchase) {
        const orderToken = (r.orderId || '').trim() || `${r.dateKey}|${r.invoiceNumber || r.id}`;
        existing.purchaseOrderIds.add(orderToken);
        const ym = r.monthKey || (r.dateKey ? r.dateKey.slice(0, 7) : '');
        if (ym && /^\d{4}-\d{2}$/.test(ym)) {
          existing.activeMonths.add(ym);
        }
      }

      existing.netUnits += r.quantity;
      if (r.transactionType === 'Shipment') existing.shippedUnits += r.quantity;
      if (r.transactionType === 'Refund') existing.refundedUnits += Math.abs(r.quantity);
      existing.totalSpend += r.invoiceAmount;
      existing.taxableSpend += r.taxExclusiveGross;
      if (r.dateKey && (!existing.lastDate || r.dateKey > existing.lastDate)) {
        existing.lastDate = r.dateKey;
      }
      existing.productCounts.set(
        r.productLabel,
        (existing.productCounts.get(r.productLabel) || 0) + r.quantity
      );
      existing.rows.push(r);
      map.set(desc.key, existing);
    };

    // 1. All-time customer map across ALL uploaded months and years
    const allTimeB2bMap = new Map<string, AggregatedCustomer>();
    const allTimeB2cMap = new Map<string, AggregatedCustomer>();
    for (const r of combinedRecords) {
      if (r.segment === 'B2B') accumulateRecord(allTimeB2bMap, r);
      else accumulateRecord(allTimeB2cMap, r);
    }

    // 2. Period-filtered customer map (respects Month / Year / State / Product / Segment filters)
    const periodB2bMap = new Map<string, AggregatedCustomer>();
    const periodB2cMap = new Map<string, AggregatedCustomer>();
    for (const r of filteredRecords) {
      if (r.segment === 'B2B') accumulateRecord(periodB2bMap, r);
      else accumulateRecord(periodB2cMap, r);
    }

    const finalize = (
      periodMap: Map<string, AggregatedCustomer>,
      allTimeMap: Map<string, AggregatedCustomer>
    ) =>
      Array.from(periodMap.values())
        .map(c => {
          const allTime = allTimeMap.get(c.key) || c;
          const periodOrderCount = c.purchaseOrderIds.size;
          const allTimeOrderCount = allTime.purchaseOrderIds.size;
          const activeMonths = Array.from(allTime.activeMonths).sort();
          const allTimeRows = [...allTime.rows].sort((a, b) => b.dateKey.localeCompare(a.dateKey));
          const periodRows = [...c.rows].sort((a, b) => b.dateKey.localeCompare(a.dateKey));

          let topProduct = '—';
          let maxUnits = -Infinity;
          c.productCounts.forEach((qty, name) => {
            if (qty > maxUnits) {
              maxUnits = qty;
              topProduct = name;
            }
          });

          return {
            ...c,
            rows: periodRows,
            allTimeRows,
            orderCount: periodOrderCount,
            allTimeOrderCount,
            allTimeNetUnits: allTime.netUnits,
            allTimeTotalSpend: allTime.totalSpend,
            allTimeLastDate: allTime.lastDate || c.lastDate,
            activeMonths,
            isRepeat: allTimeOrderCount >= 2,
            topProduct,
            distinctProducts: c.productCounts.size
          };
        })
        .sort(
          (a, b) =>
            b.allTimeOrderCount - a.allTimeOrderCount ||
            b.orderCount - a.orderCount ||
            b.allTimeTotalSpend - a.allTimeTotalSpend
        );

    const b2bList = finalize(periodB2bMap, allTimeB2bMap);
    const b2cList = finalize(periodB2cMap, allTimeB2cMap);

    let allTimeB2bRepeatTotal = 0;
    allTimeB2bMap.forEach(c => {
      if (c.purchaseOrderIds.size >= 2) allTimeB2bRepeatTotal++;
    });
    let allTimeB2cRepeatTotal = 0;
    allTimeB2cMap.forEach(c => {
      if (c.purchaseOrderIds.size >= 2) allTimeB2cRepeatTotal++;
    });

    return {
      b2bList,
      b2cList,
      b2bRepeatCount: b2bList.filter(c => c.isRepeat).length,
      b2cRepeatCount: b2cList.filter(c => c.isRepeat).length,
      allTimeB2bRepeatTotal,
      allTimeB2cRepeatTotal
    };
  }, [combinedRecords, filteredRecords]);

  // Core KPIs, Product ranking, State summary, Matrix, and Timeline
  const analytics = useMemo(() => {
    let netRevenue = 0;
    let taxableValue = 0;
    let totalGst = 0;
    let cgstTotal = 0;
    let sgstTotal = 0;
    let igstTotal = 0;
    let netUnits = 0;
    let shippedUnits = 0;
    let refundedUnits = 0;
    let cancelledCount = 0;
    const uniqueOrders = new Set<string>();

    const productMap = new Map<
      string,
      {
        sku: string;
        label: string;
        netQty: number;
        shippedQty: number;
        refundedQty: number;
        cancelledCount: number;
        revenue: number;
        taxable: number;
        gst: number;
        b2bQty: number;
        b2cQty: number;
        orders: Set<string>;
      }
    >();

    const stateMap = new Map<
      string,
      {
        state: string;
        netQty: number;
        b2bQty: number;
        b2cQty: number;
        revenue: number;
        taxable: number;
        gst: number;
        igst: number;
        cgstSgst: number;
        orders: Set<string>;
      }
    >();

    const matrixMap = new Map<string, Map<string, { qty: number; revenue: number }>>();

    for (const r of filteredRecords) {
      if (r.orderId) uniqueOrders.add(r.orderId);

      const prodKey = r.sku || r.productLabel;
      const prodEntry = productMap.get(prodKey) || {
        sku: r.sku || '—',
        label: r.productLabel,
        netQty: 0,
        shippedQty: 0,
        refundedQty: 0,
        cancelledCount: 0,
        revenue: 0,
        taxable: 0,
        gst: 0,
        b2bQty: 0,
        b2cQty: 0,
        orders: new Set<string>()
      };

      if (r.transactionType === 'Cancel') {
        cancelledCount++;
        prodEntry.cancelledCount++;
        productMap.set(prodKey, prodEntry);
        continue;
      }

      netRevenue += r.invoiceAmount;
      taxableValue += r.taxExclusiveGross;
      totalGst += r.totalTaxAmount;
      cgstTotal += r.cgstTax;
      sgstTotal += r.sgstTax;
      igstTotal += r.igstTax;
      netUnits += r.quantity;

      if (r.transactionType === 'Shipment' || r.transactionType === 'FreeReplacement') {
        shippedUnits += r.quantity;
        prodEntry.shippedQty += r.quantity;
      } else if (r.transactionType === 'Refund') {
        refundedUnits += Math.abs(r.quantity);
        prodEntry.refundedQty += Math.abs(r.quantity);
      }

      prodEntry.netQty += r.quantity;
      prodEntry.revenue += r.invoiceAmount;
      prodEntry.taxable += r.taxExclusiveGross;
      prodEntry.gst += r.totalTaxAmount;
      if (r.segment === 'B2B') prodEntry.b2bQty += r.quantity;
      else prodEntry.b2cQty += r.quantity;
      if (r.orderId) prodEntry.orders.add(r.orderId);
      productMap.set(prodKey, prodEntry);

      const st = r.shipToState || 'Unknown';
      const stEntry = stateMap.get(st) || {
        state: st,
        netQty: 0,
        b2bQty: 0,
        b2cQty: 0,
        revenue: 0,
        taxable: 0,
        gst: 0,
        igst: 0,
        cgstSgst: 0,
        orders: new Set<string>()
      };
      stEntry.netQty += r.quantity;
      if (r.segment === 'B2B') stEntry.b2bQty += r.quantity;
      else stEntry.b2cQty += r.quantity;
      stEntry.revenue += r.invoiceAmount;
      stEntry.taxable += r.taxExclusiveGross;
      stEntry.gst += r.totalTaxAmount;
      stEntry.igst += r.igstTax;
      stEntry.cgstSgst += r.cgstTax + r.sgstTax + r.utgstTax;
      if (r.orderId) stEntry.orders.add(r.orderId);
      stateMap.set(st, stEntry);

      if (!matrixMap.has(st)) matrixMap.set(st, new Map());
      const stProd = matrixMap.get(st)!;
      const cell = stProd.get(prodKey) || { qty: 0, revenue: 0 };
      cell.qty += r.quantity;
      cell.revenue += r.invoiceAmount;
      stProd.set(prodKey, cell);
    }

    const productRanking = Array.from(productMap.entries())
      .map(([key, p]) => ({
        key,
        ...p,
        orderCount: p.orders.size,
        sharePct: netRevenue > 0 ? (p.revenue / netRevenue) * 100 : 0
      }))
      .sort((a, b) => b.netQty - a.netQty || b.revenue - a.revenue);

    const stateRanking = Array.from(stateMap.values())
      .map(s => ({
        ...s,
        orderCount: s.orders.size,
        sharePct: netRevenue > 0 ? (s.revenue / netRevenue) * 100 : 0
      }))
      .sort((a, b) => b.revenue - a.revenue || b.netQty - a.netQty);

    // Top 5 products for stacked timeline series
    const topTimelineProducts = productRanking.slice(0, 5).map(p => ({
      key: p.key,
      label: p.label
    }));

    const bucketMap = new Map<string, Record<string, any>>();
    for (const r of filteredRecords) {
      if (r.transactionType === 'Cancel' || !r.dateKey) continue;
      let bucket = r.dateKey;
      if (timelineGranularity === 'weekly') bucket = getWeekStart(r.dateKey);
      else if (timelineGranularity === 'monthly') bucket = r.monthKey || r.dateKey.slice(0, 7);

      if (!bucketMap.has(bucket)) {
        const init: Record<string, any> = {
          bucket,
          label: formatShortDate(bucket),
          revenue: 0,
          netUnits: 0,
          b2bUnits: 0,
          b2cUnits: 0,
          Other: 0
        };
        topTimelineProducts.forEach(tp => {
          init[tp.label] = 0;
        });
        bucketMap.set(bucket, init);
      }

      const row = bucketMap.get(bucket)!;
      row.revenue = Math.round((row.revenue + r.invoiceAmount) * 100) / 100;
      row.netUnits += r.quantity;
      if (r.segment === 'B2B') row.b2bUnits += r.quantity;
      else row.b2cUnits += r.quantity;

      const prodKey = r.sku || r.productLabel;
      const matchedTop = topTimelineProducts.find(tp => tp.key === prodKey);
      if (matchedTop) {
        row[matchedTop.label] = (row[matchedTop.label] || 0) + r.quantity;
      } else {
        row.Other = (row.Other || 0) + r.quantity;
      }
    }

    const timelineData = Array.from(bucketMap.values()).sort((a, b) =>
      String(a.bucket).localeCompare(String(b.bucket))
    );

    return {
      netRevenue,
      taxableValue,
      totalGst,
      cgstTotal,
      sgstTotal,
      igstTotal,
      netUnits,
      shippedUnits,
      refundedUnits,
      cancelledCount,
      orderCount: uniqueOrders.size,
      productRanking,
      stateRanking,
      matrixMap,
      topTimelineProducts,
      timelineData
    };
  }, [filteredRecords, timelineGranularity]);

  const totalCustomersInView = useMemo(() => {
    if (segmentFilter === 'B2B') return customerAnalytics.b2bList.length;
    if (segmentFilter === 'B2C') return customerAnalytics.b2cList.length;
    return customerAnalytics.b2bList.length + customerAnalytics.b2cList.length;
  }, [segmentFilter, customerAnalytics]);

  const totalRepeatInView = useMemo(() => {
    if (segmentFilter === 'B2B') return customerAnalytics.b2bRepeatCount;
    if (segmentFilter === 'B2C') return customerAnalytics.b2cRepeatCount;
    return customerAnalytics.b2bRepeatCount + customerAnalytics.b2cRepeatCount;
  }, [segmentFilter, customerAnalytics]);

  const selectedCustomerDetail = useMemo(() => {
    if (!selectedCustomerKey) return null;
    return (
      customerAnalytics.b2bList.find(c => c.key === selectedCustomerKey) ||
      customerAnalytics.b2cList.find(c => c.key === selectedCustomerKey) ||
      null
    );
  }, [selectedCustomerKey, customerAnalytics]);

  // Ledger search + pagination
  const ledgerRows = useMemo(() => {
    const q = ledgerSearch.trim().toLowerCase();
    const list = q
      ? filteredRecords.filter(r =>
          [
            r.invoiceNumber,
            r.orderId,
            r.productLabel,
            r.sku,
            r.buyerName || '',
            r.customerBillToGstid || '',
            r.shipToCity,
            r.shipToState,
            r.shipToPostalCode
          ]
            .join(' ')
            .toLowerCase()
            .includes(q)
        )
      : filteredRecords;
    return [...list].sort((a, b) => b.dateKey.localeCompare(a.dateKey));
  }, [filteredRecords, ledgerSearch]);

  const pageSize = 25;
  const totalPages = Math.max(1, Math.ceil(ledgerRows.length / pageSize));
  const currentPage = Math.min(ledgerPage, totalPages);
  const pagedLedgerRows = ledgerRows.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const focusImportedPeriod = (importedRows: GstMtrRecord[]) => {
    const yms = Array.from(
      new Set(importedRows.map(r => r.monthKey).filter(m => /^\d{4}-\d{2}$/.test(m)))
    ).sort();
    if (yms.length === 1) {
      setSelectedYear(yms[0].slice(0, 4));
      setSelectedMonth(yms[0].slice(5, 7));
      setLedgerPage(1);
    } else if (yms.length > 1) {
      const years = Array.from(new Set(yms.map(y => y.slice(0, 4))));
      setSelectedYear(years.length === 1 ? years[0] : 'ALL');
      setSelectedMonth('ALL');
      setLedgerPage(1);
    }
  };

  const handleFiles = async (files: FileList | null, forcedSegment?: GstCustomerSegment) => {
    if (!files || files.length === 0) return;
    const processedFiles: string[] = [];
    const errors: string[] = [];
    const allImported: GstMtrRecord[] = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      try {
        const text = await file.text();
        const parsed = parseAmazonMtrCsv(text, file.name, forcedSegment, products);
        allImported.push(...parsed.records);
        processedFiles.push(`${file.name} (${parsed.segment}: ${parsed.records.length} rows)`);
      } catch (err: any) {
        errors.push(`${file.name}: ${err?.message || 'Invalid CSV'}`);
      }
    }

    if (allImported.length === 0) {
      setBannerMessage({
        text: errors.length ? errors.join(' · ') : 'No valid GST rows found in selected file(s).',
        tone: 'error'
      });
      return;
    }

    setIsDbBusy(true);
    setBannerMessage({
      text: isCloudConnected
        ? `Inserting ${allImported.length} GST rows into Firebase Firestore and retrieving updated database records...`
        : `Processing ${allImported.length} GST rows in Offline Mode...`,
      tone: 'info'
    });

    try {
      const res = await onImportRecords(allImported);
      focusImportedPeriod(allImported);

      if (res.storedInDb) {
        const summary = `Inserted ${res.added} new rows${res.updated > 0 ? `, updated ${res.updated}` : ''} into Firestore (${processedFiles.join(', ')}) and retrieved ${res.total.toLocaleString('en-IN')} records from database.`;
        setBannerMessage({
          text: errors.length ? `${summary} File warnings: ${errors.join('; ')}` : summary,
          tone: 'success'
        });
      } else {
        const summary = `Loaded ${processedFiles.join(', ')} into this browser only (Offline Mode). Connect Google Firebase above to insert & retrieve from the centralized database.`;
        setBannerMessage({
          text: errors.length ? `${summary} File warnings: ${errors.join('; ')}` : summary,
          tone: 'info'
        });
      }
    } catch (err: any) {
      setBannerMessage({
        text: `Database insert failed: ${err?.message || 'Unable to save GST records to Firestore.'}`,
        tone: 'error'
      });
    } finally {
      setIsDbBusy(false);
    }
  };

  const handleExportExcel = () => {
    const wb = XLSX.utils.book_new();

    const productSheetData = analytics.productRanking.map((p, idx) => ({
      Rank: idx + 1,
      SKU: p.sku,
      Product: p.label,
      'Net Units': p.netQty,
      Shipped: p.shippedQty,
      Refunded: p.refundedQty,
      Cancelled: p.cancelledCount,
      'B2B Units': p.b2bQty,
      'B2C Units': p.b2cQty,
      'Taxable (INR)': Number(p.taxable.toFixed(2)),
      'GST (INR)': Number(p.gst.toFixed(2)),
      'Revenue (INR)': Number(p.revenue.toFixed(2))
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(productSheetData), 'Product Performance');

    const stateSheetData = analytics.stateRanking.map(s => ({
      State: s.state,
      Orders: s.orderCount,
      'Net Units': s.netQty,
      'B2B Units': s.b2bQty,
      'B2C Units': s.b2cQty,
      'Taxable (INR)': Number(s.taxable.toFixed(2)),
      'IGST (INR)': Number(s.igst.toFixed(2)),
      'CGST+SGST (INR)': Number(s.cgstSgst.toFixed(2)),
      'Total Revenue (INR)': Number(s.revenue.toFixed(2))
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(stateSheetData), 'State Wise Summary');

    const b2bSheetData = customerAnalytics.b2bList.map(c => ({
      'Buyer Name': c.displayName,
      GSTIN: c.gstin,
      City: c.city,
      State: c.state,
      'Period Orders': c.orderCount,
      'All-Time Orders': c.allTimeOrderCount,
      'Active Months': c.activeMonths.join(', '),
      'Repeat Customer (Any Month/Year)': c.isRepeat ? 'Yes' : 'No',
      'Period Net Units': c.netUnits,
      'All-Time Net Units': c.allTimeNetUnits,
      'Period Spend (INR)': Number(c.totalSpend.toFixed(2)),
      'All-Time Spend (INR)': Number(c.allTimeTotalSpend.toFixed(2)),
      'Top Product': c.topProduct,
      'Last Order Date': c.allTimeLastDate
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(b2bSheetData), 'B2B Customers');

    const b2cSheetData = customerAnalytics.b2cList.map(c => ({
      'Location / Customer': c.displayName,
      'Pin Code': c.postalCode || '—',
      City: c.city,
      State: c.state,
      'Period Orders': c.orderCount,
      'All-Time Orders': c.allTimeOrderCount,
      'Active Months': c.activeMonths.join(', '),
      'Repeat Customer (Any Month/Year)': c.isRepeat ? 'Yes' : 'No',
      'Period Net Units': c.netUnits,
      'All-Time Net Units': c.allTimeNetUnits,
      'Period Spend (INR)': Number(c.totalSpend.toFixed(2)),
      'All-Time Spend (INR)': Number(c.allTimeTotalSpend.toFixed(2)),
      'Top Product': c.topProduct,
      'Last Order Date': c.allTimeLastDate
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(b2cSheetData), 'B2C Customers');

    const periodTag = `${selectedYear === 'ALL' ? 'all_years' : selectedYear}_${selectedMonth === 'ALL' ? 'all_months' : selectedMonth}`;
    XLSX.writeFile(wb, `tevolta_gst_analytics_${periodTag}_${segmentFilter.toLowerCase()}.xlsx`);
    setBannerMessage({ text: 'Exported multi-sheet Excel analytics workbook.', tone: 'info' });
  };

  const resetFilters = () => {
    setSelectedYear('ALL');
    setSelectedMonth('ALL');
    setDateFrom('');
    setDateTo('');
    setSelectedState('ALL');
    setSelectedSku('ALL');
    setSelectedChannel('ALL');
    setScopeMode('net');
    setSelectedCustomerKey(null);
    setLedgerPage(1);
  };

  const handleExecuteDeleteMonth = async (ym: string, segment?: GstCustomerSegment) => {
    setIsDbBusy(true);
    try {
      const deletedCount = await onDeleteMonthRecords(ym, segment);
      setConfirmDeleteMonth(null);
      setSelectedCustomerKey(null);
      if (deletedCount > 0) {
        const [y, m] = ym.split('-');
        const remainingInMonth = records.filter(r => {
          const rYm = r.monthKey || (r.dateKey ? r.dateKey.slice(0, 7) : '');
          if (rYm !== ym) return false;
          return segment ? r.segment !== segment : false;
        });
        if (remainingInMonth.length === 0 && selectedYear === y && selectedMonth === m) {
          setSelectedMonth('ALL');
        }
        setBannerMessage({
          text: `Deleted ${deletedCount} ${segment ? `${segment} ` : ''}records for ${formatShortDate(ym)}${isCloudConnected ? ' from Firestore database' : ''}.`,
          tone: 'info'
        });
      }
    } catch (err: any) {
      setBannerMessage({
        text: `Failed deleting ${formatShortDate(ym)}: ${err?.message || 'Database error'}`,
        tone: 'error'
      });
    } finally {
      setIsDbBusy(false);
    }
  };

  const selectedPeriodYm = useMemo(() => {
    if (selectedMonth === 'ALL') return null;
    if (selectedYear !== 'ALL') return `${selectedYear}-${selectedMonth}`;
    const matches = Array.from(csvPeriodsMap.keys()).filter(ym => ym.endsWith(`-${selectedMonth}`));
    return matches.length === 1 ? matches[0] : null;
  }, [selectedYear, selectedMonth, csvPeriodsMap]);
  const selectedPeriodCsvCounts = selectedPeriodYm ? csvPeriodsMap.get(selectedPeriodYm) : undefined;
  const pendingDeleteCounts = confirmDeleteMonth ? csvPeriodsMap.get(confirmDeleteMonth) : undefined;

  const topState = analytics.stateRanking[0];
  const topProduct = analytics.productRanking[0];
  const busy = isDbBusy || isCloudSyncing;

  return (
    <div className="space-y-6 pb-12">
      {/* Hidden File Inputs */}
      <input
        ref={autoFileRef}
        type="file"
        accept=".csv,text/csv"
        multiple
        className="hidden"
        onChange={e => {
          void handleFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={b2bFileRef}
        type="file"
        accept=".csv,text/csv"
        multiple
        className="hidden"
        onChange={e => {
          void handleFiles(e.target.files, 'B2B');
          e.target.value = '';
        }}
      />
      <input
        ref={b2cFileRef}
        type="file"
        accept=".csv,text/csv"
        multiple
        className="hidden"
        onChange={e => {
          void handleFiles(e.target.files, 'B2C');
          e.target.value = '';
        }}
      />

      {/* Top Header & CSV Ingestion Bar */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div>
            <h2 className="text-2xl font-black tracking-tight text-slate-900">
              GST B2B &amp; B2C Sales Intelligence
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Upload Amazon MTR B2B and B2C CSV files to insert into the database and retrieve state-wise, timeline, and repeat customer insights.
            </p>
            <p className="text-[11px] font-semibold text-slate-500 mt-1.5 tabular-nums">
              {busy
                ? 'Syncing GST records with Firebase Firestore database...'
                : isCloudConnected
                  ? `Connected to Firebase Firestore · ${records.length.toLocaleString('en-IN')} rows across ${filterOptions.loadedPeriods.length} ${filterOptions.loadedPeriods.length === 1 ? 'month' : 'months'}`
                  : `Offline Browser Mode · ${records.length.toLocaleString('en-IN')} rows in this browser only (not connected to central DB)`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => b2bFileRef.current?.click()}
              className="whitespace-nowrap px-4 py-2.5 bg-slate-900 text-white text-xs font-bold rounded-xl hover:bg-slate-800 disabled:opacity-50 transition-colors"
            >
              + Load B2B CSV
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => b2cFileRef.current?.click()}
              className="whitespace-nowrap px-4 py-2.5 bg-blue-600 text-white text-xs font-bold rounded-xl hover:bg-blue-700 disabled:opacity-50 transition-colors"
            >
              + Load B2C CSV
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => autoFileRef.current?.click()}
              className="whitespace-nowrap px-4 py-2.5 bg-slate-100 text-slate-800 border border-slate-200 text-xs font-bold rounded-xl hover:bg-slate-200 disabled:opacity-50 transition-colors"
            >
              + Load Monthly CSV(s)
            </button>
            {!isCloudConnected && onConnectCloud && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void onConnectCloud()}
                className="whitespace-nowrap px-4 py-2.5 bg-amber-500 text-white text-xs font-bold rounded-xl hover:bg-amber-600 disabled:opacity-50 transition-colors"
              >
                Connect Firebase DB
              </button>
            )}
            {combinedRecords.length > 0 && (
              <button
                type="button"
                onClick={handleExportExcel}
                className="whitespace-nowrap px-4 py-2.5 bg-emerald-600 text-white text-xs font-bold rounded-xl hover:bg-emerald-700 transition-colors"
              >
                Export Excel
              </button>
            )}
            {selectedPeriodYm && selectedPeriodCsvCounts && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setConfirmClear(false);
                  setConfirmDeleteMonth(selectedPeriodYm);
                }}
                className="whitespace-nowrap px-3.5 py-2.5 text-xs font-bold text-red-600 bg-red-50 hover:bg-red-100 border border-red-200 rounded-xl disabled:opacity-50 transition-colors"
              >
                Delete {formatShortDate(selectedPeriodYm)}
              </button>
            )}
            {records.length > 0 && !confirmClear && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setConfirmDeleteMonth(null);
                  setConfirmClear(true);
                }}
                className="whitespace-nowrap px-3.5 py-2.5 text-xs font-bold text-slate-500 hover:text-red-600 border border-slate-200 rounded-xl disabled:opacity-50 transition-colors"
              >
                Clear All Months
              </button>
            )}
            {confirmClear && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setIsDbBusy(true);
                    try {
                      await onClearRecords();
                      setConfirmClear(false);
                      setConfirmDeleteMonth(null);
                      setSelectedCustomerKey(null);
                      setSelectedYear('ALL');
                      setSelectedMonth('ALL');
                      setBannerMessage({
                        text: isCloudConnected
                          ? 'Cleared all uploaded GST records from Firestore database.'
                          : 'Cleared all uploaded GST CSV records.',
                        tone: 'info'
                      });
                    } catch (err: any) {
                      setBannerMessage({
                        text: `Failed clearing GST records: ${err?.message || 'Database error'}`,
                        tone: 'error'
                      });
                    } finally {
                      setIsDbBusy(false);
                    }
                  }}
                  className="whitespace-nowrap px-3.5 py-2 bg-red-600 text-white text-xs font-bold rounded-xl hover:bg-red-700 disabled:opacity-50"
                >
                  Confirm Clear All
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmClear(false)}
                  className="whitespace-nowrap px-3 py-2 bg-slate-100 text-slate-600 text-xs font-bold rounded-xl hover:bg-slate-200"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Drag & Drop Zone + In-App Bills Merge Toggle */}
        <div
          onDragOver={e => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={e => {
            e.preventDefault();
            setIsDragging(false);
            if (!busy) void handleFiles(e.dataTransfer.files);
          }}
          className={`mt-5 rounded-xl border border-dashed px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors ${
            isDragging ? 'border-blue-500 bg-blue-50/70' : 'border-slate-300 bg-slate-50/70'
          }`}
        >
          <div className="flex items-center gap-3 text-xs text-slate-600">
            <button
              type="button"
              disabled={busy}
              onClick={() => autoFileRef.current?.click()}
              className="whitespace-nowrap font-bold text-blue-600 hover:text-blue-700 underline underline-offset-2 disabled:opacity-50"
            >
              Browse any MTR CSV(s)
            </button>
            <span>
              or drop B2B / B2C files here — auto-detects GSTIN &amp; layout, inserts into Firestore, and refreshes analytics.
            </span>
          </div>

          <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer shrink-0">
            <input
              type="checkbox"
              checked={includeInAppOrders}
              onChange={e => setIncludeInAppOrders(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
            />
            <span>Include In-App Bills ({orders.filter(o => o.status !== 'Cancelled').length})</span>
          </label>
        </div>

        {!isCloudConnected && (
          <div className="mt-4 px-4 py-3 rounded-xl border border-amber-200 bg-amber-50 text-amber-900 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <span className="font-black">Not connected to centralized database.</span>{' '}
              Uploads right now stay in this browser only. Sign in with Google Firebase to insert monthly GST data into Firestore and retrieve it anywhere.
            </div>
            {onConnectCloud && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void onConnectCloud()}
                className="whitespace-nowrap px-3.5 py-2 bg-amber-600 text-white font-bold rounded-lg hover:bg-amber-700 disabled:opacity-50 shrink-0"
              >
                Sign In to Central DB
              </button>
            )}
          </div>
        )}

        {bannerMessage && (
          <div
            className={`mt-4 px-4 py-2.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-3 ${
              bannerMessage.tone === 'error'
                ? 'bg-red-50 border-red-200 text-red-700'
                : bannerMessage.tone === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-blue-50 border-blue-200 text-blue-800'
            }`}
          >
            <span>{bannerMessage.text}</span>
            <button
              type="button"
              onClick={() => setBannerMessage(null)}
              className="text-xs font-bold opacity-70 hover:opacity-100"
            >
              ✕
            </button>
          </div>
        )}
      </div>

      {/* Empty State when no records exist */}
      {combinedRecords.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-4">
          <div className="max-w-lg mx-auto space-y-3">
            <h3 className="text-lg font-black text-slate-900">No GST CSV Data Loaded Yet</h3>
            <p className="text-sm text-slate-500">
              Upload your monthly Amazon B2B and B2C Merchant Tax Report (MTR) CSV files. Each uploaded month is saved so you can select any Month and Year anytime.
            </p>
            <div className="pt-2 flex flex-wrap justify-center gap-3">
              <button
                type="button"
                onClick={() => b2bFileRef.current?.click()}
                className="whitespace-nowrap px-5 py-2.5 bg-slate-900 text-white text-xs font-bold rounded-xl hover:bg-slate-800 transition-colors"
              >
                + Load B2B CSV
              </button>
              <button
                type="button"
                onClick={() => b2cFileRef.current?.click()}
                className="whitespace-nowrap px-5 py-2.5 bg-blue-600 text-white text-xs font-bold rounded-xl hover:bg-blue-700 transition-colors"
              >
                + Load B2C CSV
              </button>
              <button
                type="button"
                onClick={() => autoFileRef.current?.click()}
                className="whitespace-nowrap px-5 py-2.5 bg-white border border-slate-300 text-slate-700 text-xs font-bold rounded-xl hover:bg-slate-50 transition-colors"
              >
                Choose Monthly CSV(s)
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* Customer Type Segmented Switcher + Filters + Sub-Tab Nav */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-4">
            <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
              {/* Separate Business vs Regular Customer Toggle */}
              <div className="inline-flex bg-slate-100 p-1 rounded-xl border border-slate-200 overflow-x-auto">
                {(
                  [
                    { id: 'ALL', label: `All Customers (${segmentCounts.total})` },
                    { id: 'B2B', label: `Business Customers · B2B (${segmentCounts.b2b})` },
                    { id: 'B2C', label: `Regular Customers · B2C (${segmentCounts.b2c})` }
                  ] as const
                ).map(seg => (
                  <button
                    key={seg.id}
                    type="button"
                    onClick={() => {
                      setSegmentFilter(seg.id);
                      setSelectedCustomerKey(null);
                      setLedgerPage(1);
                    }}
                    className={`whitespace-nowrap px-4 py-2 rounded-lg text-xs font-bold transition-all ${
                      segmentFilter === seg.id
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {seg.label}
                  </button>
                ))}
              </div>

              {/* Sub-Navigation */}
              <div className="inline-flex bg-slate-100 p-1 rounded-xl border border-slate-200 overflow-x-auto">
                {(
                  [
                    { id: 'overview', label: 'Timeline & Top Products' },
                    { id: 'product_state', label: 'Product × State Matrix' },
                    { id: 'customers', label: 'Customers' },
                    { id: 'ledger', label: 'Ledger & Cloud Guide' }
                  ] as const
                ).map(tab => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setSubTab(tab.id)}
                    className={`whitespace-nowrap px-3.5 py-2 rounded-lg text-xs font-bold transition-all ${
                      subTab === tab.id
                        ? 'bg-blue-600 text-white shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Granular Filters: Month + Year + Date Range + State + Product + Channel + Scope */}
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5 pt-2 border-t border-slate-100">
              <select
                aria-label="Select Month"
                value={selectedMonth}
                onChange={e => {
                  setSelectedMonth(e.target.value);
                  setConfirmDeleteMonth(null);
                  setLedgerPage(1);
                }}
                className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800 outline-none focus:border-blue-500"
              >
                <option value="ALL">All Months</option>
                {MONTH_OPTIONS.map(mo => {
                  const counts = filterOptions.monthCounts.get(mo.value);
                  return (
                    <option key={mo.value} value={mo.value}>
                      {mo.label}{counts ? ` (${counts.total})` : ''}
                    </option>
                  );
                })}
              </select>

              <select
                aria-label="Select Year"
                value={selectedYear}
                onChange={e => {
                  setSelectedYear(e.target.value);
                  setConfirmDeleteMonth(null);
                  setLedgerPage(1);
                }}
                className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800 outline-none focus:border-blue-500"
              >
                <option value="ALL">All Years ({filterOptions.years.length})</option>
                {filterOptions.years.map(yr => (
                  <option key={yr} value={yr}>
                    Year: {yr} ({filterOptions.yearCounts.get(yr) || 0})
                  </option>
                ))}
              </select>

              <input
                type="date"
                value={dateFrom}
                onChange={e => {
                  setDateFrom(e.target.value);
                  setLedgerPage(1);
                }}
                title="From Date"
                className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 outline-none focus:border-blue-500"
              />

              <input
                type="date"
                value={dateTo}
                onChange={e => {
                  setDateTo(e.target.value);
                  setLedgerPage(1);
                }}
                title="To Date"
                className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 outline-none focus:border-blue-500"
              />

              <select
                value={selectedState}
                onChange={e => {
                  setSelectedState(e.target.value);
                  setLedgerPage(1);
                }}
                className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 outline-none focus:border-blue-500"
              >
                <option value="ALL">All States ({filterOptions.states.length})</option>
                {filterOptions.states.map(st => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>

              <select
                value={selectedSku}
                onChange={e => {
                  setSelectedSku(e.target.value);
                  setLedgerPage(1);
                }}
                className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 outline-none focus:border-blue-500"
              >
                <option value="ALL">All Products ({filterOptions.products.length})</option>
                {filterOptions.products.map(p => (
                  <option key={p.sku} value={p.sku}>
                    {p.label}
                  </option>
                ))}
              </select>

              <select
                value={selectedChannel}
                onChange={e => {
                  setSelectedChannel(e.target.value);
                  setLedgerPage(1);
                }}
                className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 outline-none focus:border-blue-500"
              >
                <option value="ALL">All Channels</option>
                {filterOptions.channels.map(ch => (
                  <option key={ch} value={ch}>
                    {ch}
                  </option>
                ))}
              </select>

              <div className="flex items-center gap-2">
                <select
                  value={scopeMode}
                  onChange={e => setScopeMode(e.target.value as ScopeMode)}
                  className="flex-1 px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 outline-none focus:border-blue-500"
                >
                  <option value="net">Net (Ship − Refund)</option>
                  <option value="shipments">Shipments Only</option>
                </select>
                {(selectedYear !== 'ALL' ||
                  selectedMonth !== 'ALL' ||
                  dateFrom ||
                  dateTo ||
                  selectedState !== 'ALL' ||
                  selectedSku !== 'ALL' ||
                  selectedChannel !== 'ALL' ||
                  scopeMode !== 'net') && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="whitespace-nowrap px-2.5 py-2 text-xs font-bold text-blue-600 hover:bg-blue-50 rounded-lg"
                  >
                    Reset
                  </button>
                )}
              </div>
            </div>

            {confirmDeleteMonth && pendingDeleteCounts && (
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-red-50 border border-red-200 rounded-xl text-xs">
                <span className="font-bold text-red-900">
                  Delete saved CSV data for {formatShortDate(confirmDeleteMonth)} ({pendingDeleteCounts.total} rows)?
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleExecuteDeleteMonth(confirmDeleteMonth)}
                    className="whitespace-nowrap px-3 py-1.5 bg-red-600 text-white font-bold rounded-lg hover:bg-red-700 disabled:opacity-50"
                  >
                    Delete All ({pendingDeleteCounts.total})
                  </button>
                  {pendingDeleteCounts.b2b > 0 && pendingDeleteCounts.b2c > 0 && (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleExecuteDeleteMonth(confirmDeleteMonth, 'B2B')}
                        className="whitespace-nowrap px-3 py-1.5 bg-white text-red-700 border border-red-300 font-bold rounded-lg hover:bg-red-100 disabled:opacity-50"
                      >
                        B2B Only ({pendingDeleteCounts.b2b})
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleExecuteDeleteMonth(confirmDeleteMonth, 'B2C')}
                        className="whitespace-nowrap px-3 py-1.5 bg-white text-red-700 border border-red-300 font-bold rounded-lg hover:bg-red-100 disabled:opacity-50"
                      >
                        B2C Only ({pendingDeleteCounts.b2c})
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmDeleteMonth(null)}
                    className="whitespace-nowrap px-3 py-1.5 bg-white text-slate-600 border border-slate-200 font-bold rounded-lg hover:bg-slate-100 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>

          {filteredRecords.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center space-y-3">
              <h3 className="text-base font-black text-slate-900">
                No GST Records Match Selected Month / Year
              </h3>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                {selectedMonth !== 'ALL' || selectedYear !== 'ALL'
                  ? `No B2B or B2C CSV records are loaded for ${selectedMonth === 'ALL' ? 'all months' : MONTH_OPTIONS.find(m => m.value === selectedMonth)?.label} ${selectedYear === 'ALL' ? 'across all years' : selectedYear}.`
                  : 'Adjust your active filters or upload a CSV file for this period.'}
              </p>
              <div className="flex flex-wrap justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={resetFilters}
                  className="px-4 py-2 bg-slate-900 text-white text-xs font-bold rounded-xl hover:bg-slate-800"
                >
                  Show All Loaded Periods
                </button>
                <button
                  type="button"
                  onClick={() => autoFileRef.current?.click()}
                  className="px-4 py-2 bg-white border border-slate-200 text-slate-700 text-xs font-bold rounded-xl hover:bg-slate-50"
                >
                  + Load CSV for This Month
                </button>
              </div>
            </div>
          ) : (
            <>

          {/* 4-Column KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-2xl p-5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Net GST Invoice Value
              </p>
              <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
                {formatInr(analytics.netRevenue)}
              </p>
              <p className="text-xs text-slate-500 mt-2 tabular-nums">
                Taxable {formatInr(analytics.taxableValue)} · GST {formatInr(analytics.totalGst)}
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl p-5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Net Units Sold
              </p>
              <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
                {analytics.netUnits.toLocaleString('en-IN')} units
              </p>
              <p className="text-xs text-slate-500 mt-2 tabular-nums">
                {analytics.shippedUnits} shipped · {analytics.refundedUnits} refunded · {analytics.cancelledCount} cancelled
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl p-5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                States Reached
              </p>
              <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
                {analytics.stateRanking.length} States
              </p>
              <p className="text-xs text-slate-500 mt-2 truncate">
                {topState
                  ? `Top: ${topState.state} (${topState.netQty} units · ${topState.sharePct.toFixed(1)}%)`
                  : 'No state shipments in selection'}
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl p-5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Customers &amp; Repeat Orders
              </p>
              <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
                {totalCustomersInView.toLocaleString('en-IN')} Unique
              </p>
              <p className="text-xs text-slate-500 mt-2 tabular-nums">
                {totalRepeatInView} repeat (2+ all-time orders) · {analytics.orderCount} period orders
              </p>
            </div>
          </div>

          {/* SUB-TAB 1: OVERVIEW & MOST SOLD TIMELINE */}
          {subTab === 'overview' && (
            <div className="space-y-6">
              {/* Timeline Chart */}
              <div className="bg-white border border-slate-200 rounded-2xl p-6">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-5">
                  <div>
                    <h3 className="text-base font-black text-slate-900">
                      Most Sold Products Over Timeline
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Track unit velocity, revenue spikes, and B2B vs B2C volume across {timelineGranularity} intervals.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex bg-slate-100 p-1 rounded-lg border border-slate-200">
                      {(['daily', 'weekly', 'monthly'] as const).map(g => (
                        <button
                          key={g}
                          type="button"
                          onClick={() => setTimelineGranularity(g)}
                          className={`whitespace-nowrap px-3 py-1 rounded-md text-xs font-bold capitalize ${
                            timelineGranularity === g
                              ? 'bg-white text-slate-900 shadow-sm'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {g}
                        </button>
                      ))}
                    </div>
                    <div className="inline-flex bg-slate-100 p-1 rounded-lg border border-slate-200">
                      {(
                        [
                          { id: 'products', label: 'By Product' },
                          { id: 'revenue', label: 'Revenue & Units' },
                          { id: 'segments', label: 'B2B vs B2C' }
                        ] as const
                      ).map(m => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setTimelineMode(m.id)}
                          className={`whitespace-nowrap px-3 py-1 rounded-md text-xs font-bold ${
                            timelineMode === m.id
                              ? 'bg-white text-slate-900 shadow-sm'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {analytics.timelineData.length === 0 ? (
                  <div className="h-64 flex items-center justify-center text-xs text-slate-400">
                    No dated transactions match the active filters.
                  </div>
                ) : (
                  <div className="h-80 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      {timelineMode === 'products' ? (
                        <BarChart data={analytics.timelineData}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                          <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} />
                          <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                          <Tooltip
                            contentStyle={{
                              backgroundColor: '#0f172a',
                              border: 'none',
                              borderRadius: '10px',
                              color: '#f8fafc',
                              fontSize: '12px'
                            }}
                          />
                          <Legend wrapperStyle={{ fontSize: '11px' }} />
                          {analytics.topTimelineProducts.map((tp, idx) => (
                            <Bar
                              key={tp.key}
                              dataKey={tp.label}
                              stackId="prod"
                              fill={PRODUCT_COLORS[idx % PRODUCT_COLORS.length]}
                              radius={idx === analytics.topTimelineProducts.length - 1 ? [4, 4, 0, 0] : [0, 0, 0, 0]}
                            />
                          ))}
                        </BarChart>
                      ) : timelineMode === 'revenue' ? (
                        <ComposedChart data={analytics.timelineData}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                          <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} />
                          <YAxis yAxisId="left" tick={{ fontSize: 11, fill: '#64748b' }} />
                          <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 11, fill: '#64748b' }} />
                          <Tooltip
                            formatter={(value: any, name: string) =>
                              name === 'Revenue (₹)' ? formatInr(Number(value)) : `${value} units`
                            }
                            contentStyle={{
                              backgroundColor: '#0f172a',
                              border: 'none',
                              borderRadius: '10px',
                              color: '#f8fafc',
                              fontSize: '12px'
                            }}
                          />
                          <Legend wrapperStyle={{ fontSize: '11px' }} />
                          <Area
                            yAxisId="left"
                            type="monotone"
                            dataKey="revenue"
                            name="Revenue (₹)"
                            fill="#dbeafe"
                            stroke="#2563eb"
                            strokeWidth={2}
                          />
                          <Line
                            yAxisId="right"
                            type="monotone"
                            dataKey="netUnits"
                            name="Net Units"
                            stroke="#0d9488"
                            strokeWidth={2.5}
                            dot={{ r: 3 }}
                          />
                        </ComposedChart>
                      ) : (
                        <BarChart data={analytics.timelineData}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                          <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} />
                          <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                          <Tooltip
                            contentStyle={{
                              backgroundColor: '#0f172a',
                              border: 'none',
                              borderRadius: '10px',
                              color: '#f8fafc',
                              fontSize: '12px'
                            }}
                          />
                          <Legend wrapperStyle={{ fontSize: '11px' }} />
                          <Bar dataKey="b2bUnits" name="Business (B2B Units)" stackId="seg" fill="#0f172a" />
                          <Bar dataKey="b2cUnits" name="Regular (B2C Units)" stackId="seg" fill="#2563eb" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      )}
                    </ResponsiveContainer>
                  </div>
                )}
              </div>

              {/* Ranked Most Sold Products Table */}
              <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h3 className="text-base font-black text-slate-900">Most Sold Products</h3>
                    <p className="text-xs text-slate-500">
                      {topProduct
                        ? `Leader: ${topProduct.label} with ${topProduct.netQty} net units (${topProduct.sharePct.toFixed(1)}% of revenue)`
                        : 'Click any product row to filter the entire dashboard.'}
                    </p>
                  </div>
                  {selectedSku !== 'ALL' && (
                    <button
                      type="button"
                      onClick={() => setSelectedSku('ALL')}
                      className="whitespace-nowrap text-xs font-bold text-blue-600 hover:underline"
                    >
                      Clear Product Filter
                    </button>
                  )}
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">#</th>
                        <th className="py-3 px-4">Product &amp; SKU</th>
                        <th className="py-3 px-4 text-right">Net Units</th>
                        <th className="py-3 px-4 text-right">Shipped</th>
                        <th className="py-3 px-4 text-right">Refunded</th>
                        <th className="py-3 px-4 text-right">B2B / B2C</th>
                        <th className="py-3 px-4 text-right">Taxable</th>
                        <th className="py-3 px-4 text-right">GST</th>
                        <th className="py-3 px-4 text-right">Revenue</th>
                        <th className="py-3 px-4 text-right">Share</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {analytics.productRanking.map((p, idx) => (
                        <tr
                          key={p.key}
                          onClick={() => setSelectedSku(prev => (prev === p.key ? 'ALL' : p.key))}
                          className={`cursor-pointer transition-colors ${
                            selectedSku === p.key ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                          }`}
                        >
                          <td className="py-3.5 px-4 font-mono text-slate-400 tabular-nums">{idx + 1}</td>
                          <td className="py-3.5 px-4">
                            <p className="font-bold text-slate-900">{p.label}</p>
                            <p className="font-mono text-[11px] text-slate-500">{p.sku}</p>
                          </td>
                          <td className="py-3.5 px-4 text-right font-black text-slate-900 tabular-nums">
                            {p.netQty}
                          </td>
                          <td className="py-3.5 px-4 text-right text-slate-600 tabular-nums">{p.shippedQty}</td>
                          <td className="py-3.5 px-4 text-right text-red-600 tabular-nums">
                            {p.refundedQty > 0 ? `-${p.refundedQty}` : '0'}
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono text-slate-600 tabular-nums">
                            {p.b2bQty} / {p.b2cQty}
                          </td>
                          <td className="py-3.5 px-4 text-right text-slate-700 tabular-nums">
                            {formatInr(p.taxable)}
                          </td>
                          <td className="py-3.5 px-4 text-right text-slate-500 tabular-nums">
                            {formatInr(p.gst)}
                          </td>
                          <td className="py-3.5 px-4 text-right font-bold text-slate-900 tabular-nums">
                            {formatInr(p.revenue)}
                          </td>
                          <td className="py-3.5 px-4 text-right tabular-nums">
                            <div className="flex items-center justify-end gap-2">
                              <div className="w-16 h-1.5 bg-slate-100 rounded-full overflow-hidden hidden sm:block">
                                <div
                                  className="h-full bg-blue-600"
                                  style={{ width: `${Math.max(2, Math.min(100, p.sharePct))}%` }}
                                />
                              </div>
                              <span className="font-mono text-slate-600">{p.sharePct.toFixed(1)}%</span>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* SUB-TAB 2: PRODUCT-WISE & STATE-WIDE MATRIX */}
          {subTab === 'product_state' && (
            <div className="space-y-6">
              {/* Top States Chart + GST Tax Split */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <div className="lg:col-span-2 bg-white border border-slate-200 rounded-2xl p-6">
                  <div className="flex items-center justify-between mb-4">
                    <div>
                      <h3 className="text-base font-black text-slate-900">Top States by Sales Volume</h3>
                      <p className="text-xs text-slate-500">B2B vs B2C unit split across top 12 destination states</p>
                    </div>
                    {selectedState !== 'ALL' && (
                      <button
                        type="button"
                        onClick={() => setSelectedState('ALL')}
                        className="whitespace-nowrap text-xs font-bold text-blue-600 hover:underline"
                      >
                        Show All States
                      </button>
                    )}
                  </div>
                  <div className="h-72 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={analytics.stateRanking.slice(0, 12)}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                        <XAxis
                          dataKey="state"
                          tick={{ fontSize: 10, fill: '#64748b' }}
                          interval={0}
                          angle={-22}
                          textAnchor="end"
                          height={56}
                        />
                        <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: '#0f172a',
                            border: 'none',
                            borderRadius: '10px',
                            color: '#f8fafc',
                            fontSize: '12px'
                          }}
                        />
                        <Legend wrapperStyle={{ fontSize: '11px' }} />
                        <Bar dataKey="b2bQty" name="Business (B2B)" stackId="st" fill="#0f172a" />
                        <Bar dataKey="b2cQty" name="Regular (B2C)" stackId="st" fill="#2563eb" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                {/* State Tax & Top State Summary */}
                <div className="bg-white border border-slate-200 rounded-2xl p-6 flex flex-col justify-between space-y-5">
                  <div>
                    <h3 className="text-base font-black text-slate-900">GST Tax Composition</h3>
                    <p className="text-xs text-slate-500 mt-0.5">Inter-state IGST vs Intra-state CGST + SGST</p>
                    <div className="mt-5 space-y-3 text-xs">
                      <div className="flex justify-between items-center py-2 border-b border-slate-100">
                        <span className="text-slate-600 font-semibold">Taxable Value</span>
                        <span className="font-bold text-slate-900 tabular-nums">{formatInr(analytics.taxableValue)}</span>
                      </div>
                      <div className="flex justify-between items-center py-2 border-b border-slate-100">
                        <span className="text-slate-600 font-semibold">IGST (Inter-State)</span>
                        <span className="font-bold text-slate-900 tabular-nums">{formatInr(analytics.igstTotal)}</span>
                      </div>
                      <div className="flex justify-between items-center py-2 border-b border-slate-100">
                        <span className="text-slate-600 font-semibold">CGST + SGST (Intra-State)</span>
                        <span className="font-bold text-slate-900 tabular-nums">
                          {formatInr(analytics.cgstTotal + analytics.sgstTotal)}
                        </span>
                      </div>
                      <div className="flex justify-between items-center py-2">
                        <span className="text-slate-900 font-black">Total GST Collected</span>
                        <span className="font-black text-blue-600 tabular-nums">{formatInr(analytics.totalGst)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="pt-4 border-t border-slate-100">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Top 3 States</p>
                    <div className="mt-2 space-y-2">
                      {analytics.stateRanking.slice(0, 3).map((st, idx) => (
                        <div key={st.state} className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-slate-700">
                            {idx + 1}. {st.state}
                          </span>
                          <span className="font-mono text-slate-900 tabular-nums">
                            {st.netQty} units · {formatInr(st.revenue)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              {/* Product × State Matrix Table */}
              <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h3 className="text-base font-black text-slate-900">Product-Wise × State-Wide Breakdown</h3>
                    <p className="text-xs text-slate-500">
                      Net units sold and invoice revenue per state for every product. Click a state name to filter.
                    </p>
                  </div>
                  <span className="text-xs font-mono text-slate-500 tabular-nums">
                    {analytics.stateRanking.length} States × {analytics.productRanking.length} Products
                  </span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4 sticky left-0 bg-slate-50 z-10 min-w-[160px]">State</th>
                        {analytics.productRanking.map(prod => (
                          <th key={prod.key} className="py-3 px-4 text-right min-w-[130px]">
                            <div className="text-slate-800 normal-case font-bold truncate max-w-[150px] ml-auto" title={prod.label}>
                              {prod.label}
                            </div>
                            <div className="font-mono text-[10px] text-slate-400">{prod.sku}</div>
                          </th>
                        ))}
                        <th className="py-3 px-4 text-right min-w-[120px]">State Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {analytics.stateRanking.map(st => {
                        const rowMap = analytics.matrixMap.get(st.state);
                        return (
                          <tr
                            key={st.state}
                            onClick={() => setSelectedState(prev => (prev === st.state ? 'ALL' : st.state))}
                            className={`cursor-pointer transition-colors ${
                              selectedState === st.state ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                            }`}
                          >
                            <td className="py-3 px-4 font-bold text-slate-900 sticky left-0 bg-white z-10 border-r border-slate-100">
                              <div>{st.state}</div>
                              <div className="text-[11px] font-normal text-slate-500 tabular-nums">
                                {st.orderCount} orders · B2B {st.b2bQty} / B2C {st.b2cQty}
                              </div>
                            </td>
                            {analytics.productRanking.map(prod => {
                              const cell = rowMap?.get(prod.key);
                              return (
                                <td key={prod.key} className="py-3 px-4 text-right tabular-nums">
                                  {cell && (cell.qty !== 0 || cell.revenue !== 0) ? (
                                    <div>
                                      <span className="font-bold text-slate-900">{cell.qty}</span>
                                      <div className="text-[11px] text-slate-500">{formatInr(cell.revenue)}</div>
                                    </div>
                                  ) : (
                                    <span className="text-slate-300">—</span>
                                  )}
                                </td>
                              );
                            })}
                            <td className="py-3 px-4 text-right tabular-nums bg-slate-50/50">
                              <div className="font-black text-slate-900">{st.netQty} units</div>
                              <div className="text-[11px] font-semibold text-blue-600">{formatInr(st.revenue)}</div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* SUB-TAB 3: REPEATED CUSTOMERS (SEPARATE B2B & B2C) */}
          {subTab === 'customers' && (
            <div className="space-y-6">
              {/* How Repeat Customers Are Calculated */}
              <div className="bg-slate-50 border border-slate-200 rounded-2xl px-5 py-4 text-xs text-slate-600 space-y-1.5">
                <p className="font-bold text-slate-900">
                  How Repeat Customers Are Calculated (Across All Months &amp; Years)
                </p>
                <p>
                  A customer is marked <span className="font-bold text-emerald-700">Repeat Customer</span> if they have{' '}
                  <span className="font-bold text-slate-900">2 or more separate shipped orders across any uploaded month or year</span>{' '}
                  (multi-item lines sharing the same Order ID count as 1 order; Refunds and Cancellations are excluded). Even when you filter to a single month,{' '}
                  <span className="font-bold text-slate-900">All-Time Orders</span> checks every month and year in the database.
                </p>
                <p className="text-slate-500">
                  <span className="font-semibold text-slate-700">Business (B2B):</span> Matched by Customer GSTIN (or Buyer Name when GSTIN is blank).{' '}
                  <span className="font-semibold text-slate-700">Regular (B2C):</span> Amazon B2C CSV masks buyer names/phones, so Amazon B2C orders group by Delivery Pin Code + City + State, whereas In-App Bills match by Buyer Name + Phone.
                </p>
              </div>

              {/* Business Customers (B2B) Panel */}
              {(segmentFilter === 'ALL' || segmentFilter === 'B2B') && (
                <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
                  <div className="px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <h3 className="text-base font-black text-slate-900">
                        Business Customers (B2B) — Identified by GSTIN &amp; Buyer Name
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                        {customerAnalytics.b2bList.length} unique businesses in filter · {customerAnalytics.b2bRepeatCount} repeat buyers (2+ orders across any month/year)
                      </p>
                    </div>
                    <label className="flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={repeatOnlyB2B}
                        onChange={e => setRepeatOnlyB2B(e.target.checked)}
                        className="w-4 h-4 rounded border-slate-300 text-blue-600"
                      />
                      <span>Repeat Customers Only (2+ All-Time Orders)</span>
                    </label>
                  </div>

                  {(() => {
                    const list = repeatOnlyB2B
                      ? customerAnalytics.b2bList.filter(c => c.isRepeat)
                      : customerAnalytics.b2bList;
                    if (list.length === 0) {
                      return (
                        <div className="p-8 text-center text-xs text-slate-500">
                          {customerAnalytics.b2bList.length === 0
                            ? 'No B2B customer transactions found in the current filter.'
                            : 'No B2B buyer in this period has 2+ shipped orders across all loaded months/years yet. Uncheck "Repeat Customers Only" to inspect all business buyers.'}
                        </div>
                      );
                    }
                    return (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse">
                          <thead>
                            <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                              <th className="py-3 px-4">Business Buyer</th>
                              <th className="py-3 px-4">Customer GSTIN</th>
                              <th className="py-3 px-4">City &amp; State</th>
                              <th className="py-3 px-4 text-right">Period Orders</th>
                              <th className="py-3 px-4 text-right">All-Time Orders</th>
                              <th className="py-3 px-4">Status</th>
                              <th className="py-3 px-4 text-right">Period Units</th>
                              <th className="py-3 px-4 text-right">All-Time Spend</th>
                              <th className="py-3 px-4">Top Product</th>
                              <th className="py-3 px-4 text-right">Last Order</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 text-xs">
                            {list.map(c => (
                              <tr
                                key={c.key}
                                onClick={() => setSelectedCustomerKey(prev => (prev === c.key ? null : c.key))}
                                className={`cursor-pointer transition-colors ${
                                  selectedCustomerKey === c.key ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                                }`}
                              >
                                <td className="py-3.5 px-4 font-bold text-slate-900">{c.displayName}</td>
                                <td className="py-3.5 px-4 font-mono text-slate-600">{c.gstin}</td>
                                <td className="py-3.5 px-4 text-slate-600">
                                  {c.city}, {c.state}
                                </td>
                                <td className="py-3.5 px-4 text-right font-semibold text-slate-700 tabular-nums">
                                  {c.orderCount}
                                </td>
                                <td className="py-3.5 px-4 text-right tabular-nums">
                                  <span className="font-black text-slate-900">{c.allTimeOrderCount}</span>
                                  {c.activeMonths.length > 0 && (
                                    <div className="text-[10px] text-slate-400">
                                      {c.activeMonths.length} {c.activeMonths.length === 1 ? 'month' : 'months'}
                                    </div>
                                  )}
                                </td>
                                <td className="py-3.5 px-4 font-bold">
                                  {c.isRepeat ? (
                                    <span className="text-emerald-700">Repeat Customer</span>
                                  ) : (
                                    <span className="text-slate-400 font-normal">First Order</span>
                                  )}
                                </td>
                                <td className="py-3.5 px-4 text-right font-semibold text-slate-800 tabular-nums">
                                  {c.netUnits}
                                </td>
                                <td className="py-3.5 px-4 text-right font-bold text-slate-900 tabular-nums">
                                  {formatInr(c.allTimeTotalSpend)}
                                </td>
                                <td className="py-3.5 px-4 text-slate-600 truncate max-w-[200px]">{c.topProduct}</td>
                                <td className="py-3.5 px-4 text-right font-mono text-slate-500 tabular-nums">
                                  {c.allTimeLastDate || '—'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    );
                  })()}
                </div>
              )}

              {/* Regular Customers (B2C) Panel */}
              {(segmentFilter === 'ALL' || segmentFilter === 'B2C') && (
                <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
                  <div className="px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <h3 className="text-base font-black text-slate-900">
                        Regular Customers (B2C) — Delivery Pin-Code Clusters &amp; Direct Buyers
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                        {customerAnalytics.b2cList.length} unique pin/buyer profiles in filter · {customerAnalytics.b2cRepeatCount} repeat (2+ orders across any month/year)
                      </p>
                    </div>
                    <label className="flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer shrink-0">
                      <input
                        type="checkbox"
                        checked={repeatOnlyB2C}
                        onChange={e => setRepeatOnlyB2C(e.target.checked)}
                        className="w-4 h-4 rounded border-slate-300 text-blue-600"
                      />
                      <span>Repeat Customers Only (2+ All-Time Orders)</span>
                    </label>
                  </div>

                  {(() => {
                    const list = repeatOnlyB2C
                      ? customerAnalytics.b2cList.filter(c => c.isRepeat)
                      : customerAnalytics.b2cList;
                    if (list.length === 0) {
                      return (
                        <div className="p-8 text-center text-xs text-slate-500">
                          {customerAnalytics.b2cList.length === 0
                            ? 'No B2C customer transactions found in the current filter.'
                            : 'No B2C pin-code cluster or buyer in this period has 2+ shipped orders across all loaded months/years.'}
                        </div>
                      );
                    }
                    return (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse">
                          <thead>
                            <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                              <th className="py-3 px-4">Location / Customer</th>
                              <th className="py-3 px-4">Source</th>
                              <th className="py-3 px-4">Pin / Contact</th>
                              <th className="py-3 px-4">State</th>
                              <th className="py-3 px-4 text-right">Period Orders</th>
                              <th className="py-3 px-4 text-right">All-Time Orders</th>
                              <th className="py-3 px-4">Status</th>
                              <th className="py-3 px-4 text-right">Period Units</th>
                              <th className="py-3 px-4 text-right">All-Time Spend</th>
                              <th className="py-3 px-4">Top Product</th>
                              <th className="py-3 px-4 text-right">Last Order</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 text-xs">
                            {list.slice(0, 100).map(c => (
                              <tr
                                key={c.key}
                                onClick={() => setSelectedCustomerKey(prev => (prev === c.key ? null : c.key))}
                                className={`cursor-pointer transition-colors ${
                                  selectedCustomerKey === c.key ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                                }`}
                              >
                                <td className="py-3.5 px-4 font-bold text-slate-900">{c.displayName}</td>
                                <td className="py-3.5 px-4 text-slate-500">{c.sourceTag}</td>
                                <td className="py-3.5 px-4 font-mono text-slate-600">{c.postalCode || '—'}</td>
                                <td className="py-3.5 px-4 text-slate-600">{c.state}</td>
                                <td className="py-3.5 px-4 text-right font-semibold text-slate-700 tabular-nums">
                                  {c.orderCount}
                                </td>
                                <td className="py-3.5 px-4 text-right tabular-nums">
                                  <span className="font-black text-slate-900">{c.allTimeOrderCount}</span>
                                  {c.activeMonths.length > 0 && (
                                    <div className="text-[10px] text-slate-400">
                                      {c.activeMonths.length} {c.activeMonths.length === 1 ? 'month' : 'months'}
                                    </div>
                                  )}
                                </td>
                                <td className="py-3.5 px-4 font-bold">
                                  {c.isRepeat ? (
                                    <span className="text-emerald-700">Repeat Customer</span>
                                  ) : (
                                    <span className="text-slate-400 font-normal">First Order</span>
                                  )}
                                </td>
                                <td className="py-3.5 px-4 text-right font-semibold text-slate-800 tabular-nums">
                                  {c.netUnits}
                                </td>
                                <td className="py-3.5 px-4 text-right font-bold text-slate-900 tabular-nums">
                                  {formatInr(c.allTimeTotalSpend)}
                                </td>
                                <td className="py-3.5 px-4 text-slate-600 truncate max-w-[200px]">{c.topProduct}</td>
                                <td className="py-3.5 px-4 text-right font-mono text-slate-500 tabular-nums">
                                  {c.allTimeLastDate || '—'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    );
                  })()}
                </div>
              )}

              {/* Selected Customer Drill-Down (All-Time History Across Any Month & Year) */}
              {selectedCustomerDetail && (
                <div className="bg-white border border-blue-200 rounded-2xl p-6 space-y-4">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <p className="text-[11px] font-bold uppercase tracking-wider text-blue-600">
                        {selectedCustomerDetail.segment === 'B2B'
                          ? 'Business Customer All-Time Order History'
                          : 'B2C All-Time Order History'}
                      </p>
                      <h4 className="text-lg font-black text-slate-900 mt-0.5">
                        {selectedCustomerDetail.displayName}
                      </h4>
                      <p className="text-xs text-slate-500 font-mono">
                        {selectedCustomerDetail.segment === 'B2B'
                          ? `GSTIN: ${selectedCustomerDetail.gstin} · ${selectedCustomerDetail.city}, ${selectedCustomerDetail.state}`
                          : `${selectedCustomerDetail.city}, ${selectedCustomerDetail.state} ${selectedCustomerDetail.postalCode}`}
                      </p>
                      <p className="text-xs text-slate-600 mt-1 tabular-nums">
                        {selectedCustomerDetail.allTimeOrderCount} shipped orders across{' '}
                        {selectedCustomerDetail.activeMonths.length > 0
                          ? selectedCustomerDetail.activeMonths.map(m => formatShortDate(m)).join(', ')
                          : 'all loaded records'}{' '}
                        · Total Spend: <span className="font-bold text-slate-900">{formatInr(selectedCustomerDetail.allTimeTotalSpend)}</span>
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedCustomerKey(null)}
                      className="px-3 py-1.5 text-xs font-bold text-slate-500 hover:text-slate-900 border border-slate-200 rounded-lg"
                    >
                      Close
                    </button>
                  </div>

                  <div className="overflow-x-auto border border-slate-100 rounded-xl">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase text-slate-500">
                          <th className="py-2.5 px-3">Date</th>
                          <th className="py-2.5 px-3">Month</th>
                          <th className="py-2.5 px-3">Type</th>
                          <th className="py-2.5 px-3">Order ID</th>
                          <th className="py-2.5 px-3">Invoice / CN</th>
                          <th className="py-2.5 px-3">Product</th>
                          <th className="py-2.5 px-3 text-right">Qty</th>
                          <th className="py-2.5 px-3 text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {selectedCustomerDetail.allTimeRows.map(row => (
                          <tr key={row.id}>
                            <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600">{row.dateKey}</td>
                            <td className="py-2.5 px-3 text-slate-500">{formatShortDate(row.monthKey)}</td>
                            <td className="py-2.5 px-3 font-semibold text-slate-700">{row.transactionType}</td>
                            <td className="py-2.5 px-3 font-mono text-slate-600">{row.orderId}</td>
                            <td className="py-2.5 px-3 font-mono text-slate-600">
                              {row.creditNoteNo || row.invoiceNumber || '—'}
                            </td>
                            <td className="py-2.5 px-3 text-slate-900 font-medium">{row.productLabel}</td>
                            <td className="py-2.5 px-3 text-right font-bold tabular-nums">{row.quantity}</td>
                            <td className="py-2.5 px-3 text-right font-bold tabular-nums">
                              {formatInr(row.invoiceAmount)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* SUB-TAB 4: TRANSACTION LEDGER & FREE CLOUD STORAGE GUIDE */}
          {subTab === 'ledger' && (
            <div className="space-y-6">
              {/* Storage Architecture & Spark Free Plan Card */}
              <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base font-black text-slate-900">
                      Firebase Firestore Cloud Storage (Spark Free Plan Active)
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Each uploaded B2B/B2C invoice row syncs individually to Firestore when signed in with Google — zero single-file JSON limit.
                    </p>
                  </div>
                  <a
                    href="https://console.firebase.google.com/project/gen-lang-client-0572942503/firestore/databases/ai-studio-tevoltaenterpris-9c4e226f-766d-4ded-bf2e-7b4ae9498399/usage"
                    target="_blank"
                    rel="noreferrer"
                    className="whitespace-nowrap px-4 py-2 bg-slate-900 text-white text-xs font-bold rounded-xl hover:bg-slate-800"
                  >
                    Monitor Usage in Firebase Console ↗
                  </a>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                  <div className="border border-blue-200 bg-blue-50/40 rounded-xl p-4 space-y-2">
                    <p className="font-black text-slate-900">1. Spark Free Quotas (₹0/Month)</p>
                    <p className="text-slate-600 leading-relaxed">
                      Includes 1 GiB storage (~500,000+ GST rows), 50,000 read units/day, and 40,000 write units/day (resets daily at midnight Pacific).
                    </p>
                  </div>
                  <div className="border border-slate-200 bg-slate-50/50 rounded-xl p-4 space-y-2">
                    <p className="font-black text-slate-900">2. Automatic Deduplication</p>
                    <p className="text-slate-600 leading-relaxed">
                      Re-uploading the same CSV skips rows already stored in <span className="font-mono">gst_records</span>, keeping your daily write usage near zero.
                    </p>
                  </div>
                  <div className="border border-slate-200 bg-slate-50/50 rounded-xl p-4 space-y-2">
                    <p className="font-black text-slate-900">3. Monitor Live Metrics</p>
                    <p className="text-slate-600 leading-relaxed">
                      Open <span className="font-semibold">Configurations</span> in the sidebar anytime to view live session reads, writes, storage footprint, and push local backups to cloud.
                    </p>
                  </div>
                </div>
              </div>

              {/* Searchable Invoice Ledger */}
              <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base font-black text-slate-900">GST Transaction Ledger</h3>
                    <p className="text-xs text-slate-500 tabular-nums">
                      Showing {pagedLedgerRows.length} of {ledgerRows.length} matching records
                    </p>
                  </div>
                  <input
                    type="text"
                    value={ledgerSearch}
                    onChange={e => {
                      setLedgerSearch(e.target.value);
                      setLedgerPage(1);
                    }}
                    placeholder="Search invoice, order ID, buyer, GSTIN, city, SKU..."
                    className="w-full sm:w-80 px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-800 outline-none focus:border-blue-500"
                  />
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">Date</th>
                        <th className="py-3 px-4">Segment</th>
                        <th className="py-3 px-4">Type</th>
                        <th className="py-3 px-4">Invoice / Order</th>
                        <th className="py-3 px-4">Product / SKU</th>
                        <th className="py-3 px-4">Customer / Destination</th>
                        <th className="py-3 px-4 text-right">Qty</th>
                        <th className="py-3 px-4 text-right">Taxable</th>
                        <th className="py-3 px-4 text-right">GST</th>
                        <th className="py-3 px-4 text-right">Invoice Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {pagedLedgerRows.map(r => (
                        <tr key={r.id} className="hover:bg-slate-50">
                          <td className="py-3 px-4 font-mono text-slate-600 tabular-nums whitespace-nowrap">
                            {r.dateKey || '—'}
                          </td>
                          <td className="py-3 px-4 font-bold text-slate-800">{r.segment}</td>
                          <td
                            className={`py-3 px-4 font-semibold ${
                              r.transactionType === 'Refund'
                                ? 'text-red-600'
                                : r.transactionType === 'Cancel'
                                  ? 'text-slate-400'
                                  : 'text-emerald-700'
                            }`}
                          >
                            {r.transactionType}
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-mono text-slate-900">{r.creditNoteNo || r.invoiceNumber || '—'}</div>
                            <div className="font-mono text-[11px] text-slate-400">{r.orderId}</div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-semibold text-slate-900 max-w-[220px] truncate">{r.productLabel}</div>
                            <div className="font-mono text-[11px] text-slate-400">{r.sku || r.asin}</div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-medium text-slate-800">
                              {r.buyerName || `${r.shipToCity}, ${r.shipToState}`}
                            </div>
                            <div className="font-mono text-[11px] text-slate-500">
                              {r.customerBillToGstid || `${r.shipToCity}, ${r.shipToState} ${r.shipToPostalCode}`}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-right font-bold tabular-nums">{r.quantity}</td>
                          <td className="py-3 px-4 text-right text-slate-600 tabular-nums">
                            {formatInr(r.taxExclusiveGross)}
                          </td>
                          <td className="py-3 px-4 text-right text-slate-500 tabular-nums">
                            {formatInr(r.totalTaxAmount)}
                          </td>
                          <td className="py-3 px-4 text-right font-bold text-slate-900 tabular-nums">
                            {formatInr(r.invoiceAmount)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {totalPages > 1 && (
                  <div className="px-6 py-3.5 border-t border-slate-100 flex items-center justify-between text-xs">
                    <span className="text-slate-500 tabular-nums">
                      Page {currentPage} of {totalPages}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={currentPage <= 1}
                        onClick={() => setLedgerPage(p => Math.max(1, p - 1))}
                        className="px-3 py-1.5 border border-slate-200 rounded-lg font-semibold text-slate-700 disabled:opacity-40"
                      >
                        Previous
                      </button>
                      <button
                        type="button"
                        disabled={currentPage >= totalPages}
                        onClick={() => setLedgerPage(p => Math.min(totalPages, p + 1))}
                        className="px-3 py-1.5 border border-slate-200 rounded-lg font-semibold text-slate-700 disabled:opacity-40"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
            </>
          )}
        </>
      )}
    </div>
  );
};

export default GstAnalytics;
