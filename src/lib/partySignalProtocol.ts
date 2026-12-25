import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/**
 * Wire format for the party-room signaling and live-state service shared by the browser, Worker
 * route and Durable Object. The service relays encrypted SDP/ICE and live-room envelopes between
 * members of one room; it never sees the room key or plaintext payloads.
 */

export const PARTY_SIGNAL_PATH = "/api/party-signal/ws";
export const PARTY_SIGNAL_STATE_PATH = "/api/party-signal/state";
export const PARTY_SIGNAL_HEALTH_PATH = "/api/party-signal/health";
export const PARTY_SIGNAL_MAX_MESSAGE_BYTES = 65_536;
export const PARTY_SIGNAL_MAX_SIGNAL_CHARS = 60_000;
export const PARTY_SIGNAL_MAX_PEERS = 16;
export const PARTY_SIGNAL_MAX_LIVE_ENTRIES = 32;
export const PARTY_SIGNAL_IDLE_MS = 120_000;
export const PARTY_SIGNAL_PING_MS = 25_000;
/** A live socket that has not answered in this long is treated as dead so the client reconnects. */
export const PARTY_SIGNAL_PONG_TIMEOUT_MS = PARTY_SIGNAL_PING_MS * 3;
/** After a visibility probe, a socket that stays silent this long is replaced rather than waiting for the full pong window. */
export const PARTY_SIGNAL_VISIBILITY_PROBE_MS = 10_000;
export const PARTY_SIGNAL_RECONNECT_MIN_MS = 1_000;
export const PARTY_SIGNAL_RECONNECT_MAX_MS = 30_000;

const PUBKEY_RE = /^[0-9a-f]{64}$/;
const ROOM_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const SIGNAL_BODY_RE = /^[A-Za-z0-9+/=_-]{1,60000}$/;

export interface PartySignal {
  kind: "offer" | "answer" | "ice";
  data: string;
}

/** Live slots the Worker keeps for late joiners and reconnects. */
export type PartyLiveSlot = "playback" | "queue";

export interface PartyLiveEntry {
  slot: PartyLiveSlot;
  from: string;
  body: string;
}

export interface PartySignalState {
  live: PartyLiveEntry[];
}

export function isPartyLiveSlot(value: unknown): value is PartyLiveSlot {
  return value === "playback" || value === "queue";
}

export type ClientPartySignalMessage =
  | { t: "hello"; pubkey: string }
  | { t: "signal"; to: string; body: string }
  | { t: "live"; body: string; slot?: PartyLiveSlot }
  | { t: "ping" }
  | { t: "bye" };

export type ServerPartySignalMessage =
  | { t: "welcome"; peers: string[] }
  | { t: "peer-joined"; pubkey: string }
  | { t: "peer-left"; pubkey: string }
  | { t: "signal"; from: string; body: string }
  | { t: "live"; from: string; body: string; slot?: PartyLiveSlot }
  | { t: "pong" }
  | { t: "error"; message: string };

export function isValidPartyPubkey(value: unknown): value is string {
  return typeof value === "string" && PUBKEY_RE.test(value);
}

export function isValidPartySignalRoomId(value: unknown): value is string {
  return typeof value === "string" && ROOM_ID_RE.test(value);
}

export function isValidPartySignalBody(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= PARTY_SIGNAL_MAX_SIGNAL_CHARS && SIGNAL_BODY_RE.test(value);
}

/**
 * Derive the Worker's opaque room ID from the host, room ID and secret room key. The key itself is
 * never sent; only members holding the room key can derive the same signaling room.
 */
export function partySignalRoomId(host: string, roomId: string, roomKey: string): string | undefined {
  if (!isValidPartyPubkey(host) || !isValidPartyPubkey(roomKey) || typeof roomId !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(roomId)) return undefined;
  return bytesToHex(sha256(utf8ToBytes(`ostrify-party-signal-v1:${host}:${roomId}:${roomKey}`)));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseClientPartySignalMessage(text: string): ClientPartySignalMessage | undefined {
  if (typeof text !== "string") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  if (parsed.t === "ping") return { t: "ping" };
  if (parsed.t === "bye") return { t: "bye" };
  if (parsed.t === "hello") {
    if (!isValidPartyPubkey(parsed.pubkey)) return undefined;
    return { t: "hello", pubkey: parsed.pubkey };
  }
  if (parsed.t === "signal") {
    if (!isValidPartyPubkey(parsed.to) || !isValidPartySignalBody(parsed.body)) return undefined;
    return { t: "signal", to: parsed.to, body: parsed.body };
  }
  if (parsed.t === "live") {
    if (!isValidPartySignalBody(parsed.body)) return undefined;
    if (parsed.slot === undefined) return { t: "live", body: parsed.body };
    if (!isPartyLiveSlot(parsed.slot)) return undefined;
    return { t: "live", body: parsed.body, slot: parsed.slot };
  }
  return undefined;
}

export function parsePartySignalState(value: unknown): PartySignalState | undefined {
  if (!isRecord(value) || !Array.isArray(value.live)) return undefined;
  if (value.live.length > PARTY_SIGNAL_MAX_LIVE_ENTRIES) return undefined;
  const live: PartyLiveEntry[] = [];
  for (const item of value.live) {
    if (!isRecord(item)) return undefined;
    if (!isPartyLiveSlot(item.slot) || !isValidPartyPubkey(item.from) || !isValidPartySignalBody(item.body)) return undefined;
    live.push({ slot: item.slot, from: item.from, body: item.body });
  }
  return { live };
}

export function parseServerPartySignalMessage(text: string): ServerPartySignalMessage | undefined {
  if (typeof text !== "string") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  if (parsed.t === "pong") return { t: "pong" };
  if (parsed.t === "error") {
    if (typeof parsed.message !== "string" || parsed.message.length === 0 || parsed.message.length > 200) return undefined;
    return { t: "error", message: parsed.message };
  }
  if (parsed.t === "welcome") {
    if (!Array.isArray(parsed.peers) || parsed.peers.length > PARTY_SIGNAL_MAX_PEERS) return undefined;
    if (!parsed.peers.every(isValidPartyPubkey)) return undefined;
    return { t: "welcome", peers: [...new Set(parsed.peers)] };
  }
  if (parsed.t === "peer-joined") {
    if (!isValidPartyPubkey(parsed.pubkey)) return undefined;
    return { t: "peer-joined", pubkey: parsed.pubkey };
  }
  if (parsed.t === "peer-left") {
    if (!isValidPartyPubkey(parsed.pubkey)) return undefined;
    return { t: "peer-left", pubkey: parsed.pubkey };
  }
  if (parsed.t === "signal") {
    if (!isValidPartyPubkey(parsed.from) || !isValidPartySignalBody(parsed.body)) return undefined;
    return { t: "signal", from: parsed.from, body: parsed.body };
  }
  if (parsed.t === "live") {
    if (!isValidPartyPubkey(parsed.from) || !isValidPartySignalBody(parsed.body)) return undefined;
    if (parsed.slot === undefined) return { t: "live", from: parsed.from, body: parsed.body };
    if (!isPartyLiveSlot(parsed.slot)) return undefined;
    return { t: "live", from: parsed.from, body: parsed.body, slot: parsed.slot };
  }
  return undefined;
}
