import { useCallback, useEffect, useRef, useState } from "react";
import { useNostr } from "@nostrify/react";
import { verifyEvent } from "nostr-tools";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import type { ListeningRoom } from "@/hooks/useListeningRooms";
import { decryptForRoom, ROOM_KIND } from "@/lib/listeningRoom";
import { appWriteRelays, beatWaitMs, noteSignedBeat, ROOM_PRESENCE_KIND, sendLiveRoomEvent, subscribeLive } from "@/lib/roomLiveChannel";
import { REMOTE_SIGNER_BEAT_MS, useRemoteSigner } from "@/lib/remoteSigner";
import { useRoomMeshFor } from "@/contexts/roomMeshState";
import type { RoomMeshState } from "@/hooks/useRoomMesh";
import type { RoomMeshMessage } from "@/lib/roomRtc";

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
export const PRESENCE_REMOTE_HEARTBEAT_MS = REMOTE_SIGNER_BEAT_MS;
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
/** Remote signers: asks are spaced further apart, so each one is not a fresh approval. */
const PRESENCE_REMOTE_REQUEST_COOLDOWN_MS = 2 * 60_000;
/** The first beat after a page starts listening waits this long, so the handover and subscription settle. */
const JOIN_BEAT_DELAY_MS = 2_500;
/**
 * Remote signers: two beats from one account closer together than this are one approval's worth. The
 * page's join, its settle, and a return from the background land inside this window and merge.
 */
const PRESENCE_REMOTE_MIN_SPACING_MS = 30_000;
/** Remote signers: a catch-up on return is sent only when the last beat is older than this. */
const PRESENCE_REMOTE_CATCH_UP_MS = 5 * 60_000;
/**
 * A Nostr beat that arrives shortly after the same member was heard on the live channel is their
 * own fallback/mirror copy, not proof that they are Nostr-only. It is much shorter than a heartbeat
 * interval, so a genuine fallback is still recognized on its next beat.
 */
const LIVE_HEARD_RECENT_MS = 15_000;
/**
 * How long an unmarked Nostr beat waits before marking its sender as Nostr-only, so a live copy
 * of the same beat that arrives after it can cancel it. Shorter than a second, so a real fallback is
 * still recognized promptly.
 */
const NOSTR_ONLY_CONFIRM_MS = 500;

/** Which path a presence message travelled: the shared live room/mesh, or ephemeral Nostr events. */
export type PresenceVia = "live" | "nostr";

/** What one page can tell the room about itself. */
export interface PresenceActions {
  /**
   * Answer a page that has just opened. Spaced out, so a burst of asks costs one signature. A request
   * heard over Nostr is answered over Nostr too, because its sender may not be connected to the live room.
   */
  announce: (via?: PresenceVia) => void;
  /** Ask the room to announce itself, for a page that has just started listening. */
  request: () => void;
  /** A member was heard over Nostr with a declared `ttl`, or `null` when they left. */
  noteNostrPeer: (pubkey: string, ttl: number | null) => void;
}

/** Extra behavior the presence heartbeat offers to the feed that shares its room. */
export interface PresenceHeartbeatOptions {
  /** Called locally when this page sends a beat or goodbye, so it never waits for its own echo. */
  onLocalPresence?: (presence: ParsedPresence) => void;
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
  reply?: unknown;
  mirror?: unknown;
}

/** A heartbeat, read as far as its reader needs it. */
export interface ParsedPresence {
  /** The sender's own clock in milliseconds, used only to order that sender's messages. */
  sentAt?: number;
  leaving: boolean;
  request: boolean;
  /** Whether this is an answer sent over Nostr to a member who cannot hear the live room. */
  reply: boolean;
  /** Whether this live beat was also copied to Nostr for a Nostr-only member. */
  mirror: boolean;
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
  return {
    sentAt,
    leaving: payload.leaving === true,
    request: payload.request === true,
    reply: payload.reply === true,
    mirror: payload.mirror === true,
    ttl,
  };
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

/** Callbacks the presence feed uses to coordinate with the page's heartbeat. */
export interface PresenceFeedOptions {
  /** Another page asked who is here, over the live room/mesh or over Nostr. */
  onRequest?: (via: PresenceVia) => void;
  /** The subscription is ready; ask the room who is here. */
  onConnected?: () => void;
  /** A member was heard over Nostr with a declared `ttl`, or `null` when they left. */
  onNostrPeer?: (pubkey: string, ttl: number | null) => void;
}

function useRoomPresenceFeedState(
  room: ListeningRoom,
  enabled: boolean,
  options: PresenceFeedOptions = {},
): { presence: PresenceMap; applyLocalPresence: (presence: ParsedPresence) => void } {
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
  const onNostrPeerRef = useRef(options.onNostrPeer);
  onNostrPeerRef.current = options.onNostrPeer;
  const applyLocalPresence = useCallback((presence: ParsedPresence) => {
    const self = selfRef.current;
    if (!self) return;
    if (presence.leaving) {
      setSeen(current => {
        if (!(self in current)) return current;
        const next = { ...current };
        delete next[self];
        return next;
      });
      return;
    }
    setSeen(current => ({ ...current, [self]: { receivedAt: Date.now(), ttl: presence.ttl } }));
  }, []);
  /**
   * When each member last said goodbye, by the `at` on the note they sent. A heartbeat that was
   * signed before that goodbye can still reach this page from a slower relay, and it must not put a
   * member who has left back into the count.
   */
  const left = useRef<Record<string, number>>({});
  /** When each member was last heard on the live channel, so their Nostr copy is not mistaken for fallback. */
  const liveHeard = useRef<Map<string, { heardAt: number; sentAt?: number }>>(new Map());
  /** Unmarked Nostr beats waiting briefly to see whether a live copy of the same beat arrives. */
  const nostrPending = useRef<Map<string, { timer: number; ttl: number }>>(new Map());
  const cancelNostrPending = useCallback((pubkey?: string) => {
    if (pubkey !== undefined) {
      const entry = nostrPending.current.get(pubkey);
      if (!entry) return;
      window.clearTimeout(entry.timer);
      nostrPending.current.delete(pubkey);
      return;
    }
    for (const { timer } of nostrPending.current.values()) window.clearTimeout(timer);
    nostrPending.current.clear();
  }, []);
  const relayKey = appWriteRelays(config).join("|");
  const meshRef = useRef<RoomMeshState | undefined>(undefined);
  meshRef.current = useRoomMeshFor(room.id);
  const meshActive = meshRef.current?.active ?? false;
  const meshLive = meshRef.current?.liveActive ?? false;
  const meshTransport = meshActive || meshLive;

  useEffect(() => {
    const mesh = meshRef.current;
    if (!enabled || !meshTransport || !mesh) return;
    return mesh.onMessage((from, msg) => {
      if (msg.t !== "presence" || msg.pubkey !== from) return;
      if (!membersRef.current.has(from)) return;
      const presence = parsePresence(msg);
      if (!presence) return;
      if (presence.leaving) {
        if (presence.sentAt !== undefined) left.current[from] = Math.max(left.current[from] ?? 0, presence.sentAt);
        liveHeard.current.delete(from);
        cancelNostrPending(from);
        if (from !== selfRef.current) onNostrPeerRef.current?.(from, null);
        setSeen(current => {
          if (!(from in current)) return current;
          const next = { ...current };
          delete next[from];
          return next;
        });
        return;
      }
      const saidGoodbyeAt = left.current[from];
      if (presence.sentAt !== undefined && saidGoodbyeAt !== undefined) {
        if (presence.sentAt <= saidGoodbyeAt) return;
        delete left.current[from];
      }
      // A live copy means any unmarked Nostr copy that arrived first was not evidence of a fallback.
      cancelNostrPending(from);
      liveHeard.current.set(from, { heardAt: Date.now(), sentAt: presence.sentAt });
      setSeen(current => ({ ...current, [from]: { receivedAt: Date.now(), ttl: presence.ttl } }));
      if (presence.request && from !== selfRef.current) onRequestRef.current?.("live");
    });
  }, [enabled, meshTransport, cancelNostrPending]);

  // When the encrypted Worker live channel comes up, ask the room who is here.
  useEffect(() => {
    if (!enabled || !meshLive) return;
    onConnectedRef.current?.();
  }, [enabled, meshLive]);

  useEffect(() => {
    setSeen({});
    left.current = {};
    liveHeard.current.clear();
    cancelNostrPending();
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
          liveHeard.current.delete(event.pubkey);
          cancelNostrPending(event.pubkey);
          if (event.pubkey !== selfRef.current) onNostrPeerRef.current?.(event.pubkey, null);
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
        if (event.pubkey !== selfRef.current) {
          // Only an unmarked, non-reply beat heard away from the live channel proves its sender is on
          // Nostr only. Reusing the `at` of their last live beat marks a copy; otherwise the brief wait
          // lets a live copy that arrives after it cancel it.
          const live = liveHeard.current.get(event.pubkey);
          const sameAsLiveBeat = presence.sentAt !== undefined && live?.sentAt === presence.sentAt;
          const heardLiveRecently = live !== undefined && Date.now() - live.heardAt <= LIVE_HEARD_RECENT_MS;
          if (!presence.reply && !presence.mirror && !sameAsLiveBeat && !heardLiveRecently) {
            // Wait a moment for the live copy of the same beat, so classification does not depend on order.
            cancelNostrPending(event.pubkey);
            const ttl = presence.ttl;
            const timer = window.setTimeout(() => {
              nostrPending.current.delete(event.pubkey);
              if (!membersRef.current.has(event.pubkey)) return;
              onNostrPeerRef.current?.(event.pubkey, ttl);
            }, NOSTR_ONLY_CONFIRM_MS);
            nostrPending.current.set(event.pubkey, { timer, ttl });
          } else if (sameAsLiveBeat || heardLiveRecently) {
            cancelNostrPending(event.pubkey);
          }
          if (presence.request) onRequestRef.current?.("nostr");
        }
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
      cancelNostrPending();
      window.clearTimeout(fallback);
      controller.abort();
    };
  }, [enabled, room.id, room.host, room.key, nostr, relayKey, cancelNostrPending]);

  return { presence: seen, applyLocalPresence };
}

/**
 * Who in this room has the room open. Listening costs nothing to sign, so this works on any screen,
 * including the app shell. Heartbeats travel on Ostrify's own relays, which every Ostrify account
 * reads. Only members can decrypt them, and only members are counted.
 */
export function useRoomPresenceFeed(
  room: ListeningRoom,
  enabled: boolean,
  options: PresenceFeedOptions = {},
): PresenceMap {
  return useRoomPresenceFeedState(room, enabled, options).presence;
}

/**
 * Tell the room we are here. One scheduler sends every beat (the join ask, the settle after a handover,
 * the answer to a new page's ask, and the periodic beat), so a burst of them costs one signature. A
 * short "leaving" note is sent when the page closes, so others drop us from the count at once.
 *
 * The app shell runs this for a followed room while the member browses elsewhere. The room page and the
 * shell never both beat for the same room: the shell stands down while that room's page is open
 * (MemberRoomFollowing passes `enabled = !onRoomPage`), so only one of them is ever active.
 */
export function usePresenceHeartbeat(
  room: ListeningRoom,
  enabled: boolean,
  options: PresenceHeartbeatOptions = {},
): PresenceActions {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const onLocalPresenceRef = useRef(options.onLocalPresence);
  onLocalPresenceRef.current = options.onLocalPresence;
  // A remote signer may prompt for every event, so an account behind one beats rarely and claims a
  // longer window. Readers honour that claim, so the member stays visible between slow beats.
  // Local keys and extensions keep their timings on every screen.
  const remoteSigner = useRemoteSigner();
  const heartbeat = remoteSigner ? PRESENCE_REMOTE_HEARTBEAT_MS : PRESENCE_HEARTBEAT_MS;
  const ttl = remoteSigner ? PRESENCE_REMOTE_TTL_MS : PRESENCE_TTL_MS;
  const requestCooldown = remoteSigner ? PRESENCE_REMOTE_REQUEST_COOLDOWN_MS : PRESENCE_REQUEST_COOLDOWN_MS;
  const latest = useRef({ room, user, config, ttl });
  latest.current = { room, user, config, ttl };
  const active = enabled && !!user?.signer.nip44 && room.details.members.includes(user.pubkey);
  const activeRef = useRef(active);
  activeRef.current = active;
  const pubkeyRef = useRef(user?.pubkey ?? "");
  pubkeyRef.current = user?.pubkey ?? "";
  const meshRef = useRef<RoomMeshState | undefined>(undefined);
  meshRef.current = useRoomMeshFor(room.id);
  const lastSent = useRef(0);
  /** Replies are spaced per path, so a free live answer never blocks a Nostr answer for a fallback member. */
  const lastReply = useRef<Record<PresenceVia, number>>({ live: 0, nostr: 0 });
  const lastRequest = useRef(0);
  /**
   * Members heard over Nostr whose window has not run out. While any is tracked, our beats are also
   * signed on Nostr so a page that cannot use the live room still sees us come and go.
   */
  const nostrPeers = useRef<Map<string, number>>(new Map());
  /** The one beat waiting to go out, if any. Joins, settles, and requests that arrive meanwhile merge into it. */
  const pending = useRef<{ timer: number; request: boolean; via: PresenceVia } | null>(null);

  const hasNostrPeers = useCallback(() => {
    const peers = nostrPeers.current;
    const now = Date.now();
    for (const [peer, until] of peers) if (until <= now) peers.delete(peer);
    return peers.size > 0;
  }, []);

  const send = useCallback((extra: { leaving?: true; request?: true } = {}, via: PresenceVia = "live") => {
    const { room: current, user: signedIn, config: appConfig, ttl: claimed } = latest.current;
    if (!signedIn?.signer.nip44) return;
    const at = Date.now();
    lastSent.current = at;
    const replyToNostr = via === "nostr";
    // This page counts itself as listening without waiting for its own event to come back from a relay.
    onLocalPresenceRef.current?.({
      sentAt: at,
      leaving: extra.leaving === true,
      request: extra.request === true,
      reply: replyToNostr,
      mirror: false,
      ttl: claimed,
    });
    // Prefer the encrypted Worker live channel; also broadcast over the mesh when direct peers are
    // connected, and fall back to signed Nostr when the live channel did not take it. A request heard
    // over Nostr is answered over Nostr too (and still shared live when possible, so one merged
    // response can serve both), and beats mirror to Nostr while a Nostr-only member listens. Marked
    // mirrored beats keep live peers from mistaking the copy for a sign that we are Nostr-only.
    const meshNow = meshRef.current;
    const mirroring = hasNostrPeers();
    const baseMessage = {
      t: "presence" as const,
      pubkey: signedIn.pubkey,
      at,
      ...(extra.leaving ? { leaving: true } : {}),
      ...(extra.request ? { request: true } : {}),
      ttl: claimed,
      ...(replyToNostr ? { reply: true } : {}),
    };
    const message: RoomMeshMessage = mirroring ? { ...baseMessage, mirror: true } : baseMessage;
    const viaWorker = meshNow?.sendLive(message) ?? false;
    // A live-channel beat mirrored to Nostr carries the mark; a genuine fallback does not.
    const mirrored = viaWorker && mirroring;
    if (meshNow?.active) meshNow.broadcast(mirrored ? message : baseMessage);
    if (viaWorker && !replyToNostr && !mirroring) return;
    noteSignedBeat(signedIn.pubkey);
    void sendLiveRoomEvent({
      nostr,
      relays: appWriteRelays(appConfig),
      signEvent: template => signedIn.signer.signEvent(template),
      roomKey: current.key,
      host: current.host,
      roomId: current.id,
      kind: ROOM_PRESENCE_KIND,
      // The window travels with the beat, so a slow signer and a fast one can share the room.
      payload: {
        at,
        ttl: claimed,
        ...extra,
        ...(replyToNostr ? { reply: true } : {}),
        ...(mirrored ? { mirror: true } : {}),
      },
      alt: "Ostrify Party Room presence",
    }).catch(() => { /* A missed heartbeat is covered by the next one. */ });
  }, [hasNostrPeers, nostr]);

  /**
   * Queue one beat `delay` ms from now. A beat already waiting absorbs this one (its request flag is
   * merged), so a join, its settle, and a return from the background cost one signature.
   * A remote signer's beat waits until its account's last room beat is far enough back, so presence
   * and playback never stack approvals. Local signers are never delayed by this.
   */
  const schedule = useCallback((request: boolean, delay: number, via: PresenceVia = "live") => {
    if (!activeRef.current) return;
    if (pending.current) {
      pending.current.request ||= request;
      // A pending live beat that can also answer a Nostr request must go to Nostr when it fires.
      if (via === "nostr") pending.current.via = "nostr";
      return;
    }
    const wait = remoteSigner ? Math.max(delay, beatWaitMs(pubkeyRef.current, PRESENCE_REMOTE_MIN_SPACING_MS)) : delay;
    const entry = { timer: 0, request, via };
    pending.current = entry;
    entry.timer = window.setTimeout(() => {
      pending.current = null;
      send(entry.request ? { request: true } : {}, entry.via);
    }, wait);
  }, [remoteSigner, send]);

  /** Another page has just opened and cannot see anyone yet, so answer it. */
  const announce = useCallback((via: PresenceVia = "live") => {
    if (!activeRef.current) return;
    const now = Date.now();
    if (now - lastReply.current[via] < PRESENCE_REPLY_COOLDOWN_MS) return;
    lastReply.current[via] = now;
    // Answers go out at once, as they always have. A remote signer's answer still waits its spacing.
    schedule(false, 0, via);
  }, [schedule]);

  /** A member heard over Nostr needs our beats mirrored there, and an answer the first time we hear them. */
  const noteNostrPeer = useCallback((peer: string, claimedTtl: number | null) => {
    if (claimedTtl === null) {
      nostrPeers.current.delete(peer);
      return;
    }
    if (!activeRef.current || !peer || peer === pubkeyRef.current) return;
    const now = Date.now();
    const peers = nostrPeers.current;
    for (const [key, until] of peers) if (until <= now) peers.delete(key);
    const known = peers.has(peer);
    // Keep mirroring a little past their claimed window so a slow relay or missed beat does not drop them early.
    peers.set(peer, now + claimedTtl + 5_000);
    if (!known) announce("nostr");
  }, [announce]);

  /** We have just subscribed, so ask the room who is here instead of waiting for the next heartbeat. */
  const request = useCallback(() => {
    if (!activeRef.current) return;
    if (Date.now() - lastRequest.current < requestCooldown) return;
    lastRequest.current = Date.now();
    // The ask goes out after the subscription has settled; for a local key it is sent at once, as before.
    schedule(true, remoteSigner ? JOIN_BEAT_DELAY_MS : 0);
  }, [schedule, requestCooldown, remoteSigner]);

  useEffect(() => {
    if (!active) return;
    nostrPeers.current.clear();
    // The first beat is the "who is here?" ask. It waits a moment, so the page is listening before others
    // answer, and the handover from the room page or the shell is settled: the other page's leaving note
    // can arrive after this one's first beat, and a later beat is what puts this page back in the count.
    // Asks that arrive meanwhile merge into this one beat.
    schedule(false, JOIN_BEAT_DELAY_MS);
    const timer = window.setInterval(() => {
      // A remote signer's account is not refreshed while the tab is hidden; returning sends one beat.
      if (remoteSigner && document.visibilityState !== "visible") return;
      schedule(false, 0);
    }, heartbeat);
    // Mobile browsers suspend the page in the background, so the interval does not run. Returning to the
    // app sends a heartbeat at once, instead of letting the host think nobody is listening. A remote
    // signer only catches up when its last beat is old enough to have expired at the host.
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      const threshold = remoteSigner ? PRESENCE_REMOTE_CATCH_UP_MS : Math.max(10_000, Math.min(30_000, heartbeat / 3));
      if (Date.now() - lastSent.current < threshold) return;
      schedule(false, 0);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
      if (pending.current) {
        window.clearTimeout(pending.current.timer);
        pending.current = null;
      }
      // Only a page that is closing says goodbye. A page that just stopped announcing because another
      // part of the app took over (the shell while the host browses) must not remove itself.
      if (activeRef.current) send({ leaving: true });
    };
  }, [active, heartbeat, remoteSigner, nostr, send, schedule]);

  return { announce, request, noteNostrPeer };
}

/** Presence for the room page: listens for others, tells them we are here, and asks on arrival. */
export function useRoomPresence(room: ListeningRoom, enabled: boolean): PresenceMap {
  const applyLocalRef = useRef<(presence: ParsedPresence) => void>(() => {});
  const { announce, request, noteNostrPeer } = usePresenceHeartbeat(room, enabled, {
    onLocalPresence: presence => applyLocalRef.current(presence),
  });
  const { presence, applyLocalPresence } = useRoomPresenceFeedState(room, enabled, {
    onRequest: via => announce(via),
    onConnected: request,
    onNostrPeer: noteNostrPeer,
  });
  applyLocalRef.current = applyLocalPresence;
  return presence;
}
