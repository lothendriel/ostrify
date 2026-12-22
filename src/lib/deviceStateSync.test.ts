import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  APP_SYNC_FIELDS,
  appStateKey,
  authStateKey,
  buildDeviceStateSnapshot,
  encodeDeviceStateSnapshot,
  historySetSignature,
  isKnownStateField,
  isNewerStateVersion,
  isValidStateFieldValue,
  loadStateVersions,
  parseDeviceStateSnapshot,
  prefStateKey,
  saveStateVersions,
  seedPairingStateVersions,
  stateValuesEqual,
} from "@/lib/deviceStateSync";

const OWNER = "a".repeat(64);
const DEVICE = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
});

describe("device state field validation", () => {
  it("recognizes only namespaced app, auth and preference fields", () => {
    expect(isKnownStateField(appStateKey("theme"))).toBe(true);
    expect(isKnownStateField(authStateKey("overrides"))).toBe(true);
    expect(isKnownStateField(prefStateKey("volume"))).toBe(true);
    expect(isKnownStateField("app.unknown")).toBe(false);
    expect(isKnownStateField("prefs.unknown")).toBe(false);
    expect(isKnownStateField("other")).toBe(false);
  });

  it("validates app settings with the snapshot schema and allows null only for optional fields", () => {
    expect(isValidStateFieldValue("app.theme", "dark")).toBe(true);
    expect(isValidStateFieldValue("app.theme", "purple")).toBe(false);
    expect(isValidStateFieldValue("app.theme", null)).toBe(false);
    expect(isValidStateFieldValue("app.colorTheme", null)).toBe(true);
    expect(isValidStateFieldValue("app.primaryBlossomServer", "https://blossom.example")).toBe(true);
    expect(isValidStateFieldValue("app.primaryBlossomServer", "http://blossom.example")).toBe(true);
    expect(isValidStateFieldValue("app.primaryBlossomServer", "not-a-url")).toBe(false);
    expect(isValidStateFieldValue("app.appRelayMetadata", { relays: [], updatedAt: 0 })).toBe(true);
    expect(isValidStateFieldValue("app.appRelayMetadata", null)).toBe(false);
  });

  it("validates relay auth and bounded player preferences", () => {
    expect(isValidStateFieldValue("auth.defaultMode", "ask")).toBe(true);
    expect(isValidStateFieldValue("auth.defaultMode", "sometimes")).toBe(false);
    expect(isValidStateFieldValue("auth.proactive", true)).toBe(true);
    expect(isValidStateFieldValue("auth.overrides", { "wss://relay.example": "never" })).toBe(true);
    expect(isValidStateFieldValue("prefs.volume", 0.5)).toBe(true);
    expect(isValidStateFieldValue("prefs.volume", 1.1)).toBe(false);
    expect(isValidStateFieldValue("prefs.loudnessNormalization", false)).toBe(true);
    expect(isValidStateFieldValue("prefs.trackFades", "yes")).toBe(false);
    expect(isValidStateFieldValue("prefs.smartShuffle", true)).toBe(true);
    expect(isValidStateFieldValue("prefs.audiobookSpeed", 2)).toBe(true);
    expect(isValidStateFieldValue("prefs.audiobookSpeed", 0.5)).toBe(false);
    expect(isValidStateFieldValue("prefs.visualiser", "bars")).toBe(true);
    expect(isValidStateFieldValue("prefs.visualiser", "")).toBe(false);
  });
});

describe("device state snapshot wire format", () => {
  it("builds and parses a snapshot with versions and history", () => {
    const values: Record<string, unknown> = {};
    for (const field of APP_SYNC_FIELDS) values[appStateKey(field)] = null;
    values[appStateKey("theme")] = "dark";
    values[prefStateKey("volume")] = 0.4;
    const snapshot = buildDeviceStateSnapshot(values, { [appStateKey("theme")]: { rev: 7, origin: DEVICE } }, DEVICE, [{ id: "track-1", url: "https://example.com/1.mp3" }]);
    const parsed = parseDeviceStateSnapshot(encodeDeviceStateSnapshot(snapshot));
    expect(parsed).toEqual(snapshot);
    expect(parsed?.fields.find(field => field.key === "app.theme")).toEqual({ key: "app.theme", value: "dark", rev: 7, origin: DEVICE });
    expect(parsed?.fields.find(field => field.key === "prefs.volume")).toEqual({ key: "prefs.volume", value: 0.4, rev: 0, origin: DEVICE });
  });

  it("rejects malformed, oversized or invalid snapshots", () => {
    expect(parseDeviceStateSnapshot("")).toBeUndefined();
    expect(parseDeviceStateSnapshot("not json")).toBeUndefined();
    expect(parseDeviceStateSnapshot(JSON.stringify({ v: 2, fields: [] }))).toBeUndefined();
    expect(parseDeviceStateSnapshot(JSON.stringify({ v: 1, fields: "nope" }))).toBeUndefined();
    expect(parseDeviceStateSnapshot(JSON.stringify({ v: 1, fields: Array.from({ length: 65 }, () => ({ key: "app.theme", value: "dark", rev: 1, origin: DEVICE })) }))).toBeUndefined();
    expect(parseDeviceStateSnapshot(JSON.stringify({ v: 1, fields: [{ key: "app.theme", value: "dark", rev: -1, origin: DEVICE }] }))).toBeUndefined();
    expect(parseDeviceStateSnapshot(JSON.stringify({ v: 1, fields: [{ key: "app.theme", value: "dark", rev: 1, origin: "bad" }] }))).toBeUndefined();
    expect(parseDeviceStateSnapshot(JSON.stringify({ v: 1, fields: [{ key: "app.theme", value: "dark", rev: 1, origin: DEVICE }], history: "no" }))).toBeUndefined();
    expect(parseDeviceStateSnapshot(JSON.stringify({ v: 1, fields: [], history: Array.from({ length: 51 }, () => ({})) }))).toBeUndefined();
  });

  it("compares revisions and breaks ties by origin", () => {
    expect(isNewerStateVersion({ rev: 2, origin: "a".repeat(32) }, { rev: 1, origin: "z".repeat(32) })).toBe(true);
    expect(isNewerStateVersion({ rev: 1, origin: "a".repeat(32) }, { rev: 2, origin: "0".repeat(32) })).toBe(false);
    expect(isNewerStateVersion({ rev: 1, origin: "b".repeat(32) }, { rev: 1, origin: "a".repeat(32) })).toBe(true);
    expect(isNewerStateVersion({ rev: 1, origin: "a".repeat(32) }, { rev: 1, origin: "b".repeat(32) })).toBe(false);
  });

  it("compares values independently of object key order and ignores history order in signatures", () => {
    expect(stateValuesEqual({ a: 1, b: [2, 3] }, { b: [2, 3], a: 1 })).toBe(true);
    expect(stateValuesEqual({ a: 1 }, { a: 2 })).toBe(false);
    const first = { id: "a", url: "https://example.com/a.mp3" };
    const second = { id: "b", url: "https://example.com/b.mp3" };
    expect(historySetSignature([first, second])).toBe(historySetSignature([second, first]));
    expect(historySetSignature([first])).not.toBe(historySetSignature([first, second]));
  });
});

describe("device state version persistence", () => {
  it("persists clock and per-field revisions per account", () => {
    const versions = { [appStateKey("theme")]: { rev: 9, origin: DEVICE } };
    saveStateVersions(OWNER, 9, versions);
    expect(loadStateVersions(OWNER)).toEqual({ clock: 9, versions });
    expect(loadStateVersions("b".repeat(64))).toEqual({ clock: 0, versions: {} });
    localStorage.setItem(`ostrify-device-state-versions:${OWNER}`, "{");
    expect(loadStateVersions(OWNER)).toEqual({ clock: 0, versions: {} });
  });

  it("seeds every shared field after a pairing state copy", () => {
    seedPairingStateVersions(OWNER, DEVICE);
    const loaded = loadStateVersions(OWNER);
    expect(loaded.clock).toBeGreaterThanOrEqual(1);
    expect(loaded.versions[appStateKey("theme")]).toEqual({ rev: loaded.clock, origin: DEVICE });
    expect(loaded.versions[authStateKey("defaultMode")]).toEqual({ rev: loaded.clock, origin: DEVICE });
    expect(loaded.versions[prefStateKey("volume")]).toEqual({ rev: loaded.clock, origin: DEVICE });
  });
});
