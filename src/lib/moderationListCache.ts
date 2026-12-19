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
 */
import { isNewerReplaceableEvent } from '@/lib/libraryQuery';
import type { NostrEvent } from '@nostrify/nostrify';

/** Last successfully fetched events per (list type, relay URL), keyed by the relay that returned them. */
const caches = new Map<string, Map<string, NostrEvent[]>>();

function cacheFor(scope: string): Map<string, NostrEvent[]> {
  let cache = caches.get(scope);
  if (!cache) {
    cache = new Map();
    caches.set(scope, cache);
  }
  return cache;
}

/**
 * Query every relay in parallel and merge the newest event per pubkey.
 * `answered` counts relays that responded; `covered` counts relays that either
 * responded or contributed cached data. Cached results are reused when a relay fails.
 *
 * @param scope identifies which list is being fetched (e.g. 'artist-blocklist',
 *   'audiobook-takedowns') so cached events are never shared across list types.
 */
export async function fetchModerationLists(
  scope: string,
  relays: string[],
  query: (relay: string) => Promise<NostrEvent[]>,
): Promise<{ events: NostrEvent[]; answered: number; covered: number }> {
  const results = await Promise.allSettled(relays.map(relay => query(relay)));
  const cache = cacheFor(scope);

  const newest = new Map<string, NostrEvent>();
  let answered = 0;
  let covered = 0;

  for (const [index, result] of results.entries()) {
    const relay = relays[index];
    if (result.status !== 'fulfilled') {
      // Relay failed: reuse its last-known-good events so a temporary outage doesn't erase entries.
      const cached = cache.get(relay);
      if (cached) {
        covered++;
        for (const event of cached) {
          const prior = newest.get(event.pubkey);
          if (!prior || isNewerReplaceableEvent(event, prior)) newest.set(event.pubkey, event);
        }
      }
      continue;
    }
    answered++;
    covered++;
    cache.set(relay, result.value);
    for (const event of result.value) {
      const prior = newest.get(event.pubkey);
      if (!prior || isNewerReplaceableEvent(event, prior)) newest.set(event.pubkey, event);
    }
  }

  return { events: [...newest.values()], answered, covered };
}
