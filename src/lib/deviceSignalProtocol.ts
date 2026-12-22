import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/**
 * Wire format and capability tokens for the device-signal service.
 *
 * This module is shared by the browser, the Worker route, and the Durable Object, so it must stay
 * free of DOM- and Worker-only APIs. Signaling carries only SDP through an ephemeral Durable Object;
 * the account's signer is never involved.
 */

export const DEVICE_SIGNAL_PATH = "/api/device-signal/ws";
export const DEVICE_SIGNAL_HEALTH_PATH = "/api/device-signal/health";
export const DEVICE_SIGNAL_MAX_MESSAGE_BYTES = 16_384;
export const DEVICE_SIGNAL_MAX_SDP_CHARS = 16_000;
/** One pairing room links two browsers (pairwise rooms). */
export const DEVICE_SIGNAL_ROOM_MAX_PEERS = 2;
/** Empty rooms close after this long; clients ping while connected to keep signaling alive. */
export const DEVICE_SIGNAL_IDLE_MS = 120_000;
export const DEVICE_SIGNAL_PING_MS = 25_000;
export const DEVICE_SIGNAL_RECONNECT_MIN_MS = 1_000;
export const DEVICE_SIGNAL_RECONNECT_MAX_MS = 30_000;

export const PAIRING_TOKEN_VERSION = 1;
export const PAIRING_TOKEN_TTL_MS = 10 * 60_000;

export const MAX_DEVICE_NAME_LENGTH = 64;
const ROOM_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const SIGNAL_DATA_RE = /^[A-Za-z0-9+/=]{1,16000}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const PUBKEY_RE = /^[0-9a-f]{64}$/;

export interface DeviceSignal {
  kind: "offer" | "answer";
  data: string;
}

export interface DevicePeerInfo {
  deviceId: string;
  name?: string;
}

export type ClientSignalMessage =
  | { t: "hello"; deviceId: string; name?: string }
  | { t: "offer"; data: string }
  | { t: "answer"; data: string }
  | { t: "ping" }
  | { t: "bye" };

export type ServerSignalMessage =
  | { t: "welcome"; peers: DevicePeerInfo[] }
  | { t: "peer-joined"; deviceId: string; name?: string }
  | { t: "peer-left"; deviceId: string }
  | { t: "offer"; from: string; name?: string; data: string }
  | { t: "answer"; from: string; name?: string; data: string }
  | { t: "pong" }
  | { t: "error"; message: string };

export interface PairingTokenPayload {
  v: 1;
  /** Random 32-byte pairing secret, base64url. Both browsers derive the room ID from it. */
  s: string;
  /** Owner account pubkey the pairing page must be signed in as. */
  p: string;
  /** Device ID of the browser that displayed the pairing code. */
  d: string;
  /** Display name of the browser that displayed the pairing code. */
  n?: string;
  /** Unix milliseconds after which the pairing code is no longer accepted. */
  e: number;
}

/** Clean a device name from the wire: strip control characters, trim, cap its length. */
export function sanitizeDeviceName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let cleaned = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) continue;
    cleaned += char;
  }
  cleaned = cleaned.trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, MAX_DEVICE_NAME_LENGTH);
}

export function isValidDeviceId(value: unknown): value is string {
  return typeof value === "string" && DEVICE_ID_RE.test(value);
}

export function isValidDeviceSignalRoomId(value: unknown): value is string {
  return typeof value === "string" && ROOM_ID_RE.test(value);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(value: string): Uint8Array | undefined {
  if (!BASE64URL_RE.test(value)) return undefined;
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    return bytesToBase64Url(bytes) === value ? bytes : undefined;
  } catch {
    return undefined;
  }
}

export function createPairingSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export function isValidPairingSecret(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 40 || value.length > 48) return false;
  const bytes = base64UrlToBytes(value);
  return bytes !== undefined && bytes.length === 32;
}

/** Derive the opaque room ID the server sees from the pairing secret. */
export function pairingRoomId(secret: string): string {
  return bytesToHex(sha256(utf8ToBytes(`ostrify-device-signal-v1:${secret}`)));
}

export function encodePairingToken(payload: PairingTokenPayload): string {
  return bytesToBase64Url(utf8ToBytes(JSON.stringify(payload)));
}

export function decodePairingToken(token: string): PairingTokenPayload | undefined {
  if (typeof token !== "string" || token.length === 0 || token.length > 2048) return undefined;
  const bytes = base64UrlToBytes(token);
  if (!bytes) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  if (record.v !== PAIRING_TOKEN_VERSION) return undefined;
  if (!isValidPairingSecret(record.s)) return undefined;
  if (typeof record.p !== "string" || !PUBKEY_RE.test(record.p)) return undefined;
  if (!isValidDeviceId(record.d)) return undefined;
  if (typeof record.e !== "number" || !Number.isFinite(record.e) || record.e <= 0) return undefined;
  const name = sanitizeDeviceName(record.n);
  return {
    v: 1,
    s: record.s,
    p: record.p,
    d: record.d,
    ...(name ? { n: name } : {}),
    e: record.e,
  };
}

export function isPairingTokenExpired(payload: Pick<PairingTokenPayload, "e">, now = Date.now()): boolean {
  return payload.e <= now;
}

function parsePeerInfo(value: unknown): DevicePeerInfo | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (!isValidDeviceId(record.deviceId)) return undefined;
  const name = sanitizeDeviceName(record.name);
  return { deviceId: record.deviceId, ...(name ? { name } : {}) };
}

function parseData(record: Record<string, unknown>): string | undefined {
  if (typeof record.data !== "string" || record.data.length === 0 || record.data.length > DEVICE_SIGNAL_MAX_SDP_CHARS) return undefined;
  return SIGNAL_DATA_RE.test(record.data) ? record.data : undefined;
}

export function parseClientSignalMessage(text: string): ClientSignalMessage | undefined {
  if (typeof text !== "string") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  if (record.t === "ping") return { t: "ping" };
  if (record.t === "bye") return { t: "bye" };
  if (record.t === "hello") {
    if (!isValidDeviceId(record.deviceId)) return undefined;
    const name = sanitizeDeviceName(record.name);
    return { t: "hello", deviceId: record.deviceId, ...(name ? { name } : {}) };
  }
  if (record.t === "offer" || record.t === "answer") {
    const data = parseData(record);
    if (!data) return undefined;
    return { t: record.t, data };
  }
  return undefined;
}

export function parseServerSignalMessage(text: string): ServerSignalMessage | undefined {
  if (typeof text !== "string") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  if (record.t === "pong") return { t: "pong" };
  if (record.t === "error") {
    if (typeof record.message !== "string" || record.message.length === 0 || record.message.length > 200) return undefined;
    return { t: "error", message: record.message };
  }
  if (record.t === "welcome") {
    if (!Array.isArray(record.peers) || record.peers.length > 8) return undefined;
    const peers: DevicePeerInfo[] = [];
    for (const entry of record.peers) {
      const peer = parsePeerInfo(entry);
      if (!peer) return undefined;
      peers.push(peer);
    }
    return { t: "welcome", peers };
  }
  if (record.t === "peer-joined") {
    const peer = parsePeerInfo(record);
    if (!peer) return undefined;
    return { t: "peer-joined", ...peer };
  }
  if (record.t === "peer-left") {
    if (!isValidDeviceId(record.deviceId)) return undefined;
    return { t: "peer-left", deviceId: record.deviceId };
  }
  if (record.t === "offer" || record.t === "answer") {
    if (!isValidDeviceId(record.from)) return undefined;
    const data = parseData(record);
    if (!data) return undefined;
    const name = sanitizeDeviceName(record.name);
    return { t: record.t, from: record.from, ...(name ? { name } : {}), data };
  }
  return undefined;
}

/** True when the WebSocket Origin is the same origin serving the Worker or explicitly configured. */
export function isAllowedDeviceSignalOrigin(origin: string | null, requestOrigin: string, configured?: string): boolean {
  if (!origin) return false;
  let canonical: string;
  try {
    const parsed = new URL(origin);
    if (parsed.origin !== origin) return false;
    canonical = parsed.origin;
  } catch {
    return false;
  }
  if (canonical === requestOrigin) return true;
  if (!configured) return false;
  return configured.split(",").some(candidate => {
    const trimmed = candidate.trim();
    if (!trimmed) return false;
    try {
      return new URL(trimmed).origin === canonical;
    } catch {
      return false;
    }
  });
}
