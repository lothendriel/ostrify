import { useCallback, useEffect, useRef, useState } from "react";
import { useNostr } from "@nostrify/react";
import type { NostrEvent } from "@nostrify/nostrify";
import { verifyEvent } from "nostr-tools";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { usePlayer } from "@/hooks/usePlayer";
import { normalizeRoomQueue, roomQueue, roomTrackKey, type ListeningRoom, type RoomTrack } from "@/hooks/useListeningRooms";
import { getUserDataReadRelays } from "@/lib/appRelays";
import { outboxRelaysForAuthors } from "@/lib/outboxRelays";
import { decryptForRoom, ROOM_APP_TAG, ROOM_KIND, ROOM_PLAYBACK_KIND } from "@/lib/listeningRoom";
import { hostWriteRelays, ROOM_QUEUE_KIND, sendLiveRoomEvent, subscribeLive } from "@/lib/roomLiveChannel";
import { updateRoomSync } from "@/lib/roomSyncStatus";

/**
 * Host playback state, encrypted with the room key. Positions are seconds into the track at `sentAt`.
 * Members never compare clocks: they measure elapsed time on their own clock from when they received it.
 */
export interface RoomPlaybackPayload {
  /** False when the host stops sharing, closes the room, or leaves the page. */
  active: boolean;
  /** roomTrackKey of the host's current music track. Empty when inactive. */
  trackKey: string;
  position: number;
  playing: boolean;
  /** Host clock in milliseconds. Only used to ignore out-of-order updates. */
  sentAt: number;
}

export interface ReceivedRoomPlayback extends RoomPlaybackPayload {
  /** Member clock when the update arrived. */
  receivedAt: number;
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
/** A member who has heard nothing from the host for this long stops correcting their playback. */
export const PLAYBACK_STALE_MS = 6 * 60_000;
/** Host sends an extra update when its position moves this far from what members can predict. */
const HOST_SEEK_THRESHOLD_SECONDS = 2;
/** Members correct their position only when they are this far from the host's predicted position. */
const MEMBER_DRIFT_SECONDS = 1.5;
/** Pause between corrections, so a member's own loading or buffering does not cause repeated seeks. */
const MEMBER_ACTION_COOLDOWN_MS = 2_500;

export function parsePlayback(value: unknown): RoomPlaybackPayload | undefined {
  if (!value || typeof value !== "object") return undefined;
  const payload = value as Record<string, unknown>;
  if (typeof payload.active !== "boolean" || typeof payload.playing !== "boolean") return undefined;
  if (typeof payload.trackKey !== "string" || payload.trackKey.length > 3000) return undefined;
  if (typeof payload.position !== "number" || !Number.isFinite(payload.position) || payload.position < 0) return undefined;
  if (typeof payload.sentAt !== "number" || !Number.isFinite(payload.sentAt)) return undefined;
  return {
    active: payload.active,
    trackKey: payload.active ? payload.trackKey : "",
    position: payload.position,
    playing: payload.active && payload.playing,
    sentAt: payload.sentAt,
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

/** Where the host should be now, predicted from the last update this member received. */
export function expectedPosition(state: Pick<ReceivedRoomPlayback, "position" | "playing" | "receivedAt">, now: number): number {
  return state.position + (state.playing ? Math.max(0, now - state.receivedAt) / 1000 : 0);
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
  const latest = useRef({ room, snapshot, config, nostr, user, listening });
  latest.current = { room, snapshot, config, nostr, user, listening };
  const last = useRef<RoomPlaybackPayload | undefined>(undefined);
  const wasActive = useRef(false);
  const lastSent = useRef(0);

  const publish = useCallback((nextActive: boolean) => {
    const { room: current, snapshot: state, config: appConfig, nostr: pool, user: signedIn, listening: someoneListening } = latest.current;
    if (!signedIn?.signer.nip44 || signedIn.pubkey !== current.host) return;
    // With nobody listening, updates would only cost signatures. The next one sent after someone joins is current.
    if (!someoneListening) return;
    const sentAt = Math.max(Date.now(), lastSent.current + 1);
    lastSent.current = sentAt;
    const payload: RoomPlaybackPayload = nextActive
      ? { active: true, trackKey: state.trackKey, position: Math.max(0, state.progress), playing: state.playing, sentAt }
      : { active: false, trackKey: "", position: 0, playing: false, sentAt };
    last.current = payload;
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

  // Track, play state, sharing, or listeners changed: send at once. A new listener gets the current state.
  useEffect(() => {
    if (active) {
      publish(true);
      wasActive.current = true;
    } else if (wasActive.current) {
      publish(false);
      wasActive.current = false;
    }
  }, [active, snapshot.trackKey, snapshot.playing, listening, publish]);

  // A position far from what members predict means the host seeked.
  useEffect(() => {
    const sent = last.current;
    if (!active || !sent || !sent.active) return;
    const predicted = sent.position + (sent.playing ? (Date.now() - sent.sentAt) / 1000 : 0);
    if (Math.abs(snapshot.progress - predicted) > HOST_SEEK_THRESHOLD_SECONDS) publish(true);
  }, [active, snapshot.progress, publish]);

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => publish(true), PLAYBACK_HEARTBEAT_MS);
    return () => window.clearInterval(timer);
  }, [active, publish]);

  // Leaving the room page stops sharing, so members see the host has stopped rather than a stale position.
  useEffect(() => () => {
    if (wasActive.current) publish(false);
    wasActive.current = false;
  }, [publish]);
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
  const [feed, setFeed] = useState<RoomLiveFeed>({});
  const userPubkey = user?.pubkey ?? "";
  const roomId = room?.id ?? "";
  const roomHost = room?.host ?? "";
  const roomKey = room?.key ?? "";
  const active = enabled && !!room && !!userPubkey && userPubkey !== roomHost;
  // Compare relay lists as strings, so a new config object alone does not reopen the subscription.
  const relayKey = getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, userPubkey, config.excludedUserRelays).join("|")
    + "#" + hostWriteRelays(config, roomHost).join("|");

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
  if (now - feed.receivedAt > PLAYBACK_STALE_MS) return { state: "stale" };
  const track = queue.find(item => roomTrackKey(item) === feed.trackKey);
  if (!track || track.kind !== "music") return { state: "outside" };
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

  useEffect(() => {
    if (!following) return;
    const reconcile = () => {
      const { player: current, queue: tracks, feed: state } = latest.current;
      if (!state || !state.active || !state.trackKey) return;
      const now = Date.now();
      if (now - state.receivedAt > PLAYBACK_STALE_MS) return;
      if (now - lastAction.current < MEMBER_ACTION_COOLDOWN_MS) return;
      const index = tracks.findIndex(item => roomTrackKey(item) === state.trackKey);
      if (index < 0 || tracks[index].kind !== "music") return;
      const target = expectedPosition(state, now);
      if (roomTrackKey(current.current) !== state.trackKey) {
        current.cueQueue(tracks, index, target, state.playing);
        lastAction.current = now;
        return;
      }
      if (current.isPlaying !== state.playing) {
        current.togglePlay();
        lastAction.current = now;
        return;
      }
      if (Math.abs(current.progress - target) > MEMBER_DRIFT_SECONDS) {
        current.seek(target);
        lastAction.current = now;
      }
    };
    reconcile();
    const timer = window.setInterval(reconcile, 1_000);
    return () => window.clearInterval(timer);
  }, [following]);

  /** Start following from a click, so browsers allow playback. Joins at the host's position when known. */
  const join = () => {
    const { player: current, queue: tracks, feed: state } = latest.current;
    const now = Date.now();
    lastAction.current = now;
    const index = state && state.active && now - state.receivedAt <= PLAYBACK_STALE_MS
      ? tracks.findIndex(item => roomTrackKey(item) === state.trackKey)
      : -1;
    if (state && index >= 0 && tracks[index].kind === "music") {
      current.cueQueue(tracks, index, expectedPosition(state, now), state.playing);
    } else {
      current.playQueue(tracks, 0);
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
