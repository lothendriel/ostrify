import { nip19 } from "nostr-tools";
import { useNostr } from "@nostrify/react";
import { useQuery } from "@tanstack/react-query";
import type { NostrFilter } from "@nostrify/nostrify";
import { useAppContext } from "@/hooks/useAppContext";
import { outboxRelaysForProfile } from "@/lib/outboxRelays";
import { eventToTrack, MUSIC_TRACK_KINDS, type Track } from "@/lib/music";
import { DROPS_MUSIC_RELAY } from "@/lib/sources";
import { getUserRelayUrls, OSTRIFY_RELAY_URL } from "@/lib/appRelays";
import { isTrackVisibleInOstrify } from "@/lib/musicVisibility";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { captureDiscoveredAudioEvents } from '@/lib/audioCatalogCapture';

const ARTIST_TRACK_KINDS = [...MUSIC_TRACK_KINDS, 1063, 54, 1];
const ARTIST_TRACK_LIMIT = 500;
const MUSIC_TOPICS = ['music', 'tunestr', 'song', 'wavlake', 'v4v', 'value4value'];

/** Fetch a broad, relay-by-relay set of audio published by an artist/publisher. */
export function useArtistTracks(pubkey: string | undefined) {
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const { user } = useCurrentUser();
  const readRelays = [...new Set([
    ...config.relayMetadata.relays.filter(relay => relay.read).map(relay => relay.url),
    ...getUserRelayUrls(config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? '', 'read', config.excludedUserRelays),
    DROPS_MUSIC_RELAY,
  ])].sort();

  return useQuery({
    queryKey: ["artist-tracks", pubkey ?? "", readRelays.join("|"), user?.pubkey ?? "public"],
    enabled: !!pubkey && readRelays.length > 0,
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      if (!pubkey) return [] as Track[];
      const timeoutSignal = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
      const filters: NostrFilter[] = ARTIST_TRACK_KINDS.map(kind => ({ kinds: [kind], authors: [pubkey], limit: ARTIST_TRACK_LIMIT }));
      // `useMusicDiscovery` also finds kind-1 audio notes through music topic tags;
      // query that same discovery path here so publisher pages do not miss them.
      filters.push({ kinds: [1], authors: [pubkey], '#t': MUSIC_TOPICS, limit: ARTIST_TRACK_LIMIT });
      const queryReadRelay = (url: string) =>
        nostr.relay(url).query(url === DROPS_MUSIC_RELAY ? [{ kinds: [36787], authors: [pubkey], limit: ARTIST_TRACK_LIMIT }] : filters, { signal: timeoutSignal });
      const readResultsPromise = Promise.allSettled(readRelays.map(queryReadRelay));
      // Artists often publish to their own NIP-65 write relays. Look those up in parallel with the
      // read-relay query, then query only the extra relays once the list is known (best-effort, cached).
      const outboxResultsPromise = outboxRelaysForProfile(nostr, readRelays, pubkey)
        .then(outboxRelays => {
          const extra = outboxRelays.filter(url => !readRelays.includes(url));
          return extra.length ? Promise.allSettled(extra.map(queryReadRelay)) : [];
        })
        .catch(() => []);
      const catalogResultsPromise = nostr.relay(OSTRIFY_RELAY_URL).query([...ARTIST_TRACK_KINDS, 54, 1063, 1].map(kind => ({ kinds: [kind], authors: [pubkey], limit: ARTIST_TRACK_LIMIT })), { signal: timeoutSignal }).catch(() => null);
      const [readResults, outboxResults, catalogResults] = await Promise.all([
        readResultsPromise,
        outboxResultsPromise,
        Promise.race([catalogResultsPromise, new Promise<null>(resolve => setTimeout(() => resolve(null), 1000))]),
      ]);
      const relayResults = [...readResults, ...outboxResults];
      const relayEvents = relayResults.flatMap(result => result.status === 'fulfilled' ? result.value : []);
      const discoveredEvents = [...new Map([...relayEvents, ...(catalogResults ?? [])].map(event => [event.id, event])).values()];
      if (relayResults.every(result => result.status === "rejected") && !catalogResults?.length) {
        throw new Error("Could not load audio published by this account from your read relays or DROPS.");
      }
      captureDiscoveredAudioEvents(nostr, discoveredEvents, user?.pubkey);

      const byIdentity = new Map<string, Track>();
      for (const event of discoveredEvents) {
        if (event.pubkey !== pubkey) continue;
        const track = eventToTrack(event);
        if (!track) continue;
        const identity = track.addressableId && track.event
          ? `${track.event.kind}:${track.pubkey}:${track.addressableId}`
          : track.url;
        const current = byIdentity.get(identity);
        if (!current || track.createdAt > current.createdAt) byIdentity.set(identity, track);
      }
      return [...byIdentity.values()].filter(track => track.kind !== "music" || isTrackVisibleInOstrify(track, user?.pubkey, pubkey)).sort((a, b) => b.createdAt - a.createdAt);
    },
  });
}

export interface AlbumGroup {
  /** Stable grouping identifier, falling back to the legacy title. */
  id: string;
  /** Album title, or undefined for the "singles" bucket. */
  title: string | undefined;
  tracks: Track[];
  /** Representative cover image for the album. */
  image?: string;
}

/** Group by stable album ID when available; legacy tracks continue grouping by title. */
export function groupIntoAlbums(tracks: Track[]): { albums: AlbumGroup[]; singles: Track[] } {
  const byAlbum = new Map<string, Track[]>();
  const singles: Track[] = [];

  for (const track of tracks) {
    const album = track.album?.trim();
    if (album) {
      const key = track.albumId ? `id:${track.albumId}` : `title:${album.toLocaleLowerCase()}`;
      const existing = byAlbum.get(key);
      if (existing) existing.push(track);
      else byAlbum.set(key, [track]);
    } else {
      singles.push(track);
    }
  }

  const albums: AlbumGroup[] = [...byAlbum.entries()]
    .map(([id, albumTracks]) => ({
      id,
      title: albumTracks.find((track) => track.album?.trim())?.album?.trim(),
      tracks: albumTracks.sort((a, b) => {
        if (a.trackNumber !== undefined && b.trackNumber !== undefined && a.trackNumber !== b.trackNumber) return a.trackNumber - b.trackNumber;
        if (a.trackNumber !== undefined && b.trackNumber === undefined) return -1;
        if (a.trackNumber === undefined && b.trackNumber !== undefined) return 1;
        return a.createdAt - b.createdAt;
      }),
      image: albumTracks.find((t) => t.image)?.image,
    }))
    .sort((a, b) => {
      const aLatest = Math.max(...a.tracks.map((t) => t.createdAt));
      const bLatest = Math.max(...b.tracks.map((t) => t.createdAt));
      return bLatest - aLatest;
    });

  return { albums, singles };
}

/**
 * Tracks that name this pubkey as the artist, even when another account published them.
 * Read from the shared catalog relay and the viewer's read relays, filtered to Ostrify-visible tracks.
 */
export function useCreditedTracks(pubkey: string | undefined) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  return useQuery({
    queryKey: ["artist-credited-tracks", pubkey ?? "", user?.pubkey ?? "public"],
    enabled: !!pubkey,
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      if (!pubkey) return [] as Track[];
      const kinds = [...MUSIC_TRACK_KINDS, 1063, 54, 1];
      const npub = nip19.npubEncode(pubkey);
      const events = await nostr.query([
        { kinds, "#p": [pubkey], limit: ARTIST_TRACK_LIMIT },
        { kinds, "#artist": [npub], limit: ARTIST_TRACK_LIMIT },
        { kinds, "#artist_pubkey": [pubkey], limit: ARTIST_TRACK_LIMIT },
        { kinds, "#artist_npub": [npub], limit: ARTIST_TRACK_LIMIT },
      ], { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
      captureDiscoveredAudioEvents(nostr, events, user?.pubkey);
      const tracks = events
        .map(eventToTrack)
        .filter((track): track is Track => !!track && track.artistPubkey === pubkey && track.pubkey !== pubkey)
        .filter(track => track.kind !== "music" || isTrackVisibleInOstrify(track, user?.pubkey, pubkey));
      return [...new Map(tracks.map((track) => [track.url, track])).values()].sort((a, b) => b.createdAt - a.createdAt);
    },
  });
}
