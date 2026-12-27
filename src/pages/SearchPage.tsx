import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useSeoMeta } from '@unhead/react';
import {
  ArrowUpRight, AudioLines, Bitcoin, BookOpen, ExternalLink, Guitar, Headphones, Heart, History, Leaf, MapPin, Mic, Music2,
  Pause, Piano, Play, Radio, SearchX, ShieldAlert, SlidersHorizontal, Sparkles, TriangleAlert, UserRound, Waves, X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Track } from '@/lib/music';
import { CATEGORIES } from '@/lib/categories';
import { highlightSearchTerms } from '@/lib/searchMatch';
import {
  hasActiveSearchFilters, parseSearchFilters, playSearchResult, writeSearchFilters, type SearchFilters, type SearchSourceId, type TopSearchResult,
} from '@/lib/searchResults';
import { radioStationTrack } from '@/lib/radio';
import { sanitizeUrl } from '@/lib/sanitize';
import { RESULTS_PER_PAGE } from '@/lib/pagination';
import { useSearchSources, type SearchSourceStatus } from '@/hooks/useSearchSources';
import { useRadioFavorites, type RadioStation } from '@/hooks/useRadioFavorites';
import { usePlayer } from '@/hooks/usePlayer';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useRecentSearches } from '@/hooks/useRecentSearches';
import { TrackArtwork } from '@/components/music/TrackArtwork';
import { TrackList } from '@/components/music/TrackList';
import { PageStatusBadge, type PageStatusIssue } from '@/components/music/PageStatusBadge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ResultsPager } from '@/components/search/ResultsPager';
import { SearchFilterBar } from '@/components/search/SearchFilterBar';
import { SearchSourceChips } from '@/components/search/SearchSourceChips';
import { HighlightText } from '@/components/search/HighlightText';
import { SearchResultBadges, TopResultRow } from '@/components/search/TopResultRow';
import { usePagedList } from '@/components/search/usePagedList';

/** How many results the overview shows before the per-source sections start. */
const TOP_RESULTS_COUNT = 6;
/** Sources that depend on the network, as opposed to the user's own library. */
const REMOTE_SOURCE_IDS = new Set(['nostr-audio', 'wavlake', 'podcast-index-shows', 'podcast-index-episodes', 'librivox', 'gutenberg', 'directory', 'radio']);
/** Sources whose tracks get their own section. */
const CATALOG_SOURCES: SearchSourceId[] = ['nostr', 'wavlake', 'podcast-index'];

const BROWSE_STYLES: Record<string, { icon: LucideIcon; caption: string; color: string; position: string }> = {
  audiobooks: { icon: BookOpen, caption: 'Stories & voices', color: '#643934', position: '15% 65%' },
  podcasts: { icon: Mic, caption: 'Conversations & ideas', color: '#334a78', position: '70% 30%' },
  rock: { icon: Guitar, caption: 'Loud & electric', color: '#742c46', position: '30% 75%' },
  electronic: { icon: AudioLines, caption: 'Beats & frequencies', color: '#27566b', position: '75% 50%' },
  hiphop: { icon: Headphones, caption: 'Rhymes & rhythm', color: '#594078', position: '25% 35%' },
  jazz: { icon: Radio, caption: 'Soulful sounds', color: '#36557a', position: '45% 60%' },
  classical: { icon: Piano, caption: 'Timeless compositions', color: '#514078', position: '65% 20%' },
  folk: { icon: Leaf, caption: 'Roots & stories', color: '#485f45', position: '10% 50%' },
  pop: { icon: Sparkles, caption: 'Catch the melody', color: '#793653', position: '80% 75%' },
  ambient: { icon: Waves, caption: 'Slow down & drift', color: '#365e5c', position: '55% 45%' },
  bitcoin: { icon: Bitcoin, caption: 'Open culture', color: '#535c2a', position: '90% 50%' },
  general: { icon: Music2, caption: 'More to explore', color: '#42466d', position: '40% 80%' },
};

/** First searches that show off the search operators, for when there are no recent searches. */
const SUGGESTED_SEARCHES = [
  { label: 'A genre', query: 'ambient' },
  { label: 'An artist', query: 'artist:radiohead' },
  { label: 'An exact phrase', query: '"dark matter"' },
  { label: 'Without remixes', query: 'lofi -remix' },
  { label: 'From one source', query: 'source:wavlake piano' },
];

function BrowseTile({ id, label, to, artwork }: { id: string; label: string; to: string; artwork?: string }) {
  const { icon: Icon, caption, color, position } = BROWSE_STYLES[id] ?? BROWSE_STYLES.general;
  return <Link to={to} aria-label={label} className="group relative flex min-h-36 min-w-0 flex-col justify-between overflow-hidden rounded-2xl border border-white/15 p-4 text-white shadow-sm transition-shadow hover:shadow-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-40 sm:p-5" style={{ backgroundColor: color }}>
    <span aria-hidden="true" className="absolute inset-0 bg-cover opacity-60 transition-transform duration-500 motion-safe:group-hover:scale-105 motion-reduce:transition-none" style={{ backgroundImage: `url('${artwork ?? '/browse-texture.webp'}')`, backgroundPosition: artwork ? 'center' : position }} />
    <span aria-hidden="true" className="absolute inset-0 bg-gradient-to-r from-black/70 via-black/40 to-black/30" />
    <span aria-hidden="true" className="absolute -right-3 -top-3 flex size-24 items-center justify-center rounded-full border border-white/20 bg-white/10 text-white/80 sm:size-28"><Icon className="size-11 sm:size-12" strokeWidth={1.25} /></span>
    <span className="relative text-[10px] font-semibold uppercase tracking-[0.14em] text-white">{caption}</span>
    <span className="relative flex items-end justify-between gap-2"><span className="max-w-[85%] text-lg font-bold leading-tight sm:text-xl">{label}</span><ArrowUpRight aria-hidden="true" className="size-4 shrink-0 text-white/90 transition-transform motion-safe:group-hover:-translate-y-0.5 motion-safe:group-hover:translate-x-0.5" /></span>
  </Link>;
}

const CARD_ICONS: Record<TopSearchResult['kind'], LucideIcon> = {
  track: Music2, lyrics: Mic, artist: UserRound, album: Music2, show: Mic, playlist: Music2, audiobook: BookOpen, person: UserRound, radio: Radio,
};

/** A card for a result that opens a page (artist, album, show, book, playlist, person). */
function TopResultCard({ result, terms }: { result: TopSearchResult; terms: string[] }) {
  const safeImage = sanitizeUrl(result.image);
  const Icon = CARD_ICONS[result.kind];
  const className = 'flex min-w-0 items-center gap-3 rounded-xl p-3 transition-colors hover:bg-accent/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';
  const body = <>
    <div className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-secondary">{safeImage ? <img src={safeImage} alt="" loading="lazy" decoding="async" className="size-full object-cover" /> : <Icon className="size-5 text-muted-foreground" aria-hidden="true" />}</div>
    <span className="min-w-0 flex-1">
      <span className="block truncate font-semibold"><HighlightText text={result.title} terms={terms} /></span>
      <span className="block truncate text-sm text-muted-foreground"><HighlightText text={result.subtitle} terms={terms} /></span>
      <SearchResultBadges result={result} className="mt-1" />
    </span>
  </>;
  return result.href
    ? <Link to={result.href} className={className}>{body}<ExternalLink className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /></Link>
    : <div className={className}>{body}</div>;
}

function SectionLoading() {
  return <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{Array.from({ length: 3 }, (_, index) => <Skeleton key={index} className="h-20 rounded-xl" />)}</div>;
}

interface Pager {
  page: number;
  pageCount: number;
  setPage: (page: number) => void;
  total: number;
}

/** A results section with a heading, a count, and Previous / Next pager. */
function PagedSection({ id, title, count, pager, label, note, children }: {
  id: string;
  title: string;
  count: number;
  pager: Pager;
  label: string;
  note?: React.ReactNode;
  children: React.ReactNode;
}) {
  return <section className="space-y-3" aria-labelledby={id}>
    <h2 id={id} className="text-xl font-bold">{title} <span className="text-sm font-normal text-muted-foreground">{count}</span></h2>
    <ResultsPager page={pager.page} pageCount={pager.pageCount} totalItems={pager.total} label={label} position="top" onPageChange={pager.setPage} />
    {children}
    {note}
    <ResultsPager page={pager.page} pageCount={pager.pageCount} totalItems={pager.total} label={label} position="bottom" onPageChange={pager.setPage} />
  </section>;
}

function RadioStationResult({ station, terms }: { station: RadioStation; terms: string[] }) {
  const player = usePlayer();
  const { favorites, toggleFavorite } = useRadioFavorites();
  const track = radioStationTrack(station);
  const active = player.current?.id === track.id;
  const playing = active && player.isPlaying;
  const favorite = favorites.some(item => item.id === station.id);
  const unavailable = !station.url;
  return <article className="flex min-w-0 items-center gap-2 rounded-xl border bg-card/60 p-3 transition-colors hover:bg-card">
    <TrackArtwork track={track} className="size-12 shrink-0" />
    <div className="min-w-0 flex-1">
      <h3 className="truncate font-semibold" title={station.name}><HighlightText text={station.name} terms={terms} /></h3>
      <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground"><MapPin className="size-3 shrink-0" aria-hidden="true" /><span className="truncate">{station.location || 'Live radio'}</span></p>
      {active && player.playbackError && <p role="status" className="mt-1 text-xs text-destructive">{player.playbackError}</p>}
    </div>
    <Button size="icon" variant="ghost" className={`size-9 shrink-0 rounded-full ${favorite ? 'text-primary' : 'text-muted-foreground'}`} onClick={() => toggleFavorite(station)} aria-label={`${favorite ? 'Remove' : 'Add'} ${station.name} ${favorite ? 'from' : 'to'} favorites`} aria-pressed={favorite} title={favorite ? 'Remove from favorites' : 'Add to favorites'}><Heart className={`size-4 ${favorite ? 'fill-current' : ''}`} aria-hidden="true" /></Button>
    <Button size="icon" variant={playing ? 'default' : 'secondary'} className="size-9 shrink-0 rounded-full" disabled={unavailable} onClick={() => active ? player.togglePlay() : player.playStation(track)} aria-label={`${playing ? 'Pause' : 'Play'} ${station.name}`} title={unavailable ? 'This stream is not supported' : `Tune in to ${station.name}`}>{playing ? <Pause className="size-4 fill-current" aria-hidden="true" /> : <Play className="size-4 fill-current" aria-hidden="true" />}</Button>
  </article>;
}

/** An inline notice for a pasted Nostr identifier or secret key. */
function Nip19Notice({ variant, prefix, label, href, value }: { variant: 'link' | 'secret' | 'invalid'; prefix?: string; label?: string; href?: string; value?: string }) {
  if (variant === 'link' && href) {
    return <div role="status" className="flex flex-wrap items-center gap-3 rounded-xl border border-primary/30 bg-primary/5 p-4">
      <ArrowUpRight className="size-5 shrink-0 text-primary" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-sm">This is a Nostr {label}. It opens its own page rather than being searched.</p>
        {value && <p className="truncate font-mono text-xs text-muted-foreground">{value}</p>}
      </div>
      <Link to={href} className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">Open {label}</Link>
    </div>;
  }
  if (variant === 'secret') {
    return <p role="alert" className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-700 dark:text-amber-300"><ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" /><span>That looks like a Nostr <strong className="font-semibold">secret key</strong>. It was not searched, stored, or sent anywhere. Ostrify never needs your secret key to search.</span></p>;
  }
  return <p role="status" className="flex items-start gap-2 rounded-xl border border-border bg-muted/40 p-4 text-sm text-muted-foreground"><TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-300" aria-hidden="true" /><span>That {prefix}… identifier isn’t valid, so it was ignored. The rest of your search is shown below.</span></p>;
}

const SearchPage = () => {
  useSeoMeta({ title: 'Search — Ostrify' });
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const player = usePlayer();
  const { user } = useCurrentUser();
  const { searches: recentSearches, remember, remove, clear } = useRecentSearches(user?.pubkey);
  const [retryingSource, setRetryingSource] = useState<string>();
  const rawQuery = searchParams.get('q') ?? '';
  const query = rawQuery.trim();
  // Filters and sort live in the URL, so a filtered view can be shared and survives a refresh.
  const filters = useMemo(() => parseSearchFilters(searchParams), [searchParams]);
  const setFilters = useCallback((next: SearchFilters) => {
    setSearchParams(writeSearchFilters(searchParams, next), { replace: true });
  }, [searchParams, setSearchParams]);

  // The same hook as the top-bar dropdown, so both surfaces return the same matches.
  const results = useSearchSources(query, { includeLoadedPool: true, includeLibrary: true, includeLyrics: true, filters });
  const highlightTerms = useMemo(() => highlightSearchTerms(results.term), [results.term]);

  // Opening the page for a query counts as running that search, so direct links are remembered
  // too. Only the query the page was opened with is stored: typing in the top-bar search box
  // navigates to this page for every keystroke, and those partial words are not searches.
  const [arrival] = useState(() => ({ term: results.term, secret: results.nip19?.type === 'secret' }));
  useEffect(() => {
    if (!arrival.secret && arrival.term) remember(arrival.term);
    // Runs once per visit, on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openResult = useCallback((result: TopSearchResult) => {
    if (result.href && (result.kind === 'lyrics' || !result.playable)) navigate(result.href);
    else playSearchResult(player, result);
  }, [navigate, player]);
  const retrySource = useCallback(async (source: SearchSourceStatus) => {
    setRetryingSource(source.id);
    try {
      await source.retry();
    } finally {
      setRetryingSource(undefined);
    }
  }, []);

  // Every match is shown once: the overview takes the best few, the sections below hold the rest.
  const shownIds = useMemo(() => new Set(results.topResults.slice(0, TOP_RESULTS_COUNT).map(result => result.id)), [results.topResults]);
  const groups = useMemo(() => {
    const rest = results.topResults.slice(TOP_RESULTS_COUNT);
    const library = rest.filter(result => result.libraryLabel && result.kind !== 'lyrics');
    const owned = new Set(library.map(result => result.id));
    const tracks = (source: SearchSourceId) => rest.filter(result => result.kind === 'track' && !owned.has(result.id) && result.sourceIds.includes(source));
    const tracksOf = (items: TopSearchResult[]): Track[] => items.flatMap(result => (result.track ? [result.track] : []));
    const cards = (kinds: TopSearchResult['kind'][], source?: SearchSourceId) => rest.filter(result => kinds.includes(result.kind) && !owned.has(result.id) && (!source || result.sourceIds.includes(source)));
    return {
      library,
      lyrics: rest.filter(result => result.kind === 'lyrics'),
      radio: results.radio.filter(station => !shownIds.has(`radio:${station.id.toLowerCase()}`)),
      nostrTracks: tracksOf(tracks('nostr')),
      wavlakeTracks: tracksOf(tracks('wavlake')),
      episodeTracks: tracksOf(tracks('podcast-index')),
      otherTracks: tracksOf(rest.filter(result => result.kind === 'track' && !owned.has(result.id) && !result.sourceIds.some(source => CATALOG_SOURCES.includes(source)))),
      wavlakeCards: cards(['artist', 'album'], 'wavlake'),
      podcastMusicCards: cards(['artist'], 'podcast-index'),
      nostrArtistCards: cards(['artist', 'album']).filter(result => !result.sourceIds.includes('wavlake') && !result.sourceIds.includes('podcast-index')),
      showCards: cards(['show']),
      bookCards: cards(['audiobook']),
      peopleCards: cards(['person']),
    };
  }, [results.topResults, results.radio, shownIds]);

  // Each pager resets when the query, debounce, or filters change.
  const pageKey = `${results.term}|${JSON.stringify(filters)}`;
  const topPager = usePagedList(results.topResults.slice(0, TOP_RESULTS_COUNT), `${pageKey}|top`, TOP_RESULTS_COUNT);
  const lyricPager = usePagedList(groups.lyrics, `${pageKey}|lyrics`);
  const libraryPager = usePagedList(groups.library, `${pageKey}|library`);
  const radioPager = usePagedList(groups.radio, `${pageKey}|radio`);
  const nostrPager = usePagedList(groups.nostrTracks, `${pageKey}|nostr`);
  const wavlakePager = usePagedList(groups.wavlakeTracks, `${pageKey}|wavlake`);
  const episodePager = usePagedList(groups.episodeTracks, `${pageKey}|episodes`);
  const otherPager = usePagedList(groups.otherTracks, `${pageKey}|other`);
  const wavlakeCardPager = usePagedList(groups.wavlakeCards, `${pageKey}|wavlake-cards`);
  const podcastMusicPager = usePagedList(groups.podcastMusicCards, `${pageKey}|podcast-music`);
  const nostrArtistPager = usePagedList(groups.nostrArtistCards, `${pageKey}|nostr-artists`);
  const showPager = usePagedList(groups.showCards, `${pageKey}|shows`);
  const bookPager = usePagedList(groups.bookCards, `${pageKey}|books`);
  const peoplePager = usePagedList(groups.peopleCards, `${pageKey}|people`);

  const hasResults = results.topResults.length > 0;
  const loading = results.isDebouncing || results.isSearching;
  // A query made only of operators (`artist:` alone, a lone `-word`) has nothing to look for.
  const nothingToSearch = !loading && results.parsed.terms.length === 0;
  const remoteSources = results.sources.filter(source => REMOTE_SOURCE_IDS.has(source.id));
  const failedSources = results.sources.filter(source => source.isError);
  const partialSources = results.sources.filter(source => source.partial && !source.isError);
  // Nothing came back because every network source failed: report an outage, not an empty result.
  const allFailed = !hasResults && !loading && !nothingToSearch && remoteSources.length > 0 && remoteSources.every(source => source.isError);
  const filtersTooNarrow = !hasResults && !loading && !allFailed && !nothingToSearch && hasActiveSearchFilters(filters);
  const pageIssues: PageStatusIssue[] = [
    ...failedSources.map(source => ({ label: `${source.label} is unavailable right now` })),
    // A source that answered through only some relays is a partial result, not a failure.
    ...partialSources.map(source => ({ label: `${source.label}: some relays didn’t respond`, relays: source.failedRelays })),
  ];
  const retryFailed = () => Promise.all(failedSources.map(source => source.retry()));
  const clearFilters = () => setFilters({ ...filters, types: [], sources: [], kind: 'all', duration: 'any', dateFrom: undefined, dateTo: undefined });

  const browse = query.length < 2 || arrival.secret;
  if (browse) {
    return <div className="space-y-8 p-4 sm:p-6">
      <section className="space-y-5" aria-labelledby="browse-heading">
        <div><p className="text-xs font-semibold uppercase tracking-[0.16em] text-brand-violet">Find your frequency</p><h1 id="browse-heading" className="mt-2 text-2xl font-bold tracking-tight sm:text-3xl">Browse all</h1><p className="mt-1 text-sm text-muted-foreground">Search for songs, podcasts, audiobooks, artists and people, or explore a category.</p></div>
        {arrival.secret && <Nip19Notice variant="secret" />}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          <BrowseTile id="audiobooks" label="Audiobooks" to="/audiobooks" artwork="/genres/audiobooks.webp" />
          <BrowseTile id="podcasts" label="Podcasts" to="/podcasts" artwork="/genres/podcasts.webp" />
          {CATEGORIES.map(category => <BrowseTile key={category.id} id={category.id} label={category.label} to={`/category/${category.id}`} artwork={category.artwork} />)}
        </div>
      </section>
      <section className="space-y-3 rounded-2xl border border-border/60 bg-card/40 p-4 sm:p-5" aria-labelledby="recent-searches-heading" data-testid="recent-searches">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="recent-searches-heading" className="flex items-center gap-2 text-lg font-bold"><History className="size-4 text-primary" aria-hidden="true" />{recentSearches.length ? 'Recent searches' : 'Try a search'}</h2>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">Stored only in this browser</span>
            {recentSearches.length > 0 && <Button type="button" variant="ghost" size="sm" onClick={clear}>Clear</Button>}
          </div>
        </div>
        {recentSearches.length
          ? <ul className="flex flex-wrap gap-2">{recentSearches.map(search => <li key={search.query} className="flex items-center gap-1 rounded-full border border-border bg-background py-1 pl-3 pr-1.5 text-sm">
            <Link to={`/search?q=${encodeURIComponent(search.query)}`} className="max-w-64 truncate font-medium hover:underline focus-visible:outline-2 focus-visible:outline-primary">{search.query}</Link>
            <button type="button" onClick={() => remove(search.query)} aria-label={`Remove “${search.query}” from recent searches`} className="rounded-full p-1 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"><X className="size-3.5" aria-hidden="true" /></button>
          </li>)}</ul>
          : <>
            <ul className="flex flex-wrap gap-2">{SUGGESTED_SEARCHES.map(suggestion => <li key={suggestion.query}><Link to={`/search?q=${encodeURIComponent(suggestion.query)}`} className="inline-flex flex-col items-start rounded-xl border border-border bg-background px-3 py-2 text-sm transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"><span className="text-[11px] uppercase tracking-wide text-muted-foreground">{suggestion.label}</span><span className="font-medium">{suggestion.query}</span></Link></li>)}</ul>
            <p className="text-xs text-muted-foreground">Tips: put a phrase in quotes, exclude a word with <code className="font-mono">-</code>, or narrow with <code className="font-mono">artist:</code>, <code className="font-mono">album:</code>, <code className="font-mono">tag:</code>, or <code className="font-mono">source:</code>.</p>
          </>}
      </section>
    </div>;
  }

  const nip19 = results.nip19;
  // A link that is only a Nostr identifier is not a search: offer to open it instead.
  if (nip19?.type === 'link' && !results.term && !results.isDebouncing) {
    return <div className="space-y-4 p-4 sm:p-6">
      <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Nostr {nip19.label}</h1>
      <Nip19Notice variant="link" label={nip19.label} href={nip19.href} value={nip19.value} />
      <p className="text-sm text-muted-foreground">To search for the words around a pasted Nostr link, add them to the search box.</p>
    </div>;
  }
  return <div className="space-y-8 p-4 sm:p-6">
    <header className="space-y-3">
      <p className="text-sm font-semibold uppercase tracking-wider text-primary">Search Ostrify</p>
      <h1 className="text-2xl font-bold sm:text-3xl break-words">Results for “{results.term || results.raw}”</h1>
      <p className="text-sm text-muted-foreground">Searching Nostr audio, live radio, Wavlake, podcast directories, audiobook collections, and opted-in Ostrify profiles{results.library.isSignedIn ? ', plus your library, local files, and listening history' : ''}. Availability depends on each source.</p>
      {nip19?.type === 'link' && <Nip19Notice variant="link" label={nip19.label} href={nip19.href} value={nip19.value} />}
      {nip19?.type === 'invalid' && <Nip19Notice variant="invalid" prefix={nip19.prefix} />}
      <PageStatusBadge showRelaySettingsLink issues={pageIssues} onRetry={retryFailed} isRetrying={!!retryingSource} />
      <SearchSourceChips sources={results.sources} onRetry={retrySource} retrying={!!retryingSource} />
      <SearchFilterBar filters={filters} onChange={setFilters} counts={results.typeCounts} />
      <p role="status" className="text-xs text-muted-foreground">{loading ? 'Searching more sources…' : `${results.topResults.length} ${results.topResults.length === 1 ? 'result' : 'results'}`}</p>
    </header>

    <div id="search-results" role="tabpanel" aria-labelledby={`search-tab-${filters.types[0] ?? 'all'}`} className="space-y-8">
      {loading && !hasResults && <div className="space-y-3" aria-label="Searching sources" aria-busy="true"><Skeleton className="h-5 w-40" /><SectionLoading /><SectionLoading /><SectionLoading /></div>}

      {!loading && !hasResults && (allFailed
        ? <div role="status" className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-8 text-center text-muted-foreground">
          <SearchX className="size-6" aria-hidden="true" />
          <p className="font-medium text-foreground">Search couldn’t reach any source right now.</p>
          <p className="max-w-md text-sm">Check your connection and read relays, then try again.</p>
          <div className="flex flex-wrap justify-center gap-2"><Button type="button" variant="outline" onClick={() => void retryFailed()}>Try again</Button><Link to="/settings" className="self-center text-sm font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary">Relay settings</Link></div>
        </div>
        : filtersTooNarrow
          ? <div role="status" className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-8 text-center text-muted-foreground">
            <SlidersHorizontal className="size-6" aria-hidden="true" />
            <p className="font-medium text-foreground">No results with these filters.</p>
            <p className="max-w-md text-sm">{results.unfilteredCount} {results.unfilteredCount === 1 ? 'match' : 'matches'} exist without them.</p>
            <div className="flex flex-wrap justify-center gap-2"><Button type="button" variant="outline" onClick={clearFilters}>Clear filters</Button>{filters.types.length > 0 && <Button type="button" variant="ghost" onClick={() => setFilters({ ...filters, types: [] })}>Show all results</Button>}</div>
          </div>
          : <div role="status" className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-8 text-center text-muted-foreground">
            <SearchX className="size-6" aria-hidden="true" />
            {nothingToSearch
              ? <>
                <p className="break-words font-medium text-foreground">There’s nothing to search for in “{results.raw}”.</p>
                <p className="max-w-md text-sm">Add a word or two. Quoted phrases, words after a minus, and <code className="font-mono">artist:</code> only refine a search.</p>
              </>
              : <>
                <p className="font-medium text-foreground">No matches for “{results.term}”.</p>
                <p className="max-w-md text-sm">Try fewer or different keywords, check the spelling, or remove a filter.</p>
                {hasActiveSearchFilters(filters) && <Button type="button" variant="outline" size="sm" onClick={clearFilters}>Clear filters</Button>}
              </>}
          </div>)}

      {hasResults && <>
        {topPager.total > 0 && <PagedSection id="search-top-heading" title="Top results" count={topPager.total} pager={topPager} label="Top results">
          <div className="grid gap-1 sm:grid-cols-2">{topPager.visible.map(result => (result.kind === 'lyrics' || result.playable)
            ? <TopResultRow key={result.id} result={result} terms={highlightTerms} onOpen={openResult} showSnippet className="h-full" />
            : <TopResultCard key={result.id} result={result} terms={highlightTerms} />)}</div>
        </PagedSection>}

        {groups.lyrics.length > 0 && <PagedSection id="search-lyrics-heading" title="Lyrics & transcripts" count={lyricPager.total} pager={lyricPager} label="Lyrics matches" note={<p className="text-xs text-muted-foreground">Checked the {results.lyrics.searched} most likely tracks{results.lyrics.skipped > 0 ? `; ${results.lyrics.skipped} more were not checked` : ''}{results.lyrics.unavailable > 0 ? `; ${results.lyrics.unavailable} have no lyrics or transcript available` : ''}. Open a match to jump to that line.</p>}>
          <div className="space-y-1">{lyricPager.visible.map(result => <TopResultRow key={result.id} result={result} terms={highlightTerms} onOpen={openResult} showSnippet />)}</div>
        </PagedSection>}

        {groups.library.length > 0 && <PagedSection id="search-library-heading" title="Your library" count={libraryPager.total} pager={libraryPager} label="Library matches" note={!results.library.isSignedIn ? <p className="text-xs text-muted-foreground">Sign in to search Liked Songs, playlists, saved albums, and followed artists.</p> : undefined}>
          <div className="space-y-1">{libraryPager.visible.map(result => (result.kind === 'lyrics' || result.playable)
            ? <TopResultRow key={result.id} result={result} terms={highlightTerms} onOpen={openResult} />
            : <TopResultCard key={result.id} result={result} terms={highlightTerms} />)}</div>
        </PagedSection>}

        {groups.radio.length > 0 && <PagedSection id="search-radio-heading" title="Live radio" count={radioPager.total} pager={radioPager} label="Live radio">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{radioPager.visible.map(station => <RadioStationResult key={station.id} station={station} terms={highlightTerms} />)}</div>
        </PagedSection>}

        {groups.nostrTracks.length > 0 && <PagedSection id="search-nostr-heading" title="Nostr songs & episodes" count={nostrPager.total} pager={nostrPager} label="Nostr songs and episodes">
          <TrackList tracks={nostrPager.visible} emptyMessage="No Nostr audio matches." pageSize={RESULTS_PER_PAGE} startIndex={(nostrPager.page - 1) * RESULTS_PER_PAGE} hidePagination highlightTerms={highlightTerms} />
        </PagedSection>}

        {groups.wavlakeTracks.length > 0 && <PagedSection id="search-wavlake-heading" title="Wavlake tracks" count={wavlakePager.total} pager={wavlakePager} label="Wavlake tracks">
          <TrackList tracks={wavlakePager.visible} emptyMessage="No Wavlake tracks found." pageSize={RESULTS_PER_PAGE} startIndex={(wavlakePager.page - 1) * RESULTS_PER_PAGE} hidePagination highlightTerms={highlightTerms} />
        </PagedSection>}

        {groups.episodeTracks.length > 0 && <PagedSection id="search-episodes-heading" title="Podcast Index episodes" count={episodePager.total} pager={episodePager} label="Podcast episodes">
          <TrackList tracks={episodePager.visible} emptyMessage="No matching podcast episodes found." pageSize={RESULTS_PER_PAGE} startIndex={(episodePager.page - 1) * RESULTS_PER_PAGE} hidePagination highlightTerms={highlightTerms} />
        </PagedSection>}

        {groups.otherTracks.length > 0 && <PagedSection id="search-other-heading" title="More audio" count={otherPager.total} pager={otherPager} label="More audio">
          <TrackList tracks={otherPager.visible} emptyMessage="No more audio matches." pageSize={RESULTS_PER_PAGE} startIndex={(otherPager.page - 1) * RESULTS_PER_PAGE} hidePagination highlightTerms={highlightTerms} />
        </PagedSection>}

        {groups.wavlakeCards.length > 0 && <PagedSection id="search-wavlake-artists-heading" title="Wavlake artists & albums" count={wavlakeCardPager.total} pager={wavlakeCardPager} label="Wavlake artists and albums">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{wavlakeCardPager.visible.map(item => <TopResultCard key={item.id} result={item} terms={highlightTerms} />)}</div>
        </PagedSection>}

        {groups.podcastMusicCards.length > 0 && <PagedSection id="search-podcast-music-heading" title="Music from Podcast Index" count={podcastMusicPager.total} pager={podcastMusicPager} label="Podcast Index music">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{podcastMusicPager.visible.map(item => <TopResultCard key={item.id} result={item} terms={highlightTerms} />)}</div>
        </PagedSection>}

        {groups.nostrArtistCards.length > 0 && <PagedSection id="search-nostr-artists-heading" title="Artists on Nostr" count={nostrArtistPager.total} pager={nostrArtistPager} label="Artists on Nostr">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{nostrArtistPager.visible.map(item => <TopResultCard key={item.id} result={item} terms={highlightTerms} />)}</div>
        </PagedSection>}

        {groups.showCards.length > 0 && <PagedSection id="search-shows-heading" title="Podcast shows" count={showPager.total} pager={showPager} label="Podcast shows">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{showPager.visible.map(item => <TopResultCard key={item.id} result={item} terms={highlightTerms} />)}</div>
        </PagedSection>}

        {groups.bookCards.length > 0 && <PagedSection id="search-books-heading" title="Audiobooks" count={bookPager.total} pager={bookPager} label="Audiobooks">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{bookPager.visible.map(item => <TopResultCard key={item.id} result={item} terms={highlightTerms} />)}</div>
        </PagedSection>}

        {groups.peopleCards.length > 0 && <PagedSection id="search-people-heading" title="People & publishers" count={peoplePager.total} pager={peoplePager} label="People and publishers" note={!results.directoryHasReadRelays ? <p className="text-sm text-muted-foreground">People search works best with a read relay. Publishers named on matching shows are included when available.</p> : undefined}>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{peoplePager.visible.map(item => <TopResultCard key={item.id} result={item} terms={highlightTerms} />)}</div>
        </PagedSection>}
      </>}

      {!loading && filters.types.length === 1 && results.typeCounts.all > results.typeCounts[filters.types[0]] && <p className="text-xs text-muted-foreground">Showing {results.typeCounts[filters.types[0]]} of {results.typeCounts.all} {results.typeCounts.all === 1 ? 'result' : 'results'} for this type. <button type="button" className="font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-primary" onClick={() => setFilters({ ...filters, types: [] })}>Show all results</button></p>}
    </div>
  </div>;
};

export default SearchPage;
