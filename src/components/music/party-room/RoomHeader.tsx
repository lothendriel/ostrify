import { Lock, RotateCcw, Trash2 } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { RoomPresence } from "@/components/music/RoomPresence";
import type { ListeningRoom } from "@/hooks/useListeningRooms";
import type { Track } from "@/lib/music";

/** Room title, track summary, who is listening, and the host's close and delete controls. */
export function RoomHeader({ room, track, isHost, listeningNow, closing, deleting, onToggleClosed, onDelete }: {
  room: ListeningRoom;
  track: Track;
  isHost: boolean;
  listeningNow: string[];
  closing: boolean;
  deleting: boolean;
  onToggleClosed: () => void;
  onDelete: () => void;
}) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="space-y-2">
        <p className="text-sm font-semibold uppercase tracking-wider text-primary">{room.closed ? "Closed party room" : "Ostrify Party Room"}</p>
        <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">{room.details.title}</h1>
        <p className="text-muted-foreground">{track.title}{track.artist ? ` · ${track.artist}` : ""} · {room.details.members.length} member{room.details.members.length === 1 ? "" : "s"}</p>
        <RoomPresence pubkeys={listeningNow} />
      </div>
      {isHost && (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onToggleClosed} disabled={closing}>
            {room.closed ? <RotateCcw className="size-4" /> : <Lock className="size-4" />}
            {room.closed ? "Reopen room" : "Close room"}
          </Button>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive" disabled={deleting}>
                <Trash2 className="size-4" /> Delete room
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete this room?</AlertDialogTitle>
                <AlertDialogDescription>
                  Ostrify will ask relays to remove the room and your own chat messages. Requesting deletion does not guarantee it: relays may ignore the request, other members’ messages stay as they published them, and invitations already delivered to friends cannot be recalled. Consider closing the room instead if you only want to stop new activity.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={onDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Delete room</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      )}
    </header>
  );
}
