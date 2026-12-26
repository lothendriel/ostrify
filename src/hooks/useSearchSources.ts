import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Track } from '@/lib/music';
import type { RadioStation } from '@/hooks/useRadioFavorites';
import { useNostrAudioSearch, type RelaySearchReport } from '@/hooks/useNostrAudioSearch';
import { useRadioSearch } from '@/hooks/useRadioSearch';
import { useTracks } from '@/hooks/useTracks';
import { splitPodcastIndexShows, usePodcastEpisodes, usePodcastIndexEpisodeSearch, usePodcastIndexSearch, type PodcastIndexMusicShow, type PodcastShow } from '@/hooks/usePodcasts';
import { useWavlakeSearch, type CatalogItem } from '@/hooks/useWavlake';
import { useLibriVoxCatalog, type LibriVoxBook } from '@/hooks/useLibriVox';
import { useGutenbergAudiobookCatalog, type GutenbergAudiobook } from '@/hooks/useGutenbergAudiobooks';
import { useOstrifyDirectory, type DirectoryPerson } from '@/hooks/useOstrifyDirectory';
import { useLibrarySearch } from '@/hooks/useLibrarySearch';
import { useLyricsSearch } from '@/hooks/useLyricsSearch';
import { parseSearchQuery, rankSearchItems, scoreSearchItem, type ParsedSearchQuery } from '@/lib/searchMatch';
import { detectNip19, type Nip19Detection } from '@/lib/searchIdentifiers';
import {
  buildTopSearchResults, DEFAULT_SEARCH_FILTERS, matchesSearchFilters, refineSearchItems, searchFieldsForTrack,
  trackFilterTarget, type LibrarySearchResults, type LyricsSearchResults, type SearchContentType, type SearchFilterTarget,
  type SearchFilters, type TopSearchResult,
} from '@/lib/searchResults';

export type SearchBook = LibriVoxBook | GutenbergAudiobook;

export interface SearchSourceStatus {
  id: string;
  label: string;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
  /** Refetches this source's failed queries only. */
  retry: () => Promise<unknown>;
  /** Matching results this source contributed for the current term. */
  count: number;
  /** Short progress note, for example "2 of 5 relays answered". */
  detail?: string;
  /** True when some, but not all, of this source's relays failed or timed out. */
  partial: boolean;
  /** Relay URLs that failed or timed out, when known. */
  failedRelays: string[];
}

export interface SearchResults {
  /** Trimmed, debounced query every list below was fetched and filtered for. */
  term: string;
  /** The trimmed text exactly as typed. */
  raw: string;
  /** The parsed query, with phrases, exclusions, and field hints separated out. */
  parsed: ParsedSearchQuery;
  /** A Nostr identifier pasted into the search box, when there is one. */
  nip19: Nip19Detection | null;
  /** Nostr audio from relays plus, when requested, already-loaded tracks. Deduplicated by track id. */
  audio: Track[];
  wavlakeTracks: Track[];
  /** Wavlake artists and albums (tracks are in `wavlakeTracks`). */
  wavlakeItems: CatalogItem[];
  podcastShows: PodcastShow[];
  /** Portion of podcastShows that are actually Podcast Index music-category feeds. */
  podcastMusic: PodcastIndexMusicShow[];
  podcastEpisodes: Track[];
  books: SearchBook[];
  people: DirectoryPerson[];
  radio: RadioStation[];
  /** Everything in the user's own library that could match. */
  library: LibrarySearchResults;
  /** Matches inside the lyrics and transcripts of the best candidates. */
  lyrics: LyricsSearchResults;
  /** One ranked list across every source, deduplicated, filtered, and sorted. */
  topResults: TopSearchResult[];
  /** How many matches existed before the filters were applied. */
  unfilteredCount: number;
  /**
   * Matches per content type with every filter except the type tabs applied, so a tab's count
   * is what selecting it would show. `all` is the total.
   */
  typeCounts: Record<'all' | SearchContentType, number>;
  sources: SearchSourceStatus[];
  /** True while a source for the current term is loading and has nothing to show yet. */
  isSearching: boolean;
  directoryHasReadRelays: boolean;
  /** The filters and sort applied to every list above. */
  filters: SearchFilters;
}

export interface UseSearchSourcesOptions {
  /** Include already-loaded tracks and episodes so the dropdown has instant results. */
  includeLoadedPool?: boolean;
  /** Search the user's own library. Requires the player context. */
  includeLibrary?: boolean;
  /** Read the lyrics and transcripts of the best-matching tracks. */
  includeLyrics?: boolean;
  /** Filters and sort, kept in the URL by the results page. Defaults to everything, by relevance. */
  filters?: SearchFilters;
  /** Additional people (for example profiles already loaded in this browser) to rank with the directory results. */
  extraPeople?: DirectoryPerson[];
}

export { rankSearchItems };

const DEBOUNCE_MS = 250;
export const MIN_SEARCH_LENGTH = 2;
const NO_EXTRA_PEOPLE: DirectoryPerson[] = [];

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
 *
 * This is the only place that debounces: pass the raw text as typed. A pasted Nostr
 * identifier is reported separately and removed from the text sent to the sources, and a
 * pasted secret key is never sent anywhere.
 */
export function useSearchSources(raw: string, options: UseSearchSourcesOptions = {}): SearchResults & { isDebouncing: boolean } {
  const includeLoadedPool = options.includeLoadedPool ?? false;
  const includeLibrary = options.includeLibrary ?? false;
  const includeLyrics = options.includeLyrics ?? false;
  const filters = options.filters ?? DEFAULT_SEARCH_FILTERS;
  const extraPeople = options.extraPeople ?? NO_EXTRA_PEOPLE;

  const trimmed = raw.trim();
  const nip19 = useMemo(() => detectNip19(trimmed), [trimmed]);
  // A pasted identifier is opened, not searched: it is removed from the text sent to the sources,
  // whether it is valid or failed to decode. A secret key sends nothing at all.
  const identifier = nip19 && nip19.type !== 'secret' ? nip19.value : undefined;
  const searchable = nip19?.type === 'secret' ? '' : (identifier ? trimmed.replace(identifier, ' ') : trimmed).trim();
  const term = useDebouncedSearchTerm(searchable);
  const parsed = useMemo(() => parseSearchQuery(term), [term]);
  const enabled = term.length >= MIN_SEARCH_LENGTH && parsed.terms.length > 0;
  // Upstream APIs receive plain words: quotes, exclusions, and field names are handled here.
  const apiTerm = parsed.apiTerm;

  const nostrAudioQuery = useNostrAudioSearch(apiTerm, parsed);
  const wavlakeQuery = useWavlakeSearch(apiTerm);
  const podcastIndexQuery = usePodcastIndexSearch(apiTerm);
  const podcastEpisodesQuery = usePodcastIndexEpisodeSearch(apiTerm);
  const librivoxTitleQuery = useLibriVoxCatalog(apiTerm, 'title', enabled);
  const librivoxAuthorQuery = useLibriVoxCatalog(apiTerm, 'author', enabled);
  const gutenbergTitleQuery = useGutenbergAudiobookCatalog(apiTerm, 'title', enabled);
  const gutenbergAuthorQuery = useGutenbergAudiobookCatalog(apiTerm, 'author', enabled);
  const directoryQuery = useOstrifyDirectory(enabled);
  const radioQuery = useRadioSearch(apiTerm);
  const tracksQuery = useTracks({ limit: 200, enabled: includeLoadedPool });
  const loadedEpisodesQuery = usePodcastEpisodes(80, 10, includeLoadedPool);
  const library = useLibrarySearch(enabled && includeLibrary);

  const relayTracks = useMemo(() => nostrAudioQuery.data?.tracks ?? [], [nostrAudioQuery.data]);
  // Tracks that are also in the user's library are labelled, and match the `source:library` hint.
  const libraryTrackKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const track of [...library.tracks, ...library.localTracks, ...library.historyTracks]) {
      keys.add(track.id.toLowerCase());
      keys.add(track.url.toLowerCase());
    }
    return keys;
  }, [library.tracks, library.localTracks, library.historyTracks]);
  const inLibrary = useCallback((track: Track) => libraryTrackKeys.has(track.id.toLowerCase()) || libraryTrackKeys.has(track.url.toLowerCase()), [libraryTrackKeys]);

  const audio = useMemo(() => {
    if (!enabled) return [] as Track[];
    // Relay results are the primary source. Loaded tracks only fill gaps: they must match
    // the term, and they are dropped when a relay already returned the same audio file.
    const relayUrls = new Set(relayTracks.map(track => track.url));
    const loaded = [...(tracksQuery.data ?? []), ...(loadedEpisodesQuery.data ?? [])].filter(track => !relayUrls.has(track.url));
    // Dedupe by audio URL, not track id: one file can appear under several event ids.
    const byUrl = new Map<string, Track>();
    for (const track of [...relayTracks, ...loaded]) if (!byUrl.has(track.url)) byUrl.set(track.url, track);
    return rankSearchItems([...byUrl.values()], parsed, track => searchFieldsForTrack(track, inLibrary(track)));
  }, [enabled, parsed, relayTracks, tracksQuery.data, loadedEpisodesQuery.data, inLibrary]);

  const wavlakeItems = useMemo(() => wavlakeQuery.data ?? [], [wavlakeQuery.data]);
  const wavlakeTracks = useMemo(() => {
    const map = new Map<string, Track>();
    for (const item of wavlakeItems) if (item.type === 'track' && item.track) map.set(item.track.id, item.track);
    for (const track of audio) if (track.source === 'wavlake') map.set(track.id, track);
    return rankSearchItems([...map.values()], parsed, track => searchFieldsForTrack(track, inLibrary(track)));
  }, [wavlakeItems, audio, parsed, inLibrary]);

  const podcastEpisodes = useMemo(() =>
    rankSearchItems(podcastEpisodesQuery.data ?? [], parsed, track => searchFieldsForTrack(track, inLibrary(track))),
    [podcastEpisodesQuery.data, parsed, inLibrary]);

  const podcastIndexFeeds = useMemo(() => splitPodcastIndexShows(podcastIndexQuery.data ?? []), [podcastIndexQuery.data]);
  const podcastShows = useMemo(() =>
    rankSearchItems(podcastIndexFeeds.shows, parsed, show => ({ title: show.title, subtitle: show.publisher, detail: show.description })),
    [podcastIndexFeeds, parsed]);
  const podcastMusic = useMemo(() =>
    rankSearchItems(podcastIndexFeeds.music, parsed, show => ({ title: show.title, subtitle: show.publisher, detail: show.description })),
    [podcastIndexFeeds, parsed]);

  const books = useMemo(() => {
    const librivox = [...(librivoxTitleQuery.data?.pages.flatMap(page => page.books) ?? []), ...(librivoxAuthorQuery.data?.pages.flatMap(page => page.books) ?? [])];
    const gutenberg = [...(gutenbergTitleQuery.data?.pages.flatMap(page => page.books) ?? []), ...(gutenbergAuthorQuery.data?.pages.flatMap(page => page.books) ?? [])];
    const unique = new Map<string, SearchBook>();
    for (const book of [...librivox, ...gutenberg]) if (!unique.has(book.id)) unique.set(book.id, book);
    return rankSearchItems([...unique.values()], parsed, book => ({ title: book.title, subtitle: book.author }));
  }, [parsed, librivoxTitleQuery.data, librivoxAuthorQuery.data, gutenbergTitleQuery.data, gutenbergAuthorQuery.data]);

  const people = useMemo(() => {
    const directory = directoryQuery.data ?? [];
    const listed = new Set(directory.map(person => person.pubkey));
    return rankSearchItems([...directory, ...extraPeople.filter(person => !listed.has(person.pubkey))], parsed, person => ({ title: person.name }));
  }, [directoryQuery.data, extraPeople, parsed]);

  const radio = useMemo(() => radioQuery.data ?? [], [radioQuery.data]);

  // Only the best metadata matches have their lyrics or transcripts read; library tracks win ties.
  const lyricsCandidates = useMemo(() => {
    const seen = new Set<string>();
    const scored: { track: Track; score: number }[] = [];
    for (const track of [...library.localTracks, ...library.tracks, ...audio, ...wavlakeTracks, ...podcastEpisodes]) {
      const key = track.id.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const score = scoreSearchItem(searchFieldsForTrack(track), parsed);
      if (score !== null) scored.push({ track, score });
    }
    return scored.sort((a, b) => b.score - a.score).map(entry => entry.track);
  }, [library.localTracks, library.tracks, audio, wavlakeTracks, podcastEpisodes, parsed]);
  const lyrics = useLyricsSearch(parsed, lyricsCandidates, enabled && includeLyrics);

  // Every match from every source, merged so one item found in several places appears once.
  const allResults = useMemo(() => (enabled
    ? buildTopSearchResults({
      query: parsed, tracks: audio, wavlakeTracks, podcastEpisodes, wavlakeItems, podcastMusic, podcastShows, books, people, radio, library, lyrics,
    })
    : []), [enabled, parsed, audio, wavlakeTracks, podcastEpisodes, wavlakeItems, podcastMusic, podcastShows, books, people, radio, library, lyrics]);
  // Tab counts ignore only the type filter, so they show what each tab would display.
  const typeCounts = useMemo(() => {
    const counts: Record<'all' | SearchContentType, number> = { all: 0, music: 0, podcasts: 0, audiobooks: 0, radio: 0, people: 0 };
    const withoutType = { ...filters, types: [] };
    for (const result of allResults) {
      if (!matchesSearchFilters(result, withoutType)) continue;
      counts.all += 1;
      counts[result.contentType] = (counts[result.contentType] ?? 0) + 1;
    }
    return counts;
  }, [allResults, filters]);
  const unfilteredCount = allResults.length;

  const followedWavlakeArtists = useMemo(() =>
    new Set(library.followedArtists.flatMap(artist => artist.artistId ? [`wavlake:${artist.artistId.toLowerCase()}`] : [])),
    [library.followedArtists]);
  const trackTarget = useCallback((track: Track): SearchFilterTarget => trackFilterTarget(track, inLibrary(track)), [inLibrary]);

  const refined = useMemo(() => {
    if (!enabled) return { audio: [], wavlakeTracks: [], wavlakeItems: [], podcastShows: [], podcastMusic: [], podcastEpisodes: [], books: [], people: [], radio: [], topResults: [] };
    return {
      audio: refineSearchItems(audio, filters, trackTarget),
      wavlakeTracks: refineSearchItems(wavlakeTracks, filters, trackTarget),
      wavlakeItems: refineSearchItems(wavlakeItems.filter(item => item.type !== 'track'), filters, item => ({
        title: item.title, contentType: 'music', kind: item.type,
        sourceIds: item.type === 'artist' && followedWavlakeArtists.has(`wavlake:${item.id.toLowerCase()}`) ? ['wavlake', 'library'] : ['wavlake'],
      })),
      podcastShows: refineSearchItems(podcastShows, filters, show => ({ title: show.title, contentType: 'podcasts', kind: 'show', sourceIds: [show.source === 'podcast-index' ? 'podcast-index' : 'nostr'] })),
      podcastMusic: refineSearchItems(podcastMusic, filters, show => ({ title: show.title, contentType: 'music', kind: 'artist', sourceIds: ['podcast-index'] })),
      podcastEpisodes: refineSearchItems(podcastEpisodes, filters, trackTarget),
      books: refineSearchItems(books, filters, book => ({ title: book.title, contentType: 'audiobooks', kind: 'audiobook', sourceIds: [book.source === 'gutenberg' ? 'gutenberg' : 'librivox'] })),
      people: refineSearchItems(people, filters, person => ({ title: person.name, contentType: 'people', kind: 'person', sourceIds: ['nostr'] })),
      radio: refineSearchItems(radio, filters, station => ({ title: station.name, contentType: 'radio', kind: 'radio', sourceIds: ['radio-browser'] })),
      topResults: refineSearchItems(allResults, filters, result => result),
    };
  }, [enabled, audio, wavlakeTracks, wavlakeItems, podcastShows, podcastMusic, podcastEpisodes, books, people, radio, allResults, filters, trackTarget, followedWavlakeArtists]);

  // Source counts come from the merged list, so they agree with what the page displays. An item
  // found through several sources counts for each of them.
  const shown = refined.topResults;
  const fromSource = (source: TopSearchResult['sourceId'], kinds?: TopSearchResult['kind'][]): number =>
    shown.filter(result => result.sourceIds.includes(source) && (!kinds || kinds.includes(result.kind))).length;
  const counts: Record<string, number> = {
    'nostr-audio': fromSource('nostr'),
    wavlake: fromSource('wavlake'),
    'podcast-index-shows': fromSource('podcast-index', ['show', 'artist']),
    'podcast-index-episodes': fromSource('podcast-index', ['track', 'lyrics']),
    librivox: fromSource('librivox'),
    gutenberg: fromSource('gutenberg'),
    directory: refined.people.length,
    radio: shown.filter(result => result.kind === 'radio').length,
    library: shown.filter(result => result.libraryLabel).length,
    lyrics: shown.filter(result => result.kind === 'lyrics').length,
  };

  const sources: SearchSourceStatus[] = useMemo(() => {
    const report: RelaySearchReport | undefined = nostrAudioQuery.data?.relays;
    const failures = report?.failed ?? [];
    const nostrDetail: string[] = [];
    if (report && report.answered < report.total) nostrDetail.push(`${report.answered} of ${report.total} relays answered`);
    if (nostrAudioQuery.data?.fallbackUsed) nostrDetail.push('topped up by tag search');
    return [
      {
        ...sourceStatus('nostr-audio', 'Nostr audio', [nostrAudioQuery]), count: counts['nostr-audio'],
        detail: nostrDetail.join(', ') || undefined,
        partial: failures.length > 0 && failures.length < (report?.total ?? 0),
        failedRelays: failures.map(failure => failure.url),
      },
      { ...sourceStatus('wavlake', 'Wavlake', [wavlakeQuery]), count: counts.wavlake },
      { ...sourceStatus('podcast-index-shows', 'Podcast Index shows', [podcastIndexQuery]), count: counts['podcast-index-shows'] },
      { ...sourceStatus('podcast-index-episodes', 'Podcast Index episodes', [podcastEpisodesQuery]), count: counts['podcast-index-episodes'] },
      { ...sourceStatus('librivox', 'LibriVox', [librivoxTitleQuery, librivoxAuthorQuery]), count: counts.librivox },
      { ...sourceStatus('gutenberg', 'Gutenberg audiobooks', [gutenbergTitleQuery, gutenbergAuthorQuery]), count: counts.gutenberg },
      { ...sourceStatus('directory', 'Ostrify directory', [directoryQuery]), count: counts.directory },
      { ...sourceStatus('radio', 'Live radio', [radioQuery]), count: counts.radio },
      ...(includeLibrary ? [{
        id: 'library', label: 'Your library', isLoading: library.status.isLoading, isError: library.status.isError, error: library.status.error,
        retry: library.status.retry, count: counts.library, partial: false, failedRelays: [],
      }] : []),
      ...(includeLyrics ? [{
        id: 'lyrics', label: 'Lyrics & transcripts', isLoading: lyrics.isLoading, isError: lyrics.isError, error: null,
        retry: async () => { await lyrics.retry?.(); }, count: counts.lyrics, partial: false, failedRelays: [],
      }] : []),
    ];
    // `counts` is derived from `refined`, which is already a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nostrAudioQuery, wavlakeQuery, podcastIndexQuery, podcastEpisodesQuery, librivoxTitleQuery, librivoxAuthorQuery, gutenbergTitleQuery, gutenbergAuthorQuery, directoryQuery, radioQuery, refined, library.status, lyrics, includeLibrary, includeLyrics]);

  const isSearching = enabled && sources.some(source => source.isLoading && counts[source.id] === 0);

  return useMemo(() => ({
    term,
    raw: trimmed,
    parsed,
    nip19,
    isDebouncing: term !== searchable,
    audio: refined.audio,
    wavlakeTracks: refined.wavlakeTracks,
    wavlakeItems: refined.wavlakeItems,
    podcastShows: refined.podcastShows,
    podcastMusic: refined.podcastMusic,
    podcastEpisodes: refined.podcastEpisodes,
    books: refined.books,
    people: refined.people,
    radio: refined.radio,
    library,
    lyrics,
    topResults: refined.topResults,
    unfilteredCount,
    typeCounts,
    sources,
    isSearching,
    directoryHasReadRelays: directoryQuery.hasReadRelays,
    filters,
  }), [term, trimmed, parsed, nip19, searchable, refined, library, lyrics, unfilteredCount, typeCounts, sources, isSearching, directoryQuery.hasReadRelays, filters]);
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
    retry: () => Promise.all(active.filter(query => query.isError).map(query => query.refetch())),
    count: 0,
    partial: false,
    failedRelays: [],
  };
}
