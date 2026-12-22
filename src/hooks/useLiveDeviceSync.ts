import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDeviceLinkContext } from "@/contexts/deviceLinkContext";
import type { PlayerState } from "@/contexts/PlayerContext";
import { usePlayer } from "@/hooks/usePlayer";
import {
  decodeLiveState,
  encodeLiveStateForChannel,
  expectedLivePosition,
  liveStateFromPlayer,
  liveStateKey,
  readStoredActiveDevice,
} from "@/lib/deviceLive";
import type { LiveDeviceState } from "@/lib/deviceLive";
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
/** If playback does not start after taking over, show the blocked-autoplay notice after this long. */
export const AUTOPLAY_NOTICE_FALLBACK_MS = 2_000;

/** A remote state that was applied here, and what the local player should look like while it settles. */
interface PendingApply {
  until: number;
  key: string;
  queue: unknown[];
  index: number;
  shuffle: boolean;
  repeat: string;
}

/** The latest live state received from another browser, kept so a takeover can resume at the right spot. */
interface RemoteSnapshot {
  state: LiveDeviceState;
  receivedAt: number;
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
 * Only the active device plays audio; the others apply the same state paused and follow along.
 * Renders nothing; mount it once inside DeviceLinkHost and PlayerProvider.
 *
 * Echo rule: a remote state is applied, and that application is never sent back on its own. Followers
 * never send live states at all; the only message a follower sends is a claim when the user takes
 * playback back. Local sends are based only on user-originated changes in the player's signature.
 */
export function LiveDeviceSync(): null {
  const player = usePlayer();
  const link = useDeviceLinkContext();
  const deviceId = useMemo(() => readDeviceId(), []);
  const owner = link.owner;

  const playerRef = useRef(player);
  useEffect(() => { playerRef.current = player; });
  const linkRef = useRef(link);
  useEffect(() => { linkRef.current = link; });
  const liveSyncRef = useRef(link.liveSync);
  useEffect(() => { liveSyncRef.current = link.liveSync; }, [link.liveSync]);

  const [activeId, setActiveId] = useState(() => readStoredActiveDevice(owner) ?? link.activeDeviceId ?? deviceId);
  const activeIdRef = useRef(activeId);
  useEffect(() => { activeIdRef.current = activeId; }, [activeId]);
  /** False until an active device has been stored for this account (fresh browser join case). */
  const hasStoredActiveRef = useRef(readStoredActiveDevice(owner) !== null);

  /** Signature of the last state this browser sent or applied. Local changes that match it are not sent. */
  const lastSentKeyRef = useRef<string | null>(null);
  const sendTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastProgressRef = useRef<{ progress: number; at: number; playing: boolean } | null>(null);
  /** Player fields (without the active device) as last observed by the signature effect. */
  const lastObservedPlayerKeyRef = useRef<string | null>(null);
  /** Last progress value observed by the seek effect, to ignore stale renders after a programmatic apply. */
  const lastObservedProgressRef = useRef(player.progress);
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
  /** The last remote state received, for resuming at the predicted position after a takeover. */
  const lastRemoteRef = useRef<RemoteSnapshot | null>(null);
  /** True after taking over with a desired playing state, until playback starts or is reported blocked. */
  const awaitingClaimPlaybackRef = useRef(false);
  const autoplayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const setActive = useCallback((id: string) => {
    activeIdRef.current = id;
    hasStoredActiveRef.current = true;
    setActiveId(id);
    linkRef.current.setActiveDeviceId?.(id);
  }, []);

  const setAutoplayBlocked = useCallback((blocked: boolean) => {
    linkRef.current.setAutoplayBlocked?.(blocked);
  }, []);

  const clearAutoplayTimer = useCallback(() => {
    if (autoplayTimerRef.current !== null) {
      clearTimeout(autoplayTimerRef.current);
      autoplayTimerRef.current = null;
    }
  }, []);

  const clearAwaitingAutoplay = useCallback(() => {
    awaitingClaimPlaybackRef.current = false;
    clearAutoplayTimer();
  }, [clearAutoplayTimer]);

  const beginAwaitingAutoplay = useCallback(() => {
    clearAutoplayTimer();
    awaitingClaimPlaybackRef.current = true;
    autoplayTimerRef.current = setTimeout(() => {
      autoplayTimerRef.current = null;
      if (!awaitingClaimPlaybackRef.current) return;
      if (playerRef.current.isPlaying) return;
      awaitingClaimPlaybackRef.current = false;
      setAutoplayBlocked(true);
    }, AUTOPLAY_NOTICE_FALLBACK_MS);
  }, [clearAutoplayTimer, setAutoplayBlocked]);

  /** Encode and send one exact live state. Skips the send if the active device changed while encoding. */
  const sendLiveState = useCallback(async (state: LiveDeviceState, target?: string): Promise<boolean> => {
    const current = linkRef.current;
    const text = await encodeLiveStateForChannel(state);
    if (text === null) return false;
    if (activeIdRef.current !== state.active || !liveSyncRef.current) return false;
    const msg: DeviceChannelMessage = { t: "live", body: text };
    return target ? current.sendTo(target, msg) : (await current.send(msg)) > 0;
  }, []);

  const sendState = useCallback(async (target?: string): Promise<boolean> => {
    const state = liveStateFromPlayer(playerRef.current, Date.now(), activeIdRef.current);
    const key = liveStateKey(state);
    const sent = await sendLiveState(state, target);
    if (sent) lastSentKeyRef.current = key;
    return sent;
  }, [sendLiveState]);

  const scheduleSend = useCallback(() => {
    if (sendTimerRef.current !== null) clearTimeout(sendTimerRef.current);
    sendTimerRef.current = setTimeout(() => {
      sendTimerRef.current = null;
      if (!liveSyncRef.current) return;
      // Followers never send live states. A follower's local action takes playback back instead.
      if (activeIdRef.current !== deviceId) return;
      void sendState();
    }, SEND_DEBOUNCE_MS);
  }, [deviceId, sendState]);

  const sendClaim = useCallback((active: string, playing?: boolean) => {
    void linkRef.current.send({
      t: "claim",
      active,
      ...(playing !== undefined ? { playing } : {}),
    });
  }, []);

  /** Take playback back to this browser: become active, claim it, and resume here. */
  const takeBack = useCallback((fromTransport: boolean) => {
    if (activeIdRef.current === deviceId) return;
    const now = Date.now();
    clearAwaitingAutoplay();
    setAutoplayBlocked(false);
    setActive(deviceId);
    pendingApplyRef.current = null;
    sendClaim(deviceId);
    const p = playerRef.current;
    if (fromTransport) {
      const current = liveStateFromPlayer(p, now);
      p.applyLiveState({
        queue: current.queue,
        index: current.index,
        position: current.position,
        playing: true,
        shuffle: current.shuffle,
        repeat: current.repeat,
      });
    } else {
      const last = lastRemoteRef.current;
      if (last) {
        const position = expectedLivePosition(last.state, last.receivedAt, now);
        p.applyLiveState({
          queue: last.state.queue,
          index: last.state.index,
          position,
          playing: last.state.playing,
          shuffle: last.state.shuffle,
          repeat: last.state.repeat,
        });
        lastProgressRef.current = { progress: position, at: now, playing: last.state.playing };
        if (last.state.playing) beginAwaitingAutoplay();
      }
    }
    if (sendTimerRef.current !== null) {
      clearTimeout(sendTimerRef.current);
      sendTimerRef.current = null;
    }
  }, [deviceId, setActive, sendClaim, clearAwaitingAutoplay, beginAwaitingAutoplay, setAutoplayBlocked]);

  /** Hand playback to another connected device, carrying the current play/stop state with it. */
  const handoffTo = useCallback((target: string) => {
    if (target === deviceId) {
      takeBack(false);
      return;
    }
    const now = Date.now();
    clearAwaitingAutoplay();
    setAutoplayBlocked(false);
    setActive(target);
    const p = playerRef.current;
    const current = liveStateFromPlayer(p, now);
    const handoffState: LiveDeviceState = { ...current, active: target };
    const applied = p.applyLiveState({
      queue: current.queue,
      index: current.index,
      position: current.position,
      playing: false,
      shuffle: current.shuffle,
      repeat: current.repeat,
    });
    if (applied !== false) {
      const baseline = liveStateKey({ ...current, playing: false, active: target });
      lastSentKeyRef.current = baseline;
      pendingApplyRef.current = {
        until: now + APPLY_SETTLE_MS,
        key: baseline,
        queue: current.queue,
        index: current.index,
        shuffle: current.shuffle,
        repeat: current.repeat,
      };
      lastProgressRef.current = { progress: current.position, at: now, playing: false };
    }
    if (sendTimerRef.current !== null) {
      clearTimeout(sendTimerRef.current);
      sendTimerRef.current = null;
    }
    // Send the latest state to the target before the claim so the target applies the exact queue,
    // position and playing/stopped state, even if its last copy was older or missing.
    void (async () => {
      await sendLiveState(handoffState, target);
      if (!liveSyncRef.current || activeIdRef.current !== target) return;
      sendClaim(target, current.playing);
    })();
  }, [deviceId, takeBack, setActive, sendClaim, sendLiveState, clearAwaitingAutoplay, setAutoplayBlocked]);

  const selectDevice = useCallback((target: string) => {
    if (target === deviceId) takeBack(false);
    else handoffTo(target);
  }, [deviceId, takeBack, handoffTo]);

  useEffect(() => {
    const register = link.registerSelectDevice;
    if (!register || !link.canLink) return;
    return register(selectDevice);
  }, [link.registerSelectDevice, link.canLink, selectDevice]);

  /** Handle a claim from another device: it says who should be playing now. */
  const handleClaim = useCallback((active: string, playing?: boolean) => {
    if (!liveSyncRef.current) return;
    const now = Date.now();
    setActive(active);
    clearAwaitingAutoplay();
    setAutoplayBlocked(false);
    const p = playerRef.current;
    if (active === deviceId) {
      const last = lastRemoteRef.current;
      if (last) {
        const position = expectedLivePosition(last.state, last.receivedAt, now);
        const desired = playing ?? last.state.playing;
        const applied = p.applyLiveState({
          queue: last.state.queue,
          index: last.state.index,
          position,
          playing: desired,
          shuffle: last.state.shuffle,
          repeat: last.state.repeat,
        });
        if (applied === false) return;
        const baseline = liveStateKey({ ...last.state, playing: false, active: deviceId });
        lastSentKeyRef.current = baseline;
        pendingApplyRef.current = {
          until: now + APPLY_SETTLE_MS,
          key: baseline,
          queue: last.state.queue,
          index: last.state.index,
          shuffle: last.state.shuffle,
          repeat: last.state.repeat,
        };
        lastProgressRef.current = { progress: position, at: now, playing: false };
        if (sendTimerRef.current !== null) {
          clearTimeout(sendTimerRef.current);
          sendTimerRef.current = null;
        }
        if (desired) beginAwaitingAutoplay();
        else scheduleSend();
      } else {
        pendingApplyRef.current = null;
        lastSentKeyRef.current = liveStateKey({ ...liveStateFromPlayer(p, now), playing: false, active: deviceId });
        scheduleSend();
      }
      return;
    }
    // Another device became active: pause here and follow.
    const current = liveStateFromPlayer(p, now);
    const applied = p.applyLiveState({
      queue: current.queue,
      index: current.index,
      position: current.position,
      playing: false,
      shuffle: current.shuffle,
      repeat: current.repeat,
    });
    if (applied === false) return;
    const baseline = liveStateKey({ ...current, playing: false, active });
    lastSentKeyRef.current = baseline;
    pendingApplyRef.current = {
      until: now + APPLY_SETTLE_MS,
      key: baseline,
      queue: current.queue,
      index: current.index,
      shuffle: current.shuffle,
      repeat: current.repeat,
    };
    lastProgressRef.current = { progress: current.position, at: now, playing: false };
    if (sendTimerRef.current !== null) {
      clearTimeout(sendTimerRef.current);
      sendTimerRef.current = null;
    }
  }, [deviceId, setActive, clearAwaitingAutoplay, beginAwaitingAutoplay, scheduleSend, setAutoplayBlocked]);

  useEffect(() => () => {
    if (sendTimerRef.current !== null) clearTimeout(sendTimerRef.current);
    if (autoplayTimerRef.current !== null) clearTimeout(autoplayTimerRef.current);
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

  // Receive live state from other browsers, answer a live-ask with our state, and follow claims.
  const { subscribe, sendTo } = link;
  useEffect(() => {
    if (!link.liveSync) return;
    const applyRemote = async (from: string, body: string, receivedAt: number, seq: number) => {
      const remote = await decodeLiveState(body);
      if (!remote || !liveSyncRef.current) return;
      // A newer message from the same peer was queued after this one: that one is the current state.
      if (seq !== peerSeqRef.current.get(from)) return;
      const now = Date.now();
      // A fresh browser with no stored active device that is not playing adopts the sender's active
      // device on its first state, so it does not start playing over an active one.
      if (remote.active && !hasStoredActiveRef.current && !playerRef.current.isPlaying) {
        setActive(remote.active);
      }
      // Legacy states (no active) keep the old mirror behaviour. Otherwise only the active device plays.
      const follower = remote.active !== undefined && activeIdRef.current !== deviceId;
      const play = follower ? false : remote.playing;
      // Anchor the position at arrival: no clock comparison between the two devices is needed.
      const position = expectedLivePosition(remote, receivedAt, now);
      const applied = playerRef.current.applyLiveState({
        queue: remote.queue,
        index: remote.index,
        position,
        playing: play,
        shuffle: remote.shuffle,
        repeat: remote.repeat,
      });
      // Ignored (for example a party-room video is playing here): nothing was applied, so do not mark the
      // state as applied and do not open the settle window. Local changes keep their normal behaviour.
      if (applied === false) return;
      lastRemoteRef.current = { state: remote, receivedAt };
      const baseline = liveStateKey({ ...remote, playing: play, active: activeIdRef.current });
      lastSentKeyRef.current = baseline;
      pendingApplyRef.current = {
        until: now + APPLY_SETTLE_MS,
        key: baseline,
        queue: remote.queue,
        index: remote.index,
        shuffle: remote.shuffle,
        repeat: remote.repeat,
      };
      lastProgressRef.current = { progress: position, at: now, playing: play };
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
      if (msg.t === "claim") {
        const active = msg.active;
        const playing = msg.playing;
        // A handoff sends its state right before the claim; keep the claim behind that state so the
        // new active device applies the latest state before deciding whether to play or stay paused.
        const previous = peerChainsRef.current.get(from) ?? Promise.resolve();
        const next = previous.then(() => {
          if (liveSyncRef.current) handleClaim(active, playing);
        });
        peerChainsRef.current.set(from, next.catch(() => undefined));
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
  }, [link.liveSync, subscribe, sendState, handleClaim, setActive, deviceId]);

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
    // The active peer dropped while we were following it: fall back to this device but stay paused.
    const activeIdNow = activeIdRef.current;
    if (activeIdNow !== deviceId && !link.peers.includes(activeIdNow)) {
      setActive(deviceId);
      const p = playerRef.current;
      const current = liveStateFromPlayer(p, Date.now());
      if (p.isPlaying) {
        p.applyLiveState({
          queue: current.queue,
          index: current.index,
          position: current.position,
          playing: false,
          shuffle: current.shuffle,
          repeat: current.repeat,
        });
      }
      lastSentKeyRef.current = liveStateKey({ ...current, playing: false, active: deviceId });
    }
  }, [link.peers, link.liveSync, sendTo, deviceId, sendState, setActive]);

  // When a takeover starts playback, tell the other devices where playback is now.
  const { isPlaying: playerPlaying, playbackError } = player;
  useEffect(() => {
    if (!awaitingClaimPlaybackRef.current) {
      if (playerPlaying && linkRef.current.autoplayBlocked) setAutoplayBlocked(false);
      return;
    }
    if (playerPlaying) {
      awaitingClaimPlaybackRef.current = false;
      clearAutoplayTimer();
      if (sendTimerRef.current !== null) {
        clearTimeout(sendTimerRef.current);
        sendTimerRef.current = null;
      }
      setAutoplayBlocked(false);
      void sendState();
    } else if (playbackError) {
      awaitingClaimPlaybackRef.current = false;
      clearAutoplayTimer();
      setAutoplayBlocked(true);
    }
  }, [playerPlaying, playbackError, sendState, setAutoplayBlocked, clearAutoplayTimer]);

  // Send when anything other than the position changes: queue, track, play/pause, shuffle, repeat.
  // Memoized so the queue is not re-keyed on every progress tick.
  const { queue, index, isPlaying, shuffle, repeat } = player;
  const playerKey = useMemo(
    () => liveStateKey({ queue, index: Math.max(0, index), playing: isPlaying, shuffle, repeat }),
    [queue, index, isPlaying, shuffle, repeat],
  );
  const signature = useMemo(
    () => liveStateKey({ queue, index: Math.max(0, index), playing: isPlaying, shuffle, repeat, active: activeId }),
    [queue, index, isPlaying, shuffle, repeat, activeId],
  );
  useEffect(() => {
    const playerChanged = playerKey !== lastObservedPlayerKeyRef.current;
    lastObservedPlayerKeyRef.current = playerKey;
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
    const isFollower = activeIdRef.current !== deviceId;
    if (isFollower) {
      // Followers never send live states. A change to the player itself is a local transport action,
      // which takes playback back. Active-only changes are programmatic and are ignored here.
      if (!playerChanged) return;
      const pending = pendingApplyRef.current;
      if (pending && Date.now() < pending.until && isSettlingNoise(pending, playerRef.current) && !isPlaying) {
        lastSentKeyRef.current = signature;
        return;
      }
      takeBack(true);
      return;
    }
    const pending = pendingApplyRef.current;
    if (pending && Date.now() < pending.until && isSettlingNoise(pending, playerRef.current)) {
      // Only play/pause (or position) differs from the applied state: slow load, blocked autoplay.
      // This is the apply settling, not a user action, so do not send it back.
      lastSentKeyRef.current = signature;
      return;
    }
    // Anything else (queue, track, shuffle, repeat, or any change after the window) is a real local action.
    pendingApplyRef.current = null;
    scheduleSend();
  }, [signature, playerKey, link.liveSync, link.peers.length, scheduleSend, takeBack, deviceId, isPlaying]);

  // Send on a seek: a progress jump that playback alone cannot explain.
  const { progress, isPlaying: playing } = player;
  useEffect(() => {
    const now = Date.now();
    const previous = lastProgressRef.current;
    const observedChanged = lastObservedProgressRef.current !== progress;
    lastObservedProgressRef.current = progress;
    if (!link.liveSync || link.peers.length === 0 || !previous) {
      lastProgressRef.current = { progress, at: now, playing };
      return;
    }
    const isFollower = activeIdRef.current !== deviceId;
    // While an apply is settling, the position is still moving toward the remote one. Not a seek.
    if (!isFollower && pendingApplyRef.current && now < pendingApplyRef.current.until) {
      lastProgressRef.current = { progress, at: now, playing };
      return;
    }
    const expected = previous.progress + (previous.playing ? (now - previous.at) / 1000 : 0);
    if (Math.abs(progress - expected) <= SEEK_THRESHOLD_S) {
      lastProgressRef.current = { progress, at: now, playing };
      return;
    }
    // A stale render before a programmatic apply reaches the player is not a seek.
    if (!observedChanged) return;
    lastProgressRef.current = { progress, at: now, playing };
    if (isFollower) {
      takeBack(true);
      return;
    }
    scheduleSend();
  }, [progress, playing, link.liveSync, link.peers.length, scheduleSend, takeBack, deviceId]);

  // While playing, re-send the position now and then so the other browser can correct slow drift.
  useEffect(() => {
    if (!link.liveSync || link.peers.length === 0 || !isPlaying) return;
    if (activeId !== deviceId) return;
    const timer = setInterval(() => {
      if (activeIdRef.current === deviceId) void sendState();
    }, HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [link.liveSync, link.peers.length, isPlaying, activeId, deviceId, sendState]);

  return null;
}
