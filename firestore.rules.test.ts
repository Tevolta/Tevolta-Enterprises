export interface DirtyDozenCase {
  name: string;
  collection: string;
  docId: string;
  payload: Record<string, unknown>;
  expectedResult: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    name: 'Shadow Field Injection on Product',
    collection: 'products',
    docId: 'SKU_TEST_1',
    payload: { ownerId: 'user_1', skuId: 'SKU_TEST_1', name: 'Flood Light', category: 'LED', price: 500, costPrice: 300, stock: 10, gstRate: 18, isVerified: true },
    expectedResult: 'PERMISSION_DENIED'
  },
  {
    name: 'Identity Spoofing on Order Create',
    collection: 'orders',
    docId: 'ORD_1',
    payload: { ownerId: 'attacker_uid', orderKey: 'ORD_1', serialNumber: 'TE/2026/1001', customerName: 'Acme', date: '2026-10-01', items: [], totalAmount: 100, status: 'Pending' },
    expectedResult: 'PERMISSION_DENIED'
  },
  {
    name: 'Self-Assigned Admin Role on User Profile',
    collection: 'users',
    docId: 'user_1',
    payload: { ownerId: 'user_1', displayName: 'Staff', role: 'admin', enabled: true },
    expectedResult: 'PERMISSION_DENIED'
  },
  {
    name: 'Direct Admin Registry Write by Non-Admin',
    collection: 'admins',
    docId: 'user_1',
    payload: { ownerId: 'user_1', email: 'staff@example.com' },
    expectedResult: 'PERMISSION_DENIED'
  },
  {
    name: 'ID Poisoning with Invalid Characters',
    collection: 'gst_records',
    docId: 'b2b|shipment|bad id',
    payload: { ownerId: 'user_1', recordKey: 'bad', segment: 'B2B', transactionType: 'Shipment', quantity: 1, productLabel: 'Test', shipToState: 'Karnataka', invoiceAmount: 500 },
    expectedResult: 'PERMISSION_DENIED'
  },
  {
    name: 'String Resource Exhaustion on Product Name',
    collection: 'products',
    docId: 'SKU_LONG',
    payload: { ownerId: 'user_1', skuId: 'SKU_LONG', name: 'X'.repeat(500), category: 'LED', price: 100, costPrice: 50, stock: 1, gstRate: 18 },
    expectedResult: 'PERMISSION_DENIED'
  },
  {
    name: 'Unbounded Items Array on Order',
    collection: 'orders',
    docId: 'ORD_BIG',
    payload: { ownerId: 'user_1', orderKey: 'ORD_BIG', serialNumber: 'TE/2026/1002', customerName: 'Bulk', date: '2026-10-01', items: Array.from({ length: 120 }, () => ({ name: 'Item' })), totalAmount: 1000, status: 'Pending' },
    expectedResult: 'PERMISSION_DENIED'
  },
  {
    name: 'Client-Forged Timestamp on Create',
    collection: 'expenses',
    docId: 'EXP_1',
    payload: { ownerId: 'user_1', date: '2026-10-01', category: 'Freight', amount: 250, staffName: 'Ravi', createdAt: '2026-01-01T00:00:00Z' },
    expectedResult: 'PERMISSION_DENIED'
  }
];
