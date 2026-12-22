import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { isBlockedArtist } from "@/lib/artistBlocklist";

const DATABASE_NAME = "ostrify-public-page-cache";
const DATABASE_VERSION = 1;
const STORE_NAME = "queries";
const CACHE_KEY = "public-pages-v1";
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 160;
const MAX_ENTRY_BYTES = 2_500_000;
const MAX_TOTAL_BYTES = 12_000_000;
const WRITE_DELAY_MS = 400;
const MUSIC_CATEGORIES = new Set(["rock", "electronic", "hiphop", "jazz", "classical", "folk", "pop", "ambient", "bitcoin", "general"]);
const WAVLAKE_GENRES = new Set(["Rock", "Alternative", "Electronic", "Dance/EDM", "Hip-Hop/Rap", "Jazz", "Blues", "R&B/Soul", "Classical", "Singer/Songwriter", "Country", "Pop", "New Age"]);
const MUSIC_NEWS_TAGS = new Set(["music", "musicnews", "newmusic", "musicindustry", "musicjournalism", "musicreview", "albumreview", "musicbusiness", "musictechnology", "concert", "livemusic"]);
const AUDIOBOOK_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,159}$/i;
const WAVLAKE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface PersistedQuery {
  queryKey: QueryKey;
  data: unknown;
  updatedAt: number;
}

function hasSafeRelayKey(value: unknown): value is string {
  if (typeof value !== "string" || !value) return false;
  return value.split("|").every((relay) => {
    try {
      const url = new URL(relay);
      return (url.protocol === "wss:" || url.protocol === "ws:") && !url.username && !url.password && !url.search && !url.hash;
    } catch {
      return false;
    }
  });
}

function hasSafePublicUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function hasSafeServiceKey(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.startsWith("/api/")) return !value.startsWith("//") && !value.includes("\\");
  return hasSafePublicUrl(value);
}

function isViewerIdentity(value: unknown): value is string {
  return value === "public" || (typeof value === "string" && /^[0-9a-f]{64}$/i.test(value));
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === "string");
}

function removeHiddenMusic(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(removeHiddenMusic).filter(item => item !== undefined);
  if (typeof value !== "object" || value === null) return value;
  const record = value as Record<string, unknown>;
  if (record.visibility === "hidden") return undefined;
  if (Array.isArray(record.tags) && record.tags.some((tag: unknown) => Array.isArray(tag) && tag[0] === "ostrify_visibility" && tag[1] === "hidden")) return undefined;
  if (typeof record.pubkey === "string" && isBlockedArtist(record.pubkey)) return undefined;
  const sanitized: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) {
    const safeItem = removeHiddenMusic(item);
    if (safeItem !== undefined) sanitized[key] = safeItem;
  }
  return sanitized;
}

function isPublicPageQueryKey(queryKey: QueryKey): boolean {
  const [scope, subtype, id, extra] = queryKey;
  if (scope === "nostr" && subtype === "author") {
    return typeof id === "string" && /^[0-9a-f]{64}$/i.test(id) && extra === undefined && queryKey.length === 3;
  }
  if (scope === "nostr" && subtype === "music-calendar-relay") {
    return typeof id === "string" && !id.includes("|") && hasSafeRelayKey(id) && extra === undefined && queryKey.length === 3;
  }
  if (scope === "artist-tracks") {
    return typeof subtype === "string" && /^[0-9a-f]{64}$/i.test(subtype) && hasSafeRelayKey(id) && extra === "public" && queryKey.length === 4;
  }
  if (scope === "artist-identified-tracks") {
    return typeof subtype === "string" && /^[0-9a-f]{64}$/i.test(subtype) && id === "public" && queryKey.length === 3;
  }

  if (scope === "tracks" && queryKey.length === 7) {
    const limit = queryKey[1];
    const topic = queryKey[2];
    const author = queryKey[3];
    const authors = queryKey[4];
    const relayKey = queryKey[5];
    const viewer = queryKey[6];
    return typeof limit === "number" && Number.isInteger(limit) && limit > 0 && limit <= 300 && topic === "" && author === "" && authors === "" && hasSafeRelayKey(relayKey) && viewer === "public";
  }
  if (scope === "network-pulse") {
    return hasSafeRelayKey(subtype) && id === undefined && extra === undefined && queryKey.length === 2;
  }
  if (scope === "home-tracks" || scope === "fresh-nostr-tracks") {
    return hasSafeRelayKey(subtype) && isViewerIdentity(id) && extra === undefined && queryKey.length === 3 && subtype.length <= 2048;
  }
  if (scope === "category-tracks") {
    return typeof subtype === "string" && MUSIC_CATEGORIES.has(subtype) && hasSafeRelayKey(id) && extra === "public" && queryKey.length === 4;
  }
  if (scope === "wavlake" && subtype === "catalog") {
    return (id === "" || (typeof id === "string" && WAVLAKE_ID_PATTERN.test(id))) && extra === undefined && queryKey.length === 3;
  }
  if (scope === "wavlake" && subtype === "genre-catalog") {
    return typeof id === "string" && WAVLAKE_GENRES.has(id) && extra === undefined && queryKey.length === 3;
  }
  if (scope === "wavlake" && subtype === "browse-releases") {
    return (id === "artist" || id === "album") && extra === undefined && queryKey.length === 3;
  }
  if (scope === "wavlake" && subtype === "rankings") {
    return id === "sats" && extra === 30 && queryKey.length === 4;
  }
  if (scope === "wavlake" && (subtype === "artist" || subtype === "album")) {
    return typeof id === "string" && WAVLAKE_ID_PATTERN.test(id) && extra === undefined && queryKey.length === 3;
  }
  if (scope === "wavlake" && subtype === "search") {
    return typeof id === "string" && id.length <= 120 && extra === undefined && queryKey.length === 3;
  }
  if (scope === "wavlake" && subtype === "track-detail") {
    return typeof id === "string" && WAVLAKE_ID_PATTERN.test(id) && extra === undefined && queryKey.length === 3;
  }
  if (scope === "music-news-v3") {
    return isStringArray(subtype) && subtype.length === MUSIC_NEWS_TAGS.size && subtype.every(tag => MUSIC_NEWS_TAGS.has(tag)) && (id === "home" || id === "full") && extra === undefined && queryKey.length === 3;
  }
  if (scope === "music-publisher-profiles") {
    return isStringArray(subtype) && subtype.length <= 200 && subtype.every(pubkey => /^[0-9a-f]{64}$/i.test(pubkey)) && id === undefined && extra === undefined && queryKey.length === 2;
  }
  if (scope === "tunestr-live-streams") {
    return hasSafeRelayKey(subtype) && id === "v2" && extra === undefined && queryKey.length === 3;
  }
  if (scope === "ostrify-public-playlists") {
    return hasSafeRelayKey(subtype) && id === "" && extra === undefined && queryKey.length === 3;
  }
  if (scope === "ostrify-directory") {
    return hasSafeRelayKey(subtype) && id === undefined && extra === undefined && queryKey.length === 2;
  }
  if (scope === "music-discovery") {
    if (typeof subtype !== "string" || id !== undefined || extra !== undefined || queryKey.length !== 2) return false;
    const separator = subtype.lastIndexOf("|viewer:");
    if (separator < 0) return false;
    const viewer = subtype.slice(separator + "|viewer:".length);
    return hasSafeRelayKey(subtype.slice(0, separator)) && isViewerIdentity(viewer) && queryKey.length === 2;
  }

  if (scope === "podcast-episodes" && subtype === "nostr-feed") return hasSafeRelayKey(id) && extra === undefined && queryKey.length === 3;
  if (scope === "podcast-shows") return (subtype === "nostr" && hasSafeRelayKey(id) && extra === undefined && queryKey.length === 3) || (subtype === "fountain" && id === undefined && extra === undefined && queryKey.length === 2);
  if (scope === "podcast-show-episodes") return typeof subtype === "string" && /^[0-9a-f]{64}$/i.test(subtype) && hasSafeRelayKey(id) && extra === undefined && queryKey.length === 3;
  if (scope === "fountain-show") return typeof subtype === "string" && /^[^\s]{1,512}$/.test(subtype) && hasSafeServiceKey(id) && extra === undefined && queryKey.length === 3;
  if (scope === "fountain-rss-episodes") return hasSafePublicUrl(subtype) && typeof id === "string" && /^[^\s]{1,513}$/.test(id) && hasSafeServiceKey(extra) && queryKey.length === 4;
  if (scope === "podcast-index" && subtype === "feed") return hasSafePublicUrl(id) && extra === undefined && queryKey.length === 3;
  if (scope === "podcast-index" && subtype === "episode-detail") return typeof id === "number" && Number.isInteger(id) && id > 0 && extra === undefined && queryKey.length === 3;
  if (scope === "podcast-index" && subtype === "search") return typeof id === "string" && id.length >= 2 && id.length <= 120 && extra === undefined && queryKey.length === 3;
  if (scope === "podcast-index" && subtype === "episode-search") return typeof id === "string" && id.length >= 2 && id.length <= 120 && extra === undefined && queryKey.length === 3;
  if (scope === "podcast-index" && subtype === "episodes") return ((typeof id === "number" && Number.isInteger(id) && id > 0) || hasSafePublicUrl(id)) && typeof extra === "string" && extra.length <= 240 && queryKey.length === 4;
  if (scope === "librivox-catalog" || scope === "gutenberg-audiobook-catalog") {
    return typeof subtype === "string" && subtype.length <= 120 && (id === "title" || id === "author") && extra === undefined && queryKey.length === 3;
  }
  if (scope === "librivox-book" || scope === "gutenberg-audiobook") {
    return typeof subtype === "string" && AUDIOBOOK_ID_PATTERN.test(subtype) && id === undefined && extra === undefined && queryKey.length === 2;
  }
  return false;
}

function openDatabase(): Promise<IDBDatabase | undefined> {
  if (typeof indexedDB === "undefined") return Promise.resolve(undefined);
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(STORE_NAME)) database.createObjectStore(STORE_NAME);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(undefined);
      request.onblocked = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

async function readPersistedQueries(): Promise<PersistedQuery[]> {
  const database = await openDatabase();
  if (!database) return [];
  return new Promise((resolve) => {
    try {
      const transaction = database.transaction(STORE_NAME, "readonly");
      const request = transaction.objectStore(STORE_NAME).get(CACHE_KEY);
      request.onsuccess = () => {
        const value: unknown = request.result;
        if (!Array.isArray(value)) {
          resolve([]);
          return;
        }
        const entries = value.filter((item): item is PersistedQuery => {
          if (typeof item !== "object" || item === null) return false;
          const entry = item as Partial<PersistedQuery>;
          return Array.isArray(entry.queryKey) && typeof entry.updatedAt === "number" && Number.isFinite(entry.updatedAt) && "data" in entry;
        });
        resolve(entries);
      };
      request.onerror = () => resolve([]);
      transaction.oncomplete = () => database.close();
      transaction.onerror = () => { database.close(); resolve([]); };
      transaction.onabort = () => { database.close(); resolve([]); };
    } catch {
      database.close();
      resolve([]);
    }
  });
}

async function writePersistedQueries(entries: PersistedQuery[]): Promise<void> {
  const database = await openDatabase();
  if (!database) return;
  await new Promise<void>((resolve) => {
    try {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      transaction.objectStore(STORE_NAME).put(entries, CACHE_KEY);
      transaction.oncomplete = () => { database.close(); resolve(); };
      transaction.onerror = () => { database.close(); resolve(); };
      transaction.onabort = () => { database.close(); resolve(); };
    } catch {
      database.close();
      resolve();
    }
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Each infinite query's `getNextPageParam` and page consumers read fields from
 * its own page shape. A restored page missing those fields throws as soon as
 * the observer is created, so every page is checked against its query's shape.
 */
const INFINITE_PAGE_VALIDATORS: Record<string, (page: unknown) => boolean> = {
  "music-discovery": (page) => isRecord(page) && Array.isArray(page.tracks) && isRecord(page.next) && Array.isArray(page.failed),
  "music-news-v3": (page) => isRecord(page) && Array.isArray(page.events) && isRecord(page.cursors),
  "tunestr-live-streams": (page) => isRecord(page) && Array.isArray(page.streams) && typeof page.rawCount === "number",
  "ostrify-public-playlists": (page) => isRecord(page) && Array.isArray(page.playlists) && Array.isArray(page.seen),
};

/** Returns true for non-infinite queries, and for infinite queries whose wrapper and every page match. */
function isValidInfiniteQueryData(queryKey: QueryKey, value: unknown): boolean {
  const scope = queryKey[0];
  if (typeof scope !== "string" || !Object.hasOwn(INFINITE_PAGE_VALIDATORS, scope)) return true;
  if (!isRecord(value) || !Array.isArray(value.pages) || !Array.isArray(value.pageParams)) return false;
  const isValidPage = INFINITE_PAGE_VALIDATORS[scope];
  return value.pages.every(isValidPage);
}

function isValidPublicQueryData(queryKey: QueryKey, value: unknown): boolean {
  if (queryKey[0] !== "nostr" || queryKey[1] !== "author") return true;
  const pubkey = queryKey[2];
  if (typeof pubkey !== "string" || isBlockedArtist(pubkey) || !isRecord(value)) return false;
  if (value.event !== undefined) {
    const event = value.event;
    if (!isRecord(event) || typeof event.pubkey !== "string" || event.pubkey.toLowerCase() !== pubkey.toLowerCase()) return false;
    if (typeof event.id !== "string" || event.kind !== 0 || typeof event.created_at !== "number") return false;
    if (typeof event.content !== "string" || !Array.isArray(event.tags)) return false;
  }
  if (value.metadata !== undefined && !isRecord(value.metadata)) return false;
  if (value.metadataInvalid !== undefined && typeof value.metadataInvalid !== "boolean") return false;
  return Object.keys(value).every(key => key === "event" || key === "metadata" || key === "metadataInvalid");
}

function boundedEntries(entries: PersistedQuery[], now: number): PersistedQuery[] {
  const valid = entries.flatMap((entry) => {
    if (now - entry.updatedAt > MAX_AGE_MS || !isPublicPageQueryKey(entry.queryKey)) return [];
    if (!isValidPublicQueryData(entry.queryKey, entry.data)) return [];
    if (!isValidInfiniteQueryData(entry.queryKey, entry.data)) return [];
    const data = removeHiddenMusic(entry.data);
    if (!isValidPublicQueryData(entry.queryKey, data)) return [];
    if (!isValidInfiniteQueryData(entry.queryKey, data)) return [];
    return data === undefined ? [] : [{ ...entry, data }];
  }).sort((left, right) => right.updatedAt - left.updatedAt);
  const output: PersistedQuery[] = [];
  let totalBytes = 0;
  for (const entry of valid) {
    if (output.length >= MAX_ENTRIES) break;
    let bytes: number;
    try {
      bytes = JSON.stringify(entry.data).length * 2;
    } catch {
      continue;
    }
    if (bytes > MAX_ENTRY_BYTES || totalBytes + bytes > MAX_TOTAL_BYTES) continue;
    totalBytes += bytes;
    output.push(entry);
  }
  return output;
}

/** Restore approved public discovery and detail results without racing active queries. */
export async function restorePublicPageCache(queryClient: QueryClient, shouldRestore: () => boolean = () => true): Promise<void> {
  const entries = boundedEntries(await readPersistedQueries(), Date.now());
  if (!shouldRestore()) return;
  for (const entry of entries) {
    const current = queryClient.getQueryState(entry.queryKey);
    // Calendar relay queries can take several seconds. Show their cached data
    // during an in-flight refresh; the live request merges it before finishing.
    // Other queries retain the existing live-request-first behavior.
    const calendarRelay = entry.queryKey[0] === "nostr" && entry.queryKey[1] === "music-calendar-relay";
    if (current && (current.data !== undefined || (current.fetchStatus !== "idle" && !calendarRelay))) continue;

    // Mark restored data stale so queries can refresh normally after rendering
    // the cached result.
    queryClient.setQueryData(entry.queryKey, calendarRelay && typeof entry.data === "object" && entry.data !== null
      ? { ...entry.data, cached: true, complete: false }
      : entry.data, { updatedAt: 0 });
  }
  // Prune old or invalid records without making router startup wait on a write.
  void writePersistedQueries(entries);
}

/** Persist only approved public discovery/detail queries; never libraries or account-specific data. */
export function watchPublicPageCache(queryClient: QueryClient): () => void {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const persist = () => {
    const now = Date.now();
    const entries: PersistedQuery[] = queryClient.getQueryCache().getAll().flatMap((query) => {
      if (query.state.status !== "success" || query.state.data === undefined || !isPublicPageQueryKey(query.queryKey)) return [];
      return [{ queryKey: query.queryKey, data: query.state.data, updatedAt: query.state.dataUpdatedAt || now }];
    });
    void writePersistedQueries(boundedEntries(entries, now));
  };
  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || !["success", "setData"].includes(event.action.type)) return;
    if (!isPublicPageQueryKey(event.query.queryKey)) return;
    if (timeout) clearTimeout(timeout);
    timeout = setTimeout(persist, WRITE_DELAY_MS);
  });
  return () => {
    unsubscribe();
    if (timeout) clearTimeout(timeout);
  };
}
