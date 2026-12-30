import type { NostrEvent } from '@nostrify/nostrify';
import { decodeBolt11 } from '@/lib/bolt11';
import { isNewerReplaceableEvent } from '@/lib/libraryQuery';
import { verifyEventCached } from '@/lib/verifiedEvents';
import { MUSIC_TRACK_KINDS, eventToTrack } from '@/lib/music';
import { BLOCKLIST_ID, parseBlocklistEvent, type BlocklistAction } from '@/lib/artistBlocklist';
import { TAKEDOWN_LIST_ID, parseTakedownEvent } from '@/lib/audiobookTakedowns';
import { ROOM_APP_TAG } from '@/lib/listeningRoom';

export const NOTIFICATION_STORE_PREFIX = 'ostrify-device-notifications-v2:';
export const LEGACY_NOTIFICATION_STORE_PREFIX = 'ostrify-device-notifications-v1:';

const HEX = /^[0-9a-f]{64}$/;
const TUNIVERSE_FEED_ID = /^[1-9]\d{0,11}$/;
const TUNIVERSE_FEED_URL = /^https:\/\/podcastindex\.org\/podcast\/([1-9]\d{0,11})$/;
// Same artist URL shape as wavlakeArtistId in hooks/useWavlake.ts.
const WAVLAKE_ARTIST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WAVLAKE_ARTIST_URL = /^https:\/\/wavlake\.com\/artist\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const ARTISTS_FOLLOW_SET_ID = 'ostrify-artists';
/** Follow-set ids Ostrify counts as follows; also read by the notification bell. */
export const OSTRIFY_FOLLOW_SET_IDS = [ARTISTS_FOLLOW_SET_ID, 'ostrify-people'];
export const NOSTR_TRACK_KINDS: readonly number[] = MUSIC_TRACK_KINDS;
const FOLLOW_SET_IDS = OSTRIFY_FOLLOW_SET_IDS;
const NOTIFICATION_LIMIT = 100;
const KNOWN_ZAP_LIMIT = 200;
const CLEARED_ID_LIMIT = 500;
const MODERATION_SEEN_LIMIT = 1000;
const WATERMARK_LIMIT = 500;
const ZAP_MESSAGE_LIMIT = 140;
/** Largest Unix time in seconds a JS Date can represent, so rendering never throws. */
const MAX_UNIX_SECONDS = 8_640_000_000_000;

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

export type ReleaseSource = 'tuniverse' | 'wavlake' | 'nostr';

const HEX_EVENT_ID = /^[0-9a-f]{64}$/;
// Same shapes the audio page resolves in AudioDetailPage (`wavlake:<uuid>` and `podcast-index:episode:id:<id>`).
const WAVLAKE_ITEM_ID = /^wavlake:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TUNIVERSE_ITEM_ID = /^podcast-index:episode:id:[1-9]\d{0,11}$/;

/** The ids the audio page can open for each release source; stored ids are checked again before use. */
export function isReleaseItemId(source: ReleaseSource, value: unknown): value is string {
  if (typeof value !== 'string') return false;
  return source === 'nostr' ? HEX_EVENT_ID.test(value)
    : source === 'wavlake' ? WAVLAKE_ITEM_ID.test(value)
      : TUNIVERSE_ITEM_ID.test(value);
}

/** Path that opens a release's newest item on the audio page; undefined for a release saved without a usable item id. */
export function releaseItemPath(release: Pick<ReleaseNotification, 'source' | 'itemId'>): string | undefined {
  if (!isReleaseItemId(release.source, release.itemId)) return undefined;
  return `/audio?${new URLSearchParams({ track: release.itemId }).toString()}`;
}

export interface ReleaseNotification extends BaseNotification {
  type: 'release';
  source: ReleaseSource;
  /** Tuniverse feed id, Wavlake artist UUID, or the artist's Nostr pubkey. */
  artistId: string;
  artist: string;
  itemTitle?: string;
  /** The newest item, when its source reported one: a Nostr event id, `wavlake:<uuid>` or `podcast-index:episode:id:<id>`. */
  itemId?: string;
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
  /** Ids of notifications cleared by the user, so sources cannot recreate them. */
  clearedIds: string[];
  /** Room address (`host:roomId`) -> created_at of the live record already seen. */
  roomLiveSeen: Record<string, number>;
  roomsInitialized: boolean;
  /** Zap receipts created after this time notify; null until the first check. */
  zapSince: number | null;
  knownZaps: string[];
  /** `<source>:<artistId>` -> newest release time already seen (Tuniverse, Wavlake, Nostr). */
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
    clearedIds: [],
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

function isValidTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_UNIX_SECONDS;
}

function pruneNewestRecord(record: Record<string, number>, limit: number): Record<string, number> {
  const entries = Object.entries(record);
  if (entries.length <= limit) return record;
  return Object.fromEntries(entries.sort((left, right) => right[1] - left[1]).slice(0, limit));
}

function isHex(value: unknown): value is string {
  return typeof value === 'string' && HEX.test(value);
}

function isReleaseArtistId(source: ReleaseSource, value: string): boolean {
  if (source === 'tuniverse') return TUNIVERSE_FEED_ID.test(value);
  if (source === 'wavlake') return WAVLAKE_ARTIST_ID.test(value);
  return isHex(value);
}

function isBlocklistAction(value: unknown): value is BlocklistAction {
  return value === 'block' || value === 'unblock';
}

function parseNotification(value: unknown): AppNotification | undefined {
  if (!isRecord(value)) return undefined;
  const base = isValidTimestamp(value.createdAt) && typeof value.read === 'boolean';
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
    case 'release': {
      // Releases stored before Wavlake and Nostr sources existed carried only Tuniverse fields.
      if (value.source === undefined && typeof value.feedId === 'string' && value.feedId && typeof value.feedTitle === 'string') {
        return isReleaseArtistId('tuniverse', value.feedId)
          ? { type, id, source: 'tuniverse', artistId: value.feedId, artist: value.feedTitle.slice(0, 200), createdAt, read }
          : undefined;
      }
      if ((value.source !== 'tuniverse' && value.source !== 'wavlake' && value.source !== 'nostr') ||
        typeof value.artistId !== 'string' || !isReleaseArtistId(value.source, value.artistId) ||
        typeof value.artist !== 'string') return undefined;
      const itemTitle = typeof value.itemTitle === 'string' && value.itemTitle ? value.itemTitle.slice(0, 200) : undefined;
      const itemId = isReleaseItemId(value.source, value.itemId) ? value.itemId : undefined;
      return {
        type,
        id,
        source: value.source,
        artistId: value.artistId,
        artist: value.artist.slice(0, 200),
        ...(itemTitle ? { itemTitle } : {}),
        ...(itemId ? { itemId } : {}),
        createdAt,
        read,
      };
    }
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

function parseReleaseNewest(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {};
  const newest: Record<string, number> = {};
  for (const [key, stamp] of Object.entries(value)) {
    if (typeof stamp !== 'number' || !Number.isFinite(stamp) || stamp < 0) continue;
    // Earlier versions keyed Tuniverse watermarks by bare feed id.
    if (TUNIVERSE_FEED_ID.test(key)) {
      newest[`tuniverse:${key}`] = stamp;
      continue;
    }
    const separator = key.indexOf(':');
    if (separator < 0) continue;
    const source = key.slice(0, separator);
    const artistId = key.slice(separator + 1);
    if ((source === 'tuniverse' || source === 'wavlake' || source === 'nostr') && isReleaseArtistId(source, artistId)) {
      newest[key] = stamp;
    }
  }
  return newest;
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
  const roomLiveSeen = pruneNewestRecord(parseNumberRecord(value.roomLiveSeen, key => /^[0-9a-f]{64}:.+$/.test(key)), WATERMARK_LIMIT);
  const filterStrings = (input: unknown, limit: number): string[] =>
    Array.isArray(input) ? [...new Set(input.filter((item): item is string => typeof item === 'string'))].slice(-limit) : [];

  return {
    initialized: value.initialized === true,
    knownFollowers,
    notifications,
    clearedIds: filterStrings(value.clearedIds, CLEARED_ID_LIMIT),
    roomLiveSeen,
    roomsInitialized: value.roomsInitialized === true,
    zapSince: typeof value.zapSince === 'number' && Number.isFinite(value.zapSince) ? value.zapSince : null,
    knownZaps: filterStrings(value.knownZaps, KNOWN_ZAP_LIMIT),
    feedNewest: pruneNewestRecord(parseReleaseNewest(value.feedNewest), WATERMARK_LIMIT),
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

/**
 * Clear the visible list while remembering the cleared ids. Sources keep their own "already
 * seen" watermarks, which are bounded or can be reset by relays; remembering the ids stops a
 * cleared notification from being recreated by a later check.
 */
export function clearNotificationStore(store: NotificationStore): NotificationStore {
  if (store.notifications.length === 0) return store;
  const clearedIds = [...new Set([...store.clearedIds, ...store.notifications.map(item => item.id)])]
    .slice(-CLEARED_ID_LIMIT);
  return { ...store, notifications: [], clearedIds };
}

export interface OwnFollows {
  /** Followed people for room notifications: both Ostrify follow sets. */
  pubkeys: string[];
  /** Followed artist pubkeys (Nostr artists) from the artists set only. */
  artistPubkeys: string[];
  tuniverseFeedIds: string[];
  wavlakeArtistIds: string[];
}

/** Pubkeys and artist ids from the user's own Ostrify follow sets. */
export function parseOwnFollows(events: NostrEvent[], self: string): OwnFollows {
  const latest = new Map<string, NostrEvent>();
  for (const event of events) {
    if (event.kind !== 30000 || event.pubkey !== self) continue;
    const id = event.tags.find(([name]) => name === 'd')?.[1];
    if (!id || !FOLLOW_SET_IDS.includes(id)) continue;
    const existing = latest.get(id);
    if (!existing || isNewerReplaceableEvent(event, existing)) {
      latest.set(id, event);
    }
  }
  const pubkeys = new Set<string>();
  const artistPubkeys = new Set<string>();
  const tuniverseFeedIds = new Set<string>();
  const wavlakeArtistIds = new Set<string>();
  for (const [setId, event] of latest) {
    for (const [name, value] of event.tags) {
      if (!value) continue;
      if (name === 'p' && isHex(value) && value !== self) {
        pubkeys.add(value);
        if (setId === ARTISTS_FOLLOW_SET_ID) artistPubkeys.add(value);
      }
      if (name === 'i') {
        const feedId = TUNIVERSE_FEED_URL.exec(value)?.[1];
        if (feedId) tuniverseFeedIds.add(feedId);
        const wavlakeId = WAVLAKE_ARTIST_URL.exec(value)?.[1];
        if (wavlakeId) wavlakeArtistIds.add(wavlakeId.toLowerCase());
      }
    }
  }
  return {
    pubkeys: [...pubkeys].sort(),
    artistPubkeys: [...artistPubkeys].sort(),
    tuniverseFeedIds: [...tuniverseFeedIds].sort(),
    wavlakeArtistIds: [...wavlakeArtistIds].sort(),
  };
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
    if (event.kind !== 30311 || !isValidTimestamp(event.created_at) || !followed.has(event.pubkey) || event.pubkey === opts.self) continue;
    if (!event.tags.some(([name, value]) => name === 't' && value === ROOM_APP_TAG)) continue;
    const roomId = event.tags.find(([name]) => name === 'd')?.[1];
    if (!roomId) continue;
    const key = `${event.pubkey}:${roomId}`;
    const existing = latest.get(key);
    if (!existing || isNewerReplaceableEvent(event, existing)) {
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
  return { notifications, roomLiveSeen: pruneNewestRecord(seen, WATERMARK_LIMIT), roomsInitialized: true };
}

export interface ZapReceipt {
  id: string;
  sender?: string;
  sats: number;
  message?: string;
  createdAt: number;
}

interface VerifiedZapRequest {
  pubkey: string;
  sats?: number;
  message?: string;
}

/**
 * Read the zap request attached to a receipt. A present request must be a signed kind 9734 event
 * addressed to us, so a receipt cannot borrow someone else's name or message. A missing request is
 * allowed (the amount then comes from the receipt or its invoice), but then the sender is unknown.
 */
function parseZapRequest(description: string | undefined, self: string): { ok: boolean; request?: VerifiedZapRequest } {
  if (!description) return { ok: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(description);
  } catch {
    return { ok: false };
  }
  if (!isRecord(parsed) || parsed.kind !== 9734) return { ok: false };
  if (!Array.isArray(parsed.tags) || !parsed.tags.every(tag => Array.isArray(tag) && tag.every(part => typeof part === 'string'))) return { ok: false };
  if (!isHex(parsed.pubkey) || typeof parsed.id !== 'string' || typeof parsed.sig !== 'string' ||
    !isValidTimestamp(parsed.created_at) || typeof parsed.content !== 'string') return { ok: false };
  const requestEvent: NostrEvent = {
    id: parsed.id,
    pubkey: parsed.pubkey,
    sig: parsed.sig,
    kind: 9734,
    created_at: parsed.created_at,
    tags: parsed.tags as string[][],
    content: parsed.content,
  };
  if (!verifyEventCached(requestEvent)) return { ok: false };
  if (!requestEvent.tags.some(([name, value]) => name === 'p' && value === self)) return { ok: false };
  const amountTag = requestEvent.tags.find(([name]) => name === 'amount')?.[1];
  const msat = typeof amountTag === 'string' && /^\d+$/.test(amountTag) ? Number(amountTag) : undefined;
  const content = requestEvent.content.trim();
  return {
    ok: true,
    request: {
      pubkey: requestEvent.pubkey,
      ...(msat && Number.isSafeInteger(msat) && msat > 0 ? { sats: Math.max(1, Math.round(msat / 1000)) } : {}),
      ...(content ? { message: content.slice(0, ZAP_MESSAGE_LIMIT) } : {}),
    },
  };
}

/** Signed zap receipts (kind 9735) that pay you. Amount, sender and message come from the verified zap request when present. */
export function parseZapReceipts(events: NostrEvent[], opts: { self: string }): ZapReceipt[] {
  const receipts: ZapReceipt[] = [];
  for (const event of events) {
    if (event.kind !== 9735 || !isValidTimestamp(event.created_at)) continue;
    if (!event.tags.some(([name, value]) => name === 'p' && value === opts.self)) continue;
    if (!verifyEventCached(event)) continue;
    const description = event.tags.find(([name]) => name === 'description')?.[1];
    const parsed = parseZapRequest(description, opts.self);
    if (!parsed.ok) continue;
    const request = parsed.request;
    let sats = request?.sats;
    if (sats === undefined) {
      const amountTag = event.tags.find(([name]) => name === 'amount')?.[1];
      const msat = typeof amountTag === 'string' && /^\d+$/.test(amountTag) ? Number(amountTag) : undefined;
      if (msat && Number.isSafeInteger(msat) && msat > 0) sats = Math.max(1, Math.round(msat / 1000));
    }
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
    receipts.push({
      id: event.id,
      ...(request ? { sender: request.pubkey } : {}),
      sats,
      ...(request?.message ? { message: request.message } : {}),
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

export interface ReleaseSummary {
  source: ReleaseSource;
  artistId: string;
  artist: string;
  newestItemAt?: number;
  itemTitle?: string;
  /** The newest item, when its source reported one; see `ReleaseNotification.itemId` for the accepted shapes. */
  itemId?: string;
}

/** Store key for one followed artist's release watermark. */
export function releaseKey(release: Pick<ReleaseSummary, 'source' | 'artistId'>): string {
  return `${release.source}:${release.artistId}`;
}

/**
 * Notify when a followed artist (Tuniverse, Wavlake or Nostr) publishes something newer than the last check saw.
 * An artist seen for the first time is only recorded: following them does not announce their back catalogue.
 * The notification carries the item id when the source reported a well-formed one, so it can open the release.
 */
export function planReleaseNotifications(
  releases: ReleaseSummary[],
  prev: { feedNewest: Record<string, number>; feedsInitialized: boolean },
): { notifications: ReleaseNotification[]; feedNewest: Record<string, number>; feedsInitialized: true } {
  const newest = { ...prev.feedNewest };
  const notifications: ReleaseNotification[] = [];
  for (const release of releases) {
    if (!release.newestItemAt || !Number.isFinite(release.newestItemAt) || release.newestItemAt <= 0) continue;
    const key = releaseKey(release);
    const known = newest[key];
    if (prev.feedsInitialized && known !== undefined && release.newestItemAt > known) {
      const itemId = isReleaseItemId(release.source, release.itemId) ? release.itemId : undefined;
      notifications.push({
        type: 'release',
        id: `release:${key}:${release.newestItemAt}`,
        source: release.source,
        artistId: release.artistId,
        artist: release.artist.slice(0, 200),
        ...(release.itemTitle ? { itemTitle: release.itemTitle.slice(0, 200) } : {}),
        ...(itemId ? { itemId } : {}),
        createdAt: release.newestItemAt,
        read: false,
      });
    }
    newest[key] = Math.max(known ?? 0, release.newestItemAt);
  }
  notifications.sort((left, right) => right.createdAt - left.createdAt);
  return { notifications, feedNewest: pruneNewestRecord(newest, WATERMARK_LIMIT), feedsInitialized: true };
}

/** The newest audio track per followed Nostr artist, from track events already fetched by the bell. */
export function parseNostrArtistReleases(events: NostrEvent[], opts: { artists: string[]; self: string }): ReleaseSummary[] {
  const artists = new Set(opts.artists.filter(artist => artist !== opts.self));
  const newest = new Map<string, { at: number; artist: string; title: string; id: string }>();
  for (const event of [...events].sort((left, right) => right.created_at - left.created_at)) {
    if (!NOSTR_TRACK_KINDS.includes(event.kind) || !artists.has(event.pubkey)) continue;
    if (!isValidTimestamp(event.created_at) || newest.has(event.pubkey)) continue;
    const track = eventToTrack(event);
    if (!track) continue;
    newest.set(event.pubkey, { at: event.created_at, artist: track.artist ?? '', title: track.title, id: event.id });
  }
  return [...newest].map(([artistId, item]) => ({
    source: 'nostr' as const,
    artistId,
    artist: item.artist.slice(0, 200),
    newestItemAt: item.at,
    ...(item.title ? { itemTitle: item.title.slice(0, 200) } : {}),
    // The track's event id, the same id track lists link to the audio page.
    ...(isReleaseItemId('nostr', item.id) ? { itemId: item.id } : {}),
  })).sort((left, right) => (right.newestItemAt ?? 0) - (left.newestItemAt ?? 0));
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
      if (!isValidTimestamp(entry.at)) continue;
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
