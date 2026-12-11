import {
  collection,
  deleteDoc,
  doc,
  DocumentData,
  getDoc,
  getDocs,
  limit,
  query,
  Query,
  QueryDocumentSnapshot,
  QuerySnapshot,
  serverTimestamp,
  setDoc,
  startAfter,
  updateDoc,
  where,
  writeBatch
} from 'firebase/firestore';
import { User as FirebaseUser } from 'firebase/auth';
import {
  AmazonFBASale,
  AmazonFBAShipment,
  AmazonInventory,
  CompanyConfig,
  Expense,
  GstCustomerSegment,
  GstMtrRecord,
  Order,
  Product,
  PurchaseOrder,
  StockLog,
  SupplierMapping,
  WattMapping
} from '../types';
import {
  auth,
  BOOTSTRAP_ADMIN_EMAIL,
  db,
  handleFirestoreError,
  isQuotaExceededError,
  OperationType
} from './firebase';
import { recordFirestoreUsage } from './firebaseQuotaTracker';

interface DocMeta {
  ownerId: string;
  createdAt: unknown;
}

// Tracks Firestore document ownership & immutable createdAt so updates never violate security rules
const docMetaCache = new Map<string, DocMeta>();

function cacheKey(col: string, docId: string): string {
  return `${col}:${docId}`;
}

export function clearDocMetaCache(): void {
  docMetaCache.clear();
}

/**
 * Deterministically converts any SKU/Record/Order ID into a valid Firestore document ID
 * matching `^[a-zA-Z0-9_-]+$` and <= 128 characters.
 */
export function toFirestoreDocId(raw: string): string {
  const input = (raw || 'doc').trim();
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hex = (hash >>> 0).toString(36);
  const sanitized = input.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'item';
  if (sanitized === input && sanitized.length <= 128) {
    return sanitized;
  }
  const prefix = sanitized.slice(0, 100);
  return `${prefix}_${hex}`.slice(0, 128);
}

function clampStr(val: unknown, maxLen: number, fallback = ''): string {
  const s = typeof val === 'string' ? val : val == null ? fallback : String(val);
  return s.slice(0, maxLen);
}

function clampNonEmptyStr(val: unknown, maxLen: number, fallback: string): string {
  const s = typeof val === 'string' ? val.trim() : val == null ? '' : String(val).trim();
  return (s || fallback).slice(0, maxLen);
}

function safeNum(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function stripUndefined<T extends Record<string, any>>(obj: T): T {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out as T;
}

export function isFirebaseAdminEmail(email?: string | null): boolean {
  return (email || '').toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();
}

export async function checkIsAdminUser(fbUser: FirebaseUser): Promise<boolean> {
  if (isFirebaseAdminEmail(fbUser.email)) return true;
  if (!fbUser.emailVerified) return false;
  try {
    const adminSnap = await getDoc(doc(db, 'admins', fbUser.uid));
    recordFirestoreUsage({ reads: 1 });
    return adminSnap.exists();
  } catch {
    return false;
  }
}

const inFlightEnsureUser = new Map<string, Promise<void>>();

export async function ensureUserDocuments(fbUser: FirebaseUser): Promise<void> {
  if (!fbUser.emailVerified) return;
  const uid = fbUser.uid;
  const existingPromise = inFlightEnsureUser.get(uid);
  if (existingPromise) {
    return existingPromise;
  }

  const run = (async () => {
    const userDocRef = doc(db, 'users', uid);
    const privateDocRef = doc(db, 'users', uid, 'private', 'info');
    const defaultRole = isFirebaseAdminEmail(fbUser.email) ? 'admin' : 'employee';

    let userExists = false;
    try {
      const snap = await getDoc(userDocRef);
      recordFirestoreUsage({ reads: 1 });
      userExists = snap.exists();
    } catch (error) {
      if (isQuotaExceededError(error)) {
        recordFirestoreUsage({ quotaExceeded: true });
      }
      handleFirestoreError(error, OperationType.GET, `users/${uid}`);
    }

    if (!userExists) {
      try {
        await setDoc(userDocRef, {
          ownerId: uid,
          displayName: clampStr(fbUser.displayName || fbUser.email || 'Team Member', 120, 'Team Member'),
          role: defaultRole,
          enabled: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
        recordFirestoreUsage({ writes: 1 });
      } catch (error) {
        if (isQuotaExceededError(error)) {
          recordFirestoreUsage({ quotaExceeded: true });
        }
        handleFirestoreError(error, OperationType.CREATE, `users/${uid}`);
      }
    }

    let privateExists = false;
    try {
      const privSnap = await getDoc(privateDocRef);
      recordFirestoreUsage({ reads: 1 });
      privateExists = privSnap.exists();
    } catch (error) {
      if (isQuotaExceededError(error)) {
        recordFirestoreUsage({ quotaExceeded: true });
      }
      handleFirestoreError(error, OperationType.GET, `users/${uid}/private/info`);
    }

    if (!privateExists) {
      try {
        await setDoc(privateDocRef, {
          ownerId: uid,
          email: clampStr(fbUser.email || '', 200),
          phone: clampStr(fbUser.phoneNumber || '', 40),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
        recordFirestoreUsage({ writes: 1 });
      } catch (error) {
        if (isQuotaExceededError(error)) {
          recordFirestoreUsage({ quotaExceeded: true });
        }
        handleFirestoreError(error, OperationType.CREATE, `users/${uid}/private/info`);
      }
    }
  })().finally(() => {
    inFlightEnsureUser.delete(uid);
  });

  inFlightEnsureUser.set(uid, run);
  return run;
}

export interface CloudWorkspaceSnapshot {
  products: Product[];
  orders: Order[];
  gstMtrRecords: GstMtrRecord[];
  purchaseOrders: PurchaseOrder[];
  pendingInventory: PurchaseOrder[];
  expenses: Expense[];
  stockLogs: StockLog[];
  amazonInventory: AmazonInventory[];
  amazonShipments: AmazonFBAShipment[];
  amazonSales: AmazonFBASale[];
  companyConfig?: CompanyConfig;
  lowStockThreshold?: number;
  supplierMappings?: SupplierMapping[];
  wattMappings?: WattMapping[];
}

async function fetchCollection(colName: string, uid: string, isAdminUser: boolean, maxDocs: number) {
  try {
    const colRef = collection(db, colName);
    const q = isAdminUser
      ? query(colRef, limit(maxDocs))
      : query(colRef, where('ownerId', '==', uid), limit(maxDocs));
    const snap = await getDocs(q);
    recordFirestoreUsage({ reads: Math.max(1, snap.size) });
    return snap.docs.map(d => {
      const data = d.data();
      if (data.ownerId && data.createdAt) {
        docMetaCache.set(cacheKey(colName, d.id), {
          ownerId: data.ownerId,
          createdAt: data.createdAt
        });
      }
      return { docId: d.id, data };
    });
  } catch (error) {
    if (isQuotaExceededError(error)) {
      recordFirestoreUsage({ quotaExceeded: true });
    }
    handleFirestoreError(error, OperationType.LIST, colName);
  }
}

async function fetchPaginatedCollection(
  colName: string,
  uid: string,
  isAdminUser: boolean,
  pageSize = 1000,
  maxPages = 10
) {
  try {
    const colRef = collection(db, colName);
    const results: { docId: string; data: DocumentData }[] = [];
    let lastDoc: QueryDocumentSnapshot<DocumentData> | null = null;

    for (let page = 0; page < maxPages; page++) {
      const q: Query<DocumentData> = isAdminUser
        ? lastDoc
          ? query(colRef, startAfter(lastDoc), limit(pageSize))
          : query(colRef, limit(pageSize))
        : lastDoc
          ? query(colRef, where('ownerId', '==', uid), startAfter(lastDoc), limit(pageSize))
          : query(colRef, where('ownerId', '==', uid), limit(pageSize));

      const snap: QuerySnapshot<DocumentData> = await getDocs(q);
      recordFirestoreUsage({ reads: Math.max(1, snap.size) });

      for (const d of snap.docs) {
        const data = d.data();
        if (data.ownerId && data.createdAt) {
          docMetaCache.set(cacheKey(colName, d.id), {
            ownerId: data.ownerId,
            createdAt: data.createdAt
          });
        }
        results.push({ docId: d.id, data });
      }

      if (snap.docs.length < pageSize) break;
      lastDoc = snap.docs[snap.docs.length - 1];
    }

    return results;
  } catch (error) {
    if (isQuotaExceededError(error)) {
      recordFirestoreUsage({ quotaExceeded: true });
    }
    handleFirestoreError(error, OperationType.LIST, colName);
  }
}

export async function loadWorkspaceFromFirestore(fbUser: FirebaseUser): Promise<CloudWorkspaceSnapshot> {
  const uid = fbUser.uid;
  await ensureUserDocuments(fbUser);
  const isAdminUser = await checkIsAdminUser(fbUser);

  const [
    wsDocs,
    prodDocs,
    orderDocs,
    gstDocs,
    poDocs,
    expDocs,
    logDocs,
    amzInvDocs,
    amzShipDocs,
    amzSaleDocs
  ] = await Promise.all([
    fetchCollection('workspace_state', uid, isAdminUser, 10),
    fetchCollection('products', uid, isAdminUser, 500),
    fetchCollection('orders', uid, isAdminUser, 1000),
    fetchPaginatedCollection('gst_records', uid, isAdminUser, 1000, 10),
    fetchCollection('purchase_orders', uid, isAdminUser, 500),
    fetchCollection('expenses', uid, isAdminUser, 1000),
    fetchCollection('stock_logs', uid, isAdminUser, 500),
    fetchCollection('amazon_inventory', uid, isAdminUser, 500),
    fetchCollection('amazon_shipments', uid, isAdminUser, 500),
    fetchCollection('amazon_sales', uid, isAdminUser, 1000)
  ]);

  recordFirestoreUsage({ markSync: true });

  const products: Product[] = prodDocs.map(({ docId, data }) => ({
    id: data.skuId || docId,
    name: data.name || '',
    category: data.category || '',
    price: safeNum(data.price),
    costPrice: safeNum(data.costPrice),
    stock: safeNum(data.stock),
    description: data.description || '',
    gstRate: safeNum(data.gstRate, 18),
    hsnCode: data.hsnCode || '',
    watts: data.watts || ''
  }));

  const orders: Order[] = orderDocs.map(({ docId, data }) => ({
    id: data.orderKey || docId,
    serialNumber: data.serialNumber || '',
    customerName: data.customerName || '',
    customerEmail: data.customerEmail || '',
    customerPhone: data.customerPhone || '',
    customerAddress: data.customerAddress || '',
    customerGstin: data.customerGstin || '',
    customerState: data.customerState || '',
    date: data.date || '',
    items: Array.isArray(data.items) ? data.items : [],
    subtotal: safeNum(data.subtotal),
    cgst: safeNum(data.cgst),
    sgst: safeNum(data.sgst),
    igst: safeNum(data.igst),
    totalTax: safeNum(data.totalTax),
    totalAmount: safeNum(data.totalAmount),
    status: data.status || 'Pending',
    notes: data.notes || '',
    natureOfSale: data.natureOfSale || 'In-house',
    platform: data.platform || ''
  }));

  const gstMtrRecords: GstMtrRecord[] = gstDocs.map(({ docId, data }) => mapGstDocToRecord(docId, data));

  const allPos: (PurchaseOrder & { _pending?: boolean })[] = poDocs.map(({ docId, data }) => ({
    id: data.poKey || docId,
    supplierName: data.supplierName || '',
    country: data.country || '',
    natureOfPurchase: data.natureOfPurchase || 'Stock',
    invoiceRef: data.invoiceRef || '',
    date: data.date || '',
    items: Array.isArray(data.items) ? data.items : [],
    currency: data.currency || 'USD',
    exchangeRate: safeNum(data.exchangeRate, 1),
    extraFee: safeNum(data.extraFee),
    extraFeeRemarks: data.extraFeeRemarks || '',
    depositAmount: safeNum(data.depositAmount),
    remainingBalance: safeNum(data.remainingBalance),
    totalForeignAmount: safeNum(data.totalForeignAmount),
    investmentInr: safeNum(data.investmentInr),
    totalQuantity: safeNum(data.totalQuantity),
    status: data.status || 'Logged',
    _pending: Boolean(data.isPendingReview)
  }));

  const pendingInventory = allPos
    .filter(p => p._pending && p.status === 'Logged')
    .map(({ _pending, ...rest }) => rest);
  const purchaseOrders = allPos.map(({ _pending, ...rest }) => rest);

  const expenses: Expense[] = expDocs.map(({ docId, data }) => ({
    id: docId,
    date: data.date || '',
    category: data.category || '',
    amount: safeNum(data.amount),
    description: data.description || '',
    staffName: data.staffName || ''
  }));

  const stockLogs: StockLog[] = logDocs.map(({ docId, data }) => ({
    id: docId,
    productId: data.productId || '',
    productName: data.productName || '',
    change: safeNum(data.change),
    type: data.type || 'Manual Adjustment',
    timestamp: data.timestamp || '',
    referenceId: data.referenceId || '',
    staffName: data.staffName || ''
  }));

  const amazonInventory: AmazonInventory[] = amzInvDocs.map(({ docId, data }) => ({
    productId: data.productId || docId,
    productName: data.productName || '',
    fbaStock: safeNum(data.fbaStock),
    lastSync: data.lastSync || ''
  }));

  const amazonShipments: AmazonFBAShipment[] = amzShipDocs.map(({ docId, data }) => ({
    id: docId,
    date: data.date || '',
    productId: data.productId || '',
    productName: data.productName || '',
    quantity: safeNum(data.quantity),
    status: data.status || 'In Transit',
    referenceId: data.referenceId || '',
    staffName: data.staffName || ''
  }));

  const amazonSales: AmazonFBASale[] = amzSaleDocs.map(({ docId, data }) => ({
    id: docId,
    date: data.date || '',
    productId: data.productId || '',
    productName: data.productName || '',
    quantity: safeNum(data.quantity),
    sellingPrice: safeNum(data.sellingPrice),
    costPrice: safeNum(data.costPrice),
    gstRate: safeNum(data.gstRate, 18),
    gstAmount: safeNum(data.gstAmount),
    fbaFee: safeNum(data.fbaFee),
    profit: safeNum(data.profit),
    settlementId: data.settlementId || '',
    status: data.status || 'Sold'
  }));

  let companyConfig: CompanyConfig | undefined;
  let lowStockThreshold: number | undefined;
  let supplierMappings: SupplierMapping[] | undefined;
  let wattMappings: WattMapping[] | undefined;

  const mainWs = wsDocs.find(w => w.docId === 'company_main') || wsDocs[0];
  if (mainWs) {
    const d = mainWs.data;
    companyConfig = {
      name: d.name || '',
      address: d.address || '',
      gstin: d.gstin || '',
      phone: d.phone || '',
      email: d.email || '',
      tagline: d.tagline || '',
      stateCode: d.stateCode || '',
      invoiceSequence: safeNum(d.invoiceSequence, 1001),
      bankName: d.bankName || '',
      bankIfsc: d.bankIfsc || '',
      bankAccountNo: d.bankAccountNo || '',
      bankAccountHolder: d.bankAccountHolder || ''
    };
    lowStockThreshold = safeNum(d.lowStockThreshold, 500);
    supplierMappings = Array.isArray(d.supplierMappings) ? d.supplierMappings : [];
    wattMappings = Array.isArray(d.wattMappings) ? d.wattMappings : [];
  }

  return {
    products,
    orders,
    gstMtrRecords,
    purchaseOrders,
    pendingInventory,
    expenses,
    stockLogs,
    amazonInventory,
    amazonShipments,
    amazonSales,
    companyConfig,
    lowStockThreshold,
    supplierMappings,
    wattMappings
  };
}

function mapGstDocToRecord(docId: string, data: DocumentData): GstMtrRecord {
  return {
    id: data.recordKey || docId,
    segment: data.segment === 'B2B' ? 'B2B' : 'B2C',
    sellerGstin: data.sellerGstin || '',
    invoiceNumber: data.invoiceNumber || '',
    invoiceDate: data.invoiceDate || '',
    orderDate: data.orderDate || '',
    shipmentDate: data.shipmentDate || '',
    dateKey: data.dateKey || '',
    monthKey: data.monthKey || '',
    transactionType: data.transactionType || 'Shipment',
    orderId: data.orderId || '',
    shipmentId: data.shipmentId || '',
    shipmentItemId: data.shipmentItemId || '',
    quantity: safeNum(data.quantity),
    itemDescription: data.itemDescription || '',
    productLabel: data.productLabel || '',
    asin: data.asin || '',
    hsnSac: data.hsnSac || '',
    sku: data.sku || '',
    shipToCity: data.shipToCity || '',
    shipToState: data.shipToState || 'Unknown',
    shipToPostalCode: data.shipToPostalCode || '',
    invoiceAmount: safeNum(data.invoiceAmount),
    taxExclusiveGross: safeNum(data.taxExclusiveGross),
    totalTaxAmount: safeNum(data.totalTaxAmount),
    cgstTax: safeNum(data.cgstTax),
    sgstTax: safeNum(data.sgstTax),
    igstTax: safeNum(data.igstTax),
    utgstTax: safeNum(data.utgstTax),
    warehouseId: data.warehouseId || '',
    fulfillmentChannel: data.fulfillmentChannel || 'Unknown',
    paymentMethodCode: data.paymentMethodCode || '',
    billToCity: data.billToCity || '',
    billToState: data.billToState || '',
    billToPostalCode: data.billToPostalCode || '',
    customerBillToGstid: data.customerBillToGstid || '',
    customerShipToGstid: data.customerShipToGstid || '',
    buyerName: data.buyerName || '',
    creditNoteNo: data.creditNoteNo || '',
    creditNoteDate: data.creditNoteDate || '',
    sourceFileName: data.sourceFileName || ''
  };
}

function buildProductPayload(p: Product) {
  return stripUndefined({
    skuId: clampNonEmptyStr(p.id, 80, 'SKU'),
    name: clampNonEmptyStr(p.name, 200, 'Unnamed Product'),
    category: clampStr(p.category, 80),
    price: safeNum(p.price),
    costPrice: safeNum(p.costPrice),
    stock: safeNum(p.stock),
    description: clampStr(p.description || '', 500),
    gstRate: safeNum(p.gstRate, 18),
    hsnCode: clampStr(p.hsnCode || '', 24),
    watts: clampStr(p.watts || '', 32)
  });
}

function buildOrderPayload(o: Order) {
  return stripUndefined({
    orderKey: clampNonEmptyStr(o.id, 80, 'ORD'),
    serialNumber: clampStr(o.serialNumber || '', 64),
    customerName: clampNonEmptyStr(o.customerName, 160, 'Walk-in Customer'),
    customerEmail: clampStr(o.customerEmail || '', 160),
    customerPhone: clampStr(o.customerPhone || '', 40),
    customerAddress: clampStr(o.customerAddress || '', 400),
    customerGstin: clampStr(o.customerGstin || '', 32),
    customerState: clampStr(o.customerState || '', 80),
    date: clampStr(o.date, 40),
    items: (o.items || []).slice(0, 100).map(item => stripUndefined({ ...item })),
    subtotal: safeNum(o.subtotal),
    cgst: safeNum(o.cgst),
    sgst: safeNum(o.sgst),
    igst: safeNum(o.igst),
    totalTax: safeNum(o.totalTax),
    totalAmount: safeNum(o.totalAmount),
    status: o.status,
    notes: clampStr(o.notes || '', 500),
    natureOfSale: o.natureOfSale || 'In-house',
    platform: clampStr(o.platform || '', 80)
  });
}

function buildGstRecordPayload(r: GstMtrRecord) {
  return stripUndefined({
    recordKey: clampNonEmptyStr(r.id, 240, 'gst_row'),
    segment: r.segment,
    sellerGstin: clampStr(r.sellerGstin || '', 32),
    invoiceNumber: clampStr(r.invoiceNumber || '', 80),
    invoiceDate: clampStr(r.invoiceDate || '', 40),
    orderDate: clampStr(r.orderDate || '', 40),
    shipmentDate: clampStr(r.shipmentDate || '', 40),
    dateKey: clampStr(r.dateKey || '', 20),
    monthKey: clampStr(r.monthKey || '', 10),
    transactionType: r.transactionType,
    orderId: clampStr(r.orderId || '', 80),
    shipmentId: clampStr(r.shipmentId || '', 80),
    shipmentItemId: clampStr(r.shipmentItemId || '', 80),
    quantity: safeNum(r.quantity),
    itemDescription: clampStr(r.itemDescription || '', 500),
    productLabel: clampNonEmptyStr(r.productLabel, 160, 'Unknown Item'),
    asin: clampStr(r.asin || '', 40),
    hsnSac: clampStr(r.hsnSac || '', 24),
    sku: clampStr(r.sku || '', 80),
    shipToCity: clampStr(r.shipToCity || '', 100),
    shipToState: clampNonEmptyStr(r.shipToState, 100, 'Unknown'),
    shipToPostalCode: clampStr(r.shipToPostalCode || '', 24),
    invoiceAmount: safeNum(r.invoiceAmount),
    taxExclusiveGross: safeNum(r.taxExclusiveGross),
    totalTaxAmount: safeNum(r.totalTaxAmount),
    cgstTax: safeNum(r.cgstTax),
    sgstTax: safeNum(r.sgstTax),
    igstTax: safeNum(r.igstTax),
    utgstTax: safeNum(r.utgstTax),
    warehouseId: clampStr(r.warehouseId || '', 40),
    fulfillmentChannel: clampStr(r.fulfillmentChannel || 'Unknown', 40),
    paymentMethodCode: clampStr(r.paymentMethodCode || '', 40),
    billToCity: clampStr(r.billToCity || '', 100),
    billToState: clampStr(r.billToState || '', 100),
    billToPostalCode: clampStr(r.billToPostalCode || '', 24),
    customerBillToGstid: clampStr(r.customerBillToGstid || '', 32),
    customerShipToGstid: clampStr(r.customerShipToGstid || '', 32),
    buyerName: clampStr(r.buyerName || '', 200),
    creditNoteNo: clampStr(r.creditNoteNo || '', 80),
    creditNoteDate: clampStr(r.creditNoteDate || '', 40),
    sourceFileName: clampStr(r.sourceFileName || '', 160)
  });
}

function buildPurchaseOrderPayload(po: PurchaseOrder, isPendingReview: boolean) {
  return stripUndefined({
    poKey: clampStr(po.id, 80, 'PO'),
    supplierName: clampStr(po.supplierName, 160),
    country: clampStr(po.country || '', 80),
    natureOfPurchase: po.natureOfPurchase,
    invoiceRef: clampStr(po.invoiceRef || '', 80),
    date: clampStr(po.date, 40),
    items: (po.items || []).slice(0, 100).map(item => stripUndefined({ ...item })),
    currency: po.currency,
    exchangeRate: safeNum(po.exchangeRate, 1),
    extraFee: safeNum(po.extraFee),
    extraFeeRemarks: clampStr(po.extraFeeRemarks || '', 200),
    depositAmount: safeNum(po.depositAmount),
    remainingBalance: safeNum(po.remainingBalance),
    totalForeignAmount: safeNum(po.totalForeignAmount),
    investmentInr: safeNum(po.investmentInr),
    totalQuantity: safeNum(po.totalQuantity),
    status: po.status,
    isPendingReview
  });
}

async function upsertDoc(colName: string, rawId: string, fields: Record<string, any>): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !auth.currentUser?.emailVerified) return;

  const docId = toFirestoreDocId(rawId);
  const docRef = doc(db, colName, docId);
  const key = cacheKey(colName, docId);
  const existingMeta = docMetaCache.get(key);

  try {
    if (existingMeta) {
      await updateDoc(docRef, {
        ...fields,
        updatedAt: serverTimestamp()
      });
    } else {
      const snap = await getDoc(docRef);
      recordFirestoreUsage({ reads: 1 });
      if (snap.exists()) {
        const d = snap.data();
        docMetaCache.set(key, { ownerId: d.ownerId, createdAt: d.createdAt });
        await updateDoc(docRef, {
          ...fields,
          updatedAt: serverTimestamp()
        });
      } else {
        await setDoc(docRef, {
          ...fields,
          ownerId: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
        docMetaCache.set(key, { ownerId: uid, createdAt: new Date() });
      }
    }
    recordFirestoreUsage({ writes: 1, markSync: true });
  } catch (error) {
    if (isQuotaExceededError(error)) {
      recordFirestoreUsage({ quotaExceeded: true });
    }
    handleFirestoreError(error, existingMeta ? OperationType.UPDATE : OperationType.WRITE, `${colName}/${docId}`);
  }
}

async function removeDoc(colName: string, rawId: string): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !auth.currentUser?.emailVerified) return;

  const docId = toFirestoreDocId(rawId);
  const docRef = doc(db, colName, docId);
  try {
    await deleteDoc(docRef);
    docMetaCache.delete(cacheKey(colName, docId));
    recordFirestoreUsage({ deletes: 1, writes: 1, markSync: true });
  } catch (error) {
    if (isQuotaExceededError(error)) {
      recordFirestoreUsage({ quotaExceeded: true });
    }
    handleFirestoreError(error, OperationType.DELETE, `${colName}/${docId}`);
  }
}

export async function syncProductToFirestore(p: Product, oldId?: string): Promise<void> {
  if (oldId && oldId !== p.id) {
    await removeDoc('products', oldId);
  }
  await upsertDoc('products', p.id, buildProductPayload(p));
}

export async function deleteProductFromFirestore(productId: string): Promise<void> {
  await removeDoc('products', productId);
}

export async function syncOrderToFirestore(order: Order): Promise<void> {
  await upsertDoc('orders', order.id, buildOrderPayload(order));
}

export async function deleteOrderFromFirestore(orderId: string): Promise<void> {
  await removeDoc('orders', orderId);
}

export async function syncWorkspaceConfigToFirestore(
  config: CompanyConfig,
  lowStockThreshold: number,
  supplierMappings: SupplierMapping[],
  wattMappings: WattMapping[]
): Promise<void> {
  await upsertDoc(
    'workspace_state',
    'company_main',
    stripUndefined({
      name: clampStr(config.name, 160),
      address: clampStr(config.address || '', 400),
      gstin: clampStr(config.gstin, 32),
      phone: clampStr(config.phone || '', 40),
      email: clampStr(config.email || '', 160),
      tagline: clampStr(config.tagline || '', 200),
      stateCode: clampStr(config.stateCode || '', 10),
      invoiceSequence: safeNum(config.invoiceSequence, 1001),
      lowStockThreshold: safeNum(lowStockThreshold, 500),
      bankName: clampStr(config.bankName || '', 120),
      bankIfsc: clampStr(config.bankIfsc || '', 32),
      bankAccountNo: clampStr(config.bankAccountNo || '', 40),
      bankAccountHolder: clampStr(config.bankAccountHolder || '', 120),
      supplierMappings: (supplierMappings || []).slice(0, 200).map(m => stripUndefined({ ...m })),
      wattMappings: (wattMappings || []).slice(0, 200).map(m => stripUndefined({ ...m }))
    })
  );
}

export async function syncPurchaseOrderToFirestore(po: PurchaseOrder, isPendingReview: boolean): Promise<void> {
  await upsertDoc('purchase_orders', po.id, buildPurchaseOrderPayload(po, isPendingReview));
}

export async function deletePurchaseOrderFromFirestore(poId: string): Promise<void> {
  await removeDoc('purchase_orders', poId);
}

export async function syncExpenseToFirestore(exp: Expense): Promise<void> {
  await upsertDoc(
    'expenses',
    exp.id,
    stripUndefined({
      date: clampStr(exp.date, 40),
      category: clampStr(exp.category, 80),
      amount: safeNum(exp.amount),
      description: clampStr(exp.description || '', 400),
      staffName: clampStr(exp.staffName, 120)
    })
  );
}

export async function deleteExpenseFromFirestore(expenseId: string): Promise<void> {
  await removeDoc('expenses', expenseId);
}

export async function syncStockLogToFirestore(log: StockLog): Promise<void> {
  await upsertDoc(
    'stock_logs',
    log.id,
    stripUndefined({
      productId: clampStr(log.productId, 80),
      productName: clampStr(log.productName, 200),
      change: safeNum(log.change),
      type: log.type,
      timestamp: clampStr(log.timestamp, 40),
      referenceId: clampStr(log.referenceId || '', 120),
      staffName: clampStr(log.staffName || '', 120)
    })
  );
}

export async function syncAmazonInventoryToFirestore(inv: AmazonInventory): Promise<void> {
  await upsertDoc(
    'amazon_inventory',
    inv.productId,
    stripUndefined({
      productId: clampStr(inv.productId, 80),
      productName: clampStr(inv.productName, 200),
      fbaStock: safeNum(inv.fbaStock),
      lastSync: clampStr(inv.lastSync, 40)
    })
  );
}

export async function syncAmazonShipmentToFirestore(ship: AmazonFBAShipment): Promise<void> {
  await upsertDoc(
    'amazon_shipments',
    ship.id,
    stripUndefined({
      date: clampStr(ship.date, 40),
      productId: clampStr(ship.productId, 80),
      productName: clampStr(ship.productName, 200),
      quantity: safeNum(ship.quantity),
      status: ship.status,
      referenceId: clampStr(ship.referenceId, 120),
      staffName: clampStr(ship.staffName || '', 120)
    })
  );
}

export async function syncAmazonSaleToFirestore(sale: AmazonFBASale): Promise<void> {
  await upsertDoc(
    'amazon_sales',
    sale.id,
    stripUndefined({
      date: clampStr(sale.date, 40),
      productId: clampStr(sale.productId, 80),
      productName: clampStr(sale.productName, 200),
      quantity: safeNum(sale.quantity),
      sellingPrice: safeNum(sale.sellingPrice),
      costPrice: safeNum(sale.costPrice),
      gstRate: safeNum(sale.gstRate, 18),
      gstAmount: safeNum(sale.gstAmount),
      fbaFee: safeNum(sale.fbaFee),
      profit: safeNum(sale.profit),
      settlementId: clampStr(sale.settlementId || '', 120),
      status: sale.status
    })
  );
}

/**
 * Retrieves all GST B2B & B2C records directly from Firestore and refreshes docMetaCache.
 */
export async function fetchGstRecordsFromFirestore(fbUser: FirebaseUser): Promise<GstMtrRecord[]> {
  if (!fbUser.emailVerified) {
    throw new Error('Verified Google Firebase account required to retrieve GST records.');
  }
  const isAdminUser = await checkIsAdminUser(fbUser);
  const docs = await fetchPaginatedCollection('gst_records', fbUser.uid, isAdminUser, 1000, 15);
  recordFirestoreUsage({ markSync: true });
  return docs.map(({ docId, data }) => mapGstDocToRecord(docId, data));
}

/**
 * Fetches GST records for a set of monthKeys (YYYY-MM) directly from Firestore.
 */
async function fetchGstDocIdsForMonths(
  fbUser: FirebaseUser,
  monthKeys: string[]
): Promise<Set<string>> {
  const existingDocIds = new Set<string>();
  const isAdminUser = await checkIsAdminUser(fbUser);
  const colRef = collection(db, 'gst_records');

  for (const ym of monthKeys) {
    if (!ym) continue;
    try {
      const q: Query<DocumentData> = isAdminUser
        ? query(colRef, where('monthKey', '==', ym), limit(5000))
        : query(colRef, where('ownerId', '==', fbUser.uid), where('monthKey', '==', ym), limit(5000));
      const snap = await getDocs(q);
      recordFirestoreUsage({ reads: Math.max(1, snap.size) });
      for (const d of snap.docs) {
        existingDocIds.add(d.id);
        const data = d.data();
        if (data.ownerId && data.createdAt) {
          docMetaCache.set(cacheKey('gst_records', d.id), {
            ownerId: data.ownerId,
            createdAt: data.createdAt
          });
        }
      }
    } catch (error) {
      if (isQuotaExceededError(error)) {
        recordFirestoreUsage({ quotaExceeded: true });
      }
      handleFirestoreError(error, OperationType.LIST, 'gst_records');
    }
  }
  return existingDocIds;
}

export interface GstDbSyncResult {
  inserted: number;
  updated: number;
  skipped: number;
}

/**
 * Batch-inserts new GST MTR records directly into Firestore and safely updates
 * any already-existing documents (respecting immutable createdAt & ownerId rules).
 */
export async function batchSyncNewGstRecordsToFirestore(
  records: GstMtrRecord[],
  options?: { updateExisting?: boolean }
): Promise<number> {
  const res = await upsertGstRecordsToFirestore(records, options);
  return res.inserted + res.updated;
}

export async function upsertGstRecordsToFirestore(
  records: GstMtrRecord[],
  options?: { updateExisting?: boolean }
): Promise<GstDbSyncResult> {
  const fbUser = auth.currentUser;
  const uid = fbUser?.uid;
  if (!fbUser || !uid || !fbUser.emailVerified) {
    throw new Error('Sign in with Google Firebase to insert GST records into the database.');
  }
  if (records.length === 0) {
    return { inserted: 0, updated: 0, skipped: 0 };
  }

  const isAdminUser = await checkIsAdminUser(fbUser);

  // Ensure docMetaCache knows about any records already in Firestore for the uploaded months
  const monthsToCheck = Array.from(
    new Set(records.map(r => r.monthKey || (r.dateKey ? r.dateKey.slice(0, 7) : '')).filter(Boolean))
  );
  const uncachedMonths = monthsToCheck.filter(ym =>
    records.some(r => {
      const rYm = r.monthKey || (r.dateKey ? r.dateKey.slice(0, 7) : '');
      return rYm === ym && !docMetaCache.has(cacheKey('gst_records', toFirestoreDocId(r.id)));
    })
  );
  if (uncachedMonths.length > 0) {
    await fetchGstDocIdsForMonths(fbUser, uncachedMonths);
  }

  const toCreate: { docId: string; record: GstMtrRecord }[] = [];
  const toUpdate: { docId: string; record: GstMtrRecord }[] = [];
  let skipped = 0;

  for (const r of records) {
    const docId = toFirestoreDocId(r.id);
    const meta = docMetaCache.get(cacheKey('gst_records', docId));
    if (!meta) {
      toCreate.push({ docId, record: r });
    } else if (options?.updateExisting) {
      toUpdate.push({ docId, record: r });
    } else {
      skipped++;
    }
  }

  const CHUNK_SIZE = 400;
  let inserted = 0;
  let updated = 0;

  try {
    for (let i = 0; i < toCreate.length; i += CHUNK_SIZE) {
      const chunk = toCreate.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const { docId, record } of chunk) {
        const docRef = doc(db, 'gst_records', docId);
        batch.set(docRef, {
          ...buildGstRecordPayload(record),
          ownerId: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
      }
      await batch.commit();
      for (const { docId } of chunk) {
        docMetaCache.set(cacheKey('gst_records', docId), {
          ownerId: uid,
          createdAt: new Date()
        });
      }
      inserted += chunk.length;
      recordFirestoreUsage({ writes: chunk.length, markSync: true });
    }

    for (let i = 0; i < toUpdate.length; i += CHUNK_SIZE) {
      const chunk = toUpdate.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const { docId, record } of chunk) {
        const docRef = doc(db, 'gst_records', docId);
        const payload = buildGstRecordPayload(record);
        if (isAdminUser) {
          batch.update(docRef, {
            ...payload,
            updatedAt: serverTimestamp()
          });
        } else {
          batch.update(docRef, {
            productLabel: payload.productLabel,
            sourceFileName: payload.sourceFileName,
            updatedAt: serverTimestamp()
          });
        }
      }
      await batch.commit();
      updated += chunk.length;
      recordFirestoreUsage({ writes: chunk.length, markSync: true });
    }

    return { inserted, updated, skipped };
  } catch (error) {
    if (isQuotaExceededError(error)) {
      recordFirestoreUsage({ quotaExceeded: true });
    }
    handleFirestoreError(error, OperationType.WRITE, 'gst_records');
  }
}

export async function deleteGstRecordsByMonthFromFirestore(
  fbUser: FirebaseUser,
  yearMonth: string,
  segment?: GstCustomerSegment,
  knownLocalRecords: GstMtrRecord[] = []
): Promise<number> {
  if (!fbUser.emailVerified) {
    throw new Error('Verified Google Firebase account required to delete GST records.');
  }
  const isAdminUser = await checkIsAdminUser(fbUser);
  const colRef = collection(db, 'gst_records');

  const docIdsToDelete = new Set<string>();

  try {
    const q: Query<DocumentData> = isAdminUser
      ? query(colRef, where('monthKey', '==', yearMonth), limit(5000))
      : query(colRef, where('ownerId', '==', fbUser.uid), where('monthKey', '==', yearMonth), limit(5000));
    const snap = await getDocs(q);
    recordFirestoreUsage({ reads: Math.max(1, snap.size) });
    for (const d of snap.docs) {
      const data = d.data();
      if (!segment || data.segment === segment) {
        docIdsToDelete.add(d.id);
      }
    }
  } catch (error) {
    if (isQuotaExceededError(error)) {
      recordFirestoreUsage({ quotaExceeded: true });
    }
    handleFirestoreError(error, OperationType.LIST, 'gst_records');
  }

  for (const r of knownLocalRecords) {
    const ym = r.monthKey || (r.dateKey ? r.dateKey.slice(0, 7) : '');
    if (ym === yearMonth && (!segment || r.segment === segment)) {
      docIdsToDelete.add(toFirestoreDocId(r.id));
    }
  }

  const allIds = Array.from(docIdsToDelete);
  if (allIds.length === 0) return 0;

  const CHUNK_SIZE = 400;
  let deleted = 0;
  try {
    for (let i = 0; i < allIds.length; i += CHUNK_SIZE) {
      const chunk = allIds.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const docId of chunk) {
        batch.delete(doc(db, 'gst_records', docId));
      }
      await batch.commit();
      for (const docId of chunk) {
        docMetaCache.delete(cacheKey('gst_records', docId));
      }
      deleted += chunk.length;
      recordFirestoreUsage({ deletes: chunk.length, writes: chunk.length, markSync: true });
    }
    return deleted;
  } catch (error) {
    if (isQuotaExceededError(error)) {
      recordFirestoreUsage({ quotaExceeded: true });
    }
    handleFirestoreError(error, OperationType.DELETE, 'gst_records');
  }
}

export async function clearAllGstRecordsFromFirestore(records: GstMtrRecord[]): Promise<number> {
  const fbUser = auth.currentUser;
  const uid = fbUser?.uid;
  if (!fbUser || !uid || !fbUser.emailVerified) return 0;

  const isAdminUser = await checkIsAdminUser(fbUser);
  const allIds = new Set<string>(records.map(r => toFirestoreDocId(r.id)));

  // Also query Firestore directly so any records not currently in memory are cleared too
  const dbDocs = await fetchPaginatedCollection('gst_records', uid, isAdminUser, 1000, 15);
  for (const d of dbDocs) {
    allIds.add(d.docId);
  }

  const ids = Array.from(allIds);
  if (ids.length === 0) return 0;

  const CHUNK_SIZE = 400;
  let deleted = 0;
  try {
    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
      const chunk = ids.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const docId of chunk) {
        batch.delete(doc(db, 'gst_records', docId));
      }
      await batch.commit();
      for (const docId of chunk) {
        docMetaCache.delete(cacheKey('gst_records', docId));
      }
      deleted += chunk.length;
      recordFirestoreUsage({ deletes: chunk.length, writes: chunk.length, markSync: true });
    }
    return deleted;
  } catch (error) {
    if (isQuotaExceededError(error)) {
      recordFirestoreUsage({ quotaExceeded: true });
    }
    handleFirestoreError(error, OperationType.DELETE, 'gst_records');
  }
}

export async function clearStockLogsFromFirestore(logs: StockLog[]): Promise<number> {
  const uid = auth.currentUser?.uid;
  if (!uid || !auth.currentUser?.emailVerified || logs.length === 0) return 0;

  const CHUNK_SIZE = 400;
  let deleted = 0;
  try {
    for (let i = 0; i < logs.length; i += CHUNK_SIZE) {
      const chunk = logs.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const l of chunk) {
        batch.delete(doc(db, 'stock_logs', toFirestoreDocId(l.id)));
      }
      await batch.commit();
      for (const l of chunk) {
        docMetaCache.delete(cacheKey('stock_logs', toFirestoreDocId(l.id)));
      }
      deleted += chunk.length;
      recordFirestoreUsage({ deletes: chunk.length, writes: chunk.length, markSync: true });
    }
    return deleted;
  } catch (error) {
    if (isQuotaExceededError(error)) {
      recordFirestoreUsage({ quotaExceeded: true });
    }
    handleFirestoreError(error, OperationType.DELETE, 'stock_logs');
  }
}

/**
 * Migrates all current browser/JSON data up to Firestore once on user request.
 */
export async function migrateAllLocalDataToFirestore(data: {
  products: Product[];
  orders: Order[];
  gstMtrRecords: GstMtrRecord[];
  purchaseOrders: PurchaseOrder[];
  pendingInventory: PurchaseOrder[];
  expenses: Expense[];
  amazonInventory: AmazonInventory[];
  amazonShipments: AmazonFBAShipment[];
  amazonSales: AmazonFBASale[];
  companyConfig: CompanyConfig;
  lowStockThreshold: number;
  supplierMappings: SupplierMapping[];
  wattMappings: WattMapping[];
}): Promise<number> {
  const uid = auth.currentUser?.uid;
  if (!uid || !auth.currentUser?.emailVerified) return 0;

  let totalOps = 0;
  await syncWorkspaceConfigToFirestore(
    data.companyConfig,
    data.lowStockThreshold,
    data.supplierMappings,
    data.wattMappings
  );
  totalOps++;

  const pendingIds = new Set(data.pendingInventory.map(p => p.id));

  const batchItems: { col: string; id: string; fields: Record<string, any> }[] = [
    ...data.products.map(p => ({ col: 'products', id: p.id, fields: buildProductPayload(p) })),
    ...data.orders.map(o => ({ col: 'orders', id: o.id, fields: buildOrderPayload(o) })),
    ...data.purchaseOrders.map(po => ({
      col: 'purchase_orders',
      id: po.id,
      fields: buildPurchaseOrderPayload(po, pendingIds.has(po.id))
    })),
    ...data.expenses.map(e => ({
      col: 'expenses',
      id: e.id,
      fields: stripUndefined({
        date: clampStr(e.date, 40),
        category: clampStr(e.category, 80),
        amount: safeNum(e.amount),
        description: clampStr(e.description || '', 400),
        staffName: clampStr(e.staffName, 120)
      })
    })),
    ...data.amazonInventory.map(inv => ({
      col: 'amazon_inventory',
      id: inv.productId,
      fields: stripUndefined({
        productId: clampStr(inv.productId, 80),
        productName: clampStr(inv.productName, 200),
        fbaStock: safeNum(inv.fbaStock),
        lastSync: clampStr(inv.lastSync, 40)
      })
    })),
    ...data.amazonShipments.map(s => ({
      col: 'amazon_shipments',
      id: s.id,
      fields: stripUndefined({
        date: clampStr(s.date, 40),
        productId: clampStr(s.productId, 80),
        productName: clampStr(s.productName, 200),
        quantity: safeNum(s.quantity),
        status: s.status,
        referenceId: clampStr(s.referenceId, 120),
        staffName: clampStr(s.staffName || '', 120)
      })
    })),
    ...data.amazonSales.map(s => ({
      col: 'amazon_sales',
      id: s.id,
      fields: stripUndefined({
        date: clampStr(s.date, 40),
        productId: clampStr(s.productId, 80),
        productName: clampStr(s.productName, 200),
        quantity: safeNum(s.quantity),
        sellingPrice: safeNum(s.sellingPrice),
        costPrice: safeNum(s.costPrice),
        gstRate: safeNum(s.gstRate, 18),
        gstAmount: safeNum(s.gstAmount),
        fbaFee: safeNum(s.fbaFee),
        profit: safeNum(s.profit),
        settlementId: clampStr(s.settlementId || '', 120),
        status: s.status
      })
    }))
  ];

  const CHUNK_SIZE = 350;
  try {
    for (let i = 0; i < batchItems.length; i += CHUNK_SIZE) {
      const chunk = batchItems.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const item of chunk) {
        const docId = toFirestoreDocId(item.id);
        const docRef = doc(db, item.col, docId);
        const existingMeta = docMetaCache.get(cacheKey(item.col, docId));
        if (existingMeta) {
          batch.update(docRef, { ...item.fields, updatedAt: serverTimestamp() });
        } else {
          batch.set(docRef, {
            ...item.fields,
            ownerId: uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });
          docMetaCache.set(cacheKey(item.col, docId), { ownerId: uid, createdAt: new Date() });
        }
      }
      await batch.commit();
      totalOps += chunk.length;
      recordFirestoreUsage({ writes: chunk.length, markSync: true });
    }
  } catch (error) {
    if (isQuotaExceededError(error)) {
      recordFirestoreUsage({ quotaExceeded: true });
    }
    handleFirestoreError(error, OperationType.WRITE, 'workspace_migration');
  }

  const gstWritten = await batchSyncNewGstRecordsToFirestore(data.gstMtrRecords);
  totalOps += gstWritten;
  return totalOps;
}
