import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Pause, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { usePlayer } from "@/hooks/usePlayer";
import { useToast } from "@/hooks/useToast";
import { useNow } from "@/hooks/useNow";
import {
  normalizeRoomQueue,
  readAppliedRoomQueue,
  roomQueue,
  roomQueueSignature,
  roomQueueVersion,
  roomTrackFrom,
  roomTrackKey,
  saveAppliedRoomQueue,
  useCloseListeningRoom,
  useDeleteListeningRoom,
  useUpdateRoomQueue,
  type ListeningRoom,
} from "@/hooks/useListeningRooms";
import { useHostWriteRelays, useListeningRoomChat } from "@/hooks/useListeningRoomChat";
import { followStatus, readFollowing, saveFollowing, useFollowRoomPlayback, type ReceivedRoomPlayback } from "@/hooks/useListeningRoomPlayback";
import { freshPresence, useRoomPresence } from "@/hooks/useRoomPresence";
import { setHostRoomSession, useHostRoomSession } from "@/lib/hostRoomSession";
import { readMemberRoomSession, setMemberRoomSession } from "@/lib/memberRoomSession";
import { useRoomSync } from "@/lib/roomSyncStatus";
import { inviteCandidatesFor, roomAddress, trackFromRoom } from "@/lib/partyRoomView";
import { isLocalTrack } from "@/lib/music";
import { RoomHeader } from "@/components/music/party-room/RoomHeader";
import { HostSharingControls } from "@/components/music/party-room/HostSharingControls";
import { MemberSyncStatus } from "@/components/music/party-room/MemberSyncStatus";
import { RoomTrackCard } from "@/components/music/party-room/RoomTrackCard";
import { RoomChatPanel } from "@/components/music/party-room/RoomChatPanel";
import { RoomReactions } from "@/components/music/party-room/RoomReactions";
import { RoomLyrics } from "@/components/music/party-room/RoomLyrics";
import { RoomQueueVotes } from "@/components/music/party-room/RoomQueueVotes";
import { useRoomQueueVotes } from "@/hooks/useRoomQueueVotes";
import { votedRoomOrder, voteReapplyMoves } from "@/lib/roomVotes";
import { HostSuggestions } from "@/components/music/party-room/RoomSuggestions";
import { InviteMore } from "@/components/music/party-room/InviteMore";
import { ListeningSharingControl } from "@/components/music/ListeningSharingControl";
import { useRoomReactions } from "@/hooks/useRoomReactions";
import { useRegisterRoomMesh } from "@/hooks/useRegisterRoomMesh";
import { useRoomSuggestions, type RoomSuggestion } from "@/hooks/useRoomSuggestions";
import { useFollowedPeople, useMutualPeople } from "@/hooks/useFollowedPeople";
import { authorDisplayName, authorQueryKey, type AuthorData } from "@/hooks/useAuthor";
import { trackFromRoomTrack, useInviteToListeningRoom, useUndeliveredInvites } from "@/hooks/useListeningRooms";

/** How long the host's queue must stay unchanged before it is published automatically. */
const QUEUE_SYNC_DELAY_MS = 3_000;
/** Automatic retries after a failed queue publish, before the host is asked to send it by hand. */
const MAX_QUEUE_RETRIES = 4;

/** One party room. Mounts the WebRTC mesh for live state, then renders the room. */
export function RoomView(props: { room: ListeningRoom; playback: ReceivedRoomPlayback | undefined }) {
  // The shared mesh lives in RoomMeshHost (app layout). The open page only registers its room with it.
  useRegisterRoomMesh("page", props.room, !props.room.closed);
  return <RoomViewInner {...props} />;
}

/** One party room: its header, play controls, sync status, and chat. */
function RoomViewInner({ room, playback }: { room: ListeningRoom; playback: ReceivedRoomPlayback | undefined }) {
  const player = usePlayer();
  const { user } = useCurrentUser();
  const { toast } = useToast();
  const address = roomAddress(room);
  // The host's own write relays are where the room record and chat are published, so they are read too.
  const hostRelays = useHostWriteRelays(room.host);
  const chat = useListeningRoomChat(address, room.key, room.details.members, !room.closed, hostRelays);
  const track = trackFromRoom(room);
  const sharedQueue = roomQueue(room.details);
  const sharedKeys = sharedQueue.map(roomTrackKey);
  const isHost = user?.pubkey === room.host;
  const navigate = useNavigate();
  const closeRoom = useCloseListeningRoom();
  const deleteRoom = useDeleteListeningRoom();
  const updateQueue = useUpdateRoomQueue();
  const inviteMore = useInviteToListeningRoom();
  const queryClient = useQueryClient();
  // Invitations this device knows did not reach a member. Read for hosts only; a member never sends invites.
  const undelivered = useUndeliveredInvites(isHost ? user?.pubkey : undefined, room.id);
  // A name the friends list has already loaded, so a failure says who it concerns instead of showing a key.
  const friendName = (pubkey: string) =>
    authorDisplayName(queryClient.getQueryData<AuthorData>(authorQueryKey(pubkey))) ?? `${pubkey.slice(0, 8)}…`;
  const suggestions = useRoomSuggestions(room, !room.closed);
  // Reactions and suggestions follow the track the room is playing, or the first track it starts with.
  const reactions = useRoomReactions(room, roomTrackKey(track), !room.closed);
  // Queue votes cover the tracks after the one playing now (or after the room's first track).
  const voteCurrentKey = roomTrackKey(player.current && sharedKeys.includes(roomTrackKey(player.current)) ? player.current : track);
  const upcomingIndex = sharedKeys.indexOf(voteCurrentKey);
  const upcomingTracks = useMemo(
    () => (upcomingIndex >= 0 ? sharedQueue.slice(upcomingIndex + 1) : sharedQueue.slice(1)),
    [sharedQueue, upcomingIndex],
  );
  const upcomingKeys = useMemo(() => upcomingTracks.map(roomTrackKey), [upcomingTracks]);
  const queueVotes = useRoomQueueVotes(room, upcomingKeys, !room.closed);
  // Friends not yet in the room, for the host to invite. Same list as the create form.
  const followedPeople = useFollowedPeople();
  const mutual = useMutualPeople(user?.pubkey, followedPeople.people);
  const inviteCandidates = inviteCandidatesFor(user?.pubkey, room, followedPeople.people, mutual.data);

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
    if (!user) return;
    saveFollowing(user.pubkey, room.id, value);
    // Following keeps running from the app shell once this page is left, so the room is recorded here.
    setMemberRoomSession(user.pubkey, value
      ? { roomId: room.id, host: room.host, title: room.details.title, startedAt: Date.now() }
      : undefined);
  };
  // Following saved before the app shell took over has no session yet, so one is recorded when the room opens.
  useEffect(() => {
    if (!user || isHost || !following) return;
    const session = readMemberRoomSession(user.pubkey);
    if (session?.roomId === room.id && session.host === room.host) return;
    setMemberRoomSession(user.pubkey, { roomId: room.id, host: room.host, title: room.details.title, startedAt: Date.now() });
  }, [user?.pubkey, isHost, following, room.id, room.host, room.details.title]);
  // A closed room cannot stay in step, so following stops rather than waiting on a host who cannot publish.
  useEffect(() => {
    if (!user || isHost || !room.closed || !following) return;
    setFollowingState(false);
    saveFollowing(user.pubkey, room.id, false);
    setMemberRoomSession(user.pubkey, undefined);
  }, [user?.pubkey, isHost, room.closed, following, room.id]);
  const follow = useFollowRoomPlayback(room, playback, following && !isHost);
  const syncStatus = followStatus(following && !isHost, playback, sharedQueue, Date.now());
  const health = useRoomSync(room.id);
  const now = useNow(5_000);
  const presence = useRoomPresence(room, true);
  // Each member is counted until the window their own heartbeat claimed runs out, so the count follows
  // people as they arrive and leave rather than waiting for one long time-out.
  const listeningNow = freshPresence(presence, now, room.details.members)
    .sort((left, right) => (left === room.host ? -1 : right === room.host ? 1 : 0));

  // --- Member: play the room's queue, or take a newer one without cutting off the current track. ---
  const applyQueueAfterCurrent = () => {
    const tracks = sharedQueue;
    const position = tracks.findIndex(item => roomTrackKey(item) === roomTrackKey(player.current));
    const upcoming = position >= 0 ? tracks.slice(position + 1) : tracks;
    player.clearUpcomingQueue();
    player.addToQueue(upcoming);
    rememberApplied(sharedKeys);
  };

  // Following replaces the member's queue with the room's, so a newer queue is taken up at once.
  useEffect(() => {
    if (following && queueChanged && !isHost) applyQueueAfterCurrent();
  }, [following, queueChanged, isHost]);

  // --- Host: publish the queue the host has loaded, so members get it. ---
  // Recommended (Smart Shuffle) tracks are left out, so top-ups do not republish the room.
  const hostQueue = isHost && !room.closed
    ? normalizeRoomQueue(player.queue
      .filter((item, index) => !isLocalTrack(item) && (index === player.index || !player.recommendedQueueIndexes.has(index)))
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
  // A failed publish used to wait for the queue to change again, so one relay hiccup left members on an old
  // queue. Attempts are retried with a growing pause, then handed back to the host's button.
  const queueFailures = useRef({ signature: "", count: 0 });
  const [publishRetry, setPublishRetry] = useState(0);
  const publishNowRef = useRef<(notify: boolean) => void>(() => {});
  publishNowRef.current = (notify: boolean) => {
    if (inFlight.current) return;
    lastAttempt.current = hostSignature;
    inFlight.current = true;
    updateQueue.mutate({ room: roomRef.current, queue: hostQueueRef.current }, {
      onSuccess: () => {
        queueFailures.current = { signature: hostSignature, count: 0 };
        if (notify) toastRef.current({ title: "Room queue updated", description: "Members will see your queue shortly." });
      },
      onError: error => {
        if (queueFailures.current.signature !== hostSignature) queueFailures.current = { signature: hostSignature, count: 0 };
        queueFailures.current.count += 1;
        const exhausted = queueFailures.current.count > MAX_QUEUE_RETRIES;
        // Stop retrying this queue; the host can send it again with the button, which reports the error.
        lastAttempt.current = exhausted ? hostSignature : "";
        if (notify || exhausted) {
          toastRef.current({
            title: "Could not update room queue",
            description: exhausted
              ? `${error.message} Members keep the queue they have until this succeeds. Use Update room queue to try again.`
              : error.message,
            variant: "destructive",
          });
        }
        if (!exhausted) setPublishRetry(value => value + 1);
      },
      onSettled: () => { inFlight.current = false; },
    });
  };

  useEffect(() => {
    if (!hostNeedsUpdate) return;
    let timer: number | undefined;
    let cancelled = false;
    // Each failed attempt for this queue waits longer before trying again.
    const retries = queueFailures.current.signature === hostSignature ? queueFailures.current.count : 0;
    const backoff = QUEUE_SYNC_DELAY_MS * 2 ** Math.min(retries, 4);
    const run = () => {
      if (cancelled) return;
      // A publish is still in flight. Wait for it, so two publishes never claim the same version.
      if (inFlight.current) { timer = window.setTimeout(run, 1_000); return; }
      if (lastAttempt.current === hostSignature) return;
      publishNowRef.current(false);
    };
    timer = window.setTimeout(run, backoff);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [hostNeedsUpdate, hostSignature, publishRetry]);

  // Host: the voted order as moves on the host's own queue. Smart Shuffle picks are not part of the room
  // queue, so they are left out of the pool the moves are worked out against. Null means the host's
  // queue no longer lines up with the room's upcoming tracks, so the order cannot be applied safely.
  // Smart Shuffle picks sitting after the current track would make these indexes differ from the
  // queue's, so the order is only applied when there are none.
  const hasUpcomingRecommendations = player.queue.some((_, index) => index > player.index && player.recommendedQueueIndexes.has(index));
  const voteMoves: Array<[number, number]> | null = isHost && !room.closed && upcomingKeys.length > 1 && !hasUpcomingRecommendations
    ? (() => {
      const moves = voteReapplyMoves(player.queue.map(roomTrackKey), upcomingKeys, votedRoomOrder(upcomingKeys, queueVotes.votes));
      // Upcoming tracks only: a move must never touch the playing track or anything before it.
      return moves.every(([from, to]) => from > player.index && to > player.index) ? moves : null;
    })()
    : null;
  const applyVotes = () => {
    if (!voteMoves) return;
    if (!voteMoves.length) {
      toast({ title: "Already in voted order", description: "The queue already plays the most-voted tracks first." });
      return;
    }
    for (const [from, to] of voteMoves) player.moveQueueItem(from, to);
    toast({ title: "Voted order applied", description: "Members will see the new order shortly." });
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

  const toggleSharing = () => {
    if (!user) return;
    setHostRoomSession(user.pubkey, sharing ? undefined : { roomId: room.id, title: room.details.title, startedAt: Date.now() });
  };

  // Host decisions on suggestions. Accepting appends the track to the host's queue; the queue sync sends it on.
  const acceptSuggestion = (suggestion: RoomSuggestion) => {
    const next = trackFromRoomTrack(suggestion.track);
    const alreadyQueued = player.queue.some(item => roomTrackKey(item) === roomTrackKey(next));
    if (!alreadyQueued) player.addToQueue([next]);
    suggestions.decide(suggestion.id);
    toast({ title: alreadyQueued ? "Already in the queue" : "Added to the queue", description: `${suggestion.track.title} will reach members shortly.` });
  };

  const dismissSuggestion = (suggestion: RoomSuggestion) => {
    suggestions.decide(suggestion.id);
  };

  const inviteFriends = (pubkeys: string[]) => {
    inviteMore.mutate({ room, pubkeys }, {
      onSuccess: ({ failures }) => {
        const failed = failures.length;
        toast({
          title: failed ? (failed === 1 ? "An invitation was not delivered" : `${failed} invitations were not delivered`) : "Invites sent",
          description: failed
            ? failures.map(failure => `${friendName(failure.pubkey)}: ${failure.reason}`).join(" ")
            : "They will see the room in their invitations.",
          variant: failed ? "destructive" : undefined,
        });
      },
      onError: error => toast({ title: "Could not invite", description: error.message, variant: "destructive" }),
    });
  };

  // Show the track playing from this room; before anything starts, show the track the room starts with.
  const playingFromRoom = !!player.current && sharedKeys.includes(roomTrackKey(player.current));
  const playingTrack = playingFromRoom && player.current ? player.current : track;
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

      <RoomHeader
        room={room}
        track={track}
        isHost={isHost}
        listeningNow={listeningNow}
        closing={closeRoom.isPending}
        deleting={deleteRoom.isPending}
        onToggleClosed={toggleClosed}
        onDelete={removeRoom}
      />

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

          <MemberSyncStatus
            isHost={isHost}
            closed={room.closed}
            followingNow={followingNow}
            syncMessage={syncMessage}
            health={health}
            now={now}
            playbackError={player.playbackError}
          />

          {/* Listening here publishes nothing on its own. The switch is reached where the listening happens,
              so a guest can share what they play without hunting through the friends panel. */}
          {!isHost && user && <ListeningSharingControl key={user.pubkey} user={user} compact />}

          {isHost && !room.closed && (
            <HostSharingControls
              sharing={sharing}
              health={health}
              now={now}
              hostNeedsUpdate={hostNeedsUpdate}
              updating={updateQueue.isPending}
              onToggleSharing={toggleSharing}
              onUpdateQueue={() => publishNowRef.current(true)}
            />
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
            track={playingTrack}
            label={playingFromRoom ? "Now playing" : "Up first"}
            priority={playingFromRoom}
          />

          <RoomLyrics track={playingTrack} />

          <RoomReactions
            shown={reactions.shown}
            canSend={reactions.canSend}
            disabled={!track.url}
            onSend={emoji => reactions.send(emoji)}
          />

          <RoomQueueVotes
            tracks={upcomingTracks}
            tally={queueVotes.tally}
            myVote={queueVotes.myVote}
            canVote={queueVotes.canVote}
            isHost={isHost && !room.closed}
            canApply={voteMoves !== null}
            onVote={key => { queueVotes.vote(key); }}
            onApply={applyVotes}
          />

          {!isHost && (
            <div className="space-y-1 rounded-lg bg-muted/40 p-3">
              <p className="text-sm font-medium">Suggest tracks to the host</p>
              <p className="text-xs text-muted-foreground">
                Find a track in any music listing and tap the list icon on it, then choose Suggest to this room. Your suggestion goes only to the host, who decides whether to add it to the queue. Nothing changes for members until they do.
              </p>
              <p className="text-xs text-muted-foreground">
                You can send one suggestion every 10 seconds, up to five in 30 minutes. A track already in the queue or already suggested is unavailable.
              </p>
              {suggestions.mine.length > 0 && (
                <p className="text-xs text-muted-foreground" role="status">You suggested {suggestions.mine.length} track{suggestions.mine.length === 1 ? "" : "s"}. The host decides which to add.</p>
              )}
            </div>
          )}

          {isHost && !room.closed && (
            <div className="space-y-4 rounded-lg border border-border/60 p-4">
              <HostSuggestions
                suggestions={suggestions.pending}
                failed={suggestions.isError}
                onRetry={() => suggestions.refetch()}
                onAccept={acceptSuggestion}
                onDismiss={dismissSuggestion}
                disabled={false}
              />
              <InviteMore
                candidates={inviteCandidates}
                members={room.details.members}
                undelivered={undelivered}
                disabled={false}
                inviting={inviteMore.isPending}
                loading={followedPeople.isLoading || mutual.isLoading}
                failed={!(followedPeople.isLoading || mutual.isLoading) && (followedPeople.isError || mutual.isError)}
                onInvite={inviteFriends}
                onSendAgain={inviteFriends}
                onRetry={() => Promise.all([followedPeople.refetch(), mutual.refetch()])}
              />
            </div>
          )}
        </section>

        <RoomChatPanel
          messages={chat.data ?? []}
          isLoading={chat.isLoading}
          failed={chat.isError}
          onRetry={() => chat.refetch()}
          closed={room.closed}
          pending={chat.send.isPending}
          onSend={async payload => { await chat.send.mutateAsync(payload); }}
        />
      </div>
    </div>
  );
}
