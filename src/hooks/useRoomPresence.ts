import { useEffect, useRef, useState } from "react";
import { useNostr } from "@nostrify/react";
import { verifyEvent } from "nostr-tools";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import type { ListeningRoom } from "@/hooks/useListeningRooms";
import { decryptForRoom, ROOM_KIND } from "@/lib/listeningRoom";
import { appWriteRelays, ROOM_PRESENCE_KIND, sendLiveRoomEvent, subscribeLive } from "@/lib/roomLiveChannel";

/** Members send a presence heartbeat this often while they have the room open. */
export const PRESENCE_HEARTBEAT_MS = 60_000;
/** Someone whose last heartbeat is older than this is no longer shown as listening. */
export const PRESENCE_TTL_MS = 150_000;

/**
 * Who in this room has the room page open. Each member sends an encrypted heartbeat on Ostrify's own
 * relays, which every Ostrify account reads. Only members can decrypt heartbeats or be counted.
 */
export function useRoomPresence(room: ListeningRoom, enabled: boolean): Record<string, number> {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const [seen, setSeen] = useState<Record<string, number>>({});
  const members = new Set(room.details.members);
  const membersRef = useRef(members);
  membersRef.current = members;
  const relays = appWriteRelays(config);
  const relayKey = relays.join("|");
  const active = enabled && !!user?.signer.nip44 && members.has(user.pubkey);

  useEffect(() => {
    setSeen({});
    if (!enabled || !room.key) return;
    const controller = new AbortController();
    const address = `${ROOM_KIND}:${room.host}:${room.id}`;
    subscribeLive({
      nostr,
      relays: relayKey ? relayKey.split("|") : [],
      signal: controller.signal,
      filters: since => [{ kinds: [ROOM_PRESENCE_KIND], "#a": [address], since }],
      onEvent: event => {
        if (!membersRef.current.has(event.pubkey) || !verifyEvent(event)) return;
        if (!decryptForRoom<{ at?: unknown }>(room.key, event.content)) return;
        setSeen(current => ({ ...current, [event.pubkey]: Date.now() }));
      },
    });
    return () => controller.abort();
  }, [enabled, room.id, room.host, room.key, nostr, relayKey]);

  // Send our own heartbeat while the page is open. Each one is a signature, so signers that prompt
  // for every signature will prompt once a minute while a room is open.
  const latest = useRef({ room, user, config });
  latest.current = { room, user, config };
  useEffect(() => {
    if (!active) return;
    const beat = () => {
      const { room: current, user: signedIn, config: appConfig } = latest.current;
      if (!signedIn?.signer.nip44) return;
      setSeen(existing => ({ ...existing, [signedIn.pubkey]: Date.now() }));
      void sendLiveRoomEvent({
        nostr,
        relays: appWriteRelays(appConfig),
        signEvent: template => signedIn.signer.signEvent(template),
        roomKey: current.key,
        host: current.host,
        roomId: current.id,
        kind: ROOM_PRESENCE_KIND,
        payload: { at: Date.now() },
        alt: "Ostrify Party Room presence",
      }).catch(() => { /* A missed heartbeat is covered by the next one. */ });
    };
    beat();
    const timer = window.setInterval(beat, PRESENCE_HEARTBEAT_MS);
    return () => window.clearInterval(timer);
  }, [active, nostr]);

  return seen;
}
