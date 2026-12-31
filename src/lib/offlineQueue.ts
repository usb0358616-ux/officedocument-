// Offline queue & read cache using IndexedDB for LAN disconnects (Android & Web)

const DB_NAME = 'unified_registry_offline_v1';
const DB_VERSION = 1;
const QUEUE_STORE = 'pending_actions';

export interface QueuedAction {
  id: string;
  kind: 'json_request' | 'raw_upload';
  method: 'POST' | 'PUT';
  path: string;
  payload?: Record<string, unknown>;
  file?: {name: string; type: string; data: ArrayBuffer};
  extraFields?: Record<string, string>;
  label: string;
  created_at: string;
  device_name: string;
}

function openOfflineDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB غير مدعوم'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(QUEUE_STORE)) {
        db.createObjectStore(QUEUE_STORE, {keyPath: 'id'});
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function enqueueOfflineAction(action: Omit<QueuedAction, 'id' | 'created_at'>): Promise<QueuedAction> {
  const db = await openOfflineDb();
  const full: QueuedAction = {
    ...action,
    id: crypto.randomUUID(),
    created_at: new Date().toISOString(),
  };
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(QUEUE_STORE, 'readwrite');
    tx.objectStore(QUEUE_STORE).put(full);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  return full;
}

export async function listOfflineActions(): Promise<QueuedAction[]> {
  try {
    const db = await openOfflineDb();
    return await new Promise<QueuedAction[]>((resolve, reject) => {
      const tx = db.transaction(QUEUE_STORE, 'readonly');
      const req = tx.objectStore(QUEUE_STORE).getAll();
      req.onsuccess = () => {
        const list = (req.result || []) as QueuedAction[];
        list.sort((a, b) => a.created_at.localeCompare(b.created_at));
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function removeOfflineAction(id: string): Promise<void> {
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(QUEUE_STORE, 'readwrite');
    tx.objectStore(QUEUE_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function countOfflineActions(): Promise<number> {
  const items = await listOfflineActions();
  return items.length;
}
