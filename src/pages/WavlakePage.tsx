import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useSeoMeta } from '@unhead/react';
import { ChevronLeft, ChevronRight, Music, Search, Radio } from 'lucide-react';
import { SaveAlbumButton } from '@/components/music/SaveAlbumButton';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { TrackList } from '@/components/music/TrackList';
import { TrackArtwork } from '@/components/music/TrackArtwork';
import { HorizontalCarousel } from '@/components/music/HorizontalCarousel';
import { FollowButton } from '@/components/music/FollowButton';
import { SharePageButton } from '@/components/music/SharePageButton';
import { PlayerZapButton } from '@/components/music/PlayerZapButton';
import { PageStatusBadge, type PageStatusIssue } from '@/components/music/PageStatusBadge';
import { useRadio } from '@/hooks/useRadio';
import { useWavlakeCatalog, useWavlakeCatalogReleases, useWavlakeRelease, useWavlakeSearch, useWavlakeRankedReleases, type CatalogItem, type WavlakeRelease } from '@/hooks/useWavlake';
import type { Track } from '@/lib/music';
import { RESULTS_PER_PAGE } from '@/lib/pagination';
import { sanitizeUrl } from '@/lib/sanitize';

function CatalogLinks({ items }: { items: CatalogItem[] }) {
  if (!items.length) return null;
  return <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">{items.map(item => (
    <Link key={`${item.type}:${item.id}`} to={`/wavlake/${item.type}/${item.id}`} className="ostrify-audio-card block min-w-0 rounded-xl p-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
      <div className="relative mb-3"><TrackArtwork track={{ id: item.id, title: item.title, image: item.image, kind: 'music' }} className="aspect-square w-full" rounded={item.type === 'artist' ? 'rounded-full' : 'rounded-lg'} /><span className="ostrify-card-label">{item.type === 'artist' ? 'Artist' : 'Album'}</span></div>
      <div className="font-semibold truncate">{item.title}</div>
      <div className="text-sm text-muted-foreground truncate">{item.type === 'album' && item.artist ? item.artist : item.type === 'artist' ? 'Artist' : 'Album'}</div>
    </Link>
  ))}</div>;
}

function ReleaseLinks({ items }: { items: WavlakeRelease[] }) {
  if (!items.length) return null;
  return <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">{items.map(item => (
    <Link key={`${item.type}:${item.id}`} to={`/wavlake/${item.type}/${item.id}`} className="ostrify-audio-card block min-w-0 rounded-xl p-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
      <div className="relative mb-3"><TrackArtwork track={{ id: item.id, title: item.title, image: item.image, kind: 'music' }} className="aspect-square w-full" rounded={item.type === 'artist' ? 'rounded-full' : 'rounded-lg'} /><span className="ostrify-card-label">{item.type === 'artist' ? 'Artist' : 'Album'}</span></div>
      <div className="font-semibold truncate">{item.title}</div>
      <div className="text-sm text-muted-foreground truncate">{item.type === 'album' && item.artist ? item.artist : 'Artist'}</div>
    </Link>
  ))}</div>;
}

function CatalogTracks({ artistId, onTracksChange, embedded = false }: { artistId?: string; onTracksChange?: (tracks: Track[]) => void; embedded?: boolean }) {
  const catalog = useWavlakeCatalog(artistId);
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedPage = Number(searchParams.get('page') ?? '1');
  const page = Number.isInteger(requestedPage) ? Math.max(1, requestedPage) : 1;
  const updatePage = (nextPage: number) => {
    const next = new URLSearchParams(searchParams);
    if (nextPage === 1) next.delete('page');
    else next.set('page', String(nextPage));
    setSearchParams(next);
  };
  const tracks = useMemo(() => {
    const seen = new Set<string>();
    return (catalog.data?.pages.flatMap(p => p.tracks) ?? []).filter(t => !seen.has(t.id) && !!seen.add(t.id));
  }, [catalog.data]);
  const pageCount = Math.max(1, Math.ceil(tracks.length / RESULTS_PER_PAGE));
  const visiblePage = Math.min(page, pageCount);
  useEffect(() => { onTracksChange?.(tracks); }, [onTracksChange, tracks]);
  const loadWavlakeTracks = async (requiredTrackCount: number) => {
    if (catalog.isFetchingNextPage) return false;
    let loadedTracks = tracks.length;
    let hasMore: boolean = catalog.hasNextPage;
    while (loadedTracks < requiredTrackCount && hasMore) {
      const result = await catalog.fetchNextPage();
      loadedTracks = [...new Set((result.data?.pages.flatMap(batch => batch.tracks) ?? []).map(track => track.id))].length;
      hasMore = Boolean(result.hasNextPage);
    }
    return loadedTracks >= requiredTrackCount;
  };
  return <section className="space-y-4">
    <div className="flex flex-wrap items-baseline justify-between gap-2"><h2 className="text-2xl font-bold">{artistId ? 'Songs' : 'Latest tracks'}</h2><span className="text-sm text-muted-foreground">{catalog.data?.pages[0]?.total != null ? `${catalog.data.pages[0].total.toLocaleString()} tracks in this catalog` : 'From Wavlake'}</span></div>
    {!embedded && <PageStatusBadge issues={catalog.isError ? [{ label: "Wavlake tracks couldn't be loaded" }] : []} onRetry={() => catalog.refetch()} isRetrying={catalog.isFetching} />}
    <TrackList tracks={tracks} isLoading={catalog.isLoading && tracks.length === 0} emptyMessage={catalog.isError && tracks.length === 0 ? 'Wavlake tracks could not be loaded right now.' : 'No playable tracks found in this catalog.'} hasMore={catalog.hasNextPage} isLoadingMore={catalog.isFetchingNextPage} onLoadMore={loadWavlakeTracks} page={visiblePage} onPageChange={nextPageNumber => updatePage(Math.max(1, Math.min(pageCount + (catalog.hasNextPage ? 1 : 0), nextPageNumber)))} />

  </section>;
}

function RankedReleaseCard({ item }: { item: CatalogItem }) {
  return <Link to={`/wavlake/${item.type}/${item.id}`} className="ostrify-audio-card group block min-w-0 rounded-xl p-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
    <div className="relative mb-3"><TrackArtwork track={{ id: item.id, title: item.title, image: item.image, kind: 'music' }} className="aspect-square w-full" rounded={item.type === 'artist' ? 'rounded-full' : 'rounded-lg'} /><span className="ostrify-card-label">{item.type === 'artist' ? 'Artist' : 'Album'}</span></div>
    <div className="truncate font-semibold">{item.title}</div>
    <div className="truncate text-sm text-muted-foreground">{item.type === 'album' && item.artist ? item.artist : 'Artist'}</div>
  </Link>;
}

function FeaturedRankings({ inlineErrors = true }: { inlineErrors?: boolean }) {
  const rankings = useWavlakeRankedReleases();
  if (rankings.isError && !inlineErrors) return null;
  if (rankings.isLoading && !rankings.data) return <section className="space-y-3"><h2 className="text-2xl font-bold">From Wavlake’s top tracks</h2><div className="grid grid-cols-2 sm:grid-cols-4 gap-3">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="aspect-square rounded-lg" />)}</div></section>;
  if (rankings.isError) return <PageStatusBadge issues={[{ label: "Wavlake rankings couldn't be loaded" }]} onRetry={() => rankings.refetch()} isRetrying={rankings.isFetching} />;
  if (!rankings.data?.artists.length && !rankings.data?.albums.length) return <p className="text-sm text-muted-foreground">No ranked artists or albums are available right now.</p>;
  return <div className="space-y-8">
    {rankings.data.artists.length > 0 && <section className="space-y-3"><div className="flex items-start justify-between gap-4"><div><h2 className="text-2xl font-bold">Artists in top tracks</h2><p className="text-sm text-muted-foreground">Featured in Wavlake tracks ranked by sats earned over the last 30 days; not an artist chart.</p></div>{rankings.data.artists.length > 8 && <Link to="/wavlake/top-artists" className="inline-flex shrink-0 items-center gap-1 text-sm font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary">See all <ChevronRight className="size-4" /></Link>}</div><HorizontalCarousel label="Artists in top tracks">{rankings.data.artists.slice(0, 8).map(item => <div key={`${item.type}:${item.id}`} className="min-w-0 snap-start"><RankedReleaseCard item={item} /></div>)}</HorizontalCarousel></section>}
    {rankings.data.albums.length > 0 && <section className="space-y-3"><div className="flex items-start justify-between gap-4"><div><h2 className="text-2xl font-bold">Albums in top tracks</h2><p className="text-sm text-muted-foreground">Albums represented in Wavlake’s top tracks over the last 30 days; not an album chart.</p></div>{rankings.data.albums.length > 8 && <Link to="/wavlake/top-albums" className="inline-flex shrink-0 items-center gap-1 text-sm font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary">See all <ChevronRight className="size-4" /></Link>}</div><HorizontalCarousel label="Albums in top tracks">{rankings.data.albums.slice(0, 8).map(item => <div key={`${item.type}:${item.id}`} className="min-w-0 snap-start"><RankedReleaseCard item={item} /></div>)}</HorizontalCarousel></section>}
  </div>;
}

export function RankedReleasesPage({ type }: { type: 'artist' | 'album' }) {
  const catalog = useWavlakeCatalogReleases(type);
  const [searchParams, setSearchParams] = useSearchParams();
  const items = useMemo(() => {
    const seen = new Set<string>();
    return (catalog.data?.pages.flatMap(page => page.releases) ?? []).filter(item => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  }, [catalog.data]);
  const pageCount = Math.max(1, Math.ceil(items.length / RESULTS_PER_PAGE));
  const parsedPage = Number(searchParams.get('page') ?? '1');
  const requestedPage = Number.isInteger(parsedPage) ? Math.max(parsedPage, 1) : 1;
  const page = catalog.hasNextPage ? requestedPage : Math.min(requestedPage, pageCount);
  const visibleItems = items.slice((page - 1) * RESULTS_PER_PAGE, page * RESULTS_PER_PAGE);
  const title = type === 'artist' ? 'Browse Wavlake artists' : 'Browse Wavlake albums';
  const kindLabel = type === 'artist' ? 'artists' : 'albums';
  const catalogIssues: PageStatusIssue[] = [
    ...(catalog.isError && !items.length ? [{ label: "Wavlake catalog couldn't be loaded" }] : []),
    ...(catalog.isFetchNextPageError ? [{ label: "More Wavlake results couldn't be loaded" }] : []),
  ];

  useEffect(() => {
    if (catalog.data && searchParams.get('page') && String(page) !== searchParams.get('page')) {
      const next = new URLSearchParams(searchParams);
      if (page === 1) next.delete('page');
      else next.set('page', String(page));
      setSearchParams(next, { replace: true });
    }
  }, [catalog.data, page, searchParams, setSearchParams]);

  useEffect(() => {
    if (!catalog.isLoading && !catalog.isFetchingNextPage && catalog.hasNextPage && items.length < RESULTS_PER_PAGE) {
      void catalog.fetchNextPage();
    }
  }, [catalog.data, catalog.hasNextPage, catalog.isFetchingNextPage, catalog.isLoading, catalog.fetchNextPage, items.length]);

  useSeoMeta({ title: `${title} — Wavlake catalog — Ostrify` });

  const goToNextPage = async () => {
    if (catalog.isFetchingNextPage) return;
    let allItems = items;
    while (allItems.length < (page + 1) * RESULTS_PER_PAGE && catalog.hasNextPage) {
      const result = await catalog.fetchNextPage();
      const releases = result.data?.pages.flatMap(pageData => pageData.releases) ?? [];
      allItems = [...new Map(releases.map(item => [item.id, item])).values()];
      if (!result.hasNextPage) break;
    }
    if (allItems.length > page * RESULTS_PER_PAGE) setSearchParams({ page: String(page + 1) });
  };

  const pagination = (
    <nav aria-label="Catalog pagination" className="flex flex-wrap items-center justify-between gap-3 border-y py-3">
      <Button type="button" variant="outline" onClick={() => setSearchParams(page === 2 ? {} : { page: String(page - 1) })} disabled={page <= 1}><ChevronLeft className="size-4" /> Previous</Button>
      <p aria-live="polite" className="text-sm text-muted-foreground">Page {page} <span className="hidden sm:inline">· {items.length} {kindLabel} loaded</span></p>
      <Button type="button" variant="outline" onClick={() => void goToNextPage()} disabled={page >= pageCount && (!catalog.hasNextPage || catalog.isFetchingNextPage)}>{catalog.isFetchingNextPage ? 'Loading…' : 'Next'} <ChevronRight className="size-4" /></Button>
    </nav>
  );

  return <div className="p-4 sm:p-6 space-y-6">

    <header><p className="text-sm font-semibold text-primary uppercase tracking-wider">Wavlake catalog</p><h1 className="mt-2 text-3xl sm:text-4xl font-bold tracking-tight">{title}</h1><p className="mt-2 text-muted-foreground">Browse {kindLabel} found across Wavlake’s track catalog, with the most recently released tracks first. This is a catalog browse, not a top-tracks ranking.</p><PageStatusBadge className="mt-4" issues={catalogIssues} onRetry={() => catalog.refetch()} isRetrying={catalog.isFetching} /></header>
    {catalog.isLoading && !items.length && <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">{Array.from({ length: 8 }, (_, index) => <Skeleton key={index} className="aspect-square rounded-lg" />)}</div>}
    {!catalog.isLoading && catalog.isError && !items.length && <div role="status" className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">Wavlake catalog is unavailable right now.</div>}
    {!catalog.isLoading && !catalog.isError && items.length === 0 && <div className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">No {kindLabel} were found in the Wavlake catalog.</div>}
    {visibleItems.length > 0 && <>{pagination}<ReleaseLinks items={visibleItems} />
      {catalog.isFetchingNextPage && <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3" aria-label={`Loading more ${kindLabel}`}>{Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="aspect-square rounded-lg" />)}</div>}
      {pagination}
    </>}
  </div>;
}

/**
 * Wavlake discovery. When `embedded` (used on the Music page), source-level errors are
 * left to the page's status badge instead of rendering inline.
 */
export function WavlakeDiscovery({ embedded = false }: { embedded?: boolean } = {}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialQuery = searchParams.get('q') ?? '';
  const [query, setQuery] = useState(initialQuery);
  const [debounced, setDebounced] = useState(initialQuery.trim());
  useEffect(() => { const timer = setTimeout(() => setDebounced(query.trim()), 400); return () => clearTimeout(timer); }, [query]);
  useEffect(() => {
    const urlQuery = searchParams.get('q') ?? '';
    if (urlQuery !== query) setQuery(urlQuery);
  }, [query, searchParams]);
  const updateQuery = (value: string) => {
    setQuery(value);
    const next = new URLSearchParams(searchParams);
    next.set('source', 'wavlake');
    if (value.trim()) next.set('q', value);
    else next.delete('q');
    setSearchParams(next, { replace: true });
  };
  const search = useWavlakeSearch(debounced);
  const results = search.data ?? [];
  const tracks = results.map(item => item.track).filter((track): track is NonNullable<typeof track> => !!track);
  const links = results.filter(item => item.type !== 'track');
  const searchIssues: PageStatusIssue[] = search.isError ? [{ label: "Wavlake search couldn't be loaded" }] : [];
  return <div className="p-4 sm:p-6 space-y-6">
    <div><p className="text-sm font-semibold text-primary uppercase tracking-wider">Explore music</p><h1 className="text-4xl font-bold tracking-tight mt-2">Wavlake catalog</h1><p className="text-muted-foreground mt-2">Browse independent music directly from Wavlake, alongside your Nostr discoveries.</p><PageStatusBadge className="mt-4" issues={searchIssues} onRetry={() => search.refetch()} isRetrying={search.isFetching} /></div>
    <div className="relative max-w-xl"><Search className="absolute left-3 top-1/2 -translate-y-1/2 size-5 text-muted-foreground" /><Input className="pl-11 h-12 rounded-full bg-secondary" aria-label="Search Wavlake" placeholder="Search artists, albums, and tracks" value={query} onChange={e => updateQuery(e.target.value)} /></div>
    <p className="text-sm text-muted-foreground">Like tracks and follow artists in Ostrify. Your library is stored publicly on Nostr.</p>
    {query.trim().length >= 2 ? <section className="space-y-4"><h2 className="text-2xl font-bold">Search results</h2>
      {(debounced !== query.trim() || (search.isFetching && !results.length)) ? <Skeleton className="h-24 w-full" /> : search.isError && !results.length ? <div role="status" className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">Wavlake search is unavailable right now.</div> : <><CatalogLinks items={links} /><TrackList tracks={tracks} emptyMessage={links.length ? 'No playable tracks in these results.' : 'No matching Wavlake results.'} /></>}
    </section> : <><FeaturedRankings inlineErrors={!embedded} /><CatalogTracks embedded={embedded} /></>}
  </div>;
}

function Release({ type, itemId }: { type: 'artist' | 'album'; itemId?: string }) {
  const release = useWavlakeRelease(type, itemId);
  const radio = useRadio();
  const [catalogTracks, setCatalogTracks] = useState<Track[]>([]);
  const updateCatalogTracks = useCallback((tracks: Track[]) => setCatalogTracks(tracks), []);
  if (release.isLoading && !release.data) return <div className="p-6"><Skeleton className="h-64 w-full" /></div>;
  if (!release.data) return <div className="p-4 sm:p-6 space-y-4"><header><p className="text-sm font-semibold text-primary uppercase tracking-wider">Wavlake catalog</p><h1 className="mt-2 text-3xl sm:text-4xl font-bold tracking-tight">Wavlake {type}</h1><PageStatusBadge className="mt-4" issues={release.isError ? [{ label: `This Wavlake ${type} couldn't be loaded` }] : []} onRetry={() => release.refetch()} isRetrying={release.isFetching} /></header><div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">Unable to load this Wavlake {type}.</div></div>;
  const { title, artist, albums, tracks } = release.data;
  const image = sanitizeUrl(release.data.image);
  // An album's tracks name the artist whose Wavlake wallet receives tips.
  const albumArtistId = type === 'album' ? tracks.find(track => track.artistId)?.artistId : undefined;
  return <div className="p-4 sm:p-6 space-y-8">
    <div className="ostrify-detail-hero flex flex-col gap-6 rounded-2xl p-6 sm:flex-row sm:items-end sm:p-8"><div className={`size-40 sm:size-48 ${type === 'artist' ? 'rounded-full' : 'rounded-xl'} bg-secondary overflow-hidden shrink-0 flex items-center justify-center shadow-lg`}>{image ? <img src={image} alt="" fetchPriority="high" decoding="async" className="size-full object-cover" /> : <Music className="size-16 text-muted-foreground" />}</div><div><p className="text-sm uppercase tracking-wider text-brand-violet font-semibold">Wavlake {type}</p><h1 className="text-4xl sm:text-5xl font-bold mt-2">{title}</h1>{artist && <p className="text-muted-foreground mt-2">{artist}</p>}</div></div>
    {itemId && <SharePageButton title={title} pagePath={`/wavlake/${type}/${encodeURIComponent(itemId)}`} pageType={type === 'artist' ? 'artist' : 'album'} mentionPubkey={release.data.artistPubkey} mentionName={artist || title} />}
    {type === 'album' && itemId && <div className="space-y-2"><div className="flex flex-wrap items-center gap-2"><SaveAlbumButton album={{ id: itemId, title }} artist={artist} image={image} className="rounded-full" />{albumArtistId && <PlayerZapButton wavlakeArtist={{ artistId: albumArtistId, name: artist || title, nostrPubkey: release.data.artistPubkey }} className="size-10 rounded-full border border-border bg-background hover:bg-accent" iconClassName="size-4" />}</div><p className="text-sm text-muted-foreground">Saved Albums sync across your devices. Private albums are hidden from your Ostrify profile, but bookmark data remains public on Nostr.</p></div>}
    {type === 'artist' && itemId && <div className="space-y-2"><div className="flex flex-wrap items-center gap-2"><FollowButton pubkey={`wavlake:${itemId}`} /><PlayerZapButton wavlakeArtist={{ artistId: itemId, name: title, nostrPubkey: release.data.artistPubkey }} className="size-10 rounded-full border border-border bg-background hover:bg-accent" iconClassName="size-4" /><Button type="button" variant="outline" className="rounded-full gap-2" disabled={!tracks.length && !catalogTracks.length} onClick={() => radio.startArtistRadio(`wavlake:${itemId}`, catalogTracks.length ? catalogTracks : tracks)}><Radio className="size-4" /> Start artist radio</Button></div><p className="text-sm text-muted-foreground">Follows are saved publicly to your Ostrify library, not to Wavlake.</p></div>}
    {albums.length > 0 && <section className="space-y-4"><h2 className="text-2xl font-bold">Albums</h2><CatalogLinks items={albums} /></section>}
    {type === 'album' ? <section className="space-y-4"><h2 className="text-2xl font-bold">Tracks</h2><TrackList tracks={tracks} /></section> : <CatalogTracks artistId={itemId} onTracksChange={updateCatalogTracks} />}
  </div>;
}

export default function WavlakePage() {
  const { type, id } = useParams<{ type: string; id: string }>();
  useSeoMeta({ title: 'Wavlake catalog — Ostrify' });
  if (type === 'artist' || type === 'album') return <Release type={type} itemId={id} />;
  return <WavlakeDiscovery />;
}
