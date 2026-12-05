import { useNostr } from '@nostrify/react';
import { useQuery } from '@tanstack/react-query';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { eventToTrack, MUSIC_TRACK_KINDS, type Track } from '@/lib/music';
import { DROPS_MUSIC_RELAY } from '@/lib/sources';
import { OSTRIFY_RELAY_URL } from '@/lib/appRelays';
import { useAppContext } from '@/hooks/useAppContext';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { isTrackVisibleInOstrify } from '@/lib/musicVisibility';

const SEARCH_LIMIT = 100;

/**
 * Ask read relays for audio events matching the term (NIP-50 `search`). Relays
 * that don't support search ignore the field, so results are also filtered
 * client-side against the title, artist, album, and topics.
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
    enabled: normalized.length >= 2,
    staleTime: 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
      const filter: NostrFilter = { kinds: [...MUSIC_TRACK_KINDS, 1063, 54], search: normalized, limit: SEARCH_LIMIT };
      const results = await Promise.allSettled(readRelays.map(relay => {
        const relayFilter: NostrFilter = relay === DROPS_MUSIC_RELAY ? { kinds: [36787], search: normalized, limit: SEARCH_LIMIT } : filter;
        return nostr.relay(relay).query([relayFilter], { signal: requestSignal });
      }));
      const events: NostrEvent[] = [...new Map(results.flatMap(result => result.status === 'fulfilled' ? result.value : []).map(event => [event.id, event])).values()];
      const terms = normalized.toLocaleLowerCase().split(/\s+/);
      const seen = new Set<string>();
      const tracks: Track[] = [];
      for (const event of events) {
        const track = eventToTrack(event);
        if (!track || seen.has(track.url)) continue;
        track.eventKind = event.kind;
        const haystack = `${track.title} ${track.artist ?? ''} ${track.album ?? ''} ${track.topics.join(' ')}`.toLocaleLowerCase();
        if (!terms.every(part => haystack.includes(part))) continue;
        if (track.kind === 'music' && !isTrackVisibleInOstrify(track, user?.pubkey)) continue;
        seen.add(track.url);
        tracks.push(track);
      }
      return tracks.sort((a, b) => b.createdAt - a.createdAt);
    },
  });
}
