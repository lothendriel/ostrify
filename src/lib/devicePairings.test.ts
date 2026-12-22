import { beforeEach, describe, expect, it } from "vitest";
import {
  clearPairings,
  createPairingInvite,
  createPairingPayload,
  hasPairing,
  pairingTokenFromInput,
  pairingTokenFromLocationHash,
  pairingsStorageKey,
  parsePairingToken,
  readPairings,
  removePairing,
  savePairing,
} from "@/lib/devicePairings";
import { createPairingSecret, encodePairingToken, pairingRoomId } from "@/lib/deviceSignalProtocol";

const OWNER = "a".repeat(64);
const OTHER_OWNER = "b".repeat(64);

function pairing(overrides: Partial<Parameters<typeof savePairing>[1]> = {}) {
  return {
    secret: createPairingSecret(),
    peerDeviceId: "11111111111111111111111111111111",
    peerName: "Safari on iPhone",
    pairedAt: 1_700_000_000_000,
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
});

describe("device pairing storage", () => {
  it("saves, reads and scopes pairings per account", () => {
    const first = pairing();
    const saved = savePairing(OWNER, first);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toEqual({ ...first, roomId: pairingRoomId(first.secret) });
    expect(readPairings(OWNER)).toEqual(saved);
    expect(readPairings(OTHER_OWNER)).toEqual([]);
    expect(readPairings(undefined)).toEqual([]);
    expect(hasPairing(OWNER, first.secret)).toBe(true);
    expect(hasPairing(OWNER, "missing")).toBe(false);
  });

  it("replaces an older pairing to the same browser or with the same secret", () => {
    const first = pairing({ peerDeviceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" });
    const second = pairing({ peerDeviceId: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" });
    const replacedPeer = pairing({
      peerDeviceId: first.peerDeviceId,
      peerName: "Chrome on Android",
      secret: createPairingSecret(),
    });
    savePairing(OWNER, first);
    savePairing(OWNER, second);
    const replaced = savePairing(OWNER, replacedPeer);
    expect(replaced).toHaveLength(2);
    expect(replaced[0].secret).toBe(replacedPeer.secret);
    expect(replaced.some(item => item.secret === first.secret)).toBe(false);

    const sameSecret = savePairing(OWNER, { ...second, pairedAt: second.pairedAt + 1 });
    expect(sameSecret).toHaveLength(2);
    expect(sameSecret.filter(item => item.secret === second.secret)).toHaveLength(1);
  });

  it("ignores invalid stored records and malformed JSON", () => {
    localStorage.setItem(pairingsStorageKey(OWNER), "{");
    expect(readPairings(OWNER)).toEqual([]);
    localStorage.setItem(pairingsStorageKey(OWNER), JSON.stringify({ not: "an array" }));
    expect(readPairings(OWNER)).toEqual([]);
    localStorage.setItem(pairingsStorageKey(OWNER), JSON.stringify([
      { secret: "short", peerDeviceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", pairedAt: 1 },
      null,
      { secret: createPairingSecret(), peerDeviceId: "short", pairedAt: 1 },
      { secret: createPairingSecret(), peerDeviceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", pairedAt: "now" },
      { secret: createPairingSecret(), peerDeviceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", pairedAt: 1, peerName: "  Firefox\n on Linux  " },
    ]));
    expect(readPairings(OWNER)).toEqual([
      expect.objectContaining({
        peerDeviceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        pairedAt: 1,
        peerName: "Firefox on Linux",
      }),
    ]);
  });

  it("removes one pairing or clears all for an account", () => {
    const first = pairing({ peerDeviceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" });
    const second = pairing({ peerDeviceId: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" });
    savePairing(OWNER, first);
    savePairing(OWNER, second);
    expect(removePairing(OWNER, first.secret)).toHaveLength(1);
    expect(hasPairing(OWNER, first.secret)).toBe(false);
    clearPairings(OWNER);
    expect(readPairings(OWNER)).toEqual([]);
    expect(localStorage.getItem(pairingsStorageKey(OWNER))).toBeNull();
  });

  it("does not save invalid pairings", () => {
    expect(savePairing(OWNER, pairing({ secret: "bad" }))).toEqual([]);
    expect(savePairing(OWNER, { ...pairing(), peerDeviceId: "bad" })).toEqual([]);
  });
});

describe("pairing payloads and invites", () => {
  it("creates a payload with owner, device, cleaned name and expiry", () => {
    const payload = createPairingPayload({
      owner: OWNER,
      deviceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      deviceName: "  Chrome\n on Linux ",
      now: 1000,
      ttlMs: 5000,
    });
    expect(payload).toMatchObject({
      v: 1,
      p: OWNER,
      d: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      n: "Chrome on Linux",
      e: 6000,
    });
    expect(payload.s).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("creates a fragment-only invite link and parses the token back", () => {
    const invite = createPairingInvite({
      owner: OWNER,
      deviceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      deviceName: "Chrome on Linux",
      origin: "https://ostrify.studio314.us",
      now: 1000,
    });
    expect(invite.url).toBe(`https://ostrify.studio314.us/pair#${invite.token}`);
    expect(invite.url.slice(invite.url.indexOf("#") + 1)).not.toContain("?");
    expect(invite.expiresAt).toBe(1000 + 10 * 60_000);
    expect(invite.roomId).toBe(pairingRoomId(invite.secret));
    expect(parsePairingToken(invite.token, 1000)).toMatchObject({
      p: OWNER,
      d: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      s: invite.secret,
    });
    expect(parsePairingToken(invite.token, invite.expiresAt)).toBeUndefined();
  });

  it("extracts tokens from links, fragments and pasted codes", () => {
    const token = encodePairingToken(createPairingPayload({
      owner: OWNER,
      deviceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      now: 1,
    }));
    expect(pairingTokenFromInput(`https://ostrify.studio314.us/pair#${token}`)).toBe(token);
    expect(pairingTokenFromInput(`/pair#${token}`)).toBe(token);
    expect(pairingTokenFromInput(`#${token}`)).toBe(token);
    expect(pairingTokenFromInput(`pair=${token}`)).toBe(token);
    expect(pairingTokenFromInput(`#pair=${token}`)).toBe(token);
    expect(pairingTokenFromInput(`  ${token}  `)).toBe(token);
    expect(pairingTokenFromInput("")).toBe("");
    expect(pairingTokenFromLocationHash(`#${token}`)).toBe(token);
    expect(pairingTokenFromLocationHash(token)).toBe(token);
  });
});
