
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, User as FirebaseUser } from 'firebase/auth';
import { ViewType, Product, Order, User, CompanyConfig, SupplierMapping, WattMapping, PurchaseOrder, OrderItem, AppNotification, Expense, StockLog, AmazonInventory, AmazonFBAShipment, AmazonFBASale, GstCustomerSegment, GstMtrRecord } from './types';
import { INITIAL_PRODUCTS, INITIAL_USERS, INITIAL_COMPANY_CONFIG } from './constants';
import Dashboard from './components/Dashboard';
import OrdersList from './components/OrdersList';
import GSTReports from './components/GSTReports';
import InventoryManager from './components/InventoryManager';
import OrderForm from './components/OrderForm';
import InvoiceView from './components/InvoiceView';
import Sidebar from './components/Sidebar';
import Header from './components/Header';
import AIAssistant from './components/AIAssistant';
import Settings from './components/Settings';
import SupplierManager from './components/SupplierManager';
import AdminUserManagement from './components/AdminUserManagement';
import UserProfile from './components/UserProfile';
import LoginPage from './components/LoginPage';
import ExpenseTracker from './components/ExpenseTracker';
import StockAuditLog from './components/StockAuditLog';
import AmazonSeller from './components/AmazonSeller';
import GstAnalytics from './components/GstAnalytics';
import { auth, googleProvider, isQuotaExceededError } from './services/firebase';
import { getQuotaStats, QuotaStats } from './services/firebaseQuotaTracker';
import {
  clearAllGstRecordsFromFirestore,
  clearDocMetaCache,
  clearStockLogsFromFirestore,
  deleteExpenseFromFirestore,
  deleteGstRecordsByMonthFromFirestore,
  deleteOrderFromFirestore,
  deleteProductFromFirestore,
  deletePurchaseOrderFromFirestore,
  fetchGstRecordsFromFirestore,
  isFirebaseAdminEmail,
  loadWorkspaceFromFirestore,
  migrateAllLocalDataToFirestore,
  syncAmazonInventoryToFirestore,
  syncAmazonSaleToFirestore,
  syncAmazonShipmentToFirestore,
  syncExpenseToFirestore,
  syncOrderToFirestore,
  syncProductToFirestore,
  syncPurchaseOrderToFirestore,
  syncStockLogToFirestore,
  syncWorkspaceConfigToFirestore,
  upsertGstRecordsToFirestore
} from './services/firestoreSyncService';

const APP_VERSION = 'v4.0.0-spark-cloud';

const App: React.FC = () => {
  const [user, setUser] = useState<User | null>(() => {
    const saved = sessionStorage.getItem('tevolta_active_user');
    return saved ? JSON.parse(saved) : null;
  });
  
  const [isCloudEnabled, setIsCloudEnabled] = useState<boolean>(() => {
    return localStorage.getItem('tevolta_cloud_enabled') === 'true';
  });

  const [users, setUsers] = useState<User[]>(() => {
    const saved = localStorage.getItem('tevolta_users');
    return saved ? JSON.parse(saved) : INITIAL_USERS;
  });
  const [products, setProducts] = useState<Product[]>(() => {
    const saved = localStorage.getItem('tevolta_products');
    const data = saved ? JSON.parse(saved) : INITIAL_PRODUCTS;
    return data.map((p: any) => ({ ...p, costPrice: p.costPrice || (p.price * 0.7) }));
  });
  const [orders, setOrders] = useState<Order[]>(() => {
    const saved = localStorage.getItem('tevolta_orders');
    return saved ? JSON.parse(saved) : [];
  });
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrder[]>(() => {
    const saved = localStorage.getItem('tevolta_purchase_history');
    return saved ? JSON.parse(saved) : [];
  });
  const [pendingInventory, setPendingInventory] = useState<PurchaseOrder[]>(() => {
    const saved = localStorage.getItem('tevolta_pending_inventory');
    return saved ? JSON.parse(saved) : [];
  });

  const [companyConfig, setCompanyConfig] = useState<CompanyConfig>(() => {
    const saved = localStorage.getItem('tevolta_company');
    const data = saved ? JSON.parse(saved) : INITIAL_COMPANY_CONFIG;
    if (data.invoiceSequence === undefined) data.invoiceSequence = 1001;
    return data;
  });
  const [supplierMappings, setSupplierMappings] = useState<SupplierMapping[]>(() => {
    const saved = localStorage.getItem('tevolta_mappings');
    return saved ? JSON.parse(saved) : [];
  });
  const [wattMappings, setWattMappings] = useState<WattMapping[]>(() => {
    const saved = localStorage.getItem('tevolta_watt_mappings');
    return saved ? JSON.parse(saved) : [];
  });
  const [lowStockThreshold, setLowStockThreshold] = useState(() => {
    const saved = localStorage.getItem('tevolta_threshold');
    return saved ? Number(saved) : 500;
  });
  const [expenses, setExpenses] = useState<Expense[]>(() => {
    const saved = localStorage.getItem('tevolta_expenses');
    return saved ? JSON.parse(saved) : [];
  });
  const [stockLogs, setStockLogs] = useState<StockLog[]>(() => {
    const saved = localStorage.getItem('tevolta_stock_logs');
    return saved ? JSON.parse(saved) : [];
  });

  const [amazonInventory, setAmazonInventory] = useState<AmazonInventory[]>(() => {
    const saved = localStorage.getItem('tevolta_amazon_inventory');
    return saved ? JSON.parse(saved) : [];
  });
  const [amazonShipments, setAmazonShipments] = useState<AmazonFBAShipment[]>(() => {
    const saved = localStorage.getItem('tevolta_amazon_shipments');
    return saved ? JSON.parse(saved) : [];
  });
  const [amazonSales, setAmazonSales] = useState<AmazonFBASale[]>(() => {
    const saved = localStorage.getItem('tevolta_amazon_sales');
    return saved ? JSON.parse(saved) : [];
  });
  const [gstMtrRecords, setGstMtrRecords] = useState<GstMtrRecord[]>(() => {
    if (localStorage.getItem('tevolta_cloud_enabled') === 'true') {
      return [];
    }
    const saved = localStorage.getItem('tevolta_gst_mtr_records');
    return saved ? JSON.parse(saved) : [];
  });

  const [currentView, setCurrentView] = useState<ViewType>(ViewType.DASHBOARD);
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [notification, setNotification] = useState<{ message: string, type: 'success' | 'error' | 'loading' } | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastOrderWasNew, setLastOrderWasNew] = useState(false);
  const [appNotifications, setAppNotifications] = useState<AppNotification[]>(() => {
    const saved = localStorage.getItem('tevolta_notifications');
    return saved ? JSON.parse(saved) : [];
  });

  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [quotaStats, setQuotaStats] = useState<QuotaStats>(() => getQuotaStats());

  const loadedCloudUid = useRef<string | null>(null);
  const inFlightCloudLoad = useRef<{ uid: string; token: symbol; promise: Promise<boolean> } | null>(null);
  const workspaceSyncTimeout = useRef<any>(null);

  const isAdmin = user?.role === 'admin' || isFirebaseAdminEmail(firebaseUser?.email);

  const gstRecordsRef = useRef<GstMtrRecord[]>(gstMtrRecords);
  useEffect(() => {
    gstRecordsRef.current = gstMtrRecords;
  }, [gstMtrRecords]);

  useEffect(() => {
    const safeSetItem = (key: string, val: string) => {
      try {
        localStorage.setItem(key, val);
      } catch (err) {
        console.warn(`Unable to persist ${key} to localStorage:`, err);
      }
    };
    safeSetItem('tevolta_users', JSON.stringify(users));
    safeSetItem('tevolta_products', JSON.stringify(products));
    safeSetItem('tevolta_orders', JSON.stringify(orders));
    safeSetItem('tevolta_purchase_history', JSON.stringify(purchaseOrders));
    safeSetItem('tevolta_pending_inventory', JSON.stringify(pendingInventory));
    safeSetItem('tevolta_company', JSON.stringify(companyConfig));
    safeSetItem('tevolta_mappings', JSON.stringify(supplierMappings));
    safeSetItem('tevolta_watt_mappings', JSON.stringify(wattMappings));
    safeSetItem('tevolta_threshold', lowStockThreshold.toString());
    safeSetItem('tevolta_cloud_enabled', isCloudEnabled.toString());
    safeSetItem('tevolta_notifications', JSON.stringify(appNotifications));
    safeSetItem('tevolta_expenses', JSON.stringify(expenses));
    safeSetItem('tevolta_stock_logs', JSON.stringify(stockLogs));
    safeSetItem('tevolta_amazon_inventory', JSON.stringify(amazonInventory));
    safeSetItem('tevolta_amazon_shipments', JSON.stringify(amazonShipments));
    safeSetItem('tevolta_amazon_sales', JSON.stringify(amazonSales));
    if (!firebaseUser || !firebaseUser.emailVerified) {
      safeSetItem('tevolta_gst_mtr_records', JSON.stringify(gstMtrRecords));
    } else {
      localStorage.removeItem('tevolta_gst_mtr_records');
    }
  }, [users, products, orders, purchaseOrders, pendingInventory, companyConfig, supplierMappings, wattMappings, lowStockThreshold, isCloudEnabled, appNotifications, expenses, stockLogs, amazonInventory, amazonShipments, amazonSales, gstMtrRecords, firebaseUser]);

  const addNotification = useCallback((title: string, message: string, type: 'info' | 'warning' | 'success' | 'error' = 'info', actionView?: ViewType, staffName?: string) => {
    const newNotif: AppNotification = {
      id: Math.random().toString(36).substr(2, 9),
      title,
      message,
      type,
      timestamp: new Date().toISOString(),
      isRead: false,
      actionView,
      staffName
    };
    setAppNotifications(prev => [newNotif, ...prev].slice(0, 50)); // Keep last 50
  }, []);

  const handleDismissNotification = useCallback((id: string) => {
    setAppNotifications(prev => prev.filter(n => n.id !== id));
  }, []);

  const formatCloudError = (error: unknown): string => {
    if (isQuotaExceededError(error)) {
      return 'Spark daily Firestore quota exceeded (resets midnight PT).';
    }
    const raw = error instanceof Error ? error.message : String(error);
    try {
      const parsed = JSON.parse(raw);
      if (parsed?.error) return String(parsed.error);
    } catch {
      // Plain error string
    }
    return raw;
  };

  const runCloudWrite = useCallback(async (op: () => Promise<void>) => {
    if (!firebaseUser || !firebaseUser.emailVerified) return;
    try {
      await op();
      setQuotaStats(getQuotaStats());
    } catch (error: any) {
      setQuotaStats(getQuotaStats());
      console.error('Firestore write error:', error);
      setNotification({ message: `Database error: ${formatCloudError(error)}`, type: 'error' });
    }
  }, [firebaseUser]);

  const logStockMovement = useCallback((productId: string, productName: string, change: number, type: StockLog['type'], referenceId: string) => {
    const newLog: StockLog = {
      id: Math.random().toString(36).substr(2, 9),
      productId,
      productName,
      change,
      type,
      timestamp: new Date().toISOString(),
      referenceId,
      staffName: user?.firstName || 'System'
    };
    setStockLogs(prev => [newLog, ...prev].slice(0, 500)); // Keep last 500 logs
    void runCloudWrite(() => syncStockLogToFirestore(newLog));
  }, [user, runCloudWrite]);

  const handleSendToFBA = useCallback((productId: string, quantity: number, referenceId: string) => {
    const product = products.find(p => p.id === productId);
    if (!product || product.stock < quantity) {
      setNotification({ message: 'Insufficient stock in main inventory', type: 'error' });
      return;
    }

    const updatedProduct = { ...product, stock: product.stock - quantity };
    setProducts(prev => prev.map(p => p.id === productId ? updatedProduct : p));
    logStockMovement(productId, product.name, -quantity, 'Manual Adjustment', `FBA Shipment: ${referenceId}`);

    const nowIso = new Date().toISOString();
    const existingInv = amazonInventory.find(i => i.productId === productId);
    const updatedInv: AmazonInventory = existingInv
      ? { ...existingInv, fbaStock: existingInv.fbaStock + quantity, lastSync: nowIso }
      : { productId, productName: product.name, fbaStock: quantity, lastSync: nowIso };

    setAmazonInventory(prev => {
      const existing = prev.find(i => i.productId === productId);
      if (existing) {
        return prev.map(i => i.productId === productId ? updatedInv : i);
      }
      return [...prev, updatedInv];
    });

    const newShipment: AmazonFBAShipment = {
      id: Math.random().toString(36).substr(2, 9),
      date: nowIso,
      productId,
      productName: product.name,
      quantity,
      status: 'In Transit',
      referenceId,
      staffName: user?.firstName || 'System'
    };
    setAmazonShipments(prev => [newShipment, ...prev]);

    void runCloudWrite(async () => {
      await syncProductToFirestore(updatedProduct);
      await syncAmazonInventoryToFirestore(updatedInv);
      await syncAmazonShipmentToFirestore(newShipment);
    });

    setNotification({ message: `Successfully sent ${quantity} units to FBA`, type: 'success' });
  }, [products, amazonInventory, logStockMovement, user, runCloudWrite]);

  const handleRecordFBASale = useCallback((saleData: Omit<AmazonFBASale, 'id' | 'profit' | 'gstAmount'>) => {
    const inv = amazonInventory.find(i => i.productId === saleData.productId);
    if (!inv || inv.fbaStock < saleData.quantity) {
      setNotification({ message: 'Insufficient stock in FBA inventory', type: 'error' });
      return;
    }

    const gstAmount = (saleData.sellingPrice * saleData.quantity * saleData.gstRate) / 100;
    const profit = (saleData.sellingPrice * saleData.quantity) - (saleData.costPrice * saleData.quantity) - gstAmount - saleData.fbaFee;

    const newSale: AmazonFBASale = {
      ...saleData,
      id: Math.random().toString(36).substr(2, 9),
      gstAmount,
      profit
    };

    const updatedInv: AmazonInventory = {
      ...inv,
      fbaStock: inv.fbaStock - saleData.quantity,
      lastSync: new Date().toISOString()
    };

    setAmazonInventory(prev => prev.map(i => i.productId === saleData.productId ? updatedInv : i));
    setAmazonSales(prev => [newSale, ...prev]);
    logStockMovement(saleData.productId, saleData.productName, -saleData.quantity, 'Sale', `Amazon FBA Sale: ${saleData.settlementId}`);

    void runCloudWrite(async () => {
      await syncAmazonInventoryToFirestore(updatedInv);
      await syncAmazonSaleToFirestore(newSale);
    });

    setNotification({ message: 'Amazon FBA sale recorded successfully', type: 'success' });
  }, [amazonInventory, logStockMovement, runCloudWrite]);

  // Low Stock Monitoring
  useEffect(() => {
    const lowStockItems = products.filter(p => p.stock < lowStockThreshold);
    if (lowStockItems.length > 0) {
      const alreadyNotified = appNotifications.some(n => n.title === 'Low Stock Alert' && !n.isRead);
      if (!alreadyNotified) {
        addNotification(
          'Low Stock Alert',
          `${lowStockItems.length} items are running below threshold. Please review inventory.`,
          'warning',
          ViewType.INVENTORY
        );
      }
    }
  }, [products, lowStockThreshold, addNotification, appNotifications]);

  const showToast = (message: string, type: 'success' | 'error' | 'loading' = 'success') => {
    setNotification({ message, type });
    if (type !== 'loading') {
      setTimeout(() => setNotification(null), 3000);
    }
  };

  const handleExportData = () => {
    const data = {
      users, products, orders, purchaseOrders, pendingInventory,
      companyConfig, supplierMappings, wattMappings, lowStockThreshold,
      gstMtrRecords,
      exportedAt: new Date().toISOString(),
      version: APP_VERSION
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `tevolta_backup_${new Date().toISOString().split('T')[0]}.json`;
    link.click();
    URL.revokeObjectURL(url);
    showToast("Local Backup Exported");
  };

  const handleImportData = (file: File) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = JSON.parse(e.target?.result as string);
        if (data.products && data.orders) {
          if (data.users) setUsers(data.users);
          setProducts(data.products);
          setOrders(data.orders);
          if (data.purchaseOrders) setPurchaseOrders(data.purchaseOrders);
          if (data.pendingInventory) setPendingInventory(data.pendingInventory);
          if (data.companyConfig) setCompanyConfig(data.companyConfig);
          if (data.supplierMappings) setSupplierMappings(data.supplierMappings);
          if (data.wattMappings) setWattMappings(data.wattMappings);
          if (data.lowStockThreshold) setLowStockThreshold(data.lowStockThreshold);
          if (Array.isArray(data.gstMtrRecords)) setGstMtrRecords(data.gstMtrRecords);
          showToast("Database Restored Successfully");
        } else {
          showToast("Invalid backup file", "error");
        }
      } catch (err) {
        showToast("Error reading file", "error");
      }
    };
    reader.readAsText(file);
  };

  const loadAndApplyFirestoreWorkspace = useCallback(async (fbUser: FirebaseUser): Promise<boolean> => {
    if (inFlightCloudLoad.current && inFlightCloudLoad.current.uid === fbUser.uid) {
      return inFlightCloudLoad.current.promise;
    }

    const token = Symbol();
    const loadPromise = (async () => {
      setIsSyncing(true);
      try {
        const cloud = await loadWorkspaceFromFirestore(fbUser);
        const workspaceInitializedInCloud = Boolean(
          cloud.companyConfig ||
          cloud.products.length > 0 ||
          cloud.orders.length > 0 ||
          cloud.gstMtrRecords.length > 0 ||
          cloud.purchaseOrders.length > 0 ||
          cloud.expenses.length > 0
        );
        if (cloud.products.length > 0 || workspaceInitializedInCloud) {
          setProducts(cloud.products);
        }
        setOrders(cloud.orders);
        setGstMtrRecords(cloud.gstMtrRecords);
        setPurchaseOrders(cloud.purchaseOrders);
        setPendingInventory(cloud.pendingInventory);
        setExpenses(cloud.expenses);
        setStockLogs(cloud.stockLogs);
        setAmazonInventory(cloud.amazonInventory);
        setAmazonShipments(cloud.amazonShipments);
        setAmazonSales(cloud.amazonSales);
        if (cloud.companyConfig) setCompanyConfig(cloud.companyConfig);
        if (cloud.lowStockThreshold !== undefined) setLowStockThreshold(cloud.lowStockThreshold);
        if (cloud.supplierMappings) setSupplierMappings(cloud.supplierMappings);
        if (cloud.wattMappings) setWattMappings(cloud.wattMappings);
        loadedCloudUid.current = fbUser.uid;
        setQuotaStats(getQuotaStats());
        return true;
      } catch (error) {
        console.error('Firestore load failed:', error);
        setQuotaStats(getQuotaStats());
        if (isQuotaExceededError(error)) {
          showToast('Spark daily quota exceeded. Try again after midnight PT.', 'error');
        } else {
          showToast('Unable to fetch Firestore data.', 'error');
        }
        return false;
      } finally {
        if (inFlightCloudLoad.current?.token === token) {
          inFlightCloudLoad.current = null;
        }
        setIsSyncing(false);
      }
    })();

    inFlightCloudLoad.current = { uid: fbUser.uid, token, promise: loadPromise };
    return loadPromise;
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      setFirebaseUser(fbUser);
      setAuthReady(true);
      if (fbUser && fbUser.emailVerified) {
        setIsCloudEnabled(true);
        sessionStorage.removeItem('tevolta_local_mode');
        if (!sessionStorage.getItem('tevolta_active_user')) {
          const nameParts = (fbUser.displayName || fbUser.email || 'Team Member').split(' ');
          const appUser: User = {
            id: fbUser.uid,
            username: fbUser.email || fbUser.uid,
            role: isFirebaseAdminEmail(fbUser.email) ? 'admin' : 'employee',
            firstName: nameParts[0] || 'Team',
            lastName: nameParts.slice(1).join(' ') || '',
            enabled: true,
            email: fbUser.email || ''
          };
          setUser(appUser);
          sessionStorage.setItem('tevolta_active_user', JSON.stringify(appUser));
        }
        if (loadedCloudUid.current !== fbUser.uid) {
          await loadAndApplyFirestoreWorkspace(fbUser);
        }
      } else if (!fbUser) {
        loadedCloudUid.current = null;
        inFlightCloudLoad.current = null;
        clearDocMetaCache();
      }
    });
    return () => unsubscribe();
  }, [loadAndApplyFirestoreWorkspace]);

  const handleConnectFirebaseCloud = async (): Promise<boolean> => {
    setIsSyncing(true);
    showToast('Connecting Google Firebase Cloud...', 'loading');
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      const fbUser = cred.user;
      setFirebaseUser(fbUser);
      sessionStorage.removeItem('tevolta_local_mode');
      setIsCloudEnabled(true);

      const nameParts = (fbUser.displayName || fbUser.email || 'Team Member').split(' ');
      const appUser: User = {
        id: fbUser.uid,
        username: fbUser.email || fbUser.uid,
        role: isFirebaseAdminEmail(fbUser.email) ? 'admin' : 'employee',
        firstName: nameParts[0] || 'Team',
        lastName: nameParts.slice(1).join(' ') || '',
        enabled: true,
        email: fbUser.email || ''
      };
      setUser(appUser);
      sessionStorage.setItem('tevolta_active_user', JSON.stringify(appUser));

      const loaded = await loadAndApplyFirestoreWorkspace(fbUser);
      if (!loaded) {
        return false;
      }
      showToast('Firebase Spark Cloud Connected');
      return true;
    } catch (error) {
      console.error('Firebase Google Sign-In Error:', error);
      showToast('Firebase sign-in failed.', 'error');
      return false;
    } finally {
      setIsSyncing(false);
    }
  };

  const handleSignOutFirebaseCloud = async (): Promise<void> => {
    await signOut(auth);
    loadedCloudUid.current = null;
    clearDocMetaCache();
    setFirebaseUser(null);
    setIsCloudEnabled(false);
    sessionStorage.setItem('tevolta_local_mode', 'true');
    showToast('Disconnected from Firebase Cloud (Local Mode Active)');
  };

  const handleRefreshFirestore = async (): Promise<void> => {
    if (!firebaseUser) {
      showToast('Sign in to Firebase Cloud first', 'error');
      return;
    }
    const ok = await loadAndApplyFirestoreWorkspace(firebaseUser);
    if (ok) showToast('Pulled latest records from Firestore');
  };

  const handlePushLocalToFirestore = async (): Promise<void> => {
    if (!firebaseUser) {
      showToast('Sign in to Firebase Cloud first', 'error');
      return;
    }
    setIsSyncing(true);
    showToast('Syncing local records to Firestore...', 'loading');
    try {
      const written = await migrateAllLocalDataToFirestore({
        products,
        orders,
        gstMtrRecords,
        purchaseOrders,
        pendingInventory,
        expenses,
        amazonInventory,
        amazonShipments,
        amazonSales,
        companyConfig,
        lowStockThreshold,
        supplierMappings,
        wattMappings
      });
      setQuotaStats(getQuotaStats());
      showToast(`Synced ${written} records to Firestore Spark Cloud`);
    } catch (error) {
      console.error('Firestore push failed:', error);
      setQuotaStats(getQuotaStats());
      showToast(
        isQuotaExceededError(error) ? 'Spark daily quota exceeded.' : 'Failed pushing data to Firestore.',
        'error'
      );
    } finally {
      setIsSyncing(false);
    }
  };

  useEffect(() => {
    if (!firebaseUser || !firebaseUser.emailVerified || loadedCloudUid.current !== firebaseUser.uid) return;
    if (workspaceSyncTimeout.current) clearTimeout(workspaceSyncTimeout.current);
    workspaceSyncTimeout.current = setTimeout(() => {
      void runCloudWrite(() =>
        syncWorkspaceConfigToFirestore(companyConfig, lowStockThreshold, supplierMappings, wattMappings)
      );
    }, 1500);
    return () => {
      if (workspaceSyncTimeout.current) clearTimeout(workspaceSyncTimeout.current);
    };
  }, [companyConfig, lowStockThreshold, supplierMappings, wattMappings, firebaseUser, runCloudWrite]);

  const handleImportGstMtrRecords = useCallback(async (incoming: GstMtrRecord[]) => {
    if (firebaseUser && firebaseUser.emailVerified) {
      setIsSyncing(true);
      try {
        const dbWrite = await upsertGstRecordsToFirestore(incoming, { updateExisting: true });
        const dbRecords = await fetchGstRecordsFromFirestore(firebaseUser);
        setGstMtrRecords(dbRecords);
        setQuotaStats(getQuotaStats());
        showToast(`Inserted ${dbWrite.inserted} & synced ${dbRecords.length} GST rows in Firestore`);
        return {
          added: dbWrite.inserted,
          updated: dbWrite.updated,
          skipped: dbWrite.skipped,
          total: dbRecords.length,
          storedInDb: true
        };
      } catch (error) {
        setQuotaStats(getQuotaStats());
        const errMsg = formatCloudError(error);
        showToast(`Firestore insert failed: ${errMsg}`, 'error');
        throw new Error(errMsg);
      } finally {
        setIsSyncing(false);
      }
    }

    const map = new Map<string, GstMtrRecord>();
    gstRecordsRef.current.forEach(item => map.set(item.id, item));
    let added = 0;
    let updated = 0;
    incoming.forEach(item => {
      if (map.has(item.id)) updated++;
      else added++;
      map.set(item.id, item);
    });
    const merged = Array.from(map.values());
    setGstMtrRecords(merged);
    return {
      added,
      updated,
      skipped: 0,
      total: merged.length,
      storedInDb: false
    };
  }, [firebaseUser]);

  const handleClearGstMtrRecords = useCallback(async (): Promise<number> => {
    const prevRecords = gstRecordsRef.current;
    if (firebaseUser && firebaseUser.emailVerified) {
      setIsSyncing(true);
      try {
        const deleted = await clearAllGstRecordsFromFirestore(prevRecords);
        const dbRecords = await fetchGstRecordsFromFirestore(firebaseUser);
        setGstMtrRecords(dbRecords);
        setQuotaStats(getQuotaStats());
        showToast(`Deleted ${deleted} GST records from Firestore`);
        return deleted;
      } catch (error) {
        setQuotaStats(getQuotaStats());
        const errMsg = formatCloudError(error);
        showToast(`Failed clearing GST records: ${errMsg}`, 'error');
        throw new Error(errMsg);
      } finally {
        setIsSyncing(false);
      }
    }

    setGstMtrRecords([]);
    showToast("Cleared GST CSV records");
    return prevRecords.length;
  }, [firebaseUser]);

  const handleDeleteGstMtrByMonth = useCallback(async (yearMonth: string, segment?: GstCustomerSegment): Promise<number> => {
    if (firebaseUser && firebaseUser.emailVerified) {
      setIsSyncing(true);
      try {
        const deleted = await deleteGstRecordsByMonthFromFirestore(
          firebaseUser,
          yearMonth,
          segment,
          gstRecordsRef.current
        );
        const dbRecords = await fetchGstRecordsFromFirestore(firebaseUser);
        setGstMtrRecords(dbRecords);
        setQuotaStats(getQuotaStats());
        showToast(`Deleted ${deleted} ${segment || 'GST'} records for ${yearMonth} from Firestore`);
        return deleted;
      } catch (error) {
        setQuotaStats(getQuotaStats());
        const errMsg = formatCloudError(error);
        showToast(`Failed deleting month from database: ${errMsg}`, 'error');
        throw new Error(errMsg);
      } finally {
        setIsSyncing(false);
      }
    }

    const toDelete: GstMtrRecord[] = [];
    const remaining: GstMtrRecord[] = [];
    for (const r of gstRecordsRef.current) {
      const ym = r.monthKey || (r.dateKey ? r.dateKey.slice(0, 7) : '');
      const matchesMonth = ym === yearMonth;
      const matchesSeg = !segment || r.segment === segment;
      if (matchesMonth && matchesSeg) {
        toDelete.push(r);
      } else {
        remaining.push(r);
      }
    }
    if (toDelete.length === 0) return 0;
    setGstMtrRecords(remaining);
    showToast(`Deleted ${toDelete.length} ${segment || 'GST'} records for ${yearMonth}`);
    return toDelete.length;
  }, [firebaseUser]);

  const handleLogin = (u: User) => {
    setUser(u);
    sessionStorage.setItem('tevolta_active_user', JSON.stringify(u));
  };

  const handleCreateOrder = (newOrder: Order) => {
    const year = new Date().getFullYear();
    let currentSeq = companyConfig.invoiceSequence;

    if (orders.length > 0) {
      const lastOrderYear = new Date(orders[0].date).getFullYear();
      if (year > lastOrderYear) {
        currentSeq = 1001; 
        showToast(`New Year Detected (${year}). Serial Reset to 1001.`);
      }
    }

    const serialStr = `TE/${year}/${String(currentSeq).padStart(4, '0')}`;

    const itemsWithCost: OrderItem[] = newOrder.items.map(item => {
      const prod = products.find(p => p.id === item.productId);
      return { ...item, costPrice: prod?.costPrice || (item.unitPrice * 0.7) };
    });

    const finalOrder = { 
      ...newOrder, 
      serialNumber: serialStr,
      items: itemsWithCost 
    };

    setOrders(prev => [finalOrder, ...prev]);
    const updatedProductsForOrder: Product[] = [];
    const nextProductsForOrder = products.map(p => {
      const orderItem = finalOrder.items.find(item => item.productId === p.id);
      if (orderItem) {
        logStockMovement(p.id, p.name, -orderItem.quantity, 'Sale', finalOrder.id);
        const nextP = { ...p, stock: p.stock - orderItem.quantity };
        updatedProductsForOrder.push(nextP);
        return nextP;
      }
      return p;
    });
    setProducts(nextProductsForOrder);

    setCompanyConfig(prev => ({ ...prev, invoiceSequence: currentSeq + 1 }));

    void runCloudWrite(async () => {
      await syncOrderToFirestore(finalOrder);
      for (const up of updatedProductsForOrder) {
        await syncProductToFirestore(up);
      }
    });

    setSelectedOrder(finalOrder);
    setLastOrderWasNew(true);
    setCurrentView(ViewType.INVOICE);
    showToast(`Bill ${serialStr} Generated`);

    if (!isAdmin && user) {
      addNotification(
        'New Invoice Generated',
        `Staff ${user.firstName} generated invoice ${serialStr} for ${finalOrder.customerName}.`,
        'info',
        ViewType.ORDERS,
        user.firstName
      );
    }
  };

  const handleDeleteOrder = (orderId: string) => {
    if (!isAdmin) {
      showToast("Access Denied.", "error");
      return;
    }

    const orderToDelete = orders.find(o => o.id === orderId);
    if (!orderToDelete) return;

    if (!confirm(`Permanently delete order ${orderToDelete.serialNumber || orderId}? Stock will be restored.`)) return;

    const restoredProducts: Product[] = [];
    const nextProductsAfterDelete = products.map(p => {
      const orderItem = orderToDelete.items.find(item => item.productId === p.id);
      if (orderItem) {
        logStockMovement(p.id, p.name, orderItem.quantity, 'Rollback', orderToDelete.id);
        const nextP = { ...p, stock: p.stock + orderItem.quantity };
        restoredProducts.push(nextP);
        return nextP;
      }
      return p;
    });
    setProducts(nextProductsAfterDelete);

    setOrders(prev => prev.filter(o => o.id !== orderId));
    void runCloudWrite(async () => {
      await deleteOrderFromFirestore(orderId);
      for (const rp of restoredProducts) {
        await syncProductToFirestore(rp);
      }
    });
    showToast("Order Deleted");
  };

  const handleAddToReview = (po: PurchaseOrder) => {
    if (po.natureOfPurchase === 'Other') {
      const confirmedPo: PurchaseOrder = { ...po, status: 'Confirmed' };
      setPurchaseOrders(prev => [confirmedPo, ...prev]);
      void runCloudWrite(() => syncPurchaseOrderToFirestore(confirmedPo, false));
      showToast("Record Confirmed.", "success");
    } else {
      const loggedPo: PurchaseOrder = { ...po, status: 'Logged' };
      setPurchaseOrders(prev => [loggedPo, ...prev]);
      setPendingInventory(prev => [loggedPo, ...prev]);
      void runCloudWrite(() => syncPurchaseOrderToFirestore(loggedPo, true));
      showToast("Stock sent to Review.", "success");
    }

    if (!isAdmin && user) {
      addNotification(
        'New Purchase Logged',
        `Staff ${user.firstName} logged a new ${po.natureOfPurchase.toLowerCase()} purchase from ${po.supplierName}.`,
        'info',
        ViewType.SUPPLIER,
        user.firstName
      );
    }
  };

  const handleFinalizeInventoryReview = (poId: string) => {
    const po = pendingInventory.find(p => p.id === poId);
    if (!po) return;

    const missingItems = po.items.filter(item => 
      !products.some(p => p.id.toLowerCase() === (item.tevoltaSku || '').toLowerCase())
    );

    if (missingItems.length > 0) {
      showToast(`Missing SKUs found. Register them first.`, "error");
      return; 
    }

    const updatedProducts: Product[] = [];
    const nextProductsAfterReview = products.map(p => {
      const match = po.items.find(i => (i.tevoltaSku || '').toLowerCase() === p.id.toLowerCase());
      if (match) {
        logStockMovement(p.id, p.name, Number(match.quantity), 'Purchase', po.id);
        const latestCost = Number(match.costPerUnit) * po.exchangeRate;
        const nextP = { 
          ...p, 
          stock: p.stock + Number(match.quantity),
          costPrice: latestCost 
        };
        updatedProducts.push(nextP);
        return nextP;
      }
      return p;
    });
    setProducts(nextProductsAfterReview);

    const confirmedPo: PurchaseOrder = { ...po, status: 'Confirmed' };
    setPurchaseOrders(prev => prev.map(p => p.id === poId ? confirmedPo : p));
    setPendingInventory(prev => prev.filter(p => p.id !== poId));
    void runCloudWrite(async () => {
      await syncPurchaseOrderToFirestore(confirmedPo, false);
      for (const up of updatedProducts) {
        await syncProductToFirestore(up);
      }
    });
    showToast(`Stock updated.`);
  };

  const handleRevertImport = (poId: string) => {
    if (!isAdmin) {
      showToast("Access Denied.", "error");
      return;
    }

    const po = purchaseOrders.find(p => p.id === poId);
    if (!po || !confirm(`Rollback record ${po.id}?`)) return;
    
    const rolledProducts: Product[] = [];
    if (po.status === 'Confirmed' && po.natureOfPurchase === 'Stock') {
      const nextProductsAfterRevert = products.map(p => {
        const match = po.items.find(i => (i.tevoltaSku || '').toLowerCase() === p.id.toLowerCase());
        if (match) {
          logStockMovement(p.id, p.name, -Number(match.quantity), 'Rollback', po.id);
          const nextP = { ...p, stock: Math.max(0, p.stock - Number(match.quantity)) };
          rolledProducts.push(nextP);
          return nextP;
        }
        return p;
      });
      setProducts(nextProductsAfterRevert);
    }

    setPurchaseOrders(prev => prev.filter(p => p.id !== poId));
    setPendingInventory(prev => prev.filter(p => p.id !== poId));
    void runCloudWrite(async () => {
      await deletePurchaseOrderFromFirestore(poId);
      for (const rp of rolledProducts) {
        await syncProductToFirestore(rp);
      }
    });
    showToast("Record rolled back.");
  };

  const hasCloudSession = Boolean(firebaseUser && firebaseUser.emailVerified);
  const hasLocalFlag = sessionStorage.getItem('tevolta_local_mode') === 'true';

  const handleAddProduct = (p: Product) => {
    const exists = products.some(x => x.id.toLowerCase() === p.id.toLowerCase());
    if (exists) {
      showToast(`SKU ID ${p.id} already exists!`, "error");
      return;
    }
    setProducts([...products, p]);
    void runCloudWrite(() => syncProductToFirestore(p));
    showToast(`Product ${p.id} registered.`);

    if (!isAdmin && user) {
      addNotification(
        'New SKU Registered',
        `Staff ${user.firstName} registered a new product: ${p.name} (${p.id}).`,
        'success',
        ViewType.INVENTORY,
        user.firstName
      );
    }
  };

  const handleUpdateProduct = (p: Product, oldId?: string) => {
    const targetId = oldId || p.id;
    const renamedOrders: Order[] = [];
    const renamedPos: PurchaseOrder[] = [];
    const pendingIdSet = new Set(pendingInventory.map(x => x.id));

    if (oldId && oldId !== p.id) {
      const nextOrders = orders.map(o => {
        const hasMatch = o.items.some(item => item.productId === oldId);
        if (!hasMatch) return o;
        const updated = {
          ...o,
          items: o.items.map(item => item.productId === oldId ? { ...item, productId: p.id } : item)
        };
        renamedOrders.push(updated);
        return updated;
      });
      setOrders(nextOrders);

      const nextPos = purchaseOrders.map(po => {
        const hasMatch = po.items.some(item => item.tevoltaSku === oldId);
        if (!hasMatch) return po;
        const updated = {
          ...po,
          items: po.items.map(item => item.tevoltaSku === oldId ? { ...item, tevoltaSku: p.id } : item)
        };
        renamedPos.push(updated);
        return updated;
      });
      setPurchaseOrders(nextPos);

      setPendingInventory(prev => prev.map(po => ({
        ...po,
        items: po.items.map(item => item.tevoltaSku === oldId ? { ...item, tevoltaSku: p.id } : item)
      })));

      showToast(`SKU ${oldId} renamed to ${p.id}. All records updated.`, "success");
    }

    setProducts(products.map(x => x.id === targetId ? p : x));
    void runCloudWrite(async () => {
      await syncProductToFirestore(p, oldId);
      for (const ro of renamedOrders) {
        await syncOrderToFirestore(ro);
      }
      for (const rpo of renamedPos) {
        await syncPurchaseOrderToFirestore(rpo, pendingIdSet.has(rpo.id) && rpo.status === 'Logged');
      }
    });

    if (!isAdmin && user) {
      addNotification(
        'Product Updated',
        `Staff ${user.firstName} updated product ${p.name} (${p.id}).`,
        'info',
        ViewType.INVENTORY,
        user.firstName
      );
    }
  };

  const handleDeleteProduct = (id: string) => {
    if (!isAdmin) {
      showToast("Access Denied", "error");
      return;
    }
    setProducts(products.filter(x => x.id !== id));
    void runCloudWrite(() => deleteProductFromFirestore(id));
    showToast("Product deleted.");
  };

  if (!user || (!hasCloudSession && !hasLocalFlag)) {
    return (
      <LoginPage 
        onLogin={handleLogin} 
        onConnectCloud={handleConnectFirebaseCloud}
        users={users}
      />
    );
  }

  const collectionCounts = [
    { name: 'Products Catalog', collectionPath: 'products', count: products.length, approxBytesPerDoc: 480 },
    { name: 'Sales & Bills', collectionPath: 'orders', count: orders.length, approxBytesPerDoc: 950 },
    { name: 'GST CSV Records', collectionPath: 'gst_records', count: gstMtrRecords.length, approxBytesPerDoc: 1100 },
    { name: 'Purchase Orders', collectionPath: 'purchase_orders', count: purchaseOrders.length, approxBytesPerDoc: 900 },
    { name: 'Expenses', collectionPath: 'expenses', count: expenses.length, approxBytesPerDoc: 320 },
    { name: 'Stock Audit Logs', collectionPath: 'stock_logs', count: stockLogs.length, approxBytesPerDoc: 340 },
    { name: 'Amazon FBA Inventory', collectionPath: 'amazon_inventory', count: amazonInventory.length, approxBytesPerDoc: 280 },
    { name: 'Amazon FBA Shipments', collectionPath: 'amazon_shipments', count: amazonShipments.length, approxBytesPerDoc: 360 },
    { name: 'Amazon FBA Sales', collectionPath: 'amazon_sales', count: amazonSales.length, approxBytesPerDoc: 460 }
  ];

  return (
    <div className="flex h-screen bg-slate-50 overflow-hidden font-sans text-slate-900">
      <Sidebar
        currentView={currentView}
        setView={setCurrentView}
        isOpen={isSidebarOpen}
        toggle={() => setIsSidebarOpen(!isSidebarOpen)}
        user={user}
        onLogout={() => {
          if (firebaseUser) void signOut(auth);
          loadedCloudUid.current = null;
          clearDocMetaCache();
          setIsCloudEnabled(false);
          setUser(null);
          sessionStorage.clear();
        }}
        onOpenProfile={() => setIsProfileOpen(true)}
        version={APP_VERSION}
      />
      <main className="flex-1 flex flex-col min-w-0 overflow-hidden relative">
        <Header 
          title={
            (
              {
                [ViewType.DASHBOARD]: 'Dashboard',
                [ViewType.ORDERS]: 'Sales & Bills',
                [ViewType.GST]: 'GST Reports',
                [ViewType.INVENTORY]: 'Inventory',
                [ViewType.SUPPLIER]: 'Supplier Log',
                [ViewType.EXPENSES]: 'Expense Tracker',
                [ViewType.AUDIT_LOG]: 'Stock Audit',
                [ViewType.AMAZON_SELLER]: 'Amazon Seller FBA',
                [ViewType.GST_ANALYTICS]: 'GST B2B & B2C Analytics',
                [ViewType.USER_MANAGEMENT]: 'Staff Accounts',
                [ViewType.SETTINGS]: 'Configurations',
                [ViewType.INVOICE]: 'Invoice'
              } as Record<ViewType, string>
            )[currentView]
          } 
          syncStatus={isSyncing ? 'pending-permission' : (hasCloudSession ? 'synced' : 'testing')} 
          fileName={hasCloudSession ? 'Spark Cloud Active' : undefined}
          isAdmin={isAdmin} 
          isSidebarOpen={isSidebarOpen} 
          toggleSidebar={() => setIsSidebarOpen(!isSidebarOpen)} 
          onRefresh={handleRefreshFirestore} 
          onConnect={() => setCurrentView(ViewType.SETTINGS)}
          notifications={appNotifications}
          onMarkNotificationRead={(id) => setAppNotifications(prev => prev.map(n => n.id === id ? { ...n, isRead: true } : n))}
          onDismissNotification={handleDismissNotification}
          onClearNotifications={() => setAppNotifications([])}
          onNavigate={setCurrentView}
        />
        <div className="flex-1 overflow-y-auto p-6 custom-scrollbar">
          <div className="max-w-7xl mx-auto space-y-6">
            {currentView === ViewType.DASHBOARD && <Dashboard orders={orders} products={products} expenses={expenses} lowStockThreshold={lowStockThreshold} />}
            {currentView === ViewType.ORDERS && <OrdersList orders={orders} onViewInvoice={(o) => { setSelectedOrder(o); setLastOrderWasNew(false); setCurrentView(ViewType.INVOICE); }} onDeleteOrder={handleDeleteOrder} onNewOrder={() => { setSelectedOrder(null); setLastOrderWasNew(false); setCurrentView(ViewType.INVOICE); }} isAdmin={isAdmin} />}
            {currentView === ViewType.GST && <GSTReports orders={orders} products={products} purchaseHistory={purchaseOrders} onRevertPurchase={handleRevertImport} amazonSales={amazonSales} />}
            {currentView === ViewType.INVENTORY && (
              <InventoryManager
                products={products}
                pendingInventory={pendingInventory}
                lowStockThreshold={lowStockThreshold}
                wattMappings={wattMappings}
                onUpdate={(p, oldId) => handleUpdateProduct(p, oldId)}
                onDelete={handleDeleteProduct}
                onAdd={handleAddProduct}
                onFinalizeReview={handleFinalizeInventoryReview}
                onUpdatePending={(po) => {
                  setPendingInventory(prev => prev.map(p => p.id === po.id ? po : p));
                  setPurchaseOrders(prev => prev.map(p => p.id === po.id ? po : p));
                  void runCloudWrite(() => syncPurchaseOrderToFirestore(po, true));
                }}
                onDeletePending={(id) => {
                  setPendingInventory(prev => prev.filter(p => p.id !== id));
                  setPurchaseOrders(prev => prev.filter(p => p.id !== id));
                  void runCloudWrite(() => deletePurchaseOrderFromFirestore(id));
                }}
                isAdmin={isAdmin}
              />
            )}
            {currentView === ViewType.SUPPLIER && isAdmin && (
              <SupplierManager
                products={products}
                purchaseHistory={purchaseOrders}
                onAddToReview={handleAddToReview}
                onUpdatePurchase={(po) => {
                  setPurchaseOrders(prev => prev.map(p => p.id === po.id ? po : p));
                  const isPending = pendingInventory.some(p => p.id === po.id) && po.status === 'Logged';
                  void runCloudWrite(() => syncPurchaseOrderToFirestore(po, isPending));
                }}
                onRollback={handleRevertImport}
              />
            )}
            {currentView === ViewType.EXPENSES && (
              <ExpenseTracker
                expenses={expenses}
                onAdd={(e) => {
                  setExpenses([e, ...expenses]);
                  void runCloudWrite(() => syncExpenseToFirestore(e));
                }}
                onDelete={(id) => {
                  setExpenses(expenses.filter(x => x.id !== id));
                  void runCloudWrite(() => deleteExpenseFromFirestore(id));
                }}
                user={user}
                isAdmin={isAdmin}
              />
            )}
            {currentView === ViewType.AUDIT_LOG && isAdmin && (
              <StockAuditLog
                logs={stockLogs}
                onClear={() => {
                  const prevLogs = stockLogs;
                  setStockLogs([]);
                  void runCloudWrite(async () => {
                    await clearStockLogsFromFirestore(prevLogs);
                  });
                }}
                isAdmin={isAdmin}
              />
            )}
            {currentView === ViewType.AMAZON_SELLER && (
              <AmazonSeller 
                products={products}
                amazonInventory={amazonInventory}
                amazonShipments={amazonShipments}
                amazonSales={amazonSales}
                onSendToFBA={handleSendToFBA}
                onRecordFBASale={handleRecordFBASale}
                user={user}
              />
            )}
            {currentView === ViewType.GST_ANALYTICS && (
              <GstAnalytics
                records={gstMtrRecords}
                onImportRecords={handleImportGstMtrRecords}
                onClearRecords={handleClearGstMtrRecords}
                onDeleteMonthRecords={handleDeleteGstMtrByMonth}
                onConnectCloud={handleConnectFirebaseCloud}
                products={products}
                orders={orders}
                isCloudConnected={hasCloudSession}
                isCloudSyncing={isSyncing}
              />
            )}
            {currentView === ViewType.USER_MANAGEMENT && isAdmin && <AdminUserManagement users={users} onAddUser={(u) => setUsers([...users, u])} onUpdateUser={(u) => setUsers(users.map(x => x.id === u.id ? u : x))} onDeleteUser={(id) => setUsers(users.filter(x => x.id !== id))} />}
            {currentView === ViewType.INVOICE && (selectedOrder ? <InvoiceView order={selectedOrder} onBack={() => setCurrentView(ViewType.ORDERS)} companyConfig={companyConfig} autoPrint={lastOrderWasNew} /> : <OrderForm products={products} onSubmit={handleCreateOrder} onCancel={() => setCurrentView(ViewType.ORDERS)} />)}
            {currentView === ViewType.SETTINGS && (
              <Settings
                products={products}
                orders={orders}
                users={users}
                supplierMappings={supplierMappings}
                onUpdateMappings={setSupplierMappings}
                wattMappings={wattMappings}
                onUpdateWattMappings={setWattMappings}
                onDataImport={() => {}}
                syncStatus={hasCloudSession ? 'synced' : 'testing'}
                onOpenFile={handleRefreshFirestore}
                onReconnect={async () => { await handleConnectFirebaseCloud(); }}
                isAdmin={isAdmin}
                lowStockThreshold={lowStockThreshold}
                onUpdateThreshold={setLowStockThreshold}
                companyConfig={companyConfig}
                onUpdateCompanyConfig={setCompanyConfig}
                version={APP_VERSION}
                onExportData={handleExportData}
                onImportData={handleImportData}
                firebaseUser={firebaseUser}
                authReady={authReady}
                isCloudSyncing={isSyncing}
                quotaStats={quotaStats}
                onQuotaStatsChange={setQuotaStats}
                onSignInGoogle={async () => { await handleConnectFirebaseCloud(); }}
                onSignOutGoogle={handleSignOutFirebaseCloud}
                onRefreshFromCloud={handleRefreshFirestore}
                onPushLocalToCloud={handlePushLocalToFirestore}
                collectionCounts={collectionCounts}
              />
            )}
          </div>
        </div>
        <AIAssistant orders={orders} inventory={products} />
        {notification && (
          <div className="fixed bottom-10 left-1/2 -translate-x-1/2 z-[200] animate-in slide-in-from-bottom-5">
            <div className={`px-6 py-3 rounded-2xl shadow-2xl flex items-center gap-3 border relative ${notification.type === 'error' ? 'bg-red-50 border-red-100 text-red-600' : notification.type === 'loading' ? 'bg-blue-50 border-blue-100 text-blue-600' : 'bg-green-50 border-green-100 text-green-700'}`}>
              {notification.type === 'loading' && <div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin"></div>}
              <span className="text-[10px] font-black uppercase tracking-widest">{notification.message}</span>
              {notification.type !== 'loading' && (
                <button 
                  onClick={() => setNotification(null)}
                  className="ml-2 w-5 h-5 rounded-full flex items-center justify-center hover:bg-black/5 transition-colors text-[10px]"
                >
                  ✕
                </button>
              )}
            </div>
          </div>
        )}
      </main>
      {isProfileOpen && user && <UserProfile user={user} onClose={() => setIsProfileOpen(false)} onUpdate={(u) => setUsers(users.map(x => x.id === u.id ? u : x))} />}
    </div>
  );
};

export default App;
