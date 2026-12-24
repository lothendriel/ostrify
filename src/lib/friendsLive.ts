import { verifyEvent } from "nostr-tools";
import type { RoomInvite, RoomTrack } from "@/hooks/useListeningRooms";
import { isRoomKey } from "@/lib/listeningRoom";
import { parseMeshEvent, type NostrEventLike } from "@/lib/roomRtc";

/**
 * Ephemeral kind for friend link signaling (WebRTC offers, answers and ICE). Friends are not in a
 * room, so this is separate from the room signal kind. Signals are NIP-44 encrypted to the friend.
 */
export const FRIENDS_LIVE_SIGNAL_KIND = 27396;
/** Topic tag on friend signaling events, so events from other apps on the same kind are ignored. */
export const FRIENDS_LIVE_TOPIC = "ostrify-friends-live";
/** Most friend links one account opens at once. Each link costs a few signer events to set up. */
export const MAX_FRIEND_LINKS = 12;
/**
 * Most friend links an account behind a remote signer opens at once. Remote signers may ask for
 * approval on every signature, so links stay rare and open only from the friends panel.
 */
export const MAX_REMOTE_FRIEND_LINKS = 4;
/** Longest invite push sent over a live link. Bigger invites are still delivered as gift wraps. */
export const MAX_PUSHED_INVITE_CHARS = 14_000;

const HEX = /^[0-9a-f]{64}$/;
const ROOM_ID = /^[0-9a-f]{24}$/;
const MAX_QUEUE = 30;
const MAX_MEMBERS = 50;

function isHex(value: unknown): value is string {
  return typeof value === "string" && HEX.test(value);
}

function shortText(value: unknown, max: number): string | undefined {
  return typeof value === "string" ? value.slice(0, max) : undefined;
}

function httpUrl(value: unknown, max = 2000): string | undefined {
  return typeof value === "string" && value.length <= max && /^https?:\/\//i.test(value) ? value : undefined;
}

/** Validate a pushed track. Only the fields the room player needs are kept. */
export function parseFriendPushTrack(value: unknown): RoomTrack | undefined {
  if (!value || typeof value !== "object") return undefined;
  const t = value as Record<string, unknown>;
  const id = shortText(t.id, 400);
  const url = httpUrl(t.url);
  const title = shortText(t.title, 400);
  if (!id || !url || title === undefined) return undefined;
  const fallbackUrls = Array.isArray(t.fallbackUrls)
    ? t.fallbackUrls.map(item => httpUrl(item)).filter((item): item is string => !!item).slice(0, 5)
    : undefined;
  return {
    id,
    url,
    title,
    artist: shortText(t.artist, 400),
    artistId: shortText(t.artistId, 400),
    artistPubkey: isHex(t.artistPubkey) ? t.artistPubkey : undefined,
    album: shortText(t.album, 400),
    image: httpUrl(t.image),
    duration: typeof t.duration === "number" && Number.isFinite(t.duration) ? t.duration : undefined,
    mimeType: shortText(t.mimeType, 100),
    source: shortText(t.source, 40) as RoomTrack["source"],
    kind: (shortText(t.kind, 20) ?? "music") as RoomTrack["kind"],
    pubkey: isHex(t.pubkey) ? t.pubkey : "",
    topics: Array.isArray(t.topics) ? t.topics.filter((item): item is string => typeof item === "string").slice(0, 12) : [],
    createdAt: typeof t.createdAt === "number" && Number.isFinite(t.createdAt) ? t.createdAt : 0,
    fallbackUrls,
  };
}

/** A room invite pushed over a live friend link. Checked again by the receiver before it is shown. */
export interface FriendInvitePush {
  roomId: string;
  host: string;
  key: string;
  title: string;
  track: RoomTrack;
  queue: RoomTrack[];
  queueVersion?: number;
  members: string[];
  createdAt: number;
}

/** Shrink a readable invite into the push shape. Undefined when the invite is not well formed. */
export function friendInvitePushFromInvite(invite: RoomInvite): FriendInvitePush | undefined {
  if (!ROOM_ID.test(invite.roomId) || !isHex(invite.host) || !isRoomKey(invite.key)) return undefined;
  const track = parseFriendPushTrack(invite.track);
  if (!track) return undefined;
  const queue = invite.queue.map(parseFriendPushTrack).filter((item): item is RoomTrack => !!item).slice(0, MAX_QUEUE);
  return {
    roomId: invite.roomId,
    host: invite.host,
    key: invite.key,
    title: invite.title.slice(0, 200),
    track,
    queue: queue.length ? queue : [track],
    queueVersion: typeof invite.queueVersion === "number" && Number.isFinite(invite.queueVersion) ? invite.queueVersion : undefined,
    members: invite.members.filter(isHex).slice(0, MAX_MEMBERS),
    createdAt: invite.createdAt,
  };
}

/**
 * Trust gate for a pushed invite: the sender must be a mutual friend, must be the room's host, and
 * the payload must be a well-formed invite that lists the host as a member.
 */
export function parseFriendInvitePush(value: unknown, from: string, friends: ReadonlySet<string>): FriendInvitePush | undefined {
  if (!friends.has(from) || !value || typeof value !== "object") return undefined;
  const p = value as Record<string, unknown>;
  if (typeof p.roomId !== "string" || !ROOM_ID.test(p.roomId)) return undefined;
  if (p.host !== from || typeof p.key !== "string" || !isRoomKey(p.key)) return undefined;
  if (typeof p.title !== "string" || typeof p.createdAt !== "number" || !Number.isFinite(p.createdAt)) return undefined;
  const track = parseFriendPushTrack(p.track);
  if (!track) return undefined;
  const queue = Array.isArray(p.queue)
    ? p.queue.map(parseFriendPushTrack).filter((item): item is RoomTrack => !!item).slice(0, MAX_QUEUE)
    : [];
  const members = Array.isArray(p.members) ? p.members.filter(isHex).slice(0, MAX_MEMBERS) : [];
  if (!members.includes(from)) return undefined;
  return {
    roomId: p.roomId,
    host: from,
    key: p.key,
    title: p.title.slice(0, 200),
    track,
    queue: queue.length ? queue : [track],
    queueVersion: typeof p.queueVersion === "number" && Number.isFinite(p.queueVersion) ? p.queueVersion : undefined,
    members,
    createdAt: p.createdAt,
  };
}

/** The invite shape the room list and room page read, built from a pushed invite. */
export function inviteFromFriendPush(push: FriendInvitePush): RoomInvite {
  return {
    id: `live-${push.roomId}`,
    from: push.host,
    createdAt: push.createdAt,
    roomId: push.roomId,
    host: push.host,
    key: push.key,
    title: push.title,
    track: push.track,
    queue: push.queue,
    queueVersion: push.queueVersion,
    members: push.members,
  };
}

/** Whether a push fits in one mesh message. Larger invites are left to the gift wrap. */
export function invitePushFits(push: FriendInvitePush): boolean {
  return JSON.stringify(push).length <= MAX_PUSHED_INVITE_CHARS;
}

/**
 * Trust gate for a pushed kind 30315 status: the sender must be a mutual friend, the event must be
 * that friend's music status, and its signature must verify.
 */
export function acceptFriendStatus(
  value: unknown,
  from: string,
  friends: ReadonlySet<string>,
  verify: (event: NostrEventLike) => boolean = event => verifyEvent(event),
): NostrEventLike | undefined {
  if (!friends.has(from)) return undefined;
  const event = parseMeshEvent(value);
  if (!event || event.kind !== 30315 || event.pubkey !== from) return undefined;
  if (!event.tags.some(([name, tagValue]) => name === "d" && tagValue === "music")) return undefined;
  if (event.content.length > 2000) return undefined;
  return verify(event) ? event : undefined;
}

/** Whether a NIP-38 status shows someone listening right now (non-empty and not expired). */
export function isLiveStatus(event: Pick<NostrEventLike, "content" | "tags"> | null | undefined, now = Date.now() / 1000): boolean {
  if (!event || !event.content.trim()) return false;
  const expiration = event.tags.find(([name]) => name === "expiration")?.[1];
  if (expiration === undefined) return true;
  return /^\d+$/.test(expiration) && Number(expiration) > now;
}

/**
 * Friend links this account should open. Live friends come first, then other friends when the panel
 * is open or this account is live. Only the higher pubkey opens a link, so the two sides never
 * offer at the same time.
 */
export function pickFriendLinks(options: {
  self: string;
  friends: readonly string[];
  liveFriends: ReadonlySet<string>;
  includeIdle: boolean;
  max?: number;
}): string[] {
  const { self, friends, liveFriends, includeIdle, max = MAX_FRIEND_LINKS } = options;
  if (!isHex(self)) return [];
  const seen = new Set<string>();
  const wanted: string[] = [];
  for (const friend of friends) {
    if (friend === self || !isHex(friend) || seen.has(friend)) continue;
    seen.add(friend);
    if (liveFriends.has(friend) || includeIdle) wanted.push(friend);
  }
  wanted.sort((a, b) => Number(liveFriends.has(b)) - Number(liveFriends.has(a)) || (a < b ? -1 : a > b ? 1 : 0));
  return wanted.filter(friend => self > friend).slice(0, max);
}

// --- Own status store -------------------------------------------------------------------------
// The signed status is kept here because the status sync component owns publishing, while the live
// friend links need to send the latest status when a friend connects and push changes as they happen.

let ownStatus: { pubkey: string; event: NostrEventLike } | undefined;
const ownStatusListeners = new Set<(pubkey: string, event: NostrEventLike | null) => void>();

/** Remember the account's latest signed status (a clearing status included) and tell live links. */
export function noteOwnStatus(pubkey: string, event: NostrEventLike | null): void {
  ownStatus = event ? { pubkey, event } : undefined;
  for (const listener of [...ownStatusListeners]) listener(pubkey, event);
}

/** The account's latest signed status, or null when none was published this session. */
export function getOwnStatus(pubkey: string): NostrEventLike | null {
  return ownStatus?.pubkey === pubkey ? ownStatus.event : null;
}

/** Listen for own status changes. Returns an unsubscribe function. */
export function subscribeOwnStatus(listener: (pubkey: string, event: NostrEventLike | null) => void): () => void {
  ownStatusListeners.add(listener);
  return () => {
    ownStatusListeners.delete(listener);
  };
}

// --- Invite push registry ---------------------------------------------------------------------
// Invites are sent from the listening rooms hook, while the live friend links live in the app
// layout. The layout registers a sender here; sending an invite pushes over a live link when one
// is open and falls back to the gift wrap otherwise.

type FriendInviteSender = (recipient: string, invite: RoomInvite) => boolean;
const inviteSenders = new Set<FriendInviteSender>();

/** Register a way to push an invite to a connected friend. Returns an unregister function. */
export function registerFriendInviteSender(sender: FriendInviteSender): () => void {
  inviteSenders.add(sender);
  return () => {
    inviteSenders.delete(sender);
  };
}

/** Push an invite over a live friend link when one is open. Returns true when it was sent. */
export function pushFriendInvite(recipient: string, invite: RoomInvite): boolean {
  for (const sender of [...inviteSenders]) {
    try {
      if (sender(recipient, invite)) return true;
    } catch {
      // A failed push must never block the gift wrap.
    }
  }
  return false;
}
