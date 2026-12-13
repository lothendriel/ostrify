import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { Radio } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { usePlayer } from "@/hooks/usePlayer";
import { readHostedRoom, roomTrackKey, useLiveRoomQueueSender, type ListeningRoom } from "@/hooks/useListeningRooms";
import { usePublishRoomPlayback } from "@/hooks/useListeningRoomPlayback";
import { HOST_SESSION_LIMIT_MS, setHostRoomSession, useHostRoomSession } from "@/lib/hostRoomSession";

/** The host re-sends the room's queue this often, so members who join later get it without a change. */
const QUEUE_RESEND_MS = 60_000;

/**
 * Keeps a host's playback and queue shared while they use the rest of Ostrify. Mounted once in the app
 * shell, so sharing continues after the host leaves the room page. It ends when the host stops it,
 * closes or deletes the room, or after the session limit.
 */
export function HostRoomSharing() {
  const { user } = useCurrentUser();
  const session = useHostRoomSession(user?.pubkey);
  const room = user && session ? readHostedRoom(user.pubkey, session.roomId) : undefined;
  const pubkey = user?.pubkey;

  useEffect(() => {
    if (!pubkey || !session) return;
    // The room was closed or deleted on this device, so there is nothing to share.
    if (!room || room.closed) {
      setHostRoomSession(pubkey, undefined);
      return;
    }
    const remaining = HOST_SESSION_LIMIT_MS - (Date.now() - session.startedAt);
    const timer = window.setTimeout(() => setHostRoomSession(pubkey, undefined), Math.max(0, remaining));
    return () => window.clearTimeout(timer);
  }, [pubkey, session?.roomId, session?.startedAt, room?.closed, !!room]);

  if (!user || !session || !room || room.closed) return null;
  return <ActiveSharing key={session.startedAt} room={room} />;
}

/** Runs while sharing is on. Renders nothing; it only publishes. */
function ActiveSharing({ room }: { room: ListeningRoom }) {
  const player = usePlayer();
  const sendLive = useLiveRoomQueueSender();
  const latest = useRef(room);
  latest.current = room;

  usePublishRoomPlayback(room, player.current?.kind === "music", {
    trackKey: roomTrackKey(player.current),
    playing: player.isPlaying,
    progress: player.progress,
  });

  // Send the queue on start and then regularly, so members who join later or reconnect get it.
  useEffect(() => {
    const send = () => {
      const current = latest.current;
      if (current.details.queue.length) sendLive(current, current.details);
    };
    send();
    const timer = window.setInterval(send, QUEUE_RESEND_MS);
    return () => window.clearInterval(timer);
    // Started once per session; the latest room is read through the ref.
  }, []);

  return null;
}

/** A banner shown across Ostrify while sharing is on, so the host knows playback is being shared. */
export function HostSharingBanner() {
  const { user } = useCurrentUser();
  const session = useHostRoomSession(user?.pubkey);
  if (!user || !session) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 border-b border-border/60 bg-primary/10 px-4 py-2 text-sm">
      <Radio className="size-4 shrink-0 text-primary" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">
        Sharing playback in <span className="font-semibold">{session.title || "your party room"}</span>. Members who follow you stay in step.
      </span>
      <Button asChild variant="ghost" size="sm"><Link to={`/rooms/${session.roomId}`}>Open room</Link></Button>
      <Button type="button" variant="outline" size="sm" onClick={() => setHostRoomSession(user.pubkey, undefined)}>Stop sharing</Button>
    </div>
  );
}
