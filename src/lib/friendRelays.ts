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
import { newestEventForCoordinate } from '@/lib/libraryQuery';
import { normalizeRelayAddress } from '@/lib/appRelays';
import type { NostrEvent } from '@nostrify/nostrify';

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
