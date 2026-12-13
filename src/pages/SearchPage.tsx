import { useMemo, useSyncExternalStore } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useSeoMeta } from '@unhead/react';
import { ArrowUpRight, AudioLines, Bitcoin, BookOpen, Disc3, ExternalLink, Guitar, Headphones, Leaf, Mic, Music2, Piano, Radio, Sparkles, UserRound, Waves } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { rankSearchItems, useSearchSources } from '@/hooks/useSearchSources';
import { queryTerms } from '@/lib/searchMatch';
import type { CatalogItem } from '@/hooks/useWavlake';
import type { DirectoryPerson } from '@/hooks/useOstrifyDirectory';
import type { PodcastShow } from '@/hooks/usePodcasts';
import { audiobookPath, getAudiobookLibrarySnapshot, subscribeAudiobookLibrary, type SavedAudiobook } from '@/hooks/useAudiobookLibrary';
import { CATEGORIES } from '@/lib/categories';
import { TrackList } from '@/components/music/TrackList';
import { Skeleton } from '@/components/ui/skeleton';
import type { Track } from '@/lib/music';
import { nip19 } from 'nostr-tools';
import { sanitizeUrl } from '@/lib/sanitize';
import { useRadioFavorites, type RadioStation } from '@/hooks/useRadioFavorites';
import { usePlayer } from '@/hooks/usePlayer';
import { radioStationTrack } from '@/lib/radio';
import { TrackArtwork } from '@/components/music/TrackArtwork';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { ResultsPager } from '@/components/search/ResultsPager';
import { usePagedList } from '@/components/search/usePagedList';
import { RESULTS_PER_PAGE } from '@/lib/pagination';
import { Heart, MapPin, Pause, Play, RotateCw } from 'lucide-react';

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


function SectionLoading() {
  return <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{Array.from({ length: 3 }, (_, index) => <Skeleton key={index} className="h-20 rounded-xl" />)}</div>;
}

function ResultCard({ title, subtitle, image, href, icon: Icon }: {
  title: string;
  subtitle: string;
  image?: string;
  href: string;
  icon: typeof Music2;
}) {
  const safeImage = sanitizeUrl(image);
  return <Link to={href} className="ostrify-audio-card flex min-w-0 items-center gap-3 rounded-xl p-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
    <div className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-secondary">{safeImage ? <img src={safeImage} alt="" loading="lazy" decoding="async" className="size-full object-cover" /> : <Icon className="size-5 text-muted-foreground" />}</div>
    <span className="min-w-0 flex-1"><span className="block truncate font-semibold">{title}</span><span className="block truncate text-sm text-muted-foreground">{subtitle}</span></span>
    <ExternalLink className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
  </Link>;
}

function CatalogResult({ item }: { item: CatalogItem }) {
  if (item.type === 'track') return null;
  const href = `/wavlake/${item.type}/${encodeURIComponent(item.id)}`;
  return <ResultCard title={item.title} subtitle={item.type === 'artist' ? 'Wavlake artist' : item.artist ? `${item.artist} · ${item.type}` : `Wavlake ${item.type}`} image={item.image} href={href} icon={item.type === 'artist' ? Disc3 : Music2} />;
}

function BookResult({ book }: { book: SavedAudiobook }) {
  return <ResultCard title={book.title} subtitle={`${book.author} · ${book.source === 'gutenberg' ? 'Gutenberg Open Audiobook Collection' : 'LibriVox'}`} image={book.covers[0]} href={audiobookPath(book)} icon={BookOpen} />;
}

function PersonResult({ person }: { person: DirectoryPerson }) {
  let href: string;
  try { href = `/${nip19.npubEncode(person.pubkey)}`; } catch { return null; }
  return <ResultCard title={person.name} subtitle="Opted-in Ostrify directory profile" image={person.picture} href={href} icon={UserRound} />;
}

function PodcastShowResult({ show }: { show: PodcastShow }) {
  const params = new URLSearchParams({ source: 'directory', show: show.id });
  return <ResultCard title={show.title} subtitle={show.publisher ? `${show.publisher} · Podcast show` : `${show.source} podcast show`} image={show.image} href={`/podcasts?${params.toString()}`} icon={Mic} />;
}


type SearchType = 'all' | 'music' | 'podcasts' | 'audiobooks' | 'radio' | 'people';

const SEARCH_TYPES: { id: SearchType; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'music', label: 'Music' },
  { id: 'podcasts', label: 'Podcasts' },
  { id: 'audiobooks', label: 'Audiobooks' },
  { id: 'radio', label: 'Live radio' },
  { id: 'people', label: 'People' },
];

/** Unknown or missing `type` values fall back to All, so a stale or edited link still works. */
function parseSearchType(value: string | null): SearchType {
  return SEARCH_TYPES.some(type => type.id === value) ? value as SearchType : 'all';
}

const SearchPage = () => {
  useSeoMeta({ title: 'Search — Ostrify' });
  const [searchParams, setSearchParams] = useSearchParams();
  const rawQuery = searchParams.get('q') ?? '';
  const query = rawQuery.trim();
  const savedAudiobooks = useSyncExternalStore(subscribeAudiobookLibrary, () => getAudiobookLibrarySnapshot().books, (): Record<string, SavedAudiobook> => ({}));
  // Same hook as the top-bar dropdown, so both surfaces return the same matches.
  const results = useSearchSources(query, { includeLoadedPool: true });
  const { term: debouncedQuery, sources } = results;
  const radioStations = results.radio;
  const nostrAudio = results.audio;
  const wavlakeItems = results.wavlakeItems;
  const wavlakeTrackResults = results.wavlakeTracks;
  const podcastEpisodeResults = results.podcastEpisodes;
  const catalogLinks = wavlakeItems.filter(item => item.type !== 'track');
  const audiobookBooks = useMemo(() => {
    const terms = queryTerms(debouncedQuery);
    // Saved books come first in the list so ties favour the user's own library.
    const unique = new Map<string, SavedAudiobook>();
    for (const book of [...Object.values(savedAudiobooks), ...results.books]) if (!unique.has(book.id)) unique.set(book.id, book);
    return rankSearchItems([...unique.values()], terms, book => ({ title: book.title, subtitle: book.author }));
  }, [debouncedQuery, results.books, savedAudiobooks]);

  // Each list pages on its own and resets when the query changes.
  const pageKey = `${debouncedQuery}|${rawQuery}`;
  const musicPager = usePagedList(nostrAudio, `${pageKey}|music`);
  const wavlakePager = usePagedList(wavlakeTrackResults, `${pageKey}|wavlake`);
  const artistPager = usePagedList(catalogLinks, `${pageKey}|artists`);
  const bookPager = usePagedList(audiobookBooks, `${pageKey}|books`);
  const episodePager = usePagedList(podcastEpisodeResults, `${pageKey}|episodes`);
  const showPager = usePagedList(results.podcastShows, `${pageKey}|shows`);
  const peoplePager = usePagedList(results.people, `${pageKey}|people`);
  const radioPager = usePagedList(radioStations, `${pageKey}|radio`);
  const podcastShows = results.podcastShows;
  const matchingAuthors = results.people;

  const anyLoading = results.isDebouncing || results.isSearching;
  const noResults = !nostrAudio.length && !wavlakeTrackResults.length && !catalogLinks.length && !audiobookBooks.length && !podcastShows.length && !podcastEpisodeResults.length && !matchingAuthors.length && !radioStations.length;
  // Type filter, kept in the URL (?type=) so a filtered view can be shared and bookmarked.
  const activeType = parseSearchType(searchParams.get('type'));
  const counts: Record<SearchType, number> = {
    all: nostrAudio.length + wavlakeTrackResults.length + catalogLinks.length + audiobookBooks.length + podcastShows.length + podcastEpisodeResults.length + matchingAuthors.length + radioStations.length,
    music: nostrAudio.length + wavlakeTrackResults.length + catalogLinks.length,
    podcasts: podcastEpisodeResults.length + podcastShows.length,
    audiobooks: audiobookBooks.length,
    radio: radioStations.length,
    people: matchingAuthors.length,
  };
  const shows = (type: SearchType) => activeType === 'all' || activeType === type;
  const setType = (type: SearchType) => {
    const next = new URLSearchParams(searchParams);
    if (type === 'all') next.delete('type'); else next.set('type', type);
    setSearchParams(next, { replace: true });
  };
  const failedSources = sources.filter(source => source.isError);
  // Every source failed and nothing came back: report an outage rather than an empty result.
  const allFailed = noResults && failedSources.length > 0 && failedSources.length === sources.length;
  const retryFailed = () => { for (const source of failedSources) source.retry(); };

  return <div className="space-y-8 p-4 sm:p-6">
    {query.length < 2 ? <section className="space-y-5" aria-labelledby="browse-heading">
      <div><p className="text-xs font-semibold uppercase tracking-[0.16em] text-brand-violet">Find your frequency</p><h1 id="browse-heading" className="mt-2 text-2xl font-bold tracking-tight sm:text-3xl">Browse all</h1><p className="mt-1 text-sm text-muted-foreground">Discover sounds and stories for every mood.</p></div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        <BrowseTile id="audiobooks" label="Audiobooks" to="/audiobooks" artwork="/genres/audiobooks.webp" />
        <BrowseTile id="podcasts" label="Podcasts" to="/podcasts" artwork="/genres/podcasts.webp" />
        {CATEGORIES.map(category => <BrowseTile key={category.id} id={category.id} label={category.label} to={`/category/${category.id}`} artwork={category.artwork} />)}
      </div>
    </section> : <>
      <header className="space-y-2">
        <p className="text-sm font-semibold uppercase tracking-wider text-primary">Search Ostrify</p>
        <h1 className="text-2xl font-bold">Results for “{query}”</h1>
        <p className="text-sm text-muted-foreground">Searching Nostr audio, live radio, Wavlake, podcast directories, audiobook collections, and opted-in Ostrify profiles. Availability depends on each source.</p>
      </header>

      <div role="tablist" aria-label="Filter results by type" className="flex flex-wrap gap-2">
        {SEARCH_TYPES.map(type => {
          const selected = activeType === type.id;
          return <button
            key={type.id}
            type="button"
            role="tab"
            id={`search-tab-${type.id}`}
            aria-selected={selected}
            aria-controls="search-results"
            onClick={() => setType(type.id)}
            className={cn('inline-flex shrink-0 items-center gap-2 rounded-full border px-4 py-2 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary', selected ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background hover:bg-accent')}
          >
            {type.label}
            <span className={cn('rounded-full px-2 text-xs tabular-nums', selected ? 'bg-primary-foreground/20' : 'bg-muted text-muted-foreground')}>{counts[type.id]}</span>
          </button>;
        })}
      </div>

      <div id="search-results" role="tabpanel" aria-labelledby={`search-tab-${activeType}`} className="space-y-8">
      {anyLoading && noResults && <div className="space-y-3" aria-label="Searching catalogs"><Skeleton className="h-5 w-40" /><SectionLoading /><SectionLoading /><SectionLoading /></div>}
      {!anyLoading && noResults && (allFailed
        ? <div role="alert" className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-8 text-center text-muted-foreground">
            <p className="font-medium text-foreground">Search couldn’t reach any source right now.</p>
            <p className="max-w-md text-sm">Check your connection and read relays, then try again.</p>
            <Button variant="outline" onClick={retryFailed}><RotateCw className="size-4" /> Try again</Button>
          </div>
        : <div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">No matches for “{debouncedQuery}”. Try fewer or different keywords{failedSources.length ? ', or try again once the unavailable sources recover' : ''}.</div>)}
      {shows('radio') && !!radioStations.length && <PagedSection id="search-radio-heading" title="Live radio" count={radioPager.total} pager={radioPager} label="Live radio">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{radioPager.visible.map(station => <RadioStationResult key={station.id} station={station} />)}</div>
      </PagedSection>}
      {shows('music') && !!nostrAudio.length && <PagedSection title="Nostr songs & podcast episodes" count={musicPager.total} pager={musicPager} label="Nostr songs">
        <TrackList tracks={musicPager.visible} emptyMessage="No Nostr audio matches." pageSize={RESULTS_PER_PAGE} startIndex={(musicPager.page - 1) * RESULTS_PER_PAGE} hidePagination />
      </PagedSection>}
      {shows('music') && !!wavlakeTrackResults.length && <PagedSection title="Wavlake tracks" count={wavlakePager.total} pager={wavlakePager} label="Wavlake tracks">
        <TrackList tracks={wavlakePager.visible} emptyMessage="No Wavlake tracks found." pageSize={RESULTS_PER_PAGE} startIndex={(wavlakePager.page - 1) * RESULTS_PER_PAGE} hidePagination />
      </PagedSection>}
      {shows('music') && !!catalogLinks.length && <PagedSection title="Wavlake artists & albums" count={artistPager.total} pager={artistPager} label="Wavlake artists and albums">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{artistPager.visible.map(item => <CatalogResult key={`${item.type}:${item.id}`} item={item} />)}</div>
      </PagedSection>}
      {shows('audiobooks') && !!audiobookBooks.length && <PagedSection title="Audiobooks" count={bookPager.total} pager={bookPager} label="Audiobooks">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{bookPager.visible.map(book => <BookResult key={book.id} book={book} />)}</div>
      </PagedSection>}
      {shows('podcasts') && !!podcastEpisodeResults.length && <PagedSection title="Podcast Index episodes" count={episodePager.total} pager={episodePager} label="Podcast episodes">
        <TrackList tracks={episodePager.visible} emptyMessage="No matching podcast episodes found." pageSize={RESULTS_PER_PAGE} startIndex={(episodePager.page - 1) * RESULTS_PER_PAGE} hidePagination />
      </PagedSection>}
      {shows('podcasts') && !!podcastShows.length && <PagedSection title="Podcast shows" count={showPager.total} pager={showPager} label="Podcast shows">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{showPager.visible.map(show => <PodcastShowResult key={show.id} show={show} />)}</div>
      </PagedSection>}
      {shows('people') && !!matchingAuthors.length && <PagedSection title="People & publishers" count={peoplePager.total} pager={peoplePager} label="People and publishers">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{peoplePager.visible.map(person => <PersonResult key={person.pubkey} person={person} />)}</div>
      </PagedSection>}
      {!!results.people.length && !results.directoryHasReadRelays && <p className="text-sm text-muted-foreground">People search needs a read relay. Known publisher profiles from audio matches are still included when available.</p>}

      {!anyLoading && !noResults && activeType !== 'all' && counts[activeType] === 0 && <div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">No {SEARCH_TYPES.find(type => type.id === activeType)?.label.toLowerCase()} matches for “{debouncedQuery}”. <button type="button" className="font-medium text-primary underline-offset-4 hover:underline" onClick={() => setType('all')}>Show all results</button></div>}
      {!!failedSources.length && !allFailed && <div role="status" className="flex flex-wrap items-center gap-3 rounded-xl border border-border/60 bg-muted/40 p-4 text-sm text-muted-foreground">
        <p className="min-w-0 flex-1">Some sources didn’t respond, so these results may be incomplete.</p>
        <Button variant="outline" size="sm" onClick={retryFailed}><RotateCw className="size-4" /> Retry all</Button>
      </div>}

      <div className="grid gap-3 border-t border-border/60 pt-5 sm:grid-cols-2">
        {failedSources.map(source => <SourceError key={source.id} label={source.label} error={source.error} onRetry={source.retry} />)}
      </div>
      </div>
    </>}
  </div>;
};

function RadioStationResult({ station }: { station: RadioStation }) {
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
      <h3 className="truncate font-semibold" title={station.name}>{station.name}</h3>
      <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground"><MapPin className="size-3 shrink-0" /><span className="truncate">{station.location || 'Live radio'}</span></p>
      {active && player.playbackError && <p role="status" className="mt-1 text-xs text-destructive">{player.playbackError}</p>}
    </div>
    <Button size="icon" variant="ghost" className={`size-9 shrink-0 rounded-full ${favorite ? 'text-primary' : 'text-muted-foreground'}`} onClick={() => toggleFavorite(station)} aria-label={`${favorite ? 'Remove' : 'Add'} ${station.name} ${favorite ? 'from' : 'to'} favorites`} aria-pressed={favorite} title={favorite ? 'Remove from favorites' : 'Add to favorites'}><Heart className={`size-4 ${favorite ? 'fill-current' : ''}`} /></Button>
    <Button size="icon" variant={playing ? 'default' : 'secondary'} className="size-9 shrink-0 rounded-full" disabled={unavailable} onClick={() => active ? player.togglePlay() : player.playStation(track)} aria-label={`${playing ? 'Pause' : 'Play'} ${station.name}`} title={unavailable ? 'This stream is not supported' : `Tune in to ${station.name}`}>{playing ? <Pause className="size-4 fill-current" /> : <Play className="size-4 fill-current" />}</Button>
  </article>;
}

function SourceError({ label, error, onRetry }: { label: string; error: Error | null; onRetry: () => void }) {
  return <div role="status" className="flex min-w-0 items-center gap-3 rounded-lg border border-border/60 p-3 text-sm text-muted-foreground">
    <p className="min-w-0 flex-1">{label} is unavailable right now{error ? ` (${error.message})` : ''}.</p>
    <Button variant="ghost" size="sm" onClick={onRetry} aria-label={`Retry ${label} search`}><RotateCw className="size-4" /> Retry</Button>
  </div>;
}


/** A results section with a heading, a count, and Previous / Next pagination above and below. */
function PagedSection({ id, title, count, pager, label, children }: {
  id?: string;
  title: string;
  count: number;
  pager: { page: number; pageCount: number; setPage: (page: number) => void; total: number };
  label: string;
  children: React.ReactNode;
}) {
  const headingId = id ?? `search-section-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  return <section className="space-y-3" aria-labelledby={headingId}>
    <h2 id={headingId} className="text-xl font-bold">{title} <span className="text-sm font-normal text-muted-foreground">{count}</span></h2>
    <ResultsPager page={pager.page} pageCount={pager.pageCount} totalItems={pager.total} label={label} position="top" onPageChange={pager.setPage} />
    {children}
    <ResultsPager page={pager.page} pageCount={pager.pageCount} totalItems={pager.total} label={label} position="bottom" onPageChange={pager.setPage} />
  </section>;
}

export default SearchPage;
