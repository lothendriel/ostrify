import { useCallback, useEffect, useRef, useState } from "react";
import { useNostr } from "@nostrify/react";
import { verifyEvent } from "nostr-tools";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import type { ListeningRoom } from "@/hooks/useListeningRooms";
import { decryptForRoom, isRoomReaction, ROOM_KIND, type RoomReactionEmoji } from "@/lib/listeningRoom";
import { appWriteRelays, ROOM_REACTION_KIND, sendLiveRoomEvent, subscribeLive } from "@/lib/roomLiveChannel";
import { useRoomMeshFor } from "@/contexts/roomMeshState";

/** A reaction on screen. It is removed once its animation has finished. */
export interface ShownReaction {
  id: string;
  emoji: RoomReactionEmoji;
  /** Horizontal position as a percentage of the bar, so reactions do not stack on one spot. */
  left: number;
}

/** Reactions older than this are ignored, so a replayed or delayed event does not flash on screen. */
const REACTION_MAX_AGE_S = 15;
/** Most reactions on screen at once. Extra ones are dropped rather than piling up. */
const MAX_SHOWN = 24;
/** Minimum pause between a member's own reactions, so the bar is not spammed. */
export const REACTION_COOLDOWN_MS = 800;
const SHOWN_FOR_MS = 3_500;

/**
 * Quick emoji reactions to the room's current track. Each one is encrypted with the room key and sent
 * as an ephemeral event on Ostrify's relays, so it is shown to members who have the room open and
 * is not stored. Only members can decrypt it, and only members' reactions are shown.
 */
export function useRoomReactions(room: ListeningRoom, currentTrackKey: string, enabled: boolean) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const [shown, setShown] = useState<ShownReaction[]>([]);
  const membersRef = useRef(new Set(room.details.members));
  membersRef.current = new Set(room.details.members);
  const trackRef = useRef(currentTrackKey);
  trackRef.current = currentTrackKey;
  const relayKey = appWriteRelays(config).join("|");
  const address = `${ROOM_KIND}:${room.host}:${room.id}`;
  const lastSent = useRef(0);
  const ownPubkey = user?.pubkey ?? "";
  const canSend = enabled && !room.closed && !!user?.signer.nip44 && room.details.members.includes(ownPubkey);
  // Timers for reactions on screen, cleared on unmount or when the room changes.
  const timers = useRef(new Set<number>());
  const mesh = useRoomMeshFor(room.id);
  const meshActive = mesh?.active ?? false;
  const meshLive = mesh?.liveActive ?? false;
  const meshTransport = meshActive || meshLive;
  const meshRef = useRef(mesh);
  meshRef.current = mesh;

  const showReaction = useCallback((id: string, emoji: RoomReactionEmoji) => {
    setShown(current => [...current, { id, emoji, left: 10 + Math.random() * 80 }].slice(-MAX_SHOWN));
    const timer = window.setTimeout(() => {
      timers.current.delete(timer);
      setShown(current => current.filter(item => item.id !== id));
    }, SHOWN_FOR_MS);
    timers.current.add(timer);
  }, []);

  useEffect(() => {
    setShown([]);
    if (!enabled || !room.key) return;
    const activeTimers = timers.current;
    const controller = new AbortController();
    subscribeLive({
      nostr,
      relays: relayKey ? relayKey.split("|") : [],
      signal: controller.signal,
      filters: since => [{ kinds: [ROOM_REACTION_KIND], "#a": [address], since }],
      onEvent: event => {
        // Your own reaction is already on screen, so the relay's copy is skipped.
        if (event.pubkey === ownPubkey || !membersRef.current.has(event.pubkey) || !verifyEvent(event)) return;
        const payload = decryptForRoom<{ emoji?: unknown; trackKey?: unknown; at?: unknown }>(room.key, event.content);
        if (!payload || !isRoomReaction(payload.emoji)) return;
        // Only reactions to the track now playing are shown; others are for a track the room has moved past.
        if (payload.trackKey !== trackRef.current) return;
        if (typeof payload.at !== "number" || Math.abs(Date.now() / 1000 - payload.at) > REACTION_MAX_AGE_S) return;
        showReaction(event.id, payload.emoji);
      },
    });
    return () => {
      controller.abort();
      for (const timer of activeTimers) window.clearTimeout(timer);
      activeTimers.clear();
    };
  }, [enabled, room.id, room.host, room.key, nostr, relayKey, address, ownPubkey, showReaction]);

  // Reactions that arrive over the mesh or encrypted Worker live channel.
  useEffect(() => {
    const current = meshRef.current;
    if (!enabled || !meshTransport || !current) return;
    return current.onMessage((from, msg) => {
      if (msg.t !== "reaction" || msg.pubkey !== from) return;
      if (from === ownPubkey || !membersRef.current.has(from)) return;
      if (msg.trackKey !== trackRef.current) return;
      if (Math.abs(Date.now() / 1000 - msg.at) > REACTION_MAX_AGE_S) return;
      showReaction(`mesh-${from}-${msg.at}-${Math.random().toString(36).slice(2, 8)}`, msg.emoji);
    });
  }, [enabled, meshTransport, ownPubkey, showReaction]);

  const send = useCallback((emoji: RoomReactionEmoji) => {
    if (!canSend || !user) return false;
    const now = Date.now();
    if (now - lastSent.current < REACTION_COOLDOWN_MS) return false;
    lastSent.current = now;
    const trackKey = trackRef.current;
    // Show your own reaction at once; the relay copy is skipped by the subscriber above.
    showReaction(`local-${now}-${Math.random().toString(36).slice(2, 8)}`, emoji);
    // Prefer the encrypted Worker live channel; also broadcast over the mesh when direct peers are
    // connected, and fall back to the signed Nostr event only when neither live channel took it.
    const current = meshRef.current;
    const message = { t: "reaction" as const, pubkey: user.pubkey, emoji, trackKey, at: Math.floor(now / 1000) };
    const viaWorker = current?.sendLive(message) ?? false;
    if (current?.active) current.broadcast(message);
    if (!viaWorker) {
      void sendLiveRoomEvent({
        nostr,
        relays: appWriteRelays(config),
        signEvent: template => user.signer.signEvent(template),
        roomKey: room.key,
        host: room.host,
        roomId: room.id,
        kind: ROOM_REACTION_KIND,
        payload: { emoji, trackKey, at: Math.floor(now / 1000) },
        alt: "Ostrify Party Room reaction",
      }).catch(() => { /* A missed reaction is not worth retrying. */ });
    }
    return true;
  }, [canSend, user, nostr, config, room.key, room.host, room.id]);

  return { shown, send, canSend };
}
