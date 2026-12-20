import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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

/** How often connected peers re-measure the clock offset. */
const CLOCK_PING_INTERVAL_MS = 30_000;

export interface RoomMeshState {
  /** Id of the room this mesh serves, or null when idle. */
  roomId: string | null;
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
  /** Register a handler for peers connecting or disconnecting. Returns an unsubscribe function. */
  onPeer: (handler: (peer: string, connected: boolean) => void) => () => void;
}

/** The shared, never-changing idle value, so hooks that get no mesh keep a stable reference. */
export const IDLE_ROOM_MESH: RoomMeshState = {
  roomId: null,
  mesh: undefined,
  peers: new Set(),
  active: false,
  broadcast: () => {},
  send: () => {},
  onMessage: () => () => {},
  onPeer: () => () => {},
};

/**
 * WebRTC mesh for a party room's live state.
 *
 * Establishes direct peer connections between all room members using Nostr ephemeral events
 * for SDP/ICE signaling. Once connected, live state (playback, presence, reactions, queue, chat)
 * travels over RTCDataChannel with zero signer cost.
 *
 * The mesh is best-effort: if WebRTC fails or a member can't connect, the room falls back
 * to the existing Nostr ephemeral kinds. Callers should check `active` before using the mesh.
 */
export function useRoomMesh(room: ListeningRoom | undefined, enabled: boolean): RoomMeshState {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  // The room id is stored with the mesh instance, so the pair is always set together.
  const [meshEntry, setMeshEntry] = useState<{ roomId: string; mesh: RoomMesh } | undefined>(undefined);
  const mesh = meshEntry?.mesh;
  const [peers, setPeers] = useState<Set<string>>(new Set());
  const meshRef = useRef<RoomMesh | undefined>(undefined);
  const signalQueue = useRef<Map<string, RtcSignal[]>>(new Map());
  const relayKey = appWriteRelays(config).join("|");
    const membersKey = room?.details.members.join(",") ?? "";
  const members = useMemo(() => (membersKey ? membersKey.split(",") : []), [membersKey]);
  const selfPubkey = user?.pubkey ?? "";
  const roomKey = room?.key ?? "";
  const roomHost = room?.host ?? "";
  const roomId = room?.id ?? "";
  // Keep the latest room object out of effect dependencies: the parent re-creates it on every
  // poll, and the mesh must survive queue and title updates without renegotiating.
  const roomRef = useRef(room);
  useEffect(() => {
    roomRef.current = room;
  }, [room]);

  // Every component listening for mesh traffic. Each gets every message; unsubscribing removes only its own.
  const listenersRef = useRef(new Set<(from: string, msg: RoomMeshMessage) => void>());
  const peerListenersRef = useRef(new Set<(pubkey: string, connected: boolean) => void>());
  const onMessageRef = useRef<((from: string, msg: RoomMeshMessage) => void) | undefined>(undefined);

  useEffect(() => {
    onMessageRef.current = (from, msg) => {
      for (const listener of listenersRef.current) listener(from, msg);
    };
  }, []);

  const sendSignal = useCallback(async (peer: string, sig: RtcSignal) => {
    const current = roomRef.current;
    if (!user?.signer.nip44 || !current) return;
    try {
      await sendLiveRoomEvent({
        nostr,
        relays: appWriteRelays(config),
        signEvent: template => user.signer.signEvent(template),
        roomKey: current.key,
        host: current.host,
        roomId: current.id,
        kind: ROOM_SIGNAL_KIND,
        payload: { from: selfPubkey, sig },
        alt: "Ostrify Party Room signal",
      });
    } catch {
      // Signaling is best-effort; the next offer/answer will retry.
    }
  }, [user, nostr, config, selfPubkey]);

  // Set up the mesh and signaling subscription.
  useEffect(() => {
    const current = roomRef.current;
    if (!enabled || !current || !user?.signer.nip44 || !current.key || members.length < 2) {
      setMeshEntry(undefined);
      meshRef.current = undefined;
      return;
    }
    const roomAddress = `${ROOM_KIND}:${current.host}:${current.id}`;

    const m = new RoomMesh(
      {
        onMessage: (from, msg) => onMessageRef.current?.(from, msg),
        onPeer: (pk, connected) => {
          for (const listener of peerListenersRef.current) listener(pk, connected);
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
    setMeshEntry({ roomId: current.id, mesh: m });

    // Subscribe to signaling events from other members.
    const controller = new AbortController();
    const memberSet = new Set(members);

    subscribeLive({
      nostr,
      relays: relayKey ? relayKey.split("|") : [],
      signal: controller.signal,
      filters: since => [{ kinds: [ROOM_SIGNAL_KIND], "#a": [roomAddress], since }],
      onEvent: (event: NostrEvent) => {
        if (!memberSet.has(event.pubkey) || event.pubkey === selfPubkey || !verifyEvent(event)) return;
        const payload = parseRoomSignal(decryptForRoom<unknown>(current.key, event.content));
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
      setMeshEntry(undefined);
      setPeers(new Set());
    };
  }, [enabled, user?.pubkey, user?.signer.nip44, roomId, roomHost, roomKey, members, selfPubkey, nostr, relayKey, sendSignal]);

  // Re-measure clock offsets periodically so long sessions stay aligned.
  useEffect(() => {
    if (!mesh || peers.size === 0) return;
    const timer = setInterval(() => mesh.pingAll(), CLOCK_PING_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [mesh, peers.size]);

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

  const onPeer = useCallback((handler: (peer: string, connected: boolean) => void) => {
    peerListenersRef.current.add(handler);
    return () => { peerListenersRef.current.delete(handler); };
  }, []);

  // The mesh's own room id, never the current prop, so a room switch cannot mix old connections with a new id.
  const state = useMemo<RoomMeshState | undefined>(() => (meshEntry ? {
    roomId: meshEntry.roomId,
    mesh: meshEntry.mesh,
    peers,
    active: peers.size > 0,
    broadcast,
    send,
    onMessage,
    onPeer,
  } : undefined), [meshEntry, peers, broadcast, send, onMessage, onPeer]);

  // Return the shared idle value while unconnected so consumers don't re-run effects every render.
  return state ?? IDLE_ROOM_MESH;
}
