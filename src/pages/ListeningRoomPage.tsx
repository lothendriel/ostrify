import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useSeoMeta } from "@unhead/react";
import { ArrowLeft, Lock, Music, Pause, Play, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { PartyRoomChat } from "@/components/music/PartyRoomChat";
import {
  normalizeRoomQueue,
  readAppliedRoomQueue,
  roomQueue,
  roomQueueSignature,
  roomQueueVersion,
  roomTrackFrom,
  roomTrackKey,
  saveAppliedRoomQueue,
  trackFromRoomTrack,
  useCloseListeningRoom,
  useDeleteListeningRoom,
  useInvitedRoom,
  useListeningRoomInvite,
  useListeningRooms,

  useUpdateRoomQueue,
  type ListeningRoom,
} from "@/hooks/useListeningRooms";
import { useListeningRoomChat } from "@/hooks/useListeningRoomChat";
import { followStatus, readFollowing, saveFollowing, useFollowRoomPlayback, useRoomPlaybackFeed, type LiveRoomQueue, type ReceivedRoomPlayback } from "@/hooks/useListeningRoomPlayback";
import { usePlayer } from "@/hooks/usePlayer";
import { useToast } from "@/hooks/useToast";
import { ROOM_KIND } from "@/lib/listeningRoom";
import { setHostRoomSession, useHostRoomSession } from "@/lib/hostRoomSession";
import { useRoomSync } from "@/lib/roomSyncStatus";
import { PRESENCE_TTL_MS, useRoomPresence } from "@/hooks/useRoomPresence";
import { RoomPresence } from "@/components/music/RoomPresence";
import { formatDuration, type Track } from "@/lib/music";
import { sanitizeUrl } from "@/lib/sanitize";

/** Cover art, title, artist, album, and length of one track, shown under the room's play button. */
function RoomTrackCard({ track, label }: { track: Track; label: string }) {
  const image = sanitizeUrl(track.image);
  const details = [track.artist, track.album].filter(Boolean).join(" · ");
  return (
    <div className="flex items-center gap-4 rounded-xl bg-secondary/30 p-3">
      {image ? (
        <img src={image} alt="" loading="lazy" className="size-20 shrink-0 rounded-lg object-cover sm:size-24" />
      ) : (
        <div aria-hidden="true" className="flex size-20 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground sm:size-24">
          <Music className="size-8" />
        </div>
      )}
      <div className="min-w-0 space-y-1">
        <p className="text-xs font-semibold uppercase tracking-wider text-primary">{label}</p>
        <p className="truncate text-lg font-semibold" title={track.title}>{track.title}</p>
        {details && <p className="truncate text-sm text-muted-foreground" title={details}>{details}</p>}
        {track.duration ? <p className="text-xs text-muted-foreground">{formatDuration(track.duration)}</p> : null}
      </div>
    </div>
  );
}

/** How long the host's queue must stay unchanged before it is published automatically. */
const QUEUE_SYNC_DELAY_MS = 3_000;
/** Members' rooms refresh this often, so a host's queue update arrives without a reload. */
const ROOM_POLL_MS = 45_000;

/** Build the NIP-53 address for a room, used by the chat tags. */
function roomAddress(room: ListeningRoom): string {
  return `${ROOM_KIND}:${room.host}:${room.id}`;
}

/** The room's track exactly as the host had it, so the player and artist links behave the same. */
function trackFromRoom(room: ListeningRoom): Track {
  return trackFromRoomTrack(room.details.track);
}

/**
 * The copy of a room with the highest queue version. Relays can return older copies, and an invite
 * carries the queue as it was when it was sent, so the newest version is the one to show.
 */
function newestRoom(candidates: (ListeningRoom | undefined)[]): ListeningRoom | undefined {
  return candidates.reduce<ListeningRoom | undefined>((best, item) =>
    item && (!best || roomQueueVersion(item.details) > roomQueueVersion(best.details)) ? item : best, undefined);
}

/** Build a placeholder room from an invite, for when the host's room record has not loaded yet. */
function roomFromInvite(invite: { roomId: string; host: string; key: string; title: string; createdAt: number; track: ListeningRoom["details"]["track"]; queue: ListeningRoom["details"]["queue"]; queueVersion?: number; members: string[] }): ListeningRoom {
  return {
    id: invite.roomId,
    host: invite.host,
    createdAt: invite.createdAt,
    closed: false,
    key: invite.key,
    details: {
      title: invite.title,
      track: invite.track,
      queue: invite.queue,
      queueVersion: invite.queueVersion,
      host: invite.host,
      members: invite.members,
    },
  };
}

export default function ListeningRoomPage() {
  const { roomId = "" } = useParams<{ roomId: string }>();
  const [searchParams] = useSearchParams();
  const hostParam = searchParams.get("host");
  const inviteParam = searchParams.get("invite");
  const { user } = useCurrentUser();
  // A link that names its invite skips the inbox scan, so the room's own data is not queued behind it.
  const rooms = useListeningRooms({ pollMs: ROOM_POLL_MS, scanInbox: !inviteParam });
  const room = [...(rooms.data?.hosted ?? []), ...(rooms.data?.invited ?? [])].find(item =>
    item.id === roomId && (!hostParam || item.host === hostParam));
  // A join link opened in a fresh tab looks up just this room's invite, instead of waiting for the
  // whole inbox to be scanned, which can stall on a signer that prompts for every message.
  const directInvite = useListeningRoomInvite(roomId, hostParam ?? undefined, !room, inviteParam ?? undefined);
  const invite = rooms.data?.invites.find(item => item.roomId === roomId && (!hostParam || item.host === hostParam)) ?? directInvite.data ?? undefined;
  // The invite's room record may be newer than the copy in the room list, or the list may not show it yet.
  const invitedState = useInvitedRoom(invite, { pollMs: ROOM_POLL_MS });
  const recordRoom = newestRoom([
    room,
    invitedState.data?.room ?? undefined,
    invite && !invitedState.data?.deleted ? roomFromInvite(invite) : undefined,
  ]);
  // Live playback and queue updates from the host. Members only; the host publishes these itself.
  const live = useRoomPlaybackFeed(recordRoom, !!user);
  const roomOrInvite = withLiveQueue(recordRoom, live.queue);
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
  const stillLoading = (rooms.isLoading || directInvite.isLoading || invitedState.isLoading) && !roomOrInvite;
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

  // Keyed by room so a different room never inherits this one's queue state.
  return <RoomView key={roomOrInvite.id} room={roomOrInvite} playback={live.playback} />;
}

/**
 * The room with the host's live queue, when that queue is newer than the record's. Versions decide,
 * so an older live message can never roll back a queue the record already has.
 */
function withLiveQueue(room: ListeningRoom | undefined, queue: LiveRoomQueue | undefined): ListeningRoom | undefined {
  if (!room || !queue || queue.version <= roomQueueVersion(room.details)) return room;
  return {
    ...room,
    details: { ...room.details, queue: queue.queue, queueVersion: queue.version, queueUpdatedAt: queue.updatedAt },
  };
}

function RoomView({ room, playback }: { room: ListeningRoom; playback: ReceivedRoomPlayback | undefined }) {
  const player = usePlayer();
  const { user } = useCurrentUser();
  const { toast } = useToast();
  const address = roomAddress(room);
  const chat = useListeningRoomChat(address, room.key, room.details.members, !room.closed);
  const track = trackFromRoom(room);
  const sharedQueue = roomQueue(room.details);
  const sharedKeys = sharedQueue.map(roomTrackKey);
  const isHost = user?.pubkey === room.host;
  const navigate = useNavigate();
  const closeRoom = useCloseListeningRoom();
  const deleteRoom = useDeleteListeningRoom();
  const updateQueue = useUpdateRoomQueue();

  // The queue version this device last started or applied. Members compare it with the room record.
  const version = roomQueueVersion(room.details);
  const [applied, setApplied] = useState(() => user ? readAppliedRoomQueue(user.pubkey, room.id) : undefined);
  const rememberApplied = (keys: string[]) => {
    if (!user) return;
    const next = { version, keys };
    saveAppliedRoomQueue(user.pubkey, room.id, next);
    setApplied(next);
  };
  const appliedKeys = new Set(applied?.keys ?? []);
  const playingRoomTrack = player.isPlaying && !!player.current && appliedKeys.has(roomTrackKey(player.current));
  // A newer queue exists when the host has published a version this device has not applied yet.
  const queueChanged = !isHost && !!applied && version > applied.version;
  const isPlayingThis = player.isPlaying && player.current?.id === track.id;

  // --- Playback sync. The host shares its track and position from the app shell, so sharing continues
  // elsewhere in Ostrify. Members who follow the host stay in step with it. ---
  const session = useHostRoomSession(user?.pubkey);
  const sharing = isHost && !!session && session.roomId === room.id;
  // Sharing starts when the host opens their room. Stop sharing turns it off until the next visit.
  useEffect(() => {
    if (isHost && !room.closed && !sharing && user) {
      setHostRoomSession(user.pubkey, { roomId: room.id, title: room.details.title, startedAt: Date.now() });
    }
    // Runs once when the room opens; later changes come from the buttons below.
  }, []);
  const [following, setFollowingState] = useState(() => user && !isHost ? readFollowing(user.pubkey, room.id) : false);
  const setFollowing = (value: boolean) => {
    setFollowingState(value);
    if (user) saveFollowing(user.pubkey, room.id, value);
  };
  const follow = useFollowRoomPlayback(room, playback, following && !isHost);
  const syncStatus = followStatus(following && !isHost, playback, sharedQueue, Date.now());
  const health = useRoomSync(room.id);
  const now = useNow(5_000);
  const presence = useRoomPresence(room, true);
  const listeningNow = Object.entries(presence)
    .filter(([pubkey, seenAt]) => now - seenAt <= PRESENCE_TTL_MS && room.details.members.includes(pubkey))
    .sort(([left], [right]) => (left === room.host ? -1 : right === room.host ? 1 : 0))
    .map(([pubkey]) => pubkey);

  // Following replaces the member's queue with the room's, so a newer queue is taken up at once.
  useEffect(() => {
    if (following && queueChanged && !isHost) applyQueueAfterCurrent();
  }, [following, queueChanged, isHost]);

  // --- Host: publish the queue the host has loaded, so members get it. ---
  // Recommended (Smart Shuffle) tracks are left out, so top-ups do not republish the room.
  const hostQueue = isHost && !room.closed
    ? normalizeRoomQueue(player.queue
      .filter((_, index) => index === player.index || !player.recommendedQueueIndexes.has(index))
      .map(roomTrackFrom))
    : [];
  const hostSignature = roomQueueSignature(hostQueue);
  const sharedSignature = roomQueueSignature(room.details.queue);
  const hostNeedsUpdate = isHost && !room.closed && hostQueue.length > 0 && hostSignature !== sharedSignature;

  // Refs keep the debounced publish from restarting on every playback tick, which re-renders this page.
  const roomRef = useRef(room);
  roomRef.current = room;
  const hostQueueRef = useRef(hostQueue);
  hostQueueRef.current = hostQueue;
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const inFlight = useRef(false);
  const lastAttempt = useRef("");
  const publishNowRef = useRef<(notify: boolean) => void>(() => {});
  publishNowRef.current = (notify: boolean) => {
    if (inFlight.current) return;
    lastAttempt.current = hostSignature;
    inFlight.current = true;
    updateQueue.mutate({ room: roomRef.current, queue: hostQueueRef.current }, {
      onSuccess: () => {
        if (notify) toastRef.current({ title: "Room queue updated", description: "Members will see your queue shortly." });
      },
      onError: error => {
        lastAttempt.current = "";
        toastRef.current({ title: "Could not update room queue", description: error.message, variant: "destructive" });
      },
      onSettled: () => { inFlight.current = false; },
    });
  };

  useEffect(() => {
    if (!hostNeedsUpdate) return;
    let timer: number | undefined;
    let cancelled = false;
    const run = () => {
      if (cancelled) return;
      // A publish is still in flight. Wait for it, so two publishes never claim the same version.
      if (inFlight.current) { timer = window.setTimeout(run, 1_000); return; }
      if (lastAttempt.current === hostSignature) return;
      publishNowRef.current(false);
    };
    timer = window.setTimeout(run, QUEUE_SYNC_DELAY_MS);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [hostNeedsUpdate, hostSignature]);

  // --- Member: play the room's queue, or take a newer one without cutting off the current track. ---
  const applyQueueAfterCurrent = () => {
    const tracks = sharedQueue;
    const position = tracks.findIndex(item => roomTrackKey(item) === roomTrackKey(player.current));
    const upcoming = position >= 0 ? tracks.slice(position + 1) : tracks;
    player.clearUpcomingQueue();
    player.addToQueue(upcoming);
    rememberApplied(sharedKeys);
  };

  const togglePlay = () => {
    if (!track.url) return;
    if (!isHost) {
      // Following: Play joins the host's playback. Stop following returns to independent playback.
      if (following && !player.playbackError) { setFollowing(false); return; }
      setFollowing(true);
      follow.join();
      rememberApplied(sharedKeys);
      return;
    }
    if (isPlayingThis && !queueChanged) {
      player.togglePlay();
    } else {
      // Press play together: every member who presses Play starts the host's latest shared queue.
      player.playQueue(sharedQueue, 0);
      rememberApplied(sharedKeys);
    }
  };

  const toggleClosed = () => {
    closeRoom.mutate({ room, open: room.closed }, {
      onSuccess: () => {
        // Closing a room ends its sharing; reopening does not restart it until the room is opened again.
        if (user && !room.closed && session?.roomId === room.id) setHostRoomSession(user.pubkey, undefined);
        void chat.refetch();
        toast({ title: room.closed ? "Room reopened" : "Room closed", description: room.closed ? "Members can chat again." : "The room keeps its history and can be reopened." });
      },
      onError: error => toast({ title: "Could not update room", description: error.message, variant: "destructive" }),
    });
  };

  const removeRoom = () => {
    deleteRoom.mutate(room, {
      onSuccess: ({ deletedMessages }) => {
        if (user && session?.roomId === room.id) setHostRoomSession(user.pubkey, undefined);
        toast({ title: "Deletion requested", description: `Asked relays to remove the room and your ${deletedMessages} message${deletedMessages === 1 ? "" : "s"}. Other members' messages and copies already delivered cannot be recalled.` });
        navigate("/rooms");
      },
      onError: error => toast({ title: "Could not delete room", description: error.message, variant: "destructive" }),
    });
  };

  // Show the track playing from this room; before anything starts, show the track the room starts with.
  const playingFromRoom = !!player.current && sharedKeys.includes(roomTrackKey(player.current));
  const followingNow = following && !isHost;
  const retryJoin = followingNow && !!player.playbackError;
  const playLabel = followingNow && !retryJoin
    ? "Stop following"
    : retryJoin
      ? "Join playback"
      : isPlayingThis && !queueChanged
        ? "Pause"
        : queueChanged
          ? "Play new queue"
          : sharedQueue.length > 1 ? `Play together · ${sharedQueue.length}` : "Play together";
  const showPauseIcon = !followingNow && isPlayingThis && !queueChanged;

  const syncMessage = (() => {
    switch (syncStatus.state) {
      case "waiting": return "Waiting for the host to start playing.";
      case "stopped": return "The host stopped sharing playback. Your player keeps its current track.";
      case "stale": return "No update from the host for a while. Playback continues on your device.";
      case "outside": return "The host is playing a track that is not in this room's queue, so your player keeps its own track.";
      case "following": return syncStatus.playing ? "Following the host's playback." : "Following the host. The host is paused.";
      default: return undefined;
    }
  })();

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
      <Button asChild variant="ghost" size="sm"><Link to="/rooms"><ArrowLeft className="size-4" /> Rooms</Link></Button>

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-2">
          <p className="text-sm font-semibold uppercase tracking-wider text-primary">{room.closed ? "Closed party room" : "Ostrify Party Room"}</p>
          <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">{room.details.title}</h1>
          <p className="text-muted-foreground">{track.title}{track.artist ? ` · ${track.artist}` : ""} · {room.details.members.length} member{room.details.members.length === 1 ? "" : "s"}</p>
          <RoomPresence pubkeys={listeningNow} />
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

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <section className="space-y-4 rounded-xl border border-border/60 p-5">
          <p className="text-sm text-muted-foreground">
            {isHost
              ? sharedQueue.length > 1
                ? `Press play to start your queue of ${sharedQueue.length} tracks. Members who follow you stay in step with your play, pause, and seeks.`
                : "Press play to start this track. Members who follow you stay in step with your play, pause, and seeks."
              : followingNow
                ? "You are following the host. Your queue is replaced by the room's while you follow. Stop following to play on your own."
                : sharedQueue.length > 1
                  ? `Press play to follow the host. Your queue of ${sharedQueue.length} tracks is the host's queue, and it stays in step with the host.`
                  : "Press play to follow the host's playback."}
          </p>

          {syncMessage && (
            <p role="status" className="rounded-lg bg-secondary/30 p-3 text-sm text-muted-foreground">{syncMessage}</p>
          )}
          {!isHost && !room.closed && (
            <p className="text-xs text-muted-foreground" role="status">
              {health.relaysOpen === 0
                ? "Live updates are not connected right now. Reopen the room if this continues."
                : `Live · ${health.relaysOpen} relay${health.relaysOpen === 1 ? "" : "s"}${health.lastReceivedAt ? ` · last update ${formatAgo(now - health.lastReceivedAt)}` : ""}`}
            </p>
          )}
          {followingNow && player.playbackError && (
            <p role="alert" className="text-sm text-destructive">{player.playbackError} Press Join playback to try again.</p>
          )}

          {isHost && !room.closed && (
            <div className="flex flex-wrap items-center gap-3 rounded-lg bg-secondary/30 p-3 text-sm">
              <p className="text-muted-foreground" role="status">
                {!sharing
                  ? "Playback sharing is off. Members are not following your playback."
                  : [
                    health.lastSentAt
                      ? `Sharing · last update ${formatAgo(now - health.lastSentAt)} to ${health.lastSentAccepted ?? 0} relay${health.lastSentAccepted === 1 ? "" : "s"}`
                      : "Sharing · waiting for playback",
                    hostNeedsUpdate ? "Your queue has changed; members will get it shortly." : undefined,
                  ].filter(Boolean).join(". ")}
              </p>
              <Button type="button" variant="outline" size="sm" onClick={() => {
                if (!user) return;
                setHostRoomSession(user.pubkey, sharing ? undefined : { roomId: room.id, title: room.details.title, startedAt: Date.now() });
              }}>
                {sharing ? "Stop sharing playback" : "Share playback"}
              </Button>
              <Button type="button" variant="outline" size="sm" disabled={!hostNeedsUpdate || updateQueue.isPending} onClick={() => publishNowRef.current(true)}>
                {updateQueue.isPending ? "Updating…" : "Update room queue"}
              </Button>
            </div>
          )}

          {queueChanged && !followingNow && (
            <div role="status" className="space-y-3 rounded-lg border border-primary/40 bg-primary/5 p-3 text-sm">
              {playingRoomTrack ? (
                <>
                  <p>The host updated the queue. Update after this track to keep the song you are playing.</p>
                  <Button type="button" variant="outline" size="sm" onClick={applyQueueAfterCurrent}>Update after this track</Button>
                </>
              ) : (
                <p>The host updated the queue. Press play to start the new list.</p>
              )}
            </div>
          )}

          <Button size="lg" onClick={togglePlay} disabled={!track.url} title={track.url ? undefined : "Waiting for the room's track"} className="rounded-full px-6" aria-label={playLabel}>
            {showPauseIcon || (followingNow && !retryJoin) ? <Pause className="size-5 fill-current" /> : <Play className="size-5 fill-current" />}
            {playLabel}
          </Button>

          <RoomTrackCard
            track={playingFromRoom && player.current ? player.current : track}
            label={playingFromRoom ? "Now playing" : "Up first"}
          />
        </section>

        <aside aria-label="Room chat" className="flex min-h-[420px] min-w-0 flex-col overflow-hidden rounded-xl border border-border/60 bg-card">
          <header className="border-b px-4 py-3 font-semibold">Chat</header>
          <PartyRoomChat
            messages={chat.data ?? []}
            isLoading={chat.isLoading}
            closed={room.closed}
            pending={chat.send.isPending}
            onSend={async payload => { await chat.send.mutateAsync(payload); }}
          />
        </aside>
      </div>
    </div>
  );
}

/** A short description of how long ago something happened, for connection status lines. */
function formatAgo(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  return `${Math.floor(seconds / 60)}m ago`;
}

/** The current time, refreshed on an interval, so relative times on screen stay current. */
function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}
