import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { useNostr } from '@nostrify/react';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { verifyEvent } from 'nostr-tools';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useModerationRelays } from '@/hooks/useModerationRelays';
import {
  blocklistTemplate,
  fetchBlocklists,
  getBlockedArtistsSnapshot,
  isBlocklistModerator,
  resolveBlockedArtists,
  setBlockedArtists,
  subscribeBlockedArtists,
  type BlockedArtist,
  type BlocklistEntry,
  type BlocklistList,
} from '@/lib/artistBlocklist';
import { activateModerationRelayRetries, isAbortError, publishModerationEvent } from '@/lib/moderationRelayDelivery';

const QUERY_ROOT = 'artist-blocklist';

/**
 * Returns the tracks without any artist the moderators have blocked. Re-renders when the blocklist
 * changes, so already-mounted shelves update at once. Use it wherever a list is built from
 * cached or local data, since query-level filters alone don't cover those.
 */
export function useWithoutBlockedArtists<T extends { pubkey: string }>(tracks: T[]): T[] {
  const blocked = useSyncExternalStore(subscribeBlockedArtists, getBlockedArtistsSnapshot, getBlockedArtistsSnapshot);
  return useMemo(() => (blocked.size ? tracks.filter(track => !blocked.has(track.pubkey.toLowerCase())) : tracks), [blocked, tracks]);
}

/** True when the artist is on the site-wide blocklist. Re-renders when the list changes. */
export function useIsBlockedArtist(pubkey: string | undefined): boolean {
  const blocked = useSyncExternalStore(subscribeBlockedArtists, getBlockedArtistsSnapshot, getBlockedArtistsSnapshot);
  return !!pubkey && blocked.has(pubkey.toLowerCase());
}

/**
 * Push the resolved blocklist into the shared store. If it changed, cached discovery
 * results are refetched so already-loaded tracks from newly blocked artists disappear.
 */
export function applyBlocklistLists(queryClient: QueryClient, lists: BlocklistList[]): void {
  const blocked = resolveBlockedArtists(lists);
  const changed = setBlockedArtists(blocked.keys());
  if (changed) {
    void queryClient.invalidateQueries({ predicate: query => query.queryKey[0] !== QUERY_ROOT });
  }
}

/** Reads both moderators' blocklists. Any visitor may read; only the moderators can write. */
export function useArtistBlocklistQuery(enabled = true) {
  const { nostr } = useNostr();
  const relays = useModerationRelays();
  return useQuery({
    queryKey: [QUERY_ROOT, relays.join('|')],
    enabled,
    staleTime: 30_000,
    // Open tabs pick up new blocks within a minute. The list is a tiny query, so this is cheap.
    refetchInterval: 60_000,
    queryFn: async () => fetchBlocklists(nostr, relays),
  });
}

/** Keeps the shared blocked-artist store in sync with the relays. Mount once, app-wide. */
export function useArtistBlocklistSync(): void {
  const { nostr } = useNostr();
  const queryClient = useQueryClient();
  const result = useArtistBlocklistQuery().data;
  useEffect(() => {
    activateModerationRelayRetries(nostr);
  }, [nostr]);
  useEffect(() => {
    // A relay outage must not clear the store: when no relay answered the lists are
    // empty, and applying them would unblock every blocked artist until relays recover.
    // A single unreachable relay must not stop the remaining relays' lists from applying.
    if (result && result.covered > 0) applyBlocklistLists(queryClient, result.lists);
  }, [result, queryClient]);
}

/** Moderator-only: block or unblock an artist by publishing the moderator's full list. */
export function useArtistBlocklistEditor() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const relays = useModerationRelays();
  const queryClient = useQueryClient();
  const queryKey = [QUERY_ROOT, relays.join('|')];

  const save = useMutation({
    mutationFn: async ({ pubkey, action }: { pubkey: string; action: BlocklistEntry['action'] }) => {
      if (!user || !isBlocklistModerator(user.pubkey)) throw new Error('Only the two moderators can change the artist blocklist.');
      // Read the latest lists first so this write doesn't drop entries from another device.
      // Use the relays that answered (plus fresh cache data); one unreachable relay must not
      // prevent a moderator from blocking an artist.
      const { lists, answered } = await fetchBlocklists(nostr, relays);
      if (!answered) throw new Error('No relay responded, so the blocklist could not be updated. Try again.');
      const own = lists.find(list => list.pubkey === user.pubkey);
      const entries = new Map(own?.entries);
      entries.set(pubkey, { action, at: Math.floor(Date.now() / 1000) });

      let event;
      try {
        event = await user.signer.signEvent(blocklistTemplate(entries));
      } catch (error) {
        if (isAbortError(error)) throw new Error('Your signer did not answer in time. Make sure your signer is connected and approve the request, then try again.', { cause: error });
        throw error;
      }
      if (event.pubkey !== user.pubkey || !verifyEvent(event)) throw new Error('The signer returned an invalid event or a different account.');
      const { accepted, total, queued } = await publishModerationEvent(nostr, relays, event);

      const updated: BlocklistList = { pubkey: user.pubkey, createdAt: event.created_at, entries };
      return { lists: [...lists.filter(list => list.pubkey !== user.pubkey), updated], accepted, total, queued };
    },
    onSuccess: ({ lists }) => {
      const prior = queryClient.getQueryData<{ lists: BlocklistList[]; answered: number; covered: number; fresh: number; total: number }>(queryKey);
      queryClient.setQueryData(queryKey, { lists, answered: prior?.answered ?? 0, covered: prior?.covered ?? 0, fresh: prior?.fresh ?? 0, total: prior?.total ?? relays.length });
      applyBlocklistLists(queryClient, lists);
    },
  });

  return {
    canModerate: isBlocklistModerator(user?.pubkey),
    save: (pubkey: string, action: BlocklistEntry['action']) => save.mutateAsync({ pubkey, action }),
    saving: save.isPending,
  };
}

/** Artists currently blocked, after combining both moderators' lists. */
export function useBlockedArtists(): { blocked: Array<[string, BlockedArtist]>; isLoading: boolean; isFetching: boolean; isError: boolean; partialCoverage: boolean; lists: BlocklistList[]; refetch: () => void } {
  const query = useArtistBlocklistQuery();
  const lists = useMemo(() => query.data?.lists ?? [], [query.data]);
  const blocked = useMemo(() => [...resolveBlockedArtists(lists)].sort((a, b) => b[1].at - a[1].at), [lists]);
  const partialCoverage = query.data !== undefined && query.data.covered > 0 && query.data.covered < query.data.total;
  return { blocked, isLoading: query.isLoading, isFetching: query.isFetching, isError: query.isError, partialCoverage, lists, refetch: () => void query.refetch() };
}
