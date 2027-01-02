import { Heart } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { LIKED_SONGS_ID, useIsLiked, usePlaylistActions } from "@/hooks/usePlaylists";
import { OTHER_STREAMS_FAVORITES_IDENTIFIER, OTHER_STREAMS_FAVORITES_TITLE, TUNESTR_FAVORITES_IDENTIFIER } from "@/lib/musicPlaylists";
import { useToast } from "@/hooks/useToast";
import { podcastEpisodeFavorite, usePodcastFavoriteActions, usePodcastFavorites } from "@/hooks/usePodcasts";
import type { Track } from "@/lib/music";

function usePodcastSave(track: Track) {
  const favorites = usePodcastFavorites();
  const { toggleFavorite } = usePodcastFavoriteActions();
  const { toast } = useToast();
  const favorite = podcastEpisodeFavorite(track);
  const saved = favorites.data.find(item => item.episode && item.id === favorite.id);
  const pending = toggleFavorite.isPending || (favorites.isEnabled && favorites.isLoading);
  const label = saved ? `Remove ${track.title} from saved podcasts` : `Save ${track.title} to podcasts`;
  const toggle = () => {
    if (!favorites.isEnabled) {
      toast({ title: 'Log in to save podcasts', variant: 'destructive' });
      return;
    }
    toggleFavorite.mutate({ favorite: saved ?? favorite, saved: !saved }, { onSuccess: () => toast({ title: saved ? 'Removed from Saved Podcasts' : 'Added to Saved Podcasts' }) });
  };
  return { saved, pending, label, toggle };
}

export function PodcastEpisodeSaveButton({ track, className, size = 18, showLabel = false }: { track: Track; className?: string; size?: number; showLabel?: boolean }) {
  const { saved, pending, label, toggle } = usePodcastSave(track);

  return <Button type="button" variant="ghost" size={showLabel ? "sm" : "icon"} className={cn("rounded-full", saved ? "text-primary" : "text-muted-foreground hover:text-foreground", className)} aria-label={label} title={label} aria-pressed={!!saved} disabled={pending} onClick={event => {
    event.stopPropagation();
    toggle();
  }}><Heart style={{ width: size, height: size }} className={cn(saved && 'fill-current')} />{showLabel && (saved ? 'Saved' : 'Save episode')}</Button>;
}

export function PodcastEpisodeSaveMenuItem({ track }: { track: Track }) {
  const { saved, pending, label, toggle } = usePodcastSave(track);
  return <DropdownMenuItem disabled={pending} aria-label={label} onSelect={toggle}>
    <Heart className={cn("size-4", saved && "fill-current text-primary")} />
    {saved ? "Remove from saved podcasts" : "Save episode"}
  </DropdownMenuItem>;
}

type LikeCollection = 'songs' | 'tunestr' | 'other-streams';

function useTrackLike(trackId: string, collection?: LikeCollection) {
  const { user } = useCurrentUser();
  const playlistId = collection === 'other-streams'
    ? OTHER_STREAMS_FAVORITES_IDENTIFIER
    : collection === 'tunestr' || trackId.startsWith('30311:') ? TUNESTR_FAVORITES_IDENTIFIER : LIKED_SONGS_ID;
  const collectionTitle = playlistId === TUNESTR_FAVORITES_IDENTIFIER ? 'TuneStr Recordings' : playlistId === OTHER_STREAMS_FAVORITES_IDENTIFIER ? OTHER_STREAMS_FAVORITES_TITLE : 'Liked Songs';
  const liked = useIsLiked(trackId, playlistId);
  const { toggleLike } = usePlaylistActions();
  const { toast } = useToast();

  const toggle = () => {
    if (!user) {
      toast({ title: "Log in to like tracks", variant: "destructive" });
      return;
    }
    toggleLike.mutate({ trackId, liked: !liked, playlistId, title: collectionTitle }, { onSuccess: () => toast({ title: liked ? `Removed from ${collectionTitle}` : `Added to ${collectionTitle}` }), onError: error => toast({ title: 'Could not save your like', description: error.message, variant: 'destructive' }) });
  };

  return { liked, collectionTitle, pending: toggleLike.isPending, toggle };
}

export function LikeMenuItem({ trackId, collection }: { trackId: string; collection?: LikeCollection }) {
  const { liked, collectionTitle, pending, toggle } = useTrackLike(trackId, collection);
  return <DropdownMenuItem disabled={pending} onSelect={toggle}>
    <Heart className={cn("size-4", liked && "fill-current text-primary")} />
    {liked ? `Remove from ${collectionTitle}` : `Add to ${collectionTitle}`}
  </DropdownMenuItem>;
}

interface LikeButtonProps {
  trackId: string;
  className?: string;
  size?: number;
  collection?: LikeCollection;
}

export function LikeButton({ trackId, className, size = 18, collection }: LikeButtonProps) {
  const { liked, collectionTitle, pending, toggle } = useTrackLike(trackId, collection);

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    toggle();
  };

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={handleClick}
      disabled={pending}
      aria-label={liked ? `Remove from ${collectionTitle}` : `Add to ${collectionTitle}`}
      aria-pressed={liked}
      className={cn(
        "rounded-full hover:scale-110 transition-transform",
        liked ? "text-primary" : "text-muted-foreground hover:text-foreground",
        className,
      )}
    >
      <Heart style={{ width: size, height: size }} className={cn(liked && "fill-current")} />
    </Button>
  );
}
