/**
 * Outbox-style relay discovery for friends' listening statuses.
 *
 * A friend's kind 30315 status is usually published to the relays listed as their NIP-65 write
 * relays. Those relays are read alongside Ostrify's own read relays, with strict limits so a
 * friend list can't open an unbounded number of connections.
 *
 * Relay lists come from the friend's own kind 10002 event. The URLs are untrusted input, so they
 * are accepted only as plain `wss:` addresses without credentials.
 */
import { newestEventForCoordinate, queryLibraryEvents } from '@/lib/libraryQuery';
import { normalizeRelayAddress } from '@/lib/appRelays';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import type { QueryClient } from '@tanstack/react-query';

type LibraryNostr = Parameters<typeof queryLibraryEvents>[0];

/** Most write relays read per friend. Keeps the connection count bounded. */
export const MAX_FRIEND_RELAYS = 3;
/** Most relays read across all friends in one status check. */
export const MAX_TOTAL_FRIEND_RELAYS = 30;

/** Accept only `wss:` URLs with no credentials, normalized to a stable form. */
export function safeRelayUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'wss:' || url.username || url.password) return undefined;
    return normalizeRelayAddress(url.href);
  } catch {
    return undefined;
  }
}

/** Write relays from a friend's newest kind 10002 event, validated and capped. */
export function writeRelaysFromRelayList(events: NostrEvent[], pubkey: string): string[] {
  const newest = newestEventForCoordinate(events, pubkey, 10002);
  if (!newest) return [];
  const urls = newest.tags.flatMap(tag => {
    if (tag[0] !== 'r') return [];
    // An `r` tag without a marker is read and written; `write` marks write-only relays.
    if (tag[2] === 'read') return [];
    const relay = safeRelayUrl(tag[1]);
    return relay ? [relay] : [];
  });
  return [...new Set(urls)].slice(0, MAX_FRIEND_RELAYS);
}

/**
 * Write relays for several authors, read from the given relays. Authors without a usable relay list
 * get an empty list. Failed lookups degrade to empty lists rather than throwing.
 */
export async function fetchWriteRelayLists(
  nostr: LibraryNostr,
  readRelays: string[],
  authors: string[],
  signal: AbortSignal,
): Promise<Record<string, string[]>> {
  const lists: Record<string, string[]> = Object.fromEntries(authors.map(author => [author, []]));
  for (let index = 0; index < authors.length; index += 50) {
    const batch = authors.slice(index, index + 50);
    try {
      const result = await queryLibraryEvents(nostr, readRelays, [{ kinds: [10002], authors: batch, limit: Math.max(50, batch.length * 2) }], signal);
      for (const author of batch) lists[author] = writeRelaysFromRelayList(result.events, author);
    } catch {
      // Leave this batch on the read relays only.
    }
  }
  return lists;
}

/**
 * Extra relays to check for an author set: the union of their write relays, excluding relays already
 * read and relays cooling down, capped so the connection count stays bounded.
 */
export function outboxRelaysForCheck(lists: Record<string, string[]>, readRelays: string[], now = Date.now()): string[] {
  const read = new Set(readRelays.map(normalizeRelayAddress));
  const seen = new Set<string>();
  const result: string[] = [];
  for (const url of Object.values(lists).flat()) {
    const key = normalizeRelayAddress(url);
    if (read.has(key) || seen.has(key) || isFriendRelayCoolingDown(url, now)) continue;
    seen.add(key);
    result.push(url);
    if (result.length >= MAX_TOTAL_FRIEND_RELAYS) break;
  }
  return result;
}

/**
 * Extra relays for one profile: its own write relays (from its kind 10002 list), minus the relays
 * already read. The relay list is cached for ten minutes.
 */
export async function outboxRelaysForProfile(client: QueryClient, nostr: LibraryNostr, readRelays: string[], pubkey: string): Promise<string[]> {
  const lists = await client.fetchQuery({
    queryKey: ['outbox-profile-write-relays', pubkey, readRelays.join('|')],
    staleTime: 10 * 60 * 1000,
    queryFn: () => fetchWriteRelayLists(nostr, readRelays, [pubkey], AbortSignal.timeout(8000)),
  });
  return outboxRelaysForCheck(lists, readRelays);
}

/**
 * Events for one profile's lists, read from the profile's own write relays as well as ours.
 * Best-effort: a failed outbox lookup adds nothing rather than failing the list.
 */
export async function outboxEventsForProfile(
  client: QueryClient,
  nostr: LibraryNostr,
  readRelays: string[],
  pubkey: string,
  filters: NostrFilter[],
  signal: AbortSignal,
): Promise<NostrEvent[]> {
  try {
    const relays = await outboxRelaysForProfile(client, nostr, readRelays, pubkey);
    if (!relays.length) return [];
    const result = await queryLibraryEvents(nostr, relays, filters, AbortSignal.any([signal, AbortSignal.timeout(8000)]), { waitForAll: true });
    for (const url of relays) recordFriendRelayResult(url, result.completedRelays.includes(url));
    return result.events;
  } catch {
    if (signal.aborted) throw signal.reason;
    return [];
  }
}

/**
 * Extra relays for a set of authors (e.g. stream publishers): the union of their write relays, minus
 * relays already read, capped by `outboxRelaysForCheck`. The lookup is cached for ten minutes.
 * Best-effort: failures add nothing.
 */
export async function outboxRelaysForAuthors(client: QueryClient, nostr: LibraryNostr, readRelays: string[], authors: string[], signal: AbortSignal): Promise<string[]> {
  const sorted = [...new Set(authors)].sort();
  if (!sorted.length || !readRelays.length) return [];
  try {
    const lists = await client.fetchQuery({
      queryKey: ['outbox-author-write-relays', sorted.join('|'), readRelays.join('|')],
      staleTime: 10 * 60 * 1000,
      queryFn: () => fetchWriteRelayLists(nostr, readRelays, sorted, AbortSignal.timeout(8000)),
    });
    return outboxRelaysForCheck(lists, readRelays);
  } catch {
    if (signal.aborted) throw signal.reason;
    return [];
  }
}

/** Friend relays that failed to finish a read are skipped for a while, so one dead relay doesn't slow every check. */
const FAILURE_COOLDOWN_MS = 10 * 60 * 1000;
const FAILURE_THRESHOLD = 2;
const failures = new Map<string, { count: number; until: number }>();

export function recordFriendRelayResult(url: string, completed: boolean, now = Date.now()): void {
  const key = normalizeRelayAddress(url);
  if (completed) {
    failures.delete(key);
    return;
  }
  const current = failures.get(key);
  const count = (current?.count ?? 0) + 1;
  failures.set(key, { count, until: count >= FAILURE_THRESHOLD ? now + FAILURE_COOLDOWN_MS : 0 });
}

export function isFriendRelayCoolingDown(url: string, now = Date.now()): boolean {
  const entry = failures.get(normalizeRelayAddress(url));
  return !!entry && entry.until > now;
}

/**
 * Relays to check for one status pass: Ostrify's read relays first, then friends' write relays,
 * deduplicated and capped. Friends with no usable relay list simply add nothing.
 */
export function relaysForStatusCheck(readRelays: string[], friendRelayUrls: string[], now = Date.now()): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  // Our own read relays are never skipped; only friends' relays can be cooling down.
  const candidates = [...readRelays, ...friendRelayUrls.filter(url => !isFriendRelayCoolingDown(url, now))];
  for (const url of candidates) {
    const key = normalizeRelayAddress(url);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(url);
    if (result.length >= readRelays.length + MAX_TOTAL_FRIEND_RELAYS) break;
  }
  return result;
}
