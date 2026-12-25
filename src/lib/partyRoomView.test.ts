import { describe, expect, it } from "vitest";
import { inviteCandidatesFor } from "@/lib/partyRoomView";

const HOST = "a".repeat(64);
const FRIEND = "b".repeat(64);
const OTHER_FRIEND = "c".repeat(64);
const STRANGER = "d".repeat(64);
const NOT_MUTUAL = "e".repeat(64);

describe("inviteCandidatesFor", () => {
  it("keeps friends already in the room so a missed invitation can be sent again", () => {
    expect(inviteCandidatesFor(HOST, [FRIEND, OTHER_FRIEND, STRANGER, NOT_MUTUAL], [FRIEND, OTHER_FRIEND, NOT_MUTUAL]))
      .toEqual([FRIEND, OTHER_FRIEND, NOT_MUTUAL]);
  });

  it("excludes the host and shows nobody until the mutual friend list is known", () => {
    expect(inviteCandidatesFor(HOST, [HOST, FRIEND], [HOST, FRIEND])).toEqual([FRIEND]);
    expect(inviteCandidatesFor(HOST, [FRIEND], undefined)).toEqual([]);
    expect(inviteCandidatesFor(undefined, [FRIEND], [FRIEND])).toEqual([]);
  });
});
