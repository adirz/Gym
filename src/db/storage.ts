import type { CoachConnectionConfig } from '../api/protocol';
import { isAndroidApp, readDatabaseNatively, writeDatabaseNatively } from '../native';

/**
 * Local-first binary persistence layer:
 * 1) Primary: Origin Private File System (OPFS) — fast, native-like storage on Android Chrome.
 * 2) Fallback: IndexedDB — works in all browsers and private contexts where OPFS is unavailable.
 * The Android app keeps the database itself in a file of its own instead, see `native.ts`.
 */

const IDB_NAME = 'ironpulse_storage_v1';
const IDB_STORE = 'blobs';
const DB_FILE_NAME = 'ironpulse.sqlite';

function hasOpfs(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    'storage' in navigator &&
    typeof navigator.storage.getDirectory === 'function'
  );
}

async function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key: string): Promise<Uint8Array | null> {
  if (typeof indexedDB === 'undefined') return null;
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).get(key);
    req.onsuccess = () => {
      const val = req.result;
      if (val instanceof Uint8Array) resolve(val);
      else if (val instanceof ArrayBuffer) resolve(new Uint8Array(val));
      else resolve(null);
    };
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(key: string, data: Uint8Array): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(data, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDelete(key: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function readBinaryFile(path: string): Promise<Uint8Array | null> {
  if (hasOpfs()) {
    try {
      const root = await navigator.storage.getDirectory();
      const safeName = path.replace(/[^a-zA-Z0-9._-]/g, '_');
      const handle = await root.getFileHandle(safeName);
      const file = await handle.getFile();
      const buf = await file.arrayBuffer();
      return new Uint8Array(buf);
    } catch {
      // File may not exist in OPFS yet, check IDB fallback
    }
  }
  return idbGet(path);
}

export async function writeBinaryFile(path: string, bytes: Uint8Array): Promise<void> {
  if (hasOpfs()) {
    try {
      const root = await navigator.storage.getDirectory();
      const safeName = path.replace(/[^a-zA-Z0-9._-]/g, '_');
      const handle = await root.getFileHandle(safeName, { create: true });
      const writable = await handle.createWritable();
      await writable.write(bytes.slice().buffer);
      await writable.close();
      return;
    } catch {
      // Fallback to IndexedDB
    }
  }
  await idbPut(path, bytes);
}

export async function deleteBinaryFile(path: string): Promise<void> {
  if (hasOpfs()) {
    try {
      const root = await navigator.storage.getDirectory();
      const safeName = path.replace(/[^a-zA-Z0-9._-]/g, '_');
      await root.removeEntry(safeName);
    } catch {
      // Ignore if missing
    }
  }
  await idbDelete(path);
}

export async function loadPersistedSqlite(): Promise<Uint8Array | null> {
  return isAndroidApp ? readDatabaseNatively() : readBinaryFile(DB_FILE_NAME);
}

export async function savePersistedSqlite(bytes: Uint8Array): Promise<void> {
  await (isAndroidApp ? writeDatabaseNatively(bytes) : writeBinaryFile(DB_FILE_NAME, bytes));
}

export async function saveMediaBlob(prefix: 'photo' | 'video', blob: Blob): Promise<string> {
  const ext = blob.type.includes('mp4')
    ? 'mp4'
    : blob.type.includes('webm')
      ? 'webm'
      : blob.type.includes('png')
        ? 'png'
        : 'jpg';
  const path = `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const buf = new Uint8Array(await blob.arrayBuffer());
  await writeBinaryFile(path, buf);
  return path;
}

export async function loadMediaObjectUrl(path: string, mimeType = 'image/jpeg'): Promise<string | null> {
  const bytes = await readBinaryFile(path);
  if (!bytes) return null;
  const inferredMime = path.endsWith('.webm')
    ? 'video/webm'
    : path.endsWith('.mp4')
      ? 'video/mp4'
      : path.endsWith('.png')
        ? 'image/png'
        : mimeType;
  const blob = new Blob([bytes.slice().buffer], { type: inferredMime });
  return URL.createObjectURL(blob);
}

const AI_KEYS = 'ironpulse_ai_keys';

/** Kept apart from the database, so exported backups never contain them. */
export function loadAiKeys(): CoachConnectionConfig['aiKeys'] {
  try {
    return JSON.parse(localStorage.getItem(AI_KEYS) ?? '{}');
  } catch {
    // Damaged, or no browser storage, as in the tests.
    return {};
  }
}

export function saveAiKeys(keys: CoachConnectionConfig['aiKeys']): void {
  if (typeof localStorage !== 'undefined') localStorage.setItem(AI_KEYS, JSON.stringify(keys));
}
