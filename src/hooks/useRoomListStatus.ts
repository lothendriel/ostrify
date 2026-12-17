import { useEffect, useMemo, useRef, useState } from "react";
import { useNostr } from "@nostrify/react";
import { verifyEvent } from "nostr-tools";
import { useAppContext } from "@/hooks/useAppContext";
import type { ListeningRoom } from "@/hooks/useListeningRooms";
import { parsePlayback, playbackStaleMs } from "@/hooks/useListeningRoomPlayback";
import { isPresenceFresh, parsePresence, type PresenceEntry } from "@/hooks/useRoomPresence";
import { decryptForRoom, ROOM_KIND, ROOM_PLAYBACK_KIND } from "@/lib/listeningRoom";
import { appWriteRelays, hostWriteRelays, ROOM_PRESENCE_KIND, subscribeLive } from "@/lib/roomLiveChannel";

/** What a room shows in a list: who is listening and what is playing, as far as this device has heard. */
export interface RoomListStatus {
  /** Members whose presence heartbeat is still fresh. */
  listeners: number;
  /** The host's track as a `trackKey`, when the host is sharing playback and the update is fresh. */
  trackKey?: string;
  playing: boolean;
}

interface Heard {
  presence: Record<string, PresenceEntry>;
  playback?: { trackKey: string; playing: boolean; receivedAt: number; sentAt: number; stale?: number };
}

/**
 * Live status for a list of rooms. One subscription covers every room, and each event is decrypted
 * with its own room's key. Only members' presence and the host's playback count. The list is a view
 * while it is open; nothing is stored or published.
 */
export function useRoomListStatus(rooms: ListeningRoom[]): { statuses: Record<string, RoomListStatus>; now: number } {
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const [heard, setHeard] = useState<Record<string, Heard>>({});
  const [now, setNow] = useState(() => Date.now());

  // Rooms are keyed by their address, so a change in the list restarts the subscription only when it matters.
  const roomsKey = rooms.map(room => `${room.host}:${room.id}:${room.key}`).sort().join("|");
  const roomsRef = useRef(rooms);
  roomsRef.current = rooms;
  const relayKey = useMemo(() => {
    const relays = new Set(appWriteRelays(config));
    for (const room of rooms) for (const url of hostWriteRelays(config, room.host)) relays.add(url);
    return [...relays].sort().join("|");
    // The room list is covered by roomsKey; relays depend only on the hosts and config.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomsKey, config.relayMetadata, config.userRelayMetadata, config.excludedUserRelays]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const current = roomsRef.current;
    setHeard({});
    if (current.length === 0 || !relayKey) return;
    const controller = new AbortController();
    const byAddress = new Map<string, ListeningRoom>(current.map(room => [`${ROOM_KIND}:${room.host}:${room.id}`, room]));
    const addresses = [...byAddress.keys()];

    subscribeLive({
      nostr,
      relays: relayKey.split("|"),
      signal: controller.signal,
      filters: since => [{ kinds: [ROOM_PRESENCE_KIND, ROOM_PLAYBACK_KIND], "#a": addresses, since }],
      onEvent: event => {
        const room = byAddress.get(event.tags.find(([name]) => name === "a")?.[1] ?? "");
        if (!room || !verifyEvent(event)) return;
        // The room's key decides what it can read, and its member list decides whose presence counts.
        if (event.kind === ROOM_PRESENCE_KIND) {
          if (!room.details.members.includes(event.pubkey)) return;
          const presence = parsePresence(decryptForRoom<unknown>(room.key, event.content));
          if (!presence) return;
          setHeard(state => {
            const entry = state[room.id] ?? { presence: {} };
            const listeners = { ...entry.presence };
            if (presence.leaving) delete listeners[event.pubkey];
            else listeners[event.pubkey] = { receivedAt: Date.now(), ttl: presence.ttl };
            return { ...state, [room.id]: { ...entry, presence: listeners } };
          });
          return;
        }
        if (event.kind === ROOM_PLAYBACK_KIND) {
          // Only the host's playback is shown as what the room is playing.
          if (event.pubkey !== room.host) return;
          const payload = parsePlayback(decryptForRoom<unknown>(room.key, event.content));
          if (!payload) return;
          setHeard(state => {
            const entry = state[room.id] ?? { presence: {} };
            if (entry.playback && payload.sentAt <= entry.playback.sentAt) return state;
            return {
              ...state,
              [room.id]: {
                ...entry,
                playback: { trackKey: payload.trackKey, playing: payload.playing, receivedAt: Date.now(), sentAt: payload.sentAt, stale: payload.stale },
              },
            };
          });
        }
      },
    });
    return () => controller.abort();
  }, [nostr, relayKey, roomsKey]);

  const statuses = useMemo(() => {
    const result: Record<string, RoomListStatus> = {};
    for (const room of rooms) {
      const entry = heard[room.id];
      const listeners = entry
        ? Object.entries(entry.presence)
            .filter(([pubkey, heard]) => isPresenceFresh(heard, now) && room.details.members.includes(pubkey))
            .length
        : 0;
      // Playback counts only while it is fresh. A host who stops sharing goes quiet after the stale window.
      const fresh = !!entry?.playback && now - entry.playback.receivedAt <= playbackStaleMs(entry.playback);
      result[room.id] = {
        listeners,
        trackKey: fresh ? entry?.playback?.trackKey || undefined : undefined,
        playing: fresh && !!entry?.playback?.playing,
      };
    }
    return result;
  }, [heard, now, rooms]);

  return { statuses, now };
}
