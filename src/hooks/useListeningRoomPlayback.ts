import { useCallback, useEffect, useRef, useState } from "react";
import { useNostr } from "@nostrify/react";
import type { NostrEvent } from "@nostrify/nostrify";
import { verifyEvent } from "nostr-tools";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { usePlayer } from "@/hooks/usePlayer";
import { useRoomMeshFor } from "@/contexts/roomMeshState";
import { normalizeRoomQueue, roomQueue, roomTrackKey, type ListeningRoom, type RoomTrack } from "@/hooks/useListeningRooms";
import { getUserDataReadRelays } from "@/lib/appRelays";
import { outboxRelaysForAuthors } from "@/lib/outboxRelays";
import { decryptForRoom, ROOM_KIND, ROOM_PLAYBACK_KIND } from "@/lib/listeningRoom";
import { beatWaitMs, hostWriteRelays, noteSignedBeat, ROOM_QUEUE_KIND, sendLiveRoomEvent, subscribeLive } from "@/lib/roomLiveChannel";
import { updateRoomSync } from "@/lib/roomSyncStatus";
import { REMOTE_SIGNER_BEAT_MS, useRemoteSigner } from "@/lib/remoteSigner";

/**
 * Host playback state, encrypted with the room key. Positions are seconds into the track at `sentAt`.
 * Members never compare clocks: they measure elapsed time on their own clock from when they received it.
 */
export interface RoomPlaybackPayload {
  /** False when the host stops sharing, closes the room, or leaves the page. */
  active: boolean;
  /** roomTrackKey of the host's current track. Empty when inactive. */
  trackKey: string;
  position: number;
  playing: boolean;
  /** Host clock in milliseconds. Only used to ignore out-of-order updates. */
  sentAt: number;
  /**
   * How long, in milliseconds, this host's updates may be silent before members stop following. Set by
   * a remote signer's host, which beats less often. Absent on older clients: members use PLAYBACK_STALE_MS.
   */
  stale?: number;
}

export interface ReceivedRoomPlayback extends RoomPlaybackPayload {
  /** Member clock when the update arrived. */
  receivedAt: number;
  /**
   * When the host sent this update, on the member's own clock, from the mesh clock estimate.
   * Undefined when the update came from a relay or no clock sample exists yet.
   */
  sentAtLocal?: number;
}

/** The silence a member accepts from this update's host before it counts as stale. */
export function playbackStaleMs(update: Pick<RoomPlaybackPayload, "stale">): number {
  return update.stale !== undefined && update.stale > PLAYBACK_STALE_MS ? Math.min(update.stale, MAX_PLAYBACK_STALE_MS) : PLAYBACK_STALE_MS;
}

/** The host's queue as sent over the live channel. Applied only when its version is newer than the record's. */
export interface LiveRoomQueue {
  version: number;
  queue: RoomTrack[];
  updatedAt: number;
}

/**
 * Host sends a state this often while someone is listening, so late joiners and drift get corrected.
 * Each send is a signature, and signers that ask for approval each time would prompt on every one.
 * Track, play, pause, and seek changes are still sent at once.
 */
export const PLAYBACK_HEARTBEAT_MS = 2 * 60_000;
/**
 * Remote signers: the host's playback heartbeat runs on the same schedule as presence, so an
 * approval-per-event signer is not prompted every two minutes.
 */
export const PLAYBACK_REMOTE_HEARTBEAT_MS = REMOTE_SIGNER_BEAT_MS;
/** A member who has heard nothing from the host for this long stops correcting their playback. */
export const PLAYBACK_STALE_MS = 6 * 60_000;
/**
 * Remote signers: how long a member may go without a host update before following stops correcting.
 * Longer than the remote heartbeat, so a beat that is merely slow does not look like a host who left.
 */
export const PLAYBACK_REMOTE_STALE_MS = 11 * 60_000;
/** The longest silence a host may claim, so a claim cannot keep a silent host "live" for ever. */
const MAX_PLAYBACK_STALE_MS = 15 * 60_000;
/**
 * Remote signers: quick play, pause, track, and seek changes are merged into one update sent after this
 * pause, since each one is a fresh approval. Local keys send each change at once, as before.
 */
export const PLAYBACK_REMOTE_COALESCE_MS = 5_000;
/**
 * Remote signers: spacing between this account's room beats, so presence and playback do not stack.
 * Matches the presence spacing in useRoomPresence.
 */
const PLAYBACK_REMOTE_MIN_SPACING_MS = 30_000;
/** Host sends an extra update when its position moves this far from what members can predict. */
const HOST_SEEK_THRESHOLD_SECONDS = 2;
/** Members correct their position only when they are this far from the host's predicted position. */
const MEMBER_DRIFT_SECONDS = 1.5;
/** Pause between corrections, so a member's own loading or buffering does not cause repeated seeks. */
const MEMBER_ACTION_COOLDOWN_MS = 2_500;
/**
 * A play or pause request takes a moment to show in React state while the browser's play promise
 * resolves. Remember what was requested for this long so a fresh host update does not reverse it.
 */
export const MEMBER_PLAY_INTENT_MS = 5_000;

export function parsePlayback(value: unknown): RoomPlaybackPayload | undefined {
  if (!value || typeof value !== "object") return undefined;
  const payload = value as Record<string, unknown>;
  if (typeof payload.active !== "boolean" || typeof payload.playing !== "boolean") return undefined;
  if (typeof payload.trackKey !== "string" || payload.trackKey.length > 3000) return undefined;
  if (typeof payload.position !== "number" || !Number.isFinite(payload.position) || payload.position < 0) return undefined;
  if (typeof payload.sentAt !== "number" || !Number.isFinite(payload.sentAt)) return undefined;
  const stale = typeof payload.stale === "number" && Number.isFinite(payload.stale) && payload.stale > 0 ? payload.stale : undefined;
  return {
    active: payload.active,
    trackKey: payload.active ? payload.trackKey : "",
    position: payload.position,
    playing: payload.active && payload.playing,
    sentAt: payload.sentAt,
    ...(stale !== undefined ? { stale } : {}),
  };
}

function parseLiveQueue(value: unknown): LiveRoomQueue | undefined {
  if (!value || typeof value !== "object") return undefined;
  const payload = value as Record<string, unknown>;
  if (typeof payload.version !== "number" || !Number.isSafeInteger(payload.version) || payload.version < 1) return undefined;
  const queue = normalizeRoomQueue(payload.queue);
  if (queue.length === 0) return undefined;
  const updatedAt = typeof payload.updatedAt === "number" && Number.isFinite(payload.updatedAt) ? payload.updatedAt : 0;
  return { version: payload.version, queue, updatedAt };
}

/**
 * Where the host should be now, predicted from the last update this member received.
 * When `sentAtLocal` is known (mesh clock sync), prediction starts from when the host sent it,
 * which also counts the delivery time; otherwise it starts from when it arrived.
 */
export function expectedPosition(state: Pick<ReceivedRoomPlayback, "position" | "playing" | "receivedAt" | "sentAtLocal">, now: number): number {
  const base = state.sentAtLocal !== undefined ? Math.min(state.sentAtLocal, state.receivedAt) : state.receivedAt;
  return state.position + (state.playing ? Math.max(0, now - base) / 1000 : 0);
}

/** Turn a validated playback payload from `peer` into the member's view of it, using the mesh clock offset if known. */
export function receivePlayback(payload: RoomPlaybackPayload, now: number, offsetMs: number | undefined): ReceivedRoomPlayback {
  const sentAtLocal = offsetMs !== undefined && Number.isFinite(offsetMs) ? Math.min(payload.sentAt - offsetMs, now) : undefined;
  return { ...payload, receivedAt: now, ...(sentAtLocal !== undefined ? { sentAtLocal } : {}) };
}

/**
 * Host side: publish the host's playback state while sharing. Updates go out when the track or
 * play state changes, when the position jumps (a seek), and as a heartbeat. The state is ephemeral
 * and never stored, so it is sent to the host's relays rather than the room's record.
 */
export function usePublishRoomPlayback(
  room: ListeningRoom,
  active: boolean,
  snapshot: { trackKey: string; playing: boolean; progress: number },
  /** Whether any member is listening. Nothing is sent to an empty room, which saves signatures. */
  listening = true,
): void {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const remoteSigner = useRemoteSigner();
  const mesh = useRoomMeshFor(room.id);
  const latest = useRef({ room, snapshot, config, nostr, user, listening, remoteSigner, mesh });
  latest.current = { room, snapshot, config, nostr, user, listening, remoteSigner, mesh };
  const last = useRef<RoomPlaybackPayload | undefined>(undefined);
  const wasActive = useRef(false);
  const lastSent = useRef(0);
  /** The state change waiting to go out. Quick changes made meanwhile merge into it (remote signers only). */
  const pending = useRef<number | undefined>(undefined);

  const send = useCallback((nextActive: boolean, heartbeat: boolean) => {
    const { room: current, snapshot: state, config: appConfig, nostr: pool, user: signedIn, listening: someoneListening, mesh: roomMesh } = latest.current;
    if (!signedIn?.signer.nip44 || signedIn.pubkey !== current.host) return;
    // With nobody listening and no Worker live channel, updates would only cost signatures. The
    // encrypted Worker channel and mesh are free and the Worker keeps the latest state for late
    // joiners, so publish there even when presence has not caught up yet.
    const liveReady = (roomMesh?.liveActive ?? false) || (roomMesh?.active ?? false);
    if (!someoneListening && !liveReady) return;
    // A remote signer's host beats less often, so it says how long its updates may be silent.
    const stale = latest.current.remoteSigner ? PLAYBACK_REMOTE_STALE_MS : undefined;
    const next = nextActive
      ? { active: true, trackKey: state.trackKey, position: Math.max(0, state.progress), playing: state.playing, ...(stale ? { stale } : {}) }
      : { active: false, trackKey: "", position: 0, playing: false };
    // Remote signers skip a change that says nothing new, since each send is an approval. Heartbeats always
    // go, so a late member gets the state. Local keys send every change, as before.
    const sent = last.current;
    if (latest.current.remoteSigner && !heartbeat && sent && sameUpdate(sent, next)) return;
    const sentAt = Math.max(Date.now(), lastSent.current + 1);
    const payload: RoomPlaybackPayload = { ...next, sentAt };

    // Prefer the encrypted Worker live channel; also send over connected mesh peers and fall back
    // to a signed Nostr event only when neither live channel took it.
    const message = { t: "playback" as const, payload };
    const viaWorker = roomMesh?.sendLive(message, "playback") ?? false;
    const viaMesh = roomMesh?.active ?? false;
    if (viaMesh) roomMesh?.broadcast(message);
    if (!viaWorker && !viaMesh && !someoneListening) return;
    lastSent.current = sentAt;
    last.current = payload;
    if (viaWorker || viaMesh) {
      updateRoomSync(current.id, { lastSentAt: Date.now() });
      return;
    }

    noteSignedBeat(signedIn.pubkey);
    // Best effort: the next change or heartbeat sends again.
    void sendLiveRoomEvent({
      nostr: pool,
      relays: hostWriteRelays(appConfig, signedIn.pubkey),
      signEvent: template => signedIn.signer.signEvent(template),
      roomKey: current.key,
      host: current.host,
      roomId: current.id,
      kind: ROOM_PLAYBACK_KIND,
      payload,
      alt: "Ostrify Party Room playback state",
    })
      .then(accepted => updateRoomSync(current.id, { lastSentAt: Date.now(), lastSentAccepted: accepted }))
      .catch(() => { /* Playback updates are best effort. */ });
  }, []);

  /**
   * Queue one update `delay` ms from now. Changes made while one is waiting merge into it, so a burst
   * of skips or play/pause presses costs one approval. A remote signer's update also waits until the
   * account's last room beat is far enough back, so it does not stack on a presence beat.
   *
   * That wait is only for the signed relay fallback. The encrypted Worker room and a connected mesh
   * peer carry an update without a signature, so with either of them open a remote signer's change
   * goes at once: there is no approval to save, and waiting made play and pause feel seconds late.
   */
  const schedule = useCallback((nextActive: boolean, heartbeat: boolean, delay: number) => {
    const live = latest.current.mesh;
    const liveReady = (live?.liveActive ?? false) || (live?.active ?? false);
    if (!remoteSigner || liveReady) {
      // Local keys send at once, as before: no merging and no spacing.
      if (pending.current !== undefined) {
        window.clearTimeout(pending.current);
        pending.current = undefined;
      }
      send(nextActive, heartbeat);
      return;
    }
    if (pending.current !== undefined) return;
    const wait = Math.max(delay, beatWaitMs(latest.current.user?.pubkey ?? "", PLAYBACK_REMOTE_MIN_SPACING_MS));
    pending.current = window.setTimeout(() => {
      pending.current = undefined;
      // Read the state now, not when the change was queued, so the update carries what is playing.
      send(nextActive, heartbeat);
    }, wait);
  }, [remoteSigner, send]);

  // Local keys send changes at once, as they always have. Remote signers merge a short burst into one approval.
  const coalesce = remoteSigner ? PLAYBACK_REMOTE_COALESCE_MS : 0;
  const cancelPending = useCallback(() => {
    if (pending.current !== undefined) window.clearTimeout(pending.current);
    pending.current = undefined;
  }, []);

  // Track, play state, sharing, listeners, or a live transport changed: send soon. A new listener
  // or a reconnect gets the current state. Match send(): a connected mesh peer is a live channel even
  // when the Worker socket is down.
  const liveReady = (mesh?.liveActive ?? false) || (mesh?.active ?? false);
  useEffect(() => {
    if (active) {
      wasActive.current = true;
      schedule(true, false, coalesce);
    } else if (wasActive.current) {
      wasActive.current = false;
      // Stopping is sent at once, so members do not keep following a host who has stopped.
      cancelPending();
      send(false, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, snapshot.trackKey, snapshot.playing, listening, liveReady, schedule, send, coalesce]);

  // A position far from what members predict means the host seeked. The prediction comes from the last
  // update actually sent, so normal playback drift is not mistaken for a seek.
  useEffect(() => {
    const sent = last.current;
    if (!active || !sent || !sent.active) return;
    const predicted = sent.position + (sent.playing ? (Date.now() - sent.sentAt) / 1000 : 0);
    if (Math.abs(snapshot.progress - predicted) > HOST_SEEK_THRESHOLD_SECONDS) schedule(true, false, coalesce);
  }, [active, snapshot.progress, schedule, coalesce]);

  useEffect(() => {
    if (!active) return;
    const beat = () => {
      // A remote signer's account is not refreshed while the tab is hidden; returning sends one catch-up.
      if (remoteSigner && document.visibilityState !== "visible") return;
      schedule(true, true, 0);
    };
    const timer = window.setInterval(beat, remoteSigner ? PLAYBACK_REMOTE_HEARTBEAT_MS : PLAYBACK_HEARTBEAT_MS);
    // A remote signer's account pauses while hidden and sends one catch-up on return, if its last update is
    // old enough to have gone stale. Local signers keep their existing timing (no catch-up is added).
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (!remoteSigner) return;
      if (Date.now() - lastSent.current < PLAYBACK_REMOTE_HEARTBEAT_MS) return;
      schedule(true, true, 0);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, [active, remoteSigner, schedule]);

  // A peer that connects mid-track gets the current state at once, instead of waiting for the next heartbeat.
  useEffect(() => {
    if (!mesh) return;
    const offMesh = mesh.onPeer((peer, connected) => {
      if (!connected) return;
      const payload = last.current;
      if (payload?.active) mesh.send(peer, { t: "playback", payload });
    });
    const offLive = mesh.onLivePeer((_peer, connected) => {
      if (!connected) return;
      const payload = last.current;
      if (payload?.active) mesh.sendLive({ t: "playback", payload }, "playback");
    });
    return () => {
      offMesh();
      offLive();
    };
  }, [mesh]);

  // Leaving the room page stops sharing, so members see the host has stopped rather than a stale position.
  useEffect(() => () => {
    cancelPending();
    if (wasActive.current) send(false, false);
    wasActive.current = false;
  }, [send, cancelPending]);
}

/**
 * Whether an update repeats the last one sent. The same track and play state, with the position where
 * a member would predict it from that send, adds nothing. Compared on the sender's own clock, which is
 * what members use too, so a playing track is not mistaken for a changed one as time passes.
 */
function sameUpdate(sent: RoomPlaybackPayload, next: Omit<RoomPlaybackPayload, "sentAt">, now = Date.now()): boolean {
  if (sent.active !== next.active || sent.trackKey !== next.trackKey || sent.playing !== next.playing) return false;
  if (sent.stale !== next.stale) return false;
  if (!next.active) return true;
  const predicted = sent.position + (sent.playing ? Math.max(0, now - sent.sentAt) / 1000 : 0);
  return Math.abs(predicted - next.position) <= HOST_SEEK_THRESHOLD_SECONDS;
}

export interface RoomLiveFeed {
  /** The host's latest playback state, if any has arrived. */
  playback?: ReceivedRoomPlayback;
  /** The host's latest queue over the live channel, if any has arrived. */
  queue?: LiveRoomQueue;
}

/**
 * Member side: subscribe to the host's playback and queue updates while the room page is open. Ephemeral
 * events are only delivered to live subscriptions, so this keeps one open and reconnects when it drops.
 */
export function useRoomPlaybackFeed(room: ListeningRoom | undefined, enabled: boolean): RoomLiveFeed {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const mesh = useRoomMeshFor(room?.id);
  const [feed, setFeed] = useState<RoomLiveFeed>({});
  const userPubkey = user?.pubkey ?? "";
  const roomId = room?.id ?? "";
  const roomHost = room?.host ?? "";
  const roomKey = room?.key ?? "";
  const active = enabled && !!room && !!userPubkey && userPubkey !== roomHost;
  // Compare relay lists as strings, so a new config object alone does not reopen the subscription.
  const relayKey = getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, userPubkey, config.excludedUserRelays).join("|")
    + "#" + hostWriteRelays(config, roomHost).join("|");

  // Mesh listener: receives playback and queue updates directly from the host.
  // Attached as soon as the mesh exists (not when a peer connects), so a catch-up sent the moment a
  // channel opens cannot be dropped before the listener is in place.
  const meshInstance = mesh?.mesh;
  const meshOnMessage = mesh?.onMessage;
  useEffect(() => {
    if (!meshInstance || !meshOnMessage || !roomHost || !roomKey) return;
    const unsubscribe = meshOnMessage((from, msg) => {
      // Only the host of this room is trusted, and only for this room's state.
      if (from !== roomHost || mesh?.roomId !== roomId) return;
      if (msg.t === "playback") {
        const payload = parsePlayback(msg.payload);
        if (!payload) return;
        setFeed(current => {
          const previous = current.playback;
          if (previous && payload.sentAt <= previous.sentAt) return current;
          const now = Date.now();
          return { ...current, playback: receivePlayback(payload, now, meshInstance.offset(from)) };
        });
        updateRoomSync(roomId, { lastReceivedAt: Date.now() });
      } else if (msg.t === "queue") {
        const queue = parseLiveQueue(msg);
        if (!queue) return;
        setFeed(current => current.queue && queue.version <= current.queue.version ? current : { ...current, queue });
        updateRoomSync(roomId, { lastReceivedAt: Date.now() });
      }
    });
    return unsubscribe;
  }, [meshInstance, meshOnMessage, roomHost, roomKey, roomId]);

  useEffect(() => {
    setFeed({});
    if (!active || !roomHost || !roomKey) return;
    const address = `${ROOM_KIND}:${roomHost}:${roomId}`;
    const controller = new AbortController();

    const handle = (event: NostrEvent) => {
      if (event.pubkey !== roomHost || !verifyEvent(event)) return;
      if (event.kind === ROOM_PLAYBACK_KIND) {
        const payload = parsePlayback(decryptForRoom<unknown>(roomKey, event.content));
        if (!payload) return;
        setFeed(current => {
          const previous = current.playback;
          // Ignore anything older than the update already applied.
          if (previous && payload.sentAt <= previous.sentAt) return current;
          return { ...current, playback: { ...payload, receivedAt: Date.now() } };
        });
      } else if (event.kind === ROOM_QUEUE_KIND) {
        const queue = parseLiveQueue(decryptForRoom<unknown>(roomKey, event.content));
        if (!queue) return;
        // Only a newer version replaces the queue already held, so a stale message cannot roll it back.
        setFeed(current => current.queue && queue.version <= current.queue.version ? current : { ...current, queue });
      }
    };

    const open = new Set<string>();
    const ownRelays = getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, userPubkey, config.excludedUserRelays);
    const subscribe = (relays: string[]) => subscribeLive({
      nostr,
      relays,
      signal: controller.signal,
      filters: since => [{ kinds: [ROOM_PLAYBACK_KIND, ROOM_QUEUE_KIND], authors: [roomHost], "#a": [address], since }],
      onEvent: event => {
        updateRoomSync(roomId, { lastReceivedAt: Date.now() });
        handle(event);
      },
      onRelayState: (url, connected) => {
        if (connected) open.add(url); else open.delete(url);
        updateRoomSync(roomId, { relaysOpen: open.size });
      },
    });
    // Listen on the relays we already know at once. The host's own relays are looked up in the
    // background and added after, so the first update is not held behind a slow lookup.
    const known = [...new Set([...ownRelays, ...hostWriteRelays(config, roomHost)])];
    subscribe(known);
    void outboxRelaysForAuthors(nostr, ownRelays, [roomHost], AbortSignal.timeout(8_000))
      .catch(() => [] as string[])
      .then(hostRelays => {
        if (controller.signal.aborted) return;
        const extra = hostRelays.filter(url => !known.includes(url));
        if (extra.length) subscribe(extra);
      });

    return () => controller.abort();
  }, [active, userPubkey, roomHost, roomId, roomKey, nostr, relayKey]);

  return feed;
}

export type FollowStatus =
  | { state: "off" }
  | { state: "waiting" }
  | { state: "stopped" }
  | { state: "stale" }
  | { state: "outside" }
  | { state: "following"; playing: boolean };

/** What a member should be told about following, from the latest host update. */
export function followStatus(following: boolean, feed: ReceivedRoomPlayback | undefined, queue: { id: string; url: string; kind: string }[], now: number): FollowStatus {
  if (!following) return { state: "off" };
  if (!feed) return { state: "waiting" };
  if (!feed.active) return { state: "stopped" };
  if (now - feed.receivedAt > playbackStaleMs(feed)) return { state: "stale" };
  const track = queue.find(item => roomTrackKey(item) === feed.trackKey);
  if (!track) return { state: "outside" };
  return { state: "following", playing: feed.playing };
}

/**
 * Member side: follow the host. Once following, the member's player is brought to the host's track
 * and position, and corrected when they drift apart. Returns a join action for the Play button.
 */
export function useFollowRoomPlayback(room: ListeningRoom, feed: ReceivedRoomPlayback | undefined, following: boolean) {
  const player = usePlayer();
  const queue = roomQueue(room.details);
  const latest = useRef({ player, queue, feed });
  latest.current = { player, queue, feed };
  const lastAction = useRef(0);
  const playIntent = useRef<{ trackKey: string; playing: boolean; at: number } | undefined>(undefined);
  const feedSentAt = feed?.sentAt;

  useEffect(() => {
    if (!following) {
      playIntent.current = undefined;
      return;
    }
    const rememberIntent = (trackKey: string, playing: boolean, now: number) => {
      playIntent.current = { trackKey, playing, at: now };
    };
    const reconcile = (fromUpdate: boolean) => {
      const { player: current, queue: tracks, feed: state } = latest.current;
      if (!state || !state.active || !state.trackKey) return;
      const now = Date.now();
      if (now - state.receivedAt > playbackStaleMs(state)) return;
      // A fresh host update is applied at once: waiting for the next tick or the member cooldown made
      // play, pause, track, and seek changes feel laggy. The cooldown still spaces out drift corrections.
      if (!fromUpdate && now - lastAction.current < MEMBER_ACTION_COOLDOWN_MS) return;
      const index = tracks.findIndex(item => roomTrackKey(item) === state.trackKey);
      if (index < 0) return;
      const target = expectedPosition(state, now);
      if (roomTrackKey(current.current) !== state.trackKey) {
        current.cueQueue(tracks, index, target, state.playing);
        lastAction.current = now;
        rememberIntent(state.trackKey, state.playing, now);
        return;
      }
      const intent = playIntent.current;
      const pendingIntent = intent && intent.trackKey === state.trackKey && now - intent.at < MEMBER_PLAY_INTENT_MS ? intent : undefined;
      // `isPlaying` lags behind the audio element until play() resolves. Use a recent play/pause
      // request when one exists, so an update arriving in that gap does not toggle it straight back.
      const localPlaying = pendingIntent ? pendingIntent.playing : current.isPlaying;
      if (localPlaying !== state.playing) {
        current.togglePlay();
        lastAction.current = now;
        rememberIntent(state.trackKey, state.playing, now);
        return;
      }
      if (Math.abs(current.progress - target) > MEMBER_DRIFT_SECONDS) {
        current.seek(target);
        lastAction.current = now;
      }
    };
    reconcile(true);
    const timer = window.setInterval(() => reconcile(false), 1_000);
    return () => window.clearInterval(timer);
  }, [following, feedSentAt]);

  /** Start following from a click, so browsers allow playback. Joins at the host's position when known. */
  const join = () => {
    const { player: current, queue: tracks, feed: state } = latest.current;
    const now = Date.now();
    lastAction.current = now;
    const index = state && state.active && now - state.receivedAt <= playbackStaleMs(state)
      ? tracks.findIndex(item => roomTrackKey(item) === state.trackKey)
      : -1;
    if (state && index >= 0) {
      current.cueQueue(tracks, index, expectedPosition(state, now), state.playing);
      playIntent.current = { trackKey: state.trackKey, playing: state.playing, at: now };
    } else {
      current.playQueue(tracks, 0);
      playIntent.current = undefined;
    }
  };

  return { join };
}

const FOLLOW_KEY = "ostrify-party-room-following-v1";

/** Whether this member follows the host in a room. Stored per account and room on this device. */
export function readFollowing(pubkey: string, roomId: string): boolean {
  try {
    return JSON.parse(localStorage.getItem(FOLLOW_KEY) ?? "{}")[`${pubkey}:${roomId}`] === true;
  } catch {
    return false;
  }
}

export function saveFollowing(pubkey: string, roomId: string, following: boolean): void {
  try {
    const parsed = JSON.parse(localStorage.getItem(FOLLOW_KEY) ?? "{}") as Record<string, boolean>;
    parsed[`${pubkey}:${roomId}`] = following;
    localStorage.setItem(FOLLOW_KEY, JSON.stringify(parsed));
  } catch {
    // Storage unavailable: following resets on reload.
  }
}
