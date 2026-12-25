import { useEffect, useMemo } from "react";
import { Link, useLocation } from "react-router-dom";
import { Headphones } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { readJoinedRooms, roomFromJoined, type ListeningRoom } from "@/hooks/useListeningRooms";
import { saveFollowing, useFollowRoomPlayback, useRoomPlaybackFeed } from "@/hooks/useListeningRoomPlayback";
import { useRegisterRoomMesh } from "@/hooks/useRegisterRoomMesh";
import { usePresenceHeartbeat, useRoomPresenceFeed } from "@/hooks/useRoomPresence";
import { withLiveQueue } from "@/lib/partyRoomView";
import { setMemberRoomSession, useMemberRoomSession } from "@/lib/memberRoomSession";
/**
 * Keeps a member in step with a room while they use the rest of Ostrify. Mounted once in the app shell,
 * so following continues after the member leaves the room page. The room's own page runs the same
 * subscription, so this stays out of the way there. Following ends when the member stops it.
 */
export function MemberRoomFollowing() {
  const { user } = useCurrentUser();
  const session = useMemberRoomSession(user?.pubkey);
  const location = useLocation();
  const onRoomPage = !!session && location.pathname === `/rooms/${session.roomId}`;
  // The room comes from this device's own copy, which is what a joined room is opened from.
  const room = useMemo(() => {
    if (!user || !session) return undefined;
    const joined = readJoinedRooms(user.pubkey).find(item => item.id === session.roomId && item.host === session.host);
    return joined ? roomFromJoined(joined) : undefined;
  }, [user?.pubkey, session?.roomId, session?.host]);
  const hasRoom = !!room;
  useRegisterRoomMesh("member", room, !!room && !room.closed);

  // A session whose room is no longer on this device has nothing to follow.
  useEffect(() => {
    if (!user || !session || room) return;
    setMemberRoomSession(user.pubkey, undefined);
    saveFollowing(user.pubkey, session.roomId, false);
  }, [user?.pubkey, session?.roomId, session?.title, hasRoom]);

  if (!user || !session || !room) return null;
  return <ActiveFollowing key={`${session.roomId}:${session.host}`} room={room} enabled={!onRoomPage} />;
}

/** Runs while following. Renders nothing; it only listens to the host and keeps the player in step. */
function ActiveFollowing({ room, enabled }: { room: ListeningRoom; enabled: boolean }) {
  const feed = useRoomPlaybackFeed(room, enabled);
  // The host's live queue can be newer than the saved copy, and playback follows the queue members have.
  const current = withLiveQueue(room, feed.queue) ?? room;
  useFollowRoomPlayback(current, feed.playback, enabled);
  // Presence keeps the room attendance current; playback updates now travel over the live channel too.
  const { announce, request, noteNostrPeer } = usePresenceHeartbeat(room, enabled);
  // Watch presence while following elsewhere so answers and the Nostr fallback still reach every member.
  useRoomPresenceFeed(room, enabled, { onRequest: announce, onConnected: request, onNostrPeer: noteNostrPeer });
  return null;
}

/** A banner shown while following, so the member can return to the room or stop following. */
export function MemberFollowingBanner() {
  const { user } = useCurrentUser();
  const session = useMemberRoomSession(user?.pubkey);
  const location = useLocation();
  if (!user || !session) return null;
  if (location.pathname === `/rooms/${session.roomId}`) return null;

  const stop = () => {
    setMemberRoomSession(user.pubkey, undefined);
    saveFollowing(user.pubkey, session.roomId, false);
  };

  return (
    <div role="status" className="flex flex-wrap items-center gap-3 border-b border-border/60 bg-secondary/40 px-4 py-2 text-sm">
      <Headphones className="size-4 shrink-0 text-primary" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">
        Following <span className="font-semibold">{session.title || "a party room"}</span>. Playback stays in step while you browse.
      </span>
      <Button asChild variant="ghost" size="sm"><Link to={`/rooms/${session.roomId}`}>Open room</Link></Button>
      <Button type="button" variant="outline" size="sm" onClick={stop}>Stop following</Button>
    </div>
  );
}
