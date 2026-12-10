/**
 * Local IndexedDB Capture Queue for Visual Slide & Diagram Capture.
 * Keeps heavy PNG Blobs strictly in IndexedDB (never chrome.storage.local),
 * with an automatic in-memory fallback when running outside a browser (Node tests).
 */

const DB_NAME = 'cpd_capture_queue_db';
const DB_VERSION = 1;
const STORE_NAME = 'captures';
const MAX_COMPLETED_HISTORY = 25;

export const BACKOFF_MINUTES = [2, 5, 15, 30];

export function computeBackoffDelayMs(retryCount) {
  const idx = Math.max(0, Math.min(BACKOFF_MINUTES.length - 1, (Number(retryCount) || 1) - 1));
  return BACKOFF_MINUTES[idx] * 60 * 1000;
}

const memoryStore = new Map();
let dbPromise = null;

function hasIndexedDb() {
  return typeof indexedDB !== 'undefined' && typeof indexedDB.open === 'function';
}

function cloneRecord(record) {
  if (!record || typeof record !== 'object') return null;
  const copy = { ...record };
  return copy;
}

function stripBlob(record) {
  if (!record || typeof record !== 'object') return null;
  const { imageBlob, ...meta } = record;
  return {
    ...meta,
    hasImageBlob: Boolean(imageBlob),
    blobBytes: imageBlob && typeof imageBlob.size === 'number' ? imageBlob.size : 0
  };
}

function openDb() {
  if (!hasIndexedDb()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('status', 'status', { unique: false });
        store.createIndex('capturedAt', 'capturedAt', { unique: false });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('Failed opening capture queue IndexedDB.'));
    };
  });

  return dbPromise;
}

async function readAllRaw() {
  const db = await openDb();
  if (!db) {
    return Array.from(memoryStore.values()).map(cloneRecord);
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.getAll();
    req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
    req.onerror = () => reject(req.error || new Error('Failed reading capture queue.'));
  });
}

async function writeRaw(record) {
  const db = await openDb();
  if (!db) {
    memoryStore.set(record.id, cloneRecord(record));
    return record;
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.put(record);
    tx.oncomplete = () => resolve(record);
    tx.onerror = () => reject(tx.error || new Error('Failed writing capture queue entry.'));
  });
}

async function deleteRaw(id) {
  const db = await openDb();
  if (!db) {
    memoryStore.delete(id);
    return;
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Failed deleting capture queue entry.'));
  });
}

export async function enqueueCapture(item) {
  const nowIso = new Date().toISOString();
  const record = {
    id: String(item.id),
    imageBlob: item.imageBlob || null,
    courseId: item.courseId || null,
    courseName: String(item.courseName || 'General').trim() || 'General',
    lectureKey: String(item.lectureKey || ''),
    lectureTitle: String(item.lectureTitle || ''),
    pageTitle: String(item.pageTitle || 'Course Screen').trim(),
    pageUrl: String(item.pageUrl || ''),
    capturedAt: item.capturedAt || nowIso,
    status: item.status || 'queued',
    retryCount: Number(item.retryCount) || 0,
    nextRetryAt: item.nextRetryAt || null,
    lastError: item.lastError || null,
    lastErrorCode: item.lastErrorCode || null,
    processedMode: item.processedMode || null,
    driveFileId: item.driveFileId || null,
    driveWebViewLink: item.driveWebViewLink || null,
    driveFilename: item.driveFilename || null,
    localRelativePath: item.localRelativePath || null,
    preProcessingStatus: item.preProcessingStatus || null,
    completedAt: item.completedAt || null,
    updatedAt: nowIso
  };
  await writeRaw(record);
  return stripBlob(record);
}

export async function getCaptureById(id) {
  const db = await openDb();
  if (!db) {
    return cloneRecord(memoryStore.get(id) || null);
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error || new Error('Failed loading capture item.'));
  });
}

export async function updateCapture(id, patch) {
  const existing = await getCaptureById(id);
  if (!existing) return null;
  const updated = {
    ...existing,
    ...(patch || {}),
    id: existing.id,
    updatedAt: new Date().toISOString()
  };
  await writeRaw(updated);
  return stripBlob(updated);
}

export async function listCaptureMetadata({ includeCompleted = false } = {}) {
  const all = await readAllRaw();
  const filtered = includeCompleted
    ? all
    : all.filter((item) => item && item.status !== 'completed');

  filtered.sort((a, b) => Date.parse(a.capturedAt || 0) - Date.parse(b.capturedAt || 0));
  return filtered.map(stripBlob);
}

export async function completeCaptureAndPurgeBlob(id, { processedMode = 'gemini' } = {}) {
  const nowIso = new Date().toISOString();
  const updated = await updateCapture(id, {
    status: 'completed',
    imageBlob: null,
    nextRetryAt: null,
    lastError: null,
    lastErrorCode: null,
    processedMode,
    completedAt: nowIso
  });

  // Bound retained metadata history cleanly
  const all = await readAllRaw();
  const completed = all
    .filter((item) => item && item.status === 'completed')
    .sort((a, b) => Date.parse(b.completedAt || b.updatedAt || 0) - Date.parse(a.completedAt || a.updatedAt || 0));

  for (const stale of completed.slice(MAX_COMPLETED_HISTORY)) {
    await deleteRaw(stale.id);
  }
  return updated;
}

export async function deleteCapture(id) {
  await deleteRaw(id);
  return true;
}

export async function clearAllCaptures() {
  const db = await openDb();
  if (!db) {
    memoryStore.clear();
    return;
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Failed clearing capture queue.'));
  });
}

export async function recoverStuckProcessingCaptures({ staleMs = 120000, excludeIds = [] } = {}) {
  const all = await readAllRaw();
  const now = Date.now();
  const excludeSet = new Set(Array.isArray(excludeIds) ? excludeIds : Array.from(excludeIds || []));
  let recovered = 0;

  for (const item of all) {
    if (!item || item.status !== 'processing') continue;
    if (excludeSet.has(item.id)) continue;
    const updatedMs = Date.parse(item.updatedAt || item.capturedAt || 0) || 0;
    if (staleMs <= 0 || now - updatedMs >= staleMs) {
      const restoredStatus = item.driveFileId
        ? 'saved_to_drive'
        : item.preProcessingStatus || 'queued';
      await updateCapture(item.id, {
        status: restoredStatus,
        preProcessingStatus: null
      });
      recovered += 1;
    }
  }
  return recovered;
}
