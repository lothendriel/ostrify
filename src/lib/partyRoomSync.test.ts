import { describe, expect, it } from "vitest";
import type { DeletedRoomMark, JoinedRoom, ListeningRoom } from "@/hooks/useListeningRooms";
import {
  mergeRecords,
  parsePartyRoomDTag,
  parsePartyRoomSyncRecord,
  partyRoomDTag,
  planLocalRooms,
  recordsFromLocal,
  recordsToPublish,
  winningRecord,
  type PartyRoomSyncRecord,
} from "@/lib/partyRoomSync";

const HOST = "a".repeat(64);
const OTHER_HOST = "b".repeat(64);
const ME = "c".repeat(64);
const ROOM_KEY = "d".repeat(64);

function room(id: string, host = HOST, title = `Room ${id}`): JoinedRoom {
  return {
    id,
    host,
    key: ROOM_KEY,
    title,
    track: { id: "t1", url: "https://example.com/1.mp3", title: "One", pubkey: host, kind: "music", topics: [], createdAt: 1 } as unknown as JoinedRoom["track"],
    queue: [],
    members: [],
    joinedAt: 1,
  };
}

function hosted(id: string, createdAt = 1): ListeningRoom {
  return {
    id,
    host: ME,
    key: ROOM_KEY,
    createdAt,
    closed: false,
    details: { title: `Hosted ${id}`, track: room(id).track, host: ME, members: [], queue: [] } as unknown as ListeningRoom["details"],
  };
}

const HOSTED_ID = "e".repeat(24);
const OTHER_ROOM = "f".repeat(24);
const live = (id: string, updatedAt: number, host = HOST): PartyRoomSyncRecord => ({ v: 1, updatedAt, deleted: false, joined: room(id, host) });
const hostedLive = (id: string, updatedAt: number): PartyRoomSyncRecord => ({ v: 1, updatedAt, deleted: false, hosted: hosted(id) });
const gone = (updatedAt: number, title?: string): PartyRoomSyncRecord => ({ v: 1, updatedAt, deleted: true, ...(title ? { title } : {}) });

describe("party room d tags", () => {
  it("round-trips host and room id", () => {
    const dTag = partyRoomDTag(HOST, "room-1");
    expect(parsePartyRoomDTag(dTag)).toEqual({ host: HOST, roomId: "room-1" });
  });

  it("keeps colons in the room id", () => {
    expect(parsePartyRoomDTag(partyRoomDTag(HOST, "a:b"))).toEqual({ host: HOST, roomId: "a:b" });
  });

  it("rejects tags from other apps and empty hosts", () => {
    expect(parsePartyRoomDTag("ostrify-device-snapshot:x")).toBeNull();
    expect(parsePartyRoomDTag("ostrify-party-room::room")).toBeNull();
  });

  it("gives different rooms different tags", () => {
    expect(partyRoomDTag(HOST, "one")).not.toBe(partyRoomDTag(HOST, "two"));
    expect(partyRoomDTag(HOST, "one")).not.toBe(partyRoomDTag(OTHER_HOST, "one"));
  });
});

describe("parsePartyRoomSyncRecord", () => {
  it("accepts a joined record, a hosted record and a deletion", () => {
    expect(parsePartyRoomSyncRecord(JSON.stringify(live("r", 5)))?.updatedAt).toBe(5);
    expect(parsePartyRoomSyncRecord(JSON.stringify(hostedLive(HOSTED_ID, 7)))?.hosted?.id).toBe(HOSTED_ID);
    expect(parsePartyRoomSyncRecord(JSON.stringify(gone(6)))?.deleted).toBe(true);
  });

  it("rejects malformed records", () => {
    expect(parsePartyRoomSyncRecord("not json")).toBeNull();
    expect(parsePartyRoomSyncRecord(JSON.stringify({ v: 2, updatedAt: 1, deleted: true }))).toBeNull();
    expect(parsePartyRoomSyncRecord(JSON.stringify({ v: 1, updatedAt: 1, deleted: false }))).toBeNull();
  });
});

describe("winningRecord", () => {
  it("the newer record wins", () => {
    expect(winningRecord(live("r", 1), live("r", 2)).updatedAt).toBe(2);
    expect(winningRecord(gone(3), live("r", 2)).deleted).toBe(true);
  });

  it("a delete beats a live record written in the same second", () => {
    expect(winningRecord(live("r", 5), gone(5)).deleted).toBe(true);
    expect(winningRecord(gone(5), live("r", 5)).deleted).toBe(true);
  });

  it("a re-join after a delete brings the room back", () => {
    expect(winningRecord(gone(5), live("r", 6)).deleted).toBe(false);
  });

  it("two live copies written in the same second pick the same winner in either order", () => {
    const a = live("r", 5, HOST);
    const b: PartyRoomSyncRecord = { ...live("r", 5, HOST), title: "Renamed" };
    expect(winningRecord(a, b)).toEqual(winningRecord(b, a));
  });
});

describe("mergeRecords and planLocalRooms", () => {
  it("a delete on one browser removes the room even if the other browser still has an older live copy", () => {
    const tag = partyRoomDTag(HOST, "r");
    const merged = mergeRecords([[tag, live("r", 1)], [tag, gone(2, "Room r")]]);
    const local = planLocalRooms(merged, ME);
    expect(local.joined).toEqual([]);
    expect(local.deleted).toHaveLength(1);
    expect(local.deleted[0]).toMatchObject({ host: HOST, roomId: "r", title: "Room r", requestedAt: 2 });
  });

  it("order of arrival does not change the result", () => {
    const tag = partyRoomDTag(HOST, "r");
    const a = planLocalRooms(mergeRecords([[tag, gone(2)], [tag, live("r", 1)]]), ME);
    const b = planLocalRooms(mergeRecords([[tag, live("r", 1)], [tag, gone(2)]]), ME);
    expect(a).toEqual(b);
    expect(a.joined).toEqual([]);
    expect(a.deleted).toHaveLength(1);
  });

  it("rooms on one browser are not lost when the other browser adds its own", () => {
    const merged = mergeRecords([
      [partyRoomDTag(HOST, "desktop-room"), live("desktop-room", 1)],
      [partyRoomDTag(HOST, "phone-room"), live("phone-room", 1)],
    ]);
    const ids = planLocalRooms(merged, ME).joined.map(r => r.id).sort();
    expect(ids).toEqual(["desktop-room", "phone-room"]);
  });

  it("rooms with the same id from different hosts stay separate", () => {
    const merged = mergeRecords([
      [partyRoomDTag(HOST, "shared"), live("shared", 1, HOST)],
      [partyRoomDTag(OTHER_HOST, "shared"), gone(2)],
    ]);
    const local = planLocalRooms(merged, ME);
    expect(local.joined).toHaveLength(1);
    expect(local.joined[0].host).toBe(HOST);
    expect(local.deleted).toHaveLength(1);
    expect(local.deleted[0].host).toBe(OTHER_HOST);
  });

  it("a room joined again on the other browser clears this browser's deletion mark", () => {
    const tag = partyRoomDTag(HOST, "r");
    const existing: DeletedRoomMark = { key: `${HOST}:r`, host: HOST, roomId: "r", title: "Room r", requestedAt: 2, confirmedAt: 3 };
    const local = planLocalRooms(mergeRecords([[tag, gone(2)], [tag, live("r", 9)]]), ME, { deleted: [existing] });
    expect(local.deleted).toEqual([]);
    expect(local.joined.map(r => r.id)).toEqual(["r"]);
  });

  it("keeps the host's own rooms on the host's device and ignores a hosted record for another host", () => {
    const merged = mergeRecords([
      [partyRoomDTag(ME, HOSTED_ID), hostedLive(HOSTED_ID, 1)],
      [partyRoomDTag(OTHER_HOST, OTHER_ROOM), { v: 1, updatedAt: 1, deleted: false, hosted: { ...hosted(OTHER_ROOM), host: OTHER_HOST } }],
    ]);
    const local = planLocalRooms(merged, ME);
    expect(local.hosted.map(r => r.id)).toEqual([HOSTED_ID]);
  });

  it("keeps a confirmed time from the existing mark", () => {
    const existing: DeletedRoomMark = { key: `${HOST}:r`, host: HOST, roomId: "r", title: "Room r", requestedAt: 2, confirmedAt: 8 };
    const local = planLocalRooms(mergeRecords([[partyRoomDTag(HOST, "r"), gone(5)]]), ME, { deleted: [existing] });
    expect(local.deleted[0]).toMatchObject({ requestedAt: 5, confirmedAt: 8 });
  });
});

describe("recordsFromLocal", () => {
  it("uses joinedAt and createdAt unless a local change time is recorded", () => {
    const records = recordsFromLocal({ joined: [room("r")], hosted: [hosted(HOSTED_ID, 3)], deleted: [] });
    expect(records.get(partyRoomDTag(HOST, "r"))?.updatedAt).toBe(1);
    expect(records.get(partyRoomDTag(ME, HOSTED_ID))?.updatedAt).toBe(3);
  });

  it("a local change time overrides the stored time, so an edit beats the other device's older copy", () => {
    const dTag = partyRoomDTag(HOST, "r");
    const records = recordsFromLocal({ joined: [room("r")], hosted: [], deleted: [], meta: { [dTag]: 50 } });
    expect(records.get(dTag)?.updatedAt).toBe(50);
  });

  it("a deletion mark beats the joined copy it hides", () => {
    const mark: DeletedRoomMark = { key: `${HOST}:r`, host: HOST, roomId: "r", title: "Room r", requestedAt: 10 };
    const dTag = partyRoomDTag(HOST, "r");
    const records = recordsFromLocal({ joined: [room("r")], hosted: [], deleted: [mark], meta: { [dTag]: 10 } });
    expect(records.get(dTag)?.deleted).toBe(true);
  });
});

describe("recordsToPublish", () => {
  it("publishes rooms the other devices do not have yet", () => {
    const local = mergeRecords([[partyRoomDTag(HOST, "r"), live("r", 1)]]);
    expect(recordsToPublish(local, new Map()).map(entry => entry.record.joined?.id)).toEqual(["r"]);
  });

  it("does not publish a room the other device already has with the same copy", () => {
    const dTag = partyRoomDTag(HOST, "r");
    const local = mergeRecords([[dTag, live("r", 1)]]);
    const remote = mergeRecords([[dTag, live("r", 1)]]);
    expect(recordsToPublish(local, remote)).toEqual([]);
  });

  it("publishes a newer local copy and skips one the remote already superseded", () => {
    const dTag = partyRoomDTag(HOST, "r");
    const remote = mergeRecords([[dTag, live("r", 5)]]);
    expect(recordsToPublish(mergeRecords([[dTag, live("r", 6)]]), remote)).toHaveLength(1);
    expect(recordsToPublish(mergeRecords([[dTag, live("r", 4)]]), remote)).toEqual([]);
  });
});

describe("review fixes: validation, hosted ownership and ties", () => {
  it("drops a tombstone whose hosted block has no details instead of throwing", () => {
    const dTag = partyRoomDTag(HOST, "r1");
    const bad = parsePartyRoomSyncRecord(JSON.stringify({ v: 1, updatedAt: 9, deleted: true, hosted: { id: "r1", host: HOST } }));
    // Malformed hosted block is rejected at parse time, so it never reaches the merge.
    expect(bad).toBeNull();
    const ok = parsePartyRoomSyncRecord(JSON.stringify({ v: 1, updatedAt: 9, deleted: true, title: "Gone" }));
    expect(ok).not.toBeNull();
    expect(() => planLocalRooms(mergeRecords([[dTag, ok!]]), ME, {})).not.toThrow();
  });

  it("rejects a tombstone whose title is not a string", () => {
    expect(parsePartyRoomSyncRecord(JSON.stringify({ v: 1, updatedAt: 9, deleted: true, title: 42 }))).toBeNull();
  });

  it("does not accept a hosted record filed under another host's d tag", () => {
    const hostedByMe = { id: OTHER_ROOM, host: ME, key: ROOM_KEY, createdAt: 1, closed: false, details: { title: "Mine", track: room("x").track, queue: [], members: [] } };
    const forged = { v: 1 as const, updatedAt: 5, deleted: false, hosted: hostedByMe as unknown as PartyRoomSyncRecord["hosted"] };
    const merged = mergeRecords([[partyRoomDTag(OTHER_HOST, OTHER_ROOM), forged]]);
    const plan = planLocalRooms(merged, ME, {});
    expect(plan.hosted).toEqual([]);
  });

  it("treats the same record with keys in a different order as unchanged", () => {
    const a = { v: 1 as const, updatedAt: 3, deleted: true, title: "T" };
    const b = { title: "T", deleted: true, updatedAt: 3, v: 1 as const };
    expect(recordsToPublish(new Map([["d", a]]), new Map([["d", b]]))).toEqual([]);
  });
});

describe("review fixes: hosted shape matches the local reader", () => {
  it("rejects a hosted room missing fields isStoredRoom requires", () => {
    const noClosed = { ...hosted(HOSTED_ID) } as Record<string, unknown>;
    delete noClosed.closed;
    expect(parsePartyRoomSyncRecord(JSON.stringify({ v: 1, updatedAt: 5, deleted: false, hosted: noClosed }))).toBeNull();
    const badKey = { ...hosted(HOSTED_ID), key: "k".repeat(64) };
    expect(parsePartyRoomSyncRecord(JSON.stringify({ v: 1, updatedAt: 5, deleted: false, hosted: badKey }))).toBeNull();
    const badDetails = { ...hosted(HOSTED_ID), details: { title: "No host or members" } };
    expect(parsePartyRoomSyncRecord(JSON.stringify({ v: 1, updatedAt: 5, deleted: false, hosted: badDetails }))).toBeNull();
  });

  it("still accepts a well-formed hosted room", () => {
    expect(parsePartyRoomSyncRecord(JSON.stringify(hostedLive(HOSTED_ID, 5)))?.hosted?.id).toBe(HOSTED_ID);
  });
});
