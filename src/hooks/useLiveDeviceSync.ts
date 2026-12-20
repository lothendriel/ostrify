import { useCallback, useEffect, useMemo, useRef } from "react";
import { useDeviceLinkContext } from "@/contexts/deviceLinkContext";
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
/** Ignore local changes this long after applying a remote state, so the applied state is not echoed back. */
const APPLY_SUPPRESS_MS = 1_200;

/**
 * Live device sync: Spotify-Connect-style handoff over the persistent DeviceLink channel.
 *
 * While the user has live sync on, this browser keeps the link open, mirrors play, pause, seek, track
 * changes and queue edits to every connected browser of the account, and applies the same from them.
 * Renders nothing; mount it once inside DeviceLinkHost and PlayerProvider.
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

  const lastSentKeyRef = useRef<string | null>(null);
  const suppressUntilRef = useRef(0);
  const sendTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastProgressRef = useRef<{ progress: number; at: number; playing: boolean } | null>(null);
  const prevPeersRef = useRef<Set<string>>(new Set());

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
    const onMessage = (from: string, msg: DeviceChannelMessage) => {
      if (msg.t === "live-ask") {
        void sendState(from);
        return;
      }
      if (msg.t !== "live") return;
      const receivedAt = Date.now();
      void (async () => {
        const remote = await decodeLiveState(msg.body);
        if (!remote || !liveSyncRef.current) return;
        const now = Date.now();
        // Anchor the position at arrival: no clock comparison between the two devices is needed.
        const position = expectedLivePosition(remote, receivedAt, now);
        suppressUntilRef.current = now + APPLY_SUPPRESS_MS;
        lastSentKeyRef.current = liveStateKey(remote);
        lastProgressRef.current = { progress: position, at: now, playing: remote.playing };
        playerRef.current.applyLiveState({
          queue: remote.queue,
          index: remote.index,
          position,
          playing: remote.playing,
          shuffle: remote.shuffle,
          repeat: remote.repeat,
        });
      })();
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
  const signature = liveStateKey({
    queue: player.queue,
    index: Math.max(0, player.index),
    playing: player.isPlaying,
    shuffle: player.shuffle,
    repeat: player.repeat,
  });
  useEffect(() => {
    if (!link.liveSync || link.peers.length === 0) return;
    if (signature === lastSentKeyRef.current) return;
    // The first state after mount is sent by the peer-join exchange, not here.
    if (lastSentKeyRef.current === null) {
      lastSentKeyRef.current = signature;
      return;
    }
    const now = Date.now();
    if (now < suppressUntilRef.current) {
      // A remote state is being applied. Re-check once the quiet window ends, in case the applied
      // state normalised to something slightly different and still needs to be shared.
      const timer = setTimeout(() => {
        if (liveSyncRef.current && signature !== lastSentKeyRef.current) scheduleSend();
      }, suppressUntilRef.current - now + 10);
      return () => clearTimeout(timer);
    }
    scheduleSend();
  }, [signature, link.liveSync, link.peers.length, scheduleSend]);

  // Send on a seek: a progress jump that playback alone cannot explain.
  useEffect(() => {
    const now = Date.now();
    const previous = lastProgressRef.current;
    lastProgressRef.current = { progress: player.progress, at: now, playing: player.isPlaying };
    if (!link.liveSync || link.peers.length === 0 || !previous) return;
    const expected = previous.progress + (previous.playing ? (now - previous.at) / 1000 : 0);
    if (Math.abs(player.progress - expected) <= SEEK_THRESHOLD_S) return;
    if (now < suppressUntilRef.current) return;
    scheduleSend();
  }, [player.progress, player.isPlaying, link.liveSync, link.peers.length, scheduleSend]);

  // While playing, re-send the position now and then so the other browser can correct slow drift.
  useEffect(() => {
    if (!link.liveSync || link.peers.length === 0 || !player.isPlaying) return;
    const timer = setInterval(() => { void sendState(); }, HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [link.liveSync, link.peers.length, player.isPlaying, sendState]);

  return null;
}
