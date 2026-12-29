import type { DeletedRoomMark, JoinedRoom, ListeningRoom } from "@/hooks/useListeningRooms";
import { canonicalJson } from "@/lib/canonicalJson";

/**
 * Party room sync rides on the same replaceable kind as the device snapshot, but every room has its
 * own `d` tag, so two devices writing different rooms never replace each other's records.
 */
export const PARTY_ROOM_SYNC_KIND = 30078;
/** Tag that marks a kind-30078 event as a party room record, so room reads never fetch device snapshots. */
export const PARTY_ROOM_SYNC_TAG = "ostrify-party-room";
export const PARTY_ROOM_SYNC_PREFIX = "ostrify-party-room:";

/**
 * One synced record per room. A deleted record is a tombstone: it keeps a removed room from coming
 * back from another device's older copy. Left rooms are never written as tombstones.
 */
export interface PartyRoomSyncRecord {
  v: 1;
  /** Unix seconds. The newest record for a room wins. */
  updatedAt: number;
  deleted: boolean;
  /** Kept on a tombstone so the deleted list can still show a title. */
  title?: string;
  /** A room this account joined on some device, with the key needed to open it. */
  joined?: JoinedRoom;
  /** A room this account hosts, with the key needed to open it. */
  hosted?: ListeningRoom;
}

/** The `d` tag for one room: "ostrify-party-room:<host>:<roomId>". */
export function partyRoomDTag(host: string, roomId: string): string {
  return `${PARTY_ROOM_SYNC_PREFIX}${host}:${roomId}`;
}

/** Parse a `d` tag back into host and room id. Returns null for anything else. */
export function parsePartyRoomDTag(dTag: string): { host: string; roomId: string } | null {
  if (!dTag.startsWith(PARTY_ROOM_SYNC_PREFIX)) return null;
  const rest = dTag.slice(PARTY_ROOM_SYNC_PREFIX.length);
  const colon = rest.indexOf(":");
  if (colon <= 0) return null;
  return { host: rest.slice(0, colon), roomId: rest.slice(colon + 1) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** The fields the merge and the room screens read. A copy missing any of them is ignored. */
function isJoinedShape(value: unknown): value is JoinedRoom {
  if (!isRecord(value)) return false;
  return typeof value.id === "string" && typeof value.host === "string" && typeof value.key === "string"
    && typeof value.title === "string" && isRecord(value.track) && Array.isArray(value.queue)
    && Array.isArray(value.members) && typeof value.joinedAt === "number";
}

const ROOM_ID = /^[0-9a-f]{24}$/;
const HEX64 = /^[0-9a-f]{64}$/;

/** Mirrors isStoredRoom in useListeningRooms: a hosted room is only kept if the local reader accepts it. */
function isHostedShape(value: unknown): value is ListeningRoom {
  if (!isRecord(value)) return false;
  if (typeof value.id !== "string" || !ROOM_ID.test(value.id)) return false;
  if (typeof value.host !== "string" || !HEX64.test(value.host)) return false;
  if (typeof value.key !== "string" || !HEX64.test(value.key)) return false;
  if (typeof value.createdAt !== "number" || !Number.isFinite(value.createdAt)) return false;
  if (typeof value.closed !== "boolean") return false;
  if (!isRecord(value.details)) return false;
  const details = value.details;
  return typeof details.title === "string" && typeof details.host === "string"
    && Array.isArray(details.members) && details.members.every(member => typeof member === "string")
    && isRecord(details.track) && typeof details.track.title === "string"
    && typeof details.track.url === "string" && typeof details.track.id === "string";
}

/** Validate a record already decoded from JSON. Anything malformed is ignored rather than trusted. */
export function validatePartyRoomSyncRecord(value: unknown): PartyRoomSyncRecord | null {
  if (!isRecord(value)) return null;
  if (value.v !== 1) return null;
  if (typeof value.updatedAt !== "number" || !Number.isFinite(value.updatedAt)) return null;
  if (typeof value.deleted !== "boolean") return null;
  if (value.title !== undefined && typeof value.title !== "string") return null;
  if (value.joined !== undefined && !isJoinedShape(value.joined)) return null;
  if (value.hosted !== undefined && !isHostedShape(value.hosted)) return null;
  if (!value.deleted && value.joined === undefined && value.hosted === undefined) return null;
  return value as unknown as PartyRoomSyncRecord;
}

/** Decode and validate a decrypted record. */
export function parsePartyRoomSyncRecord(text: string): PartyRoomSyncRecord | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return validatePartyRoomSyncRecord(value);
}


/**
 * Pick the record that should win for one room. The newest `updatedAt` wins. When two records have
 * the same time, a deletion wins, so a delete is never undone by a copy written in the same second.
 * The final tie-break compares the serialized record so every device picks the same copy.
 */
export function winningRecord(a: PartyRoomSyncRecord, b: PartyRoomSyncRecord): PartyRoomSyncRecord {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? a : b;
  if (a.deleted !== b.deleted) return a.deleted ? a : b;
  return canonicalJson(a) >= canonicalJson(b) ? a : b;
}

/** Merge records by room. `records` pairs each room's `d` tag with a record. */
export function mergeRecords(records: Iterable<[string, PartyRoomSyncRecord]>): Map<string, PartyRoomSyncRecord> {
  const merged = new Map<string, PartyRoomSyncRecord>();
  for (const [dTag, record] of records) {
    const existing = merged.get(dTag);
    merged.set(dTag, existing ? winningRecord(existing, record) : record);
  }
  return merged;
}

/**
 * Turn this device's stored rooms and deletion marks into sync records. `meta` holds the time of the
 * last local change per `d` tag, so a local edit is newer than whatever another device wrote before.
 */
export function recordsFromLocal(input: {
  joined: JoinedRoom[];
  hosted: ListeningRoom[];
  deleted: DeletedRoomMark[];
  meta?: Record<string, number>;
}): Map<string, PartyRoomSyncRecord> {
  const entries: Array<[string, PartyRoomSyncRecord]> = [];
  for (const room of input.joined) {
    const dTag = partyRoomDTag(room.host, room.id);
    entries.push([dTag, { v: 1, updatedAt: input.meta?.[dTag] ?? room.joinedAt, deleted: false, joined: room }]);
  }
  for (const room of input.hosted) {
    const dTag = partyRoomDTag(room.host, room.id);
    entries.push([dTag, { v: 1, updatedAt: input.meta?.[dTag] ?? room.createdAt, deleted: false, hosted: room }]);
  }
  for (const mark of input.deleted) {
    const dTag = partyRoomDTag(mark.host, mark.roomId);
    entries.push([dTag, { v: 1, updatedAt: input.meta?.[dTag] ?? mark.requestedAt, deleted: true, title: mark.title }]);
  }
  return mergeRecords(entries);
}

function markFromTombstone(key: string, record: PartyRoomSyncRecord, existing?: DeletedRoomMark): DeletedRoomMark {
  const colon = key.indexOf(":");
  return {
    key,
    roomId: key.slice(colon + 1),
    host: key.slice(0, colon),
    title: record.title ?? existing?.title ?? record.joined?.title ?? record.hosted?.details?.title ?? "Party room",
    requestedAt: record.updatedAt,
    ...(existing?.confirmedAt ? { confirmedAt: existing.confirmedAt } : {}),
  };
}

/**
 * What this device should keep after a merge: every live room, plus a deletion mark for every
 * tombstone. A live record from the other device clears this device's mark for that room. Rooms
 * already on this device keep their order; rooms from the other device are added after them.
 */
export function planLocalRooms(
  merged: Map<string, PartyRoomSyncRecord>,
  pubkey: string,
  existing: { joined?: JoinedRoom[]; hosted?: ListeningRoom[]; deleted?: DeletedRoomMark[] } = {},
): { joined: JoinedRoom[]; hosted: ListeningRoom[]; deleted: DeletedRoomMark[] } {
  const liveJoined = new Map<string, JoinedRoom>();
  const liveHosted = new Map<string, ListeningRoom>();
  const tombstones = new Map<string, PartyRoomSyncRecord>();
  for (const [dTag, record] of merged) {
    const parsed = parsePartyRoomDTag(dTag);
    if (!parsed) continue;
    const key = `${parsed.host}:${parsed.roomId}`;
    if (record.deleted) {
      tombstones.set(key, record);
      continue;
    }
    if (record.joined && record.joined.host === parsed.host && record.joined.id === parsed.roomId) liveJoined.set(key, record.joined);
    // A hosted room is only ours when both the d tag and the record name this account as host.
    if (parsed.host === pubkey && record.hosted && record.hosted.host === pubkey && record.hosted.id === parsed.roomId) liveHosted.set(key, record.hosted);
  }

  const joined: JoinedRoom[] = [];
  const seenJoined = new Set<string>();
  for (const room of existing.joined ?? []) {
    const key = `${room.host}:${room.id}`;
    if (seenJoined.has(key) || !liveJoined.has(key)) continue;
    joined.push(liveJoined.get(key)!);
    seenJoined.add(key);
  }
  for (const key of [...liveJoined.keys()].sort()) if (!seenJoined.has(key)) joined.push(liveJoined.get(key)!);

  const hosted: ListeningRoom[] = [];
  const seenHosted = new Set<string>();
  for (const room of existing.hosted ?? []) {
    const key = `${room.host}:${room.id}`;
    if (seenHosted.has(key) || !liveHosted.has(key)) continue;
    hosted.push(liveHosted.get(key)!);
    seenHosted.add(key);
  }
  for (const key of [...liveHosted.keys()].sort()) if (!seenHosted.has(key)) hosted.push(liveHosted.get(key)!);

  const marksByKey = new Map((existing.deleted ?? []).map(mark => [mark.key, mark]));
  const deleted: DeletedRoomMark[] = [];
  const seenDeleted = new Set<string>();
  for (const mark of existing.deleted ?? []) {
    if (seenDeleted.has(mark.key) || !tombstones.has(mark.key)) continue;
    deleted.push(markFromTombstone(mark.key, tombstones.get(mark.key)!, marksByKey.get(mark.key)));
    seenDeleted.add(mark.key);
  }
  for (const key of [...tombstones.keys()].sort()) {
    if (seenDeleted.has(key)) continue;
    deleted.push(markFromTombstone(key, tombstones.get(key)!, marksByKey.get(key)));
  }

  return { joined, hosted, deleted };
}

/** Local records the other devices do not have yet, or have an older copy of. */
export function recordsToPublish(
  local: Map<string, PartyRoomSyncRecord>,
  remote: Map<string, PartyRoomSyncRecord>,
  skipDTags?: ReadonlySet<string>,
): Array<{ dTag: string; record: PartyRoomSyncRecord }> {
  const out: Array<{ dTag: string; record: PartyRoomSyncRecord }> = [];
  for (const [dTag, record] of local) {
    if (skipDTags?.has(dTag)) continue;
    const other = remote.get(dTag);
    if (!other) {
      out.push({ dTag, record });
      continue;
    }
    if (winningRecord(record, other) === record && canonicalJson(record) !== canonicalJson(other)) out.push({ dTag, record });
  }
  return out;
}
