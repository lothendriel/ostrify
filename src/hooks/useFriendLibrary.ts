import { useNostr } from '@nostrify/react';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAppContext } from '@/hooks/useAppContext';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { getUserDataReadRelays } from '@/lib/appRelays';
import { sanitizeUrl } from '@/lib/sanitize';
import { parsePublicMusicPlaylist } from '@/lib/publicMusicPlaylists';
import { useViewerReadRelays } from '@/hooks/useViewerReadRelays';
import { wavlakeTrackUrl, wavlakeArtistId } from '@/hooks/useWavlake';
import { tuniverseArtistId } from '@/hooks/useFollowedArtists';
import { isOstrifyMusicPlaylist, PLAYLIST_VISIBILITY_TAG, playlistTrackRefs } from '@/lib/musicPlaylists';
import { eventToTrack } from '@/lib/music';
import { parseSavedAlbums, SAVED_ALBUMS_ID } from '@/lib/savedAlbums';
import { isNewerReplaceableEvent, newestEventForCoordinate, queryLibraryEvents, saveLibraryCoverage, useLibraryCoverage, libraryReadRetryOptions } from '@/lib/libraryQuery';
import { recordFriendActivity, type FriendActivityOrder } from '@/lib/friendStatusCache';
import { isLiveStatus } from '@/lib/friendsLive';
import { outboxEventsForProfile, relayListsForAuthors, relaysForStatusCheck, selectWriteRelays } from '@/lib/outboxRelays';

/** Public library content is always queried for the specific profile owner. */
export function useFriendLibrary(pubkey: string | undefined) {
  const { nostr } = useNostr();
  const client = useQueryClient();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const viewerReadRelays = useViewerReadRelays();
  const isOwner = !!pubkey && !!user && user.pubkey === pubkey;
  // On your own profile page, read the same relays as MyProfile (including your NIP-65 write relays)
  // so lists published outside Ostrify's app relays are visible there too.
  const readRelays = isOwner
    ? getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? '', config.excludedUserRelays)
    : viewerReadRelays;
  const relayKey = readRelays.join('|');
  const queryKey = ['friend-library', pubkey, relayKey];
  const coverage = useLibraryCoverage(queryKey);
  const query = useQuery({
    queryKey,
    enabled: !!pubkey && /^[0-9a-f]{64}$/.test(pubkey) && readRelays.length > 0,
    queryFn: async ({ signal }) => {
      if (!pubkey) throw new Error('Missing profile');
      // Read the profile's lists from the relays we read, and report which of them did not respond.
      const result = await queryLibraryEvents(nostr, readRelays, [
        { kinds: [30003], authors: [pubkey], limit: 100 },
        { kinds: [30003], authors: [pubkey], '#d': [SAVED_ALBUMS_ID], limit: 10 },
        { kinds: [30000], authors: [pubkey], '#d': ['ostrify-artists', 'ostrify-people'], limit: 20 },
      ], AbortSignal.any([signal, AbortSignal.timeout(8000)]), libraryReadRetryOptions(client, queryKey));
      // The profile's artist and following lists are also read from its own write relays.
      const outbox = await outboxEventsForProfile(nostr, readRelays, pubkey, [{ kinds: [30000], authors: [pubkey], '#d': ['ostrify-artists', 'ostrify-people'], limit: 20 }], signal);
      saveLibraryCoverage(client, queryKey, {
        complete: result.complete && outbox.complete,
        completedRelays: [...new Set([...result.completedRelays, ...outbox.completedRelays])],
        incompleteRelays: [...new Set([...result.incompleteRelays, ...outbox.incompleteRelays])],
      });
      const events = [...result.events, ...outbox.events];
      const byId = new Map<string, typeof events[number]>();
      for (const event of events.filter(e => e.pubkey === pubkey && e.kind === 30003)) {
        const d = event.tags.find(([n]) => n === 'd')?.[1];
        if (d && (!byId.has(d) || isNewerReplaceableEvent(event, byId.get(d)!))) byId.set(d, event);
      }
      const candidates = [...byId.entries()];
      const savedAlbumsEvent = candidates.find(([id]) => id === SAVED_ALBUMS_ID)?.[1];
      const albums = parseSavedAlbums(savedAlbumsEvent).filter(album => album.isListed);
      // Other apps also use bookmark sets for books and articles. Resolve only
      // unmarked event references and include a foreign list only when at least
      // one reference actually resolves to supported audio (or a Wavlake track).
      const unknownIds = [...new Set(candidates.filter(([, event]) => !isOstrifyMusicPlaylist(event)).flatMap(([, event]) => playlistTrackRefs(event).filter(ref => /^[0-9a-f]{64}$/.test(ref))))];
      let audioIds = new Set<string>();
      let otherListsUnverified = false;
      if (unknownIds.length) {
        try {
          // Relays commonly cap one filter; split referenced ids into batches.
          const filters = Array.from({ length: Math.ceil(unknownIds.length / 100) }, (_, index) => ({ ids: unknownIds.slice(index * 100, index * 100 + 100) }));
          const referenced = await nostr.query(filters, { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
          const referencedIds = new Set(referenced.map(event => event.id));
          audioIds = new Set(referenced.filter(event => !!eventToTrack(event)).map(event => event.id));
          otherListsUnverified = unknownIds.some(id => !referencedIds.has(id));
        } catch {
          if (signal.aborted) throw signal.reason;
          otherListsUnverified = true;
        }
      }
      const privacyHideLiked = candidates.some(([, event]) => event.tags.some(([name, value]) => name === 'ostrify-hide' && value === 'liked'));
      const playlists = candidates.flatMap(([id, event]) => {
        if (event.tags.some(([name, value]) => name === 'ostrify-hide' && value === 'playlists')) return [];
        if (event.tags.some(([name, value]) => name === PLAYLIST_VISIBILITY_TAG && value === 'private')) return [];
        if (id === 'nostr-tunes-liked' && privacyHideLiked) return [];
        const known = isOstrifyMusicPlaylist(event);
        // Use the same reference parsing as the public playlist page, so track counts match it.
        const refs = known ? (parsePublicMusicPlaylist(event)?.trackIds ?? playlistTrackRefs(event)) : playlistTrackRefs(event);
        const tracks = known ? refs : refs.filter(ref => !!wavlakeTrackUrl(ref) || audioIds.has(ref));
        if (!known && !tracks.length) return [];
        const image = sanitizeUrl(event.tags.find(([n]) => n === 'image')?.[1]);
        return [{ id, title: event.tags.find(([n]) => n === 'title')?.[1] || (id === 'nostr-tunes-liked' ? 'Liked Songs' : 'Playlist'), image, tracks }];
      });
      const artistEvent = newestEventForCoordinate(events, pubkey, 30000, 'ostrify-artists');
      const artists = artistEvent?.tags.some(([name, value]) => name === 'ostrify-hide' && value === 'artists') ? [] : (artistEvent?.tags ?? []).flatMap(([name, value]) => {
        if (name === 'p' && /^[0-9a-f]{64}$/.test(value ?? '')) return value === pubkey ? [] : [value];
        const artistId = name === 'i' && value ? wavlakeArtistId(value) : undefined;
        const feedId = name === 'i' && value ? tuniverseArtistId(value) : undefined;
        return artistId ? [`wavlake:${artistId}`] : feedId ? [`tuniverse:${feedId}`] : [];
      });
      const peopleEvent = newestEventForCoordinate(events, pubkey, 30000, 'ostrify-people');
      const people = peopleEvent?.tags.some(([name, value]) => name === 'ostrify-hide' && value === 'people') ? [] : [...new Set((peopleEvent?.tags ?? []).filter(([name, value]) => name === 'p' && /^[0-9a-f]{64}$/.test(value ?? '') && value !== pubkey).map(([, value]) => value))];
      return {
        playlists,
        artists,
        people,
        albums,
        otherListsUnverified,
        incomplete: !result.complete || !outbox.complete,
        incompleteRelays: [...new Set([...result.incompleteRelays, ...outbox.incompleteRelays])],
        failedRelays: [...new Set([...result.failedRelays, ...outbox.failedRelays])],
      };
    },
  });
  return { ...query, hasReadRelays: readRelays.length > 0, coverage, isPartial: !!coverage && !coverage.complete };
}

/**
 * Each friend's write relays from their kind 10002 event, so statuses published outside our read
 * list can be found. Cached for ten minutes; a friend with no usable relay list gets an empty list.
 */
function useFriendWriteRelays(authors: string[], readRelays: string[]) {
  const { nostr } = useNostr();
  const authorsKey = authors.join('|');
  const readKey = readRelays.join('|');
  return useQuery<Record<string, string[]>>({
    queryKey: ['friend-write-relays', authorsKey, readKey],
    enabled: authors.length > 0,
    staleTime: 10 * 60 * 1000,
    queryFn: async ({ signal }) => {
      // Shared lookup: cached per author, and a failed lookup leaves those friends on our read relays.
      const lists = await relayListsForAuthors(nostr, readRelays, authors, signal);
      return Object.fromEntries(Object.entries(lists).map(([author, urls]) => [author, selectWriteRelays(urls)]));
    },
  });
}

export function useFriendStatuses(pubkeys: string[], refetchInterval: number | false = false, enabled = true) {
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const { user } = useCurrentUser();
  const client = useQueryClient();
  const authors = [...new Set(pubkeys.filter(pubkey => /^[0-9a-f]{64}$/.test(pubkey)))].sort();
  const authorsKey = authors.join('|');
  const readRelays = [...new Set([
    ...config.relayMetadata.relays.filter(relay => relay.read).map(relay => relay.url),
    ...getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? '', config.excludedUserRelays),
  ])].sort();
  const friendRelays = useFriendWriteRelays(authors, readRelays);
  // Friends' relays come from a lookup that may still be loading; the status check runs on our read
  // relays in the meantime so the panel never waits on it.
  const friendRelayUrls = [...new Set(Object.values(friendRelays.data ?? {}).flat())].sort();
  const checkRelays = relaysForStatusCheck(readRelays, friendRelayUrls);
  const queryKey = ['friend-statuses', user?.pubkey ?? '', authorsKey, checkRelays.join('|')];
  const coverage = useLibraryCoverage(queryKey);
  // Written by the status query below; `skipToken` marks it as a query that never fetches itself.
  const activityOrder = useQuery<Record<string, FriendActivityOrder>>({
    queryKey: ['friend-activity-order', user?.pubkey ?? ''],
    queryFn: skipToken,
    staleTime: Infinity,
  }).data;
  const query = useQuery({
    queryKey,
    enabled: authors.length > 0 && enabled && checkRelays.length > 0,
    refetchInterval,
    refetchIntervalInBackground: true,
    queryFn: async ({ signal }) => {
      const filters = Array.from({ length: Math.ceil(authors.length / 50) }, (_, index) => {
        const batch = authors.slice(index * 50, index * 50 + 50);
        return { kinds: [30315], authors: batch, '#d': ['music'], limit: Math.max(50, batch.length * 10) };
      });
      // Wait for slower configured relays instead of stopping shortly after the first EOSE.
      const result = await queryLibraryEvents(nostr, checkRelays, filters, AbortSignal.any([signal, AbortSignal.timeout(8000)]), { waitForAll: true });
      saveLibraryCoverage(client, queryKey, result);
      if (!result.completedRelays.length) throw new Error('No read relay finished checking listening statuses.');
      const revisionKey = ['friend-status-revisions', user?.pubkey ?? '', authorsKey];
      const previous = client.getQueryData<typeof result.events>(queryKey)
        ?? client.getQueryData<typeof result.events>(revisionKey) ?? [];
      const latest = authors.flatMap(author => {
        // Keep the newest revision, including empty clearing events, across partial reads.
        const event = newestEventForCoordinate([...result.events, ...previous], author, 30315, 'music');
        return event ? [event] : [];
      });
      client.setQueryData(revisionKey, latest);
      if (user) {
        const orderKey = ['friend-activity-order', user.pubkey];
        client.setQueryData<Record<string, FriendActivityOrder>>(orderKey, previousOrder => recordFriendActivity(previousOrder, latest));
      }
      return latest;
    },
  });
  const active = query.data?.filter(event => isLiveStatus(event));
  return { ...query, data: active, activityOrder, hasReadRelays: readRelays.length > 0, isPartial: !!coverage && !coverage.complete, checkedRelayCount: checkRelays.length };
}
