import { usePageParam } from '@/hooks/usePageParam';
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useSeoMeta } from "@unhead/react";
import { Mic, Music2, Radio, Globe2, ChevronLeft, ChevronRight, Play, Search, Heart, Upload } from "lucide-react";
import { usePodcastEpisodes, useNostrPodcastEpisodeFeed, useNostrPodcastShows, useNostrPodcastShow, useNostrPodcastEpisodesForShow, useFountainPodcastShows, usePodcastIndexSearch, usePodcastIndexEpisodes, usePodcastFavorites, usePodcastFavoriteActions, findPodcastShowFavorite, fountainShowFavorite, podcastEpisodeFavorite, isMockPodcastTitle, splitPodcastIndexShows, NOSTR_PODCAST_SHOW_KIND, type PodcastShow, type PodcastIndexMusicShow, type PodcastFavorite } from "@/hooks/usePodcasts";
import { TrackCard } from "@/components/music/TrackCard";
import { TrackArtwork } from "@/components/music/TrackArtwork";
import { TrackList } from "@/components/music/TrackList";
import { QueueActionsMenu } from "@/components/music/QueueActionsMenu";
import { BulkQueueActions, QueueCollectionActions } from "@/components/music/QueueCollectionActions";
import { AddToPlaylistMenu } from "@/components/music/AddToPlaylistMenu";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { Track } from "@/lib/music";
import { genUserName, sanitizeUrl } from "@/lib/sanitize";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { PublishPodcastPanel } from "@/components/music/PublishPodcastPanel";
import { useAuthor } from "@/hooks/useAuthor";
import { usePlayer } from "@/hooks/usePlayer";
import { nip19 } from "nostr-tools";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { audioDetailPath } from "@/lib/audioDetail";
import { SharePageButton } from "@/components/music/SharePageButton";
import { PlayerZapButton } from "@/components/music/PlayerZapButton";
import { fountainShowContentId } from "@/lib/podcastShowIdentity";
import { RESULTS_PER_PAGE } from "@/lib/pagination";

// Upper bound on relay fetches triggered by one "load more" click.
const MAX_LOAD_ATTEMPTS = 25;
// Fountain pages resolve up to 16 show references each with rate-limited lookups,
// so one Next click may only fetch a few batches.
const MAX_FOUNTAIN_PAGE_FETCHES = 3;
import { PageBanner } from "@/components/music/PageBanner";
import { PageStatusBadge, type PageStatusIssue } from "@/components/music/PageStatusBadge";

export function NostrPodcastShowPage() {
  const { pubkey: routePubkey } = useParams<{ pubkey: string }>();
  const pubkey = routePubkey && /^[0-9a-f]{64}$/i.test(routePubkey) ? routePubkey.toLowerCase() : undefined;
  const show = useNostrPodcastShow(pubkey);
  const episodes = useNostrPodcastEpisodesForShow(pubkey);
  const author = useAuthor(pubkey);
  const favorites = usePodcastFavorites();
  const actions = usePodcastFavoriteActions();
  const player = usePlayer();
  const tracks = (episodes.data ?? []).map(track => ({ ...track, artist: show.data?.title ?? track.artist, image: track.image ?? show.data?.image, showId: `nostr:${pubkey}` }));
  const title = show.data?.title ?? tracks[0]?.event?.tags.find(([name]) => name === 'podcast')?.[1] ?? author.data?.metadata?.display_name ?? author.data?.metadata?.name ?? 'Nostr podcast';
  const image = sanitizeUrl(show.data?.image) ?? sanitizeUrl(tracks[0]?.image) ?? sanitizeUrl(author.data?.metadata?.picture);
  const showInfo: PodcastShow | undefined = pubkey ? { id: `nostr:${pubkey}`, pubkey, title, image, description: show.data?.description, source: 'nostr', event: show.data?.event } : undefined;
  const saved = showInfo ? findPodcastShowFavorite(showInfo, favorites.data) : undefined;
  const favorite: PodcastFavorite | undefined = showInfo ? { id: showInfo.id, source: 'nostr', pubkey, title, image } : undefined;
  const showIssues: PageStatusIssue[] = [
    ...(show.isError ? [{ label: "Show details couldn't be loaded" }] : []),
    ...(episodes.isRefetchError && tracks.length > 0 ? [{ label: "Episodes couldn't be refreshed" }] : []),
    ...(episodes.isError && !tracks.length ? [{ label: "Episodes couldn't be loaded from your relays" }] : []),
  ];
  useSeoMeta({ title: `${title} — Ostrify` });
  if (!pubkey) return <main className="p-6"><h1 className="text-2xl font-bold">Podcast show not found</h1><p className="mt-2 text-muted-foreground">This show link is invalid.</p></main>;
  return <main className="space-y-6 p-4 sm:p-6">
    <header className="flex flex-col gap-5 ostrify-detail-hero rounded-2xl p-6 sm:flex-row sm:items-center">
      <TrackArtwork track={{ id: `nostr:${pubkey}`, title, image, kind: 'podcast' }} className="size-32 shrink-0" rounded="rounded-xl" />
      <div className="min-w-0 flex-1"><p className="text-sm font-semibold uppercase tracking-wider text-brand-violet">Nostr podcast show</p><h1 className="mt-2 break-words text-3xl font-bold sm:text-4xl">{title}</h1>{show.data?.description && <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-5 text-muted-foreground">{show.data.description}</p>}<div className="mt-4 flex flex-wrap items-center gap-2"><span className="rounded-full bg-card text-card-foreground"><SharePageButton title={title} pagePath={`/podcasts/show/${pubkey}`} pageType="podcast show" referenceTags={show.data?.event ? [['q', show.data.event.id, '', pubkey]] : [['p', pubkey]]} mentionPubkey={pubkey} mentionName={title} /></span>{favorite && <Button type="button" variant="secondary" size="sm" disabled={!favorites.isEnabled || favorites.isLoading || actions.toggleFavorite.isPending} aria-pressed={!!saved} onClick={() => actions.toggleFavorite.mutate({ favorite: saved ?? favorite, saved: !saved })}><Heart className="size-4" fill={saved ? 'currentColor' : 'none'} />{!favorites.isEnabled ? 'Log in to save' : saved ? 'Saved' : 'Save show'}</Button>}<Link to={`/${nip19.npubEncode(pubkey)}`} className="text-sm font-medium text-primary hover:underline">View publisher profile</Link><PlayerZapButton profilePubkey={pubkey} boost boostagram={{ url: `/podcasts/show/${pubkey}`, title, subtitle: author.data?.metadata?.display_name ?? author.data?.metadata?.name, pubkey, event: show.data?.event }} showLabel className="rounded-full border border-white/15 bg-white/[0.04] hover:bg-white/[0.08]" iconClassName="size-4" /></div></div>
    </header>
    <div className="-mt-2"><PageStatusBadge issues={showIssues} onRetry={() => Promise.all([show.refetch(), episodes.refetch()])} isRetrying={show.isFetching || episodes.isFetching} /></div>
    <section className="space-y-4"><div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-2xl font-bold">Episodes</h2><p className="text-sm text-muted-foreground">Recent playable episodes from this show’s Nostr account. Relay results may be incomplete.</p></div><div className="flex items-center gap-2"><Button type="button" disabled={!tracks.length} onClick={() => player.playQueue(tracks)}><Play className="size-4 fill-current" />Play episodes</Button><QueueCollectionActions tracks={tracks} label={title} /></div></div>
      {episodes.isLoading && !tracks.length ? <div className="space-y-3"><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div> : episodes.isError && !tracks.length ? <div role="alert" className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">Couldn’t check this show’s episodes on your relays. <button type="button" className="font-semibold text-primary underline" onClick={() => void episodes.refetch()}>Try again</button></div> : tracks.length && showInfo ? <PodcastEpisodeList tracks={tracks} show={showInfo} favorites={favorites.data} onToggleFavorite={(item, value) => actions.toggleFavorite.mutate({ favorite: item, saved: value })} onPlayTrack={track => player.playTrack(track)} saving={actions.toggleFavorite.isPending} userLoggedIn={favorites.isEnabled} /> : <div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">No playable episodes were found on the relays that responded. Check your relay settings or refresh.</div>}
      {tracks.length >= 100 && <p className="text-xs text-muted-foreground">Showing up to 100 recent episodes per event type; older episodes may not appear.</p>}
    </section>
  </main>;
}

export function CombinedPodcastEpisodesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedPage = Number(searchParams.get("page") ?? "1");
  const page = Number.isInteger(requestedPage) ? Math.max(requestedPage, 1) : 1;
  const nostrEpisodes = useNostrPodcastEpisodeFeed();
  const fountainQuery = usePodcastEpisodes(120, 120);
  const nostrTracks = useMemo(() => nostrEpisodes.data?.pages.flatMap(batch => batch.tracks) ?? [], [nostrEpisodes.data]);
  const fountainTracks = useMemo(() => (fountainQuery.data ?? []).filter(track => track.source === "fountain"), [fountainQuery.data]);
  const tracks = useMemo(() => {
    const seen = new Set<string>();
    return [...nostrTracks, ...fountainTracks].filter(track => {
      if (seen.has(track.url)) return false;
      seen.add(track.url);
      return true;
    }).sort((left, right) => right.createdAt - left.createdAt);
  }, [fountainTracks, nostrTracks]);
  const isLoading = (nostrEpisodes.isLoading || fountainQuery.isLoading) && tracks.length === 0;
  const isError = nostrEpisodes.isError && fountainQuery.isError;
  const pageCount = Math.max(1, Math.ceil(tracks.length / RESULTS_PER_PAGE));
  const combinedIssues: PageStatusIssue[] = [
    ...(fountainQuery.fountainLookupFailures.length > 0 ? [{ label: `${fountainQuery.fountainLookupFailures.length} Fountain episode lookup${fountainQuery.fountainLookupFailures.length === 1 ? "" : "s"} failed` }] : []),
    ...(nostrEpisodes.isError && fountainTracks.length > 0 ? [{ label: "Nostr episodes couldn't be refreshed" }] : []),
    ...(isError ? [{ label: "Podcast episodes couldn't be loaded" }] : []),
  ];
  const retryCombined = () => Promise.all([
    nostrEpisodes.refetch(),
    fountainQuery.refetch(),
    fountainQuery.retryFountainLookups(),
  ]);

  useSeoMeta({ title: "Podcast episodes — Ostrify" });
  useEffect(() => {
    if (!isLoading && searchParams.get("page") && page > pageCount && !nostrEpisodes.hasNextPage) {
      setSearchParams(pageCount === 1 ? {} : { page: String(pageCount) }, { replace: true });
    }
  }, [isLoading, nostrEpisodes.hasNextPage, page, pageCount, searchParams, setSearchParams]);

  const loadEpisodePage = async (requiredCount: number) => {
    if (nostrEpisodes.isFetchingNextPage) return false;
    let loadedTracks = tracks;
    let hasMore = nostrEpisodes.hasNextPage;
    while (loadedTracks.length < requiredCount && hasMore) {
      const result = await nostrEpisodes.fetchNextPage();
      if (result.isFetchNextPageError) break;
      const nextNostrTracks = result.data?.pages.flatMap(batch => batch.tracks) ?? [];
      const byUrl = new Map([...nextNostrTracks, ...fountainTracks].map(track => [track.url, track]));
      loadedTracks = [...byUrl.values()].sort((left, right) => right.createdAt - left.createdAt);
      hasMore = Boolean(result.hasNextPage);
    }
    return loadedTracks.length >= requiredCount || (!hasMore && loadedTracks.length > requiredCount - RESULTS_PER_PAGE);
  };

  return <main className="space-y-6 p-4 sm:p-6">

    <header>
      <p className="text-sm font-semibold uppercase tracking-wider text-primary">Nostr + Fountain.fm</p>
      <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">Podcast episodes</h1>
      <p className="mt-2 text-muted-foreground">Recent playable episodes from Nostr and Fountain.fm, combined and ordered by publish date.</p>
      <PageStatusBadge className="mt-4" showRelaySettingsLink issues={combinedIssues} onRetry={retryCombined} isRetrying={nostrEpisodes.isFetching || fountainQuery.isFetching || fountainQuery.isRetryingFountainLookups} />
    </header>
    {fountainQuery.fountainLookupFailures.length > 0 && <FountainLookupStatus item="episode" count={fountainQuery.fountainLookupFailures.length} summary={fountainQuery.fountainLookupFailureSummary} isRetrying={fountainQuery.isRetryingFountainLookups} onRetry={() => fountainQuery.retryFountainLookups()} hasResults={fountainTracks.length > 0} />}
    {nostrEpisodes.isError && fountainTracks.length > 0 && <p role="status" className="text-sm text-muted-foreground">Nostr episodes couldn’t be refreshed; available Fountain results are shown. <button type="button" className="underline" onClick={() => void nostrEpisodes.refetch()}>Retry Nostr</button></p>}
    {isError && <p role="alert" className="text-sm text-destructive">Couldn’t load podcast episodes. <button type="button" className="underline" onClick={() => { void nostrEpisodes.refetch(); void fountainQuery.refetch(); }}>Try again</button></p>}
    {!isLoading && !isError && !tracks.length && !nostrEpisodes.hasNextPage
      ? <div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">No playable podcast episodes were found on your relays.</div>
      : <TrackList
          tracks={tracks}
          isLoading={isLoading && tracks.length === 0}
          page={page}
          onPageChange={nextPage => setSearchParams(nextPage <= 1 ? {} : { page: String(nextPage) })}
          hasMore={nostrEpisodes.hasNextPage}
          isLoadingMore={nostrEpisodes.isFetchingNextPage}
          onLoadMore={loadEpisodePage}
          emptyMessage="No playable podcast episodes were found on your relays."
        />}
  </main>;
}

export function PodcastBrowsePage({ type }: { type: "shows" | "episodes" }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedPage = Number(searchParams.get("page") ?? "1");
  const page = Number.isInteger(requestedPage) ? Math.max(requestedPage, 1) : 1;
  const favorites = usePodcastFavorites();
  const favoriteActions = usePodcastFavoriteActions();
  // Only the route's own list runs, so the shows page doesn't load episodes and the episodes page doesn't load shows.
  const showsQuery = useNostrPodcastShows(type === "shows");
  const episodesQuery = useNostrPodcastEpisodeFeed(type === "episodes");
  const shows = useMemo(() => [...new Map(showsQuery.data.map(show => [show.id, show])).values()].sort((a, b) => (b.episodeCount ?? 0) - (a.episodeCount ?? 0) || a.title.localeCompare(b.title)), [showsQuery.data]);
  const tracks = useMemo(() => {
    const seen = new Set<string>();
    return (episodesQuery.data?.pages.flatMap(batch => batch.tracks) ?? []).filter(track => {
      if (seen.has(track.url)) return false;
      seen.add(track.url);
      return true;
    });
  }, [episodesQuery.data]);
  const itemsCount = type === "shows" ? shows.length : tracks.length;
  const pageSize = RESULTS_PER_PAGE;
  const hasMorePages = type === "shows" ? showsQuery.hasNextPage : episodesQuery.hasNextPage;
  const pageCount = Math.max(1, Math.ceil(itemsCount / pageSize));
  const effectivePage = Math.min(page, pageCount + (hasMorePages ? 1 : 0));
  const visibleShows = type === "shows" ? shows.slice((effectivePage - 1) * pageSize, effectivePage * pageSize) : [];
  const isLoading = type === "shows" ? showsQuery.isLoading : episodesQuery.isLoading;
  const isError = type === "shows" ? showsQuery.isError : episodesQuery.isError;
  const hasNextPage = type === "shows" ? showsQuery.hasNextPage : episodesQuery.hasNextPage;
  const isFetchingNextPage = type === "shows" ? showsQuery.isFetchingNextPage : episodesQuery.isFetchingNextPage;
  const title = type === "shows" ? "Top Nostr shows" : "All Nostr episodes";
  const browseIssues: PageStatusIssue[] = type === "shows"
    ? [
        ...(showsQuery.incompleteRelays > 0 ? [{ label: `${showsQuery.incompleteRelays} relay${showsQuery.incompleteRelays === 1 ? "" : "s"} didn't respond` }] : []),
        ...(showsQuery.isError && !shows.length ? [{ label: "Nostr shows couldn't be loaded" }] : []),
        ...(showsQuery.isRefetchError || showsQuery.isFetchNextPageError ? [{ label: "Some Nostr shows couldn't be refreshed" }] : []),
      ]
    : [
        ...(tracks.length > 0 && (episodesQuery.data?.pages.some(batch => (batch.incompleteRelays ?? 0) > 0) ?? false) ? [{ label: "Some relays didn't respond" }] : []),
        ...(episodesQuery.isError && !tracks.length ? [{ label: "Nostr episodes couldn't be loaded" }] : []),
        ...(episodesQuery.isRefetchError || episodesQuery.isFetchNextPageError ? [{ label: "Some Nostr episodes couldn't be refreshed" }] : []),
      ];

  useSeoMeta({ title: `${title} — Podcasts — Ostrify` });
  useEffect(() => {
    if (!hasNextPage && searchParams.get("page") && page > pageCount) setSearchParams({ page: String(pageCount) }, { replace: true });
  }, [hasNextPage, page, pageCount, searchParams, setSearchParams]);

  const nextPage = async () => {
    if (itemsCount > effectivePage * pageSize) {
      setSearchParams({ page: String(effectivePage + 1) });
      return;
    }
    if (!hasNextPage || isFetchingNextPage) return;
    let count = itemsCount;
    let more: boolean = hasNextPage;
    // Hard cap on fetches per click, so a misbehaving relay can't keep this loop running.
    for (let attempts = 0; count <= effectivePage * pageSize && more && attempts < MAX_LOAD_ATTEMPTS; attempts++) {
      if (type === "shows") {
        const result = await showsQuery.fetchNextPage();
        if (result.isFetchNextPageError) break;
        const uniqueShows = [...new Map((result.data?.pages.flatMap(batch => batch.shows).filter(show => !isMockPodcastTitle(show.title)) ?? []).map(show => [show.id, show])).values()];
        count = uniqueShows.length;
        more = Boolean(result.hasNextPage);
      } else {
        const result = await episodesQuery.fetchNextPage();
        if (result.isFetchNextPageError) break;
        const uniqueTracks = [...new Map((result.data?.pages.flatMap(batch => batch.tracks) ?? []).map(track => [track.url, track])).values()];
        count = uniqueTracks.length;
        more = Boolean(result.hasNextPage);
      }
    }
    if (count > effectivePage * pageSize) setSearchParams({ page: String(effectivePage + 1) });
  };

  const loadEpisodePage = async (requiredCount: number) => {
    if (episodesQuery.isFetchingNextPage) return false;
    let count = tracks.length;
    let more: boolean = episodesQuery.hasNextPage;
    for (let attempts = 0; count < requiredCount && more && attempts < MAX_LOAD_ATTEMPTS; attempts++) {
      const result = await episodesQuery.fetchNextPage();
      if (result.isFetchNextPageError) break;
      count = [...new Set((result.data?.pages.flatMap(batch => batch.tracks) ?? []).map(track => track.url))].length;
      more = Boolean(result.hasNextPage);
    }
    return count >= requiredCount;
  };

  const paginationNav = (position: "top" | "bottom") => <nav aria-label={`${type} pagination ${position}`} className={`flex flex-wrap items-center justify-between gap-3 ${position === "top" ? "border-y py-3" : "border-t py-3"}`}><Button type="button" variant="outline" onClick={() => setSearchParams(effectivePage === 2 ? {} : { page: String(effectivePage - 1) })} disabled={effectivePage <= 1}><ChevronLeft className="size-4" /> Previous</Button><p aria-live="polite" className="text-sm text-muted-foreground">Page {effectivePage}{!hasNextPage && <span> of {pageCount}</span>} <span className="hidden sm:inline">· {itemsCount} {type} {hasNextPage ? 'loaded' : 'total'}</span></p><Button type="button" variant="outline" onClick={() => void nextPage()} disabled={!hasNextPage && effectivePage >= pageCount || isFetchingNextPage}>{isFetchingNextPage ? "Loading…" : "Next →"}</Button></nav>;

  return <div className="p-4 sm:p-6 space-y-6">

    <header><p className="text-sm font-semibold text-primary uppercase tracking-wider">Nostr podcasts</p><h1 className="mt-2 text-3xl sm:text-4xl font-bold tracking-tight">{title}</h1><p className="mt-2 text-muted-foreground">{type === "shows" ? "Shows discovered from NIP-F4 episodes and podcast metadata on your read relays, ordered by episode references." : "Recent playable podcast episodes discovered from your read relays."}</p>
      <PageStatusBadge className="mt-4" showRelaySettingsLink issues={browseIssues} onRetry={() => (type === "shows" ? showsQuery.refetch() : episodesQuery.refetch())} isRetrying={type === "shows" ? showsQuery.isFetching : episodesQuery.isFetching} /></header>
    {isLoading && itemsCount === 0 && (type === "shows" ? <ShowSkeletonGrid /> : <TrackSkeletonGrid />)}
    {((type === "shows" ? showsQuery.data.length > 0 && showsQuery.isRefetchError : tracks.length > 0 && episodesQuery.isRefetchError) || (type === "shows" ? showsQuery.data.length > 0 && showsQuery.isFetchNextPageError : tracks.length > 0 && episodesQuery.isFetchNextPageError)) && <p role="status" className="text-sm text-muted-foreground">Some relay results could not be refreshed. Previously loaded results are still shown. <button type="button" className="underline" onClick={() => void (type === "shows" ? showsQuery.refetch() : episodesQuery.refetch())}>Retry</button></p>}
    {isError && !itemsCount && <p role="alert" className="text-sm text-destructive">Couldn’t load Nostr {type}. <button type="button" className="underline" onClick={() => void (type === "shows" ? showsQuery.refetch() : episodesQuery.refetch())}>Try again</button></p>}
    {!isLoading && !isError && !itemsCount && !hasNextPage && <div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">No Nostr {type} were found on your read relays.</div>}
    {itemsCount === 0 && hasNextPage && <div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">No Nostr {type} in the batches loaded so far. Continue to search older relay results.</div>}
    {(itemsCount > 0 || hasNextPage) && <>{type === "episodes" && tracks.length > 0 && <TrackList tracks={tracks} page={page} onPageChange={nextPageNumber => setSearchParams(nextPageNumber === 1 ? {} : { page: String(nextPageNumber) })} hasMore={hasNextPage} isLoadingMore={isFetchingNextPage} onLoadMore={loadEpisodePage} />}{type === "shows" && visibleShows.length > 0 && <>{paginationNav("top")}<div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">{visibleShows.map(show => <ShowCard key={show.id} show={show} tracks={[]} favorites={favorites.data} onToggleFavorite={(favorite, saved) => favoriteActions.toggleFavorite.mutate({ favorite, saved })} userLoggedIn={favorites.isEnabled} />)}</div>{paginationNav("bottom")}</>}
    </>}
  </div>;
}

export function FountainBrowsePage({ type }: { type: "shows" | "episodes" }) {
  return type === "shows" ? <FountainShowsPage /> : <FountainEpisodesPage />;
}

function FountainShowsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedPage = Number(searchParams.get("page") ?? "1");
  const page = Number.isInteger(requestedPage) ? Math.max(requestedPage, 1) : 1;
  const showsQuery = useFountainPodcastShows();
  const favorites = usePodcastFavorites();
  const favoriteActions = usePodcastFavoriteActions();
  const shows = showsQuery.data.filter(show => show.feedUrl && show.feedGuid);
  const pageCount = Math.max(1, Math.ceil(shows.length / RESULTS_PER_PAGE));
  const visibleShows = shows.slice((page - 1) * RESULTS_PER_PAGE, page * RESULTS_PER_PAGE);

  const showsIssues: PageStatusIssue[] = [
    ...(showsQuery.lookupFailures.length > 0 ? [{ label: `${showsQuery.lookupFailures.length} Fountain show lookup${showsQuery.lookupFailures.length === 1 ? "" : "s"} failed` }] : []),
    ...(showsQuery.isError && !shows.length ? [{ label: "Fountain RSS shows couldn't be loaded" }] : []),
  ];
  const retryShows = () => Promise.all([
    showsQuery.refetch(),
    showsQuery.retryFountainShowLookups(),
  ]);

  useSeoMeta({ title: "Fountain RSS shows — Podcasts — Ostrify" });
  useEffect(() => {
    if (!showsQuery.hasNextPage && searchParams.get("page") && page > pageCount) setSearchParams({ page: String(pageCount) }, { replace: true });
  }, [page, pageCount, searchParams, setSearchParams, showsQuery.hasNextPage]);

  const nextPage = async () => {
    if (shows.length > page * RESULTS_PER_PAGE) {
      setSearchParams({ page: String(page + 1) });
      return;
    }
    if (!showsQuery.hasNextPage || showsQuery.isFetchingNextPage) return;
    let count = shows.length;
    let hasMore: boolean = showsQuery.hasNextPage;
    for (let attempts = 0; count <= page * RESULTS_PER_PAGE && hasMore && attempts < MAX_FOUNTAIN_PAGE_FETCHES; attempts++) {
      const result = await showsQuery.fetchNextPage();
      if (result.isFetchNextPageError) break;
      const allShows = result.data?.pages.flatMap(batch => batch.shows) ?? [];
      count = [...new Map(allShows.filter(show => show.feedUrl && show.feedGuid).map(show => [show.id, show])).values()].length;
      hasMore = Boolean(result.hasNextPage);
    }
    if (count > page * RESULTS_PER_PAGE) setSearchParams({ page: String(page + 1) });
  };

  const canGoNext = showsQuery.hasNextPage || page < pageCount;
  const pagination = (position: "top" | "bottom") => <nav aria-label={`Fountain RSS show pagination ${position}`} className={`flex flex-wrap items-center justify-between gap-3 ${position === "top" ? "border-y py-3" : "border-t py-3"}`}><Button type="button" variant="outline" onClick={() => setSearchParams(page === 2 ? {} : { page: String(page - 1) })} disabled={page <= 1 || showsQuery.isFetchingNextPage}><ChevronLeft className="size-4" /> Previous</Button><p aria-live="polite" className="text-sm text-muted-foreground">Page {page}{!showsQuery.hasNextPage && <span> of {pageCount}</span>} <span className="hidden sm:inline">· {shows.length} shows {showsQuery.hasNextPage ? "loaded" : "total"}</span></p><Button type="button" variant="outline" onClick={() => void nextPage()} disabled={!canGoNext || showsQuery.isFetchingNextPage}>{showsQuery.isFetchingNextPage ? "Loading…" : "Next →"}</Button></nav>;

  return <main className="space-y-6 p-4 sm:p-6">

    <header><p className="text-sm font-semibold uppercase tracking-wider text-primary">Fountain.fm</p><h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">Fountain RSS shows</h1><p className="mt-2 text-muted-foreground">Shows found through Nostr references with a public Fountain RSS feed.</p>
      <PageStatusBadge className="mt-4" issues={showsIssues} onRetry={retryShows} isRetrying={showsQuery.isFetching || showsQuery.isRetryingFountainLookups} /></header>
    {showsQuery.lookupFailures.length > 0 && <FountainLookupStatus item="show" count={showsQuery.lookupFailures.length} summary={showsQuery.fountainLookupFailureSummary} isRetrying={showsQuery.isRetryingFountainLookups} onRetry={() => showsQuery.retryFountainShowLookups()} hasResults={shows.length > 0} />}
    {showsQuery.isResolvingFountainShows && shows.length > 0 && <p role="status" className="text-sm text-muted-foreground">Loading more Fountain show references…</p>}
    {showsQuery.isLoading && !shows.length && <ShowSkeletonGrid />}
    {showsQuery.isError && !shows.length && <p role="alert" className="text-sm text-destructive">Couldn’t load Fountain shows. <button type="button" className="underline" onClick={() => void showsQuery.refetch()}>Try again</button></p>}
    {!showsQuery.isLoading && !showsQuery.isError && !shows.length && !showsQuery.hasNextPage && !showsQuery.lookupFailures.length && <div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">No Fountain RSS shows were found on your read relays.</div>}
    {!showsQuery.isLoading && !showsQuery.isError && !shows.length && showsQuery.hasNextPage && <div className="rounded-xl border border-dashed p-8 text-center"><p className="text-muted-foreground">No Fountain RSS shows were found in the batches loaded so far.</p><Button type="button" variant="outline" className="mt-4" disabled={showsQuery.isFetchingNextPage} onClick={() => void nextPage()}>{showsQuery.isFetchingNextPage ? "Loading…" : "Load more Fountain shows"}</Button></div>}
    {shows.length > 0 && <>{pagination("top")}<div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">{visibleShows.map(show => <ShowCard key={show.id} show={show} tracks={[]} favorites={favorites.data} onToggleFavorite={(favorite, saved) => favoriteActions.toggleFavorite.mutate({ favorite, saved })} userLoggedIn={favorites.isEnabled} />)}</div>{pagination("bottom")}</>}
  </main>;
}

function FountainEpisodesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedPage = Number(searchParams.get("page") ?? "1");
  const page = Number.isInteger(requestedPage) ? Math.max(requestedPage, 1) : 1;
  const [episodeLimit, setEpisodeLimit] = useState(() => Math.min(Math.max(RESULTS_PER_PAGE, page * RESULTS_PER_PAGE), 120));
  const [pendingPage, setPendingPage] = useState<number | null>(null);
  const [exhausted, setExhausted] = useState(false);
  const episodes = usePodcastEpisodes(120, episodeLimit);
  const tracks = (episodes.data ?? []).filter(track => track.source === "fountain");
  const pageCount = Math.max(1, Math.ceil(tracks.length / RESULTS_PER_PAGE));
  const visibleTracks = tracks.slice((page - 1) * RESULTS_PER_PAGE, page * RESULTS_PER_PAGE);

  const episodeIssues: PageStatusIssue[] = [
    ...(episodes.fountainLookupFailures.length > 0 ? [{ label: `${episodes.fountainLookupFailures.length} Fountain episode lookup${episodes.fountainLookupFailures.length === 1 ? "" : "s"} failed` }] : []),
    ...(episodes.isError && !tracks.length ? [{ label: "Fountain episodes couldn't be loaded" }] : []),
  ];
  const retryEpisodes = () => Promise.all([
    episodes.refetch(),
    episodes.retryFountainLookups(),
  ]);

  useSeoMeta({ title: "Latest Fountain episodes — Podcasts — Ostrify" });
  useEffect(() => {
    if (pendingPage === null || episodes.isFetching) return;
    if (tracks.length < episodeLimit || episodeLimit >= 120) setExhausted(true);
    setSearchParams({ page: String(Math.min(pendingPage, Math.max(1, Math.ceil(tracks.length / RESULTS_PER_PAGE)))) });
    setPendingPage(null);
  }, [episodeLimit, episodes.isFetching, pendingPage, setSearchParams, tracks.length]);
  useEffect(() => {
    if (!episodes.isFetching && tracks.length < episodeLimit) setExhausted(true);
  }, [episodeLimit, episodes.isFetching, tracks.length]);
  useEffect(() => {
    if (page > pageCount && exhausted) setSearchParams({ page: String(pageCount) }, { replace: true });
  }, [exhausted, page, pageCount, setSearchParams]);

  const nextPage = () => {
    if (tracks.length > page * RESULTS_PER_PAGE) {
      setSearchParams({ page: String(page + 1) });
      return;
    }
    if (episodes.isFetching || episodeLimit >= 120 || exhausted) return;
    setPendingPage(page + 1);
    setEpisodeLimit(limit => Math.min(limit + RESULTS_PER_PAGE, 120));
  };
  const pagination = (position: "top" | "bottom") => <nav aria-label={`Latest Fountain episodes pagination ${position}`} className={`flex flex-wrap items-center justify-between gap-3 ${position === "top" ? "border-y py-3" : "border-t py-3"}`}><Button type="button" variant="outline" onClick={() => setSearchParams(page === 2 ? {} : { page: String(page - 1) })} disabled={page <= 1 || episodes.isFetching}><ChevronLeft className="size-4" /> Previous</Button><p aria-live="polite" className="text-sm text-muted-foreground">Page {page}{exhausted && <span> of {pageCount}</span>} <span className="hidden sm:inline">· {tracks.length} episodes loaded</span></p><Button type="button" variant="outline" onClick={nextPage} disabled={episodes.isFetching || exhausted && page * RESULTS_PER_PAGE >= tracks.length}>{episodes.isFetching && pendingPage !== null ? "Loading…" : "Next →"}</Button></nav>;

  return <main className="space-y-6 p-4 sm:p-6">

    <header><p className="text-sm font-semibold uppercase tracking-wider text-primary">Fountain.fm</p><h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">Latest Fountain episodes</h1><p className="mt-2 text-muted-foreground">Fountain episodes currently referenced on Nostr.</p>
      <PageStatusBadge className="mt-4" issues={episodeIssues} onRetry={retryEpisodes} isRetrying={episodes.isFetching || episodes.isRetryingFountainLookups} /></header>
    {episodes.fountainLookupFailures.length > 0 && <FountainLookupStatus item="episode" count={episodes.fountainLookupFailures.length} summary={episodes.fountainLookupFailureSummary} isRetrying={episodes.isRetryingFountainLookups} onRetry={() => episodes.retryFountainLookups()} hasResults={tracks.length > 0} />}
    {episodes.isResolvingFountainReferences && tracks.length > 0 && <p role="status" className="text-sm text-muted-foreground">Resolving more Fountain episode references…</p>}
    {episodes.isLoading && !tracks.length && <TrackSkeletonGrid />}
    {episodes.isError && !tracks.length && <p role="alert" className="text-sm text-destructive">Couldn’t load podcast episodes. <button type="button" className="underline" onClick={() => void episodes.refetch()}>Try again</button></p>}
    {!episodes.isLoading && !episodes.isError && !tracks.length && exhausted && !episodes.fountainLookupFailures.length && <div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">No Fountain-linked episodes were found in the relays currently loaded.</div>}
    {tracks.length > 0 && <>{pagination("top")}<div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">{visibleTracks.map(track => <TrackCard key={track.id} track={track} showPlaylistAction showLikeAction />)}</div>{pagination("bottom")}</>}
  </main>;
}

const PodcastsPage = () => {
  useSeoMeta({ title: "Podcasts — Ostrify" });
  const [searchParams, setSearchParams] = useSearchParams();
  const initialSource = searchParams.get("source");
  const { user, metadata } = useCurrentUser();
  const [source, setSource] = useState<"nostr" | "fountain" | "directory" | "publish">(initialSource === "directory" ? "directory" : initialSource === "fountain" ? "fountain" : initialSource === "publish" ? "publish" : "nostr");
  const episodes = usePodcastEpisodes(120, 20, source === "fountain");
  const nostrShows = useNostrPodcastShows(source === "nostr");
  const fountainShows = useFountainPodcastShows(source === "fountain");
  const fountainRssShows = (fountainShows.data ?? []).filter(show => show.feedUrl && show.feedGuid);
  const fountainTracks = (episodes.data ?? []).filter(track => track.source === "fountain");
  const player = usePlayer();
  const nostrEpisodes = useNostrPodcastEpisodeFeed(source === "nostr");
  const [viewAllSource, setViewAllSource] = useState<"nostr" | "fountain" | null>(null);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [nostrCatalogSearch, setNostrCatalogSearch] = useState("");
  const [fountainCatalogSearch, setFountainCatalogSearch] = useState("");
  const [selectedShow, setSelectedShow] = useState<PodcastShow | null>(null);
  const podcastSearch = usePodcastIndexSearch(debouncedSearch, source === "directory");
  const selectedIndexShowId = searchParams.get("show");
  const cachedPodcastSearches = useQueryClient();
  const selectedIndexShow = useMemo(() => {
    if (!selectedIndexShowId) return null;
    const cachedShow = cachedPodcastSearches.getQueryCache().getAll()
      .filter(entry => entry.queryKey[0] === "podcast-index" && entry.queryKey[1] === "search")
      .flatMap(entry => Array.isArray(entry.state.data) ? entry.state.data.filter((show): show is PodcastShow => !!show && typeof show === "object" && "id" in show) : [])
      .find(show => show.id === selectedIndexShowId);
    if (cachedShow) return cachedShow;
    const feedId = /^podcast-index:(\d+)$/.exec(selectedIndexShowId)?.[1];
    return feedId ? { id: selectedIndexShowId, feedId: Number(feedId), title: 'Podcast show', source: 'podcast-index' as const } : null;
  }, [cachedPodcastSearches, selectedIndexShowId]);
  const podcastFavorites = usePodcastFavorites();
  const podcastFavoriteActions = usePodcastFavoriteActions();
  const favoriteShowSelection = searchParams.get("show") ? podcastFavorites.data.find(item => item.id === searchParams.get("show") && !item.episode) : undefined;
  const activeShow = selectedShow ?? (favoriteShowSelection ? favoriteSelectionToShow(favoriteShowSelection) : null) ?? selectedIndexShow;
  const directoryEpisodes = usePodcastIndexEpisodes(activeShow?.feedId, activeShow?.feedUrl, activeShow?.title, source === "directory" && !!activeShow, activeShow?.lightningAddress);
  const relayedNostrTracks = (nostrEpisodes.data?.pages.flatMap(batch => batch.tracks) ?? []).filter(track => track.kind === "podcast");
  const nostrTracks = relayedNostrTracks;
  const [nostrPage, setNostrPage] = usePageParam('npage');
  const nostrPageRef = useRef(nostrPage);
  const updateNostrPage = (nextPage: number) => { nostrPageRef.current = nextPage; setNostrPage(nextPage); };
  const loadNostrEpisodePage = async (requiredCount: number) => {
    if (nostrEpisodes.isFetchingNextPage) return false;
    let loaded = relayedNostrTracks.length;
    let hasMore = nostrEpisodes.hasNextPage;
    while (loaded < requiredCount && hasMore) {
      const result = await nostrEpisodes.fetchNextPage();
      if (result.isFetchNextPageError) break;
      loaded = (result.data?.pages.flatMap(batch => batch.tracks) ?? []).filter(track => track.kind === "podcast").length;
      hasMore = Boolean(result.hasNextPage);
    }
    if (loaded >= requiredCount) updateNostrPage(nostrPageRef.current + 1);
    return false;
  };
  const nostrTrackPageCount = Math.max(1, Math.ceil(relayedNostrTracks.length / RESULTS_PER_PAGE));
  const nostrTrackPage = Math.min(nostrPage, nostrTrackPageCount + (nostrEpisodes.hasNextPage ? 1 : 0));
  const mainPageIssues = usePodcastPageIssues({ source, nostrShows, nostrEpisodes, fountainShows, fountainEpisodes: episodes });
  const mainPageRetrying = source === "nostr"
    ? nostrShows.isFetching || nostrEpisodes.isFetching
    : source === "fountain" ? fountainShows.isFetching || episodes.isFetching || fountainShows.isRetryingFountainLookups || episodes.isRetryingFountainLookups : false;
  const retryMainPage = () => {
    if (source === "nostr") return Promise.all([nostrShows.refetch(), nostrEpisodes.refetch()]);
    if (source === "fountain") return Promise.all([
      fountainShows.refetch(),
      episodes.refetch(),
      fountainShows.retryFountainShowLookups(),
      episodes.retryFountainLookups(),
    ]);
    return Promise.resolve();
  };
  const selectedTracks = source === "nostr" ? nostrTracks : fountainTracks;
  const selectedTracksLoading = source === "nostr" ? nostrEpisodes.isLoading : source === "fountain" && episodes.isLoading;
  const selectedTracksError = source === "nostr" ? nostrEpisodes.isError : source === "fountain" && episodes.isError;
  const nostrShowList = nostrShows.data ?? [];
  const normalizedNostrCatalogSearch = nostrCatalogSearch.trim().toLocaleLowerCase();
  const filteredNostrShows = normalizedNostrCatalogSearch
    ? nostrShowList.filter(show => `${show.title} ${show.publisher ?? ""} ${show.description ?? ""}`.toLocaleLowerCase().includes(normalizedNostrCatalogSearch))
    : nostrShowList;
  const normalizedFountainCatalogSearch = fountainCatalogSearch.trim().toLocaleLowerCase();
  const filteredFountainShows = normalizedFountainCatalogSearch
    ? fountainRssShows.filter(show => `${show.title} ${show.publisher ?? ""} ${show.description ?? ""}`.toLocaleLowerCase().includes(normalizedFountainCatalogSearch))
    : fountainRssShows;
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 350);
    return () => clearTimeout(timer);
  }, [search]);
  useEffect(() => { if (nostrPage > nostrTrackPageCount + (nostrEpisodes.hasNextPage ? 1 : 0)) updateNostrPage(nostrTrackPageCount); }, [nostrPage, nostrTrackPageCount, nostrEpisodes.hasNextPage]);
  const perShowEpisodes = useMemo(() => {
    const grouped = new Map<string, Track[]>();
    for (const episode of selectedTracks) {
      const showId = episode.showId ?? `nostr:${episode.pubkey}`;
      const list = grouped.get(showId) ?? [];
      list.push(episode);
      grouped.set(showId, list);
    }
    return grouped;
  }, [selectedTracks]);

  return (
    <div className="p-4 sm:p-6 space-y-8">
      <PageBanner artwork="/genres/podcasts.webp" className="bg-gradient-to-br from-fuchsia-900 via-purple-950 to-card">
        <p className="flex items-center gap-2 text-sm uppercase tracking-wider font-semibold text-fuchsia-200"><Mic className="size-4" /> Podcasts on Ostrify</p>
        <h1 className="text-4xl sm:text-5xl font-bold tracking-tight mt-3">Podcasts</h1>
        <p className="mt-3 text-muted-foreground max-w-2xl">Browse Nostr podcasts or search the Podcast Index directory for shows from across the open podcast ecosystem.</p>
        {source !== "directory" && source !== "publish" && <PageStatusBadge className="mt-4" showRelaySettingsLink issues={mainPageIssues} count={mainPageIssues.length} onRetry={retryMainPage} isRetrying={mainPageRetrying} />}
      </PageBanner>

      <Tabs value={source} onValueChange={(value) => { if (value === "nostr" || value === "fountain" || value === "directory" || (value === "publish" && user)) { setSource(value as typeof source); setSearchParams(value === "nostr" || value === "publish" ? {} : { source: value }); setViewAllSource(null); setSelectedShow(null); } }}>
        <TabsList className={`grid h-auto w-full max-w-2xl ${user ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3"} gap-1`}>
          <TabsTrigger value="nostr"><Radio className="size-4" /> Nostr podcasts</TabsTrigger>
          <TabsTrigger value="fountain"><Globe2 className="size-4" /> Fountain.fm</TabsTrigger>
          <TabsTrigger value="directory"><Search className="size-4" /> Discover podcasts</TabsTrigger>
          {user && <TabsTrigger value="publish" className="publish-cta gap-1.5 px-3.5"><Upload className="size-4" /> Publish</TabsTrigger>}
        </TabsList>

        <TabsContent value="directory" className="mt-6 space-y-8">
          {activeShow ? <PodcastIndexShow show={activeShow} tracks={directoryEpisodes.data ?? []} isLoading={directoryEpisodes.isLoading} isError={directoryEpisodes.isError} onRetry={() => directoryEpisodes.refetch()} onPlay={() => { if (directoryEpisodes.data?.length) player.playQueue(directoryEpisodes.data); }} onPlayTrack={track => player.playTrack(track)} favorites={podcastFavorites.data} onToggleFavorite={(favorite, saved) => podcastFavoriteActions.toggleFavorite.mutate({ favorite, saved })} saving={podcastFavoriteActions.toggleFavorite.isPending} userLoggedIn={podcastFavorites.isEnabled} /> : <section className="space-y-4">
            <div><h2 className="text-2xl font-bold">Search podcasts</h2><p className="text-sm text-muted-foreground">Find shows in the Podcast Index directory and browse their latest episodes.</p></div>
            <div className="relative max-w-xl"><Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><Input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search shows, hosts, and topics" aria-label="Search podcasts" maxLength={120} className="pl-10" /></div>
            {search.trim().length < 2 ? <div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">Enter at least two characters to search the podcast directory.</div> : ((podcastSearch.isLoading || debouncedSearch !== search.trim()) && !podcastSearch.data?.length) ? <ShowSkeletonGrid /> : podcastSearch.isError && !podcastSearch.data?.length ? <p role="alert" className="text-sm text-destructive">Couldn’t search Podcast Index: {podcastSearch.error.message}. <button type="button" className="underline" onClick={() => void podcastSearch.refetch()}>Try again</button></p> : podcastSearch.data?.length ? <PodcastIndexDirectoryResults shows={podcastSearch.data} onSelectShow={setSelectedShow} /> : <div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">No shows found. Try another search.</div>}
          </section>}
        </TabsContent>

        <TabsContent value={source === "directory" || source === "publish" ? "catalog-hidden" : source} className="mt-6 space-y-8">
          {viewAllSource ? (
            <ShowCatalog
              key={viewAllSource}
              favorites={podcastFavorites.data}
              onToggleFavorite={(favorite, saved) => podcastFavoriteActions.toggleFavorite.mutate({ favorite, saved })}
              userLoggedIn={podcastFavorites.isEnabled}
              source={viewAllSource}
              shows={viewAllSource === "nostr" ? nostrShows.data ?? [] : fountainRssShows}
              isLoading={viewAllSource === "nostr" ? nostrShows.isLoading && !(nostrShows.data?.length ?? 0) : fountainShows.isLoading && !(fountainShows.data?.length ?? 0)}
              error={viewAllSource === "nostr" ? nostrShows.isError : fountainShows.isError}
              onLoadMore={() => void (viewAllSource === "nostr" ? nostrShows.fetchNextPage() : fountainShows.fetchNextPage())}
              hasMore={viewAllSource === "nostr" ? nostrShows.hasNextPage : fountainShows.hasNextPage}
              isLoadingMore={viewAllSource === "nostr" ? nostrShows.isFetchingNextPage : fountainShows.isFetchingNextPage}
              loadMoreError={viewAllSource === "nostr" ? nostrShows.isFetchNextPageError : fountainShows.isFetchNextPageError}
              loadMoreLoading={viewAllSource === "fountain" && fountainShows.isFetching}
              lookupFailures={viewAllSource === "fountain" ? fountainShows.lookupFailures.length : 0}
              retryingLookups={viewAllSource === "fountain" && fountainShows.isRetryingFountainLookups}
              onRetryLookups={() => void fountainShows.retryFountainShowLookups()}
            />
          ) : (
            <>
              {source === "fountain" && <section className="space-y-4">
                <div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-2xl font-bold">Fountain RSS shows</h2><p className="text-sm text-muted-foreground">Shows found through Nostr references with a public Fountain RSS feed.</p></div><Button asChild variant="outline"><Link to="/podcasts/fountain/shows">See all</Link></Button></div>
                <div className="relative max-w-xl"><Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><Input value={fountainCatalogSearch} onChange={event => setFountainCatalogSearch(event.target.value)} placeholder="Search Fountain shows" aria-label="Search Fountain.fm shows" maxLength={120} className="pl-10" /></div>
                {fountainShows.isError && !fountainShows.data?.length && <p role="alert" className="text-sm text-destructive">Couldn’t load Fountain shows. <button className="underline" onClick={() => void fountainShows.refetch()}>Try again</button></p>}
                {fountainShows.isResolvingFountainShows && fountainRssShows.length > 0 && <p role="status" className="text-sm text-muted-foreground">Loading more Fountain show references…</p>}
                {fountainShows.isLoading && !fountainShows.data?.length ? <ShowSkeletonGrid /> : filteredFountainShows.length ? <><div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">{(normalizedFountainCatalogSearch ? filteredFountainShows : filteredFountainShows.slice(0, 8)).map(show => <ShowCard key={show.id} show={show} tracks={[]} favorites={podcastFavorites.data} onToggleFavorite={(favorite, saved) => podcastFavoriteActions.toggleFavorite.mutate({ favorite, saved })} userLoggedIn={podcastFavorites.isEnabled} />)}</div>{fountainShows.isFetchNextPageError && <p role="alert" className="text-sm text-destructive">Couldn’t load more Fountain shows. <button className="underline" onClick={() => void fountainShows.fetchNextPage()}>Try again</button></p>}</> : normalizedFountainCatalogSearch && fountainShows.hasNextPage ? <div className="rounded-xl border border-dashed p-8 text-center"><p className="text-muted-foreground">No matching Fountain shows in the results loaded so far.</p><Button className="mt-4" variant="outline" disabled={fountainShows.isFetchingNextPage} onClick={() => void fountainShows.fetchNextPage()}>{fountainShows.isFetchingNextPage ? "Searching…" : "Search more Fountain shows"}</Button></div> : normalizedFountainCatalogSearch ? <div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">No Fountain shows match “{fountainCatalogSearch.trim()}”. Try another search.</div> : fountainShows.isError && !fountainRssShows.length ? <p role="alert" className="text-sm text-destructive">Couldn’t load Fountain shows. <button className="underline" onClick={() => void fountainShows.refetch()}>Try again</button></p> : fountainShows.hasNextPage ? <div className="rounded-xl border border-dashed p-8 text-center"><p className="text-muted-foreground">Searching Nostr for Fountain shows…</p><Button className="mt-4" variant="outline" disabled={fountainShows.isFetchingNextPage} onClick={() => void fountainShows.fetchNextPage()}>{fountainShows.isFetchingNextPage ? "Searching…" : "Search for shows"}</Button></div> : fountainShows.lookupFailures.length > 0 ? null : <div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">No Fountain shows with a public RSS feed were found in the Nostr references currently loaded.</div>}
              </section>}
              {source === "nostr" && nostrShows.incompleteRelays > 0 && nostrShows.isFetching && <p role="status" className="text-sm text-muted-foreground">Still loading shows from slower relays. Results will fill in as they arrive.</p>}
              {source === "nostr" && (nostrShows.isRefetchError || nostrEpisodes.isRefetchError) && <p role="status" className="text-sm text-muted-foreground">Couldn’t refresh all podcast results; previously loaded items are still shown. <button type="button" className="underline" onClick={() => { void nostrShows.refetch(); void nostrEpisodes.refetch(); }}>Retry</button></p>}
              {source === "nostr" && <section className="space-y-4">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div><h2 className="text-2xl font-bold">Top shows</h2><p className="text-sm text-muted-foreground">NIP-F4 shows and playable episodes found on your relays.</p></div>
                  <Button asChild variant="outline"><Link to="/podcasts/nostr/shows">See all</Link></Button>
                </div>
                <div className="relative max-w-xl"><Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><Input value={nostrCatalogSearch} onChange={event => setNostrCatalogSearch(event.target.value)} placeholder="Search Nostr shows" aria-label="Search Nostr podcast shows" maxLength={120} className="pl-10" /></div>
                {nostrShows.isError && !nostrShowList.length && <p role="alert" className="text-sm text-destructive">Couldn’t load this show catalog. <button className="underline" onClick={() => void nostrShows.refetch()}>Try again</button></p>}
                {nostrShows.isLoading && !nostrShowList.length ? <ShowSkeletonGrid /> : filteredNostrShows.length ? <><div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">{(normalizedNostrCatalogSearch ? filteredNostrShows : filteredNostrShows.slice().sort((a, b) => (b.episodeCount ?? perShowEpisodes.get(b.id)?.length ?? 0) - (a.episodeCount ?? perShowEpisodes.get(a.id)?.length ?? 0)).slice(0, 8)).map((show) => <ShowCard key={show.id} show={show} tracks={perShowEpisodes.get(show.id) ?? []} favorites={podcastFavorites.data} onToggleFavorite={(favorite, saved) => podcastFavoriteActions.toggleFavorite.mutate({ favorite, saved })} userLoggedIn={podcastFavorites.isEnabled} />)}</div>{normalizedNostrCatalogSearch && nostrShows.hasNextPage && <Button type="button" variant="outline" disabled={nostrShows.isFetchingNextPage} onClick={() => void nostrShows.fetchNextPage()}>{nostrShows.isFetchingNextPage ? "Loading…" : "Load more Nostr shows"}</Button>}{nostrShows.isFetchNextPageError && <p role="alert" className="text-sm text-destructive">Couldn’t load more shows. <button type="button" className="underline" onClick={() => void nostrShows.fetchNextPage()}>Try again</button></p>}</> : nostrShowList.length && normalizedNostrCatalogSearch && nostrShows.hasNextPage ? <div className="rounded-xl border border-dashed p-8 text-center"><p className="text-muted-foreground">No matching Nostr shows in the results loaded so far.</p><Button className="mt-4" type="button" variant="outline" disabled={nostrShows.isFetchingNextPage} onClick={() => void nostrShows.fetchNextPage()}>{nostrShows.isFetchingNextPage ? "Loading…" : "Load more Nostr shows"}</Button></div> : nostrShowList.length ? <div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">No Nostr shows match “{nostrCatalogSearch.trim()}”. Try another search.</div> : <EmptyShows source="nostr" />}
              </section>}

              <section className="space-y-4">
                {source === "nostr" && <div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-2xl font-bold">All Nostr episodes</h2><p className="text-sm text-muted-foreground">Recent episodes loaded from your relays.</p></div><div className="flex gap-2"><Button asChild variant="outline"><Link to="/podcasts/nostr/episodes">See all</Link></Button><Button variant="outline" onClick={() => void (source === "nostr" ? nostrEpisodes.refetch() : episodes.refetch())}>Refresh</Button></div></div>}
                {source === "fountain" && <div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-2xl font-bold">Latest Fountain episodes</h2><p className="text-sm text-muted-foreground">Fountain episodes currently referenced on Nostr.</p></div><Button asChild variant="outline"><Link to="/podcasts/fountain/episodes">See all</Link></Button></div>}
                {source === "fountain" && episodes.isResolvingFountainReferences && fountainTracks.length > 0 && <p role="status" className="text-sm text-muted-foreground">Resolving more Fountain episode references…</p>}
                {selectedTracksLoading && !selectedTracks.length ? <TrackSkeletonGrid /> : selectedTracksError && !selectedTracks.length ? <p role="alert" className="text-sm text-destructive">Couldn’t load podcast episodes. <button className="underline" onClick={() => void (source === "nostr" ? nostrEpisodes.refetch() : episodes.refetch())}>Try again</button></p> : selectedTracks.length ? <>{source === "nostr" && <TrackList tracks={relayedNostrTracks} page={nostrTrackPage} onPageChange={nextPage => updateNostrPage(Math.min(nostrTrackPageCount + (nostrEpisodes.hasNextPage ? 1 : 0), nextPage))} hasMore={nostrEpisodes.hasNextPage} isLoadingMore={nostrEpisodes.isFetchingNextPage} onLoadMore={loadNostrEpisodePage} />}{source === "fountain" && <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2">{fountainTracks.slice(0, 10).map((episode) => <TrackCard key={episode.id} track={episode} showPlaylistAction showLikeAction />)}</div>}</> : source === "fountain" && episodes.fountainLookupFailures.length > 0 ? null : <EmptyEpisodes source={source === "nostr" ? "nostr" : "fountain"} />}
              </section>
            </>
          )}
        </TabsContent>
        {user && <TabsContent value="publish" className="mt-6"><PublishPodcastPanel artist={metadata?.display_name || metadata?.name || genUserName(user.pubkey)} pubkey={user.pubkey} /></TabsContent>}
      </Tabs>
    </div>
  );
};

function ShowCard({ show, tracks, favorites, onToggleFavorite, userLoggedIn }: { show: PodcastShow; tracks: Track[]; favorites: PodcastFavorite[]; onToggleFavorite: (favorite: PodcastFavorite, saved: boolean) => void; userLoggedIn: boolean }) {
  const author = useAuthor(show.pubkey);
  const cover = sanitizeUrl(show.image) ?? sanitizeUrl(author.data?.metadata?.picture);
  const name = show.title || show.publisher || author.data?.metadata?.display_name || author.data?.metadata?.name || "Podcast show";
  const showPath = show.source === "fountain" && show.feedGuid
    ? `/podcasts/fountain/${encodeURIComponent(show.feedGuid)}`
    : show.source === "nostr" && show.pubkey && /^[0-9a-f]{64}$/i.test(show.pubkey)
      ? `/podcasts/show/${show.pubkey.toLowerCase()}`
      : undefined;
  const favorite = podcastFavoriteFromShow(show);
  const existingFavorite = findPodcastShowFavorite(show, favorites);
  const savedFavorite = existingFavorite ?? favorite;
  const isSaved = !!existingFavorite;
  return (
    <article className="ostrify-audio-card group relative min-w-0 rounded-xl p-3">
      {showPath && <Link to={showPath} aria-label={`Open ${name}`} className="absolute inset-0 z-10 rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary" />}
      <div className="relative mb-3"><TrackArtwork track={{ id: show.id, title: name, image: cover, kind: 'podcast' }} className="aspect-square w-full" rounded="rounded-lg" /><span className="ostrify-card-label">Podcast show</span></div>
      <p className="truncate font-semibold" title={name}>{name}</p>
      <p className="mt-1 truncate text-sm text-muted-foreground">{show.source === "fountain" ? show.publisher ?? "Fountain show" : show.source === "podcast-index" ? show.publisher ?? "Podcast Index" : "Nostr show"} · {show.episodeCount !== undefined ? `${show.episodeCount} Nostr references` : show.source === "fountain" ? "RSS available" : `${tracks.length} episodes`}</p>
      <div className="pointer-events-none relative z-20 w-fit"><PodcastFavoriteButton favorite={savedFavorite} saved={isSaved} onToggle={saved => onToggleFavorite(savedFavorite, saved)} userLoggedIn={userLoggedIn} /></div>
    </article>
  );
}

function favoriteSelectionToShow(favorite: PodcastFavorite): PodcastShow {
  return {
    id: favorite.id,
    title: favorite.title,
    source: favorite.source === "nostr" ? "nostr" : "podcast-index",
    feedId: favorite.feedId,
    feedUrl: favorite.feedUrl,
    pubkey: favorite.pubkey,
    publisher: favorite.publisher,
    image: favorite.image,
  };
}

function podcastFavoriteFromShow(show: PodcastShow): PodcastFavorite {
  if (show.source === "fountain") return fountainShowFavorite(show);
  return { id: show.id, source: show.source, title: show.title, publisher: show.publisher, image: show.image, feedId: show.feedId, feedUrl: show.feedUrl, pubkey: show.pubkey };
}

function PodcastFavoriteButton({ favorite, saved, onToggle, pending = false, userLoggedIn, showLoginHint = false }: { favorite: PodcastFavorite; saved: boolean; onToggle: (saved: boolean) => void; pending?: boolean; userLoggedIn: boolean; showLoginHint?: boolean }) {
  const label = favorite.episode ? "episode" : "show";
  return <Button type="button" variant="ghost" size="sm" className="pointer-events-auto mt-2 gap-2" disabled={pending} aria-pressed={saved} aria-label={saved ? `Remove ${favorite.title} from saved podcasts` : `Save ${favorite.title}`} onClick={event => { event.stopPropagation(); if (userLoggedIn) onToggle(!saved); }}><Heart className="size-4" fill={saved ? "currentColor" : "none"} /><span className={favorite.episode ? "hidden sm:inline" : undefined}>{saved ? "Saved" : userLoggedIn ? `Save ${label}` : showLoginHint ? "Log in to save" : `Save ${label}`}</span></Button>;
}

function PodcastIndexMusicCard({ show }: { show: PodcastIndexMusicShow }) {
  const image = sanitizeUrl(show.image);
  const artist = show.publisher || "Music release";
  return (
    <Link to={`/tuniverse/artist/${show.feedId}`} className="group block rounded-xl bg-secondary/40 p-3 focus-visible:outline-2 focus-visible:outline-primary">
      <div className="relative mb-3 aspect-square overflow-hidden rounded-lg bg-gradient-to-br from-fuchsia-800 to-purple-950">
        {image ? <img src={image} alt="" loading="lazy" decoding="async" className="size-full object-cover" /> : <div className="flex size-full items-center justify-center"><Music2 className="size-12 text-white/70" /></div>}
        <span className="ostrify-card-label">Music</span>
      </div>
      <p className="truncate font-semibold" title={show.title}>{show.title}</p>
      <p className="mt-1 truncate text-sm text-muted-foreground">{artist}</p>
    </Link>
  );
}

/** Podcast Index directory results, with music-category feeds labeled and listed apart from podcast shows. */
export function PodcastIndexDirectoryResults({ shows, onSelectShow }: { shows: PodcastShow[]; onSelectShow: (show: PodcastShow) => void }) {
  const { shows: podcastShows, music } = splitPodcastIndexShows(shows);
  return (
    <div className="space-y-8">
      {podcastShows.length > 0 && (
        <section aria-labelledby="directory-podcast-shows" className="space-y-4">
          <div><h3 id="directory-podcast-shows" className="text-xl font-bold">Podcast shows <span className="text-sm font-normal text-muted-foreground">{podcastShows.length}</span></h3><p className="text-sm text-muted-foreground">Shows from the Podcast Index directory.</p></div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
            {podcastShows.map(show => <article key={show.id} className="rounded-xl bg-secondary/40 p-3"><button type="button" onClick={() => onSelectShow(show)} className="group block w-full text-left focus-visible:outline-2 focus-visible:outline-primary"><div className="mb-3 aspect-square overflow-hidden rounded-lg bg-gradient-to-br from-fuchsia-800 to-purple-950">{sanitizeUrl(show.image) ? <img src={sanitizeUrl(show.image)} alt="" loading="lazy" decoding="async" className="size-full object-cover" /> : <div className="flex size-full items-center justify-center"><Mic className="size-12 text-white/70" /></div>}</div><p className="truncate font-semibold">{show.title}</p><p className="mt-1 truncate text-sm text-muted-foreground">{show.publisher || "Podcast show"}</p></button></article>)}
          </div>
        </section>
      )}
      {music.length > 0 && (
        <section aria-labelledby="directory-music" className="space-y-4">
          <div><h3 id="directory-music" className="text-xl font-bold">Music <span className="text-sm font-normal text-muted-foreground">{music.length}</span></h3><p className="text-sm text-muted-foreground">Music releases from Podcast Index music feeds. Open one to play it in Tuniverse.</p></div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
            {music.map(show => <PodcastIndexMusicCard key={show.id} show={show} />)}
          </div>
        </section>
      )}
    </div>
  );
}

function PodcastIndexShow({ show, tracks, isLoading, isError, onRetry, onPlay, onPlayTrack, favorites, onToggleFavorite, saving, userLoggedIn }: { show: PodcastShow; tracks: Track[]; isLoading: boolean; isError: boolean; onRetry: () => void; onPlay: () => void; onPlayTrack: (track: Track) => void; favorites: PodcastFavorite[]; onToggleFavorite: (favorite: PodcastFavorite, saved: boolean) => void; saving: boolean; userLoggedIn: boolean }) {
  const favorite = podcastFavoriteFromShow(show);
  const existingFavorite = findPodcastShowFavorite(show, favorites);
  const savedFavorite = existingFavorite ?? favorite;
  const isSaved = !!existingFavorite;
  const showEvent = show.event?.kind === NOSTR_PODCAST_SHOW_KIND ? show.event : undefined;
  return <section className="space-y-5">

    <header className="flex flex-col gap-5 ostrify-detail-hero rounded-2xl p-6 sm:flex-row sm:items-center">
      <div className="size-32 shrink-0 overflow-hidden rounded-xl bg-secondary">{sanitizeUrl(show.image) ? <img src={sanitizeUrl(show.image)} alt="" loading="lazy" decoding="async" className="size-full object-cover" /> : <div className="flex size-full items-center justify-center"><Mic className="size-12 text-muted-foreground" /></div>}</div>
      <div className="min-w-0"><p className="text-sm font-semibold uppercase tracking-wider text-brand-violet">{show.source === "nostr" ? "Nostr podcast" : show.medium === "music" ? "Music" : "Podcast Index show"}</p><h2 className="mt-2 break-words text-3xl font-bold">{show.title}</h2>{show.publisher && <p className="mt-1 text-muted-foreground">{show.publisher}</p>}{show.description && <p className="mt-3 line-clamp-3 text-sm text-muted-foreground">{show.description}</p>}<div className="mt-3 flex flex-wrap items-center gap-2"><SharePageButton title={show.title} pagePath={show.source === "nostr" && show.pubkey && /^[0-9a-f]{64}$/i.test(show.pubkey) ? `/podcasts/show/${show.pubkey.toLowerCase()}` : `/podcasts?source=directory&show=${encodeURIComponent(show.id)}`} pageType="podcast show" referenceTags={showEvent ? [["q", showEvent.id, "", showEvent.pubkey]] : show.pubkey ? [["p", show.pubkey]] : show.feedUrl && sanitizeUrl(show.feedUrl) ? [["r", sanitizeUrl(show.feedUrl)!]] : []} mentionPubkey={show.pubkey ?? showEvent?.pubkey} mentionName={show.publisher || show.title} mentionShow={{ title: show.title, publisher: show.publisher, website: show.website, fountainShowId: fountainShowContentId(show.id), feedGuid: show.feedGuid }} />{show.lightningAddress && <PlayerZapButton feedLightning={{ name: show.publisher || show.title, lightningAddress: show.lightningAddress }} boostagram={{ url: show.source === "nostr" && show.pubkey && /^[0-9a-f]{64}$/i.test(show.pubkey) ? `/podcasts/show/${show.pubkey.toLowerCase()}` : `/podcasts?source=directory&show=${encodeURIComponent(show.id)}`, title: show.title, subtitle: show.publisher, pubkey: show.pubkey ?? showEvent?.pubkey, podcastGuid: show.feedGuid, event: showEvent }} showLabel className="rounded-full border border-white/15 bg-white/[0.04] hover:bg-white/[0.08]" iconClassName="size-4" />}<PodcastFavoriteButton favorite={savedFavorite} saved={isSaved} onToggle={saved => onToggleFavorite(savedFavorite, saved)} pending={saving} userLoggedIn={userLoggedIn} /></div></div>
    </header>
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="text-2xl font-bold">Episodes</h3><p className="text-sm text-muted-foreground">Latest episodes from this show’s RSS feed.</p></div><div className="flex items-center gap-2">{show.source !== "nostr" && <Button type="button" onClick={onPlay} disabled={!tracks.length || isLoading}><Play className="size-4 fill-current" /> Play latest</Button>}<QueueCollectionActions tracks={tracks} label={show.title} /></div></div>
    {isLoading && !tracks.length ? <TrackSkeletonGrid /> : isError && !tracks.length ? <p role="alert" className="text-sm text-destructive">Couldn’t load episodes. <button type="button" className="underline" onClick={onRetry}>Try again</button></p> : tracks.length ? <PodcastEpisodeList tracks={tracks} show={show} favorites={favorites} onToggleFavorite={onToggleFavorite} onPlayTrack={onPlayTrack} saving={saving} userLoggedIn={userLoggedIn} /> : <div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">No playable episodes were found for this show.</div>}
    {sanitizeUrl(show.feedUrl) && <a href={sanitizeUrl(show.feedUrl)} target="_blank" rel="noreferrer" className="inline-block text-sm text-primary hover:underline">Open the show’s RSS feed</a>}
    {show.pubkey && /^[0-9a-f]{64}$/i.test(show.pubkey) && <Link to={`/podcasts/show/${show.pubkey.toLowerCase()}`} className="inline-block text-sm text-primary hover:underline">Open Nostr show</Link>}
  </section>;
}

function ShowCatalog({ source, shows, isLoading, error, onLoadMore, hasMore, isLoadingMore, loadMoreError, loadMoreLoading, lookupFailures, retryingLookups, onRetryLookups, favorites, onToggleFavorite, userLoggedIn }: { source: "nostr" | "fountain"; shows: PodcastShow[]; isLoading: boolean; error: boolean; onLoadMore: () => void; hasMore: boolean; isLoadingMore: boolean; loadMoreError: boolean; loadMoreLoading: boolean; lookupFailures: number; retryingLookups: boolean; onRetryLookups: () => void; favorites: PodcastFavorite[]; onToggleFavorite: (favorite: PodcastFavorite, saved: boolean) => void; userLoggedIn: boolean }) {
  return <section className="space-y-4">
    <div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="mt-2 text-2xl font-bold">All {source === "nostr" ? "Nostr" : "Fountain.fm"} shows</h2><p className="text-sm text-muted-foreground">{shows.length} shows loaded from discovered podcast references.</p></div></div>
    <p className="text-sm text-muted-foreground">{source === "fountain" ? "Fountain shows are resolved from public podcast feed GUID references found on Nostr." : "Nostr shows are collected from playable NIP-F4 episodes and show metadata on your enabled read relays."}</p>
    {error && <p role="alert" className="text-sm text-destructive">Couldn’t load the show catalog.</p>}
    {source === "fountain" && lookupFailures > 0 && <p role="status" className="text-sm text-muted-foreground">{shows.length ? "Some Fountain show references couldn’t be resolved; results may be incomplete." : "Fountain show references could not be resolved, so results may be unavailable."} <button type="button" className="underline" disabled={retryingLookups} onClick={onRetryLookups}>{retryingLookups ? "Retrying…" : "Retry failed lookups"}</button></p>}
    {isLoading && !shows.length ? <ShowSkeletonGrid /> : shows.length ? <><div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">{shows.map((show) => <ShowCard key={show.id} show={show} tracks={[]} favorites={favorites} onToggleFavorite={onToggleFavorite} userLoggedIn={userLoggedIn} />)}</div>{loadMoreError && <p role="alert" className="text-sm text-destructive">Couldn’t load more shows. Try again.</p>}{hasMore && <Button variant="outline" disabled={isLoadingMore || loadMoreLoading} onClick={onLoadMore}>{isLoadingMore || loadMoreLoading ? "Loading more shows…" : "Load more shows"}</Button>}</> : source === "fountain" && lookupFailures > 0 ? null : <EmptyShows source={source} />}
  </section>;
}

/** Collects the problems affecting the main podcasts page for the active source. */
function usePodcastPageIssues({ source, nostrShows, nostrEpisodes, fountainShows, fountainEpisodes }: {
  source: "nostr" | "fountain" | "directory" | "publish";
  nostrShows: { incompleteRelays: number; isError: boolean; isFetching: boolean; data?: unknown[] };
  nostrEpisodes: { data?: { pages: { incompleteRelays?: number }[] }; isError: boolean; isRefetchError: boolean; isFetchNextPageError: boolean };
  fountainShows: { lookupFailures: unknown[]; isError: boolean; data?: unknown[] };
  fountainEpisodes: { fountainLookupFailures: unknown[]; isError: boolean };
}): PageStatusIssue[] {
  const issues: PageStatusIssue[] = [];
  if (source === "nostr") {
    const incompleteRelays = Math.max(nostrShows.incompleteRelays, ...(nostrEpisodes.data?.pages.map(page => page.incompleteRelays ?? 0) ?? [0]));
    // While a query is still running, slow relays are loading, not failed.
    if (incompleteRelays > 0) issues.push({ label: `${incompleteRelays} relay${incompleteRelays === 1 ? "" : "s"} ${nostrShows.isFetching ? "still loading" : "didn't respond"}` });
    if (nostrShows.isError && !(nostrShows.data?.length)) issues.push({ label: "Nostr shows couldn't be loaded" });
    if (nostrEpisodes.isError && !(nostrEpisodes.data?.pages.length)) issues.push({ label: "Nostr episodes couldn't be loaded" });
    if (nostrEpisodes.isRefetchError || nostrEpisodes.isFetchNextPageError) issues.push({ label: "Some Nostr results couldn't be refreshed" });
  } else if (source === "fountain") {
    if (fountainShows.lookupFailures.length > 0) issues.push({ label: `${fountainShows.lookupFailures.length} Fountain show lookup${fountainShows.lookupFailures.length === 1 ? "" : "s"} failed` });
    if (fountainShows.isError && !(fountainShows.data?.length)) issues.push({ label: "Fountain RSS shows couldn't be loaded" });
    if (fountainEpisodes.fountainLookupFailures.length > 0) issues.push({ label: `${fountainEpisodes.fountainLookupFailures.length} Fountain episode lookup${fountainEpisodes.fountainLookupFailures.length === 1 ? "" : "s"} failed` });
    if (fountainEpisodes.isError) issues.push({ label: "Fountain episodes couldn't be loaded" });
  }
  return issues;
}

function FountainLookupStatus({ item, count, summary, isRetrying, onRetry, hasResults }: { item: "show" | "episode"; count: number; summary: string; isRetrying: boolean; onRetry: () => void; hasResults: boolean }) {
  return <p role="status" className="text-sm text-muted-foreground">
    {hasResults ? `Some Fountain ${item} references failed after retrying; results may be incomplete.` : `Fountain ${item} lookups failed after retrying; results may be unavailable.`}
    {" "}<span>{count} failed lookup{count === 1 ? "" : "s"}{summary ? ` (${summary})` : ""}.</span>
    {" "}<button type="button" className="underline" disabled={isRetrying} onClick={onRetry}>{isRetrying ? "Retrying…" : "Retry failed lookups"}</button>
  </p>;
}

function ShowSkeletonGrid() {
  return <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3" aria-label="Loading shows">{Array.from({ length: 10 }, (_, index) => <div key={index} className="space-y-3"><Skeleton className="aspect-square rounded-lg" /><Skeleton className="h-4 w-3/4" /><Skeleton className="h-3 w-1/2" /></div>)}</div>;
}

function TrackSkeletonGrid() {
  return <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3" aria-label="Loading episodes">{Array.from({ length: 5 }, (_, index) => <div key={index} className="space-y-3"><Skeleton className="aspect-square rounded-lg" /><Skeleton className="h-4 w-3/4" /></div>)}</div>;
}

function EmptyShows({ source }: { source: "nostr" | "fountain" }) {
  return <div className="rounded-xl border border-dashed border-border p-8 text-center text-muted-foreground">{source === "nostr" ? "No playable NIP-F4 podcast shows or episodes were found on the relays currently loaded. Try more read relays." : "No Fountain podcast feed references were found in the Nostr notes loaded so far."}</div>;
}

function EmptyEpisodes({ source }: { source: "nostr" | "fountain" }) {
  return <div className="rounded-xl border border-dashed border-border p-8 text-center text-muted-foreground">No {source === "nostr" ? "Nostr" : "Fountain-linked"} episodes were found in the relays currently loaded.</div>;
}

function PodcastEpisodeList({ tracks, show, favorites, onToggleFavorite, onPlayTrack, saving, userLoggedIn }: { tracks: Track[]; show: PodcastShow; favorites: PodcastFavorite[]; onToggleFavorite: (favorite: PodcastFavorite, saved: boolean) => void; onPlayTrack: (track: Track) => void; saving: boolean; userLoggedIn: boolean }) {
  const [page, setPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const pageCount = Math.max(1, Math.ceil(tracks.length / RESULTS_PER_PAGE));
  const currentPage = Math.min(page, pageCount);
  const pageStart = (currentPage - 1) * RESULTS_PER_PAGE;
  const visibleTracks = tracks.slice(pageStart, pageStart + RESULTS_PER_PAGE);
  const selectedTracks = tracks.filter(track => selectedIds.includes(track.id));
  const allSelected = tracks.length > 0 && selectedTracks.length === tracks.length;
  useEffect(() => { if (page > pageCount) setPage(pageCount); }, [page, pageCount]);
  const pagination = (position: "top" | "bottom") => <nav aria-label={`Podcast episode pagination ${position}`} className={`flex flex-wrap items-center justify-between gap-3 ${position === "top" ? "mb-3 border-y py-3" : "mt-4 border-t pt-4"}`}><Button type="button" variant="outline" onClick={() => setPage(value => Math.max(1, value - 1))} disabled={currentPage <= 1}><ChevronLeft className="size-4" /> Previous</Button><p aria-live="polite" className="text-sm text-muted-foreground">Page {currentPage} of {pageCount} · {tracks.length} episodes</p><Button type="button" variant="outline" onClick={() => setPage(value => Math.min(pageCount, value + 1))} disabled={currentPage >= pageCount}>Next <ChevronRight className="size-4" /></Button></nav>;
  return <div>{tracks.length > RESULTS_PER_PAGE && pagination("top")}<div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-border/60 bg-card/50 px-3 py-2"><Checkbox checked={allSelected ? true : selectedTracks.length ? "indeterminate" : false} aria-label="Select all podcast episodes" onCheckedChange={checked => setSelectedIds(checked === true ? tracks.map(track => track.id) : [])} /><span className="min-w-0 flex-1 text-sm">{selectedTracks.length ? `${selectedTracks.length} of ${tracks.length} episodes selected` : `Select all ${tracks.length} episodes`}</span>{selectedTracks.length > 0 && <BulkQueueActions tracks={selectedTracks} onDone={() => setSelectedIds([])} />}</div><div className="grid grid-cols-[1.25rem_2rem_minmax(0,1fr)_auto] md:grid-cols-[1.25rem_2rem_minmax(0,1fr)_minmax(0,14rem)_auto] items-center gap-3 border-b border-border/50 px-3 py-2 text-xs uppercase tracking-wider text-muted-foreground"><span aria-hidden="true" /><span className="text-center">Play</span><span>Episode</span><span className="hidden md:block">Show</span><span className="pr-14">Actions</span></div>{visibleTracks.map(track => {
    const favorite = podcastEpisodeFavorite({ ...track, artist: track.artist ?? show.title, image: track.image ?? show.image });
    const isSaved = favorites.some(item => item.episode && item.id === favorite.id);
    const feedLightning = !track.lightningAddress && show.lightningAddress ? { name: show.publisher || show.title, lightningAddress: show.lightningAddress } : undefined;
    return <div key={track.id} className="grid grid-cols-[1.25rem_2rem_minmax(0,1fr)_auto] md:grid-cols-[1.25rem_2rem_minmax(0,1fr)_minmax(0,14rem)_auto] items-center gap-3 rounded-md px-3 py-2 hover:bg-accent/10"><Checkbox checked={selectedIds.includes(track.id)} aria-label={`${selectedIds.includes(track.id) ? "Deselect" : "Select"} ${track.title}`} onCheckedChange={checked => setSelectedIds(ids => checked === true ? [...new Set([...ids, track.id])] : ids.filter(id => id !== track.id))} /><button type="button" aria-label={`Play ${track.title}`} className="flex size-8 items-center justify-center rounded-full text-primary hover:bg-primary/10 focus-visible:outline-2 focus-visible:outline-primary" onClick={() => onPlayTrack(track)}><Play className="size-4 fill-current" /></button><Link to={audioDetailPath(track)} aria-label={`View details for ${track.title}`} title={`View details for ${track.title}`} className="min-w-0 truncate text-left font-medium hover:text-primary hover:underline">{track.title}</Link><span className="hidden truncate text-sm text-muted-foreground md:block">{show.title}</span><div className="flex items-center gap-1"><PodcastFavoriteButton favorite={favorite} saved={isSaved} onToggle={saved => onToggleFavorite(favorite, saved)} pending={saving} userLoggedIn={userLoggedIn} /><PlayerZapButton track={track} feedLightning={feedLightning} className="size-8" iconClassName="size-4" /><AddToPlaylistMenu trackId={track.id} /><QueueActionsMenu track={track} /></div></div>;
  })}{tracks.length > RESULTS_PER_PAGE && pagination("bottom")}</div>;
}

export default PodcastsPage;
