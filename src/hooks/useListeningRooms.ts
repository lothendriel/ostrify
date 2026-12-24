import { useEffect, useRef, useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNostr } from "@nostrify/react";
import { useRoomMeshContext } from "@/contexts/roomMeshState";
import { finalizeEvent, generateSecretKey, getEventHash, getPublicKey, nip44, verifyEvent } from "nostr-tools";
import type { NostrEvent } from "@nostrify/nostrify";
import { publishWithAuth } from "@/components/NostrProvider";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useLibraryPublish } from "@/hooks/useNostrPublish";
import { pushFriendInvite } from "@/lib/friendsLive";
import { deliveryFailure, describeDeliveryFailures, dmRelaysFrom, type RelayDeliveryFailure } from "@/lib/dmRelayDelivery";
import { decryptForRoom, encryptForRoom, isRoomKey, newRoomKey, ROOM_APP_TAG, ROOM_CHAT_KIND, ROOM_KIND } from "@/lib/listeningRoom";
import { queryLibraryEvents, queryLibraryEventsSafe } from "@/lib/libraryQuery";
import { outboxRelaysForAuthors } from "@/lib/outboxRelays";
import { getUserDataReadRelays } from "@/lib/appRelays";
import { hostWriteRelays, noteSignedBeat, ROOM_QUEUE_KIND, sendLiveRoomEvent } from "@/lib/roomLiveChannel";
import { partyRoomDTag } from "@/lib/partyRoomSync";
import { updateRoomSync } from "@/lib/roomSyncStatus";
import { useAppContext } from "@/hooks/useAppContext";
import type { AppConfig } from "@/contexts/AppContext";
import type { Track } from "@/lib/music";
import {
  forgetWrapByAuthor,
  forgetWrapFailures,
  hasWrapFailure,
  readRumor,
  readSeal,
  rememberWrapFailure,
  rememberWrapLabel,
  ROOM_INVITE_TAG,
  rumorHasFriendTag,
  wrapLedgerFor,
  type Rumor,
} from "@/lib/wrapLedger";

const HEX = /^[0-9a-f]{64}$/;
/** Room identifiers are a random 24-hex value. */
const IDENTIFIER = /^[0-9a-f]{24}$/;
const INVITE_TAG = ROOM_INVITE_TAG;
/** How long one of a friend's DM relays gets to confirm an invite. */
const INVITE_RELAY_TIMEOUT_MS = 8_000;
/** How long the account has to answer a DM relay's authentication request for one invite. */
const INVITE_AUTH_TIMEOUT_MS = 60_000;

/** Room details that are encrypted with the room key. Only invited members can read them. */
/** The playable fields of a track, kept so a room plays the same track the host had in the player. */
export interface RoomTrack {
  id: string;
  url: string;
  title: string;
  artist?: string;
  artistId?: string;
  artistPubkey?: string;
  album?: string;
  image?: string;
  duration?: number;
  mimeType?: string;
  source?: Track["source"];
  kind: Track["kind"];
  pubkey: string;
  topics: string[];
  createdAt: number;
  fallbackUrls?: string[];
}

export interface RoomDetails {
  title: string;
  track: RoomTrack;
  /** The host's queue, so every member plays the same list in the same order. */
  queue: RoomTrack[];
  /** Increases each time the host publishes a new queue. Missing on older rooms, which count as 0. */
  queueVersion?: number;
  /** Unix seconds when the current queue version was published. */
  queueUpdatedAt?: number;
  host: string;
  members: string[];
}

/** A stable identity for a queue entry, used to compare queues and find the playing track. */
export function roomTrackKey(track: Pick<RoomTrack, "id" | "url"> | undefined): string {
  return track ? `${track.id}|${track.url}` : "";
}

/** Signature of a whole queue. Two queues with the same signature play the same tracks in the same order. */
export function roomQueueSignature(queue: RoomTrack[]): string {
  return queue.map(roomTrackKey).join("\n");
}

/** The members' copy of the queue version they last applied, kept per device. */
export interface AppliedRoomQueue {
  version: number;
  /** Track keys in the applied queue, so the player can tell whether a member is playing from this room. */
  keys: string[];
}

function appliedQueueKey(pubkey: string, roomId: string) {
  return `ostrify-party-room-applied-queue-v1:${pubkey}:${roomId}`;
}

export function readAppliedRoomQueue(pubkey: string, roomId: string): AppliedRoomQueue | undefined {
  try {
    const parsed = JSON.parse(localStorage.getItem(appliedQueueKey(pubkey, roomId)) ?? "null") as unknown;
    if (!parsed || typeof parsed !== "object") return undefined;
    const value = parsed as Partial<AppliedRoomQueue>;
    if (typeof value.version !== "number" || !Array.isArray(value.keys)) return undefined;
    return { version: value.version, keys: value.keys.filter((key): key is string => typeof key === "string").slice(0, MAX_ROOM_QUEUE) };
  } catch {
    return undefined;
  }
}

export function saveAppliedRoomQueue(pubkey: string, roomId: string, applied: AppliedRoomQueue): void {
  try {
    localStorage.setItem(appliedQueueKey(pubkey, roomId), JSON.stringify(applied));
  } catch {
    // Storage unavailable: a member may be asked to update once more than needed.
  }
}

/** The queue version a room record carries, counting records from before versioning as 0. */
export function roomQueueVersion(details: { queueVersion?: number }): number {
  return typeof details.queueVersion === "number" && Number.isFinite(details.queueVersion) ? details.queueVersion : 0;
}

/** Copy the playable fields of a track into a room. The raw Nostr event is not needed to play it. */
export function roomTrackFrom(track: Track): RoomTrack {
  return {
    id: track.id,
    url: track.url,
    title: track.title,
    artist: track.artist,
    artistId: track.artistId,
    artistPubkey: track.artistPubkey,
    album: track.album,
    image: track.image,
    duration: track.duration,
    mimeType: track.mimeType,
    source: track.source,
    kind: track.kind,
    pubkey: track.pubkey,
    topics: track.topics.slice(0, 12),
    createdAt: track.createdAt,
    fallbackUrls: track.fallbackUrls?.slice(0, 5),
  };
}

/** Most tracks a room carries. Keeps the encrypted room record and invite well within relay limits. */
export const MAX_ROOM_QUEUE = 30;

/** Normalize a queue read from a room, dropping anything malformed. */
export function normalizeRoomQueue(value: unknown): RoomTrack[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const queue: RoomTrack[] = [];
  for (const item of value) {
    const track = normalizeRoomTrack(item);
    if (!track || !track.url) continue;
    const key = `${track.id}|${track.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    queue.push(track);
    if (queue.length >= MAX_ROOM_QUEUE) break;
  }
  return queue;
}

/** The queue a room should play: the host's shared queue, or just its track when none was shared. */
export function roomQueue(details: { track: RoomTrack; queue?: RoomTrack[] }): Track[] {
  const queue = (details.queue ?? []).length ? details.queue! : [details.track];
  return queue.filter(track => !!track.url).map(trackFromRoomTrack);
}

/** Rebuild a playable track from a room. Defaults keep the player safe for older rooms. */
export function trackFromRoomTrack(track: RoomTrack): Track {
  return { ...track, topics: track.topics ?? [], kind: track.kind ?? "music", pubkey: track.pubkey ?? "", createdAt: track.createdAt ?? 0 };
}

export interface ListeningRoom {
  /** Room identifier (the NIP-53 `d` tag). */
  id: string;
  host: string;
  createdAt: number;
  closed: boolean;
  details: RoomDetails;
  /** Room key, known only to the host and invited members. */
  key: string;
}

export interface RoomInvite {
  id: string;
  from: string;
  createdAt: number;
  roomId: string;
  host: string;
  key: string;
  title: string;
  track: RoomDetails["track"];
  /** The host's queue, shared so every member plays the same list. */
  queue: RoomDetails["queue"];
  /** The queue version the invite was sent with. Later versions arrive through the room record. */
  queueVersion?: number;
  members: string[];
}

/** Payload carried inside an invite, so a room is usable even if its relay record is not found. */
interface InvitePayload {
  title: string;
  track: RoomDetails["track"];
  queue?: RoomDetails["queue"];
  queueVersion?: number;
  members: string[];
}

/** Public link that opens the room in Ostrify. */
const PUBLIC_APP_ORIGIN = "https://ostrify.studio314.us";

/**
 * Join link for a room. `invite` is the public key of the invite's gift wrap, so a joiner's device can
 * fetch and decrypt that one message instead of scanning the whole inbox. It identifies a message,
 * not a key, and only the invitee can decrypt it.
 */
export function roomJoinUrl(invite: { roomId: string; host: string; wrapPubkey?: string }): string {
  const url = new URL(`/rooms/${invite.roomId}`, PUBLIC_APP_ORIGIN);
  url.searchParams.set("host", invite.host);
  if (invite.wrapPubkey && HEX.test(invite.wrapPubkey)) url.searchParams.set("invite", invite.wrapPubkey);
  return url.toString();
}

function randomRoomId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, "0")).join("");
}

function randomTime(): number {
  return Math.floor(Date.now() / 1000) - Math.floor(Math.random() * 172800);
}

/**
 * The tags every room record carries. `service` is the public link that opens the room in Ostrify, so a
 * NIP-53 client can offer a way in without knowing this app's URLs.
 */
function roomRecordTags(roomId: string, host: string, members: string[], open: boolean): string[][] {
  return [
    ["d", roomId],
    ["t", ROOM_APP_TAG],
    ["title", "Ostrify Party Room"],
    ["status", open ? "live" : "ended"],
    ["service", roomJoinUrl({ roomId, host })],
    ["p", host, "", "Host"],
    ...members.filter(member => member !== host).map(member => ["p", member, "", "Participant"]),
  ];
}

/** Normalize a stored track, including rooms and invites written before the full track was kept. */
export function normalizeRoomTrack(value: unknown): RoomTrack | undefined {
  if (!value || typeof value !== "object") return undefined;
  const track = value as Record<string, unknown>;
  if (typeof track.title !== "string" || typeof track.url !== "string" || typeof track.id !== "string") return undefined;
  const strings = (input: unknown, limit: number) => Array.isArray(input)
    ? input.filter((item): item is string => typeof item === "string").slice(0, limit)
    : [];
  return {
    id: track.id.slice(0, 2048),
    url: track.url.slice(0, 2048),
    title: track.title.slice(0, 500),
    artist: typeof track.artist === "string" ? track.artist.slice(0, 300) : undefined,
    artistId: typeof track.artistId === "string" ? track.artistId.slice(0, 200) : undefined,
    artistPubkey: typeof track.artistPubkey === "string" && HEX.test(track.artistPubkey) ? track.artistPubkey : undefined,
    album: typeof track.album === "string" ? track.album.slice(0, 300) : undefined,
    image: typeof track.image === "string" ? track.image.slice(0, 2048) : undefined,
    duration: typeof track.duration === "number" && Number.isFinite(track.duration) && track.duration > 0 ? track.duration : undefined,
    mimeType: typeof track.mimeType === "string" ? track.mimeType.slice(0, 120) : undefined,
    source: typeof track.source === "string" ? track.source as RoomTrack["source"] : undefined,
    kind: track.kind === "podcast" || track.kind === "audiobook" ? track.kind : "music",
    pubkey: typeof track.pubkey === "string" && HEX.test(track.pubkey) ? track.pubkey : "",
    topics: strings(track.topics, 12),
    createdAt: typeof track.createdAt === "number" && Number.isFinite(track.createdAt) ? track.createdAt : 0,
    fallbackUrls: strings(track.fallbackUrls, 5),
  };
}

function isRoomDetails(value: unknown): value is RoomDetails {
  if (!value || typeof value !== "object") return false;
  const details = value as Record<string, unknown>;
  return typeof details.title === "string"
    && typeof details.host === "string"
    && Array.isArray(details.members) && details.members.every(member => typeof member === "string")
    && !!normalizeRoomTrack(details.track);
}

/** A non-negative whole number from untrusted input, or undefined. */
function readQueueVersion(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** Read the room's identifier and whether it is closed from its public tags. */
function roomFromEvent(event: NostrEvent, roomKeys: Map<string, string>): ListeningRoom | undefined {
  const id = event.tags.find(([name]) => name === "d")?.[1];
  if (!id) return undefined;
  const key = roomKeys.get(id);
  if (!isRoomKey(key)) return undefined;
  const status = event.tags.find(([name]) => name === "status")?.[1];
  const details = decryptForRoom<unknown>(key, event.content);
  if (!isRoomDetails(details)) return undefined;
  const track = normalizeRoomTrack(details.track);
  if (!track) return undefined;
  return {
    id,
    host: event.pubkey,
    createdAt: event.created_at,
    closed: status === "ended",
    details: {
      title: details.title,
      host: details.host,
      members: details.members,
      track,
      queue: normalizeRoomQueue((details as { queue?: unknown }).queue),
      queueVersion: readQueueVersion((details as { queueVersion?: unknown }).queueVersion),
      queueUpdatedAt: readQueueVersion((details as { queueUpdatedAt?: unknown }).queueUpdatedAt),
    },
    key,
  };
}

/** The room list as this device already knows it, so the page paints before any relay answers. */
function localRoomSnapshot(pubkey: string): { hosted: ListeningRoom[]; invited: ListeningRoom[]; invites: RoomInvite[]; deletions: { total: number; unconfirmed: number } } {
  const marks = readDeletedRooms(pubkey);
  const hidden = new Set(marks.map(mark => mark.key));
  const hosted = readHostedRooms(pubkey)
    .filter(room => !hidden.has(roomMarkKey(room.host, room.id)))
    .sort((left, right) => right.createdAt - left.createdAt);
  const joined = readJoinedRooms(pubkey).filter(room => room.host !== pubkey && !hidden.has(roomMarkKey(room.host, room.id)));
  return {
    hosted,
    invited: joined.map(roomFromJoined),
    invites: joined.map(joinedRoomToInvite),
    deletions: { total: marks.length, unconfirmed: marks.filter(mark => !mark.confirmedAt).length },
  };
}

/**
 * Listening rooms for the signed-in user: rooms they host, and rooms they were invited to.
 * A room's contents are encrypted with its room key, which is only shared through invites.
 */
export function useListeningRooms(options: { pollMs?: number; scanInbox?: boolean } = {}) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const queryClient = useQueryClient();
  // A room opened from an invite link reads its invite directly, so it can skip the inbox scan.
  const scanInbox = options.scanInbox !== false;
  const key = ["listening-rooms", user?.pubkey ?? "", scanInbox ? "inbox" : "hosted"];
  // Your own rooms are published to your write relays, so read authoured data from read + write relays.
  // Your own rooms are published to every app write relay, so read the same relays back.
  const selfRelayUrls = [...new Set([
    ...getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? "", config.excludedUserRelays),
    ...config.appRelayMetadata.relays.filter(relay => relay.write).map(relay => relay.url),
  ])];
  const relayUrls = getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? "", config.excludedUserRelays);
  const selfInviteRelays = inviteReadRelays(config, user?.pubkey ?? "");

  const query = useQuery({
    queryKey: key,
    enabled: !!user?.signer.nip44,
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    // Rooms kept on this device show at once, rather than after the inbox scan and relay reads finish.
    placeholderData: user ? localRoomSnapshot(user.pubkey) : undefined,
    // A room page polls so members see the host's queue updates while they listen.
    refetchInterval: options.pollMs,
    queryFn: async ({ signal }) => {
      if (!user?.signer.nip44) return { hosted: [] as ListeningRoom[], invited: [] as ListeningRoom[], invites: [] as RoomInvite[], deletions: { total: 0, unconfirmed: 0 } };
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);

      // Keys for rooms this user hosts are stored on this device, keyed by room id.
      const hostedKeys = readHostedKeys(user.pubkey);
      // A scan that times out is a slow inbox, not a failure of the whole page: the rooms kept on this
      // device are still listed below. The scan is cached, so a room page that refreshes on a timer does
      // not re-read the whole inbox every few seconds. Failures are not cached, so a retry can succeed.
      const invites = scanInbox
        ? await queryClient.fetchQuery({
          queryKey: ["listening-room-invites", user.pubkey, options.pollMs ? "polling" : "opening"],
          staleTime: options.pollMs ? 5 * 60_000 : 20_000,
          queryFn: async () => (await readInvites(user, nostr, AbortSignal.timeout(15_000), selfInviteRelays)).invites,
        }).catch(() => [] as RoomInvite[])
        : [];
      // Every readable invite is remembered on this device, unless the room was deleted. A scan sees only
      // the newest messages, and relays drop gift wraps, so this copy is what keeps a joined room from disappearing later.
      for (const invite of invites) rememberJoined(user.pubkey, invite);
      const joined = readJoinedRooms(user.pubkey).filter(room => room.host !== user.pubkey);
      const inviteKeys = new Map([
        ...invites.map(invite => [invite.roomId, invite.key] as const),
        ...joined.map(room => [room.id, room.key] as const),
      ]);
      const roomKeys = new Map([...inviteKeys, ...hostedKeys]);

      const hostedResult = await readOrEmpty(nostr, selfRelayUrls, [{ kinds: [ROOM_KIND], authors: [user.pubkey], '#t': [ROOM_APP_TAG], limit: 100 }], timeout);
      const hostedEvents = hostedResult.events;
      // Invited rooms live on the host's write relays, which may not be among this user's read relays.
      const hostPubkeys = [...new Set([...invites.map(invite => invite.host), ...joined.map(room => room.host)])];
      const hostWriteRelays = hostPubkeys.length
        ? await outboxRelaysForAuthors(nostr, relayUrls, hostPubkeys, timeout)
        : [];
      const invitedEvents = hostPubkeys.length
        ? (await readOrEmpty(nostr, [...new Set([...relayUrls, ...hostWriteRelays])], [{ kinds: [ROOM_KIND], authors: hostPubkeys, '#t': [ROOM_APP_TAG], limit: 100 }], timeout)).events
        : [];

      // A host's deletion request is the authority for hiding an invited room, even while relays keep the record.
      const invitedAddresses = [...new Set([
        ...invites.filter(invite => invite.host !== user.pubkey).map(invite => `${ROOM_KIND}:${invite.host}:${invite.roomId}`),
        ...joined.map(room => `${ROOM_KIND}:${room.host}:${room.id}`),
      ])];
      const deletionRequests = invitedAddresses.length
        ? (await readOrEmpty(nostr, [...new Set([...relayUrls, ...hostWriteRelays])], [{ kinds: [5], authors: hostPubkeys, '#a': invitedAddresses, limit: 200 }], timeout)).events
        : [];
      // Relays can return events that do not match a filter, so each request is checked before it may hide
      // anything: it must verify, come from the host, and name this room's address.
      const deletedAt = new Map<string, number>();
      for (const event of deletionRequests) {
        if (!verifyEvent(event) || !hostPubkeys.includes(event.pubkey)) continue;
        for (const [name, value] of event.tags) {
          if (name !== "a" || !value || !invitedAddresses.includes(value)) continue;
          if (!value.startsWith(`${ROOM_KIND}:${event.pubkey}:`)) continue;
          const key = roomMarkKey(event.pubkey, value.split(":")[2] ?? "");
          deletedAt.set(key, Math.max(deletedAt.get(key) ?? 0, event.created_at));
        }
      }

      const rooms = [...hostedEvents, ...invitedEvents]
        .map(event => roomFromEvent(event, roomKeys))
        .filter((room): room is ListeningRoom => !!room);
      const newest = new Map<string, ListeningRoom>();
      for (const room of rooms) {
        const existing = newest.get(room.id);
        if (!existing || room.createdAt > existing.createdAt) newest.set(room.id, room);
      }
      // An invite alone is enough to open a room, so a missing or unreachable record never hides it.
      for (const invite of invites) {
        if (newest.has(invite.roomId) || invite.host === user.pubkey) continue;
        newest.set(invite.roomId, {
          id: invite.roomId,
          host: invite.host,
          createdAt: invite.createdAt,
          closed: false,
          key: invite.key,
          details: { title: invite.title, track: invite.track, host: invite.host, members: invite.members, queue: invite.queue, queueVersion: invite.queueVersion },
        });
      }
      // A room joined on this device stays openable even when its invite cannot be read any more.
      for (const room of joined) {
        if (newest.has(room.id)) continue;
        newest.set(room.id, {
          id: room.id,
          host: room.host,
          createdAt: room.joinedAt,
          closed: room.closed === true,
          key: room.key,
          details: { title: room.title, track: room.track, host: room.host, members: room.members, queue: room.queue, queueVersion: room.queueVersion },
        });
      }
      // A deletion request covers only the records that existed when it was published. A room the host has
      // republished since is live again, so a mark left by an earlier request is removed.
      for (const [key, requestedAt] of deletedAt) {
        const [host, roomId] = key.split(":");
        const room = newest.get(roomId);
        if (room && room.host === host && room.createdAt > requestedAt) {
          clearDeletedRoom(user.pubkey, host, roomId);
          continue;
        }
        const title = room?.details.title ?? invites.find(invite => invite.host === host && invite.roomId === roomId)?.title ?? "Party room";
        addDeletedRoom(user.pubkey, { id: roomId, host, details: { title } }, requestedAt);
      }
      // A mark is only trusted while a deletion request backs it. A room whose own record was read from a
      // relay, and which no request names, has been hidden by mistake: an earlier build marked rooms
      // deleted from any of the host's deletions that a relay returned for the room's filter.
      for (const room of rooms) {
        if (deletedAt.has(roomMarkKey(room.host, room.id))) continue;
        clearDeletedRoom(user.pubkey, room.host, room.id);
      }
      const all = [...newest.values()];
      // Rooms whose deletion was requested stay hidden while relays catch up, and are marked confirmed
      // once the relays we can reach no longer return them.
      const marks = readDeletedRooms(user.pubkey);
      const presentKeys = new Set(all.map(room => roomMarkKey(room.host, room.id)));
      const unconfirmed = marks.filter(mark => !mark.confirmedAt);
      if (unconfirmed.length) {
        confirmDeletedRooms(user.pubkey, new Set(unconfirmed.filter(mark => !presentKeys.has(mark.key)).map(mark => mark.key)));
      }
      const visible = (room: { host: string; id: string }) => !isDeletedRoom(user.pubkey, room.host, room.id);

      const all2 = all.filter(visible);
      // Rooms created on this device stay listed even when their relay record cannot be read right now.
      const hosted = new Map<string, ListeningRoom>();
      for (const room of all2.filter(item => item.host === user.pubkey)) hosted.set(room.id, room);
      for (const local of readHostedRooms(user.pubkey)) {
        if (!visible(local)) continue;
        const existing = hosted.get(local.id);
        // The relay copy wins when it is newer (for example after a close from another device).
        if (!existing || local.createdAt > existing.createdAt) hosted.set(local.id, local);
      }
      const deletionMarks = readDeletedRooms(user.pubkey);
      const visibleInvites = invites.filter(invite => visible({ id: invite.roomId, host: invite.host } as ListeningRoom));
      // The room page needs a key for every room it shows. A room whose invite can no longer be read is
      // opened from this device's own copy, which is how a member returns to a room they already joined.
      const localInvites = all2
        .filter(room => room.host !== user.pubkey && !visibleInvites.some(invite => invite.roomId === room.id && invite.host === room.host))
        .map(joinedInviteFor);
      return {
        hosted: [...hosted.values()].sort((left, right) => right.createdAt - left.createdAt),
        invited: all2.filter(room => room.host !== user.pubkey && inviteKeys.has(room.id)),
        invites: [...visibleInvites, ...localInvites],
        deletions: {
          total: deletionMarks.length,
          unconfirmed: deletionMarks.filter(mark => !mark.confirmedAt).length,
        },
      };
    },
  });

  return { ...query, queryClient, key };
}

/** Most rooms a device remembers having joined. */
const MAX_JOINED_ROOMS = 100;

/**
 * A room this device has joined, with the key needed to open it. Kept locally so returning to a room
 * does not depend on the invite message still being readable: relays drop gift wraps, and a scan only
 * looks at the newest messages.
 */
export interface JoinedRoom {
  id: string;
  host: string;
  key: string;
  title: string;
  track: RoomTrack;
  queue: RoomTrack[];
  queueVersion?: number;
  members: string[];
  /** Whether the host had closed the room when this copy was last refreshed. Missing counts as open. */
  closed?: boolean;
  joinedAt: number;
}

function joinedRoomsKey(pubkey: string) {
  return `ostrify-party-rooms-joined-v1:${pubkey}`;
}

/** One stored joined room, normalized the same way whether it came from storage or is about to be saved. */
export function normalizeJoinedRoom(value: Partial<JoinedRoom>): JoinedRoom | null {
  if (typeof value.id !== "string" || !IDENTIFIER.test(value.id)) return null;
  if (typeof value.host !== "string" || !HEX.test(value.host) || !isRoomKey(value.key)) return null;
  const track = normalizeRoomTrack(value.track);
  if (!track) return null;
  return {
    id: value.id,
    host: value.host,
    key: value.key,
    title: typeof value.title === "string" ? value.title.slice(0, 200) : "Party room",
    track,
    queue: normalizeRoomQueue(value.queue),
    queueVersion: readQueueVersion(value.queueVersion),
    members: Array.isArray(value.members)
      ? value.members.filter((member): member is string => typeof member === "string" && HEX.test(member)).slice(0, 200)
      : [],
    closed: value.closed === true,
    joinedAt: typeof value.joinedAt === "number" && Number.isFinite(value.joinedAt) ? value.joinedAt : 0,
  };
}

export function readJoinedRooms(pubkey: string): JoinedRoom[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(joinedRoomsKey(pubkey)) ?? "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    const rooms: JoinedRoom[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const room = normalizeJoinedRoom(item as Partial<JoinedRoom>);
      if (room) rooms.push(room);
    }
    return rooms;
  } catch {
    return [];
  }
}

import { canonicalJson } from "@/lib/canonicalJson";

/** Order-insensitive form of a stored room list, so reordering alone is not a change. */
function canonicalRoomList(serialized: string): string {
  try {
    const parsed = JSON.parse(serialized) as unknown;
    if (!Array.isArray(parsed)) return serialized;
    return canonicalJson(parsed.map(item => canonicalJson(item)).sort());
  } catch {
    return serialized;
  }
}

/** Remember a room this device joined, so it stays listed and openable without finding the invite again. */
export function saveJoinedRoom(pubkey: string, room: Omit<JoinedRoom, "joinedAt"> & { joinedAt?: number }): void {
  try {
    const key = roomMarkKey(room.host, room.id);
    const current = readJoinedRooms(pubkey);
    const others = current.filter(item => roomMarkKey(item.host, item.id) !== key);
    const existing = current.find(item => roomMarkKey(item.host, item.id) === key);
    // A refresh keeps the join time this device already recorded, so the time does not drift.
    const next = normalizeJoinedRoom({
      ...room,
      joinedAt: room.joinedAt ?? existing?.joinedAt ?? Math.floor(Date.now() / 1000),
    });
    if (!next) return;
    const serialized = JSON.stringify([next, ...others].slice(0, MAX_JOINED_ROOMS));
    // A room page refreshes its record on a timer. An unchanged list is not written again. The check
    // compares contents without order, so rotating several invites does not count as a change.
    const stored = localStorage.getItem(joinedRoomsKey(pubkey));
    if (stored !== null && canonicalRoomList(stored) === canonicalRoomList(serialized)) return;
    localStorage.setItem(joinedRoomsKey(pubkey), serialized);
    notifyPartyRoomChange(pubkey, room.host, room.id);
  } catch {
    // Storage unavailable: the room is still openable while its invite can be read.
  }
}

/** The invite shape a joined room can be opened with, from this device's own copy. */
function joinedInvite(source: { id: string; host: string; key: string; title: string; track: RoomTrack; queue: RoomTrack[]; queueVersion?: number; members: string[]; createdAt: number }): RoomInvite {
  return {
    id: `joined-${source.id}`,
    from: source.host,
    createdAt: source.createdAt,
    roomId: source.id,
    host: source.host,
    key: source.key,
    title: source.title,
    track: source.track,
    queue: source.queue,
    queueVersion: source.queueVersion,
    members: source.members,
  };
}

/** Rebuild a room from this device's joined copy, for when the room list has not loaded yet. */
export function roomFromJoined(room: JoinedRoom): ListeningRoom {
  return {
    id: room.id,
    host: room.host,
    createdAt: room.joinedAt,
    closed: room.closed === true,
    key: room.key,
    details: { title: room.title, track: room.track, host: room.host, members: room.members, queue: room.queue, queueVersion: room.queueVersion },
  };
}

/** Open a joined room without waiting for an invite scan, using the key kept on this device. */
export function joinedRoomToInvite(room: JoinedRoom): RoomInvite {
  return joinedInvite({ id: room.id, host: room.host, key: room.key, title: room.title, track: room.track, queue: room.queue, queueVersion: room.queueVersion, members: room.members, createdAt: room.joinedAt });
}

/**
 * Keep a room on this device whenever a member is actually in it, from whichever source opened it:
 * a join link, the room list, the host's record, or a live update.
 */
export function rememberRoomOnDevice(pubkey: string, room: ListeningRoom): void {
  if (room.host === pubkey || !isRoomKey(room.key)) return;
  saveJoinedRoom(pubkey, {
    id: room.id,
    host: room.host,
    key: room.key,
    title: room.details.title,
    track: room.details.track,
    queue: room.details.queue,
    queueVersion: room.details.queueVersion,
    members: room.details.members,
    closed: room.closed,
    joinedAt: room.createdAt,
  });
}

function joinedInviteFor(room: ListeningRoom): RoomInvite {
  return joinedInvite({ id: room.id, host: room.host, key: room.key, title: room.details.title, track: room.details.track, queue: room.details.queue, queueVersion: room.details.queueVersion, members: room.details.members, createdAt: room.createdAt });
}

/** Keep a readable invite on this device, so the room can be reopened without reading the message again. */
export function rememberJoined(pubkey: string, invite: RoomInvite): void {
  if (invite.host === pubkey) return;
  // A deleted room stays gone: a rescan, an invite page or a join link must not bring it back.
  if (isDeletedRoom(pubkey, invite.host, invite.roomId)) return;
  saveJoinedRoom(pubkey, {
    id: invite.roomId,
    host: invite.host,
    key: invite.key,
    title: invite.title,
    track: invite.track,
    queue: invite.queue,
    queueVersion: invite.queueVersion,
    members: invite.members,
    joinedAt: invite.createdAt,
  });
}

/** Deleted rooms are remembered so they never reappear while relays still hold copies. */
function deletedRoomsKey(pubkey: string) {
  return `ostrify-party-rooms-deleted-v1:${pubkey}`;
}

export interface DeletedRoomMark {
  /** "<host>:<roomId>" */
  key: string;
  roomId: string;
  host: string;
  title: string;
  requestedAt: number;
  /** Set once relays no longer return the room record. */
  confirmedAt?: number;
}

export function roomMarkKey(host: string, roomId: string): string {
  return `${host}:${roomId}`;
}

export function readDeletedRooms(pubkey: string): DeletedRoomMark[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(deletedRoomsKey(pubkey)) ?? "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((mark): mark is DeletedRoomMark => !!mark && typeof mark === "object"
      && typeof (mark as DeletedRoomMark).key === "string"
      && typeof (mark as DeletedRoomMark).roomId === "string"
      && typeof (mark as DeletedRoomMark).host === "string");
  } catch {
    return [];
  }
}

function saveDeletedRooms(pubkey: string, marks: DeletedRoomMark[]): void {
  try {
    localStorage.setItem(deletedRoomsKey(pubkey), JSON.stringify(marks.slice(-200)));
  } catch {
    // Storage unavailable: the room may reappear on this device.
  }
}

function addDeletedRoom(pubkey: string, room: { id: string; host: string; details: { title: string } }, requestedAt = Math.floor(Date.now() / 1000)): void {
  const key = roomMarkKey(room.host, room.id);
  const marks = readDeletedRooms(pubkey);
  const existing = marks.find(mark => mark.key === key);
  // The list checks for deletions on every refresh. An unchanged mark is left alone rather than rewritten.
  if (existing && existing.requestedAt === requestedAt && existing.title === room.details.title) return;
  const next = marks.filter(mark => mark.key !== key);
  next.push({ key, roomId: room.id, host: room.host, title: room.details.title, requestedAt });
  saveDeletedRooms(pubkey, next);
  notifyPartyRoomChange(pubkey, room.host, room.id);
}

/** Replace the deletion marks from a sync merge. Nothing was deleted on this device, so no change is announced. */
export function replaceDeletedRooms(pubkey: string, marks: DeletedRoomMark[]): void {
  saveDeletedRooms(pubkey, marks);
}

/** Replace the joined-room list from a sync merge. Nothing was joined on this device, so no change is announced. */
export function replaceJoinedRooms(pubkey: string, rooms: JoinedRoom[]): void {
  try {
    localStorage.setItem(joinedRoomsKey(pubkey), JSON.stringify(rooms.slice(0, MAX_JOINED_ROOMS)));
  } catch {
    // Storage unavailable: the rooms stay in memory for this visit only.
  }
}

type PartyRoomChangeListener = (dTag: string) => void;
const partyRoomChangeListeners = new Set<PartyRoomChangeListener>();

/** Listen for rooms or deletion marks written on this device, so the room sync can publish them. */
export function subscribePartyRoomLocalChanges(listener: PartyRoomChangeListener): () => void {
  partyRoomChangeListeners.add(listener);
  return () => { partyRoomChangeListeners.delete(listener); };
}

function partyRoomSyncMetaKey(pubkey: string) {
  return `ostrify-party-room-sync-meta-v1:${pubkey}`;
}

/** The time of the last local change per room `d` tag, so a local edit beats an older copy from another device. */
export function readPartyRoomSyncMeta(pubkey: string): Record<string, number> {
  try {
    const parsed = JSON.parse(localStorage.getItem(partyRoomSyncMetaKey(pubkey)) ?? "{}") as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const meta: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "number" && Number.isFinite(value)) meta[key] = value;
    }
    return meta;
  } catch {
    return {};
  }
}

export function writePartyRoomSyncMeta(pubkey: string, meta: Record<string, number>): void {
  try {
    localStorage.setItem(partyRoomSyncMetaKey(pubkey), JSON.stringify(meta));
  } catch {
    // Storage unavailable: the next sync falls back to the stored room times.
  }
}

/** A local change is newer than whatever another device wrote before, even within the same second. */
function notifyPartyRoomChange(pubkey: string, host: string, roomId: string): void {
  const dTag = partyRoomDTag(host, roomId);
  const meta = readPartyRoomSyncMeta(pubkey);
  meta[dTag] = Math.max(Math.floor(Date.now() / 1000), (meta[dTag] ?? 0) + 1);
  writePartyRoomSyncMeta(pubkey, meta);
  for (const listener of partyRoomChangeListeners) listener(dTag);
}

/** Drop a deletion mark, for a room the host has republished since the request. */
export function clearDeletedRoom(pubkey: string, host: string, roomId: string): void {
  const key = roomMarkKey(host, roomId);
  const marks = readDeletedRooms(pubkey);
  if (!marks.some(mark => mark.key === key)) return;
  saveDeletedRooms(pubkey, marks.filter(mark => mark.key !== key));
  notifyPartyRoomChange(pubkey, host, roomId);
}

function isDeletedRoom(pubkey: string, host: string, roomId: string): boolean {
  const key = roomMarkKey(host, roomId);
  return readDeletedRooms(pubkey).some(mark => mark.key === key);
}

/** Record that relays no longer hold these rooms, so the UI can stop saying the check is pending. */
function confirmDeletedRooms(pubkey: string, confirmedKeys: Set<string>): void {
  if (confirmedKeys.size === 0) return;
  const now = Math.floor(Date.now() / 1000);
  saveDeletedRooms(pubkey, readDeletedRooms(pubkey).map(mark =>
    confirmedKeys.has(mark.key) && !mark.confirmedAt ? { ...mark, confirmedAt: now } : mark));
}

/**
 * Rooms this device hosts, stored locally. Your own rooms must stay openable even if the
 * relays you publish to are not all readable right now, so the local copy is the fallback.
 */
function hostedRoomsKey(pubkey: string) {
  return `ostrify-party-rooms-hosted-v1:${pubkey}`;
}

export function isStoredRoom(value: unknown): value is ListeningRoom {
  if (!value || typeof value !== "object") return false;
  const room = value as Record<string, unknown>;
  const details = room.details as Record<string, unknown> | undefined;
  return typeof room.id === "string" && /^[0-9a-f]{24}$/.test(room.id)
    && typeof room.host === "string" && HEX.test(room.host)
    && typeof room.createdAt === "number"
    && typeof room.closed === "boolean"
    && isRoomKey(room.key)
    && !!details && isRoomDetails(details);
}

/** A room this device hosts, from its local copy, which holds the latest queue and closed state. */
export function readHostedRoom(pubkey: string, roomId: string): ListeningRoom | undefined {
  return readHostedRooms(pubkey).find(room => room.id === roomId);
}

export function readHostedRooms(pubkey: string): ListeningRoom[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(hostedRoomsKey(pubkey)) ?? "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter(isStoredRoom) : [];
  } catch {
    return [];
  }
}

function saveHostedRoom(pubkey: string, room: ListeningRoom): void {
  try {
    const rooms = readHostedRooms(pubkey).filter(existing => existing.id !== room.id);
    rooms.push(room);
    const serialized = JSON.stringify(rooms.slice(-100));
    // An unchanged copy is not written or synced again.
    if (localStorage.getItem(hostedRoomsKey(pubkey)) === serialized) return;
    localStorage.setItem(hostedRoomsKey(pubkey), serialized);
    notifyPartyRoomChange(pubkey, room.host, room.id);
  } catch {
    // Storage unavailable: the room still works from its relay record when that is reachable.
  }
}

/** Replace the hosted-room list from a sync merge. Nothing changed on this device, so no change is announced. */
export function replaceHostedRooms(pubkey: string, rooms: ListeningRoom[]): void {
  try {
    localStorage.setItem(hostedRoomsKey(pubkey), JSON.stringify(rooms.filter(isStoredRoom).slice(-100)));
  } catch {
    // Storage unavailable: the rooms stay in memory for this visit only.
  }
}

function forgetHostedRoom(pubkey: string, roomId: string): void {
  try {
    localStorage.setItem(hostedRoomsKey(pubkey), JSON.stringify(readHostedRooms(pubkey).filter(room => room.id !== roomId)));
    notifyPartyRoomChange(pubkey, pubkey, roomId);
  } catch {
    // Storage unavailable: the room may still appear on this device.
  }
  // A deleted room has no invitations left to send again.
  forgetUndeliveredInvites(pubkey, roomId);
}

/** An invitation to one of your rooms that did not reach a member, so the room can offer to send it again. */
export interface UndeliveredInvite {
  pubkey: string;
  /** Why the invitation could not be delivered, in the words shown when it was last tried. */
  reason: string;
  /** When it was last tried, in milliseconds. */
  at: number;
}

/** Rooms with undelivered invitations kept for one account, and invitations kept for one room. */
const MAX_UNDELIVERED_ROOMS = 100;
const MAX_UNDELIVERED_PER_ROOM = 50;
const NO_UNDELIVERED: UndeliveredInvite[] = [];

function undeliveredKey(pubkey: string): string {
  return `ostrify-party-room-undelivered-v1:${pubkey}`;
}

/** Undelivered invitations per room id, then per member. Malformed entries are dropped. */
function readUndeliveredRooms(pubkey: string): Record<string, Record<string, UndeliveredInvite>> {
  try {
    const parsed = JSON.parse(localStorage.getItem(undeliveredKey(pubkey)) ?? "{}") as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const rooms: Record<string, Record<string, UndeliveredInvite>> = {};
    for (const [roomId, members] of Object.entries(parsed as Record<string, unknown>).slice(-MAX_UNDELIVERED_ROOMS)) {
      if (!IDENTIFIER.test(roomId) || !members || typeof members !== "object") continue;
      const invitations: Record<string, UndeliveredInvite> = {};
      for (const [member, value] of Object.entries(members as Record<string, unknown>).slice(0, MAX_UNDELIVERED_PER_ROOM)) {
        if (!HEX.test(member) || !value || typeof value !== "object") continue;
        const { reason, at } = value as Partial<UndeliveredInvite>;
        if (typeof reason !== "string" || typeof at !== "number" || !Number.isFinite(at)) continue;
        invitations[member] = { pubkey: member, reason: reason.slice(0, 500), at };
      }
      if (Object.keys(invitations).length > 0) rooms[roomId] = invitations;
    }
    return rooms;
  } catch {
    return {};
  }
}

const undeliveredListeners = new Set<() => void>();
/** Lists already built for open screens. A change drops them, so each screen re-reads once and re-renders. */
const undeliveredLists = new Map<string, UndeliveredInvite[]>();

function writeUndeliveredRooms(pubkey: string, rooms: Record<string, Record<string, UndeliveredInvite>>): void {
  try {
    const serialized = JSON.stringify(rooms);
    if (localStorage.getItem(undeliveredKey(pubkey)) !== serialized) localStorage.setItem(undeliveredKey(pubkey), serialized);
  } catch {
    // Storage unavailable: the failure is still shown for this visit.
  }
  undeliveredLists.clear();
  for (const listener of undeliveredListeners) listener();
}

/** Members whose invitation to one of your rooms did not reach them, most recently tried first. */
export function readUndeliveredInvites(hostPubkey: string | undefined, roomId: string): UndeliveredInvite[] {
  if (!hostPubkey || !IDENTIFIER.test(roomId)) return NO_UNDELIVERED;
  const key = `${hostPubkey}\n${roomId}`;
  let list = undeliveredLists.get(key);
  if (!list) {
    list = Object.values(readUndeliveredRooms(hostPubkey)[roomId] ?? {}).sort((left, right) => right.at - left.at);
    undeliveredLists.set(key, list);
  }
  return list;
}

/**
 * Remember which invitations to one of your rooms reached their members and which did not. Kept on
 * this device only: it says what to try again here, and nothing about it is published.
 */
export function recordInviteDelivery(hostPubkey: string, roomId: string, delivered: string[], failed: { pubkey: string; reason: string }[]): void {
  const rooms = readUndeliveredRooms(hostPubkey);
  const invitations = { ...(rooms[roomId] ?? {}) };
  for (const pubkey of delivered) delete invitations[pubkey];
  const at = Date.now();
  for (const { pubkey, reason } of failed) invitations[pubkey] = { pubkey, reason: reason.slice(0, 500), at };
  if (Object.keys(invitations).length > 0) rooms[roomId] = invitations;
  else delete rooms[roomId];
  writeUndeliveredRooms(hostPubkey, rooms);
}

function forgetUndeliveredInvites(hostPubkey: string, roomId: string): void {
  const rooms = readUndeliveredRooms(hostPubkey);
  if (!rooms[roomId]) return;
  delete rooms[roomId];
  writeUndeliveredRooms(hostPubkey, rooms);
}

/** Undelivered invitations to one of your rooms, kept current while the screen is open. */
export function useUndeliveredInvites(hostPubkey: string | undefined, roomId: string): UndeliveredInvite[] {
  return useSyncExternalStore(
    listener => {
      undeliveredListeners.add(listener);
      return () => { undeliveredListeners.delete(listener); };
    },
    () => readUndeliveredInvites(hostPubkey, roomId),
  );
}

/** Keys from the older key-only cache, kept so rooms made before this change stay openable. */
function readHostedKeys(pubkey: string): Map<string, string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(`ostrify-listening-room-keys:${pubkey}`) ?? "{}") as unknown;
    if (!parsed || typeof parsed !== "object") return new Map();
    return new Map(Object.entries(parsed as Record<string, unknown>).filter((entry): entry is [string, string] => isRoomKey(entry[1])));
  } catch {
    return new Map();
  }
}

/** Parse the JSON payload newer invites carry, ignoring anything malformed. */
function parseInvitePayload(value: string | undefined): InvitePayload | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(value) as Partial<InvitePayload>;
    const track = normalizeRoomTrack(parsed.track);
    if (!track) return undefined;
    if (typeof parsed.title !== "string") return undefined;
    const members = Array.isArray(parsed.members) ? parsed.members.filter((member): member is string => typeof member === "string" && HEX.test(member)) : [];
    return { title: parsed.title.slice(0, 200), track, queue: normalizeRoomQueue(parsed.queue), queueVersion: readQueueVersion(parsed.queueVersion), members };
  } catch {
    return undefined;
  }
}

/** Most gift wraps opened for one scan. Each unwrap may need a signer round trip, so this stays bounded. */
const MAX_WRAP_SCAN = 60;

/**
 * Relays a user's invites and DM relay list are read from: the app's read relays, plus the account's own
 * NIP-65 read relays when they are enabled. Every invite read uses this, so a fresh browser looks in the
 * same places as the device that sent the invite.
 */
function inviteReadRelays(config: AppConfig, pubkey: string): string[] {
  return [...new Set([
    ...getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, pubkey, config.excludedUserRelays),
    ...config.appRelayMetadata.relays.filter(relay => relay.read).map(relay => relay.url),
  ])];
}

async function inviteRelays(
  user: NonNullable<ReturnType<typeof useCurrentUser>["user"]>,
  nostr: ReturnType<typeof useNostr>["nostr"],
  signal: AbortSignal,
  readRelays: string[],
): Promise<string[]> {
  // Invites are stored on the user's own NIP-17 DM relays (kind 10050), not the app's default relays.
  // Read with the same bounded, wait-for-relays helper as the rest of the app. The shared feed pool
  // stops early, so a fresh browser with no open connections could miss the list and hide every invite.
  const dmEvents = (await queryLibraryEvents(nostr, readRelays, [{ kinds: [10050], authors: [user.pubkey], limit: 10 }], signal, { waitForAll: true })).events;
  return [...new Set((dmEvents.sort((a, b) => b.created_at - a.created_at)[0]?.tags ?? [])
    .filter(([name]) => name === "relay")
    .map(([, url]) => url)
    .filter((url): url is string => typeof url === "string" && url.startsWith("wss://")))].slice(0, 5);
}

/** What looking at one gift wrap turned up. */
type InviteUnwrapResult =
  | { status: "invite"; invite: RoomInvite }
  | { status: "none" }
  | { status: "failed" };

/** Read a verified kind-14 rumor as a room invite, when it carries a valid invite tag. */
function inviteFromRumor(rumor: Rumor): RoomInvite | undefined {
  const tag = rumor.tags.find(([name]) => name === INVITE_TAG);
  if (!tag || tag.length < 5 || !/^[0-9a-f]{24}$/.test(tag[1]) || !isRoomKey(tag[2])) return undefined;
  const roomId = tag[1];
  const roomKey = tag[2];
  const payload = parseInvitePayload(tag[4]);
  const host = payload && HEX.test(tag[3]) ? tag[3] : (HEX.test(tag[4]) ? tag[4] : "");
  if (!HEX.test(host)) return undefined;
  return payload
    ? { id: rumor.id, from: rumor.pubkey, createdAt: rumor.created_at, roomId, host, key: roomKey, title: payload.title, track: payload.track, queue: normalizeRoomQueue(payload.queue), queueVersion: payload.queueVersion, members: payload.members }
    : {
      id: rumor.id, from: rumor.pubkey, createdAt: rumor.created_at, roomId, host, key: roomKey,
      title: tag[3].slice(0, 200), track: { id: "", url: "", title: "", kind: "music", pubkey: "", topics: [], createdAt: 0 }, queue: [],
      members: [rumor.pubkey, ...(HEX.test(tag[4]) ? [tag[4]] : [])],
    };
}

/**
 * Unwrap one gift wrap into a room invite. What a wrap turned out to be is remembered per account
 * (its classification only, never its contents), so later scans skip it without asking the signer.
 * A wrap the signer could not open is only set aside for this session: it is never stored as
 * "not an invite", because that would hide the room for good.
 */
async function unwrapInvite(
  user: NonNullable<ReturnType<typeof useCurrentUser>["user"]>,
  wrap: NostrEvent,
): Promise<InviteUnwrapResult> {
  const known = wrapLedgerFor(user.pubkey).get(wrap.id);
  if (known) {
    if (known.label !== "room-invite") return { status: "none" };
    // A remembered invite is rebuilt from this device's own copy of the joined room.
    const joined = known.roomId && known.host
      ? readJoinedRooms(user.pubkey).find(room => room.id === known.roomId && room.host === known.host)
      : undefined;
    if (joined) return { status: "invite", invite: joinedRoomToInvite(joined) };
    // No device copy to rebuild from: open it again below rather than lose the room.
  }
  if (hasWrapFailure(user.pubkey, wrap.id)) return { status: "failed" };
  if (!user.signer.nip44) return { status: "none" };

  let sealJson: string;
  try {
    sealJson = await user.signer.nip44.decrypt(wrap.pubkey, wrap.content);
  } catch {
    rememberWrapFailure(user.pubkey, wrap.id, wrap.pubkey);
    return { status: "failed" };
  }

  // The seal opened. Anything that fails to parse or verify from here on is not a room invite.
  const seal = readSeal(sealJson);
  if (!seal) {
    rememberWrapLabel(user.pubkey, { id: wrap.id, label: "other", author: wrap.pubkey });
    return { status: "none" };
  }

  let rumorJson: string;
  try {
    rumorJson = await user.signer.nip44.decrypt(seal.pubkey, seal.content);
  } catch {
    // The seal was readable but the message inside was not. That is a failed request, not a
    // message this account cannot read, so it is left to be tried again rather than skipped.
    rememberWrapFailure(user.pubkey, wrap.id, wrap.pubkey);
    return { status: "failed" };
  }

  // Both layers opened, so whatever the message is, this wrap needs no further work.
  const rumor = readRumor(rumorJson, seal.pubkey);
  const invite = rumor ? inviteFromRumor(rumor) : undefined;
  if (invite) {
    rememberWrapLabel(user.pubkey, { id: wrap.id, label: "room-invite", author: wrap.pubkey, roomId: invite.roomId, host: invite.host });
    return { status: "invite", invite };
  }
  // A friend message is labelled as such so the friends inbox still opens it (its contents are kept
  // in memory only). Everything else is opened and skipped by both inboxes from now on.
  rememberWrapLabel(user.pubkey, { id: wrap.id, label: rumor && rumorHasFriendTag(rumor.tags) ? "friend-message" : "other", author: wrap.pubkey });
  return { status: "none" };
}

interface InviteScan {
  invites: RoomInvite[];
  /** The signer could not open at least one message, so a room may still be waiting behind it. */
  signerFailed: boolean;
}

/**
 * Scan the user's NIP-17 inbox for party room invites. Newest wraps are read first and the scan
 * stops as soon as `stopWhen` matches, so opening a join link does not decrypt the whole inbox.
 */
async function scanInvites(
  user: NonNullable<ReturnType<typeof useCurrentUser>["user"]>,
  nostr: ReturnType<typeof useNostr>["nostr"],
  signal: AbortSignal,
  readRelays: string[],
  options: { stopWhen?: (invite: RoomInvite) => boolean; limit?: number } = {},
): Promise<InviteScan> {
  if (!user.signer.nip44) return { invites: [], signerFailed: false };
  const dmRelays = await inviteRelays(user, nostr, signal, readRelays);
  if (dmRelays.length === 0) return { invites: [], signerFailed: false };
  const wraps = (await queryLibraryEvents(nostr, dmRelays, [{ kinds: [1059], "#p": [user.pubkey], limit: 300 }], signal, { waitForAll: true })).events
    .filter(wrap => verifyEvent(wrap))
    .sort((left, right) => right.created_at - left.created_at)
    .slice(0, options.limit ?? MAX_WRAP_SCAN);
  const invites: RoomInvite[] = [];
  let signerFailed = false;
  for (const wrap of wraps) {
    if (signal.aborted) break;
    const result = await unwrapInvite(user, wrap);
    if (result.status === "failed") {
      signerFailed = true;
      continue;
    }
    if (result.status !== "invite") continue;
    invites.push(result.invite);
    if (options.stopWhen?.(result.invite)) break;
  }
  return { invites: invites.sort((left, right) => right.createdAt - left.createdAt), signerFailed };
}

/**
 * Room reads must never throw: the rooms saved on this device are exactly what has to keep working when
 * a relay is slow or refuses.
 */
const readOrEmpty = queryLibraryEventsSafe;

/** Read room invites addressed to the user. */
async function readInvites(
  user: NonNullable<ReturnType<typeof useCurrentUser>["user"]>,
  nostr: ReturnType<typeof useNostr>["nostr"],
  signal: AbortSignal,
  readRelays: string[],
): Promise<InviteScan> {
  return scanInvites(user, nostr, signal, readRelays);
}

/**
 * Let a person check again for a room invite: forget what was remembered about the link's own
 * message, and this session's failed attempts, so the signer is really asked again.
 */
export function retryRoomInviteLookup(pubkey: string, wrapAuthor?: string): void {
  if (wrapAuthor && HEX.test(wrapAuthor)) forgetWrapByAuthor(pubkey, wrapAuthor);
  forgetWrapFailures(pubkey);
}

/** Result of looking for the invite to one room. */
export interface RoomInviteLookup {
  invite: RoomInvite | null;
  /** The signer could not open at least one message; checking again may still find the room. */
  signerFailed: boolean;
}

/** Find the invite for one room, for a join link opened in a fresh tab. */
export function useListeningRoomInvite(roomId: string, host?: string, enabled = true, wrapPubkey?: string) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const relayUrls = inviteReadRelays(config, user?.pubkey ?? "");
  const wrap = wrapPubkey && HEX.test(wrapPubkey) ? wrapPubkey : "";
  return useQuery({
    queryKey: ["party-room-invite", user?.pubkey ?? "", roomId, host ?? "", wrap],
    enabled: enabled && !!user?.signer.nip44 && /^[0-9a-f]{24}$/.test(roomId),
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }): Promise<RoomInviteLookup> => {
      if (!user) return { invite: null, signerFailed: false };
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
      const matches = (invite: RoomInvite) => invite.roomId === roomId && (!host || invite.host === host);
      let signerFailed = false;
      // A link that names its invite needs one fetch and one decrypt, so no inbox scan is required.
      if (wrap) {
        const direct = await readInviteByWrap(user, nostr, wrap, timeout, relayUrls).catch((): InviteUnwrapResult => ({ status: "none" }));
        if (direct.status === "invite" && matches(direct.invite)) {
          rememberJoined(user.pubkey, direct.invite);
          return { invite: direct.invite, signerFailed: false };
        }
        signerFailed = direct.status === "failed";
      }
      // Older links, or a message the relays did not return, fall back to scanning the newest messages.
      const scan = await scanInvites(user, nostr, timeout, relayUrls, { stopWhen: matches })
        .catch((): InviteScan => ({ invites: [], signerFailed: true }));
      const found = scan.invites.find(matches) ?? null;
      // Opening a join link is often the only time an invite is read. Keeping it means the room stays
      // listed and openable after the message has scrolled out of the scan.
      if (found) rememberJoined(user.pubkey, found);
      return { invite: found, signerFailed: signerFailed || scan.signerFailed };
    },
  });
}

export interface InvitedRoomState {
  /** The newest room record the relays returned, decrypted with the invite's key. */
  room: ListeningRoom | null;
  /** The host has asked for this room to be deleted. */
  deleted: boolean;
}

/**
 * Read one invited room's record and any deletion request, using only the invite. The inbox
 * scan's own deletion check is skipped on this path, so it is repeated here.
 */
export function useInvitedRoom(invite: RoomInvite | null | undefined, options: { pollMs?: number } = {}) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const relayUrls = getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? "", config.excludedUserRelays);
  return useQuery({
    queryKey: ["party-room-record", user?.pubkey ?? "", invite?.host ?? "", invite?.roomId ?? "", invite?.key ?? ""],
    enabled: !!user && !!invite && HEX.test(invite.host) && invite.host !== user.pubkey,
    staleTime: 15_000,
    refetchInterval: options.pollMs,
    queryFn: async ({ signal }): Promise<InvitedRoomState> => {
      if (!user || !invite) return { room: null, deleted: false };
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
      const address = `${ROOM_KIND}:${invite.host}:${invite.roomId}`;
      const hostRelays = await outboxRelaysForAuthors(nostr, relayUrls, [invite.host], timeout);
      const relays = [...new Set([...relayUrls, ...hostRelays])];
      const [records, deletions] = await Promise.all([
        readOrEmpty(nostr, relays, [{ kinds: [ROOM_KIND], authors: [invite.host], "#d": [invite.roomId], limit: 5 }], timeout),
        readOrEmpty(nostr, relays, [{ kinds: [5], authors: [invite.host], "#a": [address], limit: 20 }], timeout),
      ]);
      const keys = new Map([[invite.roomId, invite.key]]);
      const newest = records.events
        .filter(event => verifyEvent(event) && event.pubkey === invite.host && event.tags.some(([name, value]) => name === "t" && value === ROOM_APP_TAG))
        .map(event => roomFromEvent(event, keys))
        .filter((room): room is ListeningRoom => !!room && room.host === invite.host)
        .sort((left, right) => right.createdAt - left.createdAt)[0];
      // A request is trusted only when it verifies, comes from the host, and names this room. Relays can
      // return events that do not match a filter, and a wrong mark would hide the room for good.
      const requestedAt = Math.max(0, ...deletions.events
        .filter(event => verifyEvent(event) && event.pubkey === invite.host
          && event.tags.some(([name, value]) => name === "a" && value === address))
        .map(event => event.created_at));
      // NIP-09: a request covers the records that existed when it was published. A newer record means the
      // host has republished the room, so it is live again.
      if (requestedAt > 0 && requestedAt >= (newest?.createdAt ?? 0)) {
        addDeletedRoom(user.pubkey, { id: invite.roomId, host: invite.host, details: { title: invite.title } }, requestedAt);
        return { room: null, deleted: true };
      }
      const mark = readDeletedRooms(user.pubkey).find(item => item.key === roomMarkKey(invite.host, invite.roomId));
      if (mark && newest && newest.createdAt > mark.requestedAt) clearDeletedRoom(user.pubkey, invite.host, invite.roomId);
      // The room's own record was read and no request names it, so any mark on this device is wrong.
      if (newest && requestedAt === 0) clearDeletedRoom(user.pubkey, invite.host, invite.roomId);
      if (isDeletedRoom(user.pubkey, invite.host, invite.roomId)) return { room: null, deleted: true };
      // Keep this device's copy current, so the room opens next time without reading the record.
      saveJoinedRoom(user.pubkey, {
        id: invite.roomId,
        host: invite.host,
        key: invite.key,
        title: newest?.details.title ?? invite.title,
        track: newest?.details.track ?? invite.track,
        queue: newest?.details.queue ?? invite.queue,
        queueVersion: newest?.details.queueVersion ?? invite.queueVersion,
        members: newest?.details.members ?? invite.members,
        // Without a readable record, keep the closed state this device already knows.
        closed: newest ? newest.closed : (readJoinedRooms(user.pubkey).find(item => item.id === invite.roomId && item.host === invite.host)?.closed === true),
        joinedAt: newest?.createdAt ?? invite.createdAt,
      });
      return { room: newest ?? null, deleted: false };
    },
  });
}

/** Fetch and open the single invite whose gift wrap has this public key. */
async function readInviteByWrap(
  user: NonNullable<ReturnType<typeof useCurrentUser>["user"]>,
  nostr: ReturnType<typeof useNostr>["nostr"],
  wrapPubkey: string,
  signal: AbortSignal,
  readRelays: string[],
): Promise<InviteUnwrapResult> {
  const dmRelays = await inviteRelays(user, nostr, signal, readRelays);
  if (dmRelays.length === 0) return { status: "none" };
  const [wrap] = (await queryLibraryEvents(nostr, dmRelays, [{ kinds: [1059], authors: [wrapPubkey], "#p": [user.pubkey], limit: 1 }], signal, { waitForAll: true })).events
    .filter(event => verifyEvent(event));
  return wrap ? unwrapInvite(user, wrap) : { status: "none" };
}

/** Close a room: republish its record with status ended. History stays and the host can reopen. */
export function useCloseListeningRoom() {
  const { user } = useCurrentUser();
  const { mutateAsync: publish } = useLibraryPublish();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ room, open }: { room: ListeningRoom; open: boolean }) => {
      if (!user || user.pubkey !== room.host) throw new Error("Only the host can close this room.");
      await publish({
        kind: ROOM_KIND,
        content: encryptForRoom(room.key, room.details),
        tags: roomRecordTags(room.id, user.pubkey, room.details.members, open),
      });
      // Keep the local copy in step so the closed state shows even if relays are unreachable.
      saveHostedRoom(user.pubkey, { ...room, closed: !open, createdAt: Math.floor(Date.now() / 1000) });
      return { open };
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["listening-rooms"] }),
  });
}

/**
 * Delete a room: publish a NIP-09 deletion request for the room record and the host's
 * own chat messages. Relays may ignore it and copies already delivered to members
 * cannot be recalled, so callers should say so before running this.
 */
export function useDeleteListeningRoom() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { mutateAsync: publish } = useLibraryPublish();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (room: ListeningRoom) => {
      if (!user || user.pubkey !== room.host) throw new Error("Only the host can delete this room.");
      const address = `${ROOM_KIND}:${room.host}:${room.id}`;
      // Remove it from Ostrify straight away, then ask relays to drop their copies. Waiting for
      // relays before hiding the room would make deletion look broken when a relay never complies.
      forgetHostedKey(user.pubkey, room.id);
      addDeletedRoom(user.pubkey, room);
      void queryClient.invalidateQueries({ queryKey: ["listening-rooms"] });
      // Only the host's own chat messages can be requested; relays ignore requests for other authors.
      const ownMessages = await nostr.query([{ kinds: [ROOM_CHAT_KIND], authors: [user.pubkey], '#a': [address], limit: 500 }], { signal: AbortSignal.timeout(8000) });
      try {
        await publish({
          kind: 5,
          content: "Ostrify Party Room deleted by the host.",
          tags: [
            ["a", address],
            ["k", String(ROOM_KIND)],
            ...ownMessages.map(event => ["e", event.id]),
            ...(ownMessages.length ? [["k", String(ROOM_CHAT_KIND)]] : []),
          ],
        });
      } catch (error) {
        throw new Error(`Removed from Ostrify, but relays were not told: ${error instanceof Error ? error.message : "unknown error"}`, { cause: error });
      }
      return { deletedMessages: ownMessages.length };
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["listening-rooms"] }),
  });
}

function forgetHostedKey(pubkey: string, roomId: string): void {
  forgetHostedRoom(pubkey, roomId);
  // Also drop the key-only entry used by rooms created before local room records existed.
  try {
    const legacyKey = `ostrify-listening-room-keys:${pubkey}`;
    const parsed = JSON.parse(localStorage.getItem(legacyKey) ?? "{}") as Record<string, unknown>;
    delete parsed[roomId];
    localStorage.setItem(legacyKey, JSON.stringify(parsed));
  } catch {
    // Storage unavailable: nothing to clean up.
  }
}

/**
 * Publish the room record. The record is addressable, so the newest publish replaces the previous one.
 * The created_at is kept strictly newer than the local copy, so two quick updates cannot tie.
 */
async function publishRoomRecord(
  publish: ReturnType<typeof useLibraryPublish>["mutateAsync"],
  user: NonNullable<ReturnType<typeof useCurrentUser>["user"]>,
  roomId: string,
  roomKey: string,
  details: RoomDetails,
  open: boolean,
  previousCreatedAt: number,
): Promise<number> {
  const createdAt = Math.max(Math.floor(Date.now() / 1000), previousCreatedAt + 1);
  await publish({
    kind: ROOM_KIND,
    content: encryptForRoom(roomKey, details),
    created_at: createdAt,
    tags: roomRecordTags(roomId, user.pubkey, details.members, open),
  });
  return createdAt;
}

/**
 * The newest queue version the host knows about. Takes the relay copy and this device's copy,
 * so a publish that has not come back from relays yet still moves the version forward.
 */
function knownQueueVersion(pubkey: string, room: ListeningRoom): number {
  const local = readHostedRooms(pubkey).find(item => item.id === room.id);
  return Math.max(roomQueueVersion(room.details), local ? roomQueueVersion(local.details) : 0);
}

/**
 * Send a room's queue over the live channel, so members have it within seconds. The room record stays
 * the durable copy. Sends are best effort, and a failure is covered by the record.
 */
export function useLiveRoomQueueSender() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const mesh = useRoomMeshContext();
  // The mesh is created after the first render, so read it through a ref inside the returned callback.
  const meshRef = useRef(mesh);
  useEffect(() => {
    meshRef.current = mesh;
  }, [mesh]);
  return (room: ListeningRoom, details: RoomDetails) => {
    if (!user?.signer.nip44 || user.pubkey !== room.host || details.queue.length === 0) return;
    const payload = { version: roomQueueVersion(details), queue: details.queue, updatedAt: details.queueUpdatedAt ?? 0 };
    // Prefer the encrypted Worker live channel; also send over connected mesh peers and fall back
    // to a signed Nostr event only when neither live channel took it.
    const current = meshRef.current;
    const message = { t: "queue" as const, ...payload };
    const viaWorker = current?.roomId === room.id && current.sendLive(message, "queue");
    const viaMesh = current?.roomId === room.id && current.active;
    if (viaMesh) current.broadcast(message);
    if (viaWorker || viaMesh) {
      updateRoomSync(room.id, { lastSentAt: Date.now() });
      return;
    }
    noteSignedBeat(user.pubkey);
    void sendLiveRoomEvent({
      nostr,
      relays: hostWriteRelays(config, user.pubkey),
      signEvent: template => user.signer.signEvent(template),
      roomKey: room.key,
      host: room.host,
      roomId: room.id,
      kind: ROOM_QUEUE_KIND,
      payload,
      alt: "Ostrify Party Room queue",
    })
      .then(accepted => updateRoomSync(room.id, { lastSentAt: Date.now(), lastSentAccepted: accepted }))
      .catch(() => { /* The room record carries the same queue. */ });
  };
}

/**
 * Replace the room's queue with the host's current queue. Each change gets the next version, so members
 * apply only the newest list. Callers should skip the publish when the queue has not changed.
 * The queue is sent over the live channel first, so members see it in seconds; the record follows.
 */
export function useUpdateRoomQueue() {
  const { user } = useCurrentUser();
  const { mutateAsync: publish } = useLibraryPublish();
  const queryClient = useQueryClient();
  const sendLive = useLiveRoomQueueSender();

  return useMutation({
    mutationFn: async ({ room, queue }: { room: ListeningRoom; queue: RoomTrack[] }) => {
      if (!user?.signer.nip44 || user.pubkey !== room.host) throw new Error("Only the host can update this room's queue.");
      if (room.closed) throw new Error("Reopen the room before updating its queue.");
      const shared = normalizeRoomQueue(queue);
      if (shared.length === 0) throw new Error("The queue is empty, so there is nothing to share.");
      const now = Math.floor(Date.now() / 1000);
      const details: RoomDetails = {
        ...room.details,
        queue: shared,
        queueVersion: knownQueueVersion(user.pubkey, room) + 1,
        queueUpdatedAt: now,
        host: user.pubkey,
      };
      sendLive(room, details);
      const createdAt = await publishRoomRecord(publish, user, room.id, room.key, details, true, room.createdAt);
      saveHostedRoom(user.pubkey, { ...room, closed: false, createdAt, details });
      return details;
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["listening-rooms"] }),
  });
}

/**
 * Add people to an open room. The host republishes the record with the longer member list, then sends
 * each new person an invite carrying the room key. A member who is already in the room is sent the
 * invite again without republishing the record, for when their first invite did not reach them.
 * Only the host can invite.
 */
export function useInviteToListeningRoom() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { mutateAsync: publish } = useLibraryPublish();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ room, pubkeys }: { room: ListeningRoom; pubkeys: string[] }) => {
      if (!user?.signer.nip44) throw new Error("Sign in with a signer that supports NIP-44 to invite people.");
      if (user.pubkey !== room.host) throw new Error("Only the host can invite people to this room.");
      if (room.closed) throw new Error("Reopen the room before inviting people.");
      const invitees = [...new Set(pubkeys)].filter(pubkey => HEX.test(pubkey) && pubkey !== user.pubkey);
      const added = invitees.filter(pubkey => !room.details.members.includes(pubkey));
      if (invitees.length === 0) throw new Error("Those people are already in the room.");
      const members = [...room.details.members, ...added];
      const details: RoomDetails = { ...room.details, host: user.pubkey, members };
      const createdAt = added.length > 0
        ? await publishRoomRecord(publish, user, room.id, room.key, details, true, room.createdAt)
        : room.createdAt;
      saveHostedRoom(user.pubkey, { ...room, createdAt, details });

      const outcome = await sendInvites(user, nostr, invitees, {
        roomId: room.id,
        roomKey: room.key,
        host: user.pubkey,
        title: details.title,
        track: details.track,
        queue: details.queue,
        queueVersion: roomQueueVersion(details),
        members,
      });
      recordInviteDelivery(user.pubkey, room.id, outcome.delivered, outcome.failures);
      return { added: added.length, failures: outcome.failures };
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["listening-rooms"] }),
  });
}

/** Create a room for a track and invite friends. Only invited friends receive the room key. */
export function useCreateListeningRoom() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { mutateAsync: publish } = useLibraryPublish();

  return useMutation({
    mutationFn: async ({ track, title, inviteePubkeys, queue }: { track: Track; title: string; inviteePubkeys: string[]; queue?: Track[] }) => {
      if (!user?.signer.nip44) throw new Error("Sign in with a signer that supports NIP-44 to create a room.");
      const roomId = randomRoomId();
      const roomKey = newRoomKey();
      const members = [...new Set([user.pubkey, ...inviteePubkeys])].filter(pubkey => HEX.test(pubkey));
      const hostTrack = roomTrackFrom(track);
      // The host's queue travels with the room, so every member plays the same list in the same order.
      // The playing track leads when it is not already part of that queue.
      const queueTracks = normalizeRoomQueue((queue ?? []).map(roomTrackFrom));
      const queueHasHostTrack = queueTracks.some(item => item.id === hostTrack.id && item.url === hostTrack.url);
      const sharedQueue = normalizeRoomQueue(queueHasHostTrack ? queueTracks : [hostTrack, ...queueTracks]);
      const createdAt = Math.floor(Date.now() / 1000);
      const details: RoomDetails = {
        title: title.trim().slice(0, 120) || `${track.title} party room`,
        track: hostTrack,
        queue: sharedQueue,
        queueVersion: 1,
        queueUpdatedAt: createdAt,
        host: user.pubkey,
        members,
      };
      const content = encryptForRoom(roomKey, details);
      await publish({
        kind: ROOM_KIND,
        content,
        tags: roomRecordTags(roomId, user.pubkey, [], true),
      });
      saveHostedRoom(user.pubkey, {
        id: roomId,
        host: user.pubkey,
        createdAt,
        closed: false,
        key: roomKey,
        details,
      });

      // Invites go as NIP-17 private messages, so only the invitee can read the room key.
      const outcome = await sendInvites(user, nostr, members.filter(pubkey => pubkey !== user.pubkey), { roomId, roomKey, host: user.pubkey, title: details.title, track: details.track, queue: sharedQueue, queueVersion: details.queueVersion, members });
      recordInviteDelivery(user.pubkey, roomId, outcome.delivered, outcome.failures);
      return { roomId, failures: outcome.failures };
    },
  });
}

/** What an invite says about its room. It carries the queue and members, so a room opens even before its record is found. */
interface RoomInviteMessage {
  roomId: string;
  roomKey: string;
  host: string;
  title: string;
  track: RoomDetails["track"];
  queue: RoomDetails["queue"];
  queueVersion?: number;
  members: string[];
}

/**
 * Send an invite to each person in turn. One invitation failing never stops the next, so the result
 * says who was reached and why the others were not.
 */
async function sendInvites(
  user: NonNullable<ReturnType<typeof useCurrentUser>["user"]>,
  nostr: ReturnType<typeof useNostr>["nostr"],
  invitees: string[],
  invite: RoomInviteMessage,
): Promise<{ delivered: string[]; failures: { pubkey: string; reason: string }[] }> {
  const delivered: string[] = [];
  const failures: { pubkey: string; reason: string }[] = [];
  for (const invitee of invitees) {
    try {
      await sendInvite(user, nostr, invitee, invite);
      delivered.push(invitee);
    } catch (error) {
      failures.push({ pubkey: invitee, reason: error instanceof Error ? error.message : "The invite could not be sent just now. Try again." });
    }
  }
  return { delivered, failures };
}

async function sendInvite(
  user: NonNullable<ReturnType<typeof useCurrentUser>["user"]>,
  nostr: ReturnType<typeof useNostr>["nostr"],
  recipient: string,
  invite: RoomInviteMessage,
): Promise<void> {
  if (!user.signer.nip44) throw new Error("Your signer must support NIP-44.");
  // The wrap's key is chosen first, so its public key can go into the join link inside the message.
  const wrapKey = generateSecretKey();
  const wrapPubkey = getPublicKey(wrapKey);
  const unsigned = {
    kind: 14,
    pubkey: user.pubkey,
    created_at: Math.floor(Date.now() / 1000),
    content: `You're invited to an Ostrify Party Room: ${invite.title}\n\nJoin here: ${roomJoinUrl({ ...invite, wrapPubkey })}`,
    tags: [
      ["p", recipient],
      [INVITE_TAG, invite.roomId, invite.roomKey, invite.host, JSON.stringify({ title: invite.title, track: invite.track, queue: invite.queue, queueVersion: invite.queueVersion, members: invite.members })],
    ],
  };
  const rumor = { ...unsigned, id: getEventHash(unsigned) };
  const content = await user.signer.nip44.encrypt(recipient, JSON.stringify(rumor));
  const seal = await user.signer.signEvent({ kind: 13, content, created_at: randomTime(), tags: [] });
  const ciphertext = nip44.v2.encrypt(JSON.stringify(seal), nip44.v2.utils.getConversationKey(wrapKey, recipient));
  const wrap = finalizeEvent({ kind: 1059, created_at: randomTime(), tags: [["p", recipient]], content: ciphertext }, wrapKey);
  // A live friend link delivers the invite straight away, even when DM relays are slow or missing.
  const pushed = pushFriendInvite(recipient, {
    id: wrap.id,
    from: user.pubkey,
    createdAt: wrap.created_at,
    roomId: invite.roomId,
    host: invite.host,
    key: invite.roomKey,
    title: invite.title,
    track: invite.track,
    queue: invite.queue,
    queueVersion: invite.queueVersion,
    members: invite.members,
  });
  // Deliver to the recipient's NIP-17 DM relays (kind 10050), where their inbox is read.
  const relayEvents = await nostr.query([{ kinds: [10050], authors: [recipient], limit: 10 }], { signal: AbortSignal.timeout(6000) });
  const relayUrls = dmRelaysFrom(relayEvents, recipient);
  if (relayUrls.length === 0) {
    if (pushed) return;
    throw new Error("This friend has not set up DM relays, so the invite cannot be delivered. They need to publish a DM relay list (kind 10050) from a Nostr messaging app.");
  }
  // Every relay is tried, so a failure can name the ones that did not take the invite and say why.
  // A relay that asks the account to authenticate is given time for that answer first.
  const outcomes = await Promise.all(relayUrls.map(url =>
    publishWithAuth(nostr, url, wrap, AbortSignal.timeout(INVITE_RELAY_TIMEOUT_MS), AbortSignal.timeout(INVITE_AUTH_TIMEOUT_MS))
      .then(() => undefined, (error: unknown) => deliveryFailure(url, error))));
  const failures = outcomes.filter((failure): failure is RelayDeliveryFailure => !!failure);
  if (failures.length === relayUrls.length && !pushed) throw new Error(describeDeliveryFailures(failures));
}
