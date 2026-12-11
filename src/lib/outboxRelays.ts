/**
 * Outbox routing for the whole app: finding where people publish, and which of those relays to query.
 *
 * An author's events are usually published to the relays in their NIP-65 kind 10002 list (their write
 * relays). This module looks those lists up once per author, caches them for the session, picks a
 * small bounded set of relays, and counts how often each relay was used.
 *
 * Relay health (failures and cooldowns) lives in `relayHealth.ts`. Cooling-down relays are
 * de-prioritized here, never removed.
 *
 * Relay URLs in relay lists are untrusted input. They are accepted only as plain `ws:` or `wss:`
 * addresses without credentials.
 */
import { newestEventForCoordinate, queryLibraryEvents } from '@/lib/libraryQuery';
import { orderRelaysByHealth, relayKey } from '@/lib/relayHealth';
import type { NPool, NostrEvent, NostrFilter } from '@nostrify/nostrify';

/** Most relays queried per author from their own list. Relay lists should stay small (NIP-65). */
export const MAX_RELAYS_PER_AUTHOR = 3;
/** Most outbox relays queried across one lookup. Keeps the connection count bounded. */
export const MAX_TOTAL_OUTBOX_RELAYS = 30;
/** Relays stored per author. Selection happens at read time, so health can change the choice. */
const MAX_STORED_RELAYS_PER_AUTHOR = 10;
const LIST_TTL_MS = 10 * 60 * 1000;
const LOOKUP_BATCH_SIZE = 50;
const LOOKUP_TIMEOUT_MS = 8000;

/**
 * Accept only `ws:` and `wss:` URLs with no credentials. Returns the URL as written, so it can be
 * connected to. Comparisons should use `relayKey`.
 */
export function normalizeRelayUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value.trim());
    if ((url.protocol !== 'wss:' && url.protocol !== 'ws:') || url.username || url.password || !url.host) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

/** Write relays from an author's newest kind 10002 event. Invalid URLs are dropped. */
export function writeRelaysFromRelayList(events: NostrEvent[], pubkey: string): string[] {
  const newest = newestEventForCoordinate(events, pubkey, 10002);
  if (!newest) return [];
  const urls = newest.tags.flatMap(tag => {
    if (tag[0] !== 'r') return [];
    // An `r` tag without a marker is read and written; `write` marks write-only relays.
    if (tag[2] === 'read') return [];
    const relay = normalizeRelayUrl(tag[1]);
    return relay ? [relay] : [];
  });
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const url of urls) {
    if (seen.has(relayKey(url))) continue;
    seen.add(relayKey(url));
    unique.push(url);
  }
  return unique.slice(0, MAX_STORED_RELAYS_PER_AUTHOR);
}

/** An author's relays, healthy first, limited to `limit`. */
export function selectWriteRelays(urls: string[], limit = MAX_RELAYS_PER_AUTHOR, now = Date.now()): string[] {
  return orderRelaysByHealth(urls, now).slice(0, limit);
}

/** Cached relay lists, keyed by pubkey only. The read relays used to fetch them don't change the answer. */
interface CachedList {
  urls: string[];
  fetchedAt: number;
}
const listCache = new Map<string, CachedList>();
/** Lookups in flight, so concurrent features share one request per author. */
const listLookups = new Map<string, Promise<void>>();

function freshList(pubkey: string, now: number): CachedList | undefined {
  const entry = listCache.get(pubkey);
  return entry && now - entry.fetchedAt < LIST_TTL_MS ? entry : undefined;
}

async function lookupBatch(nostr: NPool, readRelays: string[], batch: string[]): Promise<void> {
  try {
    const result = await queryLibraryEvents(
      nostr,
      readRelays,
      [{ kinds: [10002], authors: batch, limit: Math.max(50, batch.length * 2) }],
      AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    );
    const fetchedAt = Date.now();
    for (const author of batch) {
      const urls = writeRelaysFromRelayList(result.events, author);
      // An author missing from a partial answer is not cached, so the next lookup asks again.
      if (urls.length || result.complete) listCache.set(author, { urls, fetchedAt });
    }
  } catch {
    // Leave these authors uncached. A later lookup will retry.
  } finally {
    for (const author of batch) listLookups.delete(author);
  }
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/**
 * Write relays for several authors, from the cache where fresh and otherwise from `readRelays`.
 * Authors without a usable list get an empty list. Failed lookups degrade to empty lists.
 */
export async function relayListsForAuthors(
  nostr: NPool,
  readRelays: string[],
  authors: string[],
  signal: AbortSignal,
): Promise<Record<string, string[]>> {
  const unique = [...new Set(authors)];
  const now = Date.now();
  const toFetch = unique.filter(author => !freshList(author, now) && !listLookups.has(author));
  for (let index = 0; index < toFetch.length; index += LOOKUP_BATCH_SIZE) {
    const batch = toFetch.slice(index, index + LOOKUP_BATCH_SIZE);
    const lookup = lookupBatch(nostr, readRelays, batch);
    for (const author of batch) listLookups.set(author, lookup);
  }
  const pending = new Set<Promise<void>>();
  for (const author of unique) {
    const lookup = listLookups.get(author);
    if (lookup && !freshList(author, now)) pending.add(lookup);
  }
  if (pending.size) await abortable(Promise.all(pending), signal);
  const done = Date.now();
  return Object.fromEntries(unique.map(author => [author, freshList(author, done)?.urls ?? []]));
}

/** Usage per relay for this session, shown in settings. Counts only, never authors. */
export interface OutboxUsage {
  /** Times the relay was chosen for an outbox lookup. */
  selections: number;
  /** Events returned by outbox lookups on this relay. */
  events: number;
  lastUsedAt: number;
}
const usage = new Map<string, OutboxUsage>();

function usageEntry(url: string): OutboxUsage {
  const key = relayKey(url);
  const entry = usage.get(key) ?? { selections: 0, events: 0, lastUsedAt: 0 };
  usage.set(key, entry);
  return entry;
}

/** A copy of the session's usage table. */
export function outboxUsageSnapshot(): ReadonlyMap<string, OutboxUsage> {
  return new Map([...usage].map(([key, entry]) => [key, { ...entry }]));
}

/**
 * Extra relays to query for a set of authors: their selected write relays, minus relays already
 * read, healthy relays first, capped at `MAX_TOTAL_OUTBOX_RELAYS`.
 */
export function outboxRelaysForCheck(lists: Record<string, string[]>, readRelays: string[], now = Date.now()): string[] {
  const read = new Set(readRelays.map(relayKey));
  const candidates = [...new Set(Object.values(lists).flatMap(urls => selectWriteRelays(urls, MAX_RELAYS_PER_AUTHOR, now)))];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const url of orderRelaysByHealth(candidates, now)) {
    const key = relayKey(url);
    if (read.has(key) || seen.has(key)) continue;
    seen.add(key);
    result.push(url);
    if (result.length >= MAX_TOTAL_OUTBOX_RELAYS) break;
  }
  for (const url of result) {
    const entry = usageEntry(url);
    entry.selections += 1;
    entry.lastUsedAt = now;
  }
  return result;
}

/** Extra relays for one profile: its write relays, minus the relays already read. Best-effort. */
export async function outboxRelaysForProfile(nostr: NPool, readRelays: string[], pubkey: string): Promise<string[]> {
  const lists = await relayListsForAuthors(nostr, readRelays, [pubkey], AbortSignal.timeout(LOOKUP_TIMEOUT_MS));
  return outboxRelaysForCheck(lists, readRelays);
}

/**
 * Events for one profile's lists, read from the profile's own write relays as well as ours.
 * Best-effort: a failed outbox lookup adds nothing rather than failing the list.
 */
export async function outboxEventsForProfile(
  nostr: NPool,
  readRelays: string[],
  pubkey: string,
  filters: NostrFilter[],
  signal: AbortSignal,
): Promise<NostrEvent[]> {
  try {
    const relays = await outboxRelaysForProfile(nostr, readRelays, pubkey);
    if (!relays.length) return [];
    const result = await queryLibraryEvents(nostr, relays, filters, AbortSignal.any([signal, AbortSignal.timeout(8000)]), { waitForAll: true });
    for (const url of relays) {
      const entry = usageEntry(url);
      entry.events += result.eventsByRelay[url]?.length ?? 0;
    }
    return result.events;
  } catch {
    if (signal.aborted) throw signal.reason;
    return [];
  }
}

/**
 * Extra relays for a set of authors (e.g. stream publishers): their write relays, minus relays
 * already read. Best-effort: failures add nothing.
 */
export async function outboxRelaysForAuthors(nostr: NPool, readRelays: string[], authors: string[], signal: AbortSignal): Promise<string[]> {
  const sorted = [...new Set(authors)].sort();
  if (!sorted.length || !readRelays.length) return [];
  try {
    const lists = await relayListsForAuthors(nostr, readRelays, sorted, signal);
    return outboxRelaysForCheck(lists, readRelays);
  } catch {
    if (signal.aborted) throw signal.reason;
    return [];
  }
}

/** Relays for one status pass: our read relays first (never reordered), then friends' relays, healthy first. */
export function relaysForStatusCheck(readRelays: string[], friendRelayUrls: string[], now = Date.now()): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const url of [...readRelays, ...orderRelaysByHealth(friendRelayUrls, now)]) {
    const key = relayKey(url);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(url);
    if (result.length >= readRelays.length + MAX_TOTAL_OUTBOX_RELAYS) break;
  }
  return result;
}
