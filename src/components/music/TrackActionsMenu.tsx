import { useState } from "react";
import { ChevronDown, ChevronUp, ListPlus, MoreHorizontal, X, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useToast } from "@/hooks/useToast";
import { streamCollectionFor } from "@/hooks/useTunestrStreams";
import { isLocalTrack, type Track } from "@/lib/music";
import { isQueueableTrack } from "@/lib/queue";
import { AddToPlaylistTargets } from "./AddToPlaylistMenu";
import { CreatePlaylistDialog } from "./CreatePlaylistDialog";
import { LikeMenuItem, PodcastEpisodeSaveMenuItem } from "./LikeButton";
import { QueueActionMenuItems } from "./QueueActionsMenu";

interface TrackActionsMenuProps {
  track: Track;
  zapAvailable: boolean;
  onZap: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onRemove?: () => void;
  removeLabel?: string;
}

/** Compact mobile overflow menu for the row-level track actions. */
export function TrackActionsMenu({ track, zapAvailable, onZap, onMoveUp, onMoveDown, onRemove, removeLabel = "Remove from playlist" }: TrackActionsMenuProps) {
  const { user } = useCurrentUser();
  const { toast } = useToast();
  const [createOpen, setCreateOpen] = useState(false);
  const isLocal = isLocalTrack(track);
  const canSave = !isLocal && track.source !== "librivox";
  const canAddToPlaylist = !!user && !isLocal && track.source !== "librivox" && track.source !== "tunestr";
  const canQueue = track.source !== "tunestr" && isQueueableTrack(track);
  const canReorder = !!(onMoveUp || onMoveDown);
  const hasTopActions = canSave || zapAvailable || canAddToPlaylist;

  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`More actions for ${track.title}`}
            title="More actions"
            className="size-8 rounded-full text-muted-foreground hover:text-foreground"
            onClick={event => event.stopPropagation()}
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-56"
          data-queue-action="true"
          onClick={event => event.stopPropagation()}
        >
          {canSave && (track.kind === "podcast"
            ? <PodcastEpisodeSaveMenuItem track={track} />
            : <LikeMenuItem trackId={track.id} collection={streamCollectionFor(track)} />)}
          {zapAvailable && (
            <DropdownMenuItem onSelect={onZap}>
              <Zap className="size-4 fill-yellow-400 text-yellow-400" />
              {track.kind === "podcast" ? "Send a boostagram" : "Zap artist"}
            </DropdownMenuItem>
          )}
          {canAddToPlaylist && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <ListPlus className="size-4" /> Add to playlist
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent
                className="w-56"
                data-queue-action="true"
                onClick={event => event.stopPropagation()}
              >
                <AddToPlaylistTargets trackId={track.id} onCreatePlaylist={() => setCreateOpen(true)} />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          {hasTopActions && (canQueue || canReorder || !!onRemove) && <DropdownMenuSeparator />}
          {canQueue && <QueueActionMenuItems track={track} />}
          {canReorder && (
            <>
              {canQueue && <DropdownMenuSeparator />}
              <DropdownMenuItem disabled={!onMoveUp} onSelect={() => onMoveUp?.()}>
                <ChevronUp className="size-4" /> Move up
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!onMoveDown} onSelect={() => onMoveDown?.()}>
                <ChevronDown className="size-4" /> Move down
              </DropdownMenuItem>
            </>
          )}
          {onRemove && (
            <>
              {(canQueue || canReorder) && <DropdownMenuSeparator />}
              <DropdownMenuItem onSelect={() => onRemove()} className="text-destructive focus:text-destructive">
                <X className="size-4 text-destructive" /> {removeLabel}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {canAddToPlaylist && (
        <CreatePlaylistDialog
          open={createOpen}
          onOpenChange={setCreateOpen}
          initialTrackIds={[track.id]}
          onCreated={() => toast({ title: "Playlist created", description: "Track added." })}
        />
      )}
    </>
  );
}
