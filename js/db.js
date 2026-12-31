// Cola local de reportes sobre IndexedDB. Cada reporte guarda su imagen (Blob) y
// sus metadatos, de modo que el reporte sobrevive a recargas y falta de red.

const DB_NAME = 'censo-arboles';
const DB_VERSION = 1;
const STORE = 'reports';

let dbPromise = null;
let useMemory = false;
const memory = new Map();

function sortByCreatedDesc(reports) {
  return reports.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
}

function openDb() {
  if (useMemory) return Promise.resolve(null);
  if (typeof indexedDB === 'undefined') {
    useMemory = true;
    return Promise.resolve(null);
  }
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      let request;
      try {
        request = indexedDB.open(DB_NAME, DB_VERSION);
      } catch {
        useMemory = true;
        resolve(null);
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const store = db.createObjectStore(STORE, { keyPath: 'id' });
          store.createIndex('created_at', 'created_at', { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        useMemory = true;
        resolve(null);
      };
      request.onblocked = () => resolve(null);
    });
  }
  return dbPromise;
}

export async function getAllReports() {
  const db = await openDb();
  if (!db) return sortByCreatedDesc([...memory.values()]);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const request = tx.objectStore(STORE).getAll();
    request.onsuccess = () => resolve(sortByCreatedDesc(request.result || []));
    request.onerror = () => reject(request.error);
  });
}

export async function getReport(id) {
  const db = await openDb();
  if (!db) return memory.get(id) || null;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const request = tx.objectStore(STORE).get(id);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

export async function putReport(report) {
  const db = await openDb();
  if (!db) {
    memory.set(report.id, report);
    return report;
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(report);
    tx.oncomplete = () => resolve(report);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('No se pudo guardar el reporte'));
  });
}

export async function deleteReport(id) {
  const db = await openDb();
  if (!db) {
    memory.delete(id);
    return;
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('No se pudo borrar el reporte'));
  });
}

export async function clearReports() {
  const db = await openDb();
  if (!db) {
    memory.clear();
    return;
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
