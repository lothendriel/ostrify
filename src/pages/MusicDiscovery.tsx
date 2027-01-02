import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { FollowButton } from '@/components/music/FollowButton';
import { usePodcastIndexChannelCredits, usePodcastIndexMusicRelease } from '@/hooks/usePodcasts';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useSeoMeta } from '@unhead/react';
import { ChevronDown, ChevronLeft, ChevronRight, Clapperboard, ExternalLink, Music2, Play, Radio, RefreshCw, Search, Upload, Video } from 'lucide-react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { PageStatusBadge, type PageStatusIssue } from '@/components/music/PageStatusBadge';
import { uniqueCountedRelays } from '@/lib/relayDomain';
import { useWavlakeCatalog, useWavlakeRankedReleases } from '@/hooks/useWavlake';
import { usePublicMusicPlaylists } from '@/hooks/usePublicMusicPlaylists';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { WavlakeDiscovery } from '@/pages/WavlakePage';
import { NostrCollections } from '@/components/music/NostrCollections';
import { PublicMusicPlaylists } from '@/components/music/PublicMusicPlaylists';
import { Button } from '@/components/ui/button';
import { TrackList } from '@/components/music/TrackList';
import { QueueCollectionActions } from '@/components/music/QueueCollectionActions';
import { Skeleton } from '@/components/ui/skeleton';
import { useMusicDiscovery } from '@/hooks/useMusicDiscovery';
import { mergeTunestrPages, streamCollectionFor, useTunestrLiveStreams, useTunestrStreams, type StreamScope, type TunestrStream } from '@/hooks/useTunestrStreams';
import { useAppContext } from '@/hooks/useAppContext';
import { odyseeUrls, type OdyseeVideo } from '@/lib/odysee';
import { useTunestrPlayer } from '@/lib/tunestrPlayerContext';
import { Input } from '@/components/ui/input';
import { LikeButton } from '@/components/music/LikeButton';
import { RESULTS_PER_PAGE } from '@/lib/pagination';
import { genUserName, sanitizeUrl } from '@/lib/sanitize';
import { usePodcastIndexMusic, usePodcastIndexMusicTracks, useFountainAlbumForRelease, searchPodcastIndexMusicFeed, type PodcastIndexMusicRelease } from '@/hooks/usePodcasts';
import { CATEGORIES, categoriesForTrack } from '@/lib/categories';
import type { Track } from '@/lib/music';
import { SharePageButton } from '@/components/music/SharePageButton';
import { ShareTrackButton } from '@/components/music/ShareTrackButton';
import { STREAM_GRID_CLASS, StreamGridSkeletons } from '@/components/music/StreamGrid';
import { SaveAlbumButton } from '@/components/music/SaveAlbumButton';
import { usePlayer } from '@/hooks/usePlayer';
import { usePageParam } from '@/hooks/usePageParam';
import { useVerifiedEvent } from '@/hooks/useVerifiedEvent';
import { corsProxyUrl } from '@/lib/corsProxy';
import { proxyResponseError, shouldRetryQuery } from '@/lib/httpErrors';
import { useReturnPath, useReturnState } from '@/lib/returnPath';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { PlayerZapButton } from '@/components/music/PlayerZapButton';
import { PublishMusicPanel } from '@/components/music/PublishMusicPanel';

function cloudflareThumbnail(url: string): string | undefined {
  try {
    const safeUrl = sanitizeUrl(url);
    if (!safeUrl) return undefined;
    const parsed = new URL(safeUrl);
    if (parsed.port || !/^customer-[a-z0-9]{1,48}\.cloudflarestream\.com$/.test(parsed.hostname)) return undefined;
    const match = parsed.pathname.match(/^\/([a-f0-9]{32})\/(?:manifest\/video\.m3u8|iframe|watch|thumbnails\/thumbnail\.jpg)$/i);
    const videoId = match?.[1] ?? parsed.pathname.match(/^\/([a-f0-9]{32})\//i)?.[1];
    if (!videoId) return undefined;
    const thumbnail = new URL(`https://${parsed.hostname}/${videoId}/thumbnails/thumbnail.jpg`);
    thumbnail.searchParams.set('time', '1s');
    thumbnail.searchParams.set('height', '540');
    return thumbnail.toString();
  } catch {
    return undefined;
  }
}

type OdyseeClaim = {
  name?: unknown;
  claim_id?: unknown;
  value?: { title?: unknown; thumbnail?: { url?: unknown }; video?: { duration?: unknown } };
  signing_channel?: { name?: unknown; value?: { title?: unknown } };
};

function parseOdyseeVideo(claim: OdyseeClaim): OdyseeVideo | null {
  // Control characters are rejected on purpose to block unsafe filenames.
  // eslint-disable-next-line no-control-regex
  if (typeof claim.name !== 'string' || !claim.name || claim.name.length > 255 || claim.name === '.' || claim.name === '..' || /[\u0000-\u001f/\\]/.test(claim.name) || typeof claim.claim_id !== 'string' || !/^[a-f0-9]{40}$/i.test(claim.claim_id)) return null;
  const title = typeof claim.value?.title === 'string' ? claim.value.title.trim() : '';
  const creator = typeof claim.signing_channel?.value?.title === 'string' ? claim.signing_channel.value.title : typeof claim.signing_channel?.name === 'string' ? claim.signing_channel.name : 'Odysee creator';
  const image = typeof claim.value?.thumbnail?.url === 'string' ? sanitizeUrl(claim.value.thumbnail.url) : undefined;
  const duration = claim.value?.video?.duration;
  return { format: 'odysee', id: `odysee:${claim.claim_id}`, name: claim.name, claimId: claim.claim_id, title: title || claim.name, creator, image, duration: typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : undefined };
}

async function fetchOdyseeMusic(page: number, signal: AbortSignal) {
  const categoryUrl = 'https://odysee.com/$/api/content/v2/get?format=roku';
  let categoryResponse: Response;
  let categoryUsedProxy = false;
  try {
    categoryResponse = await fetch(categoryUrl, { signal, credentials: 'omit' });
    if (!categoryResponse.ok) throw new Error('Category unavailable');
  } catch (error) {
    if (signal.aborted) throw error;
    categoryUsedProxy = true;
    categoryResponse = await fetch(corsProxyUrl(categoryUrl), { signal, credentials: 'omit' });
  }
  if (!categoryResponse.ok) throw categoryUsedProxy ? proxyResponseError(categoryResponse, 'Odysee music category is unavailable.') : new Error('Odysee music category is unavailable.');
  const categoryData = await categoryResponse.json() as { data?: { en?: { categories?: { name?: string; channelIds?: unknown }[] } } };
  const ids = categoryData.data?.en?.categories?.find(category => category.name === 'music')?.channelIds;
  if (!Array.isArray(ids)) throw new Error('Odysee music category was not found.');
  const channelIds = ids.filter((id): id is string => typeof id === 'string' && /^[a-f0-9]{40}$/i.test(id)).slice(0, 2047);
  if (!channelIds.length) throw new Error('Odysee music channels are unavailable.');
  const apiUrl = 'https://api.na-backend.odysee.com/api/v1/proxy?m=claim_search';
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'claim_search', params: { claim_type: ['stream'], stream_types: ['video'], has_source: true, channel_ids: channelIds, page, page_size: 24, order_by: ['release_time'], limit_claims_per_channel: 1, fee_amount: '<=0', release_time: `<${Math.floor(Date.now() / 1000)}` } });
  let response: Response;
  let usedProxy = false;
  try {
    response = await fetch(apiUrl, { method: 'POST', signal, credentials: 'omit', headers: { 'content-type': 'text/plain' }, body });
    if (!response.ok) throw new Error('Odysee videos are unavailable.');
  } catch (error) {
    if (signal.aborted) throw error;
    usedProxy = true;
    response = await fetch(corsProxyUrl(apiUrl), { method: 'POST', signal, credentials: 'omit', headers: { 'content-type': 'text/plain' }, body });
  }
  if (!response.ok) throw usedProxy ? proxyResponseError(response, 'Odysee videos are unavailable.') : new Error('Odysee videos are unavailable.');
  const data = await response.json() as { error?: unknown; result?: { items?: OdyseeClaim[]; total_pages?: number } };
  if (data.error || !Array.isArray(data.result?.items)) throw new Error('Odysee videos could not be loaded.');
  return { videos: data.result.items.flatMap(claim => { if (!claim || typeof claim !== 'object') return []; const video = parseOdyseeVideo(claim); return video ? [video] : []; }), hasMore: typeof data.result.total_pages === 'number' ? page < data.result.total_pages : data.result.items.length === 24 };
}

/** Odysee music videos. Shared by the page status badge and the Odysee tab (same query key). */
function useOdyseeMusicQuery(enabled = true) {
  return useInfiniteQuery({
    queryKey: ['odysee-music'], initialPageParam: 1,
    queryFn: ({ pageParam, signal }) => fetchOdyseeMusic(pageParam, signal),
    getNextPageParam: (lastPage, pages) => lastPage.hasMore ? pages.length + 1 : undefined,
    staleTime: 5 * 60 * 1000,
    retry: shouldRetryQuery,
    enabled,
  });
}

function OdyseeDiscovery() {
  const { openOdysee } = useTunestrPlayer();
  const [page, setPage] = usePageParam('opage');
  const query = useOdyseeMusicQuery();
  const videos = Array.from(new Map((query.data?.pages.flatMap(batch => batch.videos) ?? []).map(video => [video.id, video])).values());
  const pageCount = Math.max(1, Math.ceil(videos.length / RESULTS_PER_PAGE));
  const currentPage = Math.min(page, pageCount);
  const visibleVideos = videos.slice((currentPage - 1) * RESULTS_PER_PAGE, currentPage * RESULTS_PER_PAGE);
  const next = async () => {
    if (query.isFetchingNextPage) return;
    let count = videos.length;
    let hasMore = query.hasNextPage;
    while (hasMore && count < (currentPage + 1) * RESULTS_PER_PAGE) {
      const result = await query.fetchNextPage();
      if (result.isFetchNextPageError) return;
      count = new Set(result.data?.pages.flatMap(batch => batch.videos.map(video => video.id)) ?? []).size;
      hasMore = result.hasNextPage;
    }
    if (count > currentPage * RESULTS_PER_PAGE) setPage(currentPage + 1);
  };
  const pagination = (position: 'top' | 'bottom') => videos.length > RESULTS_PER_PAGE || query.hasNextPage ? <nav aria-label={`Odysee video pagination (${position})`} className="flex flex-wrap items-center justify-between gap-3 border-y py-3">
    <Button type="button" variant="outline" onClick={() => setPage(Math.max(1, currentPage - 1))} disabled={currentPage <= 1 || query.isFetchingNextPage}><ChevronLeft className="size-4" /> Previous</Button>
    <p aria-live="polite" className="text-sm text-muted-foreground">Page {currentPage}{!query.hasNextPage && <span> of {pageCount}</span>} <span className="hidden sm:inline">· {videos.length} videos {query.hasNextPage ? 'loaded' : 'total'}</span></p>
    <Button type="button" variant="outline" onClick={() => void next()} disabled={query.isFetchingNextPage || (currentPage >= pageCount && !query.hasNextPage)}>{query.isFetchingNextPage ? 'Loading…' : 'Next'} <ChevronRight className="size-4" /></Button>
  </nav> : null;
  return <div className="space-y-6">
    <div className="flex flex-wrap items-end justify-between gap-4"><div><p className="text-sm font-semibold uppercase tracking-wider text-primary">Discover on Odysee</p><h2 className="mt-2 text-2xl font-bold">Music videos</h2><p className="mt-2 max-w-2xl text-sm text-muted-foreground">Recent videos from Odysee’s Music category. Play in Ostrify using Odysee’s embedded player, or visit the original video.</p></div><a href="https://odysee.com/$/music" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 text-sm font-semibold text-primary hover:underline">Explore on Odysee <ExternalLink className="size-4" /></a></div>
    {query.isLoading && <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-label="Loading Odysee videos">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="aspect-video rounded-xl" />)}</div>}
    {!query.isLoading && !query.isError && !videos.length && <div className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">No videos were found in Odysee’s Music category right now.</div>}
    {pagination('top')}
    {visibleVideos.length > 0 && <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{visibleVideos.map(video => <article key={video.id} className="ostrify-audio-card overflow-hidden rounded-xl">
      <button type="button" onClick={() => openOdysee(video)} aria-label={`Watch in Ostrify: ${video.title}`} className="group block w-full text-left focus-visible:outline-2 focus-visible:outline-primary"><div className="relative aspect-video overflow-hidden bg-black/80">{video.image ? <img src={video.image} alt="" loading="lazy" referrerPolicy="no-referrer" className="size-full object-cover transition group-hover:scale-[1.02]" /> : <div className="flex size-full items-center justify-center text-white/70"><Video className="size-10" /></div>}<span className="absolute inset-0 flex items-center justify-center bg-black/10 transition group-hover:bg-black/30"><span className="flex size-12 items-center justify-center rounded-full bg-black/70 text-white"><Play className="size-5 fill-current" /></span></span>{video.duration && <span className="absolute bottom-2 right-2 rounded bg-black/80 px-2 py-1 text-xs font-semibold text-white">{Math.floor(video.duration / 60)}:{String(Math.floor(video.duration % 60)).padStart(2, '0')}</span>}</div></button>
      <div className="space-y-2 p-4"><h3 className="line-clamp-2 font-semibold">{video.title}</h3><p className="truncate text-sm text-muted-foreground">{video.creator} · Odysee</p><div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1"><button type="button" onClick={() => openOdysee(video)} className="inline-flex items-center gap-2 text-sm font-semibold text-primary hover:underline"><Video className="size-4" /> Watch in Ostrify</button><a href={`https://odysee.com/${encodeURIComponent(video.name)}:${video.claimId}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground hover:underline">Open on Odysee <ExternalLink className="size-3" /></a><SharePageButton title={video.title} pageType="video" externalUrl={odyseeUrls(video)?.external} siteName="Odysee" /></div></div>
    </article>)}</div>}
    {pagination('bottom')}
    <p className="text-xs text-muted-foreground">Videos are provided by Odysee. Some may be unavailable or restricted; use “Open on Odysee” if playback doesn’t work.</p>
  </div>;
}

function TunestrStreamCard({ stream, onSelect }: { stream: TunestrStream; onSelect: (stream: TunestrStream) => void }) {
  const [imageFailed, setImageFailed] = useState(false);
  const verifiedEvent = useVerifiedEvent(stream.event);
  const safeImage = sanitizeUrl(stream.image);
  const imageUrl = safeImage ? cloudflareThumbnail(safeImage) ?? safeImage : undefined;
  const thumbnail = imageUrl || cloudflareThumbnail(stream.thumbnailSourceUrl ?? stream.url);
  return <article className="ostrify-audio-card flex flex-col overflow-hidden rounded-xl">
    <button type="button" className="group block w-full shrink-0 text-left focus-visible:outline-2 focus-visible:outline-primary" onClick={() => onSelect(stream)} aria-label={`${stream.isLive ? 'Watch live stream' : 'Watch recording'}: ${stream.title}`}>
      <div className="relative aspect-video bg-black/80">{thumbnail && !imageFailed ? <img src={thumbnail} alt="" loading="lazy" onError={() => setImageFailed(true)} className="size-full object-cover transition group-hover:scale-[1.02]" /> : <div className="flex size-full items-center justify-center text-white/70"><Video className="size-10" /></div>}<span className="absolute right-3 top-3 rounded-full bg-black/70 px-2 py-1 text-xs font-bold text-white">{stream.isLive ? 'LIVE' : 'Recording'}{stream.format === 'n94' ? ' · N94' : ''}</span><span aria-hidden="true" className="absolute bottom-3 left-3 rounded-full bg-black/70 px-2 py-1 text-xs font-semibold text-white">Watch in Ostrify</span></div>
    </button>
    <div className="flex flex-1 flex-col p-4"><button type="button" className="block w-full text-left" onClick={() => onSelect(stream)}><h3 className="truncate font-semibold">{stream.title}</h3>{stream.summary && <p className="mt-2 line-clamp-2 text-sm text-muted-foreground">{stream.summary}</p>}</button><div className="mt-auto flex items-center justify-end gap-1 pt-3">{!stream.isLive && <LikeButton trackId={stream.track.id} collection={streamCollectionFor(stream.track)} />}{verifiedEvent && <PlayerZapButton track={stream.track} className="size-9" iconClassName="size-4" />}<ShareTrackButton track={stream.track} className="size-9" iconClassName="size-4" /></div></div>
  </article>;
}

function tuniverseCatalogSelection(releases: PodcastIndexMusicRelease[], genre: string, hideTalk: boolean): PodcastIndexMusicRelease[] {
  const seen = new Set<string>();
  return releases.filter(release => {
    const keys = [`id:${release.feedId}`, ...(release.guid ? [`guid:${release.guid.toLowerCase()}`] : []), ...(release.feedUrl ? [`url:${release.feedUrl}`] : [])];
    if (keys.some(key => seen.has(key))) return false;
    keys.forEach(key => seen.add(key));
    return (genre === 'all' || categoriesForTrack({ topics: release.genres ?? [] }).includes(genre)) && (!hideTalk || !/\b(podcast|interview|talk show)\b/i.test(release.title));
  });
}

function PodcastIndexMusicDiscovery() {
  const returnState = useReturnState();
  const [input, setInput] = useState('');
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const releaseParam = params.get('release');
  const releaseId = releaseParam && /^[1-9]\d{0,11}$/.test(releaseParam) ? Number(releaseParam) : undefined;
  const releaseDetail = usePodcastIndexMusicRelease(releaseId);
  const selected = releaseDetail.data ?? undefined;
  const setSelected = (release?: PodcastIndexMusicRelease) => {
    const next = new URLSearchParams(params);
    next.set('source', 'podcast-index');
    if (release) next.set('release', String(release.feedId)); else next.delete('release');
    setParams(next);
  };
  const [page, setPage] = usePageParam('rpage');
  const [artistPage, setArtistPage] = usePageParam('apage');
  const [genre, setGenre] = useState('all');
  const [hideTalk, setHideTalk] = useState(true);
  const [trackInput, setTrackInput] = useState('');
  const releases = usePodcastIndexMusic('');
  const tracks = usePodcastIndexMusicTracks(selected);
  const channelCredits = usePodcastIndexChannelCredits(selected?.feedUrl);
  const fountainAlbum = useFountainAlbumForRelease(selected?.guid);
  const player = usePlayer();
  const genres = CATEGORIES.filter(category => category.id !== 'bitcoin');
  const items = useMemo(() => tuniverseCatalogSelection(releases.data ?? [], genre, hideTalk), [releases.data, genre, hideTalk]);
  const artistsByName = new Map<string, PodcastIndexMusicRelease>();
  for (const release of items) {
    const key = release.artist?.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
    if (key && !artistsByName.has(key)) artistsByName.set(key, release);
  }
  const artists = [...artistsByName.values()];
  const artistPageCount = Math.max(1, Math.ceil(artists.length / RESULTS_PER_PAGE));
  const currentArtistPage = Math.min(artistPage, artistPageCount);
  const visibleArtists = artists.slice((currentArtistPage - 1) * RESULTS_PER_PAGE, currentArtistPage * RESULTS_PER_PAGE);
  const recentlyUpdated = [...items].filter(release => release.newestItemAt).sort((a, b) => (b.newestItemAt ?? 0) - (a.newestItemAt ?? 0)).slice(0, 6);
  const pageCount = Math.max(1, Math.ceil(items.length / RESULTS_PER_PAGE));
  const currentPage = Math.min(page, pageCount);
  const visible = items.slice((currentPage - 1) * RESULTS_PER_PAGE, currentPage * RESULTS_PER_PAGE);
  const search = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const next = input.trim();
    if (next.length < 2) return;
    navigate(`/tuniverse/search?${new URLSearchParams({ type: 'releases', q: next }).toString()}`, { state: returnState });
  };
  const pagination = (type: 'artists' | 'releases', position: 'top' | 'bottom') => {
    const isArtists = type === 'artists';
    const current = isArtists ? currentArtistPage : currentPage;
    const count = isArtists ? artistPageCount : pageCount;
    const total = isArtists ? artists.length : items.length;
    const update = isArtists ? setArtistPage : setPage;
    if (count <= 1) return null;
    return <nav aria-label={`Tuniverse ${type} pagination (${position})`} className="flex flex-wrap items-center justify-between gap-3 border-y py-3"><Button type="button" variant="outline" disabled={current <= 1} onClick={() => update(current - 1)}><ChevronLeft className="size-4" /> Previous</Button><p aria-live="polite" className="text-sm text-muted-foreground">Page {current} of {count} <span className="hidden sm:inline">· {total} {type}</span></p><Button type="button" variant="outline" disabled={current >= count} onClick={() => update(current + 1)}>Next <ChevronRight className="size-4" /></Button></nav>;
  };

  return <div className="space-y-6">
    <div><p className="text-sm font-semibold uppercase tracking-wider text-primary">Open audio discovery</p><h2 className="mt-2 text-2xl font-bold">Music from the Tuniverse</h2><p className="mt-2 max-w-2xl text-sm text-muted-foreground">Explore Podcasting 2.0 music feeds and play tracks directly from their publishers. Search by artist or release.</p></div>
    {!releaseId && recentlyUpdated.length > 0 && <section className="space-y-3"><h3 className="text-xl font-bold">Recently updated feeds</h3><p className="text-sm text-muted-foreground">Ordered by the latest item date in this sample, not when a release was added.</p><div className="flex flex-wrap gap-2">{recentlyUpdated.map(release => <Button key={release.feedId} type="button" variant="outline" onClick={() => setSelected(release)}>{release.title}</Button>)}</div></section>}
    {!releaseId && <div className="grid gap-4 lg:grid-cols-2"><form onSubmit={search} className="space-y-2"><label htmlFor="tuniverse-artist-search" className="block text-sm font-semibold">Search artists and releases</label><div className="flex gap-2"><div className="relative min-w-0 flex-1"><Search className="absolute left-3 top-1/2 size-5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" /><Input id="tuniverse-artist-search" placeholder="Search artists and releases" value={input} maxLength={120} onChange={event => setInput(event.target.value)} className="h-11 pl-11" /></div><Button type="submit" disabled={input.trim().length < 2}>Search</Button></div></form><form className="space-y-2" onSubmit={event => { event.preventDefault(); const query = trackInput.trim(); if (query.length >= 2) navigate(`/tuniverse/search?${new URLSearchParams({ type: 'tracks', q: query, genre, talk: hideTalk ? 'hide' : 'show' }).toString()}`, { state: returnState }); }}><label htmlFor="tuniverse-track-search" className="block text-sm font-semibold">Search tracks</label><div className="flex gap-2"><Input id="tuniverse-track-search" className="h-11 min-w-0 flex-1" value={trackInput} onChange={event => setTrackInput(event.target.value)} maxLength={120} placeholder="Search track titles" /><Button type="submit" disabled={trackInput.trim().length < 2}>Find tracks</Button></div><p className="text-xs text-muted-foreground">Search up to 50 feeds from the selected genre, not the entire catalog.</p></form></div>}
    {releaseId && releaseDetail.isFetching && !selected && <Skeleton className="h-48 rounded-xl" />}
    {releaseId && !releaseDetail.isFetching && !selected && <div role="alert" className="rounded-lg border p-4 text-sm">This release couldn’t be loaded. <button type="button" className="underline" onClick={() => void releaseDetail.refetch()}>Retry</button> <button type="button" className="underline" onClick={() => setSelected(undefined)}>Back to releases</button></div>}
    {!releaseId && <div className="flex flex-wrap items-center gap-4"><Link to="/artists" className="inline-flex text-sm font-semibold text-primary hover:underline">View followed artists</Link><label className="flex items-center gap-2 text-sm text-muted-foreground">Genre <select aria-label="Filter releases by genre" value={genre} onChange={event => { setGenre(event.target.value); setPage(1); setArtistPage(1); }} className="rounded-md border bg-background px-3 py-2 text-foreground"><option value="all">All genres</option>{genres.map(value => <option key={value.id} value={value.id}>{value.label}</option>)}</select></label><label className="flex items-center gap-2 text-sm text-muted-foreground"><input type="checkbox" checked={hideTalk} onChange={event => { setHideTalk(event.target.checked); setPage(1); setArtistPage(1); }} className="size-4 accent-green-500" /> Hide likely talk shows</label></div>}
    {!releaseId && <p className="text-xs text-muted-foreground">Genres use the feed’s available category metadata; General includes releases without a recognized music genre. Some results may be missing or misclassified.</p>}
    {selected ? <section className="space-y-4" aria-label={`Release ${selected.title}`}>
      <Button variant="ghost" onClick={() => setSelected(undefined)}><ChevronLeft className="size-4" /> Back to releases</Button>
      <div className="flex items-center gap-4">{selected.image ? <img src={selected.image} alt="" className="size-24 shrink-0 rounded-lg object-cover" referrerPolicy="no-referrer" /> : <div className="flex size-24 shrink-0 items-center justify-center rounded-lg bg-secondary"><Music2 className="size-8 text-muted-foreground" /></div>}<div className="min-w-0"><p className="text-sm text-muted-foreground">Podcast Index release</p><h3 className="text-xl font-bold break-words">{selected.title}</h3>{selected.artist ? <Link to={`/tuniverse/artist/${selected.feedId}`} state={returnState} className="text-primary hover:underline">{selected.artist} · View artist</Link> : <p className="text-muted-foreground">Unknown artist</p>}</div></div>
      {tracks.isError && <div role="alert" className="rounded-lg border border-destructive/50 p-4 text-sm">Tracks couldn’t be loaded. <button className="font-semibold underline" onClick={() => void tracks.refetch()}>Retry</button></div>}
      <div className="flex flex-wrap items-center gap-3">{(tracks.data?.length ?? 0) > 0 && <><Button onClick={() => player.playQueue(tracks.data ?? [])}><Play className="size-4 fill-current" /> Play release</Button><QueueCollectionActions tracks={tracks.data ?? []} label={selected.title} /></>}<SaveAlbumButton tuniverseFeedId={selected.feedId} album={{ title: selected.title }} artist={selected.artist} image={selected.image} className="rounded-full" /><SharePageButton title={selected.title} pageType="album" pagePath={`/music?source=podcast-index&release=${selected.feedId}`} />{fountainAlbum.data && <Button variant="outline" asChild><a href={fountainAlbum.data.url} target="_blank" rel="noopener noreferrer">Listen on Fountain <ExternalLink className="size-4" aria-hidden="true" /><span className="sr-only">(opens in a new tab)</span></a></Button>}</div>
      {!tracks.isError && <TrackList tracks={tracks.data ?? []} isLoading={tracks.isLoading} emptyMessage="No playable HTTPS tracks were found in this release." />}
      {!!channelCredits.data?.length && <section className="space-y-2"><h4 className="text-lg font-semibold">Release credits</h4><ul className="space-y-1 text-sm text-muted-foreground">{channelCredits.data.map((credit, index) => <li key={`${credit.name}-${index}`}>{credit.website ? <a href={credit.website} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{credit.name}</a> : credit.name}{credit.role ? ` · ${credit.role}` : ''}</li>)}</ul></section>}
      {!!tracks.credits?.length && <section className="space-y-3"><h4 className="text-lg font-semibold">Track credits</h4><ul className="space-y-1 text-sm text-muted-foreground">{tracks.credits.map((credit, index) => <li key={`${credit.name}-${credit.trackTitle}-${index}`}>{credit.website ? <a href={credit.website} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{credit.name}</a> : credit.name}{credit.role ? ` · ${credit.role}` : ''} — {credit.trackTitle}</li>)}</ul></section>}
      <p className="text-xs text-muted-foreground">Credits are shown when available; checking release credits contacts the feed host and requires browser access permission. Up to 50 tracks are returned for a release. Only secure audio URLs supported by your browser can play.</p>
    </section> : !releaseId ? <div className="space-y-8">
      {artists.length > 0 && <section className="space-y-4"><div><h3 className="text-xl font-bold">Artists</h3><p className="text-sm text-muted-foreground">Artists from these releases, grouped by name; different artists can share a name.</p></div>{pagination('artists', 'top')}<div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">{visibleArtists.map(artist => <Link key={artist.feedId} to={`/tuniverse/artist/${artist.feedId}`} state={returnState} className="ostrify-audio-card min-w-0 rounded-xl p-3 text-center focus-visible:outline-2 focus-visible:outline-primary">{artist.image ? <img src={artist.image} alt="" loading="lazy" referrerPolicy="no-referrer" className="mx-auto aspect-square w-full max-w-32 rounded-full object-cover" /> : <span className="mx-auto flex aspect-square w-full max-w-32 items-center justify-center rounded-full bg-secondary"><Music2 className="size-8 text-muted-foreground" /></span>}<span className="mt-3 block truncate font-semibold">{artist.artist}</span><span className="mt-1 block text-xs text-muted-foreground">View artist</span></Link>)}</div>{pagination('artists', 'bottom')}</section>}
      <section className="space-y-4" aria-label="Podcast Index releases">
      <div className="flex flex-wrap items-baseline justify-between gap-2"><h3 className="text-xl font-bold">Discover releases</h3>{!releases.isLoading && !releases.isError && <p className="text-sm text-muted-foreground">{items.length} releases returned</p>}</div>
      {releases.isLoading && <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5" aria-label="Loading music releases">{Array.from({ length: 10 }, (_, index) => <Skeleton key={index} className="aspect-square rounded-xl" />)}</div>}
      {!releases.isLoading && !releases.isError && !items.length && <div className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">No music releases found. Try another artist or release.</div>}
      {pagination('releases', 'top')}
      {visible.length > 0 && <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">{visible.map(release => <article key={release.feedId} className="ostrify-audio-card relative min-w-0 rounded-xl p-3"><button type="button" onClick={() => setSelected(release)} className="group block w-full min-w-0 text-left focus-visible:outline-2 focus-visible:outline-primary" aria-label={`Open release ${release.title}`}>{release.image ? <img src={release.image} alt="" loading="lazy" referrerPolicy="no-referrer" className="aspect-square w-full rounded-lg object-cover" /> : <div className="flex aspect-square items-center justify-center rounded-lg bg-secondary"><Music2 className="size-10 text-muted-foreground" /></div>}<span className="mt-3 block truncate font-semibold group-hover:text-primary">{release.title}</span></button>{release.artist ? <Link to={`/tuniverse/artist/${release.feedId}`} state={returnState} className="mt-1 block truncate text-sm text-muted-foreground hover:text-primary hover:underline">{release.artist}</Link> : <span className="mt-1 block text-sm text-muted-foreground">Unknown artist</span>}{release.trackCount !== undefined && <span className="mt-1 block text-xs text-muted-foreground">{release.trackCount} {release.trackCount === 1 ? 'track' : 'tracks'}</span>}<SaveAlbumButton compact tuniverseFeedId={release.feedId} album={{ title: release.title }} artist={release.artist} image={release.image} className="absolute right-4 top-4" /></article>)}</div>}
      {pagination('releases', 'bottom')}
      <p className="text-xs text-muted-foreground">Results are a limited sample of feeds tagged as music, not the complete catalog. Duplicate feed IDs, GUIDs or URLs are suppressed; cross-source duplicates may remain. The optional talk filter uses titles and can make mistakes.</p>
    </section></div> : null}
  </div>;
}

const TUNIVERSE_SEARCH_FEED_LIMIT = 50;
const TUNIVERSE_SEARCH_BATCH_SIZE = 5;
type TuniverseSearchProgress = { key: string; tracks: Track[]; checked: number; failed: PodcastIndexMusicRelease[]; complete: boolean; retrying: boolean };

export function TuniverseSearchPage() {
  const searchReturnPath = useReturnPath('/music?source=podcast-index');
  const routeState: unknown = useLocation().state;
  const returnState = useReturnState();
  const [params, setParams] = useSearchParams();
  const type = params.get('type') === 'tracks' ? 'tracks' : 'releases';
  const query = (params.get('q') ?? '').trim().slice(0, 120);
  const genreParam = params.get('genre') ?? 'all';
  const genre = CATEGORIES.some(category => category.id === genreParam && category.id !== 'bitcoin') ? genreParam : 'all';
  const hideTalk = params.get('talk') !== 'show';
  const [input, setInput] = useState(query);
  const [artistPage, setArtistPage] = usePageParam('apage');
  const [releasePage, setReleasePage] = usePageParam('rpage');
  const [trackPage, setTrackPage] = usePageParam('tpage');
  const [progress, setProgress] = useState<TuniverseSearchProgress>();
  const [retryVersion, setRetryVersion] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [retryFeeds, setRetryFeeds] = useState<PodcastIndexMusicRelease[]>([]);
  const [retrySearchKey, setRetrySearchKey] = useState('');
  const latestProgress = useRef<TuniverseSearchProgress | undefined>(undefined);
  const catalog = usePodcastIndexMusic(type === 'tracks' ? '' : query, query.length >= 2);
  const selected = useMemo(() => tuniverseCatalogSelection(catalog.data ?? [], type === 'tracks' ? genre : 'all', hideTalk), [catalog.data, type, genre, hideTalk]);
  const candidates = useMemo(() => selected.slice(0, TUNIVERSE_SEARCH_FEED_LIMIT), [selected]);
  const searchKey = `${type}:${query.toLocaleLowerCase()}:${genre}:${hideTalk}`;
  const candidateKey = candidates.map(item => item.feedId).join(',');
  const current = progress?.key === searchKey ? progress : undefined;
  const checkedCandidates = new Set(candidates.map(feed => feed.feedId));
  const failedFeeds = current?.failed.filter(feed => checkedCandidates.has(feed.feedId)) ?? [];
  useSeoMeta({ title: `Tuniverse search — Ostrify` });
  useEffect(() => { setInput(query); }, [query]);
  useEffect(() => {
    if (type !== 'tracks' || query.length < 2 || !catalog.data) return;
    const controller = new AbortController();
    const isRetry = retryVersion > 0 && retrying && retrySearchKey === searchKey;
    if (isRetry && latestProgress.current?.key === searchKey && latestProgress.current.complete && latestProgress.current.retrying) return;
    if (!isRetry && latestProgress.current?.key === searchKey && latestProgress.current.complete) return;
    const feeds = isRetry ? retryFeeds.filter(feed => candidates.some(candidate => candidate.feedId === feed.feedId)) : candidates;
    if (!isRetry) {
      const initial: TuniverseSearchProgress = { key: searchKey, tracks: [], checked: 0, failed: [], complete: false, retrying: false };
      latestProgress.current = initial;
      setProgress(initial);
    }
    const run = async () => {
      for (let offset = 0; offset < feeds.length; offset += TUNIVERSE_SEARCH_BATCH_SIZE) {
        const batch = feeds.slice(offset, offset + TUNIVERSE_SEARCH_BATCH_SIZE);
        const responses = await Promise.allSettled(batch.map(feed => searchPodcastIndexMusicFeed(query, feed, controller.signal)));
        if (controller.signal.aborted) return;
        {
          const previous = latestProgress.current;
          const base = previous?.key === searchKey ? previous : { key: searchKey, tracks: [], checked: 0, failed: [], complete: false, retrying: false };
          const existingIds = new Set(base.tracks.map(track => track.id));
          const existingUrls = new Set(base.tracks.map(track => track.url));
          const next = [...base.tracks];
          for (const result of responses) if (result.status === 'fulfilled') for (const track of result.value) {
            if (existingIds.has(track.id) || existingUrls.has(track.url)) continue;
            existingIds.add(track.id); existingUrls.add(track.url); next.push(track);
          }
          const failed = isRetry ? base.failed.filter(feed => !batch.some(item => item.feedId === feed.feedId)) : base.failed;
          responses.forEach((result, index) => { if (result.status === 'rejected') failed.push(batch[index]); });
          const updated: TuniverseSearchProgress = { key: searchKey, tracks: next, checked: isRetry ? base.checked : base.checked + batch.length, failed, complete: offset + batch.length >= feeds.length, retrying: isRetry };
          latestProgress.current = updated;
          setProgress(updated);
        }
      }
      if (!controller.signal.aborted && feeds.length === 0) {
        const updated: TuniverseSearchProgress = { key: searchKey, tracks: [], checked: 0, failed: [], complete: true, retrying: false };
        latestProgress.current = updated;
        setProgress(updated);
      }
    };
    void run();
    return () => controller.abort();
    // Candidate IDs determine this bounded search; changing a query aborts the previous run.
  }, [searchKey, candidateKey, catalog.data, retryVersion, retrying, retryFeeds, retrySearchKey, type, query, candidates]);
  const byName = new Map<string, PodcastIndexMusicRelease>();
  for (const release of selected) { const key = release.artist?.trim().replace(/\s+/g, ' ').toLocaleLowerCase(); if (key && !byName.has(key)) byName.set(key, release); }
  const artists = [...byName.values()];
  const paging = (label: string, currentPage: number, total: number, update: (page: number) => void, position: string) => {
    const pages = Math.max(1, Math.ceil(total / RESULTS_PER_PAGE));
    const page = Math.min(currentPage, pages);
    return pages > 1 ? <nav aria-label={`${label} pagination (${position})`} className="flex flex-wrap items-center justify-between gap-3 border-y py-3"><Button variant="outline" disabled={page <= 1} onClick={() => update(page - 1)}><ChevronLeft className="size-4" /> Previous</Button><span className="text-sm text-muted-foreground" aria-live="polite">Page {page} of {pages} · {total} {label.toLowerCase()}</span><Button variant="outline" disabled={page >= pages} onClick={() => update(page + 1)}>Next <ChevronRight className="size-4" /></Button></nav> : null;
  };
  const submit = (event: React.FormEvent<HTMLFormElement>) => { event.preventDefault(); const value = input.trim(); if (value.length < 2) return; const next = new URLSearchParams(params); next.set('q', value); setRetryVersion(0); setRetrying(false); setRetryFeeds([]); setParams(next, { state: routeState }); };
  return <div className="space-y-6 p-4 sm:p-6"><Link to={searchReturnPath} className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline"><ChevronLeft className="size-4" /> Back to Tuniverse</Link><header><p className="text-sm font-semibold uppercase tracking-wider text-primary">Tuniverse</p><h1 className="mt-2 text-3xl font-bold">{type === 'tracks' ? 'Track search' : 'Artist and release search'}</h1><p className="mt-2 text-sm text-muted-foreground">{type === 'tracks' ? 'Track titles are checked in the first 50 matching music feeds in the current catalog selection, with up to 50 tracks per feed.' : 'Search music feed titles, artists, and owners in Podcast Index.'}</p></header><form onSubmit={submit} className="flex max-w-2xl gap-2"><Input aria-label={type === 'tracks' ? 'Search track titles' : 'Search artists and releases'} value={input} onChange={event => setInput(event.target.value)} maxLength={120} className="min-w-0 flex-1" /><Button type="submit" disabled={input.trim().length < 2}>Search</Button></form>{query.length < 2 ? <p className="text-muted-foreground">Enter at least two characters to search.</p> : <><h2 className="text-xl font-bold break-words">Results for “{query}”</h2>{catalog.isLoading && <div className="space-y-3"><Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12" /></div>}{catalog.isError && <p role="alert" className="text-sm text-destructive">Couldn’t load music feeds. <button className="underline" onClick={() => void catalog.refetch()}>Retry</button></p>}{catalog.data && type === 'tracks' && <><p role="status" aria-live="polite" className="text-sm text-muted-foreground">{current?.complete ? 'Checked' : 'Checking'} {current?.checked ?? 0} of {candidates.length} feeds{current?.retrying && !current.complete ? ' · retrying failed feeds' : ''}. Results are partial and not a full-catalog search; duplicate audio URLs are combined.</p>{!!failedFeeds.length && <p className="text-sm text-muted-foreground">{failedFeeds.length} feeds couldn’t be checked. {current?.complete && <button type="button" className="font-semibold text-primary underline" onClick={() => { setRetryFeeds(failedFeeds); setRetrySearchKey(searchKey); setRetrying(true); setProgress({ ...current, complete: false, retrying: true }); setRetryVersion(value => value + 1); }}>Retry failed feeds</button>}</p>}<TrackList tracks={current?.tracks ?? []} isLoading={!current || !current.complete && !current.tracks.length} page={Math.min(trackPage, Math.max(1, Math.ceil((current?.tracks.length ?? 0) / RESULTS_PER_PAGE)))} onPageChange={setTrackPage} alwaysShowPagination emptyMessage="No matching playable tracks were found in the checked feeds." /></>}{catalog.data && type === 'releases' && <><section className="space-y-4"><h3 className="text-xl font-bold">Artists</h3><p className="text-sm text-muted-foreground">Grouped by name; different artists may share a name.</p>{paging('Artists', artistPage, artists.length, setArtistPage, 'top')}<div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">{artists.slice((artistPage - 1) * RESULTS_PER_PAGE, artistPage * RESULTS_PER_PAGE).map(artist => <Link key={artist.feedId} to={`/tuniverse/artist/${artist.feedId}`} state={returnState} className="ostrify-audio-card min-w-0 rounded-xl p-3 text-center">{artist.image ? <img src={artist.image} alt="" referrerPolicy="no-referrer" loading="lazy" className="mx-auto aspect-square w-full max-w-32 rounded-full object-cover" /> : <span className="mx-auto flex aspect-square w-full max-w-32 items-center justify-center rounded-full bg-secondary"><Music2 className="size-8" /></span>}<span className="mt-3 block truncate font-semibold">{artist.artist}</span></Link>)}</div>{!artists.length && <p className="text-sm text-muted-foreground">No artists found.</p>}{paging('Artists', artistPage, artists.length, setArtistPage, 'bottom')}</section><section className="space-y-4"><h3 className="text-xl font-bold">Releases</h3>{paging('Releases', releasePage, selected.length, setReleasePage, 'top')}<div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">{selected.slice((releasePage - 1) * RESULTS_PER_PAGE, releasePage * RESULTS_PER_PAGE).map(release => <article key={release.feedId} className="ostrify-audio-card relative min-w-0 rounded-xl p-3"><Link to={`/music?source=podcast-index&release=${release.feedId}`} className="block min-w-0">{release.image ? <img src={release.image} alt="" loading="lazy" referrerPolicy="no-referrer" className="aspect-square w-full rounded-lg object-cover" /> : <span className="flex aspect-square items-center justify-center rounded-lg bg-secondary"><Music2 className="size-10" /></span>}<span className="mt-3 block truncate font-semibold">{release.title}</span></Link>{release.artist && <Link to={`/tuniverse/artist/${release.feedId}`} state={returnState} className="mt-1 block truncate text-sm text-muted-foreground hover:underline">{release.artist}</Link>}<SaveAlbumButton compact tuniverseFeedId={release.feedId} album={{ title: release.title }} artist={release.artist} image={release.image} className="absolute right-4 top-4" /></article>)}</div>{!selected.length && <p className="text-sm text-muted-foreground">No releases found.</p>}{paging('Releases', releasePage, selected.length, setReleasePage, 'bottom')}<p className="text-xs text-muted-foreground">Results depend on Podcast Index and may be incomplete.</p></section></>}</>}</div>;
}

export function TuniverseArtistPage() {
  const returnPath = useReturnPath('/music?source=podcast-index');
  const { feedId: rawFeedId } = useParams();
  const feedId = rawFeedId && /^[1-9]\d{0,11}$/.test(rawFeedId) ? Number(rawFeedId) : undefined;
  const profile = usePodcastIndexMusicRelease(feedId);
  const release = profile.data ?? undefined;
  const matches = usePodcastIndexMusic(release?.artist ?? '', !!release?.artist && release.artist.trim().length >= 2);
  const [selection, setSelection] = useState<{ profileId: number; release: PodcastIndexMusicRelease }>();
  const currentRelease = selection && selection.profileId === feedId ? selection.release : release;
  const tracks = usePodcastIndexMusicTracks(currentRelease);
  const channelCredits = usePodcastIndexChannelCredits(currentRelease?.feedUrl);
  const artistCredit = currentRelease?.feedId === release?.feedId ? channelCredits.data?.find(credit => credit.role?.toLowerCase() === 'artist' && credit.name.trim().toLocaleLowerCase() === release?.artist?.trim().toLocaleLowerCase()) : undefined;
  const artistImage = artistCredit?.image ?? release?.image;
  const player = usePlayer();
  const normalizedName = release?.artist?.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
  const discography = release ? [release, ...(matches.data ?? []).filter(item => item.feedId !== release.feedId && normalizedName && item.artist?.trim().replace(/\s+/g, ' ').toLocaleLowerCase() === normalizedName)] : [];
  useSeoMeta({ title: release?.artist ? `${release.artist} — Tuniverse` : 'Tuniverse Artist — Ostrify' });
  if (!feedId) return <div className="p-6"><h1 className="text-2xl font-bold">Artist not found</h1><Link to="/music?source=podcast-index" className="text-primary underline">Explore Tuniverse</Link></div>;
  if (profile.isLoading) return <div className="space-y-5 p-4 sm:p-6"><Skeleton className="h-60 rounded-xl" /><Skeleton className="h-40 rounded-xl" /></div>;
  if (profile.isError || !release) return <div className="space-y-4 p-6"><h1 className="text-2xl font-bold">Artist unavailable</h1><p className="text-muted-foreground">This music feed could not be loaded from Podcast Index.</p><Button variant="outline" onClick={() => void profile.refetch()}>Try again</Button> <Link to="/music?source=podcast-index" className="text-primary underline">Explore Tuniverse</Link></div>;
  return <div className="space-y-8 p-4 sm:p-6">
    <Link to={returnPath} className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline"><ChevronLeft className="size-4" /> Tuniverse</Link>
    <header className="rounded-xl bg-gradient-to-br from-emerald-900/70 via-teal-950 to-card p-6 sm:p-8"><div className="flex flex-col gap-6 sm:flex-row sm:items-end">{artistImage ? <img src={artistImage} alt="" referrerPolicy="no-referrer" className="size-32 shrink-0 rounded-xl object-cover sm:size-40" /> : <div className="flex size-32 shrink-0 items-center justify-center rounded-xl bg-secondary sm:size-40"><Music2 className="size-12 text-muted-foreground" /></div>}<div className="min-w-0 space-y-3"><p className="text-sm font-semibold uppercase tracking-wider text-emerald-200">Tuniverse artist</p><h1 className="break-words text-3xl font-bold sm:text-5xl">{release.artist ?? 'Unknown artist'}</h1><p className="text-sm text-muted-foreground">Profile based on the music feed “{release.title}”</p><div className="flex flex-wrap items-center gap-3"><FollowButton pubkey={`tuniverse:${feedId}`} /><SharePageButton title={release.artist ?? 'Tuniverse artist'} pageType="artist" pagePath={`/tuniverse/artist/${feedId}`} />{release.website && <a href={release.website} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">Visit feed website <ExternalLink className="size-4" /></a>}</div></div></div></header>
    <section className="space-y-3"><h2 className="text-xl font-bold">About this feed</h2>{release.description ? <p className="max-w-3xl whitespace-pre-line break-words text-sm text-muted-foreground">{release.description}</p> : <p className="text-sm text-muted-foreground">No description provided by this feed.</p>}{!!release.genres?.length && <div className="flex flex-wrap gap-2">{release.genres.map(genre => <span key={genre} className="rounded-full bg-secondary px-3 py-1 text-xs">{genre}</span>)}</div>}{release.language && <p className="text-xs text-muted-foreground">Language: {release.language}</p>}<p className="text-xs text-muted-foreground">Description and fallback artwork are from the selected release feed and may describe the release rather than the artist.</p></section>
    <section className="space-y-4"><div><h2 className="text-xl font-bold">Releases</h2><p className="mt-1 text-sm text-muted-foreground">Other releases are matched by the feed’s artist name. Names are not unique, so matches may include different artists or miss releases.</p></div>{matches.isError && <p role="status" className="text-sm text-muted-foreground">Couldn’t check other releases. <button className="underline" onClick={() => void matches.refetch()}>Retry</button></p>}{matches.isFetching && <p role="status" className="text-sm text-muted-foreground">Checking for other releases…</p>}<div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">{discography.map(item => <article key={item.feedId} className="ostrify-audio-card relative min-w-0 rounded-xl p-3"><button type="button" onClick={() => setSelection({ profileId: feedId, release: item })} aria-pressed={currentRelease?.feedId === item.feedId} className="block w-full min-w-0 text-left focus-visible:outline-2 focus-visible:outline-primary">{item.image ? <img src={item.image} alt="" loading="lazy" referrerPolicy="no-referrer" className="aspect-square w-full rounded-lg object-cover" /> : <div className="flex aspect-square items-center justify-center rounded-lg bg-secondary"><Music2 className="size-10 text-muted-foreground" /></div>}<span className="mt-3 block truncate font-semibold">{item.title}</span><span className="mt-1 block text-xs text-muted-foreground">{item.trackCount === 1 ? '1 track' : item.trackCount !== undefined ? `${item.trackCount} tracks` : 'Release'}{currentRelease?.feedId === item.feedId ? ' · Selected' : ''}</span></button><SaveAlbumButton compact tuniverseFeedId={item.feedId} album={{ title: item.title }} artist={item.artist} image={item.image} className="absolute right-4 top-4" /></article>)}</div><p className="text-xs text-muted-foreground">Search results are limited and may be incomplete. Following saves this feed-based profile; other releases may have separate profiles.</p></section>
    {currentRelease && <section className="space-y-4"><h2 className="text-xl font-bold">{currentRelease.title}</h2>{tracks.isError && <p role="alert" className="text-sm text-destructive">Tracks couldn’t be loaded. <button className="underline" onClick={() => void tracks.refetch()}>Retry</button></p>}{!!tracks.data?.length && <div className="flex items-center gap-2"><Button onClick={() => player.playQueue(tracks.data ?? [])}><Play className="size-4 fill-current" /> Play release</Button><QueueCollectionActions tracks={tracks.data ?? []} label={currentRelease.title} /></div>}{!tracks.isError && <TrackList tracks={tracks.data ?? []} isLoading={tracks.isLoading} emptyMessage="No playable HTTPS tracks were found in this release." />}{!!channelCredits.data?.length && <div className="space-y-2"><h3 className="text-lg font-semibold">Release credits</h3><ul className="space-y-1 text-sm text-muted-foreground">{channelCredits.data.map((credit, index) => <li key={`${credit.name}-${index}`}>{credit.website ? <a href={credit.website} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{credit.name}</a> : credit.name}{credit.role ? ` · ${credit.role}` : ''}</li>)}</ul></div>}{!!tracks.credits?.length && <div className="space-y-2"><h3 className="text-lg font-semibold">Track credits</h3><ul className="space-y-1 text-sm text-muted-foreground">{tracks.credits.map((credit, index) => <li key={`${credit.name}-${credit.trackTitle}-${index}`}>{credit.website ? <a href={credit.website} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{credit.name}</a> : credit.name}{credit.role ? ` · ${credit.role}` : ''} — {credit.trackTitle}</li>)}</ul></div>}<p className="text-xs text-muted-foreground">Credits are supplied by the feed when available; checking release credits contacts the feed host and requires browser access permission. Up to 50 tracks are returned per release; HTTPS playback depends on the publisher and browser.</p></section>}
  </div>;
}

const STREAM_SCOPE_COPY: Record<StreamScope, { intro: string; liveDetail: string; liveEmpty: string; recordingsEmpty: string }> = {
  music: {
    intro: 'Music live streams and recordings published on Nostr by TuneStr and other hosts. HLS streams and supported video files play in Ostrify when the publisher’s server and your browser allow it.',
    liveDetail: 'Music streams found on your read relays and TuneStr discovery relays. Checks automatically every minute.',
    liveEmpty: 'No live music streams found in this relay sample right now.',
    recordingsEmpty: 'No TuneStr recordings were found in the recent results.',
  },
  other: {
    intro: 'Live streams and recordings published on Nostr by any host, other than the ones tagged as music or published through TuneStr. HLS streams and supported video files play in Ostrify when the publisher’s server and your browser allow it.',
    liveDetail: 'Streams other than music, found on your read relays and stream discovery relays. Checks automatically every minute.',
    liveEmpty: 'No live streams other than music were found in this relay sample right now.',
    recordingsEmpty: 'No recordings other than music were found in the recent results.',
  },
};

/** Section ids per list, so each tab's headings are labelled distinctly. */
const STREAM_SCOPE_IDS: Record<StreamScope, { live: string; recordings: string; recordingsContent: string }> = {
  music: { live: 'tunestr-live-heading', recordings: 'tunestr-recordings-heading', recordingsContent: 'tunestr-recordings-content' },
  other: { live: 'other-streams-live-heading', recordings: 'other-streams-recordings-heading', recordingsContent: 'other-streams-recordings-content' },
};

type StreamScopePanelProps = {
  scope: StreamScope;
  live: ReturnType<typeof useTunestrLiveStreams>;
  feed: ReturnType<typeof useTunestrStreams>;
  recordingsOpen: boolean;
  onToggleRecordings: () => void;
  visibleRecordingCount: number;
  onShowMore: () => void;
};

/** Live streams and recordings for one of the Music page's two stream lists, which never overlap. */
function StreamScopePanel({ scope, live, feed, recordingsOpen, onToggleRecordings, visibleRecordingCount, onShowMore }: StreamScopePanelProps) {
  const copy = STREAM_SCOPE_COPY[scope];
  const ids = STREAM_SCOPE_IDS[scope];
  const tunedStreams = useMemo(() => mergeTunestrPages(feed.data?.pages ?? [], scope), [feed.data, scope]);
  const liveStreams = live.streams;
  const recordings = tunedStreams.filter(stream => !stream.isLive);
  const visibleRecordings = recordings.slice(0, visibleRecordingCount);
  const { openStream } = useTunestrPlayer();

  return (
    <div className="@container space-y-8">
      <div><p className="text-sm text-muted-foreground">{copy.intro}</p></div>
      <section aria-labelledby={ids.live} className="space-y-4">
        <div className="rounded-xl bg-gradient-to-br from-rose-900/60 via-slate-950 to-card p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-rose-500/15 text-rose-200 ring-1 ring-rose-400/30" aria-hidden="true"><Radio className="size-5" /></span>
              <div className="min-w-0">
                <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-rose-200"><span className="relative flex size-2" aria-hidden="true"><span className="absolute inline-flex size-full animate-ping rounded-full bg-rose-400 opacity-75 motion-reduce:animate-none" /><span className="relative inline-flex size-2 rounded-full bg-rose-400" /></span>Live now</p>
                <h2 id={ids.live} className="text-2xl font-bold tracking-tight">Live streams</h2>
                <p className="text-sm text-muted-foreground">{copy.liveDetail}</p>
              </div>
            </div>
            <Button type="button" variant="outline" size="sm" disabled={live.isFetching} onClick={() => void live.refetch()}><RefreshCw className={`size-4 ${live.isFetching ? 'motion-safe:animate-spin' : ''}`} aria-hidden="true" /> {live.isFetching ? 'Checking…' : 'Refresh live streams'}</Button>
          </div>
        </div>
        {live.isLoading && liveStreams.length === 0 && live.completed === 0 && <StreamGridSkeletons label="Checking for live streams" />}
        {(!live.isLoading || live.completed > 0) && !liveStreams.length && <div className="rounded-lg border border-dashed p-6 text-center text-muted-foreground">{live.completed === 0 ? 'Live streams could not be checked right now. Try refreshing or checking your relay settings.' : live.isLoading ? 'No live streams found so far. Still checking other relays…' : live.incomplete ? 'No live streams found in the available relay results. Some relays did not finish, so results may be incomplete.' : copy.liveEmpty}</div>}
        {liveStreams.length > 0 && <div className={STREAM_GRID_CLASS}>{liveStreams.map(stream => <TunestrStreamCard key={stream.id} stream={stream} onSelect={openStream} />)}</div>}
        {liveStreams.some(stream => stream.format === 'nip53' && stream.createdAt < Date.now() / 1000 - 60 * 60) && <p className="text-xs text-muted-foreground">Some live announcements have not been updated in over an hour and may have ended.</p>}
      </section>

      <section aria-labelledby={ids.recordings} className="space-y-4">
        <div className="rounded-xl bg-gradient-to-br from-violet-900/60 via-slate-950 to-card p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-violet-500/15 text-violet-200 ring-1 ring-violet-400/30" aria-hidden="true"><Clapperboard className="size-5" /></span>
              <div className="min-w-0">
                <p className="text-xs font-semibold uppercase tracking-wider text-violet-200">On demand</p>
                <h2 id={ids.recordings} className="text-2xl font-bold tracking-tight">Recordings</h2>
                <p className="text-sm text-muted-foreground">Recent recordings appear first. Load older recordings to browse further back.</p>
              </div>
            </div>
            <Button type="button" variant="outline" size="sm" aria-expanded={recordingsOpen} aria-controls={ids.recordingsContent} onClick={() => onToggleRecordings()}><ChevronDown className={`size-4 transition-transform motion-reduce:transition-none ${recordingsOpen ? 'rotate-180' : ''}`} aria-hidden="true" /> {recordingsOpen ? 'Hide recordings' : `Show recordings${recordings.length ? ` (${recordings.length})` : ''}`}</Button>
          </div>
        </div>
        <div id={ids.recordingsContent} className="space-y-4" hidden={!recordingsOpen}>
          {feed.isLoading && recordings.length === 0 && <StreamGridSkeletons label="Loading recordings" />}
          {!feed.isLoading && !recordings.length && !feed.isError && <div className="rounded-lg border border-dashed p-6 text-center text-muted-foreground">{copy.recordingsEmpty}</div>}
          {recordings.length > 0 && <div className={STREAM_GRID_CLASS}>{visibleRecordings.map(stream => <TunestrStreamCard key={stream.id} stream={stream} onSelect={openStream} />)}</div>}
          {visibleRecordingCount < recordings.length && <Button variant="outline" onClick={() => onShowMore()}>Show more recordings</Button>}
          {feed.hasNextPage && <Button variant="outline" onClick={() => { onShowMore(); void feed.fetchNextPage(); }} disabled={feed.isFetchingNextPage}>{feed.isFetchingNextPage ? 'Loading older recordings…' : 'Load older recordings'}</Button>}
        </div>
      </section>
    </div>
  );
}

export default function MusicDiscovery() {
  useSeoMeta({ title: 'Music — Ostrify', description: 'Discover Nostr, TuneStr, Wavlake, and Odysee music in one place.' });
  const [searchParams, setSearchParams] = useSearchParams();
  const [visibleRecordingCount, setVisibleRecordingCount] = useState(24);
  const [recordingsOpen, setRecordingsOpen] = useState(true);
  const source = searchParams.get('source');
  // The old TuneStr and Other streams tab addresses open Music Streams, so links to them keep working.
  const requestedTab = source === 'tunestr' || source === 'other-streams' ? 'streams' : source;
  const activeTab = requestedTab === 'wavlake' || requestedTab === 'streams' || requestedTab === 'non-music-streams' || requestedTab === 'odysee' || requestedTab === 'podcast-index' || requestedTab === 'publish' ? requestedTab : 'nostr';
  const { user, metadata } = useCurrentUser();
  const feed = useMusicDiscovery(activeTab === 'nostr');
  const tunestr = useTunestrStreams(activeTab === 'streams');
  const live = useTunestrLiveStreams(activeTab === 'streams');
  const otherFeed = useTunestrStreams(activeTab === 'non-music-streams', 'other');
  const otherLive = useTunestrLiveStreams(activeTab === 'non-music-streams', 'other');
  const [hideClips, setHideClips] = useState(true);
  const [nostrSearch, setNostrSearch] = useState('');
  const { config } = useAppContext();
  const relayCount = config.relayMetadata.relays.filter(r => r.read).length;
  const tracks = useMemo(() => {
    const ids = new Set<string>();
    const urls = new Set<string>();
    return (feed.data?.pages.flatMap(page => page.tracks) ?? []).filter(track => {
      if (ids.has(track.id) || urls.has(track.url)) return false;
      ids.add(track.id); urls.add(track.url); return true;
    });
  }, [feed.data]);
  const matchingTracks = useMemo(() => {
    const terms = nostrSearch.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const candidates = hideClips ? tracks.filter(track => track.duration === undefined || track.duration >= 30) : tracks;
    if (!terms.length) return candidates;
    return candidates.filter(track => {
      const searchable = `${track.title} ${track.artist ?? ''} ${track.album ?? ''} ${track.topics.join(' ')}`.toLocaleLowerCase();
      return terms.every(term => searchable.includes(term));
    });
  }, [hideClips, nostrSearch, tracks]);
  const trackPageCount = Math.max(1, Math.ceil(matchingTracks.length / RESULTS_PER_PAGE));
  const [trackPage, setTrackPage] = usePageParam('npage');
  const currentTrackPage = Math.min(trackPage, trackPageCount);
  const filteredTracks = matchingTracks;
  // Failures are combined across every loaded page, so earlier batches still count.
  const failed = useMemo(() => uniqueCountedRelays(feed.data?.pages.flatMap(page => page.failed) ?? []), [feed.data]);
  const playlists = usePublicMusicPlaylists(activeTab === 'nostr');
  const playlistFailed = uniqueCountedRelays(playlists.data?.failedRelays ?? []);
  // Discovery and playlist relay failures are merged into one list per source.
  const nostrFailed = uniqueCountedRelays([...failed, ...playlistFailed]);
  const nostrHasFailed = feed.isError || nostrFailed.length > 0;
  // Wavlake and Tuniverse fetch their data inside their tab components. These are the same
  // query keys, so reading them here shares the cache and does not add requests.
  const wavlakeCatalog = useWavlakeCatalog(undefined, activeTab === 'wavlake');
  const wavlakeRankings = useWavlakeRankedReleases();
  const tuniverseReleases = usePodcastIndexMusic('', activeTab === 'podcast-index');
  const odysee = useOdyseeMusicQuery(activeTab === 'odysee');
  const liveFailedRelays = uniqueCountedRelays(live.incompleteRelays);
  const liveNeverCompleted = !live.isLoading && live.completed === 0;
  const tunestrFailed = useMemo(() => uniqueCountedRelays(tunestr.data?.pages.flatMap(page => page.failed) ?? []), [tunestr.data]);
  const tunestrRevisionsUnconfirmed = tunestr.data?.pages.some(page => page.unconfirmed) ?? false;
  const otherLiveFailedRelays = uniqueCountedRelays(otherLive.incompleteRelays);
  const otherLiveNeverCompleted = !otherLive.isLoading && otherLive.completed === 0;
  const otherFeedFailed = useMemo(() => uniqueCountedRelays(otherFeed.data?.pages.flatMap(page => page.failed) ?? []), [otherFeed.data]);
  const otherFeedRevisionsUnconfirmed = otherFeed.data?.pages.some(page => page.unconfirmed) ?? false;
  // The status badge and Retry follow whichever of the two stream lists is open.
  const isStreamTab = activeTab === 'streams' || activeTab === 'non-music-streams';
  const streamTab = activeTab === 'non-music-streams'
    ? { live: otherLive, feed: otherFeed, liveFailedRelays: otherLiveFailedRelays, liveNeverCompleted: otherLiveNeverCompleted, feedFailed: otherFeedFailed, feedUnconfirmed: otherFeedRevisionsUnconfirmed, recordingsLabel: 'Other recordings' }
    : { live, feed: tunestr, liveFailedRelays, liveNeverCompleted, feedFailed: tunestrFailed, feedUnconfirmed: tunestrRevisionsUnconfirmed, recordingsLabel: 'TuneStr recordings' };

  // Only the active tab's sources feed the badge, matching how the Podcasts page works.
  const pageIssues: PageStatusIssue[] = (() => {
    if (activeTab === 'nostr') return [
      ...(nostrHasFailed ? [{ label: nostrFailed.length ? `${nostrFailed.length} relay${nostrFailed.length === 1 ? '' : 's'} didn't respond` : "Nostr music couldn't be loaded", relays: nostrFailed }] : []),
    ];
    if (isStreamTab) return [
      ...(streamTab.liveFailedRelays.length > 0 || streamTab.liveNeverCompleted ? [{ label: streamTab.liveFailedRelays.length ? `${streamTab.liveFailedRelays.length} live relay${streamTab.liveFailedRelays.length === 1 ? '' : 's'} didn't finish` : 'Live streams could not be checked', relays: streamTab.liveFailedRelays }] : []),
      ...(streamTab.feed.isError ? [{ label: `${streamTab.recordingsLabel} couldn't be loaded` }] : []),
      ...(streamTab.feedFailed.length || streamTab.feedUnconfirmed ? [{ label: streamTab.feedFailed.length ? `${streamTab.feedFailed.length} recording relay${streamTab.feedFailed.length === 1 ? '' : 's'} didn't respond` : 'Some recording revisions could not be checked', relays: streamTab.feedFailed }] : []),
    ];
    if (activeTab === 'wavlake') return [
      ...(wavlakeCatalog.isError ? [{ label: "Wavlake tracks couldn't be loaded" }] : []),
      ...(wavlakeRankings.isError ? [{ label: "Wavlake rankings couldn't be loaded" }] : []),
    ];
    if (activeTab === 'podcast-index') return [
      ...(tuniverseReleases.isError ? [{ label: "Tuniverse music couldn't be loaded" }] : []),
    ];
    if (activeTab === 'odysee') return [
      ...(odysee.isError && !odysee.data ? [{ label: "Odysee videos couldn't be loaded" }] : []),
    ];
    return [];
  })();
  const retryActiveTab = () => {
    // Retry only the sources that are actually reporting problems on this tab.
    if (activeTab === 'nostr') {
      const pending: Promise<unknown>[] = [];
      if (feed.isError || failed.length > 0) pending.push(feed.refetch());
      if (playlists.isError || playlistFailed.length > 0) pending.push(playlists.refetch());
      if (pending.length === 0) pending.push(feed.refetch());
      return Promise.all(pending);
    }
    if (isStreamTab) {
      const pending: Promise<unknown>[] = [];
      if (streamTab.liveFailedRelays.length > 0 || streamTab.liveNeverCompleted) pending.push(streamTab.live.refetch());
      if (streamTab.feed.isError || streamTab.feedFailed.length > 0 || streamTab.feedUnconfirmed) pending.push(streamTab.feed.refetch());
      return Promise.all(pending);
    }
    if (activeTab === 'wavlake') {
      const pending: Promise<unknown>[] = [];
      if (wavlakeCatalog.isError) pending.push(wavlakeCatalog.refetch());
      if (wavlakeRankings.isError) pending.push(wavlakeRankings.refetch());
      return Promise.all(pending);
    }
    if (activeTab === 'podcast-index') return tuniverseReleases.isError ? tuniverseReleases.refetch() : Promise.resolve();
    if (activeTab === 'odysee') return odysee.isError ? odysee.refetch() : Promise.resolve();
    return Promise.resolve();
  };
  const retryingActiveTab = activeTab === 'nostr' ? feed.isFetching || playlists.isFetching : isStreamTab ? streamTab.live.isFetching || streamTab.feed.isFetching : activeTab === 'wavlake' ? wavlakeCatalog.isFetching || wavlakeRankings.isFetching : activeTab === 'podcast-index' ? tuniverseReleases.isFetching : activeTab === 'odysee' ? odysee.isFetching : false;
  const loadMusicTracks = async (requiredTrackCount: number) => {
    if (feed.isFetchingNextPage) return false;
    let loadedTracks = matchingTracks.length;
    let hasMore = feed.hasNextPage;
    while (loadedTracks < requiredTrackCount && hasMore) {
      const result = await feed.fetchNextPage();
      const loaded = result.data?.pages.flatMap(batch => batch.tracks) ?? [];
      const ids = new Set<string>();
      const urls = new Set<string>();
      const unique = loaded.filter(track => {
        if (ids.has(track.id) || urls.has(track.url)) return false;
        ids.add(track.id);
        urls.add(track.url);
        return true;
      });
      const candidates = hideClips ? unique.filter(track => track.duration === undefined || track.duration >= 30) : unique;
      const terms = nostrSearch.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
      loadedTracks = candidates.filter(track => {
        const searchable = `${track.title} ${track.artist ?? ''} ${track.album ?? ''} ${track.topics.join(' ')}`.toLocaleLowerCase();
        return terms.every(term => searchable.includes(term));
      }).length;
      hasMore = Boolean(result.hasNextPage);
    }
    return loadedTracks >= requiredTrackCount;
  };

  return <div className="p-4 sm:p-6 space-y-6">
    <header className="rounded-xl bg-gradient-to-br from-emerald-900/70 via-teal-950 to-card p-6 sm:p-8">
      <div className="flex items-center gap-2 text-emerald-200 text-sm font-semibold uppercase tracking-wider"><Music2 className="size-4" /> Music for every listener</div>
      <h1 className="text-4xl sm:text-5xl font-bold tracking-tight mt-3">Music</h1>
      <p className="text-muted-foreground mt-3 max-w-2xl">Explore music from Nostr, Wavlake, and Podcast Index, plus TuneStr and Odysee videos.</p>
      <PageStatusBadge className="mt-4" showRelaySettingsLink issues={pageIssues} onRetry={retryActiveTab} isRetrying={retryingActiveTab} />
    </header>
    <Tabs value={activeTab} onValueChange={value => setSearchParams(value === 'nostr' ? {} : { source: value }, { replace: true })} className="space-y-6">
      <TabsList aria-label="Music and video sources" className="group-data-[orientation=horizontal]/tabs:h-auto grid w-full max-w-4xl items-start gap-4 bg-transparent p-0 sm:grid-cols-[3fr_2fr]">
        <div role="group" aria-label="Audio sources" className="min-w-0 space-y-2">
          <div aria-hidden="true" className="flex items-center gap-2 px-1 text-base font-bold tracking-wide text-foreground"><span className="flex size-8 items-center justify-center rounded-lg bg-primary/15 text-primary"><Music2 className="size-5" /></span> Audio</div>
          <div className="flex flex-wrap gap-1 rounded-lg bg-muted p-1">
            <TabsTrigger value="nostr" className="min-h-9">Nostr music</TabsTrigger>
            <TabsTrigger value="wavlake" className="min-h-9">Wavlake catalog</TabsTrigger>
            <TabsTrigger value="podcast-index" className="min-h-9">Tuniverse</TabsTrigger>
            {user && <TabsTrigger value="publish" className="publish-cta min-h-9 gap-1.5 px-3.5"><Upload className="size-4" aria-hidden="true" /> Publish</TabsTrigger>}
          </div>
        </div>
        <div role="group" aria-label="Video sources" className="min-w-0 space-y-2">
          <div aria-hidden="true" className="flex items-center gap-2 px-1 text-base font-bold tracking-wide text-foreground"><span className="flex size-8 items-center justify-center rounded-lg bg-primary/15 text-primary"><Video className="size-5" /></span> Video</div>
          <div className="flex flex-wrap gap-1 rounded-lg bg-muted p-1">
            <TabsTrigger value="streams" className="min-h-9">Music Streams</TabsTrigger>
            <TabsTrigger value="non-music-streams" className="min-h-9">Other Streams</TabsTrigger>
            <TabsTrigger value="odysee" className="min-h-9">Odysee</TabsTrigger>
          </div>
        </div>
      </TabsList>
      <TabsContent value="nostr" className="mt-0">
        <div className="space-y-6">
          <div className="flex flex-wrap gap-3"><Link to="/settings" className="inline-flex items-center gap-2 rounded-full bg-secondary px-4 py-2 text-sm font-semibold hover:bg-secondary/80"><Radio className="size-4" /> {relayCount} read {relayCount === 1 ? 'relay' : 'relays'} · Settings</Link></div>
          <div className="space-y-2"><div className="relative max-w-xl"><Search className="absolute left-3 top-1/2 size-5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" /><Input className="h-12 rounded-full bg-secondary pl-11" aria-label="Search Nostr music" placeholder="Search tracks, artists, albums, and tags" value={nostrSearch} onChange={event => { setNostrSearch(event.target.value); setTrackPage(1); }} /></div><p className="text-sm text-muted-foreground">Searches loaded relay tracks by title, artist, album, and tags. Use Next to search older batches.</p></div>
          {feed.isLoading && tracks.length === 0 && <div className="grid grid-cols-2 sm:grid-cols-4 gap-3" aria-label="Loading artist discoveries">{Array.from({ length: 4 }, (_, i) => <div key={i} className="aspect-square rounded-lg bg-muted animate-pulse motion-reduce:animate-none" />)}</div>}
          {!nostrSearch.trim() && tracks.length > 0 && <NostrCollections tracks={tracks} showAllPublishersOption />}
          {!nostrSearch.trim() && <PublicMusicPlaylists enabled={activeTab === 'nostr'} hideStatus />}
          <div className="flex flex-wrap gap-2 items-baseline justify-between"><h2 className="text-2xl font-bold">Discover tracks</h2><p className="text-sm text-muted-foreground">{matchingTracks.length}{nostrSearch.trim() ? ` of ${tracks.length}` : ''} tracks available · discovered from your read relays</p></div>
          <label className="inline-flex items-center gap-2 text-sm text-muted-foreground"><input type="checkbox" checked={hideClips} onChange={event => { setHideClips(event.target.checked); setTrackPage(1); }} className="accent-green-500 size-4" /> Hide clips shorter than 30 seconds (when duration is known)</label>
          {!relayCount && <div className="rounded-lg border border-dashed p-6 text-muted-foreground">No read relays enabled. <Link className="text-primary underline" to="/settings">Choose read relays in Settings.</Link></div>}

          {relayCount > 0 && <TrackList tracks={filteredTracks} isLoading={feed.isLoading && tracks.length === 0} emptyMessage={nostrSearch.trim() ? 'No loaded tracks match that search. Try another title, artist, album, or tag.' : 'No playable tracks were found in this batch. Try loading older music or checking your read relays.'} hasMore={feed.hasNextPage} isLoadingMore={feed.isFetchingNextPage} onLoadMore={loadMusicTracks} page={currentTrackPage} onPageChange={nextPage => setTrackPage(Math.max(1, Math.min(trackPageCount + (feed.hasNextPage ? 1 : 0), nextPage)))} />}
          {(filteredTracks.length > 0 || feed.hasNextPage) && <p className="text-xs text-muted-foreground">Results depend on relay availability and the formats each relay stores. Older batches appear after currently loaded tracks.</p>}
        </div>
      </TabsContent>
      <TabsContent value="streams" className="mt-0"><StreamScopePanel scope="music" live={live} feed={tunestr} recordingsOpen={recordingsOpen} onToggleRecordings={() => setRecordingsOpen(open => !open)} visibleRecordingCount={visibleRecordingCount} onShowMore={() => setVisibleRecordingCount(count => count + 24)} /></TabsContent>
      <TabsContent value="non-music-streams" className="mt-0"><StreamScopePanel scope="other" live={otherLive} feed={otherFeed} recordingsOpen={recordingsOpen} onToggleRecordings={() => setRecordingsOpen(open => !open)} visibleRecordingCount={visibleRecordingCount} onShowMore={() => setVisibleRecordingCount(count => count + 24)} /></TabsContent>
      <TabsContent value="wavlake" className="mt-0"><WavlakeDiscovery embedded /></TabsContent>
      <TabsContent value="podcast-index" className="mt-0"><PodcastIndexMusicDiscovery /></TabsContent>
      <TabsContent value="odysee" className="mt-0"><OdyseeDiscovery /></TabsContent>
      {user && <TabsContent value="publish" className="mt-0"><PublishMusicPanel artist={metadata?.display_name || metadata?.name || genUserName(user.pubkey)} artistPubkey={user.pubkey} /></TabsContent>}
    </Tabs>
  </div>;
}
