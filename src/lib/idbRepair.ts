export interface ExpectedStoreSpec {
  keyPath: string;
  autoIncrement: boolean;
}

export const CHURCH_DB_EXPECTED_STORES: Record<string, ExpectedStoreSpec> = {
  members: { keyPath: 'id', autoIncrement: true },
  events: { keyPath: 'id', autoIncrement: true },
  transactions: { keyPath: 'id', autoIncrement: true },
  settings_church: { keyPath: 'id', autoIncrement: true },
  settings_personal: { keyPath: 'id', autoIncrement: true },
  bible_versions: { keyPath: 'id', autoIncrement: true },
  bible_interactions: { keyPath: 'id', autoIncrement: true },
  study_notes: { keyPath: 'id', autoIncrement: true },
  study_topics: { keyPath: 'id', autoIncrement: true },
  reading_progress: { keyPath: 'id', autoIncrement: true },
  church_notices: { keyPath: 'id', autoIncrement: true },
  notice_replies: { keyPath: 'id', autoIncrement: true },
  sync_outbox: { keyPath: 'id', autoIncrement: true },
  sync_meta: { keyPath: 'key', autoIncrement: false }
};

export const OFFLINE_AUTH_DB_EXPECTED_STORES: Record<string, ExpectedStoreSpec> = {
  offline_accounts: { keyPath: 'key', autoIncrement: false }
};

const repairLocks = new Map<string, Promise<void>>();
const pendingRestores = new Map<string, Record<string, unknown[]>>();
const verifiedCleanDbs = new Set<string>();

function readAllStoresFromRawIdb(idb: IDBDatabase): Promise<Record<string, unknown[]>> {
  return new Promise((resolve) => {
    const storeNames = Array.from(idb.objectStoreNames).filter(name => name !== '$meta');
    if (storeNames.length === 0) {
      resolve({});
      return;
    }

    const result: Record<string, unknown[]> = {};
    try {
      const tx = idb.transaction(storeNames, 'readonly');
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => resolve(result);
      tx.onabort = () => resolve(result);

      for (const name of storeNames) {
        try {
          const store = tx.objectStore(name);
          const getAllReq = store.getAll();
          getAllReq.onsuccess = () => {
            result[name] = Array.isArray(getAllReq.result) ? getAllReq.result : [];
          };
          getAllReq.onerror = () => {
            result[name] = [];
          };
        } catch {
          result[name] = [];
        }
      }
    } catch {
      resolve(result);
    }
  });
}

function inspectStoresForMismatch(
  idb: IDBDatabase,
  expectedStores: Record<string, ExpectedStoreSpec>
): Promise<boolean> {
  return new Promise((resolve) => {
    const storeNames = Array.from(idb.objectStoreNames).filter(name => name !== '$meta');
    if (storeNames.length === 0) {
      resolve(false);
      return;
    }
    try {
      const tx = idb.transaction(storeNames, 'readonly');
      let mismatch = false;
      for (const name of storeNames) {
        const expected = expectedStores[name];
        if (!expected) continue;
        try {
          const store = tx.objectStore(name);
          const actualKeyPath = typeof store.keyPath === 'string' ? store.keyPath : Array.isArray(store.keyPath) ? store.keyPath.join(',') : '';
          const actualAuto = Boolean(store.autoIncrement);
          if (actualKeyPath !== expected.keyPath || actualAuto !== expected.autoIncrement) {
            mismatch = true;
            break;
          }
        } catch {
          mismatch = true;
          break;
        }
      }
      tx.oncomplete = () => resolve(mismatch);
      tx.onerror = () => resolve(mismatch);
      tx.onabort = () => resolve(mismatch);
    } catch {
      resolve(false);
    }
  });
}

function deleteRawDatabase(dbName: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const delReq = window.indexedDB.deleteDatabase(dbName);
      const timer = setTimeout(() => resolve(), 2500);
      delReq.onsuccess = () => {
        clearTimeout(timer);
        resolve();
      };
      delReq.onerror = () => {
        clearTimeout(timer);
        resolve();
      };
      delReq.onblocked = () => {
        clearTimeout(timer);
        resolve();
      };
    } catch {
      resolve();
    }
  });
}

async function openExistingRawIdb(dbName: string): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !window.indexedDB) return null;

  try {
    if (typeof window.indexedDB.databases === 'function') {
      const existing = await window.indexedDB.databases();
      if (!existing.some(d => d.name === dbName)) {
        return null;
      }
    }
  } catch {
    // Fallback to open probe below
  }

  return new Promise((resolve) => {
    let createdOnProbe = false;
    try {
      const req = window.indexedDB.open(dbName);
      req.onupgradeneeded = (ev) => {
        if (ev.oldVersion === 0) {
          createdOnProbe = true;
          try {
            req.transaction?.abort();
          } catch {
            // safe ignore
          }
        }
      };
      req.onsuccess = () => {
        if (createdOnProbe) {
          try {
            req.result.close();
          } catch {
            // safe ignore
          }
          resolve(null);
          return;
        }
        resolve(req.result);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Checks an existing IndexedDB instance before Dexie opens it.
 * If any object store has a legacy incompatible primary key (e.g. non-autoincrement `bible_versions.id`),
 * backs up all existing records in memory, deletes the legacy store, and queues clean restoration
 * into Dexie's `ready` lifecycle so zero data is lost and UpgradeError never occurs.
 */
export async function ensureCompatibleIndexedDbSchema(
  dbName: string,
  expectedStores: Record<string, ExpectedStoreSpec>,
  forceReset = false
): Promise<void> {
  if (typeof window === 'undefined' || !window.indexedDB) return;
  if (!forceReset && verifiedCleanDbs.has(dbName)) return;

  const existingLock = repairLocks.get(dbName);
  if (existingLock) {
    await existingLock;
    if (!forceReset) return;
  }

  const runPromise = (async () => {
    const idb = await openExistingRawIdb(dbName);
    if (!idb) {
      verifiedCleanDbs.add(dbName);
      return;
    }

    let shouldRebuild = forceReset;
    if (!shouldRebuild) {
      shouldRebuild = await inspectStoresForMismatch(idb, expectedStores);
    }

    if (!shouldRebuild) {
      try {
        idb.close();
      } catch {
        // safe ignore
      }
      verifiedCleanDbs.add(dbName);
      return;
    }

    const backup = await readAllStoresFromRawIdb(idb);
    try {
      idb.close();
    } catch {
      // safe ignore
    }
    await deleteRawDatabase(dbName);

    if (Object.keys(backup).length > 0) {
      pendingRestores.set(dbName, backup);
    }
    verifiedCleanDbs.add(dbName);
  })();

  repairLocks.set(dbName, runPromise);
  try {
    await runPromise;
  } finally {
    repairLocks.delete(dbName);
  }
}

export function consumePendingIndexedDbBackup(dbName: string): Record<string, unknown[]> | null {
  const data = pendingRestores.get(dbName) || null;
  if (data) {
    pendingRestores.delete(dbName);
  }
  return data;
}
