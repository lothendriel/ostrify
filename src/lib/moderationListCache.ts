/**
 * Shared relay-cache helper for moderation lists (artist blocklist, audiobook takedowns).
 *
 * Moderation lists are replaceable events fetched from several relays. A relay that is
 * temporarily unreachable must not cause the merged result to lose entries it previously
 * returned, so each relay's last successful response is cached and reused on failure.
 */
import { isNewerReplaceableEvent } from '@/lib/libraryQuery';
import type { NostrEvent } from '@nostrify/nostrify';

/** Last successfully fetched events per relay URL, keyed by the relay that returned them. */
const cache = new Map<string, NostrEvent[]>();

/**
 * Query every relay in parallel and merge the newest event per pubkey.
 * `answered` counts relays that responded; `covered` counts relays that either
 * responded or contributed cached data. Cached results are reused when a relay fails.
 */
export async function fetchModerationLists(
  relays: string[],
  query: (relay: string) => Promise<NostrEvent[]>,
): Promise<{ events: NostrEvent[]; answered: number; covered: number }> {
  const results = await Promise.allSettled(relays.map(relay => query(relay)));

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
