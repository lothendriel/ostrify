import { beforeEach, describe, expect, it } from "vitest";
import {
  readJoinedRooms,
  readPartyRoomSyncMeta,
  replaceJoinedRooms,
  saveJoinedRoom,
  subscribePartyRoomLocalChanges,
} from "@/hooks/useListeningRooms";
import { partyRoomDTag } from "@/lib/partyRoomSync";

const ME = "a".repeat(64);
const HOST = "b".repeat(64);
const ROOM_ID = "c".repeat(24);
const KEY = "d".repeat(64);

const track = { id: "t1", url: "https://example.com/one.mp3", title: "One", kind: "music" as const, pubkey: HOST, topics: [], createdAt: 1 };

const joined = {
  id: ROOM_ID,
  host: HOST,
  key: KEY,
  title: "Room",
  track,
  queue: [],
  members: [],
};

describe("party room local change notifications", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("joining a room notifies its d tag and records a change time", () => {
    const seen: string[] = [];
    const unsubscribe = subscribePartyRoomLocalChanges(dTag => seen.push(dTag));
    saveJoinedRoom(ME, joined);
    unsubscribe();
    const dTag = partyRoomDTag(HOST, ROOM_ID);
    expect(seen).toEqual([dTag]);
    expect(readPartyRoomSyncMeta(ME)[dTag]).toBeGreaterThan(0);
  });

  it("saving an unchanged room again does not notify or bump the change time", () => {
    saveJoinedRoom(ME, joined);
    const before = readPartyRoomSyncMeta(ME)[partyRoomDTag(HOST, ROOM_ID)];
    const seen: string[] = [];
    const unsubscribe = subscribePartyRoomLocalChanges(dTag => seen.push(dTag));
    saveJoinedRoom(ME, joined);
    unsubscribe();
    expect(seen).toEqual([]);
    expect(readPartyRoomSyncMeta(ME)[partyRoomDTag(HOST, ROOM_ID)]).toBe(before);
  });

  it("a room written by the sync merge is stored without being announced as a local change", () => {
    const seen: string[] = [];
    const unsubscribe = subscribePartyRoomLocalChanges(dTag => seen.push(dTag));
    replaceJoinedRooms(ME, [{ ...joined, joinedAt: 5 }]);
    unsubscribe();
    expect(seen).toEqual([]);
    expect(readJoinedRooms(ME).map(room => room.id)).toEqual([ROOM_ID]);
    expect(readPartyRoomSyncMeta(ME)[partyRoomDTag(HOST, ROOM_ID)]).toBeUndefined();
  });
});
