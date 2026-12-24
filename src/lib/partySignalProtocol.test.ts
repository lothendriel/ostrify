import { describe, expect, it } from "vitest";
import {
  PARTY_SIGNAL_HEALTH_PATH,
  PARTY_SIGNAL_PATH,
  PARTY_SIGNAL_STATE_PATH,
  isValidPartyPubkey,
  isValidPartySignalBody,
  isValidPartySignalRoomId,
  partySignalRoomId,
  parseClientPartySignalMessage,
  parsePartySignalState,
  parseServerPartySignalMessage,
} from "@/lib/partySignalProtocol";

const HOST = "a".repeat(64);
const ROOM = "b".repeat(64);
const KEY = "c".repeat(64);
const PUBKEY = "d".repeat(64);
const OTHER = "e".repeat(64);
const BODY = "A".concat("abcd+/=".repeat(4));

describe("party signal constants and identifiers", () => {
  it("uses dedicated Worker paths", () => {
    expect(PARTY_SIGNAL_PATH).toBe("/api/party-signal/ws");
    expect(PARTY_SIGNAL_STATE_PATH).toBe("/api/party-signal/state");
    expect(PARTY_SIGNAL_HEALTH_PATH).toBe("/api/party-signal/health");
  });

  it("validates pubkeys, room IDs and encrypted signal envelopes", () => {
    expect(isValidPartyPubkey(PUBKEY)).toBe(true);
    expect(isValidPartyPubkey(PUBKEY.toUpperCase())).toBe(false);
    expect(isValidPartyPubkey("short")).toBe(false);
    expect(isValidPartyPubkey(42)).toBe(false);
    expect(isValidPartySignalRoomId("a".repeat(64))).toBe(true);
    expect(isValidPartySignalRoomId("a".repeat(15))).toBe(false);
    expect(isValidPartySignalRoomId("room/with/slash")).toBe(false);
    expect(isValidPartySignalBody(BODY)).toBe(true);
    expect(isValidPartySignalBody("")).toBe(false);
    expect(isValidPartySignalBody("has spaces")).toBe(false);
    expect(isValidPartySignalBody("x".repeat(60_001))).toBe(false);
  });

  it("derives a stable opaque signaling room ID from the room key", () => {
    const id = partySignalRoomId(HOST, ROOM, KEY);
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(partySignalRoomId(HOST, ROOM, KEY)).toBe(id);
    expect(partySignalRoomId(HOST, ROOM, "d".repeat(64))).not.toBe(id);
    expect(partySignalRoomId(HOST, "f".repeat(64), KEY)).not.toBe(id);
    expect(partySignalRoomId(PUBKEY, ROOM, KEY)).not.toBe(id);
    expect(partySignalRoomId("bad", ROOM, KEY)).toBeUndefined();
    expect(partySignalRoomId(HOST, "short", KEY)).toBeUndefined();
    expect(partySignalRoomId(HOST, ROOM, "not-hex")).toBeUndefined();
  });
});

describe("client party signal messages", () => {
  it("parses hello, signal, live, ping and bye", () => {
    expect(parseClientPartySignalMessage(JSON.stringify({ t: "hello", pubkey: PUBKEY }))).toEqual({ t: "hello", pubkey: PUBKEY });
    expect(parseClientPartySignalMessage(JSON.stringify({ t: "signal", to: OTHER, body: BODY }))).toEqual({ t: "signal", to: OTHER, body: BODY });
    expect(parseClientPartySignalMessage(JSON.stringify({ t: "live", body: BODY }))).toEqual({ t: "live", body: BODY });
    expect(parseClientPartySignalMessage(JSON.stringify({ t: "live", body: BODY, slot: "playback" }))).toEqual({ t: "live", body: BODY, slot: "playback" });
    expect(parseClientPartySignalMessage(JSON.stringify({ t: "live", body: BODY, slot: "queue" }))).toEqual({ t: "live", body: BODY, slot: "queue" });
    expect(parseClientPartySignalMessage(JSON.stringify({ t: "ping" }))).toEqual({ t: "ping" });
    expect(parseClientPartySignalMessage(JSON.stringify({ t: "bye" }))).toEqual({ t: "bye" });
  });

  it("rejects malformed and unsafe client messages", () => {
    expect(parseClientPartySignalMessage("not json")).toBeUndefined();
    expect(parseClientPartySignalMessage("null")).toBeUndefined();
    expect(parseClientPartySignalMessage("[]")).toBeUndefined();
    expect(parseClientPartySignalMessage(JSON.stringify({ t: "other" }))).toBeUndefined();
    expect(parseClientPartySignalMessage(JSON.stringify({ t: "hello" }))).toBeUndefined();
    expect(parseClientPartySignalMessage(JSON.stringify({ t: "hello", pubkey: "short" }))).toBeUndefined();
    expect(parseClientPartySignalMessage(JSON.stringify({ t: "signal", to: "bad", body: BODY }))).toBeUndefined();
    expect(parseClientPartySignalMessage(JSON.stringify({ t: "signal", to: OTHER, body: "" }))).toBeUndefined();
    expect(parseClientPartySignalMessage(JSON.stringify({ t: "signal", to: OTHER, body: "bad body" }))).toBeUndefined();
    expect(parseClientPartySignalMessage(JSON.stringify({ t: "live", body: "" }))).toBeUndefined();
    expect(parseClientPartySignalMessage(JSON.stringify({ t: "live", body: "bad body" }))).toBeUndefined();
    expect(parseClientPartySignalMessage(JSON.stringify({ t: "live", body: BODY, slot: "chat" }))).toBeUndefined();
  });

  it("parses Worker-cached live state and rejects malformed entries", () => {
    const live = [{ slot: "playback", from: PUBKEY, body: BODY }];
    expect(parsePartySignalState({ live })).toEqual({ live });
    expect(parsePartySignalState({ live: [] })).toEqual({ live: [] });
    expect(parsePartySignalState(null)).toBeUndefined();
    expect(parsePartySignalState({ live: "bad" })).toBeUndefined();
    expect(parsePartySignalState({ live: [{ slot: "chat", from: PUBKEY, body: BODY }] })).toBeUndefined();
    expect(parsePartySignalState({ live: [{ slot: "playback", from: "short", body: BODY }] })).toBeUndefined();
    expect(parsePartySignalState({ live: [{ slot: "playback", from: PUBKEY, body: "bad body" }] })).toBeUndefined();
  });
});

describe("server party signal messages", () => {
  it("parses welcome, presence events, signals, pong and errors", () => {
    expect(parseServerPartySignalMessage(JSON.stringify({ t: "welcome", peers: [] }))).toEqual({ t: "welcome", peers: [] });
    expect(parseServerPartySignalMessage(JSON.stringify({ t: "welcome", peers: [PUBKEY, PUBKEY, OTHER] })))
      .toEqual({ t: "welcome", peers: [PUBKEY, OTHER] });
    expect(parseServerPartySignalMessage(JSON.stringify({ t: "peer-joined", pubkey: PUBKEY }))).toEqual({ t: "peer-joined", pubkey: PUBKEY });
    expect(parseServerPartySignalMessage(JSON.stringify({ t: "peer-left", pubkey: PUBKEY }))).toEqual({ t: "peer-left", pubkey: PUBKEY });
    expect(parseServerPartySignalMessage(JSON.stringify({ t: "signal", from: PUBKEY, body: BODY }))).toEqual({ t: "signal", from: PUBKEY, body: BODY });
    expect(parseServerPartySignalMessage(JSON.stringify({ t: "live", from: PUBKEY, body: BODY }))).toEqual({ t: "live", from: PUBKEY, body: BODY });
    expect(parseServerPartySignalMessage(JSON.stringify({ t: "pong" }))).toEqual({ t: "pong" });
    expect(parseServerPartySignalMessage(JSON.stringify({ t: "error", message: "Room is full" }))).toEqual({ t: "error", message: "Room is full" });
  });

  it("rejects malformed server messages", () => {
    expect(parseServerPartySignalMessage("not json")).toBeUndefined();
    expect(parseServerPartySignalMessage(JSON.stringify({ t: "welcome" }))).toBeUndefined();
    expect(parseServerPartySignalMessage(JSON.stringify({ t: "welcome", peers: ["bad"] }))).toBeUndefined();
    expect(parseServerPartySignalMessage(JSON.stringify({ t: "welcome", peers: Array.from({ length: 17 }, (_, i) => i.toString(16).padStart(64, "a")) }))).toBeUndefined();
    expect(parseServerPartySignalMessage(JSON.stringify({ t: "peer-joined", pubkey: "short" }))).toBeUndefined();
    expect(parseServerPartySignalMessage(JSON.stringify({ t: "peer-left", pubkey: "short" }))).toBeUndefined();
    expect(parseServerPartySignalMessage(JSON.stringify({ t: "signal", from: "short", body: BODY }))).toBeUndefined();
    expect(parseServerPartySignalMessage(JSON.stringify({ t: "signal", from: PUBKEY, body: "bad body" }))).toBeUndefined();
    expect(parseServerPartySignalMessage(JSON.stringify({ t: "live", from: "short", body: BODY }))).toBeUndefined();
    expect(parseServerPartySignalMessage(JSON.stringify({ t: "live", from: PUBKEY, body: "bad body" }))).toBeUndefined();
    expect(parseServerPartySignalMessage(JSON.stringify({ t: "error", message: "" }))).toBeUndefined();
    expect(parseServerPartySignalMessage(JSON.stringify({ t: "unknown" }))).toBeUndefined();
  });
});
