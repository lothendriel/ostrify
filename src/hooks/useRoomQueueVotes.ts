import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNostr } from "@nostrify/react";
import { verifyEvent } from "nostr-tools";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import type { ListeningRoom } from "@/hooks/useListeningRooms";
import { decryptForRoom, ROOM_KIND } from "@/lib/listeningRoom";
import { appWriteRelays, ROOM_VOTE_KIND, sendLiveRoomEvent, subscribeLive } from "@/lib/roomLiveChannel";
import { mergeRoomVotes, parseRoomVote, readRoomVote, saveRoomVote, tallyRoomVotes, votedRoomOrder, type RoomVote, type RoomVoteTally } from "@/lib/roomVotes";
import { useRoomMeshFor } from "@/contexts/roomMeshState";

/**
 * Queue voting for a party room. Each member votes for one upcoming track; the vote goes out over the
 * mesh and as an ephemeral encrypted event on Ostrify's relays, so members on the mesh get it at once
 * and members who are not still receive it. Only members' votes count. A vote replaces the member's
 * previous one, and the host reads the tallies here and applies the voted order with a queue move.
 */
export function useRoomQueueVotes(room: ListeningRoom, upcomingKeys: readonly string[], enabled: boolean) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const members = room.details.members;
  const membersKey = members.join(",");
  const membersRef = useRef(new Set(members));
  useEffect(() => { membersRef.current = new Set(members); }, [members]);
  const relayKey = appWriteRelays(config).join("|");
  const address = `${ROOM_KIND}:${room.host}:${room.id}`;
  const ownPubkey = user?.pubkey ?? "";
  const roomSig = `${room.id}:${room.host}:${ownPubkey}`;
  const mesh = useRoomMeshFor(room.id);
  const meshActive = mesh?.active ?? false;
  const meshLive = mesh?.liveActive ?? false;
  const meshTransport = meshActive || meshLive;
  const meshRef = useRef(mesh);
  useEffect(() => { meshRef.current = mesh; }, [mesh]);
  const canVote = enabled && !room.closed && !!user && !!room.key && members.includes(ownPubkey);

  // The votes held now, and which room they belong to. Switching rooms starts again from this
  // member's own saved vote rather than clearing state inside an effect.
  const seed = useCallback((): Record<string, RoomVote> => {
    if (!ownPubkey) return {};
    const saved = readRoomVote(ownPubkey, room.id);
    return saved ? { [ownPubkey]: { pubkey: ownPubkey, ...saved } } : {};
  }, [ownPubkey, room.id]);
  const seedRef = useRef(seed);
  useEffect(() => { seedRef.current = seed; }, [seed]);
  const [stored, setStored] = useState<{ sig: string; votes: Record<string, RoomVote> }>(() => ({ sig: roomSig, votes: seed() }));
  const votes = stored.sig === roomSig ? stored.votes : seed();

  const addVotes = useCallback((incoming: RoomVote[]) => {
    if (!incoming.length) return;
    setStored(prev => {
      const base = prev.sig === roomSig ? prev.votes : seedRef.current();
      const next = mergeRoomVotes(base, incoming);
      return next === base ? prev : { sig: roomSig, votes: next };
    });
  }, [roomSig]);

  // Votes that arrive as ephemeral events on the relays.
  useEffect(() => {
    if (!enabled || !room.key) return;
    const controller = new AbortController();
    subscribeLive({
      nostr,
      relays: relayKey ? relayKey.split("|") : [],
      signal: controller.signal,
      filters: since => [{ kinds: [ROOM_VOTE_KIND], "#a": [address], since }],
      onEvent: event => {
        // Your own vote is already held, and the relay's copy is skipped.
        if (event.pubkey === ownPubkey || !membersRef.current.has(event.pubkey) || !verifyEvent(event)) return;
        const payload = decryptForRoom<unknown>(room.key, event.content);
        const parsed = parseRoomVote(payload, event.pubkey, membersRef.current);
        if (parsed) addVotes([parsed]);
      },
    });
    return () => controller.abort();
  }, [enabled, room.id, room.host, room.key, nostr, relayKey, address, ownPubkey, addVotes]);

  // Votes that arrive over the mesh or encrypted Worker live channel.
  useEffect(() => {
    const current = meshRef.current;
    if (!enabled || !meshTransport || !current) return;
    return current.onMessage((from, msg) => {
      if (msg.t !== "vote" || msg.pubkey !== from || from === ownPubkey) return;
      const parsed = parseRoomVote({ trackKey: msg.trackKey, at: msg.at }, from, membersRef.current);
      if (parsed) addVotes([parsed]);
    });
  }, [enabled, meshTransport, ownPubkey, addVotes]);

  // A peer that connects later has not heard this member's vote, so it is sent again on connect.
  useEffect(() => {
    const current = meshRef.current;
    if (!enabled || !meshTransport || !current || !ownPubkey) return;
    const saved = readRoomVote(ownPubkey, room.id);
    const message = saved ? { t: "vote" as const, pubkey: ownPubkey, trackKey: saved.trackKey, at: saved.at } : undefined;
    if (message) {
      current.sendLive(message);
      if (current.active) current.broadcast(message);
    }
    const offMesh = current.onPeer((peer, connected) => {
      if (!connected) return;
      const mine = readRoomVote(ownPubkey, room.id);
      if (mine) current.send(peer, { t: "vote", pubkey: ownPubkey, trackKey: mine.trackKey, at: mine.at });
    });
    const offLive = current.onLivePeer((_peer, connected) => {
      if (!connected) return;
      const mine = readRoomVote(ownPubkey, room.id);
      if (mine) current.sendLive({ t: "vote", pubkey: ownPubkey, trackKey: mine.trackKey, at: mine.at });
    });
    return () => {
      offMesh();
      offLive();
    };
  }, [enabled, meshTransport, ownPubkey, room.id]);

  const visibleVotes = useMemo(() => {
    const memberSet = new Set(membersKey ? membersKey.split(",") : []);
    return Object.fromEntries(Object.entries(votes).filter(([pubkey]) => memberSet.has(pubkey)));
  }, [votes, membersKey]);
  const tally: RoomVoteTally[] = useMemo(() => tallyRoomVotes(visibleVotes, upcomingKeys), [visibleVotes, upcomingKeys]);
  const order = useMemo(() => votedRoomOrder(upcomingKeys, visibleVotes), [visibleVotes, upcomingKeys]);
  const myVote = visibleVotes[ownPubkey]?.trackKey;

  const vote = useCallback((trackKey: string) => {
    if (!canVote || !user) return false;
    const seconds = Math.floor(Date.now() / 1000);
    // Keep the timestamp ahead of the member's last vote, so a quick second click still wins.
    const previous = readRoomVote(user.pubkey, room.id);
    const at = Math.max(seconds, (previous?.at ?? 0) + 1);
    saveRoomVote(user.pubkey, room.id, { trackKey, at });
    addVotes([{ pubkey: user.pubkey, trackKey, at }]);
    // Prefer the encrypted Worker live channel; also broadcast over the mesh when direct peers are
    // connected, and fall back to the signed Nostr event only when neither live channel took it.
    const current = meshRef.current;
    const message = { t: "vote" as const, pubkey: user.pubkey, trackKey, at };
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
        kind: ROOM_VOTE_KIND,
        payload: { trackKey, at },
        alt: "Ostrify Party Room queue vote",
      }).catch(() => { /* A missed vote is not worth retrying; the member can vote again. */ });
    }
    return true;
  }, [canVote, user, room.id, room.key, room.host, nostr, config, addVotes]);

  return { votes: visibleVotes, tally, order, myVote, canVote, vote };
}
