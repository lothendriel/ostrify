/**
 * The browser-session limit for relay catalog capture, shared by everyone.
 *
 * The limit is published by an allowlisted setter as a replaceable NIP-78 event (kind 30078). Every
 * visitor reads it and uses the newest event from a trusted setter. Setters are the only pubkeys whose
 * events count, so anyone else can't change the limit. The last value read is cached in IndexedDB, so
 * the limit is known immediately on the next visit, before the relay answers.
 *
 * Only the limit is shared or persisted. Attempt counts stay per browser session.
 */
import type { NostrEvent, NPool } from '@nostrify/nostrify';
import { AUDIO_CATALOG_CAPTURE_ALLOWED_PUBKEYS, DEFAULT_AUDIO_CATALOG_CAPTURE_LIMIT } from '@/lib/audioCatalogCapture';
import { OSTRIFY_RELAY_URL } from '@/lib/appRelays';

export const CAPTURE_LIMIT_KIND = 30078;
export const CAPTURE_LIMIT_ID = 'ostrify-capture-limit-v1';
export const CAPTURE_LIMIT_ALT = 'Ostrify shared relay capture limit';
/** Largest limit a setter can publish. Matches the cap used by the capture code. */
export const MAX_SHARED_CAPTURE_LIMIT = 1_000_000;

/** Allowed values: a positive whole number, or null for unlimited. */
export type SharedCaptureLimit = number | null;

const DB_NAME = 'ostrify-capture-settings';
const DB_VERSION = 1;
const STORE = 'settings';
const CACHE_KEY = 'shared-limit';

export function isValidSharedLimit(value: unknown): value is SharedCaptureLimit {
  return value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= MAX_SHARED_CAPTURE_LIMIT);
}

/** Parse a limit event's content. Anything malformed is rejected. */
export function parseSharedLimitContent(content: string): SharedCaptureLimit | undefined {
  try {
    const parsed: unknown = JSON.parse(content);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
    const limit = (parsed as { limit?: unknown }).limit;
    return isValidSharedLimit(limit) ? limit : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The newest limit published by a trusted setter. Events from anyone else are ignored, and so is a
 * forged or unsigned event. Returns undefined when no trusted limit exists.
 */
export function sharedLimitFromEvents(events: NostrEvent[]): SharedCaptureLimit | undefined {
  const trusted = events
    .filter(event =>
      event.kind === CAPTURE_LIMIT_KIND
      && AUDIO_CATALOG_CAPTURE_ALLOWED_PUBKEYS.has(event.pubkey.toLowerCase())
      && event.tags.some(([name, value]) => name === 'd' && value === CAPTURE_LIMIT_ID))
    .sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? -1 : 1));
  for (const event of trusted) {
    const limit = parseSharedLimitContent(event.content);
    if (limit !== undefined) return limit;
  }
  return undefined;
}

/** Fetch the current shared limit from the Ostrify relay, from trusted setters only. */
export async function fetchSharedCaptureLimit(nostr: NPool, signal: AbortSignal): Promise<SharedCaptureLimit | undefined> {
  const events = await nostr.relay(OSTRIFY_RELAY_URL).query(
    [{ kinds: [CAPTURE_LIMIT_KIND], authors: [...AUDIO_CATALOG_CAPTURE_ALLOWED_PUBKEYS], '#d': [CAPTURE_LIMIT_ID], limit: 10 }],
    { signal },
  );
  const limit = sharedLimitFromEvents(events);
  if (limit !== undefined) await writeCachedSharedLimit(limit);
  return limit;
}

/**
 * Build the signed-by-the-signer event for a new shared limit. The setter's signer signs it, and the
 * caller publishes it to the Ostrify relay.
 */
export function sharedLimitTemplate(limit: SharedCaptureLimit) {
  return {
    kind: CAPTURE_LIMIT_KIND,
    content: JSON.stringify({ limit }),
    tags: [['d', CAPTURE_LIMIT_ID], ['alt', CAPTURE_LIMIT_ALT]],
  };
}

function openDatabase(): Promise<IDBDatabase | undefined> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(undefined);
  return new Promise(resolve => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(undefined);
      request.onblocked = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

/** The last shared limit this browser read or set, or the default if none is cached. */
export async function readCachedSharedLimit(): Promise<SharedCaptureLimit> {
  const db = await openDatabase();
  if (!db) return DEFAULT_AUDIO_CATALOG_CAPTURE_LIMIT;
  return new Promise(resolve => {
    try {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(CACHE_KEY);
      request.onsuccess = () => {
        const value: unknown = request.result;
        resolve(isValidSharedLimit(value) ? value : DEFAULT_AUDIO_CATALOG_CAPTURE_LIMIT);
      };
      request.onerror = () => resolve(DEFAULT_AUDIO_CATALOG_CAPTURE_LIMIT);
    } catch {
      resolve(DEFAULT_AUDIO_CATALOG_CAPTURE_LIMIT);
    } finally {
      db.close();
    }
  });
}

export async function writeCachedSharedLimit(limit: SharedCaptureLimit): Promise<void> {
  const db = await openDatabase();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const transaction = db.transaction(STORE, 'readwrite');
      transaction.objectStore(STORE).put(limit, CACHE_KEY);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => resolve();
      transaction.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}
