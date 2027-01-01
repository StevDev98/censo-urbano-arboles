// Cola local de reportes sobre IndexedDB. Cada reporte guarda su imagen (Blob) y
// sus metadatos, de modo que el reporte sobrevive a recargas y falta de red.

const DB_NAME = 'censo-arboles';
const DB_VERSION = 1;
const STORE = 'reports';

let dbPromise = null;
let useMemory = false;
const memory = new Map();
const knownIds = new Set();
const deletedIds = new Set();
let writeQueue = Promise.resolve();

function sortByCreatedDesc(reports) {
  return reports.sort((a, b) => {
    const aTime = new Date(a?.created_at).getTime();
    const bTime = new Date(b?.created_at).getTime();
    return (Number.isFinite(bTime) ? bTime : 0) - (Number.isFinite(aTime) ? aTime : 0);
  });
}

function remember(id) {
  if (typeof id === 'string' && id) knownIds.add(id);
}

// Las escrituras se ejecutan en orden de llamada. Así un borrado nunca puede
// quedar pisado por una escritura que ya estaba en curso.
function enqueueWrite(task) {
  const result = writeQueue.then(task);
  writeQueue = result.catch(() => {});
  return result;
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
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        useMemory = true;
        resolve(null);
      };
      request.onblocked = () => {
        useMemory = true;
        resolve(null);
      };
    });
  }
  return dbPromise;
}

export async function getAllReports() {
  const db = await openDb();
  if (!db) {
    const reports = [...memory.values()].filter((report) => !deletedIds.has(report.id));
    reports.forEach((report) => remember(report.id));
    return sortByCreatedDesc(reports);
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const request = tx.objectStore(STORE).getAll();
    let result = [];
    request.onsuccess = () => {
      result = request.result || [];
      result.forEach((report) => remember(report.id));
    };
    tx.oncomplete = () => {
      resolve(sortByCreatedDesc(result.filter((report) => !deletedIds.has(report.id))));
    };
    tx.onerror = () => reject(tx.error || request.error || new Error('No se pudieron leer los reportes'));
    tx.onabort = () => reject(tx.error || new Error('No se pudieron leer los reportes'));
  });
}

export async function getReport(id) {
  if (deletedIds.has(id)) return null;
  const db = await openDb();
  if (!db) return memory.get(id) || null;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const request = tx.objectStore(STORE).get(id);
    let result = null;
    request.onsuccess = () => {
      result = request.result || null;
      if (result) remember(result.id);
    };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error || request.error || new Error('No se pudo leer el reporte'));
    tx.onabort = () => reject(tx.error || new Error('No se pudo leer el reporte'));
  });
}

export function putReport(report) {
  if (!report || typeof report !== 'object' || !report.id) {
    return Promise.reject(new Error('El reporte no tiene id.'));
  }
  remember(report.id);
  return enqueueWrite(async () => {
    if (deletedIds.has(report.id)) return report;
    const db = await openDb();
    if (!db) {
      memory.set(report.id, report);
      return report;
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(report);
      tx.oncomplete = () => resolve(report);
      tx.onerror = () => reject(tx.error || new Error('No se pudo guardar el reporte'));
      tx.onabort = () => reject(tx.error || new Error('No se pudo guardar el reporte'));
    });
  });
}

export function deleteReport(id) {
  remember(id);
  deletedIds.add(id);
  return enqueueWrite(async () => {
    const db = await openDb();
    if (!db) {
      memory.delete(id);
      return;
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('No se pudo borrar el reporte'));
      tx.onabort = () => reject(tx.error || new Error('No se pudo borrar el reporte'));
    });
  });
}

export function clearReports() {
  for (const id of knownIds) deletedIds.add(id);
  knownIds.clear();
  return enqueueWrite(async () => {
    const db = await openDb();
    if (!db) {
      memory.clear();
      return;
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('No se pudieron borrar los reportes'));
      tx.onabort = () => reject(tx.error || new Error('No se pudieron borrar los reportes'));
    });
  });
}
