import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNostr } from "@nostrify/react";
import type { NostrEvent } from "@nostrify/nostrify";
import { verifyEvent } from "nostr-tools";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import type { ListeningRoom } from "@/hooks/useListeningRooms";
import { decryptForRoom, encryptForRoom, ROOM_KIND } from "@/lib/listeningRoom";
import { PartySignalClient } from "@/lib/partySignalClient";
import { partySignalRoomId, type PartyLiveSlot } from "@/lib/partySignalProtocol";
import { useRemoteSigner } from "@/lib/remoteSigner";
import { appWriteRelays, ROOM_SIGNAL_KIND, sendLiveRoomEvent, subscribeLive } from "@/lib/roomLiveChannel";
import { updateRoomSync } from "@/lib/roomSyncStatus";
import { isRoomLiveMessage, RoomMesh, parseRoomSignal, type RoomMeshMessage, type RtcSignal } from "@/lib/roomRtc";

/** How long to wait for ICE candidates before giving up on a peer. */
const _SIGNAL_TIMEOUT_MS = 15_000;
/** If the Worker signaling room is not ready by then, start offers over Nostr as the fallback. */
const PARTY_SIGNAL_FALLBACK_MS = 1_500;
/**
 * Remote signers wait much longer for the Worker room to finish connecting before offering over
 * Nostr: each fallback offer is a signature approval, while the Worker signaling room costs none.
 * A Worker room that disconnects starts the fallback immediately instead.
 */
const PARTY_SIGNAL_REMOTE_FALLBACK_MS = 15_000;
/** Cap an HTTP state catch-up so a dead network cannot leave it hanging until the mesh unmounts. */
const PARTY_SIGNAL_STATE_TIMEOUT_MS = 8_000;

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
  /** True while the Worker live room is connected and ready. */
  liveActive: boolean;
  /** Send a live message over the encrypted Worker room when connected. */
  sendLive: (msg: RoomMeshMessage, slot?: PartyLiveSlot) => boolean;
  /** Send a message to all connected peers. */
  broadcast: (msg: RoomMeshMessage) => void;
  /** Send a message to a specific peer. */
  send: (peer: string, msg: RoomMeshMessage) => void;
  /** Register a handler for incoming mesh messages. Returns an unsubscribe function. */
  onMessage: (handler: (from: string, msg: RoomMeshMessage) => void) => () => void;
  /** Register a handler for peers connecting or disconnecting. Returns an unsubscribe function. */
  onPeer: (handler: (peer: string, connected: boolean) => void) => () => void;
  /** Register a handler for peers entering or leaving the Worker live room. */
  onLivePeer: (handler: (peer: string, connected: boolean) => void) => () => void;
}

/** The shared, never-changing idle value, so hooks that get no mesh keep a stable reference. */
export const IDLE_ROOM_MESH: RoomMeshState = {
  roomId: null,
  mesh: undefined,
  peers: new Set(),
  active: false,
  liveActive: false,
  sendLive: () => false,
  broadcast: () => {},
  send: () => {},
  onMessage: () => () => {},
  onPeer: () => () => {},
  onLivePeer: () => () => {},
};

/**
 * WebRTC mesh and encrypted Worker live channel for a party room's live state.
 *
 * Establishes direct peer connections using the Worker WebSocket signaling room (with Nostr
 * ephemeral events as fallback). Once connected, live state (playback, presence, reactions, queue,
 * chat) travels over RTCDataChannel and encrypted Worker live envelopes with zero signer cost for
 * ephemeral events when the Worker path is healthy.
 *
 * The mesh is best-effort: if WebRTC fails or a member can't connect, the room falls back to the
 * encrypted Worker channel and then the existing Nostr ephemeral kinds. Callers should check the
 * transport state before using the mesh.
 */
export function useRoomMesh(room: ListeningRoom | undefined, enabled: boolean): RoomMeshState {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const remoteSigner = useRemoteSigner();
  // The room id is stored with the mesh instance, so the pair is always set together.
  const [meshEntry, setMeshEntry] = useState<{ roomId: string; mesh: RoomMesh } | undefined>(undefined);
  const mesh = meshEntry?.mesh;
  const [peers, setPeers] = useState<Set<string>>(new Set());
  const [liveActive, setLiveActive] = useState(false);
  const meshRef = useRef<RoomMesh | undefined>(undefined);
  const partySignalRef = useRef<PartySignalClient | undefined>(undefined);
  const partySignalPeersRef = useRef<Set<string>>(new Set());
  const signalQueue = useRef<Map<string, RtcSignal[]>>(new Map());
  const recentMessagesRef = useRef<Map<string, number>>(new Map());
  const relayKey = appWriteRelays(config).join("|");
  const membersKey = room?.details.members.join(",") ?? "";
  const members = useMemo(() => (membersKey ? membersKey.split(",") : []), [membersKey]);
  const selfPubkey = user?.pubkey ?? "";
  const signer = user?.signer;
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
  const livePeerListenersRef = useRef(new Set<(pubkey: string, connected: boolean) => void>());
  const onMessageRef = useRef<((from: string, msg: RoomMeshMessage) => void) | undefined>(undefined);

  useEffect(() => {
    onMessageRef.current = (from, msg) => {
      for (const listener of listenersRef.current) listener(from, msg);
    };
  }, []);

  const deliverMessage = useCallback((from: string, msg: RoomMeshMessage) => {
    // The same live message can arrive through the mesh, Worker room and Nostr; deliver once.
    let signature: string;
    try {
      signature = `${from}\u0000${msg.t}\u0000${JSON.stringify(msg)}`;
    } catch {
      return;
    }
    const now = Date.now();
    const recent = recentMessagesRef.current;
    for (const [key, at] of recent) {
      if (now - at > 30_000) recent.delete(key);
    }
    if (recent.has(signature)) return;
    recent.set(signature, now);
    if (recent.size > 256) {
      const oldest = recent.keys().next().value;
      if (oldest !== undefined) recent.delete(oldest);
    }
    onMessageRef.current?.(from, msg);
  }, []);

  const sendSignal = useCallback(async (peer: string, sig: RtcSignal) => {
    const current = roomRef.current;
    if (!signer?.nip44 || !current) return;
    // Signaling is E2E encrypted with the room key; the Worker only sees an opaque envelope.
    try {
      const body = encryptForRoom(current.key, { from: selfPubkey, sig });
      const partySignal = partySignalRef.current;
      if (partySignalPeersRef.current.has(peer) && partySignal?.sendSignal(peer, body)) return;
      await sendLiveRoomEvent({
        nostr,
        relays: relayKey ? relayKey.split("|") : [],
        signEvent: template => signer.signEvent(template),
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
  }, [signer, nostr, relayKey, selfPubkey]);

  // Set up the mesh and signaling subscription.
  useEffect(() => {
    const current = roomRef.current;
    if (!enabled || !current || !signer?.nip44 || !current.key || members.length < 2) {
      setMeshEntry(undefined);
      meshRef.current = undefined;
      return;
    }
    const roomAddress = `${ROOM_KIND}:${current.host}:${current.id}`;

    const m = new RoomMesh(
      {
        onMessage: (from, msg) => deliverMessage(from, msg),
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

    const controller = new AbortController();
    const memberSet = new Set(members);
    const handleIncomingSignal = (from: string, plain: unknown) => {
      if (!memberSet.has(from) || from === selfPubkey) return;
      const payload = parseRoomSignal(plain);
      if (!payload || payload.from !== from) return;
      if (!meshRef.current) {
        const queue = signalQueue.current.get(payload.from) ?? [];
        queue.push(payload.sig);
        signalQueue.current.set(payload.from, queue);
        return;
      }
      void meshRef.current.handleSignal(payload.from, payload.sig);
    };

    // The same signal reaches every app write relay and can be replayed on reconnect. Each offer
    // delivered again could trigger another signed answer, so handle each event id only once.
    const seenSignals = new Map<string, number>();
    const firstSignalDelivery = (id: string): boolean => {
      const now = Date.now();
      for (const [key, at] of seenSignals) if (now - at > 60_000) seenSignals.delete(key);
      if (seenSignals.has(id)) return false;
      seenSignals.set(id, now);
      if (seenSignals.size > 512) {
        const oldest = seenSignals.keys().next().value;
        if (oldest !== undefined) seenSignals.delete(oldest);
      }
      return true;
    };

    // Subscribe to Nostr signaling events as the fallback path and for older clients.
    subscribeLive({
      nostr,
      relays: relayKey ? relayKey.split("|") : [],
      signal: controller.signal,
      filters: since => [{ kinds: [ROOM_SIGNAL_KIND], "#a": [roomAddress], since }],
      onEvent: (event: NostrEvent) => {
        if (!memberSet.has(event.pubkey) || event.pubkey === selfPubkey) return;
        if (!verifyEvent(event)) return;
        if (!firstSignalDelivery(event.id)) return;
        handleIncomingSignal(event.pubkey, decryptForRoom<unknown>(current.key, event.content));
      },
    });

    const otherMembers = members.filter(pk => pk !== selfPubkey);
    const offerTo = (peer: string) => {
      if (!memberSet.has(peer) || peer === selfPubkey) return;
      // The impolite peer (higher pubkey) offers first; the polite peer waits.
      if (selfPubkey > peer) void m.connect(peer);
    };

    let fallbackStarted = false;
    const startNostrFallback = () => {
      if (fallbackStarted) return;
      fallbackStarted = true;
      for (const peer of otherMembers) offerTo(peer);
    };

    const handleLive = (from: string, body: string, slot?: "playback" | "queue") => {
      if (!memberSet.has(from) || from === selfPubkey) return;
      const plain = decryptForRoom<unknown>(current.key, body);
      if (!plain || typeof plain !== "object" || Array.isArray(plain)) return;
      const envelope = plain as Record<string, unknown>;
      if (envelope.from !== from || !isRoomLiveMessage(envelope.msg)) return;
      // The Worker only keeps playback and queue in their own slots; a replayed entry whose slot and
      // message type disagree is not a valid catch-up.
      if (slot !== undefined && envelope.msg.t !== slot) return;
      deliverMessage(from, envelope.msg);
    };

    // Prefer the Worker WebSocket signaling room; keep Nostr as fallback when it is unavailable.
    const signalingRoomId = partySignalRoomId(current.host, current.id, current.key);
    let partySignal: PartySignalClient | undefined;
    let cleanupStateListeners: (() => void) | undefined;
    let stateFetch: AbortController | undefined;
    if (signalingRoomId) {
      const wsPeers = new Set<string>();
      partySignalPeersRef.current = wsPeers;
      const refreshState = () => {
        if (!partySignal || controller.signal.aborted) return;
        // A wake-up can trigger several catch-ups; keep only the newest, and never hang on a dead network.
        stateFetch?.abort();
        const fetchController = new AbortController();
        stateFetch = fetchController;
        const abortFetch = () => fetchController.abort();
        controller.signal.addEventListener("abort", abortFetch, { once: true });
        const timeout = window.setTimeout(() => fetchController.abort(), PARTY_SIGNAL_STATE_TIMEOUT_MS);
        void partySignal.fetchState(fetchController.signal)
          .then(state => {
            if (controller.signal.aborted || fetchController.signal.aborted || !state) return;
            for (const entry of state.live) handleLive(entry.from, entry.body, entry.slot);
          })
          .catch(() => { /* The next reconnect or visibility catch-up tries again. */ })
          .finally(() => {
            window.clearTimeout(timeout);
            controller.signal.removeEventListener("abort", abortFetch);
            if (stateFetch === fetchController) stateFetch = undefined;
          });
      };
      partySignal = new PartySignalClient({
        roomId: signalingRoomId,
        selfPubkey,
        events: {
          onWelcome: pubkeys => {
            wsPeers.clear();
            for (const pubkey of pubkeys) wsPeers.add(pubkey);
            setLiveActive(true);
            updateRoomSync(current.id, { workerLive: true });
            for (const pubkey of pubkeys) {
              offerTo(pubkey);
              for (const listener of livePeerListenersRef.current) listener(pubkey, true);
            }
            refreshState();
          },
          onPeerJoined: pubkey => {
            wsPeers.add(pubkey);
            offerTo(pubkey);
            for (const listener of livePeerListenersRef.current) listener(pubkey, true);
          },
          onPeerLeft: pubkey => {
            wsPeers.delete(pubkey);
            for (const listener of livePeerListenersRef.current) listener(pubkey, false);
          },
          onSignal: (from, body) => {
            if (!memberSet.has(from) || from === selfPubkey) return;
            handleIncomingSignal(from, decryptForRoom<unknown>(current.key, body));
          },
          onLive: (from, body, slot) => handleLive(from, body, slot),
          onDisconnected: () => {
            setLiveActive(false);
            updateRoomSync(current.id, { workerLive: false });
            // The Worker signaling room is unreachable or dropped; try signed Nostr signaling now
            // instead of waiting out the fallback delay.
            startNostrFallback();
            refreshState();
          },
        },
      });
      partySignalRef.current = partySignal;
      partySignal.start();
      const onVisible = () => {
        if (document.visibilityState === "visible") refreshState();
      };
      document.addEventListener("visibilitychange", onVisible);
      window.addEventListener("online", refreshState);
      // Ensure the visibility/online listeners are removed with the mesh.
      const removeStateListeners = () => {
        document.removeEventListener("visibilitychange", onVisible);
        window.removeEventListener("online", refreshState);
      };
      cleanupStateListeners = removeStateListeners;
    } else {
      partySignalPeersRef.current = new Set();
    }

    const fallbackTimer = window.setTimeout(startNostrFallback, remoteSigner ? PARTY_SIGNAL_REMOTE_FALLBACK_MS : PARTY_SIGNAL_FALLBACK_MS);

    return () => {
      window.clearTimeout(fallbackTimer);
      cleanupStateListeners?.();
      stateFetch?.abort();
      partySignal?.stop();
      partySignalRef.current = undefined;
      partySignalPeersRef.current = new Set();
      setLiveActive(false);
      updateRoomSync(current.id, { workerLive: false });
      controller.abort();
      m.close();
      meshRef.current = undefined;
      setMeshEntry(undefined);
      setPeers(new Set());
      recentMessagesRef.current.clear();
    };
  }, [deliverMessage, enabled, user?.pubkey, signer?.nip44, roomId, roomHost, roomKey, members, selfPubkey, nostr, relayKey, sendSignal, remoteSigner]);

  // Re-measure clock offsets periodically so long sessions stay aligned.
  useEffect(() => {
    if (!mesh || peers.size === 0) return;
    const timer = setInterval(() => mesh.pingAll(), CLOCK_PING_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [mesh, peers.size]);

  const sendLive = useCallback((msg: RoomMeshMessage, slot?: PartyLiveSlot): boolean => {
    const current = roomRef.current;
    const partySignal = partySignalRef.current;
    if (!current?.key || !partySignal || !isRoomLiveMessage(msg)) return false;
    try {
      const body = encryptForRoom(current.key, { from: selfPubkey, msg });
      return partySignal.sendLive(body, slot);
    } catch {
      return false;
    }
  }, [selfPubkey]);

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

  const onLivePeer = useCallback((handler: (peer: string, connected: boolean) => void) => {
    livePeerListenersRef.current.add(handler);
    return () => { livePeerListenersRef.current.delete(handler); };
  }, []);

  // The mesh's own room id, never the current prop, so a room switch cannot mix old connections with a new id.
  const state = useMemo<RoomMeshState | undefined>(() => (meshEntry ? {
    roomId: meshEntry.roomId,
    mesh: meshEntry.mesh,
    peers,
    active: peers.size > 0,
    liveActive,
    sendLive,
    broadcast,
    send,
    onMessage,
    onPeer,
    onLivePeer,
  } : undefined), [meshEntry, peers, liveActive, sendLive, broadcast, send, onMessage, onPeer, onLivePeer]);

  // Return the shared idle value while unconnected so consumers don't re-run effects every render.
  return state ?? IDLE_ROOM_MESH;
}
