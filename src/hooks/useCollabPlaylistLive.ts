import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNostr } from "@nostrify/react";
import { useQueryClient } from "@tanstack/react-query";
import type { NostrEvent } from "@nostrify/nostrify";
import { verifyEvent } from "nostr-tools";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { collabPlaylistCoordinate } from "@/lib/collabPlaylists";
import {
  COLLAB_PLAYLIST_SIGNAL_KIND,
  COLLAB_PRESENCE_HEARTBEAT_MS,
  acceptMeshCollabOp,
  applyPresence,
  collabSignalTags,
  parseCollabPresenceMessage,
  prunePresence,
  registerCollabOpBroadcaster,
  type CollabPresence,
  type CollabPresenceMeshMessage,
} from "@/lib/collabPlaylistLive";
import { applyLiveCollabOp } from "@/lib/collabLiveCache";
import { appWriteRelays, subscribeLive } from "@/lib/roomLiveChannel";
import { RoomMesh, parseRoomSignal, type RtcSignal } from "@/lib/roomRtc";

const HEX64 = /^[0-9a-f]{64}$/i;

/** The playlist a page has open, and who may edit it. */
export interface CollabLivePlaylist {
  ownerPubkey: string;
  id: string;
  collaborators: string[];
}

export interface CollabPlaylistLiveState {
  /** True while a mesh for this playlist is running (at least the signaling subscription is open). */
  active: boolean;
  /** Pubkeys of collaborators with an open DataChannel right now. */
  peers: Set<string>;
  /** Other collaborators who have the playlist open, with the track each is on. */
  presence: Map<string, CollabPresence>;
  /** Tell collaborators which track this user is on (null when none). */
  cursor: (trackId: string | null) => void;
}

const EMPTY_PEERS = new Set<string>();
const EMPTY_PRESENCE = new Map<string, CollabPresence>();
const noop = () => {};

const IDLE_LIVE: CollabPlaylistLiveState = {
  active: false,
  peers: EMPTY_PEERS,
  presence: EMPTY_PRESENCE,
  cursor: noop,
};

/**
 * WebRTC mesh between the owner and collaborators of a playlist, while the playlist page is open.
 *
 * Each pair connects directly using Nostr ephemeral signals encrypted to the peer. Operation
 * events published by any participant are also broadcast over the mesh, so the other online
 * collaborators apply them immediately; Nostr remains the durable record. Presence and the track
 * each collaborator is on travel only over the mesh and cost no signatures after connecting.
 */
export function useCollabPlaylistLive(playlist: CollabLivePlaylist | undefined, enabled = true): CollabPlaylistLiveState {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const queryClient = useQueryClient();
  const selfPubkey = user?.pubkey ?? "";
  const hasNip44 = !!user?.signer.nip44;
  const owner = playlist?.ownerPubkey.toLowerCase() ?? "";
  const playlistId = playlist?.id ?? "";
  const collaboratorsKey = (playlist?.collaborators ?? []).map(pubkey => pubkey.toLowerCase()).filter(pubkey => HEX64.test(pubkey)).join(",");
  const collaborators = useMemo(() => (collaboratorsKey ? collaboratorsKey.split(",") : []), [collaboratorsKey]);
  const coordinate = owner && playlistId && HEX64.test(owner) ? collabPlaylistCoordinate(owner, playlistId) : "";
  const relayKey = appWriteRelays(config).join("|");
  const membersKey = useMemo(() => {
    if (!coordinate) return "";
    return [...new Set([owner, ...collaborators])].filter(pubkey => HEX64.test(pubkey)).sort().join(",");
  }, [coordinate, owner, collaborators]);
  const members = useMemo(() => (membersKey ? membersKey.split(",") : []), [membersKey]);
  const active = enabled && hasNip44 && !!coordinate && members.length >= 2 && members.includes(selfPubkey);

  const [liveCoordinate, setLiveCoordinate] = useState<string | undefined>(undefined);
  const meshRef = useRef<RoomMesh | undefined>(undefined);
  const [peers, setPeers] = useState<Set<string>>(EMPTY_PEERS);
  const [presence, setPresence] = useState<Map<string, CollabPresence>>(EMPTY_PRESENCE);
  const cursorRef = useRef<string | null>(null);
  const presenceRef = useRef<(leaving?: boolean) => CollabPresenceMeshMessage>(() => ({ t: "collab-presence", pubkey: selfPubkey, at: Date.now(), trackId: null }));

  presenceRef.current = (leaving = false) => ({
    t: "collab-presence",
    pubkey: selfPubkey,
    at: Date.now(),
    trackId: leaving ? null : cursorRef.current,
    ...(leaving ? { leaving: true } : {}),
  });

  useEffect(() => {
    if (!active || !user?.signer.nip44 || !coordinate) {
      meshRef.current = undefined;
      setLiveCoordinate(undefined);
      setPeers(EMPTY_PEERS);
      setPresence(EMPTY_PRESENCE);
      return;
    }
    const nip44 = user.signer.nip44;
    const signer = user.signer;
    const relays = relayKey ? relayKey.split("|") : [];
    const memberSet = new Set(members);
    const collaboratorSet = collaborators;

    const sendSignal = async (peer: string, sig: RtcSignal) => {
      try {
        const content = await nip44.encrypt(peer, JSON.stringify({ from: selfPubkey, sig }));
        const event = await signer.signEvent({
          kind: COLLAB_PLAYLIST_SIGNAL_KIND,
          content,
          created_at: Math.floor(Date.now() / 1000),
          tags: collabSignalTags(coordinate, peer),
        });
        await Promise.allSettled(relays.map(url => nostr.relay(url).event(event, { signal: AbortSignal.timeout(5000) })));
      } catch {
        // Signaling is best-effort; a later offer or answer tries again.
      }
    };

    const sendPresence = (mesh: RoomMesh, peer?: string) => {
      const message = presenceRef.current();
      if (peer) mesh.send(peer, message);
      else mesh.broadcast(message);
    };

    const m = new RoomMesh(
      {
        onMessage: (from, msg) => {
          if (!memberSet.has(from)) return;
          if (msg.t === "collab-op") {
            const op = acceptMeshCollabOp(msg.event, coordinate, collaboratorSet, verifyEvent);
            if (op) applyLiveCollabOp(queryClient, op);
          } else if (msg.t === "collab-presence") {
            const parsed = parseCollabPresenceMessage(msg);
            if (!parsed || parsed.pubkey !== from) return;
            setPresence(current => applyPresence(current, parsed, Date.now()));
          }
        },
        onPeer: (peer, connected) => {
          setPeers(current => {
            const next = new Set(current);
            if (connected) next.add(peer);
            else next.delete(peer);
            return next;
          });
          if (connected) sendPresence(m, peer);
          else setPresence(current => applyPresence(current, { pubkey: peer, at: 0, trackId: null, leaving: true }, Date.now()));
        },
      },
      selfPubkey,
    );
    m.onSignal = sendSignal;
    meshRef.current = m;
    setLiveCoordinate(coordinate);

    const unregister = registerCollabOpBroadcaster(coordinate, (event: NostrEvent) => {
      m.broadcast({ t: "collab-op", event });
    });

    const controller = new AbortController();
    subscribeLive({
      nostr,
      relays,
      signal: controller.signal,
      filters: since => [{ kinds: [COLLAB_PLAYLIST_SIGNAL_KIND], "#a": [coordinate], since }],
      onEvent: (event: NostrEvent) => {
        if (!memberSet.has(event.pubkey) || event.pubkey === selfPubkey || !verifyEvent(event)) return;
        void (async () => {
          try {
            const plain = await nip44.decrypt(event.pubkey, event.content);
            const payload = parseRoomSignal(JSON.parse(plain));
            if (!payload || payload.from !== event.pubkey || controller.signal.aborted) return;
            await meshRef.current?.handleSignal(payload.from, payload.sig);
          } catch {
            // Not a signal for this signer, or a malformed one. Ignore it.
          }
        })();
      },
    });

    // The impolite peer (higher pubkey) offers first; the polite peer waits for the offer.
    for (const peer of members) {
      if (peer !== selfPubkey && selfPubkey > peer) void m.connect(peer);
    }

    const heartbeat = setInterval(() => {
      sendPresence(m);
      setPresence(current => prunePresence(current, Date.now()));
    }, COLLAB_PRESENCE_HEARTBEAT_MS);

    return () => {
      clearInterval(heartbeat);
      // Tell peers we left, then give the data channel a moment to flush before closing it.
      m.broadcast(presenceRef.current(true));
      unregister();
      controller.abort();
      setTimeout(() => m.close(), 150);
      meshRef.current = undefined;
      setLiveCoordinate(undefined);
      setPeers(EMPTY_PEERS);
      setPresence(EMPTY_PRESENCE);
    };
  }, [active, coordinate, members, collaborators, membersKey, selfPubkey, relayKey, nostr, user, queryClient]);

  const cursor = useCallback((trackId: string | null) => {
    cursorRef.current = trackId;
    meshRef.current?.broadcast(presenceRef.current());
  }, []);

  return useMemo<CollabPlaylistLiveState>(() => (liveCoordinate && liveCoordinate === coordinate ? {
    active: true,
    peers,
    presence,
    cursor,
  } : IDLE_LIVE), [liveCoordinate, coordinate, peers, presence, cursor]);
}
