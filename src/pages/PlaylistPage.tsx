import { useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useSeoMeta } from "@unhead/react";
import { nip19 } from "nostr-tools";
import { ArrowDownAZ, Music, Pencil, Search, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { usePlaylist, usePlaylistActions } from "@/hooks/usePlaylists";
import { useCollabPlaylistActions, useCollaborativePlaylist } from "@/hooks/useCollabPlaylists";
import { useTracksByIds } from "@/hooks/useTracksByIds";
import { useToast } from "@/hooks/useToast";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { CollectionHeader, LibrarySyncStatus } from "@/components/music/CollectionHeader";
import { TrackList } from "@/components/music/TrackList";
import { CreatePlaylistDialog } from "@/components/music/CreatePlaylistDialog";
import { SharePlaylistButton } from "@/components/music/SharePlaylistButton";
import { EmbedButton } from "@/components/music/EmbedButton";
import { EMBED_COLLECTION_HEIGHT, embedPlaylistUrl } from "@/lib/embed";
import { PlaylistCollaboratorsSection } from "@/components/music/PlaylistCollaborators";
import { PlaylistCursorMarker } from "@/components/music/PlaylistLivePresence";
import { useCollabPlaylistLive } from "@/hooks/useCollabPlaylistLive";
import { usePlayer } from "@/hooks/usePlayer";
import { historyTrackRanks } from "@/lib/libraryOrganization";
import type { Track } from "@/lib/music";

type PlaylistSort = "original" | "recent" | "played" | "title" | "artist";

/** Accept a hex public key or an npub/nprofile in the `owner` query parameter. */
function ownerFromParam(value: string | null): string | undefined {
  if (!value) return undefined;
  if (/^[0-9a-f]{64}$/i.test(value)) return value.toLowerCase();
  try {
    const decoded = nip19.decode(value.replace(/^nostr:/, ""));
    if (decoded.type === "npub") return decoded.data;
    if (decoded.type === "nprofile") return decoded.data.pubkey;
  } catch {
    // Not a NIP-19 identifier: no owner.
  }
  return undefined;
}

const PlaylistPage = () => {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const { user } = useCurrentUser();
  const player = usePlayer();
  const navigate = useNavigate();
  const { toast } = useToast();

  const ownerParam = ownerFromParam(searchParams.get("owner"));
  // A link with another owner opens that owner's collaborative playlist instead of one of mine.
  const hasOtherOwner = !!ownerParam && ownerParam !== user?.pubkey;
  const isOwn = !hasOtherOwner;

  const own = usePlaylist(id, isOwn);
  const collab = useCollaborativePlaylist(hasOtherOwner ? ownerParam : undefined, id, hasOtherOwner);

  const ownerPlaylist = isOwn ? own.data : undefined;
  const sharedPlaylist = hasOtherOwner ? collab.data : undefined;
  const available = !!ownerPlaylist || !!sharedPlaylist;

  const title = ownerPlaylist?.title ?? sharedPlaylist?.title ?? "Playlist";
  const description = ownerPlaylist?.description ?? sharedPlaylist?.description;
  const image = ownerPlaylist?.image ?? sharedPlaylist?.image;
  const trackIds = ownerPlaylist?.trackIds ?? sharedPlaylist?.trackIds;
  const collaborators = ownerPlaylist?.collaborators ?? sharedPlaylist?.collaborators ?? [];
  const ownerPubkey = ownerPlaylist?.event.pubkey ?? sharedPlaylist?.ownerPubkey ?? user?.pubkey ?? "";
  const isLiked = ownerPlaylist?.isLiked ?? false;
  const isTunestrFavorites = ownerPlaylist?.isTunestrFavorites ?? false;
  const isOtherStreamsFavorites = ownerPlaylist?.isOtherStreamsFavorites ?? false;
  const isRegularOwnerPlaylist = !!ownerPlaylist && !isLiked && !isTunestrFavorites && !isOtherStreamsFavorites;

  // Live edits and presence over the WebRTC mesh while a collaborative playlist is open.
  const live = useCollabPlaylistLive(
    available && id && collaborators.length > 0 && ownerPubkey
      ? { ownerPubkey, id, collaborators }
      : undefined,
  );

  const playlistLoading = isOwn ? own.isLoading : collab.isLoading;
  const isFetchingLibrary = isOwn ? own.isFetching : collab.isFetching;
  const isLibraryError = isOwn ? own.isError : collab.isError;
  const isPartial = isOwn ? !!own.isPartial : false;
  const hasReadRelays = isOwn ? own.hasReadRelays : collab.hasReadRelays;
  const refetchLibrary = isOwn ? own.refetch : collab.refetch;

  const { data, isLoading, isFetching, refetch } = useTracksByIds(trackIds);
  const tracks = useMemo(() => data?.tracks ?? [], [data]);
  const trackTitles = useMemo(() => new Map(tracks.map(track => [track.id, track.title])), [tracks]);
  const cursorMarkers = useMemo(() => {
    const markers: Record<string, string[]> = {};
    for (const person of live.presence.values()) {
      if (person.trackId) (markers[person.trackId] ??= []).push(person.pubkey);
    }
    return markers;
  }, [live.presence]);
  const { removeFromPlaylist, reorderPlaylist, deletePlaylist } = usePlaylistActions();
  const { removeTrack: removeCollabTrack, reorder: reorderCollab } = useCollabPlaylistActions();
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [sort, setSort] = useState<PlaylistSort>("original");
  const [filter, setFilter] = useState("");
  const historyRanks = useMemo(() => historyTrackRanks(player.history), [player.history]);
  const sortedTracks = useMemo(() => {
    if (sort === "original") return tracks;
    const time = (track: Track) => Number.isFinite(track.createdAt) && track.createdAt > 0 ? track.createdAt : Number.NEGATIVE_INFINITY;
    const playedRank = (track: Track) => historyRanks.get(track.id) ?? Number.POSITIVE_INFINITY;
    return [...tracks].sort((left, right) => {
      if (sort === "recent") return time(right) - time(left);
      if (sort === "played") {
        const leftRank = playedRank(left);
        const rightRank = playedRank(right);
        return leftRank === rightRank ? 0 : leftRank - rightRank;
      }
      const primary = sort === "title"
        ? left.title.localeCompare(right.title, undefined, { sensitivity: "base", numeric: true })
        : (left.artist ?? "").localeCompare(right.artist ?? "", undefined, { sensitivity: "base", numeric: true });
      return primary || left.title.localeCompare(right.title, undefined, { sensitivity: "base", numeric: true });
    });
  }, [historyRanks, sort, tracks]);
  const visibleTracks = useMemo(() => {
    const normalizedFilter = filter.trim().toLocaleLowerCase();
    if (!normalizedFilter) return sortedTracks;
    return sortedTracks.filter(track => `${track.title} ${track.artist ?? ""}`.toLocaleLowerCase().includes(normalizedFilter));
  }, [filter, sortedTracks]);

  useSeoMeta({ title: `${title} — Ostrify` });

  const handleRemove = (track: Track) => {
    if (sharedPlaylist && id) {
      removeCollabTrack.mutate(
        { playlist: { ownerPubkey: sharedPlaylist.ownerPubkey, id: sharedPlaylist.id }, trackId: track.id },
        { onSuccess: () => toast({ title: "Removed from playlist" }), onError: error => toast({ title: "Could not update playlist", description: error.message, variant: "destructive" }) },
      );
      return;
    }
    if (!ownerPlaylist) return;
    removeFromPlaylist.mutate(
      { playlistId: ownerPlaylist.id, trackId: track.id },
      { onSuccess: () => toast({ title: "Removed from playlist" }), onError: error => toast({ title: 'Could not update playlist', description: error.message, variant: 'destructive' }) },
    );
  };

  const handleReorder = (orderedTracks: Track[]) => {
    if (!trackIds) return;
    if (sharedPlaylist && reorderCollab.isPending) return;
    if (ownerPlaylist && reorderPlaylist.isPending) return;
    const resolvedIds = new Set(tracks.map(track => track.id));
    const orderedResolvedIds = orderedTracks.map(track => track.id);
    const nextTrackIds: string[] = [];
    let resolvedIndex = 0;
    for (const trackId of trackIds) {
      if (resolvedIds.has(trackId)) {
        const nextId = orderedResolvedIds[resolvedIndex];
        if (nextId) nextTrackIds.push(nextId);
        resolvedIndex += 1;
      } else {
        nextTrackIds.push(trackId);
      }
    }
    if (nextTrackIds.length !== trackIds.length || nextTrackIds.every((value, index) => value === trackIds[index])) return;
    if (sharedPlaylist) {
      reorderCollab.mutate(
        { playlist: { ownerPubkey: sharedPlaylist.ownerPubkey, id: sharedPlaylist.id }, trackIds: nextTrackIds },
        { onSuccess: () => toast({ title: "Playlist order saved" }), onError: error => toast({ title: "Could not reorder playlist", description: error.message, variant: "destructive" }) },
      );
      return;
    }
    if (!ownerPlaylist) return;
    reorderPlaylist.mutate({ playlistId: ownerPlaylist.id, trackIds: nextTrackIds, expectedEventId: ownerPlaylist.event.id }, {
      onSuccess: () => toast({ title: "Playlist order saved" }),
      onError: error => toast({ title: "Could not reorder playlist", description: error.message, variant: "destructive" }),
    });
  };

  const handleDelete = () => {
    if (!ownerPlaylist) return;
    deletePlaylist.mutate({ id: ownerPlaylist.id, expectedEventId: ownerPlaylist.event.id }, {
      onSuccess: () => { toast({ title: "Playlist deletion requested" }); navigate("/"); },
      onError: error => toast({ title: "Playlist deletion could not be confirmed", description: error.message, variant: "destructive" }),
    });
  };

  if (!playlistLoading && !available) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-6">
        <h1 className="text-2xl font-bold">Playlist</h1>
        {isOwn ? (
          user
            ? <LibrarySyncStatus name="This playlist" hasReadRelays={own.hasReadRelays} isFetching={own.isFetching} isError={own.isError} isPartial={!!own.isPartial} onRetry={() => Promise.all([own.refetch(), refetch()])} isRetrying={own.isFetching || isFetching} extraIssues={data?.unavailable ? [{ label: `${data.unavailable} saved track${data.unavailable === 1 ? '' : 's'} couldn't be loaded; they remain in your playlist` }] : []} />
            : <p className="text-muted-foreground">Sign in to load your playlists.</p>
        ) : (
          <p className="text-muted-foreground">
            {user
              ? "This collaborative playlist isn't available for you to edit. It may have been deleted, the owner may have removed your access, or you may not be listed as a collaborator."
              : "Sign in to open this collaborative playlist."}
          </p>
        )}
        {hasOtherOwner && !!ownerParam && !!id && (
          <Button type="button" variant="outline" size="sm" asChild>
            <Link to={`/ostrify-playlist/${nip19.npubEncode(ownerParam)}?d=${encodeURIComponent(id)}`}>Open the public playlist page</Link>
          </Button>
        )}
        {isOwn && <p className="text-muted-foreground">{own.isPartial || own.isError || !own.hasReadRelays ? 'This playlist may not have loaded yet.' : 'Playlist not found.'}</p>}
      </div>
    );
  }

  return (
    <div>
      <CollectionHeader
        subtitle={collaborators.length > 0 ? "Collaborative playlist" : "Playlist"}
        title={title}
        description={description}
        image={image}
        icon={<Music className="size-16 text-white/70" />}
        gradient="linear-gradient(to bottom, hsl(141 40% 28%), transparent)"
        tracks={sortedTracks}
        actions={
          available && (
            <>
              <EmbedButton
                src={id && ownerPubkey && (isOwn ? (ownerPlaylist?.isListed ?? true) : true) ? embedPlaylistUrl(ownerPubkey, id) : undefined}
                title={title}
                height={EMBED_COLLECTION_HEIGHT}
                label="Embed playlist player"
                variant="ghost"
                className="size-11 text-muted-foreground hover:text-foreground"
                iconClassName="size-5"
              />
              <SharePlaylistButton
                playlist={{ id: id ?? "", pubkey: ownerPubkey, title, image, isListed: isOwn ? (ownerPlaylist?.isListed ?? true) : true }}
                variant="ghost"
                className="text-muted-foreground hover:text-foreground"
              />
              {ownerPlaylist && (
                <>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="rounded-full text-muted-foreground hover:text-foreground"
                    onClick={() => setEditOpen(true)}
                    aria-label="Edit playlist"
                  >
                    <Pencil className="size-5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="rounded-full text-muted-foreground hover:text-destructive"
                    onClick={() => setDeleteOpen(true)}
                    aria-label="Delete playlist"
                  >
                    <Trash2 className="size-5" />
                  </Button>
                </>
              )}
            </>
          )
        }
      />
      <div className="px-3 sm:px-6">
        {(isRegularOwnerPlaylist || sharedPlaylist) && !!ownerPubkey && !!id && (
          <PlaylistCollaboratorsSection
            playlist={{ id, title, ownerPubkey, collaborators }}
            canInvite={isRegularOwnerPlaylist}
            live={{ presence: live.presence, trackTitle: trackId => trackTitles.get(trackId) }}
          />
        )}
        <div className="mb-4"><LibrarySyncStatus name="This playlist" hasReadRelays={hasReadRelays} isFetching={isFetchingLibrary} isError={isLibraryError} isPartial={isPartial} onRetry={() => Promise.all([refetchLibrary(), refetch()])} isRetrying={isFetchingLibrary || isFetching} extraIssues={data?.unavailable ? [{ label: `${data.unavailable} saved track${data.unavailable === 1 ? '' : 's'} couldn't be loaded; they remain in your playlist` }] : []} /></div>
        {tracks.length > 1 && <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-64">
              <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input value={filter} onChange={event => setFilter(event.target.value)} onKeyDown={event => { if (event.key === "Escape") setFilter(""); }} placeholder="Filter by title or artist" aria-label="Filter playlist tracks by title or artist" maxLength={120} className="h-9 pl-9 pr-9" />
              {filter && <Button type="button" variant="ghost" size="icon" className="absolute right-1 top-1/2 size-7 -translate-y-1/2" onClick={() => setFilter("")} aria-label="Clear playlist track filter"><X className="size-4" /></Button>}
            </div>
            <ArrowDownAZ className="size-4 text-muted-foreground" aria-hidden="true" />
            <Label htmlFor="playlist-sort" className="text-xs text-muted-foreground">Sort by</Label>
            <Select value={sort} onValueChange={value => setSort(value as PlaylistSort)}>
              <SelectTrigger id="playlist-sort" className="h-8 w-40" aria-label="Sort playlist tracks">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="original">Original order</SelectItem>
                <SelectItem value="recent">Recently added</SelectItem>
                <SelectItem value="played">Recently played</SelectItem>
                <SelectItem value="title">Title</SelectItem>
                <SelectItem value="artist">Artist</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {(filter.trim() || sort !== "original") && <p className="text-xs text-muted-foreground">View only · saved playlist order is unchanged.</p>}
          {sort === "original" && !filter.trim() && available && !isLiked && !isTunestrFavorites && <p className="text-xs text-muted-foreground">Drag rows or use the up/down controls to save a new playlist order.</p>}
        </div>}
        {!!data?.unavailable && <p role="status" className="mb-4 text-sm text-muted-foreground">{data.unavailable} saved track(s) could not be loaded right now. They remain in your playlist.</p>}
        {filter.trim() && visibleTracks.length === 0 && !isLoading
          ? <div className="rounded-lg border border-dashed px-6 py-10 text-center">
              <p className="text-muted-foreground">No tracks match “{filter.trim()}”.</p>
              <Button type="button" variant="link" onClick={() => setFilter("")}>Clear filter</Button>
            </div>
          : <TrackList
              tracks={visibleTracks}
              isLoading={isLoading}
              onRemove={handleRemove}
              onReorder={sort === "original" && !filter.trim() && available && !isLiked && !isTunestrFavorites ? handleReorder : undefined}
              onRowFocus={collaborators.length > 0 ? track => live.cursor(track.id) : undefined}
              renderRowMarkers={track => cursorMarkers[track.id]?.length
                ? <span className="flex shrink-0 items-center gap-1">{cursorMarkers[track.id].map(pubkey => <PlaylistCursorMarker key={pubkey} pubkey={pubkey} />)}</span>
                : null}
              emptyMessage={data?.unavailable ? "Your saved songs couldn't be loaded." : sharedPlaylist ? "This playlist is empty. Collaborators can add songs from anywhere using the + menu." : "This playlist is empty. Add songs from anywhere using the + menu."}
            />}
      </div>

      {ownerPlaylist && (
        <CreatePlaylistDialog open={editOpen} onOpenChange={setEditOpen} editing={ownerPlaylist} />
      )}

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this playlist?</AlertDialogTitle>
            <AlertDialogDescription>
              This sends a deletion request to the network. The playlist will be removed from
              Ostrify and from clients that honor deletions.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default PlaylistPage;
