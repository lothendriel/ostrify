import { describe, expect, it } from "vitest";
import { parseRoomSignal } from "@/lib/roomRtc";

describe("parseRoomSignal", () => {
  it("accepts a well-formed offer", () => {
    const payload = { from: "a".repeat(64), sig: { kind: "offer", data: "b64" } };
    expect(parseRoomSignal(payload)).toEqual(payload);
  });

  it("rejects a payload with an unknown signal kind", () => {
    expect(parseRoomSignal({ from: "a".repeat(64), sig: { kind: "bogus", data: "x" } })).toBeUndefined();
  });

  it("rejects non-objects", () => {
    expect(parseRoomSignal(null)).toBeUndefined();
    expect(parseRoomSignal("hello")).toBeUndefined();
  });
});
