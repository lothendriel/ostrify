import { useCallback, useEffect, useRef, useState } from "react";
import { useNostr } from "@nostrify/react";
import type { NostrEvent } from "@nostrify/nostrify";
import { verifyEvent } from "nostr-tools";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { usePlayer } from "@/hooks/usePlayer";
import { roomQueue, roomTrackKey, type ListeningRoom } from "@/hooks/useListeningRooms";
import { getUserDataReadRelays, getUserRelayUrls, normalizeRelayAddress } from "@/lib/appRelays";
import { outboxRelaysForAuthors } from "@/lib/outboxRelays";
import { decryptForRoom, encryptForRoom, ROOM_APP_TAG, ROOM_KIND, ROOM_PLAYBACK_KIND } from "@/lib/listeningRoom";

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

/** Host sends a state at least this often while sharing, so late joiners and quiet listeners catch up. */
export const PLAYBACK_HEARTBEAT_MS = 10_000;
/** A member who has heard nothing from the host for this long stops correcting their playback. */
export const PLAYBACK_STALE_MS = 30_000;
/** Host sends an extra update when its position moves this far from what members can predict. */
const HOST_SEEK_THRESHOLD_SECONDS = 2;
/** Members correct their position only when they are this far from the host's predicted position. */
const MEMBER_DRIFT_SECONDS = 1.5;
/** Pause between corrections, so a member's own loading or buffering does not cause repeated seeks. */
const MEMBER_ACTION_COOLDOWN_MS = 2_500;

function parsePlayback(value: unknown): RoomPlaybackPayload | undefined {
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

/** Where the host should be now, predicted from the last update this member received. */
export function expectedPosition(state: Pick<ReceivedRoomPlayback, "position" | "playing" | "receivedAt">, now: number): number {
  return state.position + (state.playing ? Math.max(0, now - state.receivedAt) / 1000 : 0);
}

/** Relays a host publishes playback to: the app's write relays plus the host's own write relays. */
function hostWriteRelays(config: ReturnType<typeof useAppContext>["config"], pubkey: string): string[] {
  const excluded = new Set(config.excludedUserRelays.write.map(normalizeRelayAddress));
  const appWrite = config.relayMetadata.relays.filter(relay => relay.write && !excluded.has(normalizeRelayAddress(relay.url))).map(relay => relay.url);
  const userWrite = getUserRelayUrls(config.userRelayMetadata, config.userRelayPubkey, pubkey, "write", config.excludedUserRelays, "write");
  return [...new Set([...appWrite, ...userWrite])];
}

/**
 * Host side: publish the host's playback state while sharing. Updates go out when the track or
 * play state changes, when the position jumps (a seek), and as a heartbeat. The room's own
 * relays are not used for this, because the state is ephemeral and never stored.
 */
export function usePublishRoomPlayback(
  room: ListeningRoom,
  active: boolean,
  snapshot: { trackKey: string; playing: boolean; progress: number },
): void {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const latest = useRef({ room, snapshot, config, nostr, user });
  latest.current = { room, snapshot, config, nostr, user };
  const last = useRef<RoomPlaybackPayload | undefined>(undefined);
  const wasActive = useRef(false);
  const lastSent = useRef(0);

  const publish = useCallback((nextActive: boolean) => {
    const { room: current, snapshot: state, config: appConfig, nostr: pool, user: signedIn } = latest.current;
    if (!signedIn?.signer.nip44 || signedIn.pubkey !== current.host) return;
    const sentAt = Math.max(Date.now(), lastSent.current + 1);
    lastSent.current = sentAt;
    const payload: RoomPlaybackPayload = nextActive
      ? { active: true, trackKey: state.trackKey, position: Math.max(0, state.progress), playing: state.playing, sentAt }
      : { active: false, trackKey: "", position: 0, playing: false, sentAt };
    last.current = payload;
    const relays = hostWriteRelays(appConfig, signedIn.pubkey);
    const address = `${ROOM_KIND}:${current.host}:${current.id}`;
    void (async () => {
      const event = await signedIn.signer.signEvent({
        kind: ROOM_PLAYBACK_KIND,
        content: encryptForRoom(current.key, payload),
        created_at: Math.floor(Date.now() / 1000),
        tags: [["a", address], ["t", ROOM_APP_TAG], ["alt", "Ostrify Party Room playback state"]],
      });
      await Promise.allSettled(relays.map(url => pool.relay(url).event(event, { signal: AbortSignal.timeout(5000) })));
    })().catch(() => { /* Playback updates are best effort; the next change or heartbeat sends again. */ });
  }, []);

  // Track, play state, or sharing changed: send at once.
  useEffect(() => {
    if (active) {
      publish(true);
      wasActive.current = true;
    } else if (wasActive.current) {
      publish(false);
      wasActive.current = false;
    }
  }, [active, snapshot.trackKey, snapshot.playing, publish]);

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

/**
 * Member side: subscribe to the host's playback updates while the room page is open. Ephemeral events
 * are only delivered to live subscriptions, so this keeps a subscription open and reconnects when it drops.
 */
export function useRoomPlaybackFeed(room: ListeningRoom, enabled: boolean): ReceivedRoomPlayback | undefined {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const [state, setState] = useState<ReceivedRoomPlayback | undefined>(undefined);
  const userPubkey = user?.pubkey ?? "";
  const address = `${ROOM_KIND}:${room.host}:${room.id}`;
  // Compare relay lists as strings, so a new config object alone does not reopen the subscription.
  const relayKey = getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, userPubkey, config.excludedUserRelays).join("|")
    + "#" + hostWriteRelays(config, room.host).join("|");

  useEffect(() => {
    setState(undefined);
    if (!enabled || !userPubkey || userPubkey === room.host) return;
    const controller = new AbortController();

    const handle = (event: NostrEvent) => {
      if (event.kind !== ROOM_PLAYBACK_KIND || event.pubkey !== room.host || !verifyEvent(event)) return;
      const payload = parsePlayback(decryptForRoom<unknown>(room.key, event.content));
      if (!payload) return;
      setState(current => {
        // Ignore anything older than the update already applied.
        if (current && payload.sentAt <= current.sentAt) return current;
        return { ...payload, receivedAt: Date.now() };
      });
    };

    const listen = async (url: string) => {
      while (!controller.signal.aborted) {
        try {
          const since = Math.floor(Date.now() / 1000) - 5;
          for await (const message of nostr.relay(url).req([{ kinds: [ROOM_PLAYBACK_KIND], authors: [room.host], "#a": [address], since }], { signal: controller.signal })) {
            if (message[0] === "EVENT") handle(message[2]);
          }
        } catch {
          // The relay dropped or refused the subscription. Reconnect below.
        }
        if (controller.signal.aborted) return;
        await new Promise<void>(resolve => {
          const timer = window.setTimeout(resolve, 3_000);
          controller.signal.addEventListener("abort", () => { window.clearTimeout(timer); resolve(); }, { once: true });
        });
      }
    };

    void (async () => {
      const ownRelays = getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, userPubkey, config.excludedUserRelays);
      const hostRelays = await outboxRelaysForAuthors(nostr, ownRelays, [room.host], AbortSignal.timeout(8_000)).catch(() => []);
      const relays = [...new Set([...ownRelays, ...hostRelays, ...hostWriteRelays(config, room.host)])];
      await Promise.all(relays.map(listen));
    })();

    return () => controller.abort();
  }, [enabled, userPubkey, room.host, room.id, room.key, address, nostr, relayKey]);

  return state;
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
