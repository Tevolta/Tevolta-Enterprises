const STORAGE_KEY = 'tevolta_firebase_quota_v1';

export const SPARK_FREE_LIMITS = {
  dailyReadUnits: 50000,
  dailyWriteUnits: 40000,
  dailyRealtimeUnits: 50000,
  storageBytes: 1024 * 1024 * 1024 // 1 GiB
};

export interface QuotaStats {
  pacificDate: string;
  reads: number;
  writes: number;
  deletes: number;
  lastSyncAt: string | null;
  quotaExceededDetected: boolean;
}

function getPacificDateKey(): string {
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
    return formatter.format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function getQuotaStats(): QuotaStats {
  const today = getPacificDateKey();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed: QuotaStats = JSON.parse(raw);
      if (parsed.pacificDate === today) {
        return parsed;
      }
    }
  } catch {
    // Ignore storage read issues
  }
  const fresh: QuotaStats = {
    pacificDate: today,
    reads: 0,
    writes: 0,
    deletes: 0,
    lastSyncAt: null,
    quotaExceededDetected: false
  };
  saveQuotaStats(fresh);
  return fresh;
}

function saveQuotaStats(stats: QuotaStats): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stats));
  } catch {
    // Ignore storage quota issues
  }
}

export function recordFirestoreUsage(delta: {
  reads?: number;
  writes?: number;
  deletes?: number;
  markSync?: boolean;
  quotaExceeded?: boolean;
}): QuotaStats {
  const current = getQuotaStats();
  const next: QuotaStats = {
    pacificDate: getPacificDateKey(),
    reads: current.reads + (delta.reads || 0),
    writes: current.writes + (delta.writes || 0),
    deletes: current.deletes + (delta.deletes || 0),
    lastSyncAt: delta.markSync ? new Date().toISOString() : current.lastSyncAt,
    quotaExceededDetected:
      delta.quotaExceeded !== undefined ? delta.quotaExceeded : current.quotaExceededDetected
  };
  saveQuotaStats(next);
  return next;
}

export function resetQuotaCounterPreview(): QuotaStats {
  const fresh: QuotaStats = {
    pacificDate: getPacificDateKey(),
    reads: 0,
    writes: 0,
    deletes: 0,
    lastSyncAt: getQuotaStats().lastSyncAt,
    quotaExceededDetected: false
  };
  saveQuotaStats(fresh);
  return fresh;
}
