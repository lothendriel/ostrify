import { useCallback, useEffect, useMemo, useRef } from "react";
import { useDeviceLinkContext } from "@/contexts/deviceLinkContext";
import type { PlayerState } from "@/contexts/PlayerContext";
import { usePlayer } from "@/hooks/usePlayer";
import {
  decodeLiveState,
  encodeLiveStateForChannel,
  expectedLivePosition,
  liveStateFromPlayer,
  liveStateKey,
} from "@/lib/deviceLive";
import { readDeviceId } from "@/lib/deviceSync";
import type { DeviceChannelMessage } from "@/lib/deviceRtc";

/** How often to try again when live sync is on and no other browser is connected. */
export const LIVE_SYNC_RECONNECT_MS = 10_000;
/** Wait after a local change before sending, so a burst of edits (shuffle, several removals) goes out once. */
const SEND_DEBOUNCE_MS = 150;
/** A progress jump this far from where playback should be is a seek, and is sent. */
const SEEK_THRESHOLD_S = 1.5;
/** While playing, re-send the position this often so the other browser corrects slow drift. */
const HEARTBEAT_MS = 30_000;
/**
 * After applying a remote state, local changes are absorbed (not sent) until the local player matches
 * it, or this long has passed. Covers slow loads and autoplay that takes a while to start or is blocked.
 */
const APPLY_SETTLE_MS = 10_000;

/** A remote state that was applied here, and what the local player should look like while it settles. */
interface PendingApply {
  until: number;
  key: string;
  queue: unknown[];
  index: number;
  shuffle: boolean;
  repeat: string;
}

/**
 * True when the local player differs from the applied remote state only in play/pause. That is the
 * settling of an apply (autoplay still starting, a slow load). Queue, index, shuffle or repeat
 * differences are user actions and are not settling.
 */
function isSettlingNoise(
  pending: PendingApply,
  player: Pick<PlayerState, "queue" | "index" | "shuffle" | "repeat">,
): boolean {
  if (Math.max(0, player.index) !== pending.index) return false;
  if (player.shuffle !== pending.shuffle) return false;
  if (player.repeat !== pending.repeat) return false;
  return sameQueue(player.queue, pending.queue);
}

/** Same tracks in the same order, by id and url. */
function sameQueue(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((item, i) => trackKey(item) === trackKey(b[i]));
}

function trackKey(item: unknown): string {
  if (typeof item !== "object" || item === null) return "";
  const record = item as Record<string, unknown>;
  return `${String(record.id ?? "")}\u0000${String(record.url ?? "")}`;
}

/**
 * Live device sync: Spotify-Connect-style handoff over the persistent DeviceLink channel.
 *
 * While the user has live sync on, this browser keeps the link open, mirrors play, pause, seek, track
 * changes and queue edits to every connected browser of the account, and applies the same from them.
 * Renders nothing; mount it once inside DeviceLinkHost and PlayerProvider.
 *
 * Echo rule: a remote state is applied, and that application is never sent back on its own. Local
 * sends are based only on user-originated changes in the player's signature. If the apply is blocked
 * (autoplay refused, a video is active) or the audio is still loading, the local signature stays
 * different from the remote one, but it is not echoed: the next real local change is what gets sent.
 */
export function LiveDeviceSync(): null {
  const player = usePlayer();
  const link = useDeviceLinkContext();
  const deviceId = useMemo(() => readDeviceId(), []);

  const playerRef = useRef(player);
  useEffect(() => { playerRef.current = player; });
  const linkRef = useRef(link);
  useEffect(() => { linkRef.current = link; });
  const liveSyncRef = useRef(link.liveSync);
  useEffect(() => { liveSyncRef.current = link.liveSync; }, [link.liveSync]);

  /** Signature of the last state this browser sent or applied. Local changes that match it are not sent. */
  const lastSentKeyRef = useRef<string | null>(null);
  const sendTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastProgressRef = useRef<{ progress: number; at: number; playing: boolean } | null>(null);
  const prevPeersRef = useRef<Set<string>>(new Set());
  /** Chain of decode-and-apply steps per peer, so messages are applied in the order they arrived. */
  const peerChainsRef = useRef(new Map<string, Promise<void>>());
  /** Incremented on every remote message. A step applies only if no newer message from the same peer arrived after it. */
  const applySeqRef = useRef(0);
  const peerSeqRef = useRef(new Map<string, number>());
  /**
   * Set by a successful remote apply. Until `until`, a play/pause-only difference from the applied state is
   * treated as the apply settling and is not sent. Any other difference clears it and is sent.
   */
  const pendingApplyRef = useRef<PendingApply | null>(null);

  const sendState = useCallback(async (target?: string): Promise<boolean> => {
    const current = linkRef.current;
    const state = liveStateFromPlayer(playerRef.current, Date.now());
    const key = liveStateKey(state);
    const text = await encodeLiveStateForChannel(state);
    if (text === null) return false;
    const msg: DeviceChannelMessage = { t: "live", body: text };
    const sent = target ? await current.sendTo(target, msg) : (await current.send(msg)) > 0;
    if (sent) lastSentKeyRef.current = key;
    return sent;
  }, []);

  const scheduleSend = useCallback(() => {
    if (sendTimerRef.current !== null) clearTimeout(sendTimerRef.current);
    sendTimerRef.current = setTimeout(() => {
      sendTimerRef.current = null;
      if (!liveSyncRef.current) return;
      void sendState();
    }, SEND_DEBOUNCE_MS);
  }, [sendState]);

  useEffect(() => () => {
    if (sendTimerRef.current !== null) clearTimeout(sendTimerRef.current);
  }, []);

  // Keep the link open while live sync is on: try now and again whenever it falls back to idle.
  useEffect(() => {
    if (!link.liveSync || !link.canLink) return;
    const tryConnect = () => {
      const current = linkRef.current;
      if (current.status === "idle" && current.peers.length === 0) current.connect();
    };
    tryConnect();
    const timer = setInterval(tryConnect, LIVE_SYNC_RECONNECT_MS);
    return () => clearInterval(timer);
  }, [link.liveSync, link.canLink]);

  // Receive live state from other browsers, and answer a live-ask with our state.
  const { subscribe, sendTo } = link;
  useEffect(() => {
    if (!link.liveSync) return;
    const applyRemote = async (from: string, body: string, receivedAt: number, seq: number) => {
      const remote = await decodeLiveState(body);
      if (!remote || !liveSyncRef.current) return;
      // A newer message from the same peer was queued after this one: that one is the current state.
      if (seq !== peerSeqRef.current.get(from)) return;
      const now = Date.now();
      // Anchor the position at arrival: no clock comparison between the two devices is needed.
      const position = expectedLivePosition(remote, receivedAt, now);
      const applied = playerRef.current.applyLiveState({
        queue: remote.queue,
        index: remote.index,
        position,
        playing: remote.playing,
        shuffle: remote.shuffle,
        repeat: remote.repeat,
      });
      // Ignored (for example a party-room video is playing here): nothing was applied, so do not mark the
      // state as applied and do not open the settle window. Local changes keep their normal behaviour.
      if (applied === false) return;
      const key = liveStateKey(remote);
      lastSentKeyRef.current = key;
      pendingApplyRef.current = {
        until: now + APPLY_SETTLE_MS,
        key,
        queue: remote.queue,
        index: remote.index,
        shuffle: remote.shuffle,
        repeat: remote.repeat,
      };
      lastProgressRef.current = { progress: position, at: now, playing: remote.playing };
      if (sendTimerRef.current !== null) {
        clearTimeout(sendTimerRef.current);
        sendTimerRef.current = null;
      }
    };
    const onMessage = (from: string, msg: DeviceChannelMessage) => {
      if (msg.t === "live-ask") {
        void sendState(from);
        return;
      }
      if (msg.t !== "live") return;
      const receivedAt = Date.now();
      const seq = ++applySeqRef.current;
      peerSeqRef.current.set(from, seq);
      // Decode and apply one message at a time per peer. A large gzipped state that decodes slowly
      // cannot be overtaken by a later plain state from the same peer.
      const previous = peerChainsRef.current.get(from) ?? Promise.resolve();
      const next = previous.then(() => applyRemote(from, msg.body, receivedAt, seq));
      peerChainsRef.current.set(from, next.catch(() => undefined));
    };
    return subscribe(onMessage);
  }, [link.liveSync, subscribe, sendState]);

  // When a browser joins, the one with the smaller device ID sends its state; the other asks for it.
  // Deterministic, so both sides agree on whose state wins and nothing echoes back and forth.
  useEffect(() => {
    if (!link.liveSync) {
      prevPeersRef.current = new Set();
      return;
    }
    const previous = prevPeersRef.current;
    prevPeersRef.current = new Set(link.peers);
    for (const peer of link.peers) {
      if (previous.has(peer)) continue;
      if (deviceId < peer) void sendState(peer);
      else void sendTo(peer, { t: "live-ask" });
    }
  }, [link.peers, link.liveSync, sendTo, deviceId, sendState]);

  // Send when anything other than the position changes: queue, track, play/pause, shuffle, repeat.
  // Memoized so the queue is not re-keyed on every progress tick.
  const { queue, index, isPlaying, shuffle, repeat } = player;
  const signature = useMemo(
    () => liveStateKey({ queue, index: Math.max(0, index), playing: isPlaying, shuffle, repeat }),
    [queue, index, isPlaying, shuffle, repeat],
  );
  useEffect(() => {
    if (!link.liveSync || link.peers.length === 0) return;
    if (signature === lastSentKeyRef.current) {
      // Fully applied: the apply window is over.
      if (pendingApplyRef.current?.key === signature) pendingApplyRef.current = null;
      return;
    }
    // The first state after mount is sent by the peer-join exchange, not here.
    if (lastSentKeyRef.current === null) {
      lastSentKeyRef.current = signature;
      return;
    }
    const pending = pendingApplyRef.current;
    if (pending && Date.now() < pending.until && isSettlingNoise(pending, player)) {
      // Only play/pause (or position) differs from the applied state: slow load, blocked autoplay.
      // This is the apply settling, not a user action, so do not send it back.
      lastSentKeyRef.current = signature;
      return;
    }
    // Anything else (queue, track, shuffle, repeat, or any change after the window) is a real local action.
    pendingApplyRef.current = null;
    scheduleSend();
  }, [signature, link.liveSync, link.peers.length, scheduleSend]);

  // Send on a seek: a progress jump that playback alone cannot explain.
  const { progress, isPlaying: playing } = player;
  useEffect(() => {
    const now = Date.now();
    const previous = lastProgressRef.current;
    lastProgressRef.current = { progress, at: now, playing };
    if (!link.liveSync || link.peers.length === 0 || !previous) return;
    // While an apply is settling, the position is still moving toward the remote one. Not a seek.
    if (pendingApplyRef.current && now < pendingApplyRef.current.until) return;
    const expected = previous.progress + (previous.playing ? (now - previous.at) / 1000 : 0);
    if (Math.abs(progress - expected) <= SEEK_THRESHOLD_S) return;
    scheduleSend();
  }, [progress, playing, link.liveSync, link.peers.length, scheduleSend]);

  // While playing, re-send the position now and then so the other browser can correct slow drift.
  useEffect(() => {
    if (!link.liveSync || link.peers.length === 0 || !isPlaying) return;
    const timer = setInterval(() => { void sendState(); }, HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [link.liveSync, link.peers.length, isPlaying, sendState]);

  return null;
}
