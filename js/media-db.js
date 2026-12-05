/**
 * IndexedDB media store (`fb_media_v1`) for receipt photos.
 * Keeps full-resolution local archive images (`receipt_full`) and compact
 * synced thumbnails (`receipt_thumb`) out of localStorage and CRDT state JSON.
 * Gracefully degrades to no-op/null in environments without IndexedDB (e.g. Node).
 */

const DB_NAME = 'fb_media_v1';
const DB_VERSION = 1;
const STORE_FULL = 'receipt_full';
const STORE_THUMB = 'receipt_thumb';

let dbPromise = null;

function openMediaDb() {
  if (typeof globalThis.indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbPromise) {
    return dbPromise;
  }

  dbPromise = new Promise((resolve) => {
    try {
      const request = globalThis.indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_FULL)) {
          db.createObjectStore(STORE_FULL);
        }
        if (!db.objectStoreNames.contains(STORE_THUMB)) {
          db.createObjectStore(STORE_THUMB);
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
        dbPromise = null;
        resolve(null);
      };

      request.onblocked = () => {
        dbPromise = null;
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

function normalizeReceiptId(receiptId) {
  return typeof receiptId === 'string' ? receiptId.trim() : '';
}

function readStore(storeName, receiptId) {
  const cleanId = normalizeReceiptId(receiptId);
  if (!cleanId) {
    return Promise.resolve(null);
  }
  return openMediaDb().then((db) => {
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readonly');
        const store = tx.objectStore(storeName);
        const req = store.get(cleanId);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  });
}

export async function saveReceiptMedia(receiptId, { fullBlob, thumbBlob } = {}) {
  const cleanId = normalizeReceiptId(receiptId);
  if (!cleanId) {
    throw new TypeError('receiptId must be a non-empty string.');
  }
  const thumbBytes = thumbBlob ? Number(thumbBlob.size || 0) : 0;

  const db = await openMediaDb();
  if (!db) {
    return { receiptId: cleanId, thumbBytes };
  }

  await new Promise((resolve, reject) => {
    try {
      const tx = db.transaction([STORE_FULL, STORE_THUMB], 'readwrite');
      if (fullBlob) {
        tx.objectStore(STORE_FULL).put(fullBlob, cleanId);
      }
      if (thumbBlob) {
        tx.objectStore(STORE_THUMB).put(thumbBlob, cleanId);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to save receipt media.'));
      tx.onabort = () => reject(tx.error || new Error('Receipt media transaction aborted.'));
    } catch (err) {
      reject(err);
    }
  });

  return { receiptId: cleanId, thumbBytes };
}

export async function getReceiptThumb(receiptId) {
  return readStore(STORE_THUMB, receiptId);
}

export async function getReceiptFull(receiptId) {
  return readStore(STORE_FULL, receiptId);
}

export async function hasReceiptThumb(receiptId) {
  const cleanId = normalizeReceiptId(receiptId);
  if (!cleanId) {
    return false;
  }
  const db = await openMediaDb();
  if (!db) return false;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_THUMB, 'readonly');
      const store = tx.objectStore(STORE_THUMB);
      const req = store.getKey(cleanId);
      req.onsuccess = () => resolve(req.result !== undefined);
      req.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function deleteReceiptMedia(receiptId) {
  const cleanId = normalizeReceiptId(receiptId);
  if (!cleanId) {
    return;
  }
  const db = await openMediaDb();
  if (!db) return;

  await new Promise((resolve) => {
    try {
      const tx = db.transaction([STORE_FULL, STORE_THUMB], 'readwrite');
      tx.objectStore(STORE_FULL).delete(cleanId);
      tx.objectStore(STORE_THUMB).delete(cleanId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function blobToBase64(blob) {
  if (!blob) return '';
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);

  if (typeof globalThis.Buffer === 'function') {
    return globalThis.Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }

  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToBlob(b64, mimeType = 'image/jpeg') {
  if (typeof b64 !== 'string' || !b64.trim()) {
    return new Blob([], { type: mimeType });
  }
  const cleaned = b64.includes(',') && b64.trimStart().startsWith('data:')
    ? b64.slice(b64.indexOf(',') + 1)
    : b64.trim();

  let bytes;
  if (typeof globalThis.Buffer === 'function') {
    const buf = globalThis.Buffer.from(cleaned, 'base64');
    bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } else {
    const binary = atob(cleaned);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
  }

  return new Blob([bytes], { type: mimeType });
}
