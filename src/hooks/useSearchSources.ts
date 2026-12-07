import { useEffect, useMemo, useState } from 'react';
import type { Track } from '@/lib/music';
import type { RadioStation } from '@/hooks/useRadioFavorites';
import { useNostrAudioSearch } from '@/hooks/useNostrAudioSearch';
import { useRadioSearch } from '@/hooks/useRadioSearch';
import { useTracks } from '@/hooks/useTracks';
import { usePodcastEpisodes, usePodcastIndexEpisodeSearch, usePodcastIndexSearch, type PodcastShow } from '@/hooks/usePodcasts';
import { useWavlakeSearch, type CatalogItem } from '@/hooks/useWavlake';
import { useLibriVoxCatalog, type LibriVoxBook } from '@/hooks/useLibriVox';
import { useGutenbergAudiobookCatalog, type GutenbergAudiobook } from '@/hooks/useGutenbergAudiobooks';
import { useOstrifyDirectory, type DirectoryPerson } from '@/hooks/useOstrifyDirectory';
import { queryTerms, scoreSearchItem, type SearchableFields } from '@/lib/searchMatch';

export type SearchBook = LibriVoxBook | GutenbergAudiobook;

export interface SearchSourceStatus {
  id: string;
  label: string;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
  /** Refetches this source's failed queries only. */
  retry: () => void;
}

export interface SearchResults {
  /** Trimmed, debounced query every list below was fetched and filtered for. */
  term: string;
  /** Nostr audio from relays plus, when requested, already-loaded tracks. Deduplicated by track id. */
  audio: Track[];
  wavlakeTracks: Track[];
  wavlakeItems: CatalogItem[];
  podcastShows: PodcastShow[];
  podcastEpisodes: Track[];
  books: SearchBook[];
  people: DirectoryPerson[];
  radio: RadioStation[];
  sources: SearchSourceStatus[];
  /** True while a source for the current term is loading and has nothing to show yet. */
  isSearching: boolean;
  directoryHasReadRelays: boolean;
}


/** Keeps items that match every term and orders them by relevance, then by their original order. */
export function rankSearchItems<T>(items: readonly T[], terms: string[], fields: (item: T) => SearchableFields): T[] {
  const scored: { item: T; score: number; index: number }[] = [];
  items.forEach((item, index) => {
    const score = scoreSearchItem(fields(item), terms);
    if (score !== null) scored.push({ item, score, index });
  });
  return scored.sort((a, b) => b.score - a.score || a.index - b.index).map(entry => entry.item);
}

const DEBOUNCE_MS = 250;
export const MIN_SEARCH_LENGTH = 2;


/** Trims and debounces the raw input so every search surface uses one timing. */
export function useDebouncedSearchTerm(raw: string, delay = DEBOUNCE_MS): string {
  const value = raw.trim();
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

/**
 * Runs every term-scoped search source for a query and returns filtered results.
 * The top-bar dropdown and the results page both call this, so they show the same
 * matches for the same query. Identical React Query keys are shared, not refetched.
 */
export function useSearchSources(raw: string, options: { includeLoadedPool?: boolean } = {}): SearchResults & { isDebouncing: boolean } {
  const includeLoadedPool = options.includeLoadedPool ?? false;
  const trimmed = raw.trim();
  const term = useDebouncedSearchTerm(trimmed);
  const enabled = term.length >= MIN_SEARCH_LENGTH;
  const terms = useMemo(() => queryTerms(term), [term]);

  const nostrAudioQuery = useNostrAudioSearch(term);
  const wavlakeQuery = useWavlakeSearch(term);
  const podcastIndexQuery = usePodcastIndexSearch(term);
  const podcastEpisodesQuery = usePodcastIndexEpisodeSearch(term);
  const librivoxTitleQuery = useLibriVoxCatalog(term, 'title', enabled);
  const librivoxAuthorQuery = useLibriVoxCatalog(term, 'author', enabled);
  const gutenbergTitleQuery = useGutenbergAudiobookCatalog(term, 'title', enabled);
  const gutenbergAuthorQuery = useGutenbergAudiobookCatalog(term, 'author', enabled);
  const directoryQuery = useOstrifyDirectory(enabled);
  const radioQuery = useRadioSearch(term);
  const tracksQuery = useTracks({ limit: 200, enabled: includeLoadedPool });
  const loadedEpisodesQuery = usePodcastEpisodes(80, 10, includeLoadedPool);

  const audio = useMemo(() => {
    if (!enabled) return [] as Track[];
    // Relay results are the primary source. Loaded tracks only fill gaps: they must match
    // the term, and they are dropped when a relay already returned the same audio file.
    const relayTracks = nostrAudioQuery.data ?? [];
    const relayUrls = new Set(relayTracks.map(track => track.url));
    const loaded = [...(tracksQuery.data ?? []), ...(loadedEpisodesQuery.data ?? [])].filter(track => !relayUrls.has(track.url));
    // Dedupe by audio URL, not track id: one file can appear under several event ids.
    const byUrl = new Map<string, Track>();
    for (const track of [...relayTracks, ...loaded]) if (!byUrl.has(track.url)) byUrl.set(track.url, track);
    return rankSearchItems([...byUrl.values()], terms, trackFields);
  }, [enabled, terms, nostrAudioQuery.data, tracksQuery.data, loadedEpisodesQuery.data]);

  const wavlakeItems = useMemo(() => wavlakeQuery.data ?? [], [wavlakeQuery.data]);
  const wavlakeTracks = useMemo(() => {
    const map = new Map<string, Track>();
    for (const item of wavlakeItems) if (item.type === 'track' && item.track) map.set(item.track.id, item.track);
    for (const track of audio) if (track.source === 'wavlake') map.set(track.id, track);
    return rankSearchItems([...map.values()], terms, trackFields);
  }, [wavlakeItems, audio, terms]);

  const podcastEpisodes = useMemo(() =>
    rankSearchItems(podcastEpisodesQuery.data ?? [], terms, trackFields),
    [podcastEpisodesQuery.data, terms]);

  const podcastShows = useMemo(() =>
    rankSearchItems(podcastIndexQuery.data ?? [], terms, show => ({ title: show.title, subtitle: show.publisher, detail: show.description })),
    [podcastIndexQuery.data, terms]);

  const books = useMemo(() => {
    const librivox = [...(librivoxTitleQuery.data?.pages.flatMap(page => page.books) ?? []), ...(librivoxAuthorQuery.data?.pages.flatMap(page => page.books) ?? [])];
    const gutenberg = [...(gutenbergTitleQuery.data?.pages.flatMap(page => page.books) ?? []), ...(gutenbergAuthorQuery.data?.pages.flatMap(page => page.books) ?? [])];
    const unique = new Map<string, SearchBook>();
    for (const book of [...librivox, ...gutenberg]) if (!unique.has(book.id)) unique.set(book.id, book);
    return rankSearchItems([...unique.values()], terms, book => ({ title: book.title, subtitle: book.author }));
  }, [terms, librivoxTitleQuery.data, librivoxAuthorQuery.data, gutenbergTitleQuery.data, gutenbergAuthorQuery.data]);

  const people = useMemo(() =>
    rankSearchItems(directoryQuery.data ?? [], terms, person => ({ title: person.name })),
    [directoryQuery.data, terms]);

  const radio = useMemo(() => radioQuery.data ?? [], [radioQuery.data]);

  const sources: SearchSourceStatus[] = [
    sourceStatus('nostr-audio', 'Nostr audio', [nostrAudioQuery]),
    sourceStatus('wavlake', 'Wavlake', [wavlakeQuery]),
    sourceStatus('podcast-index-shows', 'Podcast Index shows', [podcastIndexQuery]),
    sourceStatus('podcast-index-episodes', 'Podcast Index episodes', [podcastEpisodesQuery]),
    sourceStatus('librivox', 'LibriVox', [librivoxTitleQuery, librivoxAuthorQuery]),
    sourceStatus('gutenberg', 'Gutenberg audiobooks', [gutenbergTitleQuery, gutenbergAuthorQuery]),
    sourceStatus('directory', 'Ostrify directory', [directoryQuery]),
    sourceStatus('radio', 'Live radio', [radioQuery]),
  ];

  const isSearching = enabled && sources.some(source => source.isLoading && !hasData(source.id, { audio, wavlakeItems, podcastShows, podcastEpisodes, books, people, radio }));

  return {
    term,
    isDebouncing: term !== trimmed,
    audio,
    wavlakeTracks,
    wavlakeItems,
    podcastShows,
    podcastEpisodes,
    books,
    people,
    radio,
    sources,
    isSearching,
    directoryHasReadRelays: directoryQuery.hasReadRelays,
  };
}

type Loadable = { isLoading: boolean; isError: boolean; error: Error | null; refetch: () => unknown };

function sourceStatus(id: string, label: string, queries: (Loadable | undefined)[]): SearchSourceStatus {
  const active = queries.filter((query): query is Loadable => !!query);
  const failed = active.find(query => query.isError);
  return {
    id,
    label,
    isLoading: active.some(query => query.isLoading),
    isError: !!failed,
    error: failed?.error ?? null,
    // Retries only this source's queries, so one flaky catalog doesn't re-run the whole search.
    retry: () => { for (const query of active) if (query.isError) void query.refetch(); },
  };
}

function hasData(id: string, data: {
  audio: Track[]; wavlakeItems: CatalogItem[]; podcastShows: PodcastShow[]; podcastEpisodes: Track[];
  books: SearchBook[]; people: DirectoryPerson[]; radio: RadioStation[];
}): boolean {
  switch (id) {
    case 'nostr-audio': return data.audio.length > 0;
    case 'wavlake': return data.wavlakeItems.length > 0;
    case 'podcast-index-shows': return data.podcastShows.length > 0;
    case 'podcast-index-episodes': return data.podcastEpisodes.length > 0;
    case 'librivox':
    case 'gutenberg': return data.books.length > 0;
    case 'directory': return data.people.length > 0;
    case 'radio': return data.radio.length > 0;
    default: return false;
  }
}

function trackFields(track: Track): SearchableFields {
  return { title: track.title, subtitle: track.artist, detail: `${track.album ?? ''} ${track.topics.join(' ')}` };
}
