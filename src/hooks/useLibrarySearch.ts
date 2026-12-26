import { useMemo, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { nip19 } from 'nostr-tools';
import { localRecordToTrack } from '@/lib/localMusic';
import type { PodcastFavorite } from '@/hooks/usePodcasts';
import { useLocalMusicLibrary } from '@/hooks/useLocalMusic';
import { usePlaylists } from '@/hooks/usePlaylists';
import { useTracksByIds } from '@/hooks/useTracksByIds';
import { useSavedAlbums } from '@/hooks/useSavedAlbums';
import { podcastFavoriteTrack, usePodcastFavorites } from '@/hooks/usePodcasts';
import { getAudiobookLibrarySnapshot, subscribeAudiobookLibrary, useAudiobookLibrary, type SavedAudiobook } from '@/hooks/useAudiobookLibrary';
import { useFollowedArtists } from '@/hooks/useFollowedArtists';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { usePlayer } from '@/hooks/usePlayer';
import { useQueryCacheVersion } from '@/hooks/useQueryCacheVersion';
import { cachedProfileName, cachedTuniverseArtist, cachedWavlakeArtist, type FollowedArtistResult, type LibrarySearchResults, type LibrarySearchStatus } from '@/lib/searchResults';

/** Upper bound on the track metadata resolved for Liked Songs, playlists and saved episodes. */
const MAX_RESOLVED_TRACKS = 200;
/** Resolved metadata is reused for this long instead of being re-fetched on every search. */
const RESOLVED_STALE_TIME = 5 * 60 * 1000;

const HEX_ID = /^[0-9a-f]{64}$/i;
const RESOLVABLE_EPISODE_ID = /^(?:[0-9a-f]{64}|podcast-index:episode:id:\d{1,12}|fountain:episode:id:.+)$/i;

/** The stored audiobooks, read with a stable identity so they don't change on every render. */
function selectStoredBooks(): Record<string, SavedAudiobook> {
  return getAudiobookLibrarySnapshot().books;
}

/** Owner of the audiobook library in use; it is activated by `useAudiobookLibrary`. */
const EMPTY_BOOKS: Record<string, SavedAudiobook> = {};

/**
 * Everything in the user's own library that search can match: local files, Liked Songs, playlists,
 * saved episodes and albums, followed artists, saved audiobooks, and listening history.
 *
 * Work is bounded and metadata-only. Local files never read their audio from IndexedDB, and the
 * tracks in Liked Songs and playlists are resolved lazily, only while a search is active, for at
 * most `MAX_RESOLVED_TRACKS` ids. Names of followed artists come from queries the app has already
 * loaded, so this never makes a request per artist. Nothing here is published.
 */
export function useLibrarySearch(enabled: boolean): LibrarySearchResults {
  const { user } = useCurrentUser();
  const client = useQueryClient();
  const player = usePlayer();
  const signedIn = !!user;
  const active = enabled && signedIn;

  const localLibrary = useLocalMusicLibrary(enabled);
  const localTracks = useMemo(() => localLibrary.tracks.map(localRecordToTrack), [localLibrary.tracks]);
  const playlistsQuery = usePlaylists(active);
  const savedAlbumsQuery = useSavedAlbums(active);
  const favoritesQuery = usePodcastFavorites(active);
  const followedQuery = useFollowedArtists(active);
  const audiobookLibrary = useAudiobookLibrary();
  // Favorite books come first so they win ties when ranking.
  const storedBooks = useSyncExternalStore(subscribeAudiobookLibrary, selectStoredBooks, selectStoredBooks);
  const favoriteBookIds = useMemo(() => new Set(audiobookLibrary.favoriteBooks.map(book => book.id)), [audiobookLibrary.favoriteBooks]);

  const playlists = useMemo(() => playlistsQuery.data ?? [], [playlistsQuery.data]);
  const likedTrackIds = useMemo(() => playlists.find(playlist => playlist.isLiked)?.trackIds ?? [], [playlists]);
  const savedAlbums = savedAlbumsQuery.albums;
  const favorites: PodcastFavorite[] = favoritesQuery.data;
  const savedShows = useMemo(() => favorites.filter(favorite => !favorite.episode), [favorites]);
  const episodeFavorites = useMemo(() => favorites.filter(favorite => favorite.episode), [favorites]);
  const savedBooks = useMemo(() => Object.values(storedBooks ?? EMPTY_BOOKS)
    .sort((a, b) => Number(favoriteBookIds.has(b.id)) - Number(favoriteBookIds.has(a.id)) || a.title.localeCompare(b.title)), [storedBooks, favoriteBookIds]);

  // One bounded lookup covers Liked Songs first, then playlists, then saved episodes.
  const idsToResolve = useMemo(() => {
    const ids: string[] = [];
    const seen = new Set<string>();
    const push = (id: string) => {
      const key = id.toLowerCase();
      if (!id || seen.has(key) || ids.length >= MAX_RESOLVED_TRACKS) return;
      seen.add(key);
      ids.push(id);
    };
    for (const id of likedTrackIds) push(id);
    for (const playlist of playlists) for (const id of playlist.trackIds) push(id);
    for (const favorite of episodeFavorites) if (RESOLVABLE_EPISODE_ID.test(favorite.id)) push(favorite.id);
    return ids;
  }, [likedTrackIds, playlists, episodeFavorites]);
  const resolvedQuery = useTracksByIds(idsToResolve.length ? idsToResolve : undefined, active, [], undefined, RESOLVED_STALE_TIME);
  const resolvedTracks = resolvedQuery.data?.tracks;

  const tracks = useMemo(() => {
    const episodeIds = new Set(episodeFavorites.map(favorite => favorite.id.toLowerCase()));
    return (resolvedTracks ?? []).filter(track => !episodeIds.has(track.id.toLowerCase()));
  }, [resolvedTracks, episodeFavorites]);

  const savedEpisodes = useMemo(() => {
    const resolvedById = new Map((resolvedTracks ?? []).map(track => [track.id.toLowerCase(), track] as const));
    return episodeFavorites.flatMap(favorite => {
      const track = resolvedById.get(favorite.id.toLowerCase()) ?? podcastFavoriteTrack(favorite);
      return track ? [track] : [];
    });
  }, [resolvedTracks, episodeFavorites]);

  const history = player.history;
  const historyTracks = useMemo(() => {
    const localIds = new Set(localTracks.map(track => track.id));
    const known = new Set([...tracks, ...savedEpisodes].flatMap(track => [track.id.toLowerCase(), track.url.toLowerCase()]));
    const seen = new Set<string>();
    return history.filter(track => {
      const key = `${track.id.toLowerCase()}|${track.url.toLowerCase()}`;
      if (localIds.has(track.id) || known.has(track.id.toLowerCase()) || known.has(track.url.toLowerCase()) || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [history, localTracks, tracks, savedEpisodes]);

  // Names come from queries the app has already loaded; cacheVersion re-reads them as they arrive.
  const cacheVersion = useQueryCacheVersion(client);
  const followedArtists = useMemo<FollowedArtistResult[]>(() => (followedQuery.data ?? []).flatMap((ref): FollowedArtistResult[] => {
    if (ref.startsWith('wavlake:')) {
      const artistId = ref.slice('wavlake:'.length);
      const artist = cachedWavlakeArtist(client.getQueryData(['wavlake', 'artist', artistId]));
      return [{ ref, name: artist.name ?? 'Wavlake artist', image: artist.image, href: `/wavlake/artist/${encodeURIComponent(artistId)}`, source: 'wavlake', artistId }];
    }
    if (ref.startsWith('tuniverse:')) {
      const feedId = Number(ref.slice('tuniverse:'.length));
      const artist = cachedTuniverseArtist(client.getQueryData(['podcast-index', 'music-release', feedId]));
      return [{ ref, name: artist.name ?? 'Podcast Index artist', image: artist.image, href: `/tuniverse/artist/${feedId}`, source: 'tuniverse', feedId }];
    }
    const pubkey = ref.toLowerCase();
    if (!HEX_ID.test(pubkey)) return [];
    const cached = client.getQueryData(['nostr', 'author', ref]) ?? client.getQueryData(['nostr', 'author', pubkey])
      ?? client.getQueriesData({ queryKey: ['nostr', 'author'] }).find(([key]) => String(key[2]).toLowerCase() === pubkey)?.[1];
    let href = '';
    try { href = `/${nip19.npubEncode(pubkey)}`; } catch { /* a ref that cannot be encoded has no profile link */ }
    return [{ ref, name: cachedProfileName(cached) ?? `User ${pubkey.slice(0, 8)}`, href, source: 'nostr', pubkey }];
    // cacheVersion intentionally causes a fresh read of already-cached queries when they update.
  }), [followedQuery.data, client, cacheVersion]);

  const { isLoading: playlistsLoading, isError: playlistsFailed, error: playlistsError, refetch: refetchPlaylists } = playlistsQuery;
  const { isLoading: albumsLoading, isError: albumsFailed, error: albumsError, refetch: refetchAlbums } = savedAlbumsQuery;
  const { isLoading: favoritesLoading, isError: favoritesFailed, error: favoritesError, refetch: refetchFavorites } = favoritesQuery;
  const { isLoading: followedLoading, isError: followedFailed, error: followedError, refetch: refetchFollowed } = followedQuery;

  const status = useMemo<LibrarySearchStatus>(() => {
    const firstError = playlistsError ?? albumsError ?? favoritesError ?? followedError;
    const retry = () => Promise.all([
      ...(playlistsFailed ? [refetchPlaylists()] : []),
      ...(albumsFailed ? [refetchAlbums()] : []),
      ...(favoritesFailed ? [refetchFavorites()] : []),
      ...(followedFailed ? [refetchFollowed()] : []),
    ]);
    return {
      isLoading: active && (playlistsLoading || albumsLoading || favoritesLoading || followedLoading),
      isError: playlistsFailed || albumsFailed || favoritesFailed || followedFailed,
      error: firstError ?? null,
      retry,
    };
  }, [active, playlistsLoading, albumsLoading, favoritesLoading, followedLoading, playlistsFailed, albumsFailed, favoritesFailed, followedFailed, playlistsError, albumsError, favoritesError, followedError, refetchPlaylists, refetchAlbums, refetchFavorites, refetchFollowed]);

  return useMemo<LibrarySearchResults>(() => ({
    tracks,
    historyTracks,
    localTracks,
    likedTrackIds,
    playlists,
    savedAlbums,
    followedArtists,
    savedShows,
    savedEpisodes,
    savedBooks,
    status,
    hasLibraryItems: localTracks.length > 0 || playlists.length > 0 || savedAlbums.length > 0 || favorites.length > 0 || savedBooks.length > 0 || followedArtists.length > 0 || history.length > 0,
    isSignedIn: signedIn,
  }), [tracks, historyTracks, localTracks, likedTrackIds, playlists, savedAlbums, followedArtists, savedShows, savedEpisodes, savedBooks, status, favorites.length, history.length, signedIn]);
}
