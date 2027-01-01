import { Suspense, type ReactNode } from "react";
import { lazyWithRetry as lazy } from "./lib/lazyWithRetry";
import { Navigate, Route, Routes, useLocation, useParams } from "react-router-dom";
import { nip19 } from "nostr-tools";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { ScrollToTop } from "./components/ScrollToTop";
import { NavigationHistoryProvider } from "./components/NavigationHistory";
import { PlayerProvider } from "./components/PlayerProvider";
import { RadioProvider } from "./components/RadioProvider";
import { AppLayout } from "./components/music/AppLayout";
import { EmbedBrandAccent, EmbedBrandMark } from "./components/music/EmbedBrand";
import { ListeningStatusSync } from "./components/music/ListeningStatusSync";
import { CollabPlaylistSync } from "./components/music/CollabPlaylistSync";
import { UsageReportingSync } from "./components/UsageReportingSync";
import { useArtistBlocklistSync } from "./hooks/useArtistBlocklist";
import { embedAppOrigin } from "./lib/embed";
import { useAudiobookTakedownSync } from "./hooks/useAudiobookTakedowns";
import { TunestrPlayerProvider } from "./components/music/TunestrPlayer";
import { HolidayThemeSync } from "./hooks/useHolidayThemes";

const Index = lazy(() => import("./pages/Index"));
const MusicNewsPage = lazy(() => import("./pages/MusicNewsPage"));
const ListMusicEventPage = lazy(() => import("./pages/ListMusicEventPage"));
const LocalRadioPage = lazy(() => import("./pages/LocalRadioPage"));
const FavoriteRadioPage = lazy(() => import("./pages/LocalRadioPage").then(module => ({ default: module.FavoriteRadioPage })));
const SearchPage = lazy(() => import("./pages/SearchPage"));
const CategoryPage = lazy(() => import("./pages/CategoryPage"));
const FreshOnNostrPage = lazy(() => import("./pages/FreshOnNostrPage"));
const PlaylistPage = lazy(() => import("./pages/PlaylistPage"));
const PublicMusicPlaylistPage = lazy(() => import("./pages/PublicMusicPlaylistPage"));
const SavedMusicPage = lazy(() => import("./pages/LikedSongs"));
const LibraryPage = lazy(() => import("./pages/LibraryPage"));
const StreamsLibraryPage = lazy(() => import("./pages/StreamsLibraryPage"));
const SettingsPage = lazy(() => import("./pages/SettingsPage"));
const PairDevicePage = lazy(() => import("./pages/PairDevicePage"));
const HolidayThemesPage = lazy(() => import("./pages/HolidayThemesPage"));
const PodcastsPage = lazy(() => import("./pages/PodcastsPage"));
const CombinedPodcastEpisodesPage = lazy(() => import("./pages/PodcastsPage").then(module => ({ default: module.CombinedPodcastEpisodesPage })));
const FountainBrowsePage = lazy(() => import("./pages/PodcastsPage").then(module => ({ default: module.FountainBrowsePage })));
const PodcastBrowsePage = lazy(() => import("./pages/PodcastsPage").then(module => ({ default: module.PodcastBrowsePage })));
const NostrPodcastShowPage = lazy(() => import("./pages/PodcastsPage").then(module => ({ default: module.NostrPodcastShowPage })));
const FountainShowPage = lazy(() => import("./pages/FountainShowPage"));
const SavedPodcastsPage = lazy(() => import("./pages/SavedPodcastsPage"));
const WavlakePage = lazy(() => import("./pages/WavlakePage"));
const RankedReleasesPage = lazy(() => import("./pages/WavlakePage").then(module => ({ default: module.RankedReleasesPage })));
const MusicDiscovery = lazy(() => import("./pages/MusicDiscovery"));
const LocalMusicPage = lazy(() => import("./pages/LocalMusicPage"));
const StreamPage = lazy(() => import("./pages/StreamPage"));
const TuniverseArtistPage = lazy(() => import("./pages/MusicDiscovery").then(module => ({ default: module.TuniverseArtistPage })));
const TuniverseSearchPage = lazy(() => import("./pages/MusicDiscovery").then(module => ({ default: module.TuniverseSearchPage })));
const NostrCollectionsPage = lazy(() => import("./components/music/NostrCollections").then(module => ({ default: module.NostrCollectionsPage })));
const CategoryCollectionsPage = lazy(() => import("./components/music/NostrCollections").then(module => ({ default: module.CategoryCollectionsPage })));
const PublicMusicPlaylists = lazy(() => import("./components/music/PublicMusicPlaylists").then(module => ({ default: module.PublicMusicPlaylists })));
const FollowedArtists = lazy(() => import("./pages/FollowedArtists"));
const FriendsPage = lazy(() => import("./pages/FriendsPage"));
const ListeningRoomsPage = lazy(() => import("./pages/ListeningRoomsPage"));
const ListeningRoomPage = lazy(() => import("./pages/ListeningRoomPage"));
const ProfileArtistsPage = lazy(() => import("./pages/FriendsPage").then((module) => ({ default: module.ProfileArtistsPage })));
const MyProfile = lazy(() => import("./pages/MyProfile"));
const MyUploadsManager = lazy(() => import("./components/music/MyUploadsManager").then(module => ({ default: module.MyUploadsManager })));
const AudiobooksPage = lazy(() => import("./pages/AudiobooksPage"));
const AudiobookModerationPage = lazy(() => import("./pages/AudiobookModerationPage"));
const MyAudiobooksPage = lazy(() => import("./pages/MyAudiobooksPage"));
const AudiobookLibraryPage = lazy(() => import("./pages/AudiobookLibraryPage"));
const NIP19Page = lazy(() => import("./pages/NIP19Page").then(module => ({ default: module.NIP19Page })));
const ArtistAlbumPage = lazy(() => import("./pages/ArtistAlbumPage"));
const NotFound = lazy(() => import("./pages/NotFound"));
const ListenPage = lazy(() => import("./pages/ListenPage"));
const AudioDetailPage = lazy(() => import("./pages/AudioDetailPage"));
const AnalyticsPage = lazy(() => import("./pages/AnalyticsPage"));
const ArtistDashboardPage = lazy(() => import("./pages/ArtistDashboardPage"));
const ModeratorHubPage = lazy(() => import("./pages/ModeratorHubPage"));
const EmbedTrackPage = lazy(() => import("./pages/EmbedPage").then(module => ({ default: module.EmbedTrackPage })));
const EmbedPlaylistPage = lazy(() => import("./pages/EmbedPage").then(module => ({ default: module.EmbedPlaylistPage })));
const EmbedAlbumPage = lazy(() => import("./pages/EmbedPage").then(module => ({ default: module.EmbedAlbumPage })));
const EmbedArtistPage = lazy(() => import("./pages/EmbedPage").then(module => ({ default: module.EmbedArtistPage })));

/**
 * Profiles now live at the root (`/:nip19`). Older `/artist/:id` and `/friends/:id` links
 * redirect there, keeping any query string and hash. Anything that isn't a profile
 * identifier gets the standard 404.
 */
function LegacyProfileRedirect({ prefix }: { prefix: "artist" | "friends" }) {
  const { nip19: identifier } = useParams<{ nip19: string }>();
  const { search, hash } = useLocation();
  let isProfile: boolean;
  try {
    const decoded = identifier ? nip19.decode(identifier) : undefined;
    isProfile = decoded?.type === "npub" || decoded?.type === "nprofile";
  } catch {
    isProfile = false;
  }
  if (!identifier || !isProfile) return <NotFound />;
  return <Navigate to={`/${identifier}${search}${hash}`} replace state={{ from: prefix }} />;
}

/**
 * Isolates a crash to the page that caused it. The boundary is keyed by pathname, so
 * navigating elsewhere remounts it and clears the error, while the layout and player stay up.
 */
function RouteErrorBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return <ErrorBoundary key={pathname}>{children}</ErrorBoundary>;
}

/** Keeps the site-wide artist blocklist loaded for every page, signed in or not. */
function ArtistBlocklistSync() {
  useArtistBlocklistSync();
  useAudiobookTakedownSync();
  return null;
}


/** The full Ostrify application: player providers, layout chrome, and app routes. */
function MainApp() {
  return (
    <PlayerProvider>
      <RadioProvider>
        <TunestrPlayerProvider>
          <ListeningStatusSync />
          <CollabPlaylistSync />
          <UsageReportingSync />
          <HolidayThemeSync />
          <ScrollToTop />
          <NavigationHistoryProvider>
            <AppLayout>
              <RouteErrorBoundary>
              <Suspense fallback={<div role="status" className="p-6 text-sm text-muted-foreground">Loading page…</div>}>
                <Routes>
                    <Route path="/" element={<Index />} />
                    <Route path="/audio" element={<AudioDetailPage />} />
                    <Route path="/listen" element={<ListenPage />} />
                    <Route path="/music-news" element={<MusicNewsPage />} />
                    <Route path="/music-news/list-event" element={<ListMusicEventPage />} />
                    <Route path="/radio" element={<LocalRadioPage />} />
                    <Route path="/radio-favorites" element={<FavoriteRadioPage />} />
                    <Route path="/search" element={<SearchPage />} />
                    <Route path="/fresh-on-nostr" element={<FreshOnNostrPage />} />
                    <Route path="/category/:id" element={<CategoryPage />} />
                    <Route path="/category/:id/publishers" element={<CategoryCollectionsPage type="publishers" />} />
                    <Route path="/category/:id/albums" element={<CategoryCollectionsPage type="albums" />} />
                    <Route path="/playlist/:id" element={<PlaylistPage />} />
                    <Route path="/ostrify-playlist/:pubkey" element={<PublicMusicPlaylistPage />} />
                    <Route path="/library" element={<LibraryPage />} />
                    <Route path="/liked" element={<SavedMusicPage section="songs" />} />
                    <Route path="/streams" element={<StreamsLibraryPage />} />
                    <Route path="/tunestr-library" element={<Navigate to="/streams" replace />} />
                    <Route path="/podcasts" element={<PodcastsPage />} />
                    <Route path="/podcasts/episodes" element={<CombinedPodcastEpisodesPage />} />
                    <Route path="/podcasts/fountain/shows" element={<FountainBrowsePage type="shows" />} />
                    <Route path="/podcasts/fountain/episodes" element={<FountainBrowsePage type="episodes" />} />
                    <Route path="/podcasts/nostr/shows" element={<PodcastBrowsePage type="shows" />} />
                    <Route path="/podcasts/nostr/episodes" element={<PodcastBrowsePage type="episodes" />} />
                    <Route path="/podcasts/show/:pubkey" element={<NostrPodcastShowPage />} />
                    <Route path="/podcasts/fountain/:feedGuid" element={<FountainShowPage />} />
                    <Route path="/podcast-library" element={<SavedPodcastsPage />} />
                    <Route path="/saved-albums" element={<SavedMusicPage section="albums" />} />
                    <Route path="/audiobook-library" element={<AudiobookLibraryPage />} />
                    <Route path="/audiobook-library/:id" element={<AudiobookLibraryPage />} />
                    <Route path="/audiobooks" element={<AudiobooksPage />} />
                    <Route path="/audiobooks/gutenberg/:id" element={<AudiobooksPage />} />
                    <Route path="/audiobooks/nostr/:id" element={<AudiobooksPage />} />
                    <Route path="/audiobooks/:id" element={<AudiobooksPage />} />
                    <Route path="/music" element={<MusicDiscovery />} />
                    <Route path="/local" element={<LocalMusicPage />} />
                    <Route path="/stream" element={<StreamPage />} />
                    <Route path="/tuniverse/artist/:feedId" element={<TuniverseArtistPage />} />
                    <Route path="/tuniverse/search" element={<TuniverseSearchPage />} />
                    <Route path="/music/publishers" element={<NostrCollectionsPage type="publishers" />} />
                    <Route path="/music/albums" element={<NostrCollectionsPage type="albums" />} />
                    <Route path="/music/playlists" element={<PublicMusicPlaylists paginatedPage />} />
                    <Route path="/wavlake" element={<MusicDiscovery />} />
                    <Route path="/wavlake/top-artists" element={<RankedReleasesPage type="artist" />} />
                    <Route path="/wavlake/top-albums" element={<RankedReleasesPage type="album" />} />
                    <Route path="/wavlake/:type/:id" element={<WavlakePage />} />
                    <Route path="/artists" element={<FollowedArtists />} />
                    <Route path="/friends" element={<FriendsPage />} />
                    <Route path="/rooms" element={<ListeningRoomsPage />} />
                    <Route path="/rooms/:roomId" element={<ListeningRoomPage />} />
                    <Route path="/analytics" element={<AnalyticsPage />} />
                    <Route path="/artist-dashboard" element={<ArtistDashboardPage />} />
                    <Route path="/artist-dashboard/:nip19" element={<ArtistDashboardPage />} />
                    <Route path="/my-profile" element={<MyProfile />} />
                    <Route path="/my-uploads" element={<MyUploadsManager />} />
                    <Route path="/my-audiobooks" element={<MyAudiobooksPage />} />
                    <Route path="/artist/:nip19/album" element={<ArtistAlbumPage />} />
                    <Route path="/artist/:nip19" element={<LegacyProfileRedirect prefix="artist" />} />
                    <Route path="/friends/:nip19/artists" element={<ProfileArtistsPage />} />
                    <Route path="/friends/:nip19" element={<LegacyProfileRedirect prefix="friends" />} />
                    <Route path="/settings" element={<SettingsPage />} />
                    <Route path="/pair" element={<PairDevicePage />} />
                    <Route path="/holiday-themes" element={<HolidayThemesPage />} />
                    <Route path="/moderator" element={<ModeratorHubPage />} />
                    <Route path="/audiobook-moderation" element={<AudiobookModerationPage />} />
                    {/* NIP-19 route for npub1, note1, naddr1, nevent1, nprofile1 */}
                    <Route path="/:nip19" element={<NIP19Page />} />
                    {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
                    <Route path="*" element={<NotFound />} />
                </Routes>
              </Suspense>
              </RouteErrorBoundary>
            </AppLayout>
          </NavigationHistoryProvider>
        </TunestrPlayerProvider>
      </RadioProvider>
    </PlayerProvider>
  );
}

/** Standalone embed routes render without the app shell or the global player/sync providers. */
function EmbedRoute({ children }: { children: ReactNode }) {
  return <RouteErrorBoundary>
    <Suspense fallback={<div role="status" className="dark relative flex h-svh w-full items-center justify-center bg-card text-muted-foreground">
      <EmbedBrandAccent />
      <EmbedBrandMark />
      <span className="sr-only">Loading embed…</span>
    </div>}>
      {children}
    </Suspense>
  </RouteErrorBoundary>;
}

function EmbedNotFound() {
  return <div className="dark relative flex h-svh w-full flex-col items-center justify-center gap-3 bg-card p-4 text-center text-sm text-muted-foreground">
    <EmbedBrandAccent />
    <EmbedBrandMark />
    <p>This Ostrify embed link isn’t valid.</p>
    <a href={embedAppOrigin()} target="_blank" rel="noopener noreferrer" className="rounded font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">Open Ostrify</a>
  </div>;
}

export function AppRouter() {
  return (
    <>
      <ArtistBlocklistSync />
      <Routes>
        <Route path="/embed/track" element={<EmbedRoute><EmbedTrackPage /></EmbedRoute>} />
        <Route path="/embed/playlist/:pubkey" element={<EmbedRoute><EmbedPlaylistPage /></EmbedRoute>} />
        <Route path="/embed/album/:nip19" element={<EmbedRoute><EmbedAlbumPage /></EmbedRoute>} />
        <Route path="/embed/artist/:nip19" element={<EmbedRoute><EmbedArtistPage /></EmbedRoute>} />
        <Route path="/embed" element={<EmbedNotFound />} />
        <Route path="/embed/*" element={<EmbedNotFound />} />
        <Route path="*" element={<MainApp />} />
      </Routes>
    </>
  );
}
export default AppRouter;
