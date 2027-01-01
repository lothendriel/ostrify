import { useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useParams, useSearchParams } from 'react-router-dom';
import { nip19 } from 'nostr-tools';
import { ExternalLink, LoaderCircle, Music } from 'lucide-react';
import { EmbedArtistBadge, EmbedArtistStatus } from '@/components/music/EmbedArtistBadge';
import { EmbedBrandAccent, EmbedBrandMark } from '@/components/music/EmbedBrand';
import { EmbedCollectionPlayer, EmbedTrackPlayer } from '@/components/music/EmbedPlayer';
import { usePublicMusicPlaylist } from '@/hooks/usePublicMusicPlaylist';
import { useCollabMergedTrackIds } from '@/hooks/useCollabPlaylists';
import { useTracksByIds } from '@/hooks/useTracksByIds';
import { useAuthor } from '@/hooks/useAuthor';
import { useArtistTracks, groupIntoAlbums } from '@/hooks/useArtistTracks';
import { useIsBlockedArtist, useWithoutBlockedArtists } from '@/hooks/useArtistBlocklist';
import { useLibriVoxBook } from '@/hooks/useLibriVox';
import { useGutenbergAudiobook } from '@/hooks/useGutenbergAudiobooks';
import { decodeAudioDetailFallback, audioDetailPath } from '@/lib/audioDetail';
import {
  albumPagePath,
  embedAppOrigin,
  parseEmbedArtistIdentifier,
  parseEmbedArtistStyle,
  parseEmbedTrackReference,
} from '@/lib/embed';
import { fetchRadioStationDetails } from '@/lib/radio';
import { type Track } from '@/lib/music';
import { genUserName, sanitizeUrl } from '@/lib/sanitize';

const EMPTY_TRACKS: Track[] = [];

function EmbedShell({ children }: { children: ReactNode }) {
  return <div className="dark relative h-svh w-full overflow-hidden bg-card text-card-foreground">
    <EmbedBrandAccent />
    {children}
  </div>;
}

function EmbedStatus({ loading, message, path }: { loading?: boolean; message: string; path?: string }) {
  const href = path ? new URL(path, embedAppOrigin()).toString() : undefined;
  return <EmbedShell>
    <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-5 text-center">
      <EmbedBrandMark className="mb-1" />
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
  const trackParam = searchParams.get('track')?.trim() ?? '';
  // Older links may omit `track`; recover only the identifier from the snapshot. Its
  // media URL and metadata are never trusted, and the identifier still has to resolve.
  const fallback = useMemo(() => trackParam ? undefined : decodeAudioDetailFallback(searchParams.get('fallback')), [searchParams, trackParam]);
  const rawId = trackParam || fallback?.id?.trim() || '';
  const reference = useMemo(() => parseEmbedTrackReference(rawId), [rawId]);

  const relayId = reference?.kind === 'relay' ? reference.id : undefined;
  const relayLookup = useTracksByIds(relayId ? [relayId] : undefined);
  const radioId = reference?.kind === 'radio' ? reference.stationId : undefined;
  const radioQuery = useQuery({
    queryKey: ['radio-browser', 'station', radioId],
    enabled: !!radioId,
    queryFn: async ({ signal }) => (await fetchRadioStationDetails(radioId!, signal)) ?? null,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
  const librivoxRef = reference?.kind === 'audiobook' && reference.source === 'librivox' ? reference : undefined;
  const gutenbergRef = reference?.kind === 'audiobook' && reference.source === 'gutenberg' ? reference : undefined;
  const librivoxBook = useLibriVoxBook(librivoxRef?.catalogId);
  const gutenbergBook = useGutenbergAudiobook(gutenbergRef?.catalogId);

  const resolved = useMemo<Track | undefined>(() => {
    if (!reference) return undefined;
    if (reference.kind === 'relay') return relayLookup.data?.tracks[0];
    if (reference.kind === 'radio') return radioQuery.data?.track;
    const book = reference.source === 'librivox' ? librivoxBook.data : gutenbergBook.data;
    if (!book) return undefined;
    const exact = book.chapters.find(chapter => chapter.id.toLowerCase() === rawId.toLowerCase());
    const chapter = exact ?? (!reference.fileName ? book.chapters[0] : undefined);
    if (!chapter) return undefined;
    return !reference.fileName && chapter.id.toLowerCase() !== rawId.toLowerCase()
      ? { ...chapter, id: rawId, title: book.title, artist: book.author, album: book.title, duration: book.duration }
      : chapter;
  }, [gutenbergBook.data, librivoxBook.data, radioQuery.data, rawId, reference, relayLookup.data]);

  const candidateTracks = useMemo(() => resolved ? [resolved] : EMPTY_TRACKS, [resolved]);
  const track = useWithoutBlockedArtists(candidateTracks)[0];

  const openHref = useMemo(() => track ? new URL(audioDetailPath(track), embedAppOrigin()).toString() : undefined, [track]);

  const isLoading = !!reference && (
    (reference.kind === 'relay' && relayLookup.isLoading)
    || (reference.kind === 'radio' && radioQuery.isLoading)
    || (reference.kind === 'audiobook' && (reference.source === 'librivox' ? librivoxBook.isLoading : gutenbergBook.isLoading))
  );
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
  const [lastTracks, setLastTracks] = useState<{ identity: string; tracks: Track[] } | undefined>(undefined);
  const queryTracks = tracksQuery.data?.tracks;
  if (queryTracks && tracksIdentity && (!lastTracks || lastTracks.identity !== tracksIdentity || lastTracks.tracks !== queryTracks)) {
    setLastTracks({ identity: tracksIdentity, tracks: queryTracks });
  }
  const preservedTracks = tracksIdentity && lastTracks && lastTracks.identity === tracksIdentity ? lastTracks.tracks : undefined;
  const fetchedTracks = queryTracks ?? preservedTracks ?? EMPTY_TRACKS;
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

export function EmbedArtistPage() {
  const { nip19: identifier } = useParams<{ nip19: string }>();
  const [searchParams] = useSearchParams();
  const style = parseEmbedArtistStyle(searchParams.get('style'));
  const pubkey = useMemo(() => parseEmbedArtistIdentifier(identifier), [identifier]);
  const authorQuery = useAuthor(pubkey);
  const blocked = useIsBlockedArtist(pubkey);
  const profileHref = useMemo(() => {
    if (!pubkey) return undefined;
    try {
      return new URL(`/${nip19.npubEncode(pubkey)}`, embedAppOrigin()).toString();
    } catch {
      return undefined;
    }
  }, [pubkey]);
  const metadata = authorQuery.data?.metadata;
  const name = metadata?.display_name || metadata?.name || (pubkey ? genUserName(pubkey) : '');
  const image = sanitizeUrl(metadata?.picture);
  const unavailableMessage = style === 'pill' ? 'Artist unavailable' : 'Artist unavailable on Ostrify';

  if (!pubkey || !profileHref) return <EmbedArtistStatus style={style} message={unavailableMessage} />;
  if (blocked) return <EmbedArtistStatus style={style} message={unavailableMessage} />;
  if (authorQuery.isPending) return <EmbedArtistStatus style={style} loading message="Loading artist…" />;
  if (authorQuery.isError && !authorQuery.data) return <EmbedArtistStatus style={style} message={unavailableMessage} />;
  return <EmbedArtistBadge style={style} name={name} image={image} href={profileHref} />;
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
