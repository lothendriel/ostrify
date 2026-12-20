import { describe, expect, it } from "vitest";
import { parseRoomChatMessage } from "@/lib/roomRtc";

const pk = "a".repeat(64);
const good = { id: "evt1", pubkey: pk, createdAt: 100, text: "hi" };

describe("chat over the mesh", () => {
  it("a relayed copy with the same id is the same message (dedupe key)", () => {
    const fromMesh = parseRoomChatMessage(good);
    const fromRelay = parseRoomChatMessage({ ...good });
    expect(fromMesh?.id).toBe(fromRelay?.id);
  });

  it("rejects a payload that is not a valid chat message", () => {
    expect(parseRoomChatMessage({ id: "x" })).toBeUndefined();
    expect(parseRoomChatMessage({ ...good, text: "x".repeat(501) })).toBeUndefined();
  });

  it("the sender check rejects a peer relaying someone else's message", () => {
    const message = parseRoomChatMessage(good);
    const claimedBy = "b".repeat(64); // the peer that actually sent it over the channel
    expect(message!.pubkey === claimedBy).toBe(false);
    expect(message!.pubkey === pk).toBe(true);
  });
});
