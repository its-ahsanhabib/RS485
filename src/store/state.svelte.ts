import { getDb } from './db';
import { getStorageInfo, requestPersistence, type StorageInfo } from './storage';

export const dbState = $state({
  status: 'opening' as 'opening' | 'ok' | 'error',
  error: '',
});

export const storageState = $state({
  info: { supported: false, usage: null, quota: null, persisted: null } as StorageInfo,
});

export async function refreshStorage(): Promise<void> {
  storageState.info = await getStorageInfo();
}

/** Ask for persistent storage (once per page load) and refresh the numbers. */
export async function ensurePersistence(): Promise<void> {
  const info = await getStorageInfo();
  if (info.persisted === false) await requestPersistence();
  await refreshStorage();
}

let started: Promise<void> | null = null;
/** Open the database. The app stays usable if this fails (private mode, blocked storage). */
export function initStore(): Promise<void> {
  return (started ??= (async () => {
    try {
      await getDb().open();
      dbState.status = 'ok';
      void ensurePersistence();
    } catch (e) {
      dbState.status = 'error';
      dbState.error = e instanceof Error ? e.message : String(e);
    }
  })());
}
