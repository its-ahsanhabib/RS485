export interface StorageInfo {
  supported: boolean;
  usage: number | null;
  quota: number | null;
  /** null when the browser can't tell. */
  persisted: boolean | null;
}

interface StorageLike {
  estimate?: () => Promise<{ usage?: number; quota?: number }>;
  persisted?: () => Promise<boolean>;
  persist?: () => Promise<boolean>;
}

const defaultStorage = (): StorageLike | null =>
  (globalThis as { navigator?: { storage?: StorageLike } }).navigator?.storage ?? null;

export async function getStorageInfo(
  storage: StorageLike | null = defaultStorage(),
): Promise<StorageInfo> {
  if (!storage) return { supported: false, usage: null, quota: null, persisted: null };
  const [est, persisted] = await Promise.all([
    storage.estimate?.().catch(() => undefined),
    storage.persisted?.().catch(() => undefined),
  ]);
  return {
    supported: true,
    usage: est?.usage ?? null,
    quota: est?.quota ?? null,
    persisted: persisted ?? null,
  };
}

/** Ask the browser not to evict our data. Resolves null if unsupported. */
export async function requestPersistence(
  storage: StorageLike | null = defaultStorage(),
): Promise<boolean | null> {
  if (!storage?.persist) return null;
  try {
    return await storage.persist();
  } catch {
    return null;
  }
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '–';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i === 0 ? v : v < 10 ? v.toFixed(2) : v < 100 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}
