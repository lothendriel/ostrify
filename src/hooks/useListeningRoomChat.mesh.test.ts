import { describe, expect, it } from "vitest";
import { finalizeEvent, verifyEvent } from "nostr-tools";
import type { NostrEvent } from "@nostrify/nostrify";
import { acceptMeshChatEvent, parseRoomChatEvent, type RoomMeshChatEvent } from "@/lib/roomRtc";
import { mergeMessages } from "@/hooks/useListeningRoomChat";

const CHAT_KIND = 1311;
const ROOM = "30311:" + "h".repeat(64) + ":room1";
const ALICE = "a".repeat(64);
const MALLORY = "b".repeat(64);
const hex = (c: string) => c.repeat(64);

/** A structurally valid signed-looking event. `verify` decides whether the signature is good. */
function event(over: Partial<RoomMeshChatEvent> = {}): RoomMeshChatEvent {
  return {
    id: hex("1"),
    pubkey: ALICE,
    created_at: 100,
    kind: CHAT_KIND,
    tags: [["a", ROOM, "", "root"]],
    content: "ciphertext",
    sig: "c".repeat(128),
    ...over,
  };
}

const acceptAll = () => true;
const rejectAll = () => false;

describe("acceptMeshChatEvent (the mesh chat trust gate)", () => {
  it("accepts a well-formed, validly signed event for this room", () => {
    expect(acceptMeshChatEvent(event(), ROOM, CHAT_KIND, acceptAll)).toBeDefined();
  });

  it("rejects an event whose signature does not verify", () => {
    expect(acceptMeshChatEvent(event(), ROOM, CHAT_KIND, rejectAll)).toBeUndefined();
  });

  it("rejects an event for another room", () => {
    const other = event({ tags: [["a", "30311:" + "h".repeat(64) + ":other", "", "root"]] });
    expect(acceptMeshChatEvent(other, ROOM, CHAT_KIND, acceptAll)).toBeUndefined();
  });

  it("rejects the wrong event kind", () => {
    expect(acceptMeshChatEvent(event({ kind: 1 }), ROOM, CHAT_KIND, acceptAll)).toBeUndefined();
  });

  it("rejects a malformed id, pubkey, or signature", () => {
    expect(parseRoomChatEvent(event({ id: "not-hex" }))).toBeUndefined();
    expect(parseRoomChatEvent(event({ pubkey: "short" }))).toBeUndefined();
    expect(parseRoomChatEvent(event({ sig: "00" }))).toBeUndefined();
  });

  it("rejects oversized content and too many tags", () => {
    expect(parseRoomChatEvent(event({ content: "x".repeat(16_385) }))).toBeUndefined();
    expect(parseRoomChatEvent(event({ tags: Array.from({ length: 51 }, () => ["t", "x"]) }))).toBeUndefined();
  });
});

describe("acceptMeshChatEvent with the real signature verifier", () => {
  const secret = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
  const signed = finalizeEvent({
    kind: CHAT_KIND,
    created_at: 100,
    tags: [["a", ROOM, "", "root"]],
    content: "ciphertext",
  }, secret);
  // Events cross the mesh as JSON, which strips nostr-tools' internal [verifiedSymbol] cache that
  // finalizeEvent attaches. Object spread would copy that symbol and make verifyEvent short-circuit.
  const overWire = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  const realVerify = (candidate: RoomMeshChatEvent) => verifyEvent(candidate as NostrEvent);

  it("accepts a real signed kind-1311 event for this room", () => {
    expect(verifyEvent(signed)).toBe(true);
    expect(acceptMeshChatEvent(overWire(signed), ROOM, CHAT_KIND, realVerify)).toBeDefined();
  });

  it("rejects a real signed event after its signature is tampered with", () => {
    const sig = signed.sig;
    const tampered = overWire({ ...signed, sig: `${sig[0] === "0" ? "1" : "0"}${sig.slice(1)}` });
    expect(verifyEvent(tampered)).toBe(false);
    expect(acceptMeshChatEvent(tampered, ROOM, CHAT_KIND, realVerify)).toBeUndefined();
  });

  it("rejects a real signed event after its id is tampered with", () => {
    const id = signed.id;
    const tampered = overWire({ ...signed, id: `${id[0] === "0" ? "1" : "0"}${id.slice(1)}` });
    expect(verifyEvent(tampered)).toBe(false);
    expect(acceptMeshChatEvent(tampered, ROOM, CHAT_KIND, realVerify)).toBeUndefined();
  });
});

describe("mergeMessages: a forged duplicate id cannot overwrite a real message", () => {
  const real = { id: hex("1"), pubkey: ALICE, createdAt: 100, text: "real message" };

  it("keeps the original when a different author reuses the same id", () => {
    const forged = { id: hex("1"), pubkey: MALLORY, createdAt: 101, text: "I am Alice" };
    const merged = mergeMessages([real], [forged]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toEqual(real);
  });

  it("accepts the same author's copy with the same id (relay copy of a mesh message)", () => {
    expect(mergeMessages([real], [{ ...real }])).toEqual([real]);
  });

  it("adds a message with a new id normally", () => {
    const next = { id: hex("2"), pubkey: MALLORY, createdAt: 200, text: "hi" };
    expect(mergeMessages([real], [next]).map(m => m.id)).toEqual([real.id, next.id]);
  });
});
