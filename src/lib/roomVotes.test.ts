import { describe, expect, it, beforeEach, vi } from "vitest";
import {
  mergeRoomVotes,
  parseRoomVote,
  readRoomVote,
  saveRoomVote,
  tallyRoomVotes,
  upcomingRoomKeys,
  voteReapplyMoves,
  voteReorderMoves,
  votedRoomOrder,
  type RoomVote,
} from "@/lib/roomVotes";

const members = (...pubkeys: string[]) => new Set(pubkeys);
const vote = (pubkey: string, trackKey: string, at = 1): RoomVote => ({ pubkey, trackKey, at });

describe("parseRoomVote", () => {
  it("accepts a vote from a member", () => {
    expect(parseRoomVote({ trackKey: "a|https://one", at: 12 }, "alice", members("alice", "bob"))).toEqual({
      pubkey: "alice",
      trackKey: "a|https://one",
      at: 12,
    });
  });

  it("drops a vote from someone who is not a member", () => {
    expect(parseRoomVote({ trackKey: "a|https://one", at: 12 }, "mallory", members("alice"))).toBeUndefined();
  });

  it("drops a vote without a track key", () => {
    expect(parseRoomVote({ at: 12 }, "alice", members("alice"))).toBeUndefined();
    expect(parseRoomVote({ trackKey: "", at: 12 }, "alice", members("alice"))).toBeUndefined();
    expect(parseRoomVote({ trackKey: 5, at: 12 }, "alice", members("alice"))).toBeUndefined();
  });

  it("drops an over-long track key", () => {
    expect(parseRoomVote({ trackKey: "x".repeat(601), at: 12 }, "alice", members("alice"))).toBeUndefined();
  });

  it("drops a vote without a usable timestamp", () => {
    expect(parseRoomVote({ trackKey: "a|https://one" }, "alice", members("alice"))).toBeUndefined();
    expect(parseRoomVote({ trackKey: "a|https://one", at: "12" }, "alice", members("alice"))).toBeUndefined();
    expect(parseRoomVote({ trackKey: "a|https://one", at: Number.NaN }, "alice", members("alice"))).toBeUndefined();
    expect(parseRoomVote({ trackKey: "a|https://one", at: -1 }, "alice", members("alice"))).toBeUndefined();
  });

  it("drops values that are not objects", () => {
    expect(parseRoomVote(null, "alice", members("alice"))).toBeUndefined();
    expect(parseRoomVote("a|https://one", "alice", members("alice"))).toBeUndefined();
  });
});

describe("mergeRoomVotes", () => {
  it("adds a first vote", () => {
    expect(mergeRoomVotes({}, [vote("alice", "k1")])).toEqual({ alice: vote("alice", "k1") });
  });

  it("replaces an older vote from the same member", () => {
    const before = { alice: vote("alice", "k1", 1) };
    expect(mergeRoomVotes(before, [vote("alice", "k2", 2)])).toEqual({ alice: vote("alice", "k2", 2) });
  });

  it("ignores an older vote that arrives late", () => {
    const before = { alice: vote("alice", "k2", 5) };
    expect(mergeRoomVotes(before, [vote("alice", "k1", 2)])).toBe(before);
  });

  it("returns the same object when nothing changed", () => {
    const before = { alice: vote("alice", "k1", 5) };
    expect(mergeRoomVotes(before, [vote("alice", "k1", 5)])).toBe(before);
  });

  it("settles equal timestamps by track key", () => {
    const withHigher = mergeRoomVotes({}, [vote("alice", "k2", 5)]);
    const withLower = mergeRoomVotes(withHigher, [vote("alice", "k1", 5)]);
    expect(withLower).toBe(withHigher);
    expect(mergeRoomVotes({}, [vote("alice", "k1", 5), vote("alice", "k2", 5)])).toEqual({ alice: vote("alice", "k2", 5) });
  });

  it("keeps separate votes from different members and does not mutate the input", () => {
    const before = { alice: vote("alice", "k1", 1) };
    const next = mergeRoomVotes(before, [vote("bob", "k2", 1)]);
    expect(next).toEqual({ alice: vote("alice", "k1", 1), bob: vote("bob", "k2", 1) });
    expect(before).toEqual({ alice: vote("alice", "k1", 1) });
  });
});

describe("tallyRoomVotes", () => {
  it("counts votes per upcoming track in queue order", () => {
    const votes = { alice: vote("alice", "k2"), bob: vote("bob", "k2"), carol: vote("carol", "k1") };
    expect(tallyRoomVotes(votes, ["k1", "k2", "k3"])).toEqual([
      { key: "k1", count: 1, voters: ["carol"] },
      { key: "k2", count: 2, voters: ["alice", "bob"] },
      { key: "k3", count: 0, voters: [] },
    ]);
  });

  it("ignores votes for tracks that are no longer upcoming", () => {
    const votes = { alice: vote("alice", "played") };
    expect(tallyRoomVotes(votes, ["k1"])).toEqual([{ key: "k1", count: 0, voters: [] }]);
  });

  it("returns nothing for an empty upcoming list", () => {
    expect(tallyRoomVotes({ alice: vote("alice", "k1") }, [])).toEqual([]);
  });
});

describe("votedRoomOrder", () => {
  it("puts the most voted track first and keeps queue order for ties", () => {
    const votes = { alice: vote("alice", "k3"), bob: vote("bob", "k3"), carol: vote("carol", "k1") };
    expect(votedRoomOrder(["k1", "k2", "k3"], votes)).toEqual(["k3", "k1", "k2"]);
  });

  it("leaves the queue alone when there are no votes", () => {
    expect(votedRoomOrder(["k1", "k2"], {})).toEqual(["k1", "k2"]);
  });

  it("ignores votes for other tracks", () => {
    expect(votedRoomOrder(["k1", "k2"], { alice: vote("alice", "other") })).toEqual(["k1", "k2"]);
  });
});

describe("upcomingRoomKeys", () => {
  it("lists the tracks after the one now playing", () => {
    expect(upcomingRoomKeys(["a", "b", "c"], "a")).toEqual(["b", "c"]);
  });

  it("lists the tracks after a later track", () => {
    expect(upcomingRoomKeys(["a", "b", "c", "d"], "b")).toEqual(["c", "d"]);
  });

  it("returns nothing when the last track is playing", () => {
    expect(upcomingRoomKeys(["a", "b"], "b")).toEqual([]);
  });

  it("drops the first track when the current one is not in the list", () => {
    expect(upcomingRoomKeys(["a", "b", "c"], "zz")).toEqual(["b", "c"]);
  });

  it("handles an empty list", () => {
    expect(upcomingRoomKeys([], "a")).toEqual([]);
  });
});

describe("voteReorderMoves", () => {
  const apply = (current: string[], moves: Array<[number, number]>) => {
    const work = [...current];
    for (const [from, to] of moves) {
      const [moved] = work.splice(from, 1);
      work.splice(to, 0, moved);
    }
    return work;
  };

  it("returns no moves for the same order", () => {
    expect(voteReorderMoves(["a", "b", "c"], ["a", "b", "c"])).toEqual([]);
  });

  it("moves a later track to the front", () => {
    const moves = voteReorderMoves(["a", "b", "c"], ["c", "a", "b"]);
    expect(moves).toEqual([[2, 0]]);
    expect(apply(["a", "b", "c"], moves)).toEqual(["c", "a", "b"]);
  });

  it("applies every move to reach the desired order", () => {
    const moves = voteReorderMoves(["a", "b", "c", "d"], ["c", "a", "d", "b"]);
    expect(apply(["a", "b", "c", "d"], moves)).toEqual(["c", "a", "d", "b"]);
  });

  it("handles duplicate keys by leaving the earlier copy in place", () => {
    const moves = voteReorderMoves(["a", "b", "a"], ["a", "a", "b"]);
    expect(apply(["a", "b", "a"], moves)).toEqual(["a", "a", "b"]);
  });

  it("ignores desired keys that are not in the current list", () => {
    expect(voteReorderMoves(["a", "b"], ["zz", "a", "b"])).toEqual([]);
  });
});

describe("voteReapplyMoves", () => {
  it("shifts moves to the positions inside the host queue", () => {
    const pool = ["played", "now", "k1", "k2", "k3"];
    expect(voteReapplyMoves(pool, ["k1", "k2", "k3"], ["k3", "k1", "k2"])).toEqual([[4, 2]]);
  });

  it("returns nothing when the upcoming tracks are not a contiguous run of the pool", () => {
    expect(voteReapplyMoves(["played", "now", "k1", "extra", "k2"], ["k1", "k2"], ["k2", "k1"])).toEqual([]);
  });

  it("returns nothing for fewer than two upcoming tracks", () => {
    expect(voteReapplyMoves(["now", "k1"], ["k1"], ["k1"])).toEqual([]);
  });

  it("skips tracks that are already in order", () => {
    expect(voteReapplyMoves(["now", "k1", "k2"], ["k1", "k2"], ["k1", "k2"])).toEqual([]);
  });
});

describe("saved room vote", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("saves and reads a vote per user and room", () => {
    saveRoomVote("alice", "room-1", { trackKey: "k2", at: 9 });
    expect(readRoomVote("alice", "room-1")).toEqual({ trackKey: "k2", at: 9 });
    expect(readRoomVote("alice", "room-2")).toBeUndefined();
    expect(readRoomVote("bob", "room-1")).toBeUndefined();
  });

  it("ignores corrupted storage", () => {
    localStorage.setItem("ostrify:room-vote:alice:room-1", "{not json");
    expect(readRoomVote("alice", "room-1")).toBeUndefined();
    localStorage.setItem("ostrify:room-vote:alice:room-1", JSON.stringify({ trackKey: 4, at: 1 }));
    expect(readRoomVote("alice", "room-1")).toBeUndefined();
    localStorage.setItem("ostrify:room-vote:alice:room-1", JSON.stringify({ trackKey: "k1", at: -3 }));
    expect(readRoomVote("alice", "room-1")).toBeUndefined();
  });

  it("still succeeds when storage refuses the write", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    expect(() => saveRoomVote("alice", "room-1", { trackKey: "k1", at: 1 })).not.toThrow();
    setItem.mockRestore();
  });
});
