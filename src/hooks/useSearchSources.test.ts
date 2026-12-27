import { describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useSearchSources } from './useSearchSources';
import type { PodcastShow } from '@/hooks/usePodcasts';
import type { LibrarySearchResults, LyricsSearchResults } from '@/lib/searchResults';

const feeds: PodcastShow[] = [
  { id: 'podcast-index:1', feedId: 1, title: 'Night Drive Interviews', publisher: 'Host Name', source: 'podcast-index', medium: 'podcast' },
  { id: 'podcast-index:2', feedId: 2, title: 'Night Drive', publisher: 'Synth Artist', source: 'podcast-index', medium: 'music' },
];

const idle = (data: unknown) => ({ data, isLoading: false, isError: false, error: null, refetch: vi.fn() });
const emptyLibrary: LibrarySearchResults = {
  tracks: [], historyTracks: [], localTracks: [], likedTrackIds: [], playlists: [], savedAlbums: [], followedArtists: [], savedShows: [],
  savedEpisodes: [], savedBooks: [], status: { isLoading: false, isError: false, error: null, retry: async () => undefined }, hasLibraryItems: false,
  isSignedIn: false,
};
const emptyLyrics: LyricsSearchResults = { hits: [], searched: 0, skipped: 0, unavailable: 0, isLoading: false, isError: false };

vi.mock('@/hooks/useNostrAudioSearch', () => ({
  useNostrAudioSearch: () => idle({ tracks: [], relays: { total: 0, answered: 0, failed: [] }, fallbackUsed: false }),
}));
vi.mock('@/hooks/useLibrarySearch', () => ({ useLibrarySearch: () => emptyLibrary }));
vi.mock('@/hooks/useLyricsSearch', () => ({ useLyricsSearch: () => emptyLyrics }));
vi.mock('@/hooks/useWavlake', () => ({ useWavlakeSearch: () => idle([]) }));
vi.mock('@/hooks/usePodcasts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/usePodcasts')>();
  return {
    ...actual,
    usePodcastIndexSearch: () => idle(feeds),
    usePodcastIndexEpisodeSearch: () => idle([]),
    usePodcastEpisodes: () => idle([]),
  };
});
vi.mock('@/hooks/useLibriVox', () => ({ useLibriVoxCatalog: () => idle({ pages: [{ books: [] }] }) }));
vi.mock('@/hooks/useGutenbergAudiobooks', () => ({ useGutenbergAudiobookCatalog: () => idle({ pages: [{ books: [] }] }) }));
vi.mock('@/hooks/useOstrifyDirectory', () => ({ useOstrifyDirectory: () => ({ ...idle([]), hasReadRelays: true }) }));
vi.mock('@/hooks/useRadioSearch', () => ({ useRadioSearch: () => idle([]) }));
vi.mock('@/hooks/useTracks', () => ({ useTracks: () => idle([]) }));

describe('useSearchSources Podcast Index results', () => {
  it('keeps music feeds out of podcast shows and returns them as podcastMusic', async () => {
    const { result } = renderHook(() => useSearchSources('night drive'));
    await waitFor(() => expect(result.current.term).toBe('night drive'));

    expect(result.current.podcastShows.map(show => show.title)).toEqual(['Night Drive Interviews']);
    expect(result.current.podcastMusic.map(show => show.title)).toEqual(['Night Drive']);
  });
});

describe('useSearchSources merged results', () => {
  it('puts each matching feed once into the ranked list, labelled by source', async () => {
    const { result } = renderHook(() => useSearchSources('night drive'));
    await waitFor(() => expect(result.current.topResults.length).toBeGreaterThan(0));

    const titles = result.current.topResults.map(item => item.title);
    expect(titles.filter(title => title === 'Night Drive')).toHaveLength(1);
    expect(titles).toContain('Night Drive Interviews');
    expect(result.current.typeCounts.all).toBe(result.current.topResults.length);
    expect(result.current.typeCounts.music + result.current.typeCounts.podcasts).toBe(result.current.topResults.length);
    expect(result.current.topResults.every(item => item.badge === 'Podcast Index')).toBe(true);
  });

  it('applies the type filter to the ranked list while tab counts ignore it', async () => {
    const { result } = renderHook(() => useSearchSources('night drive', { filters: { types: ['podcasts'], sources: [], kind: 'all', duration: 'any', sort: 'relevance' } }));
    await waitFor(() => expect(result.current.topResults.length).toBeGreaterThan(0));

    expect(result.current.topResults.every(item => item.contentType === 'podcasts')).toBe(true);
    expect(result.current.typeCounts.podcasts).toBe(result.current.topResults.length);
    expect(result.current.typeCounts.music).toBeGreaterThan(0);
    expect(result.current.typeCounts.all).toBeGreaterThan(result.current.topResults.length);
    expect(result.current.unfilteredCount).toBe(result.current.typeCounts.all);
  });
});
