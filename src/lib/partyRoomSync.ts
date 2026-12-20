import type { DeletedRoomMark, JoinedRoom, ListeningRoom } from "@/hooks/useListeningRooms";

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

/** Validate a decrypted record. Anything malformed is ignored rather than trusted. */
export function parsePartyRoomSyncRecord(text: string): PartyRoomSyncRecord | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const record = value as Partial<PartyRoomSyncRecord>;
  if (record.v !== 1) return null;
  if (typeof record.updatedAt !== "number" || !Number.isFinite(record.updatedAt)) return null;
  if (typeof record.deleted !== "boolean") return null;
  if (!record.deleted) {
    const joined = record.joined && typeof record.joined === "object";
    const hosted = record.hosted && typeof record.hosted === "object";
    if (!joined && !hosted) return null;
  }
  return record as PartyRoomSyncRecord;
}

/**
 * Pick the record that should win for one room. The newest `updatedAt` wins. When two records have
 * the same time, a deletion wins, so a delete is never undone by a copy written in the same second.
 * The final tie-break compares the serialized record so every device picks the same copy.
 */
export function winningRecord(a: PartyRoomSyncRecord, b: PartyRoomSyncRecord): PartyRoomSyncRecord {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? a : b;
  if (a.deleted !== b.deleted) return a.deleted ? a : b;
  return JSON.stringify(a) >= JSON.stringify(b) ? a : b;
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
    title: record.title ?? existing?.title ?? record.joined?.title ?? record.hosted?.details.title ?? "Party room",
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
    if (record.hosted && record.hosted.host === pubkey && record.hosted.id === parsed.roomId) liveHosted.set(key, record.hosted);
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
): Array<{ dTag: string; record: PartyRoomSyncRecord }> {
  const out: Array<{ dTag: string; record: PartyRoomSyncRecord }> = [];
  for (const [dTag, record] of local) {
    const other = remote.get(dTag);
    if (!other) {
      out.push({ dTag, record });
      continue;
    }
    if (winningRecord(record, other) === record && JSON.stringify(record) !== JSON.stringify(other)) out.push({ dTag, record });
  }
  return out;
}
