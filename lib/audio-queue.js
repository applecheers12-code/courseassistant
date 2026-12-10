/**
 * Local IndexedDB Meeting Audio Queue for unlimited local Whisper transcription.
 * Keeps audio Blobs strictly in IndexedDB (never chrome.storage.local),
 * with an automatic in-memory fallback when running outside a browser (Node tests).
 */

const DB_NAME = 'cpd_meeting_audio_queue_db';
const DB_VERSION = 1;
const STORE_NAME = 'meeting_audio';
const MAX_COMPLETED_HISTORY = 25;

const memoryStore = new Map();
let dbPromise = null;

function hasIndexedDb() {
  return typeof indexedDB !== 'undefined' && typeof indexedDB.open === 'function';
}

function cloneRecord(record) {
  if (!record || typeof record !== 'object') return null;
  return { ...record };
}

function stripBlob(record) {
  if (!record || typeof record !== 'object') return null;
  const { audioBlob, ...meta } = record;
  return {
    ...meta,
    hasAudioBlob: Boolean(audioBlob),
    blobBytes: audioBlob && typeof audioBlob.size === 'number' ? audioBlob.size : Number(meta.byteLength) || 0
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
        store.createIndex('recordedAt', 'recordedAt', { unique: false });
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
      reject(req.error || new Error('Failed opening meeting audio queue IndexedDB.'));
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
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
    req.onerror = () => reject(req.error || new Error('Failed reading meeting audio queue.'));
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
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve(record);
    tx.onerror = () => reject(tx.error || new Error('Failed writing meeting audio queue entry.'));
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
    tx.onerror = () => reject(tx.error || new Error('Failed deleting meeting audio queue entry.'));
  });
}

export async function enqueueMeetingAudio(item) {
  const nowIso = new Date().toISOString();
  const record = {
    id: String(item.id),
    audioBlob: item.audioBlob || null,
    mimeType: String(item.mimeType || 'audio/webm'),
    byteLength: Number(item.byteLength) || (item.audioBlob?.size || 0),
    filename: String(item.filename || `meeting-audio-${Date.now()}.webm`),
    courseId: item.courseId || null,
    courseName: String(item.courseName || 'General').trim() || 'General',
    meetingKey: String(item.meetingKey || ''),
    meetingTitle: String(item.meetingTitle || 'Web Meeting').trim(),
    lectureTitle: String(item.lectureTitle || ''),
    platformLabel: String(item.platformLabel || 'Web Meeting'),
    pageUrl: String(item.pageUrl || ''),
    driveFileId: item.driveFileId || null,
    driveWebViewLink: item.driveWebViewLink || null,
    localRelativePath: item.localRelativePath || null,
    jobId: item.jobId || null,
    progress: Number(item.progress) || 0,
    status: item.status || 'waiting_for_whisper',
    lastError: item.lastError || null,
    recordedAt: item.recordedAt || nowIso,
    completedAt: item.completedAt || null,
    updatedAt: nowIso
  };
  await writeRaw(record);
  return stripBlob(record);
}

export async function getMeetingAudioById(id) {
  const db = await openDb();
  if (!db) {
    return cloneRecord(memoryStore.get(id) || null);
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error || new Error('Failed loading meeting audio item.'));
  });
}

export async function updateMeetingAudio(id, patch) {
  const existing = await getMeetingAudioById(id);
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

export async function listMeetingAudioMetadata({ includeCompleted = false } = {}) {
  const all = await readAllRaw();
  const filtered = includeCompleted
    ? all
    : all.filter((item) => item && item.status !== 'completed');

  filtered.sort((a, b) => Date.parse(a.recordedAt || 0) - Date.parse(b.recordedAt || 0));
  return filtered.map(stripBlob);
}

export async function completeMeetingAudioAndPurgeBlob(id) {
  const nowIso = new Date().toISOString();
  const updated = await updateMeetingAudio(id, {
    status: 'completed',
    audioBlob: null,
    progress: 1,
    lastError: null,
    completedAt: nowIso
  });

  const all = await readAllRaw();
  const completed = all
    .filter((item) => item && item.status === 'completed')
    .sort((a, b) => Date.parse(b.completedAt || b.updatedAt || 0) - Date.parse(a.completedAt || a.updatedAt || 0));

  for (const stale of completed.slice(MAX_COMPLETED_HISTORY)) {
    await deleteRaw(stale.id);
  }
  return updated;
}

export async function deleteMeetingAudio(id) {
  await deleteRaw(id);
  return true;
}

export async function clearAllMeetingAudio() {
  const db = await openDb();
  if (!db) {
    memoryStore.clear();
    return;
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Failed clearing meeting audio queue.'));
  });
}
