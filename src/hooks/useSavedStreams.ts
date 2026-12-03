import { useNostr } from '@nostrify/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAppContext } from '@/hooks/useAppContext';
import { parseN94Stream, parseTunestrStreamEvent, type TunestrStream } from '@/hooks/useTunestrStreams';
import { queryLibraryEvents, type LibraryCoverage } from '@/lib/libraryQuery';
import { getUserDataReadRelays, OSTRIFY_RELAY_URL } from '@/lib/appRelays';
import { isTrackVisibleInOstrify } from '@/lib/musicVisibility';
import { homeSessionQueryKey } from '@/lib/homeSession';

/** Resolution passes: the first, then retries for IDs no relay has returned yet. */
const MAX_RESOLVE_PASSES = 3;
const RETRY_DELAY_MS = 1500;
const RESOLVE_TIMEOUT_MS = 10000;
const SNAPSHOT_GC_MS = 30 * 60 * 1000;

export interface SavedStreamsResult {
  /** Resolved streams, in saved order. */
  streams: TunestrStream[];
  /** Saved IDs that no read relay has returned. */
  missingCount: number;
  /** Relay coverage from the most recent pass. */
  coverage: LibraryCoverage | undefined;
  /** True until the first pass finishes with no cached data to show. */
  isLoading: boolean;
  /** True when the latest pass did not hear back from every read relay. */
  isPartial: boolean;
  /** True when the latest pass threw. Cached streams remain available. */
  isError: boolean;
  refetch: () => void;
}

interface SavedStreamsSnapshot {
  /** Streams keyed by saved ID. Kept across refreshes so partial relay results never drop them. */
  byId: Record<string, TunestrStream>;
  coverage: LibraryCoverage | undefined;
}

/** Parse a saved ID into the Nostr lookup it represents. */
function savedIdLookup(id: string): { kind: 'event'; id: string } | { kind: 'address'; address: number; pubkey: string; identifier: string } | null {
  if (/^[0-9a-f]{64}$/i.test(id)) return { kind: 'event', id: id.toLowerCase() };
  const tunestr = /^tunestr:([0-9a-f]{64}):(.+)$/i.exec(id);
  if (tunestr) return { kind: 'address', address: 30311, pubkey: tunestr[1]!.toLowerCase(), identifier: tunestr[2]! };
  const address = /^(\d+):([0-9a-f]{64}):(.+)$/i.exec(id);
  if (address && Number(address[1]) === 30311) {
    return { kind: 'address', address: Number(address[1]), pubkey: address[2]!.toLowerCase(), identifier: address[3]! };
  }
  return null;
}

function streamFromEvent(event: NostrEvent): TunestrStream | null {
  if (event.kind === 1053) return parseN94Stream(event);
  if (event.kind === 30311) return parseTunestrStreamEvent(event);
  return null;
}

/** Saved IDs that a relay event satisfies: its event id, and its address when it has one. */
function idsSatisfiedBy(event: NostrEvent): string[] {
  const identifier = event.tags.find(([name]) => name === 'd')?.[1];
  const ids = [event.id.toLowerCase()];
  if (identifier && event.kind === 30311) ids.push(`tunestr:${event.pubkey.toLowerCase()}:${identifier}`.toLowerCase());
  if (identifier) ids.push(`${event.kind}:${event.pubkey.toLowerCase()}:${identifier}`.toLowerCase());
  return ids;
}

/**
 * Resolve saved stream IDs from read relays.
 *
 * A single slow relay no longer discards results: each relay's answers are kept
 * (see `queryLibraryEvents`), IDs still missing are retried, and streams resolved
 * earlier in the session stay visible when a later refresh is partial or fails.
 */
export function useSavedStreams(savedIds: string[], enabled = true): SavedStreamsResult {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const queryClient = useQueryClient();
  const readRelays = getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? '', config.excludedUserRelayUrls, config.excludedUserRelayPubkey);
  const readRelayKey = readRelays.join('|');
  const idKey = savedIds.join(',');
  const pubkey = user?.pubkey ?? 'public';
  const snapshotKey = ['saved-streams-snapshot', pubkey] as const;
  const queryKey = homeSessionQueryKey(undefined, ['saved-streams', pubkey, idKey, readRelayKey]);

  const query = useQuery<SavedStreamsSnapshot>({
    queryKey,
    enabled: enabled && !!user && savedIds.length > 0 && readRelays.length > 0,
    staleTime: 0,
    gcTime: SNAPSHOT_GC_MS,
    retry: 1,
    queryFn: async (c) => {
      const previous = queryClient.getQueryData<SavedStreamsSnapshot>(snapshotKey);
      const byId: Record<string, TunestrStream> = { ...previous?.byId };
      const relays = [...new Set([...readRelays, OSTRIFY_RELAY_URL])];
      let coverage: LibraryCoverage | undefined;
      let pending = savedIds;

      for (let pass = 0; pass < MAX_RESOLVE_PASSES && pending.length > 0; pass++) {
        if (pass > 0) await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS));
        if (c.signal.aborted) throw c.signal.reason;

        const filters: NostrFilter[] = [];
        for (const id of pending) {
          const lookup = savedIdLookup(id);
          if (lookup?.kind === 'event') filters.push({ ids: [lookup.id] });
          else if (lookup) filters.push({ kinds: [lookup.address], authors: [lookup.pubkey], '#d': [lookup.identifier] });
        }
        if (!filters.length) break;

        const signal = AbortSignal.any([c.signal, AbortSignal.timeout(RESOLVE_TIMEOUT_MS)]);
        const result = await queryLibraryEvents(nostr, relays, filters, signal, { waitForAll: pass > 0 });
        coverage = { complete: result.complete, completedRelays: result.completedRelays, incompleteRelays: result.incompleteRelays };

        for (const event of result.events) {
          const stream = streamFromEvent(event);
          if (!stream || !isTrackVisibleInOstrify(stream.track, user?.pubkey)) continue;
          const satisfied = idsSatisfiedBy(event);
          for (const savedId of savedIds) {
            if (satisfied.includes(savedId.toLowerCase())) byId[savedId] = stream;
          }
        }

        pending = savedIds.filter(id => !byId[id]);
        // Every relay answered and nothing is missing: no point retrying.
        if (result.complete && pending.length === 0) break;
      }

      const snapshot: SavedStreamsSnapshot = { byId, coverage };
      // Keep the merged view per account so a later failed or partial refresh starts from it.
      queryClient.setQueryData(snapshotKey, snapshot);
      return snapshot;
    },
  });

  const snapshot = query.data;
  const byId = snapshot?.byId ?? queryClient.getQueryData<SavedStreamsSnapshot>(snapshotKey)?.byId ?? {};
  const streams = savedIds.flatMap(id => byId[id] ? [byId[id]!] : []);
  const uniqueStreams = [...new Map(streams.map(stream => [stream.track.id, stream])).values()];

  return {
    streams: uniqueStreams,
    missingCount: savedIds.filter(id => !byId[id]).length,
    coverage: snapshot?.coverage,
    isLoading: query.isLoading && uniqueStreams.length === 0,
    isPartial: !!snapshot?.coverage && !snapshot.coverage.complete,
    isError: query.isError,
    refetch: () => { void query.refetch(); },
  };
}
