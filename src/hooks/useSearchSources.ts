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

export type SearchBook = LibriVoxBook | GutenbergAudiobook;

export interface SearchSourceStatus {
  id: string;
  label: string;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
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

const DEBOUNCE_MS = 250;
export const MIN_SEARCH_LENGTH = 2;

/** Splits a query into lowercase terms that must all appear in the haystack. */
export function termsOf(term: string): string[] {
  return term.toLocaleLowerCase().split(/\s+/).filter(Boolean);
}

export function matchesAllTerms(haystack: string, terms: string[]): boolean {
  const text = haystack.toLocaleLowerCase();
  return terms.every(part => text.includes(part));
}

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
  const terms = useMemo(() => termsOf(term), [term]);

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
    const loaded = [...(tracksQuery.data ?? []), ...(loadedEpisodesQuery.data ?? [])];
    const fallback = loaded.filter(track => !relayUrls.has(track.url) && matchesAllTerms(`${track.title} ${track.artist ?? ''} ${track.album ?? ''} ${track.topics.join(' ')}`, terms));
    // Dedupe by audio URL, not track id: one file can appear under several event ids.
    const byUrl = new Map<string, Track>();
    for (const track of [...relayTracks, ...fallback]) if (!byUrl.has(track.url)) byUrl.set(track.url, track);
    return [...byUrl.values()];
  }, [enabled, terms, nostrAudioQuery.data, tracksQuery.data, loadedEpisodesQuery.data]);

  const wavlakeItems = useMemo(() => wavlakeQuery.data ?? [], [wavlakeQuery.data]);
  const wavlakeTracks = useMemo(() => {
    const map = new Map<string, Track>();
    for (const item of wavlakeItems) if (item.type === 'track' && item.track) map.set(item.track.id, item.track);
    for (const track of audio) if (track.source === 'wavlake') map.set(track.id, track);
    return [...map.values()];
  }, [wavlakeItems, audio]);

  const podcastEpisodes = useMemo(() =>
    (podcastEpisodesQuery.data ?? []).filter(track => matchesAllTerms(`${track.title} ${track.artist ?? ''}`, terms)),
    [podcastEpisodesQuery.data, terms]);

  const podcastShows = useMemo(() =>
    (podcastIndexQuery.data ?? []).filter(show => matchesAllTerms(`${show.title} ${show.publisher ?? ''} ${show.description ?? ''}`, terms)),
    [podcastIndexQuery.data, terms]);

  const books = useMemo(() => {
    const librivox = [...(librivoxTitleQuery.data?.pages.flatMap(page => page.books) ?? []), ...(librivoxAuthorQuery.data?.pages.flatMap(page => page.books) ?? [])];
    const gutenberg = [...(gutenbergTitleQuery.data?.pages.flatMap(page => page.books) ?? []), ...(gutenbergAuthorQuery.data?.pages.flatMap(page => page.books) ?? [])];
    const unique = new Map<string, SearchBook>();
    for (const book of [...librivox, ...gutenberg]) if (!unique.has(book.id)) unique.set(book.id, book);
    return [...unique.values()].filter(book => matchesAllTerms(`${book.title} ${book.author}`, terms));
  }, [terms, librivoxTitleQuery.data, librivoxAuthorQuery.data, gutenbergTitleQuery.data, gutenbergAuthorQuery.data]);

  const people = useMemo(() =>
    (directoryQuery.data ?? []).filter(person => matchesAllTerms(person.name, terms)),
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

type Loadable = { isLoading: boolean; isError: boolean; error: Error | null };

function sourceStatus(id: string, label: string, queries: (Loadable | undefined)[]): SearchSourceStatus {
  const active = queries.filter((query): query is Loadable => !!query);
  const failed = active.find(query => query.isError);
  return {
    id,
    label,
    isLoading: active.some(query => query.isLoading),
    isError: !!failed,
    error: failed?.error ?? null,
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
