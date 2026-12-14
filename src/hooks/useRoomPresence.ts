import { useCallback, useEffect, useRef, useState } from "react";
import { useNostr } from "@nostrify/react";
import { useNostrLogin } from "@nostrify/react/login";
import { verifyEvent } from "nostr-tools";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import type { ListeningRoom } from "@/hooks/useListeningRooms";
import { decryptForRoom, ROOM_KIND } from "@/lib/listeningRoom";
import { appWriteRelays, ROOM_PRESENCE_KIND, sendLiveRoomEvent, subscribeLive } from "@/lib/roomLiveChannel";

/**
 * How long a member's heartbeat stays good for. Someone who closes the tab without saying goodbye
 * drops out of the count once this passes, so it is kept short: the room shows who is here now, not
 * who was here ten minutes ago.
 */
export const PRESENCE_TTL_MS = 2 * 60_000;
/**
 * Members send a heartbeat this often while they listen. Frequent beats are what make the count move
 * as people come and go. A key held by the page signs without asking, so this costs nothing.
 */
export const PRESENCE_HEARTBEAT_MS = 45_000;
/**
 * A remote signer may ask its owner to approve every signature, so an account behind one beats far
 * less often and declares a longer window. Readers age each member by what that member promised, so a
 * slow beat does not make the member flicker in and out.
 */
export const PRESENCE_REMOTE_HEARTBEAT_MS = 5 * 60_000;
export const PRESENCE_REMOTE_TTL_MS = 11 * 60_000;
/** The window a sender may claim for itself: wide enough to be useful, narrow enough to still expire. */
const MIN_PRESENCE_TTL_MS = 45_000;
const MAX_PRESENCE_TTL_MS = 15 * 60_000;
/**
 * Presence is ephemeral: a relay forwards it to the subscriptions open at that moment and stores
 * nothing. A page that has just opened therefore sees nobody until the next heartbeat arrives, so a
 * page that starts listening asks the room to say who is here, and the others answer with a heartbeat
 * straight away. This is how often one page will answer, however many asks arrive.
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

/** One member's most recent heartbeat, as this page heard it. */
export interface PresenceEntry {
  /** This page's clock when the heartbeat arrived. Peers' clocks are never compared. */
  receivedAt: number;
  /** How long its sender said the heartbeat stays good, in milliseconds. */
  ttl: number;
}

/** Who has been heard in a room, keyed by pubkey. */
export type PresenceMap = Record<string, PresenceEntry>;

interface PresencePayload {
  at?: unknown;
  leaving?: unknown;
  request?: unknown;
  ttl?: unknown;
}

/** A heartbeat, read as far as its reader needs it. */
export interface ParsedPresence {
  /** The sender's own clock in milliseconds, used only to order that sender's messages. */
  sentAt?: number;
  leaving: boolean;
  request: boolean;
  /** How long this heartbeat stays good, from the sender's claim or the default. */
  ttl: number;
}

/** Read a decrypted heartbeat. Undefined when it is not an object at all. */
export function parsePresence(value: unknown): ParsedPresence | undefined {
  if (!value || typeof value !== "object") return undefined;
  const payload = value as PresencePayload;
  const sentAt = typeof payload.at === "number" && Number.isFinite(payload.at) ? payload.at : undefined;
  const claimed = payload.ttl;
  const ttl = typeof claimed === "number" && Number.isFinite(claimed)
    ? Math.min(MAX_PRESENCE_TTL_MS, Math.max(MIN_PRESENCE_TTL_MS, claimed))
    : PRESENCE_TTL_MS;
  return { sentAt, leaving: payload.leaving === true, request: payload.request === true, ttl };
}

/** Whether one member's heartbeat is still inside the window its sender promised. */
export function isPresenceFresh(entry: PresenceEntry | undefined, now: number): boolean {
  return !!entry && now - entry.receivedAt <= entry.ttl;
}

/**
 * The members still inside their own window, in the order they were heard. Membership is checked
 * again here, because someone removed from the room can still have a heartbeat in flight.
 */
export function freshPresence(presence: PresenceMap, now: number, members?: string[]): string[] {
  return Object.entries(presence)
    .filter(([pubkey, entry]) => isPresenceFresh(entry, now) && (!members || members.includes(pubkey)))
    .map(([pubkey]) => pubkey);
}

/**
 * Who in this room has the room open, as a map from pubkey to the heartbeat last heard from them.
 * Listening costs nothing to sign, so this works on any screen, including the app shell.
 * Heartbeats travel on Ostrify's own relays, which every Ostrify account reads. Only members can
 * decrypt them, and only members are counted.
 */
export function useRoomPresenceFeed(
  room: ListeningRoom,
  enabled: boolean,
  options: { onRequest?: () => void; onConnected?: () => void } = {},
): PresenceMap {
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const { user } = useCurrentUser();
  const [seen, setSeen] = useState<PresenceMap>({});
  const membersRef = useRef(new Set(room.details.members));
  membersRef.current = new Set(room.details.members);
  const selfRef = useRef(user?.pubkey ?? "");
  selfRef.current = user?.pubkey ?? "";
  const onRequestRef = useRef(options.onRequest);
  onRequestRef.current = options.onRequest;
  const onConnectedRef = useRef(options.onConnected);
  onConnectedRef.current = options.onConnected;
  /**
   * When each member last said goodbye, by the `at` on the note they sent. A heartbeat that was
   * signed before that goodbye can still reach this page from a slower relay, and it must not put a
   * member who has left back into the count.
   */
  const left = useRef<Record<string, number>>({});
  const relayKey = appWriteRelays(config).join("|");

  useEffect(() => {
    setSeen({});
    left.current = {};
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
        const presence = parsePresence(decryptForRoom<unknown>(room.key, event.content));
        if (!presence) return;
        if (presence.leaving) {
          if (presence.sentAt !== undefined) {
            left.current[event.pubkey] = Math.max(left.current[event.pubkey] ?? 0, presence.sentAt);
          }
          setSeen(current => {
            if (!(event.pubkey in current)) return current;
            const next = { ...current };
            delete next[event.pubkey];
            return next;
          });
          return;
        }
        const saidGoodbyeAt = left.current[event.pubkey];
        if (presence.sentAt !== undefined && saidGoodbyeAt !== undefined) {
          // Anything signed before the goodbye is a late delivery, not a return.
          if (presence.sentAt <= saidGoodbyeAt) return;
          delete left.current[event.pubkey];
        }
        // A page that has just opened asks the room to speak up, and its ask counts as presence too.
        setSeen(current => ({ ...current, [event.pubkey]: { receivedAt: Date.now(), ttl: presence.ttl } }));
        if (presence.request && event.pubkey !== selfRef.current) onRequestRef.current?.();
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
 * Tell the room we are here. Sends a heartbeat once the page is listening and every few seconds after
 * that, and a short "leaving" note when the page closes, so others drop us from the count at once.
 */
export function usePresenceHeartbeat(room: ListeningRoom, enabled: boolean): PresenceActions {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  // A remote signer may prompt for every event, so an account behind one beats rarely and claims a
  // longer window. Readers honour that claim, so the member stays visible between slow beats.
  const remoteSigner = useNostrLogin().logins[0]?.type === "bunker";
  const heartbeat = remoteSigner ? PRESENCE_REMOTE_HEARTBEAT_MS : PRESENCE_HEARTBEAT_MS;
  const ttl = remoteSigner ? PRESENCE_REMOTE_TTL_MS : PRESENCE_TTL_MS;
  const latest = useRef({ room, user, config, ttl });
  latest.current = { room, user, config, ttl };
  const active = enabled && !!user?.signer.nip44 && room.details.members.includes(user.pubkey);
  const activeRef = useRef(active);
  activeRef.current = active;
  const lastSent = useRef(0);
  const lastReply = useRef(0);
  const lastRequest = useRef(0);

  const send = useCallback((extra: { leaving?: true; request?: true } = {}) => {
    const { room: current, user: signedIn, config: appConfig, ttl: claimed } = latest.current;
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
      // The window travels with the beat, so a slow signer and a fast one can share the room.
      payload: { at: Date.now(), ttl: claimed, ...extra },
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
    // be listening before others answer, or their replies would be missed. The second, a couple of
    // seconds later, also settles the handover between the room page and the app shell, whose leaving
    // note and first heartbeat can cross.
    const settle = window.setTimeout(() => send(), 2_500);
    const timer = window.setInterval(() => send(), heartbeat);
    // Mobile browsers suspend the page in the background, so the interval does not run. Returning to the
    // app sends a heartbeat at once, instead of letting the host think nobody is listening.
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastSent.current < Math.max(10_000, Math.min(30_000, heartbeat / 3))) return;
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
  }, [active, heartbeat, nostr, send]);

  return { announce, request };
}

/** Presence for the room page: listens for others, tells them we are here, and asks on arrival. */
export function useRoomPresence(room: ListeningRoom, enabled: boolean): PresenceMap {
  const { announce, request } = usePresenceHeartbeat(room, enabled);
  return useRoomPresenceFeed(room, enabled, { onRequest: announce, onConnected: request });
}
