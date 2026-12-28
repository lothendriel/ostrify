import { useEffect, useRef } from "react";
import { Link, useLocation } from "react-router-dom";
import { Radio } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { usePlayer } from "@/hooks/usePlayer";
import { readHostedRoom, roomQueueVersion, roomTrackKey, useLiveRoomQueueSender, type ListeningRoom } from "@/hooks/useListeningRooms";
import { useRoomMeshFor } from "@/contexts/roomMeshState";
import { usePublishRoomPlayback } from "@/hooks/useListeningRoomPlayback";
import { useRegisterRoomMesh } from "@/hooks/useRegisterRoomMesh";
import { isPresenceFresh, usePresenceHeartbeat, useRoomPresenceFeed } from "@/hooks/useRoomPresence";
import { useNow } from "@/hooks/useNow";
import { HOST_SESSION_LIMIT_MS, setHostRoomSession, useHostRoomSession } from "@/lib/hostRoomSession";
import { REMOTE_SIGNER_BEAT_MS, useRemoteSigner } from "@/lib/remoteSigner";
import { isLocalTrack } from "@/lib/music";

/** While someone is listening, the host re-sends the queue this often, for anyone who reconnects. */
const QUEUE_RESEND_MS = 10 * 60_000;
/** Remote signers: the queue resend runs on the shared remote beat, one approval per beat at most. */
const QUEUE_RESEND_REMOTE_MS = REMOTE_SIGNER_BEAT_MS;

/**
 * Keeps a host's playback and queue shared while they use the rest of Ostrify. Mounted once in the app
 * shell, so sharing continues after the host leaves the room page. It ends when the host stops it,
 * closes or deletes the room, or after the session limit.
 */
export function HostRoomSharing() {
  const { user } = useCurrentUser();
  const session = useHostRoomSession(user?.pubkey);
  const location = useLocation();
  const room = user && session ? readHostedRoom(user.pubkey, session.roomId) : undefined;
  const pubkey = user?.pubkey;
  const onRoomPage = !!session && location.pathname === `/rooms/${session.roomId}`;
  const hasRoom = !!room;
  useRegisterRoomMesh("host", room, !!room && !room.closed);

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
  }, [pubkey, session?.roomId, session?.startedAt, room?.closed, hasRoom]);

  if (!user || !session || !room || room.closed) return null;
  return <ActiveSharing key={session.startedAt} room={room} onRoomPage={onRoomPage} />;
}

/** Runs while sharing is on. Renders nothing; it only publishes, and only while someone is listening. */
function ActiveSharing({ room, onRoomPage }: { room: ListeningRoom; onRoomPage: boolean }) {
  const player = usePlayer();
  const sendLive = useLiveRoomQueueSender();
  const remoteSigner = useRemoteSigner();
  const latest = useRef(room);
  latest.current = room;
  // The room page keeps the host's presence current while it is open. Elsewhere, sharing continues, so
  // the host stays shown as listening from here instead of dropping out after the presence time-out.
  const { announce, request, noteNostrPeer } = usePresenceHeartbeat(room, !onRoomPage);
  // Listening costs nothing to sign, so presence is watched here even though nothing else on this screen shows it.
  const seen = useRoomPresenceFeed(room, true, {
    onRequest: onRoomPage ? undefined : announce,
    onConnected: onRoomPage ? undefined : request,
    onNostrPeer: onRoomPage ? undefined : noteNostrPeer,
  });
  // Presence is short-lived, so the gate is re-checked on a timer as well as when a heartbeat arrives.
  const now = useNow(15_000);
  const listening = Object.entries(seen).some(([pubkey, entry]) =>
    pubkey !== room.host && room.details.members.includes(pubkey) && isPresenceFresh(entry, now));

  // Any track members can fetch is shared: music, podcast episodes and audiobooks alike. Local
  // files only exist on this device, so they cannot be followed.
  usePublishRoomPlayback(room, !!player.current && !isLocalTrack(player.current), {
    trackKey: roomTrackKey(player.current),
    playing: player.isPlaying,
    progress: player.progress,
  }, listening);

  // A peer that joins the mesh or Worker live room gets the current queue at once, instead of at the next resend.
  const mesh = useRoomMeshFor(room.id);
  useEffect(() => {
    if (!mesh) return;
    const payloadFor = () => {
      const current = latest.current;
      return current.details.queue.length
        ? { t: "queue" as const, version: roomQueueVersion(current.details), queue: current.details.queue, updatedAt: current.details.queueUpdatedAt ?? 0 }
        : undefined;
    };
    const offMesh = mesh.onPeer((peer, connected) => {
      if (!connected) return;
      const message = payloadFor();
      if (message) mesh.send(peer, message);
    });
    const offLive = mesh.onLivePeer((_peer, connected) => {
      if (!connected) return;
      const message = payloadFor();
      if (message) mesh.sendLive(message, "queue");
    });
    return () => {
      offMesh();
      offLive();
    };
  }, [mesh]);

  // Send the queue when someone starts listening, then every 10 minutes while they are. A remote
  // signer's queue resend runs on the shared remote beat, so it is not an extra approval every ten minutes.
  useEffect(() => {
    if (!listening) return;
    const send = () => {
      const current = latest.current;
      if (current.details.queue.length) sendLive(current, current.details);
    };
    send();
    const timer = window.setInterval(send, remoteSigner ? QUEUE_RESEND_REMOTE_MS : QUEUE_RESEND_MS);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listening, remoteSigner]);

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
