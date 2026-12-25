import { describe, expect, it } from "vitest";
import { inviteCandidatesFor } from "@/lib/partyRoomView";

const HOST = "a".repeat(64);
const FRIEND = "b".repeat(64);
const OTHER_FRIEND = "c".repeat(64);
const STRANGER = "d".repeat(64);
const THIRD_FRIEND = "e".repeat(64);

describe("inviteCandidatesFor", () => {
  it("returns mutual friends in order and leaves out people who are not mutual friends", () => {
    expect(inviteCandidatesFor(HOST, [FRIEND, OTHER_FRIEND, STRANGER, THIRD_FRIEND], [FRIEND, OTHER_FRIEND, THIRD_FRIEND]))
      .toEqual([FRIEND, OTHER_FRIEND, THIRD_FRIEND]);
  });

  it("excludes the host and shows nobody until the mutual friend list is known", () => {
    expect(inviteCandidatesFor(HOST, [HOST, FRIEND], [HOST, FRIEND])).toEqual([FRIEND]);
    expect(inviteCandidatesFor(HOST, [FRIEND], undefined)).toEqual([]);
    expect(inviteCandidatesFor(undefined, [FRIEND], [FRIEND])).toEqual([]);
  });
});
