import { useEffect, useRef, useState } from "react";
import { useNostr } from "@nostrify/react";
import { verifyEvent } from "nostr-tools";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import type { ListeningRoom } from "@/hooks/useListeningRooms";
import { decryptForRoom, ROOM_KIND } from "@/lib/listeningRoom";
import { appWriteRelays, ROOM_PRESENCE_KIND, sendLiveRoomEvent, subscribeLive } from "@/lib/roomLiveChannel";

/**
 * Members send a presence heartbeat this often while they have the room open. Each heartbeat is a
 * signature, and signers that ask for approval each time would prompt on every one, so this is long.
 */
export const PRESENCE_HEARTBEAT_MS = 5 * 60_000;
/** Someone whose last heartbeat is older than this is no longer shown as listening. */
export const PRESENCE_TTL_MS = 11 * 60_000;

/**
 * Who in this room has the room open, as a map from pubkey to the time of their last heartbeat.
 * Listening costs nothing to sign, so this works on any screen, including the app shell.
 * Heartbeats travel on Ostrify's own relays, which every Ostrify account reads. Only members can
 * decrypt them, and only members are counted.
 */
export function useRoomPresenceFeed(room: ListeningRoom, enabled: boolean): Record<string, number> {
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const [seen, setSeen] = useState<Record<string, number>>({});
  const membersRef = useRef(new Set(room.details.members));
  membersRef.current = new Set(room.details.members);
  const relayKey = appWriteRelays(config).join("|");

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
        const payload = decryptForRoom<{ at?: unknown; leaving?: unknown }>(room.key, event.content);
        if (!payload) return;
        if (payload.leaving === true) {
          setSeen(current => {
            const next = { ...current };
            delete next[event.pubkey];
            return next;
          });
          return;
        }
        setSeen(current => ({ ...current, [event.pubkey]: Date.now() }));
      },
    });
    return () => controller.abort();
  }, [enabled, room.id, room.host, room.key, nostr, relayKey]);

  return seen;
}

/**
 * Tell the room we are here. Sends a heartbeat when the room opens, every few minutes after that, and
 * a short "leaving" note when the page closes, so others stop showing us sooner than the time-out.
 */
export function usePresenceHeartbeat(room: ListeningRoom, enabled: boolean): void {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const latest = useRef({ room, user, config });
  latest.current = { room, user, config };
  const active = enabled && !!user?.signer.nip44 && room.details.members.includes(user.pubkey);

  useEffect(() => {
    if (!active) return;
    let lastSent = 0;
    const send = (leaving: boolean) => {
      lastSent = Date.now();
      const { room: current, user: signedIn, config: appConfig } = latest.current;
      if (!signedIn?.signer.nip44) return;
      void sendLiveRoomEvent({
        nostr,
        relays: appWriteRelays(appConfig),
        signEvent: template => signedIn.signer.signEvent(template),
        roomKey: current.key,
        host: current.host,
        roomId: current.id,
        kind: ROOM_PRESENCE_KIND,
        payload: leaving ? { at: Date.now(), leaving: true } : { at: Date.now() },
        alt: "Ostrify Party Room presence",
      }).catch(() => { /* A missed heartbeat is covered by the next one. */ });
    };
    send(false);
    // The room page sends a "leaving" note when it closes, and the app shell takes over following at the
    // same moment. A second heartbeat shortly after settles who is listening for the host.
    const settle = window.setTimeout(() => send(false), 5_000);
    const timer = window.setInterval(() => send(false), PRESENCE_HEARTBEAT_MS);
    // Mobile browsers suspend the page in the background, so the interval does not run. Returning to the
    // app sends a heartbeat at once, instead of letting the host think nobody is listening.
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastSent < 30_000) return;
      send(false);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.clearTimeout(settle);
      window.clearInterval(timer);
      send(true);
    };
  }, [active, nostr]);
}

/** Presence for the room page: listens for others and tells them we are here. */
export function useRoomPresence(room: ListeningRoom, enabled: boolean): Record<string, number> {
  usePresenceHeartbeat(room, enabled);
  return useRoomPresenceFeed(room, enabled);
}
