import { usePageParam } from '@/hooks/usePageParam';
import { useState } from "react";
import { useParams } from "react-router-dom";
import { useSeoMeta } from "@unhead/react";
import { ChevronLeft, ChevronRight, Heart, Mic, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { TrackCard } from "@/components/music/TrackCard";
import { BulkQueueActions, QueueCollectionActions } from "@/components/music/QueueCollectionActions";
import { fountainShowFavorite, findPodcastShowFavorite, useFountainRssEpisodes, useFountainShow, usePodcastFavoriteActions, usePodcastFavorites } from "@/hooks/usePodcasts";
import { usePlayer } from "@/hooks/usePlayer";
import { sanitizeUrl } from "@/lib/sanitize";
import { SharePageButton } from "@/components/music/SharePageButton";
import { PlayerZapButton } from "@/components/music/PlayerZapButton";
import { fountainShowContentId } from "@/lib/podcastShowIdentity";
import { RESULTS_PER_PAGE } from "@/lib/pagination";
import { PageStatusBadge, type PageStatusIssue } from "@/components/music/PageStatusBadge";

export default function FountainShowPage() {
  const { feedGuid: routeGuid } = useParams<{ feedGuid: string }>();
  const feedGuid = routeGuid;
  const show = useFountainShow(feedGuid);
  const episodes = useFountainRssEpisodes(show.data);
  const favorites = usePodcastFavorites();
  const favoriteActions = usePodcastFavoriteActions();
  const player = usePlayer();
  const [episodePage, setEpisodePage] = usePageParam('page');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const allTracks = episodes.data ?? [];
  const pageCount = Math.max(1, Math.ceil(allTracks.length / RESULTS_PER_PAGE));
  const currentPage = Math.min(episodePage, pageCount);
  const tracks = allTracks.slice((currentPage - 1) * RESULTS_PER_PAGE, currentPage * RESULTS_PER_PAGE);
  const selectedTracks = allTracks.filter(track => selectedIds.includes(track.id));
  const allSelected = allTracks.length > 0 && selectedTracks.length === allTracks.length;
  const episodesPagination = (position: "top" | "bottom") => <nav aria-label={`Podcast episode pagination ${position}`} className={`flex flex-wrap items-center justify-between gap-3 ${position === "top" ? "border-y py-3" : "border-t pt-4"}`}><Button type="button" variant="outline" onClick={() => setEpisodePage(Math.max(1, currentPage - 1))} disabled={currentPage <= 1}><ChevronLeft className="size-4" /> Previous</Button><p aria-live="polite" className="text-sm text-muted-foreground">Page {currentPage} of {pageCount} <span className="hidden sm:inline">· {allTracks.length} episodes</span></p><Button type="button" variant="outline" onClick={() => setEpisodePage(Math.min(pageCount, currentPage + 1))} disabled={currentPage >= pageCount}>Next <ChevronRight className="size-4" /></Button></nav>;
  const image = sanitizeUrl(show.data?.image);
  // The show's payee is the feed's Lightning value block, which the episode parser already reads.
  const episodeLightning = allTracks.find(track => track.lightningAddress)?.lightningAddress;
  const showLightning = episodeLightning && show.data ? { name: show.data.publisher || show.data.title, lightningAddress: episodeLightning } : undefined;
  const feedUrl = sanitizeUrl(show.data?.feedUrl);
  const favorite = show.data ? fountainShowFavorite(show.data) : undefined;
  const existingFavorite = show.data ? findPodcastShowFavorite(show.data, favorites.data) : undefined;
  const isSaved = !!existingFavorite;
  const savedFavorite = existingFavorite ?? favorite;
  const showLoadFailed = show.isError && !show.data;
  const showIsLoading = show.isLoading && !show.data;

  const showIssues: PageStatusIssue[] = [
    ...(show.isError && !show.data ? [{ label: "Show details couldn't be loaded" }] : []),
    ...(episodes.isError && !allTracks.length ? [{ label: "RSS episodes couldn't be loaded" }] : []),
  ];

  useSeoMeta({ title: `${show.data?.title ?? "Fountain show"} — Ostrify` });

  if (!feedGuid) return <section className="p-6"><p className="text-muted-foreground">This Fountain show link is invalid.</p></section>;

  return <div className="space-y-6 p-4 sm:p-6">

    {showIsLoading ? <div className="flex flex-col gap-5 rounded-xl border bg-card p-6 sm:flex-row sm:items-center"><Skeleton className="size-32 shrink-0 rounded-xl" /><div className="w-full space-y-3"><Skeleton className="h-4 w-32" /><Skeleton className="h-8 w-2/3" /><Skeleton className="h-4 w-1/2" /></div></div> : showLoadFailed ? <div role="alert" className="rounded-xl border border-dashed p-8 text-center"><p className="text-destructive">Couldn’t load Fountain show details.</p><Button className="mt-4" variant="outline" onClick={() => void show.refetch()}>Try again</Button></div> : <header className="flex flex-col gap-5 ostrify-detail-hero rounded-2xl p-6 sm:flex-row sm:items-center">
      <div className="size-32 shrink-0 overflow-hidden rounded-xl bg-secondary">{image ? <img src={image} alt="" fetchPriority="high" decoding="async" className="size-full object-cover" /> : <div className="flex size-full items-center justify-center"><Mic className="size-12 text-muted-foreground" /></div>}</div>
      <div className="min-w-0 flex-1"><p className="text-sm font-semibold uppercase tracking-wider text-brand-violet">Fountain podcast show</p><h1 className="mt-2 break-words text-3xl font-bold sm:text-4xl">{show.data?.title ?? "Fountain show"}</h1>{show.data?.publisher && <p className="mt-1 text-muted-foreground">{show.data.publisher}</p>}{show.data?.description && <p className="mt-3 line-clamp-3 text-sm text-muted-foreground">{show.data.description}</p>}<p className="mt-3 text-xs text-muted-foreground">Episodes are loaded from the show’s RSS feed, with Podcast Index used as a fallback when available. The feed may not contain the complete catalog.</p><div className="mt-3 flex flex-wrap items-center gap-2"><SharePageButton title={show.data?.title ?? "Fountain show"} pagePath={`/podcasts/fountain/${encodeURIComponent(feedGuid ?? "")}`} pageType="podcast show" referenceTags={feedUrl ? [["r", feedUrl]] : []} mentionShow={show.data ? { title: show.data.title, publisher: show.data.publisher, website: show.data.website, fountainShowId: fountainShowContentId(show.data.id), feedGuid: show.data.feedGuid ?? feedGuid } : undefined} />{showLightning && <PlayerZapButton feedLightning={showLightning} boostagram={{ url: `/podcasts/fountain/${encodeURIComponent(feedGuid ?? "")}`, title: show.data?.title, subtitle: show.data?.publisher, podcastGuid: show.data?.feedGuid ?? feedGuid, event: show.data?.event }} showLabel className="rounded-full border border-white/15 bg-white/[0.04] hover:bg-white/[0.08]" iconClassName="size-4" />}{favorite && savedFavorite && <Button type="button" variant={isSaved ? "secondary" : "outline"} size="sm" className="mt-0" disabled={!favorites.isEnabled || favorites.isLoading || favoriteActions.toggleFavorite.isPending} aria-pressed={isSaved} onClick={() => savedFavorite && favoriteActions.toggleFavorite.mutate({ favorite: savedFavorite, saved: !isSaved })}><Heart className="size-4" fill={isSaved ? "currentColor" : "none"} />{!favorites.isEnabled ? "Log in to save show" : favorites.isLoading ? "Checking saved state…" : isSaved ? "Saved to library" : "Save show"}</Button>}{feedUrl && <a href={feedUrl} target="_blank" rel="noreferrer" className="text-sm text-primary hover:underline">Open RSS feed</a>}</div></div>
    </header>}

    <div className="-mt-2"><PageStatusBadge issues={showIssues} onRetry={() => Promise.all([show.refetch(), episodes.refetch()])} isRetrying={show.isFetching || episodes.isFetching} /></div>
    <section className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-2xl font-bold">Episodes</h2><p className="text-sm text-muted-foreground">Latest playable episodes from RSS, with Podcast Index as a fallback.</p></div><div className="flex items-center gap-2"><Button type="button" disabled={!allTracks.length || showLoadFailed || showIsLoading} onClick={() => player.playQueue(allTracks)}><Play className="size-4 fill-current" /> Play loaded episodes</Button><QueueCollectionActions tracks={allTracks} label="Fountain episodes" /></div></div>
      {(allTracks.length > 0 || episodes.isLoading) && <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border/60 bg-card/50 px-3 py-2"><Checkbox checked={allSelected ? true : selectedTracks.length ? "indeterminate" : false} aria-label="Select all podcast episodes" onCheckedChange={checked => setSelectedIds(checked === true ? allTracks.map(track => track.id) : [])} /><span className="min-w-0 flex-1 text-sm">{selectedTracks.length ? `${selectedTracks.length} of ${allTracks.length} episodes selected` : `Select all ${allTracks.length} episodes`}</span>{selectedTracks.length > 0 && <BulkQueueActions tracks={selectedTracks} onDone={() => setSelectedIds([])} />}</div>}
      {showLoadFailed ? <div role="alert" className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">Show details could not be loaded, so its RSS episodes are unavailable.</div> : showIsLoading || (episodes.isLoading && !allTracks.length) ? <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">{Array.from({ length: 5 }, (_, index) => <div key={index} className="space-y-3"><Skeleton className="aspect-square rounded-lg" /><Skeleton className="h-4 w-3/4" /><Skeleton className="h-3 w-1/2" /></div>)}</div> : !show.data?.feedUrl ? <div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">A public RSS feed could not be resolved for this show.</div> : episodes.isError ? <div role="alert" className="rounded-xl border border-dashed p-8 text-center"><p className="text-destructive">Couldn’t load this show’s episodes from RSS or Podcast Index.</p><Button className="mt-4" variant="outline" onClick={() => void episodes.refetch()}>Try again</Button></div> : <>{tracks.length ? <>{episodesPagination("top")}<div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">{tracks.map(track => <TrackCard key={track.id} track={track} showPlaylistAction showLikeAction />)}</div></> : <div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">No playable episodes were found in this show’s RSS feed.</div>}{allTracks.length > RESULTS_PER_PAGE && episodesPagination("bottom")}</>}
    </section>
  </div>;
}
