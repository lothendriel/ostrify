import { describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useSearchSources } from './useSearchSources';
import type { PodcastShow } from '@/hooks/usePodcasts';

const feeds: PodcastShow[] = [
  { id: 'podcast-index:1', feedId: 1, title: 'Night Drive Interviews', publisher: 'Host Name', source: 'podcast-index', medium: 'podcast' },
  { id: 'podcast-index:2', feedId: 2, title: 'Night Drive', publisher: 'Synth Artist', source: 'podcast-index', medium: 'music' },
];

const idle = (data: unknown) => ({ data, isLoading: false, isError: false, error: null, refetch: vi.fn() });

vi.mock('@/hooks/useNostrAudioSearch', () => ({ useNostrAudioSearch: () => idle([]) }));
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
