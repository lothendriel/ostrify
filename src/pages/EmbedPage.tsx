import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { nip19 } from 'nostr-tools';
import { ExternalLink, LoaderCircle, Music } from 'lucide-react';
import { EmbedCollectionPlayer, EmbedTrackPlayer } from '@/components/music/EmbedPlayer';
import { usePublicMusicPlaylist } from '@/hooks/usePublicMusicPlaylist';
import { useCollabMergedTrackIds } from '@/hooks/useCollabPlaylists';
import { useTracksByIds } from '@/hooks/useTracksByIds';
import { useAuthor } from '@/hooks/useAuthor';
import { useArtistTracks, groupIntoAlbums } from '@/hooks/useArtistTracks';
import { useWithoutBlockedArtists } from '@/hooks/useArtistBlocklist';
import { decodeAudioDetailFallback, audioDetailPath } from '@/lib/audioDetail';
import { albumPagePath, embedAppOrigin, trackFromEmbedParams } from '@/lib/embed';
import { type Track } from '@/lib/music';
import { genUserName, sanitizeUrl } from '@/lib/sanitize';

const EMPTY_TRACKS: Track[] = [];
const RESUMABLE_ID = /^(?:[0-9a-f]{64}|(?:30311|31337|36787|32123|30440):[0-9a-f]{64}:.+|wavlake:[0-9a-f-]{36}|fountain:episode:id:[A-Za-z0-9]{20}|podcast-index:episode:id:\d{1,12})$/i;

function EmbedShell({ children }: { children: ReactNode }) {
  return <div className="dark h-svh w-full overflow-hidden bg-card text-card-foreground">{children}</div>;
}

function EmbedStatus({ loading, message, path }: { loading?: boolean; message: string; path?: string }) {
  const href = path ? new URL(path, embedAppOrigin()).toString() : undefined;
  return <EmbedShell>
    <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-5 text-center">
      {loading
        ? <LoaderCircle className="size-5 animate-spin text-muted-foreground" aria-hidden="true" />
        : <Music className="size-5 text-muted-foreground" aria-hidden="true" />}
      <p role={loading ? 'status' : undefined} className="max-w-sm text-sm text-muted-foreground">{message}</p>
      {href && <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded text-xs font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
        Open on Ostrify <ExternalLink className="size-3" aria-hidden="true" />
      </a>}
    </div>
  </EmbedShell>;
}

export function EmbedTrackPage() {
  const [searchParams] = useSearchParams();
  const fallback = useMemo(() => decodeAudioDetailFallback(searchParams.get('fallback')), [searchParams]);
  const paramTrack = useMemo(() => trackFromEmbedParams(searchParams), [searchParams]);
  const rawId = searchParams.get('track')?.trim() ?? '';
  const needsLookup = !fallback && !paramTrack && rawId.length > 0 && RESUMABLE_ID.test(rawId);
  const lookup = useTracksByIds(needsLookup ? [rawId] : undefined);
  const resolved = fallback ?? paramTrack ?? lookup.data?.tracks[0];
  const candidateTracks = useMemo(() => resolved ? [resolved] : EMPTY_TRACKS, [resolved]);
  const track = useWithoutBlockedArtists(candidateTracks)[0];

  const openHref = useMemo(() => track ? new URL(audioDetailPath(track), embedAppOrigin()).toString() : undefined, [track]);

  const isLoading = needsLookup && lookup.isLoading && !resolved;
  if (isLoading) return <EmbedStatus loading message="Loading track…" />;
  if (!track || !openHref) return <EmbedStatus message="This track isn’t available right now. It may have been removed, or its source could not be reached." path="/music" />;
  return <EmbedShell><EmbedTrackPlayer track={track} openHref={openHref} /></EmbedShell>;
}

export function EmbedPlaylistPage() {
  const { pubkey: identifier } = useParams<{ pubkey: string }>();
  const [searchParams] = useSearchParams();
  const id = searchParams.get('d') ?? undefined;
  const playlistQuery = usePublicMusicPlaylist(identifier, id);
  const playlist = playlistQuery.data;
  const mergedTrackIds = useCollabMergedTrackIds(playlist ? {
    pubkey: playlist.pubkey,
    id: playlist.id,
    event: playlist.event,
    trackIds: playlist.trackIds,
    collaborators: playlist.collaborators,
    appliedOpIds: playlist.appliedOpIds,
  } : undefined);
  const tracksQuery = useTracksByIds(playlist ? mergedTrackIds : undefined);
  const tracksIdentity = playlist ? `${playlist.pubkey}:${playlist.id}` : undefined;
  // Preserve the last rendered track list while a collaborator edit refetches the
  // track query, so the mounted player is not replaced by the loading state.
  const lastTracksRef = useRef<{ identity: string; tracks: Track[] } | undefined>(undefined);
  const lastTracks = lastTracksRef.current;
  const preservedTracks = tracksIdentity && lastTracks && lastTracks.identity === tracksIdentity ? lastTracks.tracks : undefined;
  const fetchedTracks = tracksQuery.data?.tracks ?? preservedTracks ?? EMPTY_TRACKS;
  useEffect(() => {
    if (tracksQuery.data?.tracks && tracksIdentity) {
      lastTracksRef.current = { identity: tracksIdentity, tracks: tracksQuery.data.tracks };
    }
  }, [tracksIdentity, tracksQuery.data]);
  const tracks = useWithoutBlockedArtists(fetchedTracks);
  const authorQuery = useAuthor(playlist?.pubkey);
  const creator = authorQuery.data?.metadata?.display_name || authorQuery.data?.metadata?.name || (playlist ? genUserName(playlist.pubkey) : undefined);

  const openHref = useMemo(() => {
    if (!identifier || !id) return undefined;
    try {
      const url = new URL(`/ostrify-playlist/${encodeURIComponent(identifier)}`, embedAppOrigin());
      url.searchParams.set('d', id);
      return url.toString();
    } catch {
      return undefined;
    }
  }, [identifier, id]);

  const hasLoadedTracks = tracksQuery.data !== undefined || preservedTracks !== undefined;
  const isLoading = (!playlist && playlistQuery.isLoading) || (!!playlist && tracksQuery.isLoading && !hasLoadedTracks && mergedTrackIds.length > 0);
  if (isLoading) return <EmbedStatus loading message="Loading playlist…" />;
  if (!playlist || !openHref) return <EmbedStatus message="This playlist isn’t available. It may be private, deleted, or not yet synced to public relays." path="/music/playlists" />;
  return <EmbedShell>
    <EmbedCollectionPlayer kind="Playlist" title={playlist.title} creator={creator} image={sanitizeUrl(playlist.image)} tracks={tracks} openHref={openHref} />
  </EmbedShell>;
}

export function EmbedAlbumPage() {
  const { nip19: identifier } = useParams<{ nip19: string }>();
  const [searchParams] = useSearchParams();
  const title = searchParams.get('title')?.trim() ?? '';
  const albumId = searchParams.get('albumId')?.trim() ?? '';
  let pubkey: string | undefined;
  try {
    if (identifier) {
      const decoded = nip19.decode(identifier);
      if (decoded.type === 'npub') pubkey = decoded.data;
      else if (decoded.type === 'nprofile') pubkey = decoded.data.pubkey;
    }
  } catch {
    pubkey = undefined;
  }
  const authorQuery = useAuthor(pubkey);
  const artistQuery = useArtistTracks(pubkey);
  const album = useMemo(() => groupIntoAlbums(artistQuery.data ?? []).albums.find(item =>
    albumId ? item.id === `id:${albumId}` : item.title?.toLocaleLowerCase() === title.toLocaleLowerCase()), [artistQuery.data, albumId, title]);
  const albumTracks = useMemo(() => album?.tracks ?? EMPTY_TRACKS, [album]);
  const tracks = useWithoutBlockedArtists(albumTracks);
  const creator = authorQuery.data?.metadata?.display_name || authorQuery.data?.metadata?.name || (pubkey ? genUserName(pubkey) : undefined);

  const openHref = useMemo(() => {
    if (!identifier || !title) return undefined;
    try {
      return new URL(albumPagePath(identifier, title, albumId || undefined), embedAppOrigin()).toString();
    } catch {
      return undefined;
    }
  }, [albumId, identifier, title]);

  if (!pubkey || !title) return <EmbedStatus message="This album link is incomplete." path="/music/albums" />;
  if (artistQuery.isLoading && !album) return <EmbedStatus loading message="Loading album…" />;
  if (!album || !openHref) return <EmbedStatus message="This album isn’t available. It may have been removed, or its tracks weren’t found on public relays." path="/music/albums" />;
  return <EmbedShell>
    <EmbedCollectionPlayer kind="Album" title={album.title ?? title} creator={creator} image={sanitizeUrl(album.image)} tracks={tracks} openHref={openHref} />
  </EmbedShell>;
}
