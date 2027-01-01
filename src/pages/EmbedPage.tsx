import { useMemo, type ReactNode } from 'react';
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
import { EMBED_APP_ORIGIN } from '@/lib/embed';
import { AUDIO_EXT_RE, cleanPodcastGuid, sanitizeAudioFallbacks, type Track } from '@/lib/music';
import { genUserName, sanitizeUrl } from '@/lib/sanitize';

const EMPTY_TRACKS: Track[] = [];
const RESUMABLE_ID = /^(?:[0-9a-f]{64}|(?:30311|31337|36787|32123|30440):[0-9a-f]{64}:.+|wavlake:[0-9a-f-]{36}|fountain:episode:id:[A-Za-z0-9]{20}|podcast-index:episode:id:\d{1,12})$/i;

function EmbedShell({ children }: { children: ReactNode }) {
  return <div className="dark h-svh w-full overflow-hidden bg-card text-card-foreground">{children}</div>;
}

function EmbedStatus({ loading, message, path }: { loading?: boolean; message: string; path?: string }) {
  const href = path ? new URL(path, EMBED_APP_ORIGIN).toString() : undefined;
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

function titleFromAudioUrl(url: string): string | undefined {
  try {
    const name = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '');
    const base = name.replace(/\.[a-z0-9]{1,8}$/i, '').replace(/[-_+]+/g, ' ').trim();
    return base && base.length <= 500 ? base : undefined;
  } catch {
    return undefined;
  }
}

/** Parse the same metadata query parameters produced by `audioDetailPath`. */
function trackFromEmbedParams(searchParams: URLSearchParams): Track | undefined {
  const trackId = searchParams.get('track')?.trim();
  if (!trackId || trackId.length > 2048) return undefined;
  const urlParam = searchParams.get('url');
  const idIsAudioUrl = urlParam === null && /^https:\/\//i.test(trackId) && AUDIO_EXT_RE.test(trackId);
  if (urlParam === null && !idIsAudioUrl) return undefined;
  const url = sanitizeUrl(urlParam ?? trackId);
  if (!url || url.length > 2048) return undefined;
  const title = searchParams.get('title')?.trim() || (idIsAudioUrl ? titleFromAudioUrl(url) : undefined);
  if (!title || title.length > 500) return undefined;
  const kindParam = searchParams.get('kind');
  const kind: Track['kind'] = kindParam === 'podcast' || kindParam === 'audiobook' ? kindParam : 'music';
  const rawEventKind = Number(searchParams.get('eventKind'));
  const eventKind = Number.isInteger(rawEventKind) && [1, 54, 1063, 1053, 31337, 36787, 32123, 30440, 30311].includes(rawEventKind) ? rawEventKind : undefined;
  const sourceValue = searchParams.get('source');
  const source = sourceValue === 'radio-browser' && /^radio-browser:[\da-f-]{36}$/i.test(trackId)
    ? 'radio-browser'
    : (['wavlake', 'librivox', 'gutenberg', 'tunestr', 'fountain', 'podcast-index'] as const).find(value => value === sourceValue);
  const rawDuration = Number(searchParams.get('duration'));
  const duration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : undefined;
  const rawCreatedAt = Number(searchParams.get('createdAt'));
  const rawArtistPubkey = searchParams.get('artistPubkey');
  const rawPubkey = searchParams.get('pubkey');
  return {
    id: trackId,
    source,
    eventKind,
    artistId: searchParams.get('artistId')?.slice(0, 100) || undefined,
    artistPubkey: rawArtistPubkey && /^[0-9a-f]{64}$/i.test(rawArtistPubkey) ? rawArtistPubkey.toLowerCase() : undefined,
    showId: searchParams.get('showId')?.slice(0, 256) || undefined,
    podcastGuid: cleanPodcastGuid(searchParams.get('podcastGuid') ?? undefined),
    episodeGuid: cleanPodcastGuid(searchParams.get('episodeGuid') ?? undefined),
    url,
    fallbackUrls: sanitizeAudioFallbacks(searchParams.getAll('audioFallback'), url),
    mimeType: source === 'radio-browser' && searchParams.get('mimeType') === 'application/vnd.apple.mpegurl' ? 'application/vnd.apple.mpegurl' : undefined,
    title,
    artist: searchParams.get('artist')?.slice(0, 300) || undefined,
    album: searchParams.get('album')?.slice(0, 300) || undefined,
    image: sanitizeUrl(searchParams.get('image')),
    duration,
    kind,
    pubkey: rawPubkey && /^[0-9a-f]{64}$/i.test(rawPubkey) ? rawPubkey.toLowerCase() : '',
    topics: (searchParams.get('topics') ?? '').slice(0, 700).split(',').filter(topic => /^[a-z0-9_-]{1,50}$/i.test(topic)).slice(0, 12),
    createdAt: Number.isFinite(rawCreatedAt) && rawCreatedAt > 0 ? rawCreatedAt : 0,
  };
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

  const openHref = useMemo(() => track ? new URL(audioDetailPath(track), EMBED_APP_ORIGIN).toString() : undefined, [track]);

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
  const fetchedTracks = useMemo(() => tracksQuery.data?.tracks ?? EMPTY_TRACKS, [tracksQuery.data]);
  const tracks = useWithoutBlockedArtists(fetchedTracks);
  const authorQuery = useAuthor(playlist?.pubkey);
  const creator = authorQuery.data?.metadata?.display_name || authorQuery.data?.metadata?.name || (playlist ? genUserName(playlist.pubkey) : undefined);

  const openHref = useMemo(() => {
    if (!identifier || !id) return undefined;
    try {
      const url = new URL(`/ostrify-playlist/${encodeURIComponent(identifier)}`, EMBED_APP_ORIGIN);
      url.searchParams.set('d', id);
      return url.toString();
    } catch {
      return undefined;
    }
  }, [identifier, id]);

  const isLoading = (!playlist && playlistQuery.isLoading) || (!!playlist && tracksQuery.isLoading && tracks.length === 0 && mergedTrackIds.length > 0);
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
      const path = `/${encodeURIComponent(identifier)}/album`;
      const url = new URL(path, EMBED_APP_ORIGIN);
      url.searchParams.set('title', title);
      if (albumId) url.searchParams.set('albumId', albumId);
      return url.toString();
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
