// IndexedDB layer. Used by the service worker and by the extension pages
// (they share the chrome-extension:// origin, so they see the same database).
//
// Stores:
//   sessions  { id, rootNodeId, title, customName, createdAt, updatedAt, starred, nodeCount }
//   nodes     { id, sessionId, parentId, url, title, faviconUrl, tabId, visitedAt,
//               timeSpentMs, starred, collapsed, transition }
//   tabs      { tabId, nodeId, sessionId, pendingParentId, trail[], trailIndex, prerender }
//   meta      { key, value }   settings, timing, recentlyClosed, ...

const DB_NAME = 'rabbit-hole';
const DB_VERSION = 1;
export const ALL_STORES = ['sessions', 'nodes', 'tabs', 'meta'];

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('sessions')) {
        const s = db.createObjectStore('sessions', { keyPath: 'id' });
        s.createIndex('createdAt', 'createdAt');
        s.createIndex('updatedAt', 'updatedAt');
      }
      if (!db.objectStoreNames.contains('nodes')) {
        const n = db.createObjectStore('nodes', { keyPath: 'id' });
        n.createIndex('sessionId', 'sessionId');
        n.createIndex('parentId', 'parentId');
        n.createIndex('visitedAt', 'visitedAt');
      }
      if (!db.objectStoreNames.contains('tabs')) {
        db.createObjectStore('tabs', { keyPath: 'tabId' });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      db.onclose = () => { dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
    req.onblocked = () => console.warn('[RabbitHole] DB open blocked by another connection');
  });
  return dbPromise;
}

/** Wrap an IDBRequest in a promise. */
export function req(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Run fn inside one transaction. fn receives an object of object stores keyed by name.
 * Only await IDB requests inside fn (no other async work) or the transaction auto-commits.
 * Resolves with fn's return value once the transaction has committed.
 */
export async function tx(storeNames, mode, fn) {
  const names = [].concat(storeNames);
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(names, mode);
    const stores = {};
    for (const n of names) stores[n] = t.objectStore(n);
    let result;
    Promise.resolve()
      .then(() => fn(stores, t))
      .then(
        (r) => { result = r; },
        (err) => { try { t.abort(); } catch { /* already finished */ } reject(err); }
      );
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Transaction aborted'));
  });
}

export const get = (store, key) => tx(store, 'readonly', (s) => req(s[store].get(key)));
export const getAll = (store) => tx(store, 'readonly', (s) => req(s[store].getAll()));
export const put = (store, value) => tx(store, 'readwrite', (s) => req(s[store].put(value)));
export const del = (store, key) => tx(store, 'readwrite', (s) => req(s[store].delete(key)));
export const getAllByIndex = (store, index, key) =>
  tx(store, 'readonly', (s) => req(s[store].index(index).getAll(key)));

export async function getMeta(key, fallback = null) {
  const row = await get('meta', key);
  return row === undefined ? fallback : row.value;
}
export const setMeta = (key, value) => put('meta', { key, value });

export function clearAll() {
  return tx(ALL_STORES, 'readwrite', (s) =>
    Promise.all(ALL_STORES.map((n) => req(s[n].clear())))
  );
}
