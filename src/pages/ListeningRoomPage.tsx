import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useSeoMeta } from "@unhead/react";
import { ArrowLeft, Lock, Pause, Play, RefreshCw, RotateCcw, Send, Trash2 } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useListeningRooms, useCloseListeningRoom, useDeleteListeningRoom, useListeningRoomInvite, type ListeningRoom } from "@/hooks/useListeningRooms";
import { useListeningRoomChat } from "@/hooks/useListeningRoomChat";
import { usePlayer } from "@/hooks/usePlayer";
import { useToast } from "@/hooks/useToast";
import { ROOM_KIND } from "@/lib/listeningRoom";
import type { Track } from "@/lib/music";

/** Build the NIP-53 address for a room, used by the chat tags. */
function roomAddress(room: ListeningRoom): string {
  return `${ROOM_KIND}:${room.host}:${room.id}`;
}

function trackFromRoom(room: ListeningRoom): Track {
  return {
    id: room.details.track.id,
    url: room.details.track.url,
    title: room.details.track.title,
    artist: room.details.track.artist,
    pubkey: room.host,
    kind: "music",
    topics: [],
    createdAt: room.createdAt,
  };
}

/** Build a placeholder room from an invite, for when the host's room record has not loaded yet. */
function roomFromInvite(invite: { roomId: string; host: string; key: string; title: string; createdAt: number; track: ListeningRoom["details"]["track"]; members: string[] }): ListeningRoom {
  return {
    id: invite.roomId,
    host: invite.host,
    createdAt: invite.createdAt,
    closed: false,
    key: invite.key,
    details: {
      title: invite.title,
      track: invite.track,
      host: invite.host,
      members: invite.members,
    },
  };
}

export default function ListeningRoomPage() {
  const { roomId = "" } = useParams<{ roomId: string }>();
  const [searchParams] = useSearchParams();
  const hostParam = searchParams.get("host");
  const { user } = useCurrentUser();
  const rooms = useListeningRooms();
  const room = [...(rooms.data?.hosted ?? []), ...(rooms.data?.invited ?? [])].find(item =>
    item.id === roomId && (!hostParam || item.host === hostParam));
  // A join link opened in a fresh tab looks up just this room's invite, instead of waiting for the
  // whole inbox to be scanned, which can stall on a signer that prompts for every message.
  const directInvite = useListeningRoomInvite(roomId, hostParam ?? undefined, !room);
  const invite = rooms.data?.invites.find(item => item.roomId === roomId && (!hostParam || item.host === hostParam)) ?? directInvite.data ?? undefined;
  const roomOrInvite = room ?? (invite ? roomFromInvite(invite) : undefined);
  const [waited, setWaited] = useState(false);

  useEffect(() => {
    if (roomOrInvite) return;
    const timer = setTimeout(() => setWaited(true), 12_000);
    return () => clearTimeout(timer);
  }, [roomOrInvite]);

  useSeoMeta({ title: roomOrInvite ? `${roomOrInvite.details.title} — Ostrify Party Room` : "Ostrify Party Room" });

  if (!user) {
    return <div className="p-6 text-muted-foreground">Log in to open this room.</div>;
  }
  const stillLoading = (rooms.isLoading || directInvite.isLoading) && !roomOrInvite;
  if (stillLoading && !waited) {
    return <div className="p-6 text-sm text-muted-foreground" role="status">Looking for your invitation…</div>;
  }
  if (!roomOrInvite) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-6">
        <p className="text-muted-foreground">
          {waited
            ? "Ostrify could not find an invitation for this room yet. If your signer asked you to approve messages, approve them and check again."
            : "This room is not available. It may have been closed, or you may not have been invited."}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => { void rooms.refetch(); void directInvite.refetch(); }}>
            <RefreshCw className="size-4" /> Check again
          </Button>
          <Button asChild variant="ghost"><Link to="/rooms"><ArrowLeft className="size-4" /> Back to rooms</Link></Button>
        </div>
      </div>
    );
  }

  return <RoomView room={roomOrInvite} />;
}

function RoomView({ room }: { room: ListeningRoom }) {
  const player = usePlayer();
  const { user } = useCurrentUser();
  const { toast } = useToast();
  const address = roomAddress(room);
  const chat = useListeningRoomChat(address, room.key, room.details.members, !room.closed);
  const [draft, setDraft] = useState("");
  const track = trackFromRoom(room);
  const isPlayingThis = player.isPlaying && player.current?.id === track.id;
  const isHost = user?.pubkey === room.host;
  const navigate = useNavigate();
  const closeRoom = useCloseListeningRoom();
  const deleteRoom = useDeleteListeningRoom();

  const togglePlay = () => {
    if (!track.url) return;
    if (isPlayingThis) {
      player.togglePlay();
    } else {
      // Press play together: every member who presses Play starts the room's track.
      player.playQueue([track], 0);
    }
  };

  const send = () => {
    chat.send.mutate(draft, {
      onSuccess: () => setDraft(""),
      onError: error => toast({ title: "Message not sent", description: error.message, variant: "destructive" }),
    });
  };

  const toggleClosed = () => {
    closeRoom.mutate({ room, open: room.closed }, {
      onSuccess: () => {
        void chat.refetch();
        toast({ title: room.closed ? "Room reopened" : "Room closed", description: room.closed ? "Members can chat again." : "The room keeps its history and can be reopened." });
      },
      onError: error => toast({ title: "Could not update room", description: error.message, variant: "destructive" }),
    });
  };

  const removeRoom = () => {
    deleteRoom.mutate(room, {
      onSuccess: ({ deletedMessages }) => {
        toast({ title: "Deletion requested", description: `Asked relays to remove the room and your ${deletedMessages} message${deletedMessages === 1 ? "" : "s"}. Other members' messages and copies already delivered cannot be recalled.` });
        navigate("/rooms");
      },
      onError: error => toast({ title: "Could not delete room", description: error.message, variant: "destructive" }),
    });
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
      <Button asChild variant="ghost" size="sm"><Link to="/rooms"><ArrowLeft className="size-4" /> Rooms</Link></Button>

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-2">
          <p className="text-sm font-semibold uppercase tracking-wider text-primary">{room.closed ? "Closed party room" : "Ostrify Party Room"}</p>
          <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">{room.details.title}</h1>
          <p className="text-muted-foreground">{track.title}{track.artist ? ` · ${track.artist}` : ""} · {room.details.members.length} member{room.details.members.length === 1 ? "" : "s"}</p>
        </div>
        {isHost && (
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={toggleClosed} disabled={closeRoom.isPending}>
              {room.closed ? <RotateCcw className="size-4" /> : <Lock className="size-4" />}
              {room.closed ? "Reopen room" : "Close room"}
            </Button>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive" disabled={deleteRoom.isPending}>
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
                  <AlertDialogAction onClick={removeRoom} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Delete room</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        )}
      </header>

      {room.closed && (
        <p role="status" className="rounded-lg border border-border bg-secondary/30 p-3 text-sm text-muted-foreground">This room is closed. The host can reopen it; chat is paused until then.</p>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <section className="space-y-4 rounded-xl border border-border/60 p-5">
          <p className="text-sm text-muted-foreground">Press play to start this track. Everyone in the room can press play to listen along. Playback is not synced between listeners.</p>
          <Button size="lg" onClick={togglePlay} disabled={!track.url} title={track.url ? undefined : "Waiting for the room's track"} className="rounded-full px-6" aria-label={isPlayingThis ? "Pause" : "Play track"}>
            {isPlayingThis ? <Pause className="size-5 fill-current" /> : <Play className="size-5 fill-current" />}
            {isPlayingThis ? "Pause" : "Play together"}
          </Button>
        </section>

        <aside aria-label="Room chat" className="flex min-h-[420px] flex-col rounded-xl border border-border/60 bg-card">
          <header className="border-b px-4 py-3 font-semibold">Chat</header>
          <div className="flex-1 space-y-3 overflow-y-auto p-4" role="log" aria-live="polite">
            {chat.isLoading && <p className="text-sm text-muted-foreground">Loading messages…</p>}
            {!chat.isLoading && chat.data?.length === 0 && <p className="text-sm text-muted-foreground">No messages yet. Say hello.</p>}
            {chat.data?.map(message => (
              <div key={message.id} className="text-sm">
                <span className="font-mono text-xs text-muted-foreground">{message.pubkey === user?.pubkey ? "You" : `${message.pubkey.slice(0, 8)}…`}</span>
                <p className="break-words">{message.text}</p>
              </div>
            ))}
          </div>
          <form className="flex gap-2 border-t p-3" onSubmit={event => { event.preventDefault(); send(); }}>
            <Input value={draft} onChange={event => setDraft(event.target.value)} maxLength={500} placeholder={room.closed ? "Room is closed" : "Message the room"} aria-label="Message the room" disabled={room.closed} />
            <Button type="submit" size="icon" disabled={room.closed || chat.send.isPending || !draft.trim()} aria-label="Send message"><Send className="size-4" /></Button>
          </form>
        </aside>
      </div>
    </div>
  );
}
