import { describe, expect, it } from "vitest";
import {
  DEVICE_SIGNAL_HEALTH_PATH,
  DEVICE_SIGNAL_MAX_SDP_CHARS,
  DEVICE_SIGNAL_PATH,
  PAIRING_TOKEN_TTL_MS,
  createPairingSecret,
  decodePairingToken,
  encodePairingToken,
  isAllowedDeviceSignalOrigin,
  isPairingTokenExpired,
  isValidDeviceId,
  isValidDeviceSignalRoomId,
  isValidPairingSecret,
  pairingRoomId,
  parseClientSignalMessage,
  parseServerSignalMessage,
  sanitizeDeviceName,
  type PairingTokenPayload,
} from "@/lib/deviceSignalProtocol";

const OWNER = "a".repeat(64);
const DEVICE = "0123456789abcdef0123456789abcdef";

function base64UrlJson(value: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function validPayload(overrides: Partial<PairingTokenPayload> = {}): PairingTokenPayload {
  return {
    v: 1,
    s: createPairingSecret(),
    p: OWNER,
    d: DEVICE,
    n: "Chrome on Linux",
    e: 10_000,
    ...overrides,
  };
}

describe("device signal constants and validators", () => {
  it("uses dedicated Worker paths", () => {
    expect(DEVICE_SIGNAL_PATH).toBe("/api/device-signal/ws");
    expect(DEVICE_SIGNAL_HEALTH_PATH).toBe("/api/device-signal/health");
  });

  it("cleans device names, strips control characters, trims and caps length", () => {
    expect(sanitizeDeviceName("  Chrome on Linux  ")).toBe("Chrome on Linux");
    expect(sanitizeDeviceName("  \u0000Firefox\n on Android\t ")).toBe("Firefox on Android");
    expect(sanitizeDeviceName("A".repeat(100))).toHaveLength(64);
    expect(sanitizeDeviceName(" \n\t\u007f ")).toBeUndefined();
    expect(sanitizeDeviceName(42)).toBeUndefined();
    expect(sanitizeDeviceName(null)).toBeUndefined();
  });

  it("accepts only URL-safe device IDs of 8-64 characters", () => {
    expect(isValidDeviceId("abcdefgh")).toBe(true);
    expect(isValidDeviceId("A_b-c123")).toBe(true);
    expect(isValidDeviceId(DEVICE)).toBe(true);
    expect(isValidDeviceId("short")).toBe(false);
    expect(isValidDeviceId("a".repeat(65))).toBe(false);
    expect(isValidDeviceId("has space 123")).toBe(false);
    expect(isValidDeviceId("slash/123456")).toBe(false);
    expect(isValidDeviceId(42)).toBe(false);
  });

  it("accepts only room IDs of 16-64 URL-safe characters", () => {
    expect(isValidDeviceSignalRoomId("a".repeat(16))).toBe(true);
    expect(isValidDeviceSignalRoomId("A_b-c".repeat(12).slice(0, 64))).toBe(true);
    expect(isValidDeviceSignalRoomId("a".repeat(15))).toBe(false);
    expect(isValidDeviceSignalRoomId("a".repeat(65))).toBe(false);
    expect(isValidDeviceSignalRoomId("../room?x=1")).toBe(false);
    expect(isValidDeviceSignalRoomId(undefined)).toBe(false);
  });
});

describe("pairing secrets and tokens", () => {
  it("creates a 32-byte base64url secret and validates it", () => {
    const secret = createPairingSecret();
    expect(secret).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(secret).toHaveLength(43);
    expect(isValidPairingSecret(secret)).toBe(true);
    expect(isValidPairingSecret(createPairingSecret())).toBe(true);
    expect(isValidPairingSecret(secret.slice(0, 42))).toBe(false);
    expect(isValidPairingSecret("+".repeat(43))).toBe(false);
    expect(isValidPairingSecret(42)).toBe(false);
  });

  it("derives a stable opaque room ID from the pairing secret", () => {
    const secret = createPairingSecret();
    const room = pairingRoomId(secret);
    expect(room).toMatch(/^[0-9a-f]{64}$/);
    expect(pairingRoomId(secret)).toBe(room);
    expect(pairingRoomId(createPairingSecret())).not.toBe(room);
  });

  it("round-trips a pairing token and keeps an optional cleaned name", () => {
    const payload = validPayload({ n: "  Safari\n on iPhone  ", s: createPairingSecret() });
    const token = encodePairingToken(payload);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodePairingToken(token)).toEqual({ ...payload, n: "Safari on iPhone" });
  });

  it("omits an empty name on decode", () => {
    const payload = validPayload({ n: undefined });
    expect(decodePairingToken(encodePairingToken(payload))).toEqual(payload);
  });

  it("checks token expiry at the boundary", () => {
    expect(isPairingTokenExpired({ e: 1000 }, 999)).toBe(false);
    expect(isPairingTokenExpired({ e: 1000 }, 1000)).toBe(true);
    expect(PAIRING_TOKEN_TTL_MS).toBe(10 * 60_000);
  });

  it("rejects malformed, oversized or invalid token payloads", () => {
    expect(decodePairingToken("")).toBeUndefined();
    expect(decodePairingToken("not-base64!")).toBeUndefined();
    expect(decodePairingToken("a".repeat(2049))).toBeUndefined();
    expect(decodePairingToken(base64UrlJson("hello"))).toBeUndefined();
    expect(decodePairingToken(base64UrlJson([]))).toBeUndefined();
    expect(decodePairingToken(base64UrlJson({ ...validPayload(), v: 2 }))).toBeUndefined();
    expect(decodePairingToken(base64UrlJson({ ...validPayload(), s: "short" }))).toBeUndefined();
    expect(decodePairingToken(base64UrlJson({ ...validPayload(), p: "f".repeat(63) }))).toBeUndefined();
    expect(decodePairingToken(base64UrlJson({ ...validPayload(), p: "G".repeat(64) }))).toBeUndefined();
    expect(decodePairingToken(base64UrlJson({ ...validPayload(), d: "short" }))).toBeUndefined();
    expect(decodePairingToken(base64UrlJson({ ...validPayload(), e: 0 }))).toBeUndefined();
    expect(decodePairingToken(base64UrlJson({ ...validPayload(), e: "soon" }))).toBeUndefined();
    const base = validPayload();
    expect(decodePairingToken(base64UrlJson({ ...base, n: 42 }))).toEqual({
      v: 1,
      s: base.s,
      p: base.p,
      d: base.d,
      e: base.e,
    });
  });
});

describe("client signaling messages", () => {
  const sdp = btoa("v=0\r\no=- 1 1 IN IP4 0.0.0.0\r\n");

  it("parses hello, offer, answer, ping and bye", () => {
    expect(parseClientSignalMessage(JSON.stringify({ t: "hello", deviceId: DEVICE, name: "  Chrome\n on Linux " })))
      .toEqual({ t: "hello", deviceId: DEVICE, name: "Chrome on Linux" });
    expect(parseClientSignalMessage(JSON.stringify({ t: "hello", deviceId: DEVICE })))
      .toEqual({ t: "hello", deviceId: DEVICE });
    expect(parseClientSignalMessage(JSON.stringify({ t: "offer", data: sdp })))
      .toEqual({ t: "offer", data: sdp });
    expect(parseClientSignalMessage(JSON.stringify({ t: "answer", data: sdp })))
      .toEqual({ t: "answer", data: sdp });
    expect(parseClientSignalMessage(JSON.stringify({ t: "ping" }))).toEqual({ t: "ping" });
    expect(parseClientSignalMessage(JSON.stringify({ t: "bye" }))).toEqual({ t: "bye" });
  });

  it("rejects malformed or unsafe client messages", () => {
    expect(parseClientSignalMessage("not json")).toBeUndefined();
    expect(parseClientSignalMessage("null")).toBeUndefined();
    expect(parseClientSignalMessage("[]")).toBeUndefined();
    expect(parseClientSignalMessage(JSON.stringify({ t: "unknown" }))).toBeUndefined();
    expect(parseClientSignalMessage(JSON.stringify({ t: "hello", deviceId: "short" }))).toBeUndefined();
    expect(parseClientSignalMessage(JSON.stringify({ t: "hello" }))).toBeUndefined();
    expect(parseClientSignalMessage(JSON.stringify({ t: "offer", data: "" }))).toBeUndefined();
    expect(parseClientSignalMessage(JSON.stringify({ t: "offer", data: "not base64!" }))).toBeUndefined();
    expect(parseClientSignalMessage(JSON.stringify({ t: "offer", data: "a".repeat(DEVICE_SIGNAL_MAX_SDP_CHARS + 1) }))).toBeUndefined();
    expect(parseClientSignalMessage(JSON.stringify({ t: "answer", data: 42 }))).toBeUndefined();
    expect(parseClientSignalMessage(JSON.stringify({ t: "gem", data: sdp }))).toBeUndefined();
  });
});

describe("server signaling messages", () => {
  const sdp = btoa("v=0\r\n");
  const peer = { deviceId: DEVICE, name: "Firefox on Linux" };

  it("parses welcome, peer events and relayed signals", () => {
    expect(parseServerSignalMessage(JSON.stringify({ t: "welcome", peers: [] })))
      .toEqual({ t: "welcome", peers: [] });
    expect(parseServerSignalMessage(JSON.stringify({ t: "welcome", peers: [peer] })))
      .toEqual({ t: "welcome", peers: [peer] });
    expect(parseServerSignalMessage(JSON.stringify({ t: "peer-joined", ...peer })))
      .toEqual({ t: "peer-joined", ...peer });
    expect(parseServerSignalMessage(JSON.stringify({ t: "peer-left", deviceId: DEVICE })))
      .toEqual({ t: "peer-left", deviceId: DEVICE });
    expect(parseServerSignalMessage(JSON.stringify({ t: "offer", from: DEVICE, name: "Chrome", data: sdp })))
      .toEqual({ t: "offer", from: DEVICE, name: "Chrome", data: sdp });
    expect(parseServerSignalMessage(JSON.stringify({ t: "answer", from: DEVICE, data: sdp })))
      .toEqual({ t: "answer", from: DEVICE, data: sdp });
    expect(parseServerSignalMessage(JSON.stringify({ t: "pong" }))).toEqual({ t: "pong" });
    expect(parseServerSignalMessage(JSON.stringify({ t: "error", message: "Room is full" })))
      .toEqual({ t: "error", message: "Room is full" });
  });

  it("rejects malformed server messages", () => {
    expect(parseServerSignalMessage("not json")).toBeUndefined();
    expect(parseServerSignalMessage(JSON.stringify({ t: "welcome" }))).toBeUndefined();
    expect(parseServerSignalMessage(JSON.stringify({ t: "welcome", peers: [{ deviceId: "short" }] }))).toBeUndefined();
    expect(parseServerSignalMessage(JSON.stringify({ t: "welcome", peers: Array(9).fill(peer) }))).toBeUndefined();
    expect(parseServerSignalMessage(JSON.stringify({ t: "peer-joined", deviceId: "short" }))).toBeUndefined();
    expect(parseServerSignalMessage(JSON.stringify({ t: "peer-left", deviceId: "short" }))).toBeUndefined();
    expect(parseServerSignalMessage(JSON.stringify({ t: "offer", from: "short", data: sdp }))).toBeUndefined();
    expect(parseServerSignalMessage(JSON.stringify({ t: "offer", from: DEVICE, data: "bad!" }))).toBeUndefined();
    expect(parseServerSignalMessage(JSON.stringify({ t: "answer", from: DEVICE, data: "a".repeat(DEVICE_SIGNAL_MAX_SDP_CHARS + 1) }))).toBeUndefined();
    expect(parseServerSignalMessage(JSON.stringify({ t: "error", message: "" }))).toBeUndefined();
    expect(parseServerSignalMessage(JSON.stringify({ t: "error", message: "x".repeat(201) }))).toBeUndefined();
    expect(parseServerSignalMessage(JSON.stringify({ t: "unknown" }))).toBeUndefined();
  });
});

describe("isAllowedDeviceSignalOrigin", () => {
  it("allows the request origin itself", () => {
    expect(isAllowedDeviceSignalOrigin("https://ostrify.studio314.us", "https://ostrify.studio314.us")).toBe(true);
    expect(isAllowedDeviceSignalOrigin("http://localhost:5173", "http://localhost:5173")).toBe(true);
  });

  it("allows explicitly configured comma-separated origins", () => {
    const configured = "https://preview.example, https://ostrify.studio314.us/path";
    expect(isAllowedDeviceSignalOrigin("https://preview.example", "https://ostrify.studio314.us", configured)).toBe(true);
    expect(isAllowedDeviceSignalOrigin("https://ostrify.studio314.us", "https://other.example", configured)).toBe(true);
  });

  it("rejects missing, non-canonical, different or malformed origins", () => {
    expect(isAllowedDeviceSignalOrigin(null, "https://ostrify.studio314.us")).toBe(false);
    expect(isAllowedDeviceSignalOrigin("", "https://ostrify.studio314.us")).toBe(false);
    expect(isAllowedDeviceSignalOrigin("http://ostrify.studio314.us", "https://ostrify.studio314.us")).toBe(false);
    expect(isAllowedDeviceSignalOrigin("https://ostrify.studio314.us/", "https://ostrify.studio314.us")).toBe(false);
    expect(isAllowedDeviceSignalOrigin("https://ostrify.studio314.us/path", "https://ostrify.studio314.us")).toBe(false);
    expect(isAllowedDeviceSignalOrigin("https://user@ostrify.studio314.us", "https://ostrify.studio314.us")).toBe(false);
    expect(isAllowedDeviceSignalOrigin("not an origin", "https://ostrify.studio314.us")).toBe(false);
    expect(isAllowedDeviceSignalOrigin("https://preview.example", "https://ostrify.studio314.us", "not a url, https://")).toBe(false);
  });
});
