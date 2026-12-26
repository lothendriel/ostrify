import { useEffect, useMemo, useRef, useState } from "react";
import { NavLink, useLocation, useMatch } from "react-router-dom";
import { Home, Search, Library, Plus, Heart, Music, Mic, Users, BookOpen, BarChart3, TrendingUp, Play, Pause, LoaderCircle, ChevronDown, Video, Radio, X, Headphones, HardDrive, RefreshCw, ArrowUpDown, Filter, Settings2, Pin, Tag } from "lucide-react";
import { nip19 } from "nostr-tools";
import { useSavedPlaylists, useSavedPlaylistActions, type SavedPlaylist } from "@/hooks/useSavedPlaylists";
import { useAudiobookLibrary, type SavedAudiobook } from "@/hooks/useAudiobookLibrary";
import { useLibriVoxBook } from "@/hooks/useLibriVox";
import { useGutenbergAudiobook } from "@/hooks/useGutenbergAudiobooks";
import { useNostrAudiobook } from "@/hooks/useNostrAudiobooks";
import { isTrackFromAudiobook } from "@/lib/audiobooks";
import { useFountainRssEpisodes, useFountainShow, useNostrPodcastEpisodesForShow, usePodcastFavorites, usePodcastIndexEpisodes, usePodcastIndexFeed, type PodcastFavorite } from "@/hooks/usePodcasts";
import { useTracksByIds } from "@/hooks/useTracksByIds";
import { usePlayer } from "@/hooks/usePlayer";
import { useActiveSeason } from "@/hooks/useActiveSeason";
import { useDndTheme } from "@/hooks/useDndTheme";
import { useRadioFavorites } from '@/hooks/useRadioFavorites';
import { useToast } from "@/hooks/useToast";
import type { Track } from "@/lib/music";
import { cn } from "@/lib/utils";
import { sanitizeUrl } from "@/lib/sanitize";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { LIKED_SONGS_ID, usePlaylists, type Playlist } from "@/hooks/usePlaylists";
import { useCollabPlaylistInviteScan, useCollaborativePlaylists, type CollaborativePlaylist } from "@/hooks/useCollabPlaylists";
import { collabPlaylistPath } from "@/lib/collabPlaylists";
import { OTHER_STREAMS_FAVORITES_IDENTIFIER, TUNESTR_FAVORITES_IDENTIFIER } from '@/lib/musicPlaylists';
import { useTunestrPlayer } from '@/lib/tunestrPlayerContext';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useSavedStreams } from '@/hooks/useSavedStreams';
import { CreatePlaylistDialog } from "./CreatePlaylistDialog";
import { PlaylistOrganizationDialog } from "./PlaylistOrganizationDialog";
import { useSavedAlbums } from '@/hooks/useSavedAlbums';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useLibraryOrganization } from "@/hooks/useLibraryOrganization";
import { historyTrackRanks, playlistPlayedRank, type PlaylistOrganization } from "@/lib/libraryOrganization";

type PlaylistSort = 'recent' | 'played' | 'az' | 'original';

type MixedLibraryPlaylist =
  | { kind: 'own'; key: string; id: string; title: string; trackIds: string[]; addedAt: number; originalIndex: number; playlist: Playlist }
  | { kind: 'saved'; key: string; id: string; title: string; trackIds: string[]; addedAt: number; originalIndex: number; saved: SavedPlaylist }
  | { kind: 'collab'; key: string; id: string; title: string; trackIds: string[]; addedAt: number; originalIndex: number; playlist: CollaborativePlaylist };

const navItems = [
  { to: "/", label: "Home", icon: Home, end: true },
  { to: "/search", label: "Search", icon: Search },
  { to: "/music", label: "Music", icon: Music },
  { to: "/local", label: "Local Files", icon: HardDrive },
  { to: "/radio", label: "Radio", icon: Radio },
  { to: "/podcasts", label: "Podcasts", icon: Mic },
  { to: "/audiobooks", label: "Audiobooks", icon: BookOpen },
  { to: "/friends", label: "Friends", icon: Users },
  { to: "/analytics", label: "Analytics", icon: BarChart3 },
  { to: "/artist-dashboard", label: "Artist Stats", icon: TrendingUp },
];

const libraryRowClass = (active: boolean) => cn(
  "flex min-w-0 items-center gap-3 overflow-hidden rounded-xl p-2 transition-colors",
  active ? "bg-brand-surface text-foreground shadow-[inset_3px_0_0_var(--primary)]" : "hover:bg-brand-surface",
);

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { user } = useCurrentUser();
  // The logo follows the active seasonal look, including a purchased or previewed holiday theme.
  const activeSeason = useActiveSeason();
  const isDecember = activeSeason === 'december';
  const isOctober = activeSeason === 'october';
  const isNovember = activeSeason === 'november';
  const isValentines = activeSeason === 'valentines';
  const isDnd = useDndTheme();
  const { data: playlists, isLoading } = usePlaylists();
  const savedPlaylists = useSavedPlaylists();
  const collaborativePlaylists = useCollaborativePlaylists();
  const { scan: scanPlaylistInvites, canScan: canScanPlaylistInvites } = useCollabPlaylistInviteScan();
  const audiobookLibrary = useAudiobookLibrary();
  const podcastFavorites = usePodcastFavorites();
  const savedAlbums = useSavedAlbums();
  const { toast } = useToast();
  const [createOpen, setCreateOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [scanningInvites, setScanningInvites] = useState(false);
  const checkPlaylistInvites = async () => {
    if (scanningInvites || !canScanPlaylistInvites) return;
    setScanningInvites(true);
    try {
      const result = await scanPlaylistInvites();
      if (!result.ok) {
        toast({ title: "Could not check playlist invitations", description: "Check your relay connections and signer, then try again.", variant: "destructive" });
      } else if (result.added > 0) {
        toast({
          title: result.added === 1 ? "Playlist invitation added" : `${result.added} playlist invitations added`,
          description: "Collaborative playlists are now in your library.",
        });
      } else {
        toast({ title: "No new playlist invitations" });
      }
    } finally {
      setScanningInvites(false);
    }
  };
  const savedBookIds = new Set([
    ...audiobookLibrary.favoriteBooks.map(book => book.id),
    ...audiobookLibrary.collections.flatMap(collection => collection.audiobookIds),
  ]);
  const savedAudiobooks = audiobookLibrary.savedBooks.filter(book => savedBookIds.has(book.id));
  const liked = playlists?.find((p) => p.isLiked);
  const likedPlaylist = liked ?? { id: LIKED_SONGS_ID, title: "Liked Songs", trackIds: [] };
  const tunestrFavorites = playlists?.find(playlist => playlist.isTunestrFavorites) ?? { id: TUNESTR_FAVORITES_IDENTIFIER, title: 'TuneStr Recordings', trackIds: [] };
  const otherStreamsFavorites = playlists?.find(playlist => playlist.isOtherStreamsFavorites) ?? { id: OTHER_STREAMS_FAVORITES_IDENTIFIER, title: 'Other Streams', trackIds: [] };
  const regular = useMemo(() => (playlists ?? []).filter((p) => !p.isLiked && !p.isTunestrFavorites && !p.isOtherStreamsFavorites), [playlists]);
  const player = usePlayer();
  const libraryOrg = useLibraryOrganization();
  const [playlistFilter, setPlaylistFilter] = useState('all');
  const [playlistSort, setPlaylistSort] = useState<PlaylistSort>('recent');
  const [organizingPlaylist, setOrganizingPlaylist] = useState<{ id: string; title: string }>();
  const historyRanks = useMemo(() => historyTrackRanks(player.history), [player.history]);
  const mixedPlaylists = useMemo<MixedLibraryPlaylist[]>(() => {
    const own: Omit<Extract<MixedLibraryPlaylist, { kind: 'own' }>, 'originalIndex'>[] = regular.map(playlist => ({
      kind: 'own', key: `own:${playlist.id}`, id: playlist.id, title: playlist.title,
      trackIds: playlist.trackIds, addedAt: playlist.event.created_at, playlist,
    }));
    const saved: Omit<Extract<MixedLibraryPlaylist, { kind: 'saved' }>, 'originalIndex'>[] = (savedPlaylists.data ?? []).map(item => ({
      kind: 'saved', key: `saved:${item.id}`, id: item.id, title: item.title,
      trackIds: item.trackIds, addedAt: item.addedAt, saved: item,
    }));
    const collab: Omit<Extract<MixedLibraryPlaylist, { kind: 'collab' }>, 'originalIndex'>[] = (collaborativePlaylists.data ?? []).map(playlist => ({
      kind: 'collab', key: `collab:${playlist.ownerPubkey}:${playlist.id}`, id: playlist.id, title: playlist.title,
      trackIds: playlist.trackIds, addedAt: playlist.createdAt, playlist,
    }));
    return [...own, ...saved, ...collab].map((item, originalIndex) => ({ ...item, originalIndex }));
  }, [regular, savedPlaylists.data, collaborativePlaylists.data]);

  const playlistFilterOptions = useMemo(() => {
    const options: { value: string; label: string }[] = [
      { value: 'all', label: 'All playlists' },
      { value: 'pinned', label: 'Pinned only' },
      ...libraryOrg.tags.map(tag => ({ value: `tag:${tag}`, label: `Tag: #${tag}` })),
    ];
    return options;
  }, [libraryOrg.tags]);
  const activeFilter = playlistFilterOptions.some(option => option.value === playlistFilter) ? playlistFilter : 'all';
  const sortedPlaylists = [...mixedPlaylists.filter(item => {
    if (activeFilter === 'all') return true;
    if (item.kind !== 'own') return false;
    if (activeFilter === 'pinned') return libraryOrg.pinnedPlaylists.has(item.id);
    const details = libraryOrg.organization.playlists[item.id];
    if (activeFilter.startsWith('tag:')) return !!details?.tags.some(tag => tag === activeFilter.slice('tag:'.length));
    return true;
  })].sort((a, b) => {
    const aPinned = a.kind === 'own' && libraryOrg.pinnedPlaylists.has(a.id);
    const bPinned = b.kind === 'own' && libraryOrg.pinnedPlaylists.has(b.id);
    if (aPinned !== bPinned) return aPinned ? -1 : 1;
    if (playlistSort === 'az') return a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true }) || a.id.localeCompare(b.id) || a.originalIndex - b.originalIndex;
    if (playlistSort === 'played') {
      const aRank = playlistPlayedRank(a.trackIds, historyRanks);
      const bRank = playlistPlayedRank(b.trackIds, historyRanks);
      if (aRank !== bRank) return aRank - bRank;
      return b.addedAt - a.addedAt || a.originalIndex - b.originalIndex;
    }
    if (playlistSort === 'original') return a.originalIndex - b.originalIndex;
    return b.addedAt - a.addedAt || a.originalIndex - b.originalIndex;
  });

  return (
    <nav className="flex h-full min-h-0 w-64 flex-col gap-2 overflow-hidden" aria-label="Primary">
      <NavLink
        to="/"
        end
        onClick={onNavigate}
        aria-label="Ostrify home"
        className="ostrify-logo-link relative mx-2 flex items-center gap-3 rounded-xl px-3 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="relative size-11 shrink-0">
          <img src={isDnd ? "/palettes/dnd-logo.png" : isDecember ? "/images/december-logo.png" : isOctober ? "/images/october-logo.png" : isNovember ? "/images/november-logo.png" : isValentines ? "/images/valentines-logo.png" : "/ostrify-logo-512.webp?v=opt-1"} alt="" className={cn("size-full object-contain", !isDnd && !isDecember && !isOctober && !isNovember && !isValentines && "rounded-full")} />
        </span>
        <span className="min-w-0"><span className="block text-xl font-black tracking-tight">Ostrify<span aria-hidden="true" className="text-brand-violet">.</span></span><span className="block text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">Open protocol audio</span></span>
      </NavLink>

      <Collapsible open={menuOpen} onOpenChange={setMenuOpen} className="ostrify-sidebar-panel mx-2 shrink-0 overflow-hidden rounded-2xl">
        <CollapsibleTrigger asChild>
          <Button type="button" variant="ghost" className="group flex h-11 w-full justify-between px-4 text-sm font-semibold text-foreground hover:bg-accent/50" aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"}>
            <span className="flex items-center gap-2"><span aria-hidden="true" className="size-2 rounded-full bg-primary" /> Menu</span>
            <ChevronDown className={cn("size-4 text-muted-foreground transition-transform duration-200", menuOpen && "rotate-180")} />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-accordion-up data-[state=open]:animate-accordion-down">
          <div className="space-y-0.5 px-2 pb-2">
            {navItems.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                onClick={() => {
                  setMenuOpen(false);
                  onNavigate?.();
                }}
                className={({ isActive }) => cn(
                  "flex w-full items-center gap-4 rounded-xl px-3 py-2.5 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  isActive ? "bg-brand-surface text-foreground shadow-[inset_3px_0_0_var(--primary)]" : "text-muted-foreground hover:bg-brand-surface hover:text-foreground",
                )}
              >
                <Icon className="size-5" />
                {label}
              </NavLink>
            ))}
          </div>
        </CollapsibleContent>
      </Collapsible>

      <div className="ostrify-sidebar-panel mx-2 flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl">
        <div className="flex items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2 text-muted-foreground font-semibold text-sm">
            <Library className="size-5 text-brand-violet" />
            Your Library
          </div>
          {user && <div className="flex items-center gap-1">
            {canScanPlaylistInvites && (
              <Button
                variant="ghost"
                size="icon"
                className="size-8 rounded-full text-muted-foreground hover:text-foreground"
                onClick={() => void checkPlaylistInvites()}
                disabled={scanningInvites}
                aria-label="Check for playlist invitations"
                title="Check for playlist invitations"
              >
                <RefreshCw className={cn("size-4", scanningInvites && "animate-spin motion-reduce:animate-none")} />
              </Button>
            )}
            <Button variant="ghost" size="icon" className="size-8 rounded-full text-muted-foreground hover:text-foreground" onClick={() => setCreateOpen(true)} aria-label="Create playlist"><Plus className="size-5" /></Button>
          </div>}
        </div>

        {mixedPlaylists.length > 0 && <div className="space-y-1.5 px-3 pb-2">
          <div className="flex items-center gap-1.5">
            <Filter className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <Select value={activeFilter} onValueChange={setPlaylistFilter}>
              <SelectTrigger className="h-8 min-w-0 flex-1 text-xs" aria-label="Filter playlists">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {playlistFilterOptions.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-1.5">
            <ArrowUpDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <Select value={playlistSort} onValueChange={value => setPlaylistSort(value as PlaylistSort)}>
              <SelectTrigger className="h-8 min-w-0 flex-1 text-xs" aria-label="Sort playlists">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="recent">Recently added</SelectItem>
                <SelectItem value="played">Recently played</SelectItem>
                <SelectItem value="az">A–Z</SelectItem>
                <SelectItem value="original">Original order</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>}

        <ScrollArea type="always" className="flex-1 min-h-0 w-full px-2 pb-2 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:w-full [&_[data-slot=scroll-area-viewport]>div]:min-w-0">
          <div className="w-full min-w-0 space-y-1 [&>*]:min-w-0">
            <RadioFavoritesLibraryItem onNavigate={onNavigate} />
            {!user ? <p className="px-3 py-4 text-sm text-muted-foreground">Log in to create playlists and like songs.</p> : <>
              <NavLink to="/rooms" onClick={onNavigate} className={({ isActive }) => cn(libraryRowClass(isActive), "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring")}>
                <div className="size-11 rounded-md bg-gradient-to-br from-emerald-500 to-teal-700 flex items-center justify-center shrink-0"><Headphones className="size-5 text-white" /></div>
                <div className="min-w-0"><div className="font-medium text-sm truncate">Party Rooms</div><div className="text-xs text-muted-foreground">Listen with friends</div></div>
              </NavLink>
              <NavLink to="/artists" onClick={onNavigate} className={({ isActive }) => cn(libraryRowClass(isActive), "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring")}>
                <div className="size-11 rounded-md bg-gradient-to-br from-sky-500 to-primary flex items-center justify-center shrink-0"><Users className="size-5 text-white" /></div>
                <div className="min-w-0"><div className="font-medium text-sm truncate">Followed Artists</div><div className="text-xs text-muted-foreground">Artists</div></div>
              </NavLink>
              <PlaylistLibraryItem playlist={likedPlaylist} liked albumCount={savedAlbums.albums.length} onNavigate={onNavigate} />
              <StreamsLibraryItem tunestrPlaylist={tunestrFavorites} otherPlaylist={otherStreamsFavorites} onNavigate={onNavigate} />
              <AudiobookLibraryItem books={savedAudiobooks} favoriteCount={audiobookLibrary.favoriteBooks.length} collectionCount={audiobookLibrary.collections.length} onNavigate={onNavigate} />
              <PodcastLibraryItem favorites={podcastFavorites.data} onNavigate={onNavigate} />
              {isLoading && <p className="px-3 py-2 text-sm text-muted-foreground">Loading…</p>}
              {mixedPlaylists.length > 0 && sortedPlaylists.length === 0 && <p className="px-3 py-3 text-sm text-muted-foreground">No playlists match this filter.</p>}
              {sortedPlaylists.map(item => {
                if (item.kind === 'own') return <PlaylistLibraryItem
                  key={item.key}
                  playlist={item.playlist}
                  organization={libraryOrg.getPlaylistOrganization(item.id)}
                  pinned={libraryOrg.isPlaylistPinned(item.id)}
                  onOrganize={() => setOrganizingPlaylist({ id: item.id, title: item.title })}
                  onNavigate={onNavigate}
                />;
                if (item.kind === 'saved') return <SavedPlaylistLibraryItem key={item.key} saved={item.saved} onNavigate={onNavigate} />;
                return <CollaborativePlaylistLibraryItem key={item.key} playlist={item.playlist} onNavigate={onNavigate} />;
              })}
            </>}
          </div>
        </ScrollArea>
      </div>

      <a href="https://shakespeare.diy" target="_blank" rel="noreferrer" className="px-5 py-2 text-xs text-muted-foreground hover:text-foreground transition-colors">Vibed with Shakespeare</a>
      <CreatePlaylistDialog open={createOpen} onOpenChange={setCreateOpen} />
      <PlaylistOrganizationDialog
        open={!!organizingPlaylist}
        onOpenChange={open => { if (!open) setOrganizingPlaylist(undefined); }}
        playlist={organizingPlaylist}
      />
    </nav>
  );
}

function RadioFavoritesLibraryItem({ onNavigate }: { onNavigate?: () => void }) {
  const { favorites } = useRadioFavorites();
  return <NavLink to="/radio-favorites" onClick={onNavigate} className={({ isActive }) => cn(libraryRowClass(isActive), 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring')}>
    <div className="flex size-11 shrink-0 items-center justify-center rounded-md bg-gradient-to-br from-violet-500 to-indigo-800 text-white"><Radio className="size-5" /></div>
    <div className="min-w-0"><div className="truncate text-sm font-medium">Favorite Radio</div><div className="text-xs text-muted-foreground">{favorites.length} {favorites.length === 1 ? 'station' : 'stations'}</div></div>
  </NavLink>;
}

/** A playlist owned by someone else, saved to the listener's library. Titled by the owner's playlist. */
function SavedPlaylistLibraryItem({ saved, onNavigate }: { saved: SavedPlaylist; onNavigate?: () => void }) {
  const location = useLocation();
  const { remove } = useSavedPlaylistActions();
  const href = `/ostrify-playlist/${nip19.npubEncode(saved.ownerPubkey)}?d=${encodeURIComponent(saved.ownerDTag)}`;
  const isActive = location.pathname === `/ostrify-playlist/${nip19.npubEncode(saved.ownerPubkey)}` && new URLSearchParams(location.search).get("d") === saved.ownerDTag;
  const [failedImage, setFailedImage] = useState<string>();
  const savedImage = sanitizeUrl(saved.image);
  const image = savedImage && savedImage !== failedImage ? savedImage : undefined;
  if (!saved.available) {
    return <div className={libraryRowClass(false)}>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-muted-foreground">Unavailable playlist</div>
        <div className="truncate text-xs text-muted-foreground">The owner removed this playlist</div>
      </div>
      <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0" aria-label="Remove unavailable playlist from your library" title="Remove from your library" disabled={remove.isPending} onClick={() => remove.mutate({ id: saved.id })}><X className="size-4" /></Button>
    </div>;
  }
  return <div className={libraryRowClass(isActive)}>
    <NavLink to={href} onClick={onNavigate} className="flex min-w-0 flex-1 items-center gap-3 overflow-hidden rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <div className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-md bg-secondary">
        {image ? <img src={image} alt="" loading="lazy" decoding="async" onError={() => setFailedImage(image)} className="size-full object-cover" /> : <Music className="size-5" />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="break-words text-sm font-medium [overflow-wrap:anywhere]">{saved.title}</div>
        <div className="truncate text-xs text-muted-foreground">{saved.trackIds.length} {saved.trackIds.length === 1 ? 'song' : 'songs'}</div>
      </div>
    </NavLink>
  </div>;
}

/** A public playlist someone else invited the listener to edit, from its library entry. */
function CollaborativePlaylistLibraryItem({ playlist, onNavigate }: { playlist: CollaborativePlaylist; onNavigate?: () => void }) {
  const location = useLocation();
  const href = collabPlaylistPath(playlist.ownerPubkey, playlist.id);
  const isActive = location.pathname === `/playlist/${encodeURIComponent(playlist.id)}` && new URLSearchParams(location.search).get("owner") === playlist.ownerPubkey;
  const [failedImage, setFailedImage] = useState<string>();
  const safeImage = sanitizeUrl(playlist.image);
  const image = safeImage && safeImage !== failedImage ? safeImage : undefined;
  return <div className={libraryRowClass(isActive)}>
    <NavLink to={href} onClick={onNavigate} className="flex min-w-0 flex-1 items-center gap-3 overflow-hidden rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <div className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-md bg-secondary">
        {image ? <img src={image} alt="" loading="lazy" decoding="async" onError={() => setFailedImage(image)} className="size-full object-cover" /> : <Users className="size-5" />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="break-words text-sm font-medium [overflow-wrap:anywhere]">{playlist.title}</div>
        <div className="truncate text-xs text-muted-foreground">Collaborative · {playlist.trackIds.length} {playlist.trackIds.length === 1 ? 'song' : 'songs'}</div>
      </div>
    </NavLink>
  </div>;
}

function PlaylistLibraryItem({ playlist, liked = false, albumCount = 0, organization, pinned = false, onOrganize, onNavigate }: { playlist: Pick<Playlist, "id" | "title" | "trackIds" | "image"> & { collaborators?: string[] }; liked?: boolean; albumCount?: number; organization?: PlaylistOrganization; pinned?: boolean; onOrganize?: () => void; onNavigate?: () => void }) {
  const location = useLocation();
  const isActive = liked ? location.pathname === '/liked' || location.pathname === '/saved-albums' : location.pathname === `/playlist/${playlist.id}`;
  const player = usePlayer();
  const { toast } = useToast();
  const [shouldLoad, setShouldLoad] = useState(false);
  const callbacks = useRef({ onNavigate, toast, player, title: playlist.title });
  useEffect(() => {
    callbacks.current = { onNavigate, toast, player, title: playlist.title };
  });
  const tracksQuery = useTracksByIds(playlist.trackIds, liked || location.pathname === `/playlist/${playlist.id}` || shouldLoad);
  const tracks = useMemo(() => tracksQuery.data?.tracks ?? [], [tracksQuery.data]);
  const isQueue = tracks.length > 0 && player.queue.length === tracks.length && player.queue.every((track, index) => track.id === tracks[index]?.id);
  const isPlayingHere = isQueue && player.isPlaying;
  useEffect(() => {
    if (!shouldLoad || tracksQuery.isLoading) return;
    setShouldLoad(false);
    if (tracks.length) {
      callbacks.current.player.playQueue(tracks);
      callbacks.current.onNavigate?.();
    } else {
      callbacks.current.toast({ title: `No playable tracks in ${callbacks.current.title}`, description: "Check your relay connections or try again later." });
    }
  }, [shouldLoad, tracks, tracksQuery.isLoading]);
  const handlePlay = () => {
    if (isQueue) {
      player.togglePlay();
      onNavigate?.();
    } else if (tracks.length) {
      player.playQueue(tracks);
      onNavigate?.();
    } else if (playlist.trackIds.length) {
      setShouldLoad(true);
    } else {
      toast({ title: `No playable tracks in ${playlist.title}`, description: "Add songs to this playlist first." });
    }
  };
  const [failedImage, setFailedImage] = useState<string>();
  const sanitizedImage = sanitizeUrl(playlist.image);
  const image = sanitizedImage && sanitizedImage !== failedImage ? sanitizedImage : undefined;
  const Icon = liked ? Heart : image ? undefined : Music;
  return <div className={libraryRowClass(isActive)}>
    <Button type="button" variant="ghost" size="icon" className={cn("group relative size-11 shrink-0 rounded-md text-white hover:brightness-110 hover:text-white focus-visible:ring-2 focus-visible:ring-ring", liked ? "bg-gradient-to-br from-violet-500 to-primary" : "overflow-hidden bg-secondary")} onClick={handlePlay} disabled={shouldLoad && tracksQuery.isLoading} aria-label={isPlayingHere ? `Pause ${playlist.title}` : `Play ${playlist.title}`} title={isPlayingHere ? `Pause ${playlist.title}` : `Play ${playlist.title}`}>
      {image && !liked ? <img src={image} alt="" loading="lazy" decoding="async" onError={() => setFailedImage(image)} className="absolute inset-0 size-full object-cover opacity-70 group-hover:opacity-30" /> : !isPlayingHere && Icon && <Icon className={cn("size-5 group-hover:hidden", liked && "fill-white")} />}
      {isPlayingHere ? <Pause className="relative z-10 size-5 fill-current" /> : <Play className="absolute z-10 hidden size-5 fill-current group-hover:block" />}
    </Button>
    <NavLink to={liked ? "/liked" : `/playlist/${playlist.id}`} onClick={onNavigate} className="min-w-0 flex-1 overflow-hidden rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <div className="break-words text-sm font-medium [overflow-wrap:anywhere]">{liked ? 'Saved Music' : playlist.title}</div>
      <div className="text-xs text-muted-foreground">{playlist.trackIds.length} songs{playlist.collaborators?.length ? ' · collaborative' : ''}{liked && ` · ${albumCount} ${albumCount === 1 ? 'album' : 'albums'}`}</div>
      {!liked && (pinned || !!organization?.tags.length) && <div className="mt-1 flex flex-wrap items-center gap-1">
        {pinned && <span title="Pinned" className="inline-flex items-center rounded bg-primary/15 p-0.5 text-primary"><Pin className="size-2.5" aria-label="Pinned" /></span>}
        {organization?.tags.map(tag => <span key={tag} title={`Tag: #${tag}`} className="inline-flex max-w-full items-center gap-0.5 rounded bg-secondary px-1 py-0.5 text-[10px] leading-none text-muted-foreground"><Tag className="size-2.5 shrink-0" aria-hidden="true" /><span className="truncate">#{tag}</span></span>)}
      </div>}
    </NavLink>
    {!liked && onOrganize && <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0 rounded-full text-muted-foreground hover:text-foreground" onClick={onOrganize} aria-label={`Organize ${playlist.title}`} title="Organize playlist"><Settings2 className="size-4" /></Button>}
  </div>;
}

function StreamsLibraryItem({ tunestrPlaylist, otherPlaylist, onNavigate }: { tunestrPlaylist: Pick<Playlist, 'trackIds'>; otherPlaylist: Pick<Playlist, 'trackIds'>; onNavigate?: () => void }) {
  const location = useLocation();
  const isActive = !!useMatch('/streams');
  const player = usePlayer();
  const { toast } = useToast();
  const { openStream } = useTunestrPlayer();
  const [shouldLoad, setShouldLoad] = useState(false);
  const savedIds = [...tunestrPlaylist.trackIds, ...otherPlaylist.trackIds];
  const saved = useSavedStreams(savedIds, location.pathname === '/streams' || shouldLoad);
  const streams = saved.streams;
  const isPlayingHere = !!streams.length && player.current?.id === streams[0]?.track.id && player.isPlaying;

  useEffect(() => {
    if (!shouldLoad || saved.isLoading) return;
    setShouldLoad(false);
    const stream = streams[0];
    if (stream) openStream(stream);
    else toast({ title: 'No saved streams', description: 'The streams may be unavailable from your current relays.' });
  }, [openStream, shouldLoad, streams, toast, saved.isLoading]);

  const handlePlay = () => {
    if (streams.length) openStream(streams[0]!);
    else if (savedIds.length) setShouldLoad(true);
    else toast({ title: 'No saved streams', description: 'Save a stream first.' });
  };

  return <div className={libraryRowClass(isActive)}>
    <Button type="button" variant="ghost" size="icon" className="group relative size-11 shrink-0 rounded-md bg-gradient-to-br from-rose-500 to-violet-700 text-white hover:text-white" onClick={handlePlay} disabled={shouldLoad && saved.isLoading} aria-label={isPlayingHere ? 'Pause Streams' : 'Play Streams'} title="Play Streams">
      {isPlayingHere ? <Pause className="size-5 fill-current" /> : <><Video className="size-5 group-hover:hidden" /><Play className="absolute hidden size-5 fill-current group-hover:block" /></>}
    </Button>
    <NavLink to="/streams" onClick={onNavigate} className="min-w-0 flex-1 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <div className="truncate text-sm font-medium">Streams</div>
      <div className="text-xs text-muted-foreground">{savedIds.length} saved</div>
    </NavLink>
  </div>;
}

function AudiobookLibraryItem({ books, favoriteCount, collectionCount, onNavigate }: { books: SavedAudiobook[]; favoriteCount: number; collectionCount: number; onNavigate?: () => void }) {
  const isActive = !!useMatch({ path: '/audiobook-library', end: false });
  const player = usePlayer();
  const { toast } = useToast();
  const [selectedBook, setSelectedBook] = useState<SavedAudiobook>();
  const [loading, setLoading] = useState(false);
  const callbacks = useRef({ onNavigate, toast, player });
  useEffect(() => {
    callbacks.current = { onNavigate, toast, player };
  });
  const isAudiobookQueue = books.some(book => isTrackFromAudiobook(player.current, { ...book, id: `${book.source ?? "librivox"}:${book.catalogId ?? book.id.replace(/^(librivox|gutenberg|nostr):/, "")}` }));
  const isAudiobookPlaying = isAudiobookQueue && player.isPlaying;
  const handlePlay = () => {
    if (isAudiobookQueue) {
      player.togglePlay();
      return;
    }
    if (!books.length) {
      toast({ title: "No saved audiobooks", description: "Favorite an audiobook to add it to your library." });
      return;
    }
    const book = books[Math.floor(Math.random() * books.length)];
    if (book) {
      setLoading(true);
      setSelectedBook(book);
    }
  };
  return <>
    <div className={libraryRowClass(isActive)}>
      <Button type="button" variant="ghost" size="icon" className="group size-11 shrink-0 rounded-md bg-gradient-to-br from-rose-500 to-violet-700 text-white hover:brightness-110 hover:text-white focus-visible:ring-2 focus-visible:ring-ring" onClick={handlePlay} disabled={loading} aria-label={isAudiobookPlaying ? "Pause Saved Audiobooks" : "Play Saved Audiobooks"} title="Play a random saved audiobook">
        {loading ? <LoaderCircle className="size-5 animate-spin" /> : isAudiobookPlaying ? <Pause className="size-5 fill-current" /> : <><BookOpen className="size-5 group-hover:hidden" /><Play className="hidden size-5 fill-current group-hover:block" /></>}
      </Button>
      <NavLink to="/audiobook-library" onClick={onNavigate} className="min-w-0 flex-1 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <div className="truncate text-sm font-medium">Saved Audiobooks</div>
        <div className="text-xs text-muted-foreground">{favoriteCount} favorites · {collectionCount} collections</div>
      </NavLink>
    </div>
    {selectedBook && <AudiobookQueueLoader book={selectedBook} onLoaded={tracks => { callbacks.current.player.playQueue(tracks); setLoading(false); setSelectedBook(undefined); callbacks.current.onNavigate?.(); }} onError={message => { setLoading(false); setSelectedBook(undefined); callbacks.current.toast({ title: "Could not load audiobook", description: message }); }} />}
  </>;
}

function AudiobookQueueLoader({ book, onLoaded, onError }: { book: SavedAudiobook; onLoaded: (tracks: Track[]) => void; onError: (message: string) => void }) {
  const source = book.source ?? "librivox";
  const identifier = book.catalogId ?? book.id.replace(/^(librivox|gutenberg|nostr):/, "");
  const librivox = useLibriVoxBook(source === "librivox" ? identifier : undefined);
  const gutenberg = useGutenbergAudiobook(source === "gutenberg" ? identifier : undefined);
  const nostrBook = useNostrAudiobook(source === "nostr" ? identifier : undefined);
  const active = source === "nostr" ? nostrBook : source === "gutenberg" ? gutenberg : librivox;
  const data = active.data;
  const error = active.error;
  // A Nostr book that loaded without a match was hidden, taken down, or is on other relays.
  const isError = active.isError || (source === "nostr" && nostrBook.isSuccess && !nostrBook.data);
  const callbacks = useRef({ onLoaded, onError });
  useEffect(() => {
    callbacks.current = { onLoaded, onError };
  });
  const handled = useRef(false);
  useEffect(() => {
    if (handled.current) return;
    if (data?.chapters.length) {
      handled.current = true;
      callbacks.current.onLoaded(data.chapters);
    } else if (isError) {
      handled.current = true;
      callbacks.current.onError(error instanceof Error ? error.message : "Chapter recordings could not be loaded.");
    }
  }, [data, error, isError]);
  return null;
}

function PodcastLibraryItem({ favorites, onNavigate }: { favorites: PodcastFavorite[]; onNavigate?: () => void }) {
  const isActive = !!useMatch('/podcast-library');
  const player = usePlayer();
  const { toast } = useToast();
  const [selectedShow, setSelectedShow] = useState<PodcastFavorite>();
  const [loading, setLoading] = useState(false);
  const callbacks = useRef({ onNavigate, toast, player });
  useEffect(() => {
    callbacks.current = { onNavigate, toast, player };
  });
  const shows = favorites.filter(favorite => !favorite.episode);
  const currentShow = player.current?.showId;
  const isSavedShowQueue = !!currentShow && !!player.current && shows.some(show => show.identity === currentShow || show.id === currentShow || (show.source === "nostr" && `nostr:${show.pubkey}` === currentShow) || (show.source === "fountain" && `fountain:show:id:${show.feedGuid}` === currentShow) || (show.source === "podcast-index" && `podcast-index:${show.feedId}` === currentShow)) && player.queue.every(track => track.showId === currentShow);
  const isSavedShowPlaying = isSavedShowQueue && player.isPlaying;
  const handlePlay = () => {
    if (isSavedShowQueue) {
      player.togglePlay();
      return;
    }
    if (!shows.length) {
      toast({ title: "No saved podcast shows", description: "Save a podcast show to your library to play its latest episode." });
      return;
    }
    const show = shows[Math.floor(Math.random() * shows.length)];
    if (show) {
      setLoading(true);
      setSelectedShow(show);
    }
  };
  return <>
    <div className={libraryRowClass(isActive)}>
      <Button type="button" variant="ghost" size="icon" className="group size-11 shrink-0 rounded-md bg-gradient-to-br from-fuchsia-600 to-purple-700 text-white hover:brightness-110 hover:text-white focus-visible:ring-2 focus-visible:ring-ring" onClick={handlePlay} disabled={loading} aria-label={isSavedShowPlaying ? "Pause Saved Podcasts" : "Play Saved Podcasts"} title="Play a random saved podcast show">
        {loading ? <LoaderCircle className="size-5 animate-spin" /> : isSavedShowPlaying ? <Pause className="size-5 fill-current" /> : <><Mic className="size-5 group-hover:hidden" /><Play className="hidden size-5 fill-current group-hover:block" /></>}
      </Button>
      <NavLink to="/podcast-library" onClick={onNavigate} className="min-w-0 flex-1 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <div className="truncate text-sm font-medium">Saved Podcasts</div>
        <div className="text-xs text-muted-foreground">{shows.length} shows · {favorites.filter(item => item.episode).length} episodes</div>
      </NavLink>
    </div>
    {selectedShow && <PodcastQueueLoader show={selectedShow} onLoaded={tracks => { callbacks.current.player.playQueue(tracks); setLoading(false); setSelectedShow(undefined); callbacks.current.onNavigate?.(); }} onError={message => { setLoading(false); setSelectedShow(undefined); callbacks.current.toast({ title: "Could not load podcast episodes", description: message }); }} />}
  </>;
}

function PodcastQueueLoader({ show, onLoaded, onError }: { show: PodcastFavorite; onLoaded: (tracks: Track[]) => void; onError: (message: string) => void }) {
  if (show.source === "nostr" && show.pubkey) return <NostrShowQueueLoader show={show} onLoaded={onLoaded} onError={onError} />;
  if (show.source === "fountain") return <FountainShowQueueLoader show={show} onLoaded={onLoaded} onError={onError} />;
  return <PodcastIndexShowQueueLoader show={show} onLoaded={onLoaded} onError={onError} />;
}

function NostrShowQueueLoader({ show, onLoaded, onError }: { show: PodcastFavorite; onLoaded: (tracks: Track[]) => void; onError: (message: string) => void }) {
  const query = useNostrPodcastEpisodesForShow(show.pubkey);
  const tracks = (query.data ?? []).map(track => ({ ...track, showId: `nostr:${show.pubkey}` }));
  return <PodcastTracksLoader tracks={tracks} loading={query.isLoading} error={query.isError ? "Saved show episodes could not be loaded from your relays." : undefined} onLoaded={onLoaded} onError={onError} />;
}

function FountainShowQueueLoader({ show, onLoaded, onError }: { show: PodcastFavorite; onLoaded: (tracks: Track[]) => void; onError: (message: string) => void }) {
  const details = useFountainShow(show.feedGuid);
  const episodes = useFountainRssEpisodes(details.data);
  return <PodcastTracksLoader tracks={episodes.data ?? []} loading={details.isLoading || episodes.isLoading} error={details.isError || episodes.isError ? "Saved Fountain show episodes could not be loaded." : undefined} onLoaded={onLoaded} onError={onError} />;
}

function PodcastIndexShowQueueLoader({ show, onLoaded, onError }: { show: PodcastFavorite; onLoaded: (tracks: Track[]) => void; onError: (message: string) => void }) {
  const feed = usePodcastIndexFeed(show.feedUrl && !show.feedId ? show.feedUrl : undefined);
  const feedId = show.feedId ?? feed.data?.feedId;
  const feedUrl = show.feedUrl ?? feed.data?.feedUrl;
  const episodes = usePodcastIndexEpisodes(feedId, feedUrl, show.title);
  const tracks = (episodes.data ?? []).map(track => ({ ...track, showId: track.showId ?? (feedId ? `podcast-index:${feedId}` : show.identity ?? show.id) }));
  return <PodcastTracksLoader tracks={tracks} loading={(!show.feedId && !!show.feedUrl && feed.isLoading) || episodes.isLoading} error={feed.isError || episodes.isError ? "Saved podcast episodes could not be loaded." : undefined} onLoaded={onLoaded} onError={onError} />;
}

function PodcastTracksLoader({ tracks, loading, error, onLoaded, onError }: { tracks: Track[]; loading: boolean; error?: string; onLoaded: (tracks: Track[]) => void; onError: (message: string) => void }) {
  const callbacks = useRef({ onLoaded, onError });
  useEffect(() => {
    callbacks.current = { onLoaded, onError };
  });
  const handled = useRef(false);
  useEffect(() => {
    if (handled.current || loading) return;
    handled.current = true;
    if (tracks.length) callbacks.current.onLoaded(tracks);
    else callbacks.current.onError(error ?? "No playable episodes were found for this saved show.");
  }, [error, loading, tracks]);
  return null;
}
