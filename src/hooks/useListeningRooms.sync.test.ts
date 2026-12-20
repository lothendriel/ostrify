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
    // Same room again, no joinedAt given: the stored join time must be kept, not re-stamped.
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

describe("review fixes: rotating invites and join time", () => {
  it("re-saving the same rooms in a different order does not notify", () => {
    const first = { ...joined, id: "1".repeat(24), joinedAt: 10 };
    const second = { ...joined, id: "2".repeat(24), joinedAt: 20 };
    saveJoinedRoom(ME, first);
    saveJoinedRoom(ME, second);
    const seen: string[] = [];
    const unsubscribe = subscribePartyRoomLocalChanges(dTag => seen.push(dTag));
    // Saving the older room again moves it to the front of the stored list; the content is unchanged.
    saveJoinedRoom(ME, first);
    unsubscribe();
    expect(seen).toEqual([]);
  });

  it("keeps the first join time when a room is refreshed without one", () => {
    saveJoinedRoom(ME, { ...joined, joinedAt: 100 });
    saveJoinedRoom(ME, { ...joined, title: "Renamed" });
    expect(readJoinedRooms(ME).find(room => room.id === ROOM_ID)?.joinedAt).toBe(100);
  });
});
