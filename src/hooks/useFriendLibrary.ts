import { useNostr } from '@nostrify/react';
import type { NostrEvent } from '@nostrify/nostrify';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAppContext } from '@/hooks/useAppContext';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { getUserDataReadRelays } from '@/lib/appRelays';
import { sanitizeUrl } from '@/lib/sanitize';
import { parsePublicMusicPlaylist } from '@/lib/publicMusicPlaylists';
import { useViewerReadRelays } from '@/hooks/useViewerReadRelays';
import { wavlakeTrackUrl, wavlakeArtistId } from '@/hooks/useWavlake';
import { tuniverseArtistId } from '@/hooks/useFollowedArtists';
import { isOstrifyMusicPlaylist, playlistTrackRefs } from '@/lib/musicPlaylists';
import { eventToTrack } from '@/lib/music';
import { parseSavedAlbums, SAVED_ALBUMS_ID } from '@/lib/savedAlbums';
import { isNewerReplaceableEvent, newestEventForCoordinate, queryLibraryEvents, saveLibraryCoverage, useLibraryCoverage } from '@/lib/libraryQuery';
import { outboxEventsForProfile, recordFriendRelayResult, relaysForStatusCheck, writeRelaysFromRelayList } from '@/lib/friendRelays';

/** Public library content is always queried for the specific profile owner. */
export function useFriendLibrary(pubkey: string | undefined) {
  const { nostr } = useNostr();
  const queryClient = useQueryClient();
  const readRelays = useViewerReadRelays();
  const relayKey = readRelays.join('|');
  return useQuery({
    queryKey: ['friend-library', pubkey, relayKey], enabled: !!pubkey && /^[0-9a-f]{64}$/.test(pubkey) && readRelays.length > 0,
    queryFn: async ({ signal }) => {
      if (!pubkey) throw new Error('Missing profile');
      // Read the profile's lists from the relays we read, and report which of them did not respond.
      const result = await queryLibraryEvents(nostr, readRelays, [
        { kinds: [30003], authors: [pubkey], limit: 100 },
        { kinds: [30003], authors: [pubkey], '#d': [SAVED_ALBUMS_ID], limit: 10 },
        { kinds: [30000], authors: [pubkey], '#d': ['ostrify-artists', 'ostrify-people'], limit: 20 },
      ], AbortSignal.any([signal, AbortSignal.timeout(8000)]), { waitForAll: true });
      // The profile's artist and following lists are also read from its own write relays.
      const outbox = await outboxEventsForProfile(queryClient, nostr, readRelays, pubkey, [{ kinds: [30000], authors: [pubkey], '#d': ['ostrify-artists', 'ostrify-people'], limit: 20 }], signal);
      const events = [...result.events, ...outbox];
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
          const referenced = await nostr.query([{ ids: unknownIds }], { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
          audioIds = new Set(referenced.filter(event => !!eventToTrack(event)).map(event => event.id));
          otherListsUnverified = unknownIds.some(id => !referenced.some(event => event.id === id));
        } catch {
          if (signal.aborted) throw signal.reason;
          otherListsUnverified = true;
        }
      }
      const privacyHideLiked = candidates.some(([, event]) => event.tags.some(([name, value]) => name === 'ostrify-hide' && value === 'liked'));
      const playlists = candidates.flatMap(([id, event]) => {
        if (event.tags.some(([name, value]) => name === 'ostrify-hide' && value === 'playlists')) return [];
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
      return { playlists, artists, people, albums, otherListsUnverified, incompleteRelays: result.incompleteRelays };
    },
  });
}

interface FriendActivityOrder {
  signature: string;
  revisionId: string;
  revisionTime: number;
  changedAt: number;
}

function activitySignature(event: NostrEvent): string {
  const references = event.tags.filter(([name, value]) => ['e', 'a', 'r'].includes(name) && value).map(([name, value]) => `${name}:${value}`).sort();
  return JSON.stringify([event.content, references]);
}

/**
 * Each friend's write relays from their kind 10002 event, so statuses published outside our read
 * list can be found. Cached for ten minutes; a friend with no usable relay list gets an empty list.
 */
function useFriendWriteRelays(authors: string[]) {
  const { nostr } = useNostr();
  const authorsKey = authors.join('|');
  return useQuery<Record<string, string[]>>({
    queryKey: ['friend-write-relays', authorsKey],
    enabled: authors.length > 0,
    staleTime: 10 * 60 * 1000,
    queryFn: async ({ signal }) => {
      const relayLists: Record<string, string[]> = Object.fromEntries(authors.map(author => [author, []]));
      for (let index = 0; index < authors.length; index += 50) {
        const batch = authors.slice(index, index + 50);
        // A failed or partial relay-list lookup just leaves those friends on our read relays.
        const events = await nostr.query([{ kinds: [10002], authors: batch, limit: Math.max(50, batch.length * 2) }], { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
        for (const author of batch) relayLists[author] = writeRelaysFromRelayList(events, author);
      }
      return relayLists;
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
    ...getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? '', config.excludedUserRelayUrls, config.excludedUserRelayPubkey),
  ])].sort();
  const friendRelays = useFriendWriteRelays(authors);
  // Friends' relays come from a lookup that may still be loading; the status check runs on our read
  // relays in the meantime so the panel never waits on it.
  const friendRelayUrls = [...new Set(Object.values(friendRelays.data ?? {}).flat())].sort();
  const checkRelays = relaysForStatusCheck(readRelays, friendRelayUrls);
  const queryKey = ['friend-statuses', user?.pubkey ?? '', authorsKey, checkRelays.join('|')];
  const coverage = useLibraryCoverage(queryKey);
  const activityOrder = useQuery<Record<string, FriendActivityOrder>>({
    queryKey: ['friend-activity-order', user?.pubkey ?? ''],
    enabled: false,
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
      // Track friends' relays that didn't finish, so repeated failures are skipped next time.
      for (const url of checkRelays) if (!readRelays.includes(url)) recordFriendRelayResult(url, result.completedRelays.includes(url));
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
        client.setQueryData<Record<string, FriendActivityOrder>>(orderKey, previousOrder => {
          const next = { ...previousOrder };
          for (const event of latest) {
            const signature = activitySignature(event);
            const prior = next[event.pubkey];
            if (prior && !isNewerReplaceableEvent(event, { id: prior.revisionId, created_at: prior.revisionTime })) continue;
            next[event.pubkey] = {
              signature,
              revisionId: event.id,
              revisionTime: event.created_at,
              changedAt: prior?.signature === signature ? prior.changedAt : event.created_at,
            };
          }
          return next;
        });
      }
      return latest;
    },
  });
  const active = query.data?.filter(event => {
    if (!event.content) return false;
    const expiration = event.tags.find(([name]) => name === 'expiration')?.[1];
    return expiration === undefined || /^\d+$/.test(expiration) && Number(expiration) > Date.now() / 1000;
  });
  return { ...query, data: active, activityOrder, hasReadRelays: readRelays.length > 0, isPartial: !!coverage && !coverage.complete, checkedRelayCount: checkRelays.length };
}
