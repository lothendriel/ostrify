/**
 * Device-local storage for public relay data: relay lists and relay health. It holds no secrets and
 * nothing account-private. Writes are batched, and everything degrades to memory-only if IndexedDB
 * is unavailable or fails.
 */
const DATABASE_NAME = 'ostrify-outbox';
const DATABASE_VERSION = 1;
const STORE_NAME = 'records';
/** Bump when a stored record's shape changes. Records from other versions are ignored. */
export const OUTBOX_SCHEMA_VERSION = 1;
/** Stored data older than this is ignored on load. */
export const OUTBOX_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const WRITE_DELAY_MS = 1000;

interface StoredRecord {
  schema: number;
  savedAt: number;
  data: unknown;
}

let database: Promise<IDBDatabase | undefined> | undefined;

function openDatabase(): Promise<IDBDatabase | undefined> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(undefined);
  database ??= new Promise(resolve => {
    try {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME);
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          database = undefined;
        };
        resolve(db);
      };
      request.onerror = () => resolve(undefined);
      request.onblocked = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
  return database;
}

/** The stored data for `key`, or undefined if missing, expired, from another schema, or unreadable. */
export async function readOutboxData(key: string): Promise<unknown> {
  const db = await openDatabase();
  if (!db) return undefined;
  return new Promise(resolve => {
    try {
      const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(key);
      request.onsuccess = () => {
        const record: unknown = request.result;
        if (typeof record !== 'object' || record === null) return resolve(undefined);
        const { schema, savedAt, data } = record as Partial<StoredRecord>;
        const usable = schema === OUTBOX_SCHEMA_VERSION && typeof savedAt === 'number' && Date.now() - savedAt < OUTBOX_MAX_AGE_MS;
        resolve(usable ? data : undefined);
      };
      request.onerror = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

async function writeOutboxData(key: string, data: unknown): Promise<void> {
  const db = await openDatabase();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      const record: StoredRecord = { schema: OUTBOX_SCHEMA_VERSION, savedAt: Date.now(), data };
      transaction.objectStore(STORE_NAME).put(record, key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => resolve();
      transaction.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/** Pending snapshots, keyed by record. Each snapshot is taken at flush time, so the newest state is written. */
const pending = new Map<string, () => unknown>();
let timer: ReturnType<typeof setTimeout> | undefined;

/** Queue a write for `key`. Rapid changes are combined into one write. */
export function scheduleOutboxWrite(key: string, snapshot: () => unknown): void {
  pending.set(key, snapshot);
  timer ??= setTimeout(flushOutboxWrites, WRITE_DELAY_MS);
}

/** Write everything queued now. Called on a timer and when the page is hidden or closed. */
export function flushOutboxWrites(): void {
  if (timer !== undefined) {
    clearTimeout(timer);
    timer = undefined;
  }
  const batch = [...pending];
  pending.clear();
  for (const [key, snapshot] of batch) void writeOutboxData(key, snapshot());
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushOutboxWrites);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushOutboxWrites();
    });
  }
}
