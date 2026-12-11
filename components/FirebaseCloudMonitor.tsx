import React, { useMemo } from 'react';
import { User as FirebaseUser } from 'firebase/auth';
import {
  FIREBASE_CONSOLE_LINKS,
  FIREBASE_PROJECT_ID,
  FIRESTORE_DATABASE_ID
} from '../services/firebase';
import { getQuotaStats, QuotaStats, resetQuotaCounterPreview, SPARK_FREE_LIMITS } from '../services/firebaseQuotaTracker';

interface CollectionCountItem {
  name: string;
  collectionPath: string;
  count: number;
  approxBytesPerDoc: number;
}

interface FirebaseCloudMonitorProps {
  firebaseUser: FirebaseUser | null;
  authReady: boolean;
  isSyncing: boolean;
  isAdmin: boolean;
  quotaStats: QuotaStats;
  onQuotaStatsChange: (stats: QuotaStats) => void;
  onSignInGoogle: () => Promise<void>;
  onSignOutGoogle: () => Promise<void>;
  onRefreshFromCloud: () => Promise<void>;
  onPushLocalToCloud: () => Promise<void>;
  collectionCounts: CollectionCountItem[];
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const FirebaseCloudMonitor: React.FC<FirebaseCloudMonitorProps> = ({
  firebaseUser,
  authReady,
  isSyncing,
  isAdmin,
  quotaStats,
  onQuotaStatsChange,
  onSignInGoogle,
  onSignOutGoogle,
  onRefreshFromCloud,
  onPushLocalToCloud,
  collectionCounts
}) => {
  const { totalDocs, estimatedBytes, storagePct } = useMemo(() => {
    let docs = 0;
    let bytes = 0;
    for (const c of collectionCounts) {
      docs += c.count;
      bytes += c.count * c.approxBytesPerDoc;
    }
    return {
      totalDocs: docs,
      estimatedBytes: bytes,
      storagePct: Math.min(100, (bytes / SPARK_FREE_LIMITS.storageBytes) * 100)
    };
  }, [collectionCounts]);

  const readPct = Math.min(100, (quotaStats.reads / SPARK_FREE_LIMITS.dailyReadUnits) * 100);
  const writePct = Math.min(100, (quotaStats.writes / SPARK_FREE_LIMITS.dailyWriteUnits) * 100);

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-6 shadow-sm">
      {/* Header & Connection Status */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-5 border-b border-slate-100">
        <div>
          <div className="flex items-center gap-2.5">
            <h3 className="text-xl font-black text-slate-900">
              Firebase Firestore Cloud (Spark Free Plan)
            </h3>
            <span className="text-xs font-bold text-emerald-700">
              {firebaseUser ? 'Connected' : authReady ? 'Not Signed In' : 'Initializing...'}
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1 font-mono">
            Project: {FIREBASE_PROJECT_ID} · DB: {FIRESTORE_DATABASE_ID}
          </p>
          {firebaseUser && (
            <p className="text-xs text-slate-600 mt-1">
              Signed in as <span className="font-bold text-slate-900">{firebaseUser.email}</span>
              {' · '}Role: <span className="font-bold">{isAdmin ? 'Admin' : 'Staff'}</span>
              {quotaStats.lastSyncAt && (
                <> · Last synced {new Date(quotaStats.lastSyncAt).toLocaleTimeString()}</>
              )}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!firebaseUser ? (
            <button
              type="button"
              onClick={onSignInGoogle}
              disabled={isSyncing}
              className="whitespace-nowrap px-4 py-2.5 bg-blue-600 text-white text-xs font-bold rounded-xl hover:bg-blue-700 transition-colors disabled:opacity-50"
            >
              Sign In with Google (Connect Cloud)
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={onRefreshFromCloud}
                disabled={isSyncing}
                className="whitespace-nowrap px-4 py-2.5 bg-slate-900 text-white text-xs font-bold rounded-xl hover:bg-slate-800 transition-colors disabled:opacity-50"
              >
                {isSyncing ? 'Syncing...' : 'Pull from Firestore'}
              </button>
              <button
                type="button"
                onClick={onPushLocalToCloud}
                disabled={isSyncing}
                className="whitespace-nowrap px-4 py-2.5 bg-blue-600 text-white text-xs font-bold rounded-xl hover:bg-blue-700 transition-colors disabled:opacity-50"
              >
                Push Local Data to Cloud
              </button>
              <button
                type="button"
                onClick={onSignOutGoogle}
                disabled={isSyncing}
                className="whitespace-nowrap px-3.5 py-2.5 bg-white border border-slate-200 text-slate-600 text-xs font-bold rounded-xl hover:text-red-600 transition-colors"
              >
                Sign Out Cloud
              </button>
            </>
          )}
        </div>
      </div>

      {quotaStats.quotaExceededDetected && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-red-800">
            <p className="font-black">Daily Spark Free Quota Exceeded</p>
            <p className="mt-0.5">
              Daily free read/write units reset automatically at midnight Pacific time.
            </p>
          </div>
          <a
            href={FIREBASE_CONSOLE_LINKS.upgradeDialog}
            target="_blank"
            rel="noreferrer"
            className="whitespace-nowrap px-3.5 py-2 bg-red-600 text-white text-xs font-bold rounded-lg hover:bg-red-700"
          >
            Inspect Quota in Console
          </a>
        </div>
      )}

      {/* Live Usage Meters */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="border border-slate-200 rounded-xl p-4 space-y-2">
          <div className="flex justify-between items-baseline">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Session Reads Today (PT)
            </span>
            <span className="text-xs font-mono text-slate-500 tabular-nums">
              {readPct.toFixed(1)}%
            </span>
          </div>
          <p className="text-xl font-black text-slate-900 tabular-nums">
            {quotaStats.reads.toLocaleString('en-IN')} / 50,000
          </p>
          <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-blue-600"
              style={{ width: `${Math.max(1, readPct)}%` }}
            />
          </div>
          <p className="text-[11px] text-slate-500">Resets daily at midnight Pacific</p>
        </div>

        <div className="border border-slate-200 rounded-xl p-4 space-y-2">
          <div className="flex justify-between items-baseline">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Session Writes Today (PT)
            </span>
            <span className="text-xs font-mono text-slate-500 tabular-nums">
              {writePct.toFixed(1)}%
            </span>
          </div>
          <p className="text-xl font-black text-slate-900 tabular-nums">
            {quotaStats.writes.toLocaleString('en-IN')} / 40,000
          </p>
          <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-emerald-600"
              style={{ width: `${Math.max(1, writePct)}%` }}
            />
          </div>
          <p className="text-[11px] text-slate-500">
            Includes {quotaStats.deletes.toLocaleString('en-IN')} deletes today
          </p>
        </div>

        <div className="border border-slate-200 rounded-xl p-4 space-y-2">
          <div className="flex justify-between items-baseline">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Est. Cloud Storage
            </span>
            <span className="text-xs font-mono text-slate-500 tabular-nums">
              {storagePct.toFixed(3)}%
            </span>
          </div>
          <p className="text-xl font-black text-slate-900 tabular-nums">
            {formatBytes(estimatedBytes)} / 1 GiB
          </p>
          <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-slate-900"
              style={{ width: `${Math.max(1, storagePct)}%` }}
            />
          </div>
          <p className="text-[11px] text-slate-500 tabular-nums">
            {totalDocs.toLocaleString('en-IN')} total synced records
          </p>
        </div>
      </div>

      {/* Collection Counts Table + Official Console Links */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-700">
              Stored Cloud Collections
            </h4>
            <button
              type="button"
              onClick={() => onQuotaStatsChange(resetQuotaCounterPreview() || getQuotaStats())}
              className="text-[11px] font-bold text-slate-500 hover:text-slate-900"
            >
              Reset Local Counter
            </button>
          </div>
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-100 text-[11px] font-bold text-slate-500">
                <th className="py-2.5 px-4">Dataset</th>
                <th className="py-2.5 px-4">Collection</th>
                <th className="py-2.5 px-4 text-right">Records</th>
                <th className="py-2.5 px-4 text-right">Est. Size</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {collectionCounts.map(col => (
                <tr key={col.collectionPath}>
                  <td className="py-2 px-4 font-semibold text-slate-800">{col.name}</td>
                  <td className="py-2 px-4 font-mono text-[11px] text-slate-500">/{col.collectionPath}</td>
                  <td className="py-2 px-4 text-right font-bold tabular-nums text-slate-900">
                    {col.count.toLocaleString('en-IN')}
                  </td>
                  <td className="py-2 px-4 text-right font-mono text-slate-500 tabular-nums">
                    {formatBytes(col.count * col.approxBytesPerDoc)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Direct Firebase Console Links + How to Monitor Guide */}
        <div className="space-y-4">
          <div className="border border-slate-200 rounded-xl p-4 space-y-3">
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-700">
              Official Firebase Console Dashboards
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <a
                href={FIREBASE_CONSOLE_LINKS.usageQuota}
                target="_blank"
                rel="noreferrer"
                className="px-3.5 py-2.5 bg-slate-900 text-white rounded-xl text-xs font-bold hover:bg-slate-800 text-center"
              >
                Monitor Usage &amp; Quotas ↗
              </a>
              <a
                href={FIREBASE_CONSOLE_LINKS.dataBrowser}
                target="_blank"
                rel="noreferrer"
                className="px-3.5 py-2.5 bg-blue-600 text-white rounded-xl text-xs font-bold hover:bg-blue-700 text-center"
              >
                Browse Live Records ↗
              </a>
              <a
                href={FIREBASE_CONSOLE_LINKS.authUsers}
                target="_blank"
                rel="noreferrer"
                className="px-3.5 py-2.5 bg-slate-100 text-slate-800 border border-slate-200 rounded-xl text-xs font-bold hover:bg-slate-200 text-center"
              >
                Manage Signed-In Users ↗
              </a>
              <a
                href={FIREBASE_CONSOLE_LINKS.sparkPricing}
                target="_blank"
                rel="noreferrer"
                className="px-3.5 py-2.5 bg-slate-100 text-slate-800 border border-slate-200 rounded-xl text-xs font-bold hover:bg-slate-200 text-center"
              >
                Spark Free Tier Limits ↗
              </a>
            </div>
          </div>

          <div className="border border-slate-200 rounded-xl p-4 space-y-2.5 text-xs text-slate-600">
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-700">
              How to Use &amp; Monitor Every Day
            </h4>
            <p>
              <span className="font-bold text-slate-900">1. Access Anywhere:</span> Open this app from any computer or phone and choose <span className="font-semibold">Firebase Cloud Workspace</span> with your Google account (<span className="font-mono">ganesh.nettem@tevolta.com</span>).
            </p>
            <p>
              <span className="font-bold text-slate-900">2. Upload GST CSVs Safely:</span> New B2B/B2C rows are written in batches of 400 and duplicate rows are skipped automatically, saving your daily write quota.
            </p>
            <p>
              <span className="font-bold text-slate-900">3. First-Time Migration:</span> If you already have local bills or CSVs on this browser, click <span className="font-semibold">Push Local Data to Cloud</span> once to upload everything into Firestore.
            </p>
            <p>
              <span className="font-bold text-slate-900">4. Live Monitoring:</span> Check the counters above for session reads/writes, and open <span className="font-semibold">Monitor Usage &amp; Quotas</span> in Firebase Console for official Google billing-free Spark graphs.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};

export default FirebaseCloudMonitor;
