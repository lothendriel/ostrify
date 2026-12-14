import { useCallback, useEffect, useRef, useState } from "react";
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
 * Presence is ephemeral: a relay forwards it to the subscriptions open at that moment and stores
 * nothing. A page that has just opened therefore sees nobody until the next heartbeat arrives, which
 * with a five-minute beat made a room look empty for minutes. So a page that starts listening asks the
 * room to say who is here, and the others answer with a heartbeat straight away. This is how often one
 * page will answer, however many asks arrive.
 */
const PRESENCE_REPLY_COOLDOWN_MS = 5_000;
/** One page asks who is here at most this often, however many relays reconnect. */
const PRESENCE_REQUEST_COOLDOWN_MS = 30_000;

/** What one page can tell the room about itself. */
export interface PresenceActions {
  /** Answer a page that has just opened. Spaced out, so a burst of asks costs one signature. */
  announce: () => void;
  /** Ask the room to announce itself, for a page that has just started listening. */
  request: () => void;
}

interface PresencePayload {
  at?: unknown;
  leaving?: unknown;
  request?: unknown;
}

/**
 * Who in this room has the room open, as a map from pubkey to the time of their last heartbeat.
 * Listening costs nothing to sign, so this works on any screen, including the app shell.
 * Heartbeats travel on Ostrify's own relays, which every Ostrify account reads. Only members can
 * decrypt them, and only members are counted.
 */
export function useRoomPresenceFeed(
  room: ListeningRoom,
  enabled: boolean,
  options: { onRequest?: () => void; onConnected?: () => void } = {},
): Record<string, number> {
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const { user } = useCurrentUser();
  const [seen, setSeen] = useState<Record<string, number>>({});
  const membersRef = useRef(new Set(room.details.members));
  membersRef.current = new Set(room.details.members);
  const selfRef = useRef(user?.pubkey ?? "");
  selfRef.current = user?.pubkey ?? "";
  const onRequestRef = useRef(options.onRequest);
  onRequestRef.current = options.onRequest;
  const onConnectedRef = useRef(options.onConnected);
  onConnectedRef.current = options.onConnected;
  const relayKey = appWriteRelays(config).join("|");

  useEffect(() => {
    setSeen({});
    if (!enabled || !room.key) return;
    const controller = new AbortController();
    const address = `${ROOM_KIND}:${room.host}:${room.id}`;
    // Relays this subscription is currently connected to, so a connect is noticed once.
    const open = new Set<string>();
    /** Ask the room who is here. The sender spaces its own asks out, so a reconnect re-asks safely. */
    const ask = () => onConnectedRef.current?.();
    subscribeLive({
      nostr,
      relays: relayKey ? relayKey.split("|") : [],
      signal: controller.signal,
      filters: since => [{ kinds: [ROOM_PRESENCE_KIND], "#a": [address], since }],
      onEvent: event => {
        if (!membersRef.current.has(event.pubkey) || !verifyEvent(event)) return;
        const payload = decryptForRoom<PresencePayload>(room.key, event.content);
        if (!payload) return;
        if (payload.request === true) {
          // The asker is listening too, and everyone else should answer so the new page can see them.
          setSeen(current => ({ ...current, [event.pubkey]: Date.now() }));
          if (event.pubkey !== selfRef.current) onRequestRef.current?.();
          return;
        }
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
      onRelayState: (url, connected) => {
        if (!connected) {
          open.delete(url);
          return;
        }
        // A relay's event stream reports itself often; only a new connection is worth an ask, and a
        // reconnect asks again because heartbeats may have been missed while it was down.
        if (open.has(url)) return;
        open.add(url);
        ask();
      },
    });
    // A relay that never sends its end-of-stored-events marker would otherwise leave the page waiting.
    const fallback = window.setTimeout(ask, 4_000);
    return () => {
      window.clearTimeout(fallback);
      controller.abort();
    };
  }, [enabled, room.id, room.host, room.key, nostr, relayKey]);

  return seen;
}

/**
 * Tell the room we are here. Sends a heartbeat once the page is listening and every few minutes after
 * that, and a short "leaving" note when the page closes, so others stop showing us sooner than the
 * time-out.
 */
export function usePresenceHeartbeat(room: ListeningRoom, enabled: boolean): PresenceActions {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const latest = useRef({ room, user, config });
  latest.current = { room, user, config };
  const active = enabled && !!user?.signer.nip44 && room.details.members.includes(user.pubkey);
  const activeRef = useRef(active);
  activeRef.current = active;
  const lastSent = useRef(0);
  const lastReply = useRef(0);
  const lastRequest = useRef(0);

  const send = useCallback((extra: { leaving?: true; request?: true } = {}) => {
    const { room: current, user: signedIn, config: appConfig } = latest.current;
    if (!signedIn?.signer.nip44) return;
    lastSent.current = Date.now();
    void sendLiveRoomEvent({
      nostr,
      relays: appWriteRelays(appConfig),
      signEvent: template => signedIn.signer.signEvent(template),
      roomKey: current.key,
      host: current.host,
      roomId: current.id,
      kind: ROOM_PRESENCE_KIND,
      payload: { at: Date.now(), ...extra },
      alt: "Ostrify Party Room presence",
    }).catch(() => { /* A missed heartbeat is covered by the next one. */ });
  }, [nostr]);

  /** Another page has just opened and cannot see anyone yet, so answer it. */
  const announce = useCallback(() => {
    if (!activeRef.current) return;
    if (Date.now() - lastReply.current < PRESENCE_REPLY_COOLDOWN_MS) return;
    lastReply.current = Date.now();
    send();
  }, [send]);

  /** We have just subscribed, so ask the room who is here instead of waiting for the next heartbeat. */
  const request = useCallback(() => {
    if (!activeRef.current) return;
    if (Date.now() - lastRequest.current < PRESENCE_REQUEST_COOLDOWN_MS) return;
    lastRequest.current = Date.now();
    send({ request: true });
  }, [send]);

  useEffect(() => {
    if (!active) return;
    // The first heartbeat is the "who is here?" ask, sent once the subscription is open. The page has to
    // be listening before others answer, or their replies would be missed. The second, a few seconds
    // later, also settles the handover between the room page and the app shell, whose leaving note and
    // first heartbeat can cross.
    const settle = window.setTimeout(() => send(), 5_000);
    const timer = window.setInterval(() => send(), PRESENCE_HEARTBEAT_MS);
    // Mobile browsers suspend the page in the background, so the interval does not run. Returning to the
    // app sends a heartbeat at once, instead of letting the host think nobody is listening.
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastSent.current < 30_000) return;
      send();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.clearTimeout(settle);
      window.clearInterval(timer);
      // Only a page that is closing says goodbye. A page that just stopped announcing because another
      // part of the app took over (the shell while the host browses) must not remove itself.
      if (activeRef.current) send({ leaving: true });
    };
  }, [active, nostr, send]);

  return { announce, request };
}

/** Presence for the room page: listens for others, tells them we are here, and asks on arrival. */
export function useRoomPresence(room: ListeningRoom, enabled: boolean): Record<string, number> {
  const { announce, request } = usePresenceHeartbeat(room, enabled);
  return useRoomPresenceFeed(room, enabled, { onRequest: announce, onConnected: request });
}
