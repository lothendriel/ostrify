import { useInfiniteQuery } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent, NostrFilter, NPool } from '@nostrify/nostrify';
import { useAppContext } from '@/hooks/useAppContext';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { isOstrifyMusicPlaylist, MUSIC_PLAYLIST_TOPIC } from '@/lib/musicPlaylists';
import { getUserRelayUrls } from '@/lib/appRelays';
import { clearPlaylistVisibilityOverride, parsePublicMusicPlaylist, readPlaylistVisibilityOverrides, type PublicMusicPlaylist, type PublicMusicPlaylistDiscovery } from '@/lib/publicMusicPlaylists';
import { isRelayCoolingDown, recordRelayOutcome } from "@/lib/relayHealth";

/** Relays return up to this many events per query; a full batch means older events may exist. */
const RELAY_BATCH_LIMIT = 200;
/** How long a cooling-down relay may still add to a page after the other relays have answered. */
const DORMANT_RELAY_GRACE_MS = 1000;

function isNewerPlaylistEvent(candidate: NostrEvent, current: NostrEvent): boolean {
  return candidate.created_at > current.created_at ||
    (candidate.created_at === current.created_at && candidate.id < current.id);
}

function readLocalDeletion(pubkey: string, id: string): number | undefined {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(`nostr:deleted-playlists:v1:${pubkey}`) ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const value: unknown = (parsed as Record<string, unknown>)[`30003:${pubkey}:${id}`];
    return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Playlist events seen so far, plus the cursor for the next, older batch. */
type PlaylistPageParam = { until?: number; seen: NostrEvent[] };
type PlaylistPage = PublicMusicPlaylistDiscovery & { failedRelays: string[]; seen: NostrEvent[]; nextUntil?: number };
/** Cached shape of the `['ostrify-public-playlists', ...]` infinite query. */
export type PublicMusicPlaylistInfiniteData = { pages: PlaylistPage[]; pageParams: PlaylistPageParam[] };

/** Build the public playlist list from every event gathered so far. */
async function buildDiscovery(
  events: NostrEvent[],
  relays: string[],
  user: { pubkey: string } | undefined,
  nostr: NPool,
  signal: AbortSignal,
  failedRelayCount: number,
): Promise<PublicMusicPlaylistDiscovery> {
  const byAddress = new Map<string, PublicMusicPlaylist>();
  const eventMap = new Map(events.map(event => [event.id, event]));
  const visibilityOverrides = user ? readPlaylistVisibilityOverrides(user.pubkey) : {};
  for (const [coordinate, override] of Object.entries(visibilityOverrides)) {
    const [kind, pubkey, id] = coordinate.split(':');
    const eventId = override.event.tags.find(([name]) => name === 'd')?.[1];
    if (kind === '30003' && pubkey === user?.pubkey && id === eventId && ![...eventMap.values()].some(event => event.pubkey === pubkey && event.kind === 30003 && event.tags.some(([name, value]) => name === 'd' && value === id))) {
      eventMap.set(override.event.id, override.event);
    }
  }
  const allEvents = [...eventMap.values()];
  const deletionTimes = new Map<string, number>();
  if (user) {
    const knownCoordinates = [...new Set(allEvents.flatMap(event => {
      const playlistId = event.tags.find(([name]) => name === 'd')?.[1];
      return event.kind === 30003 && event.pubkey === user.pubkey && playlistId && isOstrifyMusicPlaylist(event)
        ? [`30003:${user.pubkey}:${playlistId}`]
        : [];
    }))].slice(0, 100);
    const deletionFetched: NostrEvent[][] = [];
    if (knownCoordinates.length && !allEvents.some(event => event.kind === 5 && event.pubkey === user.pubkey)) {
      // Same pattern as the feed: healthy relays are awaited, and relays in cooldown get only a short grace period.
      const queryDeletions = (url: string) => nostr.relay(url).query(
        [{ kinds: [5], authors: [user.pubkey], '#a': knownCoordinates, limit: 200 }],
        { signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]) },
      ).then(
        value => {
          deletionFetched.push(value);
          recordRelayOutcome(url, true);
        },
        () => {
          if (!signal.aborted) recordRelayOutcome(url, false);
        },
      );
      const dormantDeletions = relays.filter(url => isRelayCoolingDown(url)).map(queryDeletions);
      await Promise.all(relays.filter(url => !isRelayCoolingDown(url)).map(queryDeletions));
      await Promise.race([Promise.all(dormantDeletions), new Promise<void>(resolve => setTimeout(resolve, DORMANT_RELAY_GRACE_MS))]);
    }
    for (const deletion of deletionFetched.flat()) {
      if (deletion.pubkey !== user.pubkey) continue;
      for (const [name, value] of deletion.tags) {
        const coordinate = name === 'a' && value.startsWith(`30003:${user.pubkey}:`)
          ? value
          : name === 'd' ? `30003:${user.pubkey}:${value}` : undefined;
        if (coordinate && knownCoordinates.includes(coordinate) && (name === 'a' || deletion.tags.some(([tagName, tagValue]) => tagName === 'a' && tagValue === coordinate))) {
          deletionTimes.set(coordinate, Math.max(deletionTimes.get(coordinate) ?? 0, deletion.created_at));
        }
      }
    }
  }
  const latestByAddress = new Map<string, NostrEvent>();
  for (const event of allEvents) {
    if (event.kind !== 30003 || !isOstrifyMusicPlaylist(event)) continue;
    const id = event.tags.find(([name]) => name === 'd')?.[1];
    if (!id) continue;
    const coordinate = `30003:${event.pubkey}:${id}`;
    if (event.pubkey === user?.pubkey && visibilityOverrides[coordinate] && !eventMap.has(visibilityOverrides[coordinate].event.id)) {
      latestByAddress.set(coordinate, visibilityOverrides[coordinate].event);
      continue;
    }
    const previous = latestByAddress.get(coordinate);
    if (!previous || isNewerPlaylistEvent(event, previous)) latestByAddress.set(coordinate, event);
  }
  for (const [coordinate, relayEvent] of latestByAddress) {
    const id = relayEvent.tags.find(([name]) => name === 'd')?.[1];
    if (!id) continue;
    const override = relayEvent.pubkey === user?.pubkey ? visibilityOverrides[coordinate] : undefined;
    const effectiveEvent = override && isNewerPlaylistEvent(override.event, relayEvent) ? override.event : relayEvent;
    if (user && override && isNewerPlaylistEvent(relayEvent, override.event)) clearPlaylistVisibilityOverride(user.pubkey, id);
    const playlist = parsePublicMusicPlaylist(effectiveEvent);
    if (!playlist || (playlist.trackIds.length === 0 && playlist.collaborators.length === 0)) continue;
    const deletedAt = Math.max(deletionTimes.get(coordinate) ?? 0, playlist.pubkey === user?.pubkey ? readLocalDeletion(user.pubkey, playlist.id) ?? 0 : 0);
    if (deletedAt > 0 && playlist.createdAt <= deletedAt) continue;
    const key = `${playlist.pubkey}:${playlist.id}`;
    const existing = byAddress.get(key);
    if (!existing || isNewerPlaylistEvent(playlist.event, existing.event)) byAddress.set(key, playlist);
  }
  return { playlists: [...byAddress.values()].sort((left, right) => right.createdAt - left.createdAt), failedRelayCount };
}

/**
 * Public Ostrify playlists across read relays. Each further page fetches older playlist
 * events from every relay (using `until`) and rebuilds the list from everything seen so far.
 */
export function usePublicMusicPlaylists(enabled = true) {
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const { user } = useCurrentUser();
  const relays = [...new Set([
    ...config.relayMetadata.relays.filter(relay => relay.read).map(relay => relay.url),
    ...getUserRelayUrls(config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? '', 'read', config.excludedUserRelays),
    // Your own playlists and their deletions are published to your write relays.
    ...getUserRelayUrls(config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? '', 'write', config.excludedUserRelays, 'read'),
  ])].sort();
  const relayKey = relays.join('|');

  const query = useInfiniteQuery({
    queryKey: ['ostrify-public-playlists', relayKey, user?.pubkey ?? ''],
    enabled: enabled && relays.length > 0,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    initialPageParam: { until: undefined, seen: [] } as PlaylistPageParam,
    getNextPageParam: (last: PlaylistPage) => last.nextUntil === undefined ? undefined : { until: last.nextUntil, seen: last.seen },
    queryFn: async ({ signal, pageParam }): Promise<PlaylistPage> => {
      const filters: NostrFilter[] = pageParam.until === undefined
        ? [
            { kinds: [30003], '#t': [MUSIC_PLAYLIST_TOPIC], limit: RELAY_BATCH_LIMIT },
            ...(user ? [{ kinds: [5], authors: [user.pubkey], limit: 200 }] : []),
          ]
        : [{ kinds: [30003], '#t': [MUSIC_PLAYLIST_TOPIC], until: pageParam.until, limit: RELAY_BATCH_LIMIT }];
      const queryRelay = (url: string) => nostr.relay(url).query(filters, { signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]) });
      // Relays in cooldown get only a brief extra window, so they can't hold up the page.
      const activeRelays = relays.filter(url => !isRelayCoolingDown(url));
      const dormantRelays = relays.filter(url => isRelayCoolingDown(url));
      const dormantFetched: NostrEvent[][] = [];
      const dormantFailed: string[] = [];
      const dormantPromises = dormantRelays.map(url => queryRelay(url).then(
        value => {
          dormantFetched.push(value);
          recordRelayOutcome(url, true);
        },
        () => {
          if (!signal.aborted) recordRelayOutcome(url, false);
          dormantFailed.push(url);
        },
      ));
      const results = await Promise.allSettled(activeRelays.map(queryRelay));
      await Promise.race([Promise.all(dormantPromises), new Promise<void>(resolve => setTimeout(resolve, DORMANT_RELAY_GRACE_MS))]);
      if (signal.aborted) throw signal.reason;
      results.forEach((result, index) => recordRelayOutcome(activeRelays[index], result.status === 'fulfilled'));
      const failedRelayCount = results.filter(result => result.status === 'rejected').length + dormantRelays.length - dormantFetched.length;
      const failedRelays = [...activeRelays.filter((_, index) => results[index].status === 'rejected'), ...dormantFailed];
      if (!results.some(result => result.status === 'fulfilled') && dormantFetched.length === 0) throw new Error('Could not query any read relays');
      const fetched = [...results.flatMap(result => result.status === 'fulfilled' ? result.value : []), ...dormantFetched.flat()];
      const seenById = new Map([...pageParam.seen, ...fetched].map(event => [event.id, event]));
      const events = [...seenById.values()];
      const discovery = await buildDiscovery(events, relays, user, nostr, signal, failedRelayCount);
      // Older events may exist only if some relay filled its batch.
      const relayFilled = results.some(result => result.status === 'fulfilled' && result.value.length >= RELAY_BATCH_LIMIT);
      const oldest = fetched.reduce<number | undefined>((min, event) => min === undefined || event.created_at < min ? event.created_at : min, undefined);
      // Stop when a batch adds nothing new, so Next can't keep loading empty pages.
      const addedNew = events.length > pageParam.seen.length;
      return { ...discovery, failedRelays, seen: events, nextUntil: relayFilled && addedNew && oldest !== undefined ? oldest : undefined };
    },
  });

  const last = query.data?.pages.at(-1);
  return {
    ...query,
    data: last ? { playlists: last.playlists, failedRelayCount: last.failedRelayCount, failedRelays: last.failedRelays } : undefined,
  };
}
