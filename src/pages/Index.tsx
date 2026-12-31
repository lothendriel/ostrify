import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSeoMeta } from "@unhead/react";
import { Link, useLocation } from "react-router-dom";
import { ChevronRight, Leaf, Sun } from "lucide-react";
import { useHomeTracks } from "@/hooks/useHomeTracks";
import { useWavlakeCatalog, useWavlakeGenreCatalog } from "@/hooks/useWavlake";
import { useFreshNostrTracks } from "@/hooks/useFreshNostrTracks";
import { useWithoutBlockedArtists } from "@/hooks/useArtistBlocklist";
import { useNearViewport } from "@/hooks/useNearViewport";
import { usePlayer } from "@/hooks/usePlayer";
import { useFollowedArtists } from "@/hooks/useFollowedArtists";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { usePlaylists } from "@/hooks/usePlaylists";
import { useTracksByIds } from "@/hooks/useTracksByIds";
import { usePodcastIndexHomeMusic } from "@/hooks/usePodcasts";
import { Shelf } from "@/components/music/Shelf";
import { MadeForYouSection } from "@/components/music/MadeForYouSection";
import { LiveStreamPills } from "@/components/music/LiveStreamPills";
import { DailyDiscoverySection } from "@/components/music/DailyDiscoverySection";
import { FreshTracksCarousel } from "@/components/music/FreshTracksCarousel";
import { MusicNewsSection } from "@/components/music/MusicNewsSection";
import { DeferredHomeSection } from "@/components/music/DeferredHomeSection";
import { HomePodcastsSection } from "@/components/music/HomePodcastsSection";
import { FeaturedAudiobooks } from "@/components/music/FeaturedAudiobooks";
import { useActiveSeason } from "@/hooks/useActiveSeason";
import { HomeHero } from "@/components/music/HomeHero";
import { WeeklyDigest } from "@/components/music/WeeklyDigest";
import { HomeGreetingBanner } from "@/components/music/HomeGreetingBanner";
import { HomeGreetingHero } from "@/components/music/HomeGreetingHero";
import { HomeIndexBar } from "@/components/music/HomeIndexBar";
import { GenreChips } from "@/components/music/GenreChips";
import { useAuthor } from "@/hooks/useAuthor";
import { PageStatusBadge, type PageStatusIssue } from "@/components/music/PageStatusBadge";
import { CATEGORIES, categoriesForTrack, groupTracksByCategory } from "@/lib/categories";
import { buildVariedHomeShelf } from "@/lib/homeRecommendations";
import { readHomeShelfHistory, writeHomeShelfHistory } from "@/lib/homeShelfHistory";
import type { Track } from "@/lib/music";
import { useHomeSessionScope } from '@/contexts/HomeSessionContext';
import { isSessionMusicTrack, readHomeSessionSnapshot, writeHomeSessionSnapshot } from '@/lib/homeSession';

const HOME_SHELF_CATEGORIES = CATEGORIES.filter(category => category.id !== "bitcoin");
const HOME_WAVLAKE_GENRES = [...new Set(HOME_SHELF_CATEGORIES.flatMap(category => category.wavlakeGenres ?? []))];
const NO_TUNIVERSE_TRACKS: Track[] = [];
type HomeCategoryShelves = { category: typeof CATEGORIES[number]; tracks: Track[] }[];
function isSavedCategoryShelves(value: unknown): value is Record<string, Track[]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const shelves = value as Record<string, unknown>;
  return HOME_SHELF_CATEGORIES.every(category => {
    const tracks = shelves[category.id];
    return Array.isArray(tracks) && tracks.every(isSessionMusicTrack);
  });
}

function readCategoryShelves(scope: string): HomeCategoryShelves | null {
  const saved = readHomeSessionSnapshot(`genres-tuniverse-v2:${scope}`, isSavedCategoryShelves);
  return saved ? HOME_SHELF_CATEGORIES.map(category => ({ category, tracks: saved[category.id] })) : null;
}

function saveCategoryShelves(scope: string, shelves: HomeCategoryShelves) {
  writeHomeSessionSnapshot(`genres-tuniverse-v2:${scope}`, Object.fromEntries(shelves.map(({ category, tracks }) => [category.id, tracks])));
}

function groupHomeTracksByCategory(allMusic: Track[], genreCatalogTracksByGenre: Map<string, Track[]>): Map<string, Track[]> {
  const groups = new Map(HOME_SHELF_CATEGORIES.map(category => [category.id, [] as Track[]]));
  const genreTracksByCategory = new Map(HOME_SHELF_CATEGORIES.map(category => [
    category.id,
    (category.wavlakeGenres ?? []).flatMap(genre => genreCatalogTracksByGenre.get(genre) ?? []),
  ]));
  const catalogCategoriesByTrack = new Map<Track, Set<string>>();
  for (const [categoryId, tracks] of genreTracksByCategory) {
    for (const track of tracks) {
      const categories = catalogCategoriesByTrack.get(track) ?? new Set<string>();
      categories.add(categoryId);
      catalogCategoriesByTrack.set(track, categories);
    }
  }

  for (const track of allMusic) {
    if (track.kind !== "music") continue;
    const catalogCategories = catalogCategoriesByTrack.get(track) ?? new Set<string>();
    const matchedCategories = new Set(categoriesForTrack(track).filter(categoryId => categoryId !== "general" || catalogCategories.size === 0));
    for (const categoryId of catalogCategories) matchedCategories.add(categoryId);
    for (const category of HOME_SHELF_CATEGORIES) {
      if (!matchedCategories.has(category.id)) continue;
      const groupedTrack = catalogCategories.has(category.id) && category.match.length
        ? { ...track, topics: [...track.topics, category.match[0]] }
        : track;
      groups.get(category.id)?.push(groupedTrack);
    }
  }

  for (const category of HOME_SHELF_CATEGORIES) {
    if (!category.match.length) continue;
    const categoryTracks = groups.get(category.id);
    for (const track of genreTracksByCategory.get(category.id) ?? []) {
      if (track.kind === "music") categoryTracks?.push({ ...track, topics: [...track.topics, category.match[0]] });
    }
  }
  return groups;
}

function freshSnapshotKey(pubkey: string | undefined) {
  return `fresh-nostr:${pubkey ?? "public"}`;
}

function isFreshSnapshot(value: unknown): value is Track[] {
  return Array.isArray(value) && value.length <= 15 && value.every(isSessionMusicTrack);
}

function HomeFreshTracks({ candidates, enabled, sessionScope, fit = "viewport" }: { candidates: Track[]; enabled: boolean; sessionScope?: string; fit?: "viewport" | "container" }) {
  const { user } = useCurrentUser();
  const snapshotKey = freshSnapshotKey(user?.pubkey);
  // Show the last Fresh shelf instantly for this account, then let the live query replace it.
  const stored = useMemo(() => readHomeSessionSnapshot(snapshotKey, isFreshSnapshot), [snapshotKey]);
  // The live query always runs; the snapshot is only a placeholder until it returns.
  const query = useFreshNostrTracks(enabled, sessionScope);
  const liveTracks = useMemo(() => {
    const byUrl = new Map<string, Track>();
    for (const track of [...(query.data ?? []), ...candidates.filter(candidate => candidate.kind === "music" && !!candidate.event)]) {
      const existing = byUrl.get(track.url);
      if (!existing || track.createdAt > existing.createdAt) byUrl.set(track.url, track);
    }
    return [...byUrl.values()].sort((left, right) => right.createdAt - left.createdAt).slice(0, 15);
  }, [candidates, query.data]);
  useEffect(() => {
    if (!enabled || query.isFetching || !query.isSuccess || !liveTracks.length) return;
    writeHomeSessionSnapshot(snapshotKey, liveTracks);
  }, [enabled, query.isFetching, query.isSuccess, liveTracks, snapshotKey]);
  const shownRaw = query.data === undefined && stored ? stored : liveTracks;
  // Snapshots and cached queries can predate a block, so filter at render time too.
  const shown = useWithoutBlockedArtists(shownRaw);
  return <FreshTracksCarousel tracks={shown} isLoading={query.isLoading && shown.length === 0} fit={fit} />;
}

const Index = () => {
  useSeoMeta({
    title: "Ostrify — Music & Podcasts on Nostr",
    description: "A Spotify-style player for music and podcasts published on the Nostr network.",
  });

  const { ref: discoveryTriggerRef, isNearViewport: discoveryEnabled } = useNearViewport<HTMLDivElement>("100px 0px");
  const { ref: featuredAudiobooksRef, isNearViewport: featuredAudiobooksEnabled } = useNearViewport<HTMLDivElement>("300px 0px");
  const { user } = useCurrentUser();
  const { search } = useLocation();
  // Mock-up switch for review: ?layout=current shows the Home layout as it is on main.
  const showCurrentLayout = new URLSearchParams(search).get("layout") === "current";
  const author = useAuthor(user?.pubkey);
  const profileName = author.data?.metadata?.display_name || author.data?.metadata?.name;
  // Greeting artwork follows the active seasonal look, including a purchased or previewed holiday theme.
  const activeSeason = useActiveSeason();
  const isOctober = activeSeason === "october";
  const isNovember = activeSeason === "november";
  const isDecember = activeSeason === "december";
  const isValentines = activeSeason === "valentines";
  const homeAccountScope = useHomeSessionScope();
  const shelfSessionScope = user?.pubkey ?? "public";
  const homeTracksQuery = useHomeTracks(discoveryEnabled, homeAccountScope);
  const tracks = useMemo(() => homeTracksQuery.data?.tracks ?? [], [homeTracksQuery.data]);
  const tracksLoading = homeTracksQuery.isLoading;
  const wavlake = useWavlakeCatalog(undefined, discoveryEnabled, homeAccountScope);
  const wavlakeTracks = useMemo(() => wavlake.data?.pages.flatMap(page => page.tracks) ?? [], [wavlake.data]);
  const tuniverse = usePodcastIndexHomeMusic(discoveryEnabled, homeAccountScope);
  const tuniverseTracks = tuniverse.data?.tracks ?? NO_TUNIVERSE_TRACKS;
  const baseMusic = useMemo(() => [...tracks, ...wavlakeTracks, ...tuniverseTracks], [tracks, wavlakeTracks, tuniverseTracks]);
  const baseSourcesLoading = homeTracksQuery.isLoading || wavlake.isLoading;
  // Podcast Index music fills in after the first sections; it does not hold them in a loading state.
  const musicSourcesLoading = baseSourcesLoading;
  const baseTracksByCategory = useMemo(() => groupTracksByCategory(baseMusic), [baseMusic]);
  const categoriesNeedingCatalog = useMemo(() => new Set(baseSourcesLoading ? [] : HOME_SHELF_CATEGORIES
    .filter(category => category.wavlakeGenres?.length && new Set((baseTracksByCategory.get(category.id) ?? []).map(track => track.url)).size < 8)
    .flatMap(category => category.wavlakeGenres ?? [])), [baseTracksByCategory, baseSourcesLoading]);
  const genreCatalogQueries = useWavlakeGenreCatalog(HOME_WAVLAKE_GENRES, discoveryEnabled, [...categoriesNeedingCatalog], homeAccountScope, true);
  const genreCatalogVersion = genreCatalogQueries.map((query, index) => `${HOME_WAVLAKE_GENRES[index]}:${query.dataUpdatedAt}:${query.isLoading}`).join('|');
  const genreCatalogTracks = useMemo(() => genreCatalogQueries.flatMap(query => query.data ?? []), [genreCatalogVersion]);
  const genreCatalogTracksByGenre = useMemo(() => new Map(HOME_WAVLAKE_GENRES.map((genre, index) => [genre, genreCatalogQueries[index]?.data ?? []] as const)), [genreCatalogVersion]);
  const player = usePlayer();
  const recentHistory = useWithoutBlockedArtists(useMemo(() => player.history.slice(0, 10), [player.history]));
  const followedArtists = useFollowedArtists(discoveryEnabled, homeAccountScope);
  const [pageSeed] = useState(() => crypto.randomUUID());
  const [genreShelfVariations, setGenreShelfVariations] = useState<Record<string, number>>({});
  const pendingGenreRefresh = useRef(new Set<string>());
  const recentShelfHistory = useRef(readHomeShelfHistory(user?.pubkey ?? 'anonymous'));
  const currentShelves = useRef<{ categoryId: string; tracks: Track[] }[]>([]);
  const allMusic = useMemo(() => [...baseMusic, ...genreCatalogTracks], [baseMusic, genreCatalogTracks]);
  const playlists = usePlaylists(discoveryEnabled, homeAccountScope);
  const likedPlaylist = playlists.data?.find(playlist => playlist.isLiked);
  const likedQuery = useTracksByIds(likedPlaylist?.trackIds, discoveryEnabled, [], homeAccountScope);
  const likedTracks = useMemo(() => likedQuery.data?.tracks ?? [], [likedQuery.data]);
  const categoryShelves = useMemo(() => {
    const tracksByCategory = groupHomeTracksByCategory(allMusic, genreCatalogTracksByGenre);
    return HOME_SHELF_CATEGORIES.map(category => {
      const categoryTracks = [...(tracksByCategory.get(category.id) ?? [])];
      const recentlyShown = new Set(recentShelfHistory.current[category.id] ?? []);
      const freshCandidates = categoryTracks.filter(track => !recentlyShown.has(track.id) && !recentlyShown.has(track.url));
      const select = (candidates: typeof allMusic, limit: number) => buildVariedHomeShelf({
        candidates,
        history: player.history,
        liked: likedTracks,
        followedArtists: followedArtists.data ?? [],
        limit,
        variation: genreShelfVariations[category.id] ?? 0,
        seed: `${pageSeed}:${category.id}`,
        familiarSlots: 2,
      });
      const preferred = select(freshCandidates.length >= 4 ? freshCandidates : categoryTracks, 4);
      const selected = preferred.length < 4
        ? [...preferred, ...select(categoryTracks.filter(item => !preferred.some(track => track.id === item.id || track.url === item.url)), 4 - preferred.length)].slice(0, 4)
        : preferred;
      return { category, tracks: selected };
    });
  }, [allMusic, genreCatalogTracksByGenre, genreShelfVariations, pageSeed, player.history, likedTracks, followedArtists.data]);
  const [displayShelves, setDisplayShelves] = useState<{ scope: string; shelves: HomeCategoryShelves } | null>(() => {
    const shelves = readCategoryShelves(shelfSessionScope);
    return shelves ? { scope: shelfSessionScope, shelves } : null;
  });
  const savedCategoryShelves = useMemo(() => readCategoryShelves(shelfSessionScope), [shelfSessionScope]);
  const sessionCategoryShelves = displayShelves?.scope === shelfSessionScope ? displayShelves.shelves : savedCategoryShelves;
  const visibleCategoryShelves = sessionCategoryShelves ?? categoryShelves;
  const orderedCategoryShelves = useMemo(() => [
    ...visibleCategoryShelves.filter(shelf => shelf.tracks.length > 0),
    ...visibleCategoryShelves.filter(shelf => shelf.tracks.length === 0),
  ], [visibleCategoryShelves]);
  const personalizedInputsLoading = playlists.isLoading || likedQuery.isLoading || followedArtists.isLoading;
  const neededCatalogStillLoading = [...categoriesNeedingCatalog].some(genre => {
    const index = HOME_WAVLAKE_GENRES.indexOf(genre);
    return index >= 0 && genreCatalogQueries[index]?.isFetching;
  });

  useEffect(() => {
    const shouldRefreshSnapshot = !sessionCategoryShelves;
    const refreshedCategoryIds = pendingGenreRefresh.current;

    // Disabled queries report isLoading=false, so don't freeze the initially empty
    // shelves before the deferred Home discovery queries have even started.
    if (discoveryEnabled && !baseSourcesLoading && !personalizedInputsLoading && !neededCatalogStillLoading && (shouldRefreshSnapshot || refreshedCategoryIds.size > 0)) {
      const existingShelves = sessionCategoryShelves ?? categoryShelves;
      const shelves = refreshedCategoryIds.size
        ? existingShelves.map(shelf => refreshedCategoryIds.has(shelf.category.id)
          ? categoryShelves.find(candidate => candidate.category.id === shelf.category.id) ?? shelf
          : shelf)
        : categoryShelves;
      const snapshot = { scope: shelfSessionScope, shelves };
      pendingGenreRefresh.current = new Set();
      saveCategoryShelves(shelfSessionScope, shelves);
      setDisplayShelves(snapshot);
    }
  }, [sessionCategoryShelves, categoryShelves, baseSourcesLoading, personalizedInputsLoading, neededCatalogStillLoading, shelfSessionScope, discoveryEnabled]);

  useEffect(() => {
    currentShelves.current = visibleCategoryShelves.map(({ category, tracks: shelfTracks }) => ({ categoryId: category.id, tracks: shelfTracks }));
    if (!sessionCategoryShelves) return;
    const nextHistory = { ...recentShelfHistory.current };
    for (const { categoryId, tracks: shelfTracks } of currentShelves.current) {
      if (!shelfTracks.length) continue;
      nextHistory[categoryId] = [...new Set([...shelfTracks.flatMap(track => [track.id, track.url]), ...(nextHistory[categoryId] ?? [])])].slice(0, 90);
    }
    recentShelfHistory.current = nextHistory;
    writeHomeShelfHistory(nextHistory, user?.pubkey ?? 'anonymous');
  }, [visibleCategoryShelves, sessionCategoryShelves, user?.pubkey]);

  const refreshGenreShelf = (categoryId: string) => {
    const currentShelf = currentShelves.current.find(shelf => shelf.categoryId === categoryId);
    const nextHistory = { ...recentShelfHistory.current };
    if (currentShelf?.tracks.length) {
      nextHistory[categoryId] = [...new Set([
        ...currentShelf.tracks.flatMap(track => [track.id, track.url]),
        ...(recentShelfHistory.current[categoryId] ?? []),
      ])].slice(0, 90);
      recentShelfHistory.current = nextHistory;
      writeHomeShelfHistory(nextHistory, user?.pubkey ?? 'anonymous');
    }
    pendingGenreRefresh.current.add(categoryId);
    setGenreShelfVariations(current => ({ ...current, [categoryId]: (current[categoryId] ?? 0) + 1 }));
  };

  const { greeting, greetingImage } = (() => {
    const hour = new Date().getHours();
    if (hour < 12) return { greeting: "Good morning", greetingImage: "/greeting-morning.webp" };
    if (hour < 18) return { greeting: "Good afternoon", greetingImage: "/greeting-afternoon.webp" };
    return { greeting: "Good evening", greetingImage: "/greeting-evening.webp" };
  })();

  const [homeSectionIssues, setHomeSectionIssues] = useState<PageStatusIssue[]>([]);
  const [homeNewsRetrying, setHomeNewsRetrying] = useState(false);
  const [homeNewsRetrySignal, setHomeNewsRetrySignal] = useState(0);
  const handleHomeSectionIssues = useCallback((issues: PageStatusIssue[]) => setHomeSectionIssues(issues), []);
  const handleHomeNewsRetrying = useCallback((retrying: boolean) => setHomeNewsRetrying(retrying), []);
  const homeIssues: PageStatusIssue[] = [
    ...(homeTracksQuery.data?.failedRelays.length ? [{ label: "Some read relays didn't respond. Showing available music while they're unavailable.", relays: homeTracksQuery.data.failedRelays }] : []),
    ...(homeTracksQuery.isError ? [{ label: "Music couldn't be loaded from your read relays. Genre shelves may be unavailable." }] : []),
    ...(wavlake.isError ? [{ label: "Wavlake catalog results aren't available right now; genre shelves use other available music sources." }] : []),
    ...(tuniverse.catalogFailed || tuniverse.isError || !!tuniverse.data?.failed ? [{ label: "Some Tuniverse music couldn't be loaded; Home shows music from available sources." }] : []),
    ...homeSectionIssues,
  ];
  const retryHome = () => {
    const pending: Promise<unknown>[] = [];
    if (homeTracksQuery.isError || homeTracksQuery.data?.failedRelays.length) pending.push(homeTracksQuery.refetch());
    if (wavlake.isError) pending.push(wavlake.refetch());
    if (tuniverse.catalogFailed) pending.push(tuniverse.catalogRefetch());
    else if (tuniverse.isError || tuniverse.data?.failed) pending.push(tuniverse.refetch());
    for (const query of genreCatalogQueries) if (query.isError) pending.push(query.refetch());
    if (homeSectionIssues.length > 0) setHomeNewsRetrySignal(signal => signal + 1);
    return Promise.all(pending);
  };
  const homeRetrying = homeTracksQuery.isFetching || wavlake.isFetching || tuniverse.isFetching || tuniverse.catalogLoading || genreCatalogQueries.some(query => query.isFetching) || homeNewsRetrying;

  const statusBadge = <PageStatusBadge className="home-relay-status" showRelaySettingsLink issues={homeIssues} onRetry={retryHome} isRetrying={homeRetrying} />;
  const layoutSwitchClass = "ml-auto shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold text-muted-foreground underline decoration-dashed underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
  const greetingIcon = isNovember ? <Leaf aria-hidden="true" className="size-8 shrink-0 fill-orange-500 text-orange-300" /> : !activeSeason && !isValentines ? <Sun aria-hidden="true" className="home-greeting-sun size-10 shrink-0 text-primary" /> : <img src={isOctober ? "/images/october-pumpkin.webp" : isDecember ? "/images/december-hat.webp" : isValentines ? "/images/valentines-heart.webp" : greetingImage} alt="" aria-hidden="true" fetchPriority="high" decoding="async" className="size-10 shrink-0 object-contain" />;

  return (
    <div className="home-page w-full min-w-0 max-w-full space-y-8 overflow-x-clip p-4 sm:p-6">
      {showCurrentLayout ? (
      <>
      {!user && <HomeHero tracks={allMusic} onStartListening={() => document.getElementById('browse-genres-heading')?.scrollIntoView({ behavior: 'smooth', block: 'start' })} />}
      <div className="home-hero relative isolate space-y-8 pt-6 pb-2">
      <div className="flex flex-wrap items-center gap-3">
      <h1 className="home-greeting flex items-center gap-3 text-3xl font-bold tracking-tight">
        <span>{greeting}</span>
        {greetingIcon}
      </h1>
      {statusBadge}
      {showCurrentLayout && <Link to="/" className={layoutSwitchClass}>View proposed layout</Link>}
      </div>

      <HomeGreetingBanner />

      <section aria-labelledby="browse-genres-heading" className="home-genres relative space-y-3 text-center">
        {isOctober && <img src="/images/october-ghost.webp" alt="" aria-hidden="true" className="october-ghost pointer-events-none absolute left-0 top-0 hidden w-20 lg:block" />}
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
          <h2 id="browse-genres-heading" className="text-sm font-semibold text-muted-foreground">Browse genres</h2>
          <Link to="/music" className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline">All music <ChevronRight className="size-3.5" /></Link>
        </div>
        <nav aria-label="Browse music genres" className="flex flex-wrap justify-center gap-2 pb-1">
          {CATEGORIES.map(category => <Link key={category.id} to={`/category/${category.id}`} className="genre-pill rounded-full border border-primary bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-primary">{category.label}</Link>)}
        </nav>
      </section>
      </div>

      <div ref={discoveryTriggerRef} aria-hidden="true" className="mt-0! h-px" />
      <WeeklyDigest className="mt-4!" candidates={allMusic} isLoading={!discoveryEnabled || musicSourcesLoading || neededCatalogStillLoading} sessionScope={homeAccountScope} />
      <LiveStreamPills />
      <div id="home-jump-back-in" className="scroll-mt-4">
        <Shelf title="Jump back in" subtitle="Your recent listening" tracks={recentHistory} dense compactCards />
      </div>
      <div id="home-made-for-you" className="scroll-mt-4">
        <MadeForYouSection candidates={allMusic} isLoading={!discoveryEnabled || musicSourcesLoading || neededCatalogStillLoading} sessionScope={homeAccountScope} />
      </div>
      <div id="home-audiobooks" ref={featuredAudiobooksRef} className="scroll-mt-4">
        <FeaturedAudiobooks enabled={featuredAudiobooksEnabled} />
      </div>
      <div id="home-discover" className="scroll-mt-4">
        <DeferredHomeSection title="Discover something new">{near => <DailyDiscoverySection candidates={allMusic} isLoading={!discoveryEnabled || musicSourcesLoading || neededCatalogStillLoading || !near} active={near} sessionScope={homeAccountScope} />}</DeferredHomeSection>
      </div>

      <DeferredHomeSection title="Music news">{near => <MusicNewsSection enabled={near} home sessionScope={homeAccountScope} onIssuesChange={handleHomeSectionIssues} onRetryingChange={handleHomeNewsRetrying} retrySignal={homeNewsRetrySignal} />}</DeferredHomeSection>
      <DeferredHomeSection title="Fresh on Nostr">{near => <HomeFreshTracks candidates={tracks} enabled={near} sessionScope={homeAccountScope} />}</DeferredHomeSection>
      <div id="home-podcasts" className="scroll-mt-4">
        <DeferredHomeSection title="Podcasts">{near => <HomePodcastsSection enabled={near} sessionScope={homeAccountScope} />}</DeferredHomeSection>
      </div>

      <section aria-label="Browse music by genre" className="grid grid-cols-1 gap-6 sm:grid-cols-2 2xl:grid-cols-3">
        {orderedCategoryShelves.map(({ category, tracks: categoryTracks }) => (
          <DeferredHomeSection key={category.id} title={category.label} rootMargin="600px 0px">
            <Shelf title={category.label} artwork={category.artwork} tracks={categoryTracks} dense compactCards carouselRows={2} seeAllHref={`/category/${category.id}`} carouselClassName="grid-rows-2" onRefresh={() => refreshGenreShelf(category.id)} />
          </DeferredHomeSection>
        ))}
      </section>
      </>
      ) : (
        <>
          {!user && <HomeHero tracks={allMusic} onStartListening={() => document.getElementById('home-jump-back-in')?.scrollIntoView({ behavior: 'smooth', block: 'start' })} />}
          {user && <HomeGreetingHero greeting={greeting} name={profileName} icon={greetingIcon} status={statusBadge} lastTrack={recentHistory[0]} />}

          <div ref={discoveryTriggerRef} aria-hidden="true" className="h-px" />

          <HomeIndexBar>
            {!user && statusBadge}
            <Link to="/?layout=current" className={layoutSwitchClass}>Compare with current layout</Link>
          </HomeIndexBar>

          <WeeklyDigest unframed candidates={allMusic} isLoading={!discoveryEnabled || musicSourcesLoading || neededCatalogStillLoading} sessionScope={homeAccountScope} />
          <LiveStreamPills />

          <div id="home-jump-back-in" className="scroll-mt-16">
            <Shelf title="Jump back in" subtitle="Your recent listening" tracks={recentHistory} dense compactCards />
          </div>
          <div id="home-made-for-you" className="scroll-mt-16">
            <MadeForYouSection candidates={allMusic} isLoading={!discoveryEnabled || musicSourcesLoading || neededCatalogStillLoading} sessionScope={homeAccountScope} />
          </div>
          <div id="home-audiobooks" ref={featuredAudiobooksRef} className="scroll-mt-16">
            <FeaturedAudiobooks enabled={featuredAudiobooksEnabled} />
          </div>
          <div id="home-discover" className="scroll-mt-16">
            <DeferredHomeSection title="Discover something new">{near => <DailyDiscoverySection candidates={allMusic} isLoading={!discoveryEnabled || musicSourcesLoading || neededCatalogStillLoading || !near} active={near} sessionScope={homeAccountScope} />}</DeferredHomeSection>
          </div>

          <div id="home-news" className="scroll-mt-16">
            <DeferredHomeSection title="Music news">{near => <MusicNewsSection enabled={near} home sessionScope={homeAccountScope} onIssuesChange={handleHomeSectionIssues} onRetryingChange={handleHomeNewsRetrying} retrySignal={homeNewsRetrySignal} />}</DeferredHomeSection>
          </div>

          {/* Mock-up: two simple shelves side by side to break up the full-width rows. */}
          <div className="grid grid-cols-1 items-start gap-8 xl:grid-cols-2">
            <div id="home-fresh" className="@container scroll-mt-16">
              <DeferredHomeSection title="Fresh on Nostr">{near => <HomeFreshTracks candidates={tracks} enabled={near} sessionScope={homeAccountScope} fit="container" />}</DeferredHomeSection>
            </div>
            <div id="home-podcasts" className="@container scroll-mt-16">
              <DeferredHomeSection title="Podcasts">{near => <HomePodcastsSection enabled={near} sessionScope={homeAccountScope} fit="container" />}</DeferredHomeSection>
            </div>
          </div>

          <section aria-label="Browse music by genre" className="space-y-4">
            <div id="browse-genres" className="scroll-mt-16">
              <GenreChips decorations={isOctober && <img src="/images/october-ghost.webp" alt="" aria-hidden="true" className="october-ghost pointer-events-none absolute left-0 top-0 hidden w-20 lg:block" />} />
            </div>
            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 2xl:grid-cols-3">
              {orderedCategoryShelves.map(({ category, tracks: categoryTracks }) => (
                <DeferredHomeSection key={category.id} title={category.label} rootMargin="600px 0px">
                  <Shelf title={category.label} artwork={category.artwork} tracks={categoryTracks} dense compactCards carouselRows={2} seeAllHref={`/category/${category.id}`} carouselClassName="grid-rows-2" onRefresh={() => refreshGenreShelf(category.id)} />
                </DeferredHomeSection>
              ))}
            </div>
          </section>
        </>
      )}

      {discoveryEnabled && !tracksLoading && !wavlake.isLoading && !tuniverse.catalogLoading && !tuniverse.feedsPending && allMusic.length === 0 && (
        <div className="rounded-lg border border-dashed border-border px-8 py-16 text-center">
          <p className="mx-auto max-w-sm text-muted-foreground">
            No audio found yet. Try again in a moment, or check your relay connections — music and
            podcasts load live from Nostr.
          </p>
        </div>
      )}
    </div>
  );
};

export default Index;
