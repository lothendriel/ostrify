import { describe, expect, it } from "vitest";
import { isRoomLiveMessage, parseRoomSignal } from "@/lib/roomRtc";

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

describe("isRoomLiveMessage", () => {
  it("accepts only ephemeral live room message types", () => {
    expect(isRoomLiveMessage({ t: "playback", payload: {} })).toBe(true);
    expect(isRoomLiveMessage({ t: "queue", version: 1, queue: [], updatedAt: 1 })).toBe(true);
    expect(isRoomLiveMessage({ t: "presence", pubkey: "a", at: 1 })).toBe(true);
    expect(isRoomLiveMessage({ t: "reaction", pubkey: "a", emoji: "🔥", trackKey: "t", at: 1 })).toBe(true);
    expect(isRoomLiveMessage({ t: "vote", pubkey: "a", trackKey: "t", at: 1 })).toBe(true);
    expect(isRoomLiveMessage({ t: "chat", event: {} })).toBe(false);
    expect(isRoomLiveMessage({ t: "friend-invite", invite: {} })).toBe(false);
    expect(isRoomLiveMessage(null)).toBe(false);
    expect(isRoomLiveMessage([])).toBe(false);
  });
});
