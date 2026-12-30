/**
 * Shared relay-cache helper for moderation lists (artist blocklist, audiobook takedowns).
 *
 * Moderation lists are replaceable events fetched from several relays. A relay that is
 * temporarily unreachable must not cause the merged result to lose entries it previously
 * returned, so each relay's last successful response is cached and reused on failure.
 *
 * The cache is keyed by list type as well as relay URL: the same relay serves both the
 * artist blocklist and the audiobook takedown list, and reusing one list's events for
 * the other would count the relay as covered while contributing nothing parseable.
 *
 * Cached data is only trusted for a short window. A relay that stays unreachable past
 * that window stops contributing, so a stale cache can never make an editor overwrite
 * newer entries it never actually read.
 */
import { isNewerReplaceableEvent } from '@/lib/libraryQuery';
import type { NostrEvent } from '@nostrify/nostrify';

/** How long a cached relay response stays trustworthy, in milliseconds. */
const CACHE_TTL_MS = 5 * 60 * 1000;

interface CacheEntry {
  events: NostrEvent[];
  fetchedAt: number;
}

/** Last successfully fetched events per (list type, relay URL), keyed by the relay that returned them. */
const caches = new Map<string, Map<string, CacheEntry>>();

function cacheFor(scope: string): Map<string, CacheEntry> {
  let cache = caches.get(scope);
  if (!cache) {
    cache = new Map();
    caches.set(scope, cache);
  }
  return cache;
}

export interface ModerationListResult {
  events: NostrEvent[];
  /** Relays that responded to this query. */
  answered: number;
  /** Relays that either answered or contributed fresh-enough cached data. */
  covered: number;
  /** Relays that answered with live data in this query (excludes cache fallbacks). */
  fresh: number;
  /** Total relays queried. */
  total: number;
}

/**
 * Query every relay in parallel and merge the newest event per pubkey.
 *
 * @param scope identifies which list is being fetched (e.g. 'artist-blocklist',
 *   'audiobook-takedowns') so cached events are never shared across list types.
 *
 * `answered` counts relays that responded now; `fresh` is the same set (kept for clarity
 * at call sites); `covered` counts relays that answered now OR had unexpired cached data.
 * Editors proceed as long as at least one relay answered, and syncs apply when
 * `covered > 0`, so one unreachable relay never blocks moderation or state updates.
 */
export async function fetchModerationLists(
  scope: string,
  relays: string[],
  query: (relay: string) => Promise<NostrEvent[]>,
): Promise<ModerationListResult> {
  const results = await Promise.allSettled(relays.map(relay => Promise.resolve().then(() => query(relay))));
  const cache = cacheFor(scope);
  const now = Date.now();

  const newest = new Map<string, NostrEvent>();
  let answered = 0;
  let covered = 0;

  for (const [index, result] of results.entries()) {
    const relay = relays[index];
    if (result.status !== 'fulfilled') {
      // Relay failed: reuse its cached events only while they are still fresh enough.
      const cached = cache.get(relay);
      if (cached && now - cached.fetchedAt < CACHE_TTL_MS) {
        covered++;
        for (const event of cached.events) {
          const prior = newest.get(event.pubkey);
          if (!prior || isNewerReplaceableEvent(event, prior)) newest.set(event.pubkey, event);
        }
      }
      continue;
    }
    answered++;
    covered++;
    cache.set(relay, { events: result.value, fetchedAt: now });
    for (const event of result.value) {
      const prior = newest.get(event.pubkey);
      if (!prior || isNewerReplaceableEvent(event, prior)) newest.set(event.pubkey, event);
    }
  }

  return { events: [...newest.values()], answered, covered, fresh: answered, total: relays.length };
}
