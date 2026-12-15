import { useNostr } from '@nostrify/react';
import { useQuery } from '@tanstack/react-query';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { eventToTrack, MUSIC_TRACK_KINDS, type Track } from '@/lib/music';
import { DROPS_MUSIC_RELAY } from '@/lib/sources';
import { OSTRIFY_RELAY_URL } from '@/lib/appRelays';
import { useAppContext } from '@/hooks/useAppContext';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { isTrackVisibleInOstrify } from '@/lib/musicVisibility';
import { matchesQueryTerms, queryTerms } from '@/lib/searchMatch';

const SEARCH_LIMIT = 100;
const RELAY_TIMEOUT_MS = 8000;

/**
 * Ask read relays for audio events matching the term (NIP-50 `search`).
 *
 * Relays that ignore `search` return unrelated recent events, so every result is
 * re-checked client-side against title, artist, album, and topics. If every relay
 * fails, the query rejects so callers can show an outage instead of "no matches".
 */
export function useNostrAudioSearch(term: string) {
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const { user } = useCurrentUser();
  const normalized = term.trim();
  const readRelays = [...new Set([...config.relayMetadata.relays.filter(relay => relay.read).map(relay => relay.url), DROPS_MUSIC_RELAY, OSTRIFY_RELAY_URL])].sort();
  const relayKey = readRelays.join('|');

  return useQuery<Track[]>({
    queryKey: ['nostr-audio-search', normalized.toLocaleLowerCase(), relayKey, user?.pubkey ?? 'public'],
    enabled: normalized.length >= 2 && readRelays.length > 0,
    staleTime: 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(RELAY_TIMEOUT_MS)]);
      const filter: NostrFilter = { kinds: [...MUSIC_TRACK_KINDS, 1063, 54], search: normalized, limit: SEARCH_LIMIT };
      const results = await Promise.allSettled(readRelays.map(relay => {
        const relayFilter: NostrFilter = relay === DROPS_MUSIC_RELAY ? { kinds: [36787], search: normalized, limit: SEARCH_LIMIT } : filter;
        return nostr.relay(relay).query([relayFilter], { signal: requestSignal });
      }));

      const answered = results.filter(result => result.status === 'fulfilled');
      if (!answered.length) {
        const reason = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')?.reason;
        throw reason instanceof Error ? reason : new Error('No read relay responded to the search.');
      }

      const events: NostrEvent[] = [...new Map(answered.flatMap(result => result.value).map(event => [event.id, event])).values()];
      const terms = queryTerms(normalized);
      // The same audio file can be published several times; keep one copy, the newest.
      const byUrl = new Map<string, Track>();
      for (const event of events) {
        const track = eventToTrack(event);
        if (!track) continue;
        track.eventKind = event.kind;
        const haystack = `${track.title} ${track.artist ?? ''} ${track.album ?? ''} ${(track.topics ?? []).join(' ')}`;
        if (!matchesQueryTerms(haystack, terms)) continue;
        if (track.kind === 'music' && !isTrackVisibleInOstrify(track, user?.pubkey)) continue;
        const previous = byUrl.get(track.url);
        if (!previous || track.createdAt > previous.createdAt) byUrl.set(track.url, track);
      }
      return [...byUrl.values()].sort((a, b) => b.createdAt - a.createdAt);
    },
  });
}
