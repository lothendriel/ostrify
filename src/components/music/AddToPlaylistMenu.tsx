import { useState } from "react";
import { ListPlus, Plus, Check } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { usePlaylists, usePlaylistActions } from "@/hooks/usePlaylists";
import { useCollabPlaylistActions, useCollaborativePlaylists } from "@/hooks/useCollabPlaylists";
import { useToast } from "@/hooks/useToast";
import { CreatePlaylistDialog } from "@/components/music/CreatePlaylistDialog";

interface AddToPlaylistMenuProps {
  trackId: string;
  trigger?: React.ReactNode;
}

/** The "Create new playlist" and playlist target items shared by the popover and mobile submenu. */
export function AddToPlaylistTargets({ trackId, onCreatePlaylist }: { trackId: string; onCreatePlaylist: () => void }) {
  const { user } = useCurrentUser();
  const { data: playlists } = usePlaylists();
  const { addToPlaylist } = usePlaylistActions();
  const { data: collaborativePlaylists } = useCollaborativePlaylists();
  const { addTrack: addToCollaborative } = useCollabPlaylistActions();
  const { toast } = useToast();

  if (!user) return null;

  const regular = (playlists ?? []).filter((p) => !p.isLiked && !p.isTunestrFavorites && !p.isOtherStreamsFavorites);
  const collaborative = collaborativePlaylists ?? [];

  return (
    <>
      <DropdownMenuItem onSelect={onCreatePlaylist}>
        <Plus className="size-4" /> Create new playlist
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      {regular.length === 0 && collaborative.length === 0 ? (
        <div className="px-2 py-3 text-sm text-muted-foreground">No playlists yet</div>
      ) : (
        regular.map((p) => {
          const has = p.trackIds.includes(trackId);
          return (
            <DropdownMenuItem
              key={p.id}
              onSelect={() => {
                if (has) return;
                addToPlaylist.mutate(
                  { playlistId: p.id, trackId },
                  { onSuccess: () => toast({ title: `Added to ${p.title}` }), onError: error => toast({ title: 'Could not update playlist', description: error.message, variant: 'destructive' }) },
                );
              }}
            >
              <span className="truncate flex-1">{p.title}</span>
              {has && <Check className={cn("size-4 text-primary")} />}
            </DropdownMenuItem>
          );
        })
      )}
      {collaborative.length > 0 && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>Collaborative playlists</DropdownMenuLabel>
          {collaborative.map((p) => {
            const has = p.trackIds.includes(trackId);
            return (
              <DropdownMenuItem
                key={`${p.ownerPubkey}:${p.id}`}
                onSelect={() => {
                  if (has) return;
                  addToCollaborative.mutate(
                    { playlist: { ownerPubkey: p.ownerPubkey, id: p.id }, trackId },
                    { onSuccess: () => toast({ title: `Added to ${p.title}` }), onError: error => toast({ title: 'Could not update playlist', description: error.message, variant: 'destructive' }) },
                  );
                }}
              >
                <span className="truncate flex-1">{p.title}</span>
                {has && <Check className={cn("size-4 text-primary")} />}
              </DropdownMenuItem>
            );
          })}
        </>
      )}
    </>
  );
}

export function AddToPlaylistMenu({ trackId, trigger }: AddToPlaylistMenuProps) {
  const { user } = useCurrentUser();
  const { toast } = useToast();
  const [createOpen, setCreateOpen] = useState(false);

  if (!user) return null;

  return (
    <>
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
        {trigger ?? (
          <Button
            variant="ghost"
            size="icon"
            className="rounded-full text-muted-foreground hover:text-foreground"
            aria-label="Add to playlist"
          >
            <ListPlus className="size-[18px]" />
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56" onClick={(e) => e.stopPropagation()}>
        <DropdownMenuLabel>Add to playlist</DropdownMenuLabel>
        <AddToPlaylistTargets trackId={trackId} onCreatePlaylist={() => setCreateOpen(true)} />
      </DropdownMenuContent>
    </DropdownMenu>
    <CreatePlaylistDialog
      open={createOpen}
      onOpenChange={setCreateOpen}
      initialTrackIds={[trackId]}
      onCreated={() => toast({ title: "Playlist created", description: "Track added." })}
    />
    </>
  );
}
