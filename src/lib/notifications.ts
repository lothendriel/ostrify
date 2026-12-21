import { verifyEvent } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import { decodeBolt11 } from '@/lib/bolt11';
import { BLOCKLIST_ID, parseBlocklistEvent, type BlocklistAction } from '@/lib/artistBlocklist';
import { TAKEDOWN_LIST_ID, parseTakedownEvent } from '@/lib/audiobookTakedowns';
import { ROOM_APP_TAG } from '@/lib/listeningRoom';

export const NOTIFICATION_STORE_PREFIX = 'ostrify-device-notifications-v2:';
export const LEGACY_NOTIFICATION_STORE_PREFIX = 'ostrify-device-notifications-v1:';

const HEX = /^[0-9a-f]{64}$/;
const TUNIVERSE_FEED_URL = /^https:\/\/podcastindex\.org\/podcast\/([1-9]\d{0,11})$/;
/** Follow-set ids Ostrify counts as follows; also read by the notification bell. */
export const OSTRIFY_FOLLOW_SET_IDS = ['ostrify-artists', 'ostrify-people'];
const FOLLOW_SET_IDS = OSTRIFY_FOLLOW_SET_IDS;
const NOTIFICATION_LIMIT = 100;
const KNOWN_ZAP_LIMIT = 200;
const MODERATION_SEEN_LIMIT = 1000;
const ZAP_MESSAGE_LIMIT = 140;

export type NotificationType = 'follow' | 'room-live' | 'zap' | 'release' | 'moderation';

interface BaseNotification {
  id: string;
  createdAt: number;
  read: boolean;
}

export interface FollowNotification extends BaseNotification {
  type: 'follow';
  pubkey: string;
}

export interface RoomLiveNotification extends BaseNotification {
  type: 'room-live';
  host: string;
  roomId: string;
}

export interface ZapNotification extends BaseNotification {
  type: 'zap';
  sender?: string;
  sats: number;
  message?: string;
}

export interface ReleaseNotification extends BaseNotification {
  type: 'release';
  feedId: string;
  feedTitle: string;
}

export type ModerationList = 'artists' | 'audiobooks';

export interface ModerationNotification extends BaseNotification {
  type: 'moderation';
  list: ModerationList;
  action: BlocklistAction;
  subject: string;
  moderator: string;
  at: number;
}

export type AppNotification =
  | FollowNotification
  | RoomLiveNotification
  | ZapNotification
  | ReleaseNotification
  | ModerationNotification;

export interface NotificationStore {
  /** Follow notifications were seeded, so only later followers notify. */
  initialized: boolean;
  knownFollowers: string[];
  notifications: AppNotification[];
  /** Room address (`host:roomId`) -> created_at of the live record already seen. */
  roomLiveSeen: Record<string, number>;
  roomsInitialized: boolean;
  /** Zap receipts created after this time notify; null until the first check. */
  zapSince: number | null;
  knownZaps: string[];
  /** Tuniverse feed id -> newest item publish time already seen. */
  feedNewest: Record<string, number>;
  feedsInitialized: boolean;
  /** `list|moderator|action|subject|at` keys of moderator list entries already seen. */
  moderationSeen: string[];
  moderationInitialized: boolean;
}

export function emptyNotificationStore(): NotificationStore {
  return {
    initialized: false,
    knownFollowers: [],
    notifications: [],
    roomLiveSeen: {},
    roomsInitialized: false,
    zapSince: null,
    knownZaps: [],
    feedNewest: {},
    feedsInitialized: false,
    moderationSeen: [],
    moderationInitialized: false,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isHex(value: unknown): value is string {
  return typeof value === 'string' && HEX.test(value);
}

function isBlocklistAction(value: unknown): value is BlocklistAction {
  return value === 'block' || value === 'unblock';
}

function parseNotification(value: unknown): AppNotification | undefined {
  if (!isRecord(value)) return undefined;
  const base = isPositiveInt(value.createdAt) && typeof value.read === 'boolean';
  if (!base || typeof value.id !== 'string' || !value.id) return undefined;
  const id = value.id.slice(0, 300);
  const createdAt = value.createdAt as number;
  const read = value.read as boolean;

  // Version 1 stored only follow notifications, without a type tag.
  const type: NotificationType | undefined = value.type === undefined ? 'follow' : value.type as NotificationType;
  switch (type) {
    case 'follow':
      return isHex(value.pubkey) ? { type, id, pubkey: value.pubkey, createdAt, read } : undefined;
    case 'room-live':
      return isHex(value.host) && typeof value.roomId === 'string' && value.roomId
        ? { type, id, host: value.host, roomId: value.roomId.slice(0, 300), createdAt, read }
        : undefined;
    case 'zap':
      return typeof value.sats === 'number' && Number.isFinite(value.sats) && value.sats >= 0 &&
        (value.sender === undefined || isHex(value.sender)) &&
        (value.message === undefined || typeof value.message === 'string')
        ? {
          type,
          id,
          sats: value.sats,
          ...(value.sender === undefined ? {} : { sender: value.sender }),
          ...(value.message === undefined ? {} : { message: value.message.slice(0, ZAP_MESSAGE_LIMIT) }),
          createdAt,
          read,
        }
        : undefined;
    case 'release':
      return typeof value.feedId === 'string' && value.feedId && typeof value.feedTitle === 'string'
        ? { type, id, feedId: value.feedId.slice(0, 20), feedTitle: value.feedTitle.slice(0, 200), createdAt, read }
        : undefined;
    case 'moderation':
      return (value.list === 'artists' || value.list === 'audiobooks') && isBlocklistAction(value.action) &&
        typeof value.subject === 'string' && value.subject && isHex(value.moderator) &&
        typeof value.at === 'number' && Number.isFinite(value.at)
        ? { type, id, list: value.list, action: value.action, subject: value.subject.slice(0, 300), moderator: value.moderator, at: value.at, createdAt, read }
        : undefined;
    default:
      return undefined;
  }
}

function parseNumberRecord(value: unknown, keyCheck: (key: string) => boolean): Record<string, number> {
  if (!isRecord(value)) return {};
  const entries = Object.entries(value).filter((entry): entry is [string, number] => keyCheck(entry[0]) && typeof entry[1] === 'number' && Number.isFinite(entry[1]) && entry[1] >= 0);
  return Object.fromEntries(entries);
}

/** Read a stored device notification store, including a legacy v1 store that only held follows. */
export function parseNotificationStore(raw: string | null): NotificationStore {
  const empty = emptyNotificationStore();
  if (!raw) return empty;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return empty;
  }
  if (!isRecord(value)) return empty;

  const knownFollowers = Array.isArray(value.knownFollowers) ? value.knownFollowers.filter(isHex) : [];
  const notifications = (Array.isArray(value.notifications) ? value.notifications : [])
    .map(parseNotification)
    .filter((item): item is AppNotification => !!item)
    .slice(0, NOTIFICATION_LIMIT);
  const roomLiveSeen = parseNumberRecord(value.roomLiveSeen, key => /^[0-9a-f]{64}:.+$/.test(key));
  const filterStrings = (input: unknown, limit: number): string[] =>
    Array.isArray(input) ? [...new Set(input.filter((item): item is string => typeof item === 'string'))].slice(-limit) : [];

  return {
    initialized: value.initialized === true,
    knownFollowers,
    notifications,
    roomLiveSeen,
    roomsInitialized: value.roomsInitialized === true,
    zapSince: typeof value.zapSince === 'number' && Number.isFinite(value.zapSince) ? value.zapSince : null,
    knownZaps: filterStrings(value.knownZaps, KNOWN_ZAP_LIMIT),
    feedNewest: parseNumberRecord(value.feedNewest, key => /^[1-9]\d{0,11}$/.test(key)),
    feedsInitialized: value.feedsInitialized === true,
    moderationSeen: filterStrings(value.moderationSeen, MODERATION_SEEN_LIMIT),
    moderationInitialized: value.moderationInitialized === true,
  };
}

/**
 * Add incoming notifications to the stored list: newest first, one entry per id, capped.
 * An id already stored keeps its stored entry, so its read state is not reset.
 */
export function mergeNotifications(existing: AppNotification[], incoming: AppNotification[]): AppNotification[] {
  const byId = new Map<string, AppNotification>();
  for (const item of [...existing, ...incoming]) {
    if (!byId.has(item.id)) byId.set(item.id, item);
  }
  return [...byId.values()]
    .sort((left, right) => right.createdAt - left.createdAt)
    .slice(0, NOTIFICATION_LIMIT);
}

/** Pubkeys and Tuniverse feed ids from the user's own Ostrify follow sets. */
export function parseOwnFollows(events: NostrEvent[], self: string): { pubkeys: string[]; feedIds: string[] } {
  const latest = new Map<string, NostrEvent>();
  for (const event of events) {
    if (event.kind !== 30000 || event.pubkey !== self) continue;
    const id = event.tags.find(([name]) => name === 'd')?.[1];
    if (!id || !FOLLOW_SET_IDS.includes(id)) continue;
    const existing = latest.get(id);
    if (!existing || event.created_at > existing.created_at || (event.created_at === existing.created_at && event.id > existing.id)) {
      latest.set(id, event);
    }
  }
  const pubkeys = new Set<string>();
  const feedIds = new Set<string>();
  for (const event of latest.values()) {
    for (const [name, value] of event.tags) {
      if (!value) continue;
      if (name === 'p' && isHex(value) && value !== self) pubkeys.add(value);
      if (name === 'i') {
        const feedId = TUNIVERSE_FEED_URL.exec(value)?.[1];
        if (feedId) feedIds.add(feedId);
      }
    }
  }
  return { pubkeys: [...pubkeys].sort(), feedIds: [...feedIds].sort() };
}

export interface LatestRoom {
  host: string;
  roomId: string;
  createdAt: number;
  live: boolean;
}

/** The newest room record per (host, room), limited to hosts the user follows and room records tagged as Ostrify rooms. */
export function parseLatestRooms(events: NostrEvent[], opts: { followed: string[]; self: string }): LatestRoom[] {
  const followed = new Set(opts.followed);
  const latest = new Map<string, NostrEvent>();
  for (const event of events) {
    if (event.kind !== 30311 || !followed.has(event.pubkey) || event.pubkey === opts.self) continue;
    if (!event.tags.some(([name, value]) => name === 't' && value === ROOM_APP_TAG)) continue;
    const roomId = event.tags.find(([name]) => name === 'd')?.[1];
    if (!roomId) continue;
    const key = `${event.pubkey}:${roomId}`;
    const existing = latest.get(key);
    if (!existing || event.created_at > existing.created_at || (event.created_at === existing.created_at && event.id > existing.id)) {
      latest.set(key, event);
    }
  }
  return [...latest.values()].map(event => {
    const roomId = event.tags.find(([name]) => name === 'd')?.[1] ?? '';
    return {
      host: event.pubkey,
      roomId,
      createdAt: event.created_at,
      live: event.tags.some(([name, value]) => name === 'status' && value === 'live'),
    };
  });
}

/**
 * A room notifies once when it starts live. Edits to a live room record (queue changes) do not
 * notify again, and an ended room is forgotten so a restart notifies.
 */
export function planRoomNotifications(
  rooms: LatestRoom[],
  prev: { roomLiveSeen: Record<string, number>; roomsInitialized: boolean },
): { notifications: RoomLiveNotification[]; roomLiveSeen: Record<string, number>; roomsInitialized: true } {
  const seen = { ...prev.roomLiveSeen };
  const notifications: RoomLiveNotification[] = [];
  for (const room of rooms) {
    const key = `${room.host}:${room.roomId}`;
    if (!room.live) {
      delete seen[key];
      continue;
    }
    if (!(key in seen)) {
      if (prev.roomsInitialized) {
        notifications.push({ type: 'room-live', id: `room-live:${room.host}:${room.roomId}:${room.createdAt}`, host: room.host, roomId: room.roomId, createdAt: room.createdAt, read: false });
      }
      seen[key] = room.createdAt;
    }
  }
  notifications.sort((left, right) => right.createdAt - left.createdAt);
  return { notifications, roomLiveSeen: seen, roomsInitialized: true };
}

export interface ZapReceipt {
  id: string;
  sender?: string;
  sats: number;
  message?: string;
  createdAt: number;
}

function zapRequestFromReceipt(event: NostrEvent): { pubkey?: string; sats?: number; message?: string } {
  const description = event.tags.find(([name]) => name === 'description')?.[1];
  if (!description) return {};
  let request: unknown;
  try {
    request = JSON.parse(description);
  } catch {
    return {};
  }
  if (!isRecord(request) || request.kind !== 9734) return {};
  const amountTag = Array.isArray(request.tags) ? request.tags.find((tag): tag is string[] => Array.isArray(tag) && tag[0] === 'amount')?.[1] : undefined;
  const msat = typeof amountTag === 'string' && /^\d+$/.test(amountTag) ? Number(amountTag) : undefined;
  const content = typeof request.content === 'string' ? request.content.trim() : '';
  return {
    ...(isHex(request.pubkey) ? { pubkey: request.pubkey } : {}),
    ...(msat && Number.isSafeInteger(msat) && msat > 0 ? { sats: Math.max(1, Math.round(msat / 1000)) } : {}),
    ...(content ? { message: content.slice(0, ZAP_MESSAGE_LIMIT) } : {}),
  };
}

/** Signed zap receipts (kind 9735) that pay you. Amount and message come from the attached zap request. */
export function parseZapReceipts(events: NostrEvent[], opts: { self: string }): ZapReceipt[] {
  const receipts: ZapReceipt[] = [];
  for (const event of events) {
    if (event.kind !== 9735 || !isPositiveInt(event.created_at)) continue;
    if (!event.tags.some(([name, value]) => name === 'p' && value === opts.self)) continue;
    if (!verifyEvent(event)) continue;
    const request = zapRequestFromReceipt(event);
    let sats = request.sats;
    if (sats === undefined) {
      const invoice = event.tags.find(([name]) => name === 'bolt11')?.[1];
      if (invoice) {
        try {
          const msat = decodeBolt11(invoice).amountMsat;
          if (msat && msat > 0) sats = Math.max(1, Math.round(msat / 1000));
        } catch {
          // A malformed invoice cannot tell us the amount.
        }
      }
    }
    if (sats === undefined) continue;
    const pTag = event.tags.find(([name, value]) => name === 'P' && isHex(value?.toLowerCase()))?.[1]?.toLowerCase();
    const sender = pTag ?? request.pubkey;
    receipts.push({
      id: event.id,
      ...(sender ? { sender } : {}),
      sats,
      ...(request.message ? { message: request.message } : {}),
      createdAt: event.created_at,
    });
  }
  return receipts;
}

/** Notify for each zap receipt that arrives after the first check, skipping zaps you sent yourself. */
export function planZapNotifications(
  receipts: ZapReceipt[],
  prev: { zapSince: number | null; knownZaps: string[] },
  opts: { now: number; self: string },
): { notifications: ZapNotification[]; zapSince: number; knownZaps: string[] } {
  const since = prev.zapSince ?? opts.now;
  const known = new Set(prev.knownZaps);
  const added: string[] = [];
  const notifications: ZapNotification[] = [];
  for (const receipt of [...receipts].sort((left, right) => right.createdAt - left.createdAt)) {
    if (known.has(receipt.id)) continue;
    known.add(receipt.id);
    added.push(receipt.id);
    if (prev.zapSince === null || receipt.createdAt <= since) continue;
    if (receipt.sender === opts.self) continue;
    notifications.push({
      type: 'zap',
      id: `zap:${receipt.id}`,
      ...(receipt.sender === undefined ? {} : { sender: receipt.sender }),
      sats: receipt.sats,
      ...(receipt.message === undefined ? {} : { message: receipt.message }),
      createdAt: receipt.createdAt,
      read: false,
    });
  }
  return {
    notifications,
    zapSince: since,
    knownZaps: [...new Set([...added, ...prev.knownZaps])].slice(0, KNOWN_ZAP_LIMIT),
  };
}

export interface FeedSummary {
  feedId: string;
  title: string;
  newestItemAt?: number;
}

/** Notify when a followed Tuniverse feed has a newer item than the last check saw. */
export function planReleaseNotifications(
  feeds: FeedSummary[],
  prev: { feedNewest: Record<string, number>; feedsInitialized: boolean },
): { notifications: ReleaseNotification[]; feedNewest: Record<string, number>; feedsInitialized: true } {
  const newest = { ...prev.feedNewest };
  const notifications: ReleaseNotification[] = [];
  for (const feed of feeds) {
    if (!feed.newestItemAt || !Number.isFinite(feed.newestItemAt) || feed.newestItemAt <= 0) continue;
    const known = newest[feed.feedId] ?? 0;
    if (prev.feedsInitialized && feed.newestItemAt > known) {
      notifications.push({ type: 'release', id: `release:${feed.feedId}:${feed.newestItemAt}`, feedId: feed.feedId, feedTitle: feed.title.slice(0, 200), createdAt: feed.newestItemAt, read: false });
    }
    newest[feed.feedId] = Math.max(known, feed.newestItemAt);
  }
  notifications.sort((left, right) => right.createdAt - left.createdAt);
  return { notifications, feedNewest: newest, feedsInitialized: true };
}

export interface ModerationEntry {
  list: ModerationList;
  moderator: string;
  action: BlocklistAction;
  subject: string;
  at: number;
}

/** Read verified blocklist and takedown list events into flat entries; anything unsigned or non-moderator is ignored. */
export function parseModerationEntries(events: NostrEvent[]): ModerationEntry[] {
  const entries: ModerationEntry[] = [];
  for (const event of events) {
    if (event.kind !== 30078) continue;
    const id = event.tags.find(([name]) => name === 'd')?.[1];
    const list: ModerationList | undefined = id === BLOCKLIST_ID ? 'artists' : id === TAKEDOWN_LIST_ID ? 'audiobooks' : undefined;
    if (!list) continue;
    const parsed = list === 'artists' ? parseBlocklistEvent(event) : parseTakedownEvent(event);
    if (!parsed) continue;
    for (const [subject, entry] of parsed.entries) {
      entries.push({ list, moderator: parsed.pubkey, action: entry.action, subject, at: entry.at });
    }
  }
  return entries;
}

/** Moderators are told when the other moderator changes a shared list; their own actions are only recorded. */
export function planModerationNotifications(
  entries: ModerationEntry[],
  prev: { moderationSeen: string[]; moderationInitialized: boolean },
  opts: { self: string },
): { notifications: ModerationNotification[]; moderationSeen: string[]; moderationInitialized: true } {
  const keyOf = (entry: ModerationEntry) => `${entry.list}|${entry.moderator}|${entry.action}|${entry.subject}|${entry.at}`;
  const seen = new Set(prev.moderationSeen);
  const notifications: ModerationNotification[] = [];
  for (const entry of entries) {
    const key = keyOf(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!prev.moderationInitialized || entry.moderator === opts.self) continue;
    notifications.push({
      type: 'moderation',
      id: `moderation:${key}`,
      list: entry.list,
      action: entry.action,
      subject: entry.subject,
      moderator: entry.moderator,
      at: entry.at,
      createdAt: entry.at,
      read: false,
    });
  }
  notifications.sort((left, right) => right.createdAt - left.createdAt);
  return { notifications, moderationSeen: [...seen].slice(-MODERATION_SEEN_LIMIT), moderationInitialized: true };
}
