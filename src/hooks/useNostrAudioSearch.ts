import { useNostr } from '@nostrify/react';
import { useQuery } from '@tanstack/react-query';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { eventToTrack, MUSIC_TRACK_KINDS, type Track } from '@/lib/music';
import { DROPS_MUSIC_RELAY } from '@/lib/sources';
import { OSTRIFY_RELAY_URL } from '@/lib/appRelays';
import { useAppContext } from '@/hooks/useAppContext';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { isTrackVisibleInOstrify } from '@/lib/musicVisibility';
import { matchesQueryTerms, parseSearchQuery, type ParsedSearchQuery } from '@/lib/searchMatch';

const SEARCH_LIMIT = 100;
const RELAY_TIMEOUT_MS = 8000;
/** Fewer validated results than this counts as sparse and may be topped up by a tag search. */
const SPARSE_RESULTS = 5;
const FALLBACK_LIMIT = 40;
const FALLBACK_TIMEOUT_MS = 5000;
/** A single word that is a usable `t` tag value. */
const TAG_VALUE = /^[\p{L}\p{N}_-]{2,32}$/u;

export type RelayFailureReason = 'timeout' | 'error' | 'unsupported';

export interface RelaySearchFailure {
  url: string;
  reason: RelayFailureReason;
}

/** Which relays were asked, how many answered, and why the rest did not. */
export interface RelaySearchReport {
  total: number;
  answered: number;
  failed: RelaySearchFailure[];
}

export interface NostrAudioSearchResult {
  tracks: Track[];
  relays: RelaySearchReport;
  /** True when a tag search topped up a sparse full-text result. */
  fallbackUsed: boolean;
}

/** Thrown when no relay could answer, so callers can tell an outage from "no matches". */
export class NostrSearchUnavailableError extends Error {
  constructor(readonly failures: RelaySearchFailure[]) {
    super(failures.every(failure => failure.reason === 'timeout')
      ? 'No read relay answered the search in time.'
      : 'No read relay responded to the search.');
    this.name = 'NostrSearchUnavailableError';
  }
}

const SEARCH_KINDS: number[] = [...MUSIC_TRACK_KINDS, 1063, 54];

/** A term that can be used as a `t` tag filter, or undefined for anything else. */
export function tagSearchValue(query: ParsedSearchQuery): string | undefined {
  const candidate = query.filters.tag[0] ?? (query.phrases.length ? '' : query.apiTerm);
  return candidate && TAG_VALUE.test(candidate) ? candidate : undefined;
}

interface RelayAnswer {
  relay: string;
  events: NostrEvent[];
  failure?: RelaySearchFailure;
}

/**
 * Ask read relays for audio events matching the term (NIP-50 `search`).
 *
 * Each relay answers on its own timeout, and the result reports how many relays answered and why
 * the others did not (timeout, connection error, or the relay refusing a `search` filter).
 *
 * Relays that ignore `search` return unrelated recent events, so every result is re-checked
 * client-side against title, artist, album, and topics. When that leaves fewer than
 * `SPARSE_RESULTS` tracks and the term is a single word, relays that answered are asked once more
 * for tracks tagged with that word (limit 40). Every event, from either request, is converted with
 * `eventToTrack` and checked with `isTrackVisibleInOstrify`; nothing skips that step. If every
 * relay fails, the query rejects with `NostrSearchUnavailableError` so callers can show an outage
 * instead of "no matches".
 */
export function useNostrAudioSearch(term: string, parsed?: ParsedSearchQuery): ReturnType<typeof useQuery<NostrAudioSearchResult>> {
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const { user } = useCurrentUser();
  const normalized = term.trim();
  const readRelays = [...new Set([...config.relayMetadata.relays.filter(relay => relay.read).map(relay => relay.url), DROPS_MUSIC_RELAY, OSTRIFY_RELAY_URL])].sort();
  const relayKey = readRelays.join('|');

  return useQuery<NostrAudioSearchResult>({
    queryKey: ['nostr-audio-search', normalized.toLocaleLowerCase(), relayKey, user?.pubkey ?? 'public'],
    enabled: normalized.length >= 2 && readRelays.length > 0,
    staleTime: 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const query = parsed ?? parseSearchQuery(normalized);
      const filter: NostrFilter = { kinds: SEARCH_KINDS, search: normalized, limit: SEARCH_LIMIT };
      const ask = async (relay: string, request: NostrFilter, timeoutMs: number): Promise<RelayAnswer> => {
        const timeout = AbortSignal.timeout(timeoutMs);
        try {
          const events = await nostr.relay(relay).query([request], { signal: AbortSignal.any([signal, timeout]) });
          return { relay, events };
        } catch (error) {
          // Cancelling the whole search is not a relay failure.
          if (signal.aborted) throw error;
          const reason: RelayFailureReason = timeout.aborted ? 'timeout' : error instanceof Error && error.message === 'Subscription closed' ? 'unsupported' : 'error';
          return { relay, events: [], failure: { url: relay, reason } };
        }
      };

      const answers = await Promise.all(readRelays.map(relay =>
        ask(relay, relay === DROPS_MUSIC_RELAY ? { kinds: [36787], search: normalized, limit: SEARCH_LIMIT } : filter, RELAY_TIMEOUT_MS)));
      if (signal.aborted) throw signal.reason;

      const failures = answers.flatMap(answer => answer.failure ? [answer.failure] : []);
      if (failures.length === readRelays.length) throw new NostrSearchUnavailableError(failures);

      const accept = (events: NostrEvent[], into: Map<string, Track>) => {
        for (const event of events) {
          const track = eventToTrack(event);
          if (!track) continue;
          track.eventKind = event.kind;
          const haystack = `${track.title} ${track.artist ?? ''} ${track.album ?? ''} ${(track.topics ?? []).join(' ')}`;
          if (!matchesQueryTerms(haystack, query.terms)) continue;
          if (track.kind === 'music' && !isTrackVisibleInOstrify(track, user?.pubkey)) continue;
          // The same audio file can be published several times; keep one copy, the newest.
          const previous = into.get(track.url);
          if (!previous || track.createdAt > previous.createdAt) into.set(track.url, track);
        }
      };
      // The same audio file can be published on several relays; keyed by URL so it is kept once.
      const byUrl = new Map<string, Track>();
      accept(answers.flatMap(answer => answer.events), byUrl);

      // Sparse results are topped up from relays that answered, by tag, for a single-word term.
      const tag = byUrl.size < SPARSE_RESULTS ? tagSearchValue(query) : undefined;
      let fallbackUsed = false;
      if (tag) {
        const tagFilter: NostrFilter = { kinds: SEARCH_KINDS, '#t': [tag], limit: FALLBACK_LIMIT };
        const tagged = await Promise.all(answers.filter(answer => !answer.failure).map(answer => ask(answer.relay, tagFilter, FALLBACK_TIMEOUT_MS)));
        if (signal.aborted) throw signal.reason;
        const before = byUrl.size;
        accept(tagged.flatMap(answer => answer.events), byUrl);
        fallbackUsed = byUrl.size > before;
      }

      const tracks = [...byUrl.values()].sort((a, b) => b.createdAt - a.createdAt);
      return {
        tracks,
        relays: { total: readRelays.length, answered: readRelays.length - failures.length, failed: failures },
        fallbackUsed,
      };
    },
  });
}
