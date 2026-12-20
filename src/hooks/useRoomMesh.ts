import { useCallback, useEffect, useRef, useState } from "react";
import { useNostr } from "@nostrify/react";
import type { NostrEvent } from "@nostrify/nostrify";
import { verifyEvent } from "nostr-tools";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import type { ListeningRoom } from "@/hooks/useListeningRooms";
import { decryptForRoom, ROOM_KIND } from "@/lib/listeningRoom";
import { appWriteRelays, ROOM_SIGNAL_KIND, sendLiveRoomEvent, subscribeLive } from "@/lib/roomLiveChannel";
import { RoomMesh, parseRoomSignal, type RoomMeshMessage, type RtcSignal } from "@/lib/roomRtc";

/** How long to wait for ICE candidates before giving up on a peer. */
const _SIGNAL_TIMEOUT_MS = 15_000;

export interface RoomMeshState {
  /** The mesh instance, or undefined while connecting. */
  mesh: RoomMesh | undefined;
  /** Pubkeys of peers with an open DataChannel. */
  peers: Set<string>;
  /** Whether the mesh is active (at least one peer connected). */
  active: boolean;
  /** Send a message to all connected peers. */
  broadcast: (msg: RoomMeshMessage) => void;
  /** Send a message to a specific peer. */
  send: (peer: string, msg: RoomMeshMessage) => void;
  /** Register a handler for incoming mesh messages. Returns an unsubscribe function. */
  onMessage: (handler: (from: string, msg: RoomMeshMessage) => void) => () => void;
}

/**
 * WebRTC mesh for a party room's live state.
 *
 * Establishes direct peer connections between all room members using Nostr ephemeral events
 * for SDP/ICE signaling. Once connected, live state (playback, presence, reactions, queue)
 * travels over RTCDataChannel with zero signer cost.
 *
 * The mesh is best-effort: if WebRTC fails or a member can't connect, the room falls back
 * to the existing Nostr ephemeral kinds. Callers should check `active` before using the mesh.
 */
export function useRoomMesh(room: ListeningRoom, enabled: boolean): RoomMeshState {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const [mesh, setMesh] = useState<RoomMesh | undefined>(undefined);
  const [peers, setPeers] = useState<Set<string>>(new Set());
  const meshRef = useRef<RoomMesh | undefined>(undefined);
  const signalQueue = useRef<Map<string, RtcSignal[]>>(new Map());
  const relayKey = appWriteRelays(config).join("|");
  const address = `${ROOM_KIND}:${room.host}:${room.id}`;
  const members = room.details.members;
  const selfPubkey = user?.pubkey ?? "";

  // Message handler ref so the mesh can call back without re-creating on every render.
  // Every component listening for mesh traffic. Each gets every message; unsubscribing removes only its own.
  const listenersRef = useRef(new Set<(from: string, msg: RoomMeshMessage) => void>());
  const onMessageRef = useRef<((from: string, msg: RoomMeshMessage) => void) | undefined>(undefined);
  onMessageRef.current = (from, msg) => {
    for (const listener of listenersRef.current) listener(from, msg);
  };
  const onPeerRef = useRef<((pubkey: string, connected: boolean) => void) | undefined>(undefined);

  const sendSignal = useCallback(async (peer: string, sig: RtcSignal) => {
    if (!user?.signer.nip44) return;
    try {
      await sendLiveRoomEvent({
        nostr,
        relays: appWriteRelays(config),
        signEvent: template => user.signer.signEvent(template),
        roomKey: room.key,
        host: room.host,
        roomId: room.id,
        kind: ROOM_SIGNAL_KIND,
        payload: { from: selfPubkey, sig },
        alt: "Ostrify Party Room signal",
      });
    } catch {
      // Signaling is best-effort; the next offer/answer will retry.
    }
  }, [user, nostr, config, room.key, room.host, room.id, selfPubkey]);

  // Set up the mesh and signaling subscription.
  useEffect(() => {
    if (!enabled || !user?.signer.nip44 || !room.key || members.length < 2) {
      setMesh(undefined);
      meshRef.current = undefined;
      return;
    }

    const m = new RoomMesh(
      {
        onMessage: (from, msg) => onMessageRef.current?.(from, msg),
        onPeer: (pk, connected) => {
          onPeerRef.current?.(pk, connected);
          setPeers(prev => {
            const next = new Set(prev);
            if (connected) next.add(pk); else next.delete(pk);
            return next;
          });
        },
      },
      selfPubkey,
    );
    m.onSignal = sendSignal;
    meshRef.current = m;
    setMesh(m);

    // Subscribe to signaling events from other members.
    const controller = new AbortController();
    const memberSet = new Set(members);

    subscribeLive({
      nostr,
      relays: relayKey ? relayKey.split("|") : [],
      signal: controller.signal,
      filters: since => [{ kinds: [ROOM_SIGNAL_KIND], "#a": [address], since }],
      onEvent: (event: NostrEvent) => {
        if (!memberSet.has(event.pubkey) || event.pubkey === selfPubkey || !verifyEvent(event)) return;
        const payload = parseRoomSignal(decryptForRoom<unknown>(room.key, event.content));
        if (!payload || payload.from !== event.pubkey) return;
        // Queue signals that arrive before the mesh is ready, or process immediately.
        if (!meshRef.current) {
          const queue = signalQueue.current.get(payload.from) ?? [];
          queue.push(payload.sig);
          signalQueue.current.set(payload.from, queue);
          return;
        }
        void meshRef.current.handleSignal(payload.from, payload.sig);
      },
    });

    // Connect to all other members. The polite peer (lower pubkey) waits for offers;
    // the impolite peer initiates. This prevents glare.
    const otherMembers = members.filter(pk => pk !== selfPubkey);
    for (const peer of otherMembers) {
      if (selfPubkey > peer) {
        // We're the impolite peer: we offer first.
        void m.connect(peer);
      }
      // If we're polite, we wait for the other peer's offer.
    }

    return () => {
      controller.abort();
      m.close();
      meshRef.current = undefined;
      setMesh(undefined);
      setPeers(new Set());
    };
  }, [enabled, user?.pubkey, user?.signer.nip44, room.id, room.host, room.key, members.join(","), selfPubkey, nostr, relayKey, address, sendSignal]);

  const broadcast = useCallback((msg: RoomMeshMessage) => {
    meshRef.current?.broadcast(msg);
  }, []);

  const send = useCallback((peer: string, msg: RoomMeshMessage) => {
    meshRef.current?.send(peer, msg);
  }, []);

  const onMessage = useCallback((handler: (from: string, msg: RoomMeshMessage) => void) => {
    listenersRef.current.add(handler);
    return () => { listenersRef.current.delete(handler); };
  }, []);

  return {
    mesh,
    peers,
    active: peers.size > 0,
    broadcast,
    send,
    onMessage,
  };
}
