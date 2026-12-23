import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useSeoMeta } from "@unhead/react";
import { ArrowLeft, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { UnderConstructionOverlay } from "@/components/UnderConstructionOverlay";
import { RoomView } from "@/components/music/party-room/RoomView";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { joinedRoomToInvite, readJoinedRooms, rememberRoomOnDevice, roomFromJoined, retryRoomInviteLookup, useInvitedRoom, useListeningRoomInvite, useListeningRooms } from "@/hooks/useListeningRooms";
import { useRoomPlaybackFeed } from "@/hooks/useListeningRoomPlayback";
import { newestRoom, roomFromInvite, withLiveQueue } from "@/lib/partyRoomView";
import { isPartyRoomsAllowedUser } from "@/lib/partyRoomAccess";
import { cn } from "@/lib/utils";

/** How often a room's record is refreshed while it is open, so a host's queue update arrives without a reload. */
const ROOM_POLL_MS = 45_000;

export default function ListeningRoomPage() {
  const { user } = useCurrentUser();
  useSeoMeta({ title: "Ostrify Party Rooms" });
  if (!user || !isPartyRoomsAllowedUser(user.pubkey)) {
    return (
      <div className="mx-auto max-w-3xl space-y-6 p-4 sm:p-6">
        <div>
          <p className="text-sm font-semibold uppercase tracking-wider text-primary">Ostrify Party Rooms</p>
          <h1 className="mt-2 text-4xl font-bold tracking-tight">Party Rooms</h1>
        </div>
        <Card className="relative min-h-52 overflow-hidden">
          <UnderConstructionOverlay description="Party Rooms are temporarily unavailable while we finish building them." />
        </Card>
      </div>
    );
  }
  return <ListeningRoomPageInner />;
}

function ListeningRoomPageInner() {
  const { roomId = "" } = useParams<{ roomId: string }>();
  const [searchParams] = useSearchParams();
  const hostParam = searchParams.get("host");
  const inviteParam = searchParams.get("invite");
  const { user } = useCurrentUser();
  const queryClient = useQueryClient();
  // A link that names its invite skips the inbox scan, so the room's own data is not queued behind it.
  const rooms = useListeningRooms({ pollMs: ROOM_POLL_MS, scanInbox: !inviteParam });
  const room = [...(rooms.data?.hosted ?? []), ...(rooms.data?.invited ?? [])].find(item =>
    item.id === roomId && (!hostParam || item.host === hostParam));
  // A room this device has joined is opened from its own copy, so returning to it never waits for the
  // inbox scan, and it still opens when the invite message can no longer be read.
  const joined = useMemo(() => user ? readJoinedRooms(user.pubkey).find(item => item.id === roomId && (!hostParam || item.host === hostParam)) : undefined, [user?.pubkey, roomId, hostParam, rooms.dataUpdatedAt]);
  const joinedRoom = useMemo(() => joined ? roomFromJoined(joined) : undefined, [joined]);
  // A join link opened in a fresh tab looks up just this room's invite, instead of waiting for the
  // whole inbox to be scanned, which can stall on a signer that prompts for every message.
  const directInvite = useListeningRoomInvite(roomId, hostParam ?? undefined, !room && !joinedRoom, inviteParam ?? undefined);
  const invite = rooms.data?.invites.find(item => item.roomId === roomId && (!hostParam || item.host === hostParam))
    ?? directInvite.data?.invite
    ?? (joined ? joinedRoomToInvite(joined) : undefined);
  // The invite's room record may be newer than the copy in the room list, or the list may not show it yet.
  const invitedState = useInvitedRoom(invite, { pollMs: ROOM_POLL_MS });
  // A room the host has deleted is not shown from this device's copy either.
  const deleted = invitedState.data?.deleted === true;
  const recordRoom = newestRoom([
    room,
    deleted ? undefined : joinedRoom,
    invitedState.data?.room ?? undefined,
    invite && !deleted ? roomFromInvite(invite) : undefined,
  ]);
  // Live playback and queue updates from the host. Members only; the host publishes these itself.
  const live = useRoomPlaybackFeed(recordRoom, !!user);
  const roomOrInvite = withLiveQueue(recordRoom, live.queue);
  // Being in the room is proof of access, so it is recorded here whatever delivered it. Returning to a
  // room then never depends on finding the invite message again.
  useEffect(() => {
    if (user && roomOrInvite) rememberRoomOnDevice(user.pubkey, roomOrInvite);
  }, [user, roomOrInvite]);

  // A person asked to look again. The lookup is repeated for real below and the button shows it.
  const [checking, setChecking] = useState(false);
  const checkAgain = useCallback(async () => {
    if (!user || checking) return;
    setChecking(true);
    try {
      // Forget what was remembered about this link's message and this session's failed attempts,
      // and drop the room scan's cached result, so the signer is really asked again.
      retryRoomInviteLookup(user.pubkey, inviteParam ?? undefined);
      queryClient.removeQueries({ queryKey: ["listening-room-invites", user.pubkey] });
      await Promise.allSettled([
        rooms.refetch(),
        directInvite.refetch(),
        invitedState.refetch(),
      ]);
    } finally {
      setChecking(false);
    }
  }, [user, checking, inviteParam, queryClient, rooms, directInvite, invitedState]);

  useSeoMeta({ title: roomOrInvite ? `${roomOrInvite.details.title} — Ostrify Party Room` : "Ostrify Party Room" });

  if (!user) {
    return <div className="p-6 text-muted-foreground">Log in to open this room.</div>;
  }
  if (!roomOrInvite) {
    // A lookup can only run for a well-formed room ID with a signer that can open private messages.
    const canLookUp = /^[0-9a-f]{24}$/.test(roomId) && !!user.signer.nip44;
    // While the first lookup runs, the room is not "not found" yet. Background polling of the room
    // queries does not count; only the first load and an explicit check do.
    const firstLookup = directInvite.isLoading
      || (rooms.isFetching && rooms.isPlaceholderData)
      || invitedState.isLoading;
    const busy = canLookUp && (checking || firstLookup);
    const signerFailed = directInvite.data?.signerFailed === true;
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-6">
        {busy ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            Looking for your invitation…
          </p>
        ) : (
          <p className="text-muted-foreground">
            {!canLookUp
              ? "This room is not available. It may have been closed, or you may not have been invited."
              : signerFailed
                ? "Ostrify could not finish opening your invitations. If your signer asked you to approve messages, approve them and check again."
                : "Ostrify could not find an invitation for this room yet. If your signer asked you to approve messages, approve them and check again."}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => void checkAgain()} disabled={busy || !canLookUp} aria-busy={busy}>
            <RefreshCw className={cn("size-4", busy && "animate-spin motion-reduce:animate-none")} aria-hidden="true" />
            {busy ? "Checking…" : "Check again"}
          </Button>
          <Button asChild variant="ghost"><Link to="/rooms"><ArrowLeft className="size-4" /> Back to rooms</Link></Button>
        </div>
      </div>
    );
  }

  // Keyed by room so a different room never inherits this one's queue state.
  return <RoomView key={roomOrInvite.id} room={roomOrInvite} playback={live.playback} />;
}
