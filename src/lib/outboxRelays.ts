/**
 * Outbox routing for the whole app: finding where people publish, and which of those relays to query.
 *
 * An author's events are usually published to the relays in their NIP-65 kind 10002 list (their write
 * relays). This module looks those lists up, caches them per author, picks a small bounded set of
 * relays, and counts how often each relay was used.
 *
 * Relay lists and relay health are saved on this device, so a reload doesn't start cold. Usage counts
 * are session-only. Relay health (failures and cooldowns) lives in `relayHealth.ts`. Cooling-down
 * relays are de-prioritized here, never removed.
 *
 * Relay URLs in relay lists are untrusted input. They are accepted only as plain `ws:` or `wss:`
 * addresses without credentials.
 */
import { newestEventForCoordinate, queryLibraryEvents } from '@/lib/libraryQuery';
import {
  onRelayHealthChange,
  orderRelaysByHealth,
  parseRelayHealth,
  persistableRelayHealth,
  relayKey,
  restoreRelayHealth,
} from '@/lib/relayHealth';
import { OUTBOX_MAX_AGE_MS, readOutboxData, scheduleOutboxWrite } from '@/lib/outboxStorage';
import type { NPool, NostrEvent, NostrFilter } from '@nostrify/nostrify';

/** Most relays queried per author from their own list. Relay lists should stay small (NIP-65). */
export const MAX_RELAYS_PER_AUTHOR = 3;
/** Most outbox relays queried across one lookup. Keeps the connection count bounded. */
export const MAX_TOTAL_OUTBOX_RELAYS = 30;
/** Relays stored per author. Selection happens at read time, so health can change the choice. */
const MAX_STORED_RELAYS_PER_AUTHOR = 10;
/** A list at most this old is used without waiting, and refreshed in the background. */
const LIST_TTL_MS = 10 * 60 * 1000;
const LOOKUP_BATCH_SIZE = 50;
const LOOKUP_TIMEOUT_MS = 8000;
/**
 * Longest an outbox lookup waits for saved relay lists and health to load from IndexedDB.
 * Storage can stall (for example in a suspended or restored browser app); after this wait
 * lookups use memory and relays instead of holding the screen. A late restore still merges in.
 */
const RESTORE_WAIT_MS = 1500;
const MAX_PERSISTED_LISTS = 2000;
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const PUBKEY_PATTERN = /^[0-9a-f]{64}$/;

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

/** Whether the saved relay lists and health have finished loading. */
let restoreSettled = false;
/** Set once an outbox lookup has waited its full share for the restore, so later lookups don't wait again. */
let restoreWaitExpired = false;
/** Set when a lookup finishes before the restore, so its save runs after the saved lists are merged. */
let saveListsAfterRestore = false;

function scheduleListsWrite(): void {
  if (!restoreSettled) {
    saveListsAfterRestore = true;
    return;
  }
  scheduleOutboxWrite('lists', persistableRelayLists);
}

function freshList(pubkey: string, now: number): CachedList | undefined {
  const entry = listCache.get(pubkey);
  return entry && now - entry.fetchedAt < LIST_TTL_MS ? entry : undefined;
}

/** A list that may be stale but is still good enough to use while it refreshes. */
function usableList(pubkey: string, now: number): CachedList | undefined {
  const entry = listCache.get(pubkey);
  return entry && now - entry.fetchedAt < OUTBOX_MAX_AGE_MS ? entry : undefined;
}

async function lookupBatch(nostr: NPool, readRelays: string[], batch: string[]): Promise<void> {
  try {
    const result = await queryLibraryEvents(
      nostr,
      readRelays.filter(url => !isReadSwitchedOff(url)),
      [{ kinds: [10002], authors: batch, limit: Math.max(50, batch.length * 2) }],
      AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      { waitForAll: true },
    );
    const fetchedAt = Date.now();
    for (const author of batch) {
      const urls = writeRelaysFromRelayList(result.events, author);
      // An author missing from a partial answer is not cached, so the next lookup asks again.
      if (urls.length || result.complete) listCache.set(author, { urls, fetchedAt });
    }
    scheduleListsWrite();
  } catch {
    // Leave these authors as they were. A later lookup will retry.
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

export interface RelayListsResult {
  /** Write relays for each requested author. */
  lists: Record<string, string[]>;
  /**
   * Authors whose write relay list could not be checked and had no usable cached list, so an empty
   * list does not prove they publish nowhere. Callers that need to know whether a lookup was
   * complete must treat these authors as unknown.
   */
  incompleteAuthors: string[];
}

/**
 * Write relays for several authors with explicit lookup coverage. Fresh cached lists are used as
 * they are. Stale lists are used at once and refreshed in the background. Authors with nothing
 * cached wait for a lookup on `readRelays`. Authors without a usable list are reported in
 * `incompleteAuthors` instead of being reported as confirmed empty.
 * Saved lists are loaded first when available; if that storage read has not finished after a short
 * wait, lookups continue without it and a late restore merges in.
 */
export async function relayListsForAuthorsWithStatus(
  nostr: NPool,
  readRelays: string[],
  authors: string[],
  signal: AbortSignal,
): Promise<RelayListsResult> {
  await waitForRestore(signal);
  const unique = [...new Set(authors)];
  const now = Date.now();
  const toFetch = unique.filter(author => !freshList(author, now) && !listLookups.has(author));
  for (let index = 0; index < toFetch.length; index += LOOKUP_BATCH_SIZE) {
    const batch = toFetch.slice(index, index + LOOKUP_BATCH_SIZE);
    const lookup = lookupBatch(nostr, readRelays, batch);
    for (const author of batch) listLookups.set(author, lookup);
  }
  const waitFor = new Set<Promise<void>>();
  for (const author of unique) {
    const lookup = listLookups.get(author);
    if (lookup && !usableList(author, now)) waitFor.add(lookup);
  }
  if (waitFor.size) await abortable(Promise.all(waitFor), signal);
  const done = Date.now();
  const lists: Record<string, string[]> = {};
  const incompleteAuthors: string[] = [];
  for (const author of unique) {
    const entry = usableList(author, done);
    if (entry) lists[author] = entry.urls;
    else {
      lists[author] = [];
      incompleteAuthors.push(author);
    }
  }
  return { lists, incompleteAuthors };
}

/**
 * Write relays for several authors. Failed lookups degrade to empty lists; callers that need to
 * distinguish a failed lookup from a confirmed empty list should use `relayListsForAuthorsWithStatus`.
 */
export async function relayListsForAuthors(
  nostr: NPool,
  readRelays: string[],
  authors: string[],
  signal: AbortSignal,
): Promise<Record<string, string[]>> {
  return (await relayListsForAuthorsWithStatus(nostr, readRelays, authors, signal)).lists;
}

/** Usage per relay for this session, shown in settings. Counts only, never authors. */
export interface OutboxUsage {
  url: string;
  /** Times the relay was chosen for an outbox lookup. */
  selections: number;
  /** Events returned by outbox lookups on this relay. */
  events: number;
  lastUsedAt: number;
}
const usage = new Map<string, OutboxUsage>();

function usageEntry(url: string): OutboxUsage {
  const key = relayKey(url);
  const entry = usage.get(key) ?? { url, selections: 0, events: 0, lastUsedAt: 0 };
  usage.set(key, entry);
  return entry;
}

/* ---------- Listeners and blocking ---------- */

const outboxListeners = new Set<() => void>();

function notifyOutboxChange(): void {
  for (const listener of outboxListeners) listener();
}

/** Run `listener` when usage or blocks change. Returns a function that stops listening. */
export function onOutboxChange(listener: () => void): () => void {
  outboxListeners.add(listener);
  return () => {
    outboxListeners.delete(listener);
  };
}

/**
 * Relays the user has blocked for outbox lookups on this device. Blocks apply only to lookups for
 * where people publish. They never affect our own read relays or the Ostrify relay list.
 */
const BLOCKED_STORAGE_KEY = 'ostrify-outbox-blocked-relays';
const MAX_BLOCKED_RELAYS = 200;
const blockedOutboxRelays = new Map<string, string>();

function loadBlockedOutboxRelays(): void {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(BLOCKED_STORAGE_KEY) ?? '[]');
    if (!Array.isArray(value)) return;
    for (const item of value.slice(0, MAX_BLOCKED_RELAYS)) {
      const url = typeof item === 'string' ? normalizeRelayUrl(item) : undefined;
      if (url) blockedOutboxRelays.set(relayKey(url), url);
    }
  } catch {
    // Unreadable storage means no saved blocks.
  }
}
loadBlockedOutboxRelays();

function saveBlockedOutboxRelays(): void {
  try {
    localStorage.setItem(BLOCKED_STORAGE_KEY, JSON.stringify([...blockedOutboxRelays.values()]));
  } catch {
    // Blocks still apply for this session.
  }
}

/**
 * The user's NIP-65 relays switched off for reading. Outbox lookups and friend status checks never
 * query them. The set is kept in step with the account's settings (see NostrProvider).
 */
let readSwitchedOff = new Set<string>();

export function setReadSwitchedOffRelays(urls: string[]): void {
  readSwitchedOff = new Set(urls.map(relayKey));
}

export function isReadSwitchedOff(url: string): boolean {
  return readSwitchedOff.has(relayKey(url));
}

export function isOutboxRelayBlocked(url: string): boolean {
  return blockedOutboxRelays.has(relayKey(url));
}

export function outboxBlockedRelays(): string[] {
  return [...blockedOutboxRelays.values()];
}

export function blockOutboxRelay(url: string): void {
  const normalized = normalizeRelayUrl(url);
  if (!normalized) return;
  blockedOutboxRelays.set(relayKey(normalized), normalized);
  saveBlockedOutboxRelays();
  notifyOutboxChange();
}

export function unblockOutboxRelay(url: string): void {
  blockedOutboxRelays.delete(relayKey(url));
  saveBlockedOutboxRelays();
  notifyOutboxChange();
}

/** A copy of the session's usage table. */
export function outboxUsageSnapshot(): ReadonlyMap<string, OutboxUsage> {
  return new Map([...usage].map(([key, entry]) => [key, { ...entry }]));
}

/**
 * Extra relays to query for a set of authors: their selected write relays, minus relays already read,
 * healthy relays first, capped at `MAX_TOTAL_OUTBOX_RELAYS`.
 */
export function outboxRelaysForCheck(lists: Record<string, string[]>, readRelays: string[], now = Date.now()): string[] {
  const read = new Set(readRelays.map(relayKey));
  const candidates = [...new Set(Object.values(lists).flatMap(urls => selectWriteRelays(urls, MAX_RELAYS_PER_AUTHOR, now)))]
    .filter(url => !isOutboxRelayBlocked(url) && !isReadSwitchedOff(url));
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
  if (result.length) notifyOutboxChange();
  return result;
}

/** Extra relays for one profile: its write relays, minus the relays already read. Best-effort. */
export async function outboxRelaysForProfile(nostr: NPool, readRelays: string[], pubkey: string): Promise<string[]> {
  const lists = await relayListsForAuthors(nostr, readRelays, [pubkey], AbortSignal.timeout(LOOKUP_TIMEOUT_MS));
  return outboxRelaysForCheck(lists, readRelays);
}

export interface OutboxEventsResult {
  events: NostrEvent[];
  /** True when the profile's write relay list was resolved and every selected outbox relay finished. */
  complete: boolean;
  completedRelays: string[];
  incompleteRelays: string[];
  failedRelays: string[];
  /** True when the profile's kind 10002 write relay list could not be checked. */
  relayListIncomplete: boolean;
}

/**
 * Events for one profile's lists, read from the profile's own write relays as well as ours.
 * The result reports whether the outbox stage completed, so callers can tell a confirmed absence
 * from a failed write-relay lookup instead of treating both as "nothing published".
 */
export async function outboxEventsForProfile(
  nostr: NPool,
  readRelays: string[],
  pubkey: string,
  filters: NostrFilter[],
  signal: AbortSignal,
): Promise<OutboxEventsResult> {
  try {
    const listSignal = AbortSignal.any([signal, AbortSignal.timeout(LOOKUP_TIMEOUT_MS)]);
    const { lists, incompleteAuthors } = await relayListsForAuthorsWithStatus(nostr, readRelays, [pubkey], listSignal);
    const relayListIncomplete = incompleteAuthors.includes(pubkey);
    const relays = outboxRelaysForCheck(lists, readRelays);
    if (!relays.length) {
      return {
        events: [],
        complete: !relayListIncomplete,
        completedRelays: [],
        incompleteRelays: [],
        failedRelays: [],
        relayListIncomplete,
      };
    }
    const result = await queryLibraryEvents(nostr, relays, filters, AbortSignal.any([signal, AbortSignal.timeout(8000)]), { waitForAll: true });
    for (const url of relays) {
      const entry = usageEntry(url);
      entry.events += result.eventsByRelay[url]?.length ?? 0;
    }
    notifyOutboxChange();
    return {
      events: result.events,
      complete: result.complete && !relayListIncomplete,
      completedRelays: result.completedRelays,
      incompleteRelays: result.incompleteRelays,
      failedRelays: result.failedRelays,
      relayListIncomplete,
    };
  } catch {
    if (signal.aborted) throw signal.reason;
    return {
      events: [],
      complete: false,
      completedRelays: [],
      incompleteRelays: [],
      failedRelays: [],
      relayListIncomplete: true,
    };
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
  for (const url of [...readRelays, ...orderRelaysByHealth(friendRelayUrls.filter(url => !isOutboxRelayBlocked(url) && !isReadSwitchedOff(url)), now)]) {
    const key = relayKey(url);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(url);
    if (result.length >= readRelays.length + MAX_TOTAL_OUTBOX_RELAYS) break;
  }
  return result;
}

/* ---------- Saving and loading ---------- */

/** The most recent usable lists, for saving. */
function persistableRelayLists(): [string, CachedList][] {
  const now = Date.now();
  return [...listCache]
    .filter(([, entry]) => now - entry.fetchedAt < OUTBOX_MAX_AGE_MS)
    .sort(([, a], [, b]) => b.fetchedAt - a.fetchedAt)
    .slice(0, MAX_PERSISTED_LISTS)
    .map(([pubkey, entry]) => [pubkey, { urls: [...entry.urls], fetchedAt: entry.fetchedAt }]);
}

/** Validate stored lists. Anything malformed, too old, or from the future is dropped. */
function parseRelayLists(value: unknown, now = Date.now()): [string, CachedList][] {
  if (!Array.isArray(value)) return [];
  const result: [string, CachedList][] = [];
  for (const item of value.slice(0, MAX_PERSISTED_LISTS)) {
    if (!Array.isArray(item) || item.length !== 2) continue;
    const [pubkey, raw] = item as unknown[];
    if (typeof pubkey !== 'string' || !PUBKEY_PATTERN.test(pubkey) || typeof raw !== 'object' || raw === null) continue;
    const { urls, fetchedAt } = raw as Record<string, unknown>;
    if (!Array.isArray(urls) || typeof fetchedAt !== 'number' || !Number.isFinite(fetchedAt)) continue;
    if (fetchedAt > now + CLOCK_SKEW_MS || now - fetchedAt >= OUTBOX_MAX_AGE_MS) continue;
    const cleanUrls = urls.flatMap(url => {
      const relay = typeof url === 'string' ? normalizeRelayUrl(url) : undefined;
      return relay ? [relay] : [];
    }).slice(0, MAX_STORED_RELAYS_PER_AUTHOR);
    result.push([pubkey, { urls: cleanUrls, fetchedAt }]);
  }
  return result;
}

/** Wait for the saved state briefly. A stalled storage read must not hold outbox lookups forever. */
function waitForRestore(signal: AbortSignal): Promise<void> {
  if (restoreSettled || restoreWaitExpired || signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let finished = false;
    const finish = (expired: boolean) => {
      if (finished) return;
      finished = true;
      if (expired && !restoreSettled) restoreWaitExpired = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve();
    };
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(true), RESTORE_WAIT_MS);
    signal.addEventListener('abort', onAbort, { once: true });
    void restored.then(() => finish(false), () => finish(false));
  });
}

/** Load saved state once. Lists already fetched this session are kept, since they're newer. */
const restored: Promise<void> = Promise.all([readOutboxData('lists'), readOutboxData('health')])
  .then(([lists, health]) => {
    restoreRelayHealth(parseRelayHealth(health));
    for (const [pubkey, entry] of parseRelayLists(lists)) {
      if (!listCache.has(pubkey)) listCache.set(pubkey, entry);
    }
  })
  .catch(() => {
    // Storage problems leave the app working from memory.
  })
  .then(() => {
    restoreSettled = true;
    // Only start saving once loading has finished, so a partial session can't overwrite saved data.
    onRelayHealthChange(() => scheduleOutboxWrite('health', persistableRelayHealth));
    if (saveListsAfterRestore) {
      saveListsAfterRestore = false;
      scheduleOutboxWrite('lists', persistableRelayLists);
    }
  });

