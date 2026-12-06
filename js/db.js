/* ============================================================
   db.js — 文档库（IndexedDB），失败时退化成内存
   ============================================================ */

const DB_NAME = 'erdu';
const DB_VER = 1;
const STORE = 'docs';

let dbPromise = null;
let memory = new Map();     // 退化模式
let memoryMode = false;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) { memoryMode = true; reject(new Error('no-idb')); return; }
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const s = db.createObjectStore(STORE, { keyPath: 'id' });
        s.createIndex('lastOpenedAt', 'lastOpenedAt');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { memoryMode = true; reject(req.error); };
    req.onblocked = () => { memoryMode = true; reject(new Error('blocked')); };
  }).catch((e) => { memoryMode = true; throw e; });
  return dbPromise;
}

function reqAsync(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function allDocs() {
  if (memoryMode) return [...memory.values()];
  try {
    const db = await open();
    const tx = db.transaction(STORE, 'readonly');
    const list = await reqAsync(tx.objectStore(STORE).getAll());
    return Array.isArray(list) ? list : [];
  } catch (_) {
    return [...memory.values()];
  }
}

export async function getDoc(id) {
  if (memoryMode) return memory.get(id) || null;
  try {
    const db = await open();
    const tx = db.transaction(STORE, 'readonly');
    return (await reqAsync(tx.objectStore(STORE).get(id))) || null;
  } catch (_) {
    return memory.get(id) || null;
  }
}

export async function putDoc(doc) {
  memory.set(doc.id, doc);
  if (memoryMode) return doc;
  try {
    const db = await open();
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(doc);
    await new Promise((res, rej) => {
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error);
    });
  } catch (_) { /* 内存里已经有了一份 */ }
  return doc;
}

export async function deleteDoc(id) {
  memory.delete(id);
  if (memoryMode) return;
  try {
    const db = await open();
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(id);
    await new Promise((res) => { tx.oncomplete = res; tx.onerror = res; tx.onabort = res; });
  } catch (_) { /* ignore */ }
}

export async function clearAll() {
  memory.clear();
  if (memoryMode) return;
  try {
    const db = await open();
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).clear();
    await new Promise((res) => { tx.oncomplete = res; tx.onerror = res; tx.onabort = res; });
  } catch (_) { /* ignore */ }
}

export async function usage() {
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const { usage: u } = await navigator.storage.estimate();
      return u || 0;
    }
  } catch (_) { /* ignore */ }
  return 0;
}
