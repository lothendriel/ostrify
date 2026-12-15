import { useEffect } from 'react';
import { useSeoMeta } from '@unhead/react';
import { Link, useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { TrackArtwork } from '@/components/music/TrackArtwork';
import { HorizontalCarousel } from '@/components/music/HorizontalCarousel';
import { nip19 } from 'nostr-tools';
import { useAppContext } from '@/hooks/useAppContext';
import { useAuthor } from '@/hooks/useAuthor';
import { usePublicMusicPlaylists } from '@/hooks/usePublicMusicPlaylists';
import { sanitizeUrl, genUserName } from '@/lib/sanitize';
import type { PublicMusicPlaylist } from '@/lib/publicMusicPlaylists';
import { Button } from '@/components/ui/button';
import { RESULTS_PER_PAGE } from '@/lib/pagination';
import { Skeleton } from '@/components/ui/skeleton';

function PublicPlaylistCard({ playlist }: { playlist: PublicMusicPlaylist }) {
  const { data } = useAuthor(playlist.pubkey);
  const name = data?.metadata?.display_name || data?.metadata?.name || genUserName(playlist.pubkey);
  const image = sanitizeUrl(playlist.image);
  const path = `/ostrify-playlist/${nip19.npubEncode(playlist.pubkey)}?d=${encodeURIComponent(playlist.id)}`;
  return <Link to={path} className="ostrify-audio-card group block min-w-0 rounded-xl p-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
    <div className="relative mb-3"><TrackArtwork track={{ id: `${playlist.pubkey}:${playlist.id}`, title: playlist.title, image, kind: 'music' }} className="aspect-square w-full" rounded="rounded-lg" /><span className="ostrify-card-label">Playlist</span></div>
    <div><p className="truncate font-semibold" title={playlist.title}>{playlist.title}</p><p className="mt-1 truncate text-sm text-muted-foreground">{name}</p><p className="mt-1 text-xs text-muted-foreground">{playlist.trackIds.length} {playlist.trackIds.length === 1 ? 'track' : 'tracks'} · Ostrify</p></div>
  </Link>;
}

/** `hideStatus` leaves relay failures to the page's status badge (used on the Music tab). */
export function PublicMusicPlaylists({ enabled = true, paginatedPage = false, hideStatus = false }: { enabled?: boolean; paginatedPage?: boolean; hideStatus?: boolean }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const { config } = useAppContext();
  const hasReadRelays = config.relayMetadata.relays.some(relay => relay.read);
  const playlists = usePublicMusicPlaylists(enabled);
  const discovered = playlists.data?.playlists ?? [];
  const pageCount = Math.max(1, Math.ceil(discovered.length / RESULTS_PER_PAGE));
  const requestedPage = Number(searchParams.get('page') ?? '1');
  // While older playlists can still load, keep the requested page (Back or a shared link) instead of clamping it.
  const page = Number.isInteger(requestedPage) ? (playlists.hasNextPage ? Math.max(requestedPage, 1) : Math.min(Math.max(requestedPage, 1), pageCount)) : 1;
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = playlists;
  // Load the batches needed to show the requested page (for example after Back or a shared link).
  useEffect(() => {
    if (paginatedPage && hasNextPage && !isFetchingNextPage && page > pageCount) void fetchNextPage();
  }, [paginatedPage, hasNextPage, isFetchingNextPage, page, pageCount, fetchNextPage]);
  const goToNextPage = async () => {
    if (page < pageCount) { setSearchParams({ page: String(page + 1) }); return; }
    if (!hasNextPage || isFetchingNextPage) return;
    const result = await fetchNextPage();
    if (result.isError) return;
    const loaded = result.data?.pages.at(-1)?.playlists.length ?? 0;
    if (loaded > page * RESULTS_PER_PAGE) setSearchParams({ page: String(page + 1) });
  };
  const featured = paginatedPage ? discovered.slice((page - 1) * RESULTS_PER_PAGE, page * RESULTS_PER_PAGE) : discovered.slice(0, 12);
  useSeoMeta(paginatedPage ? { title: 'Public playlists on Ostrify — Music' } : {});
  useEffect(() => {
    if (paginatedPage && playlists.data && searchParams.get('page') && String(page) !== searchParams.get('page')) {
      const next = new URLSearchParams(searchParams);
      if (page === 1) next.delete('page');
      else next.set('page', String(page));
      setSearchParams(next, { replace: true });
    }
  }, [page, paginatedPage, playlists.data, searchParams, setSearchParams]);
  if (!enabled) return null;
  if (!hasReadRelays) return paginatedPage ? <div className="p-4 sm:p-6 space-y-6"><h1 className="text-3xl font-bold">Public playlists on Ostrify</h1><div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">Enable read relays in Settings to discover public playlists.</div></div> : <section className="space-y-3"><div><h2 className="text-2xl font-bold">Public playlists on Ostrify</h2><p className="text-sm text-muted-foreground">Ostrify playlists shared by listeners across Nostr.</p></div><div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">Enable read relays in Settings to discover public playlists.</div></section>;
  if (playlists.isLoading && !discovered.length) return paginatedPage ? <div className="p-4 sm:p-6 space-y-6"><h1 className="text-3xl font-bold">Public playlists on Ostrify</h1><div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{Array.from({ length: 8 }, (_, index) => <Skeleton key={index} className="aspect-square rounded-xl" />)}</div></div> : <section className="space-y-3" aria-label="Loading public playlists"><div><h2 className="text-2xl font-bold">Public playlists on Ostrify</h2><p className="text-sm text-muted-foreground">Ostrify playlists shared by listeners across Nostr.</p></div><div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="aspect-square rounded-xl" />)}</div></section>;
  if (!discovered.length) return paginatedPage ? <div className="p-4 sm:p-6 space-y-6"><header><p className="text-sm font-semibold text-primary uppercase tracking-wider">Nostr music</p><h1 className="mt-2 text-3xl font-bold">Public playlists on Ostrify</h1></header><div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">{playlists.isError ? 'Couldn’t search your read relays for Ostrify playlists. Check relay settings and try again.' : 'No Ostrify playlists were found on your read relays yet.'}</div><Button type="button" variant="outline" onClick={() => void playlists.refetch()}>Try again</Button></div> : <section className="space-y-3"><div><h2 className="text-2xl font-bold">Public playlists on Ostrify</h2><p className="text-sm text-muted-foreground">Ostrify playlists shared by listeners across Nostr.</p></div><div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">{playlists.isError ? 'Couldn’t search your read relays for Ostrify playlists. Check relay settings and try again.' : 'No Ostrify playlists were found on your read relays yet.'}</div><Button type="button" variant="outline" onClick={() => void playlists.refetch()}>Try again</Button></section>;
  const discovery = playlists.data;
  const playlistPagination = (position: 'top' | 'bottom') => <nav aria-label={`Playlist pagination (${position})`} className="flex flex-wrap items-center justify-between gap-3 border-y py-3">
    <Button type="button" variant="outline" onClick={() => setSearchParams(page === 2 ? {} : { page: String(page - 1) })} disabled={page <= 1}><ChevronLeft className="size-4" /> Previous</Button>
    <p aria-live="polite" className="text-sm text-muted-foreground">Page {page}{hasNextPage ? "" : ` of ${pageCount}`} <span className="hidden sm:inline">· {discovered.length} playlists{hasNextPage ? " loaded" : ""}</span></p>
    <Button type="button" variant="outline" onClick={() => void goToNextPage()} disabled={page >= pageCount && (!hasNextPage || isFetchingNextPage)}>{isFetchingNextPage ? "Loading…" : "Next"} <ChevronRight className="size-4" /></Button>
  </nav>;
  if (paginatedPage) return <div className="p-4 sm:p-6 space-y-6"><header><p className="text-sm font-semibold text-primary uppercase tracking-wider">Nostr music</p><h1 className="mt-2 text-3xl sm:text-4xl font-bold tracking-tight">Public playlists on Ostrify</h1><p className="mt-2 text-muted-foreground">Playlists shared by Ostrify listeners. Your own library stays separate.</p></header>{!hideStatus && !!discovery?.failedRelayCount && <p role="status" className="text-sm text-muted-foreground">{discovery.failedRelayCount} relay(s) did not respond; showing playlists from the relays that did.</p>}{(discovered.length > RESULTS_PER_PAGE || hasNextPage) && playlistPagination('top')}<div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">{featured.map(playlist => <PublicPlaylistCard key={`${playlist.pubkey}:${playlist.id}`} playlist={playlist} />)}</div>
    {(discovered.length > RESULTS_PER_PAGE || hasNextPage) && playlistPagination('bottom')}
    {paginatedPage && !hasNextPage && discovered.length > 0 && <p role="status" className="text-center text-sm text-muted-foreground">No more playlists to load.</p>}</div>;
  return <section className="space-y-3"><div className="flex items-start justify-between gap-4"><div><h2 className="text-2xl font-bold">Public playlists on Ostrify</h2><p className="text-sm text-muted-foreground">Playlists shared by Ostrify listeners. Your own library stays separate.</p></div><Link to="/music/playlists" className="inline-flex shrink-0 items-center gap-1 text-sm font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary">See all <ChevronRight className="size-4" /></Link></div>{paginatedPage ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">{featured.map(playlist => <PublicPlaylistCard key={`${playlist.pubkey}:${playlist.id}`} playlist={playlist} />)}</div> : <HorizontalCarousel label="Public playlists on Ostrify">{featured.map(playlist => <div key={`${playlist.pubkey}:${playlist.id}`} className="min-w-0 snap-start"><PublicPlaylistCard playlist={playlist} /></div>)}</HorizontalCarousel>}{!hideStatus && !!discovery?.failedRelayCount && <p role="status" className="text-sm text-muted-foreground">{discovery.failedRelayCount} relay(s) did not respond; showing playlists from the relays that did.</p>}</section>
}
