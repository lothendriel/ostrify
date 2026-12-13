import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useSeoMeta } from "@unhead/react";
import { ArrowLeft, Pause, Play, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useListeningRooms, type ListeningRoom } from "@/hooks/useListeningRooms";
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
function roomFromInvite(invite: { roomId: string; host: string; key: string; title: string; createdAt: number }): ListeningRoom {
  return {
    id: invite.roomId,
    host: invite.host,
    createdAt: invite.createdAt,
    closed: false,
    key: invite.key,
    details: {
      title: invite.title,
      track: { title: "Track not loaded yet", url: "", id: "" },
      host: invite.host,
      members: [],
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
  // Fall back to the invite when the room record has not arrived from the host's relays yet,
  // so a join link always opens something instead of a dead end.
  const invite = rooms.data?.invites.find(item => item.roomId === roomId && (!hostParam || item.host === hostParam));
  const roomOrInvite = room ?? (invite ? roomFromInvite(invite) : undefined);

  useSeoMeta({ title: roomOrInvite ? `${roomOrInvite.details.title} — Ostrify` : "Listening room — Ostrify" });

  if (!user) {
    return <div className="p-6 text-muted-foreground">Log in to open this room.</div>;
  }
  if (rooms.isLoading) {
    return <div className="p-6 text-sm text-muted-foreground" role="status">Loading room…</div>;
  }
  if (!roomOrInvite) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-6">
        <p className="text-muted-foreground">This room is not available. It may have been closed, or you may not have been invited.</p>
        <Button asChild variant="outline"><Link to="/rooms"><ArrowLeft className="size-4" /> Back to rooms</Link></Button>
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
  const chat = useListeningRoomChat(address, room.key);
  const [draft, setDraft] = useState("");
  const track = trackFromRoom(room);
  const isPlayingThis = player.isPlaying && player.current?.id === track.id;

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

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
      <Button asChild variant="ghost" size="sm"><Link to="/rooms"><ArrowLeft className="size-4" /> Rooms</Link></Button>

      <header className="space-y-2">
        <p className="text-sm font-semibold uppercase tracking-wider text-primary">Listening room</p>
        <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">{room.details.title}</h1>
        <p className="text-muted-foreground">{track.title}{track.artist ? ` · ${track.artist}` : ""} · {room.details.members.length} member{room.details.members.length === 1 ? "" : "s"}</p>
      </header>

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
            <Input value={draft} onChange={event => setDraft(event.target.value)} maxLength={500} placeholder="Message the room" aria-label="Message the room" />
            <Button type="submit" size="icon" disabled={chat.send.isPending || !draft.trim()} aria-label="Send message"><Send className="size-4" /></Button>
          </form>
        </aside>
      </div>
    </div>
  );
}
