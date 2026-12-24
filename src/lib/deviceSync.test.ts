import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accountStorageKey } from "@/lib/utils";
import {
  applyPairingSnapshot,
  encodePairingSnapshot,
  parseSnapshot,
  readBackup,
  readLocalSnapshot,
  serializePlainSnapshot,
  setApplyingRevision,
  writeLocalSnapshot,
} from "@/lib/deviceSync";
import { getRelayAuthSettings, replaceRelayAuthSettings } from "@/lib/relayAuth";

const RELAY = "wss://relay.example.com";

function owner(letter: string) {
  return letter.repeat(64);
}

function appKey(pubkey: string) {
  return accountStorageKey(localStorage, "nostr:app-config", pubkey);
}

const relayList = (pubkey: string) => ({
  relays: [{ url: `${RELAY}/`, read: true, write: true }],
  updatedAt: 5,
  pubkey,
  isLocal: true,
});

describe("device snapshot: relay tab settings", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("reads the NIP-65 relay list and relay auth settings from this browser", () => {
    const me = owner("a");
    const metadata = relayList(me);
    localStorage.setItem(appKey(me), JSON.stringify({ userRelayMetadata: metadata }));
    replaceRelayAuthSettings(me, { defaultMode: "always", proactive: true, overrides: { [RELAY]: "never" } });

    const snapshot = readLocalSnapshot(me);
    expect(snapshot.app.userRelayMetadata).toEqual(metadata);
    expect(snapshot.relayAuth).toEqual({ defaultMode: "always", proactive: true, overrides: { [RELAY]: "never" } });
  });

  it("writes the relay list and relay auth settings into the other browser's storage", () => {
    const me = owner("b");
    const metadata = relayList(me);
    writeLocalSnapshot(me, {
      v: 1,
      app: { userRelayMetadata: metadata },
      prefs: {},
      player: null,
      history: null,
      relayAuth: { defaultMode: "never", proactive: true, overrides: { [RELAY]: "always" } },
    });

    expect(JSON.parse(localStorage.getItem(appKey(me)) ?? "{}").userRelayMetadata).toEqual(metadata);
    expect(getRelayAuthSettings(me)).toEqual({ defaultMode: "never", proactive: true, overrides: { [RELAY]: "always" } });
  });

  it("a snapshot without relay auth leaves this browser's relay auth settings alone", () => {
    const me = owner("c");
    replaceRelayAuthSettings(me, { defaultMode: "always", proactive: true, overrides: {} });
    writeLocalSnapshot(me, { v: 1, app: {}, prefs: {}, player: null, history: null });
    expect(getRelayAuthSettings(me).defaultMode).toBe("always");
  });

  it("round-trips through parseSnapshot", () => {
    const me = owner("d");
    localStorage.setItem(appKey(me), JSON.stringify({ userRelayMetadata: relayList(me) }));
    replaceRelayAuthSettings(me, { defaultMode: "never", proactive: false, overrides: { [RELAY]: "ask" } });

    const parsed = parseSnapshot(serializePlainSnapshot(readLocalSnapshot(me)));
    expect(parsed?.app.userRelayMetadata).toEqual(relayList(me));
    expect(parsed?.relayAuth).toEqual({ defaultMode: "never", proactive: false, overrides: { [RELAY]: "ask" } });
  });

  it("ignores a malformed relay auth block instead of failing the whole snapshot", () => {
    const parsed = parseSnapshot(JSON.stringify({
      v: 1,
      app: { theme: "dark" },
      prefs: {},
      player: null,
      history: null,
      relayAuth: { defaultMode: "sometimes", proactive: "yes", overrides: { [RELAY]: "ask" } },
    }));
    expect(parsed?.app.theme).toBe("dark");
    expect(parsed?.relayAuth).toBeUndefined();
  });
});

describe("automatic pairing state transfer", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    setApplyingRevision(null);
    sessionStorage.clear();
  });

  it("encodes this browser's state and applies it paused with a backup of the previous state", async () => {
    const source = owner("e");
    const target = owner("f");
    localStorage.setItem(appKey(source), JSON.stringify({ theme: "dark" }));
    localStorage.setItem(`ostrify-player-state:${source}`, JSON.stringify({
      queue: [{ id: "track-1", url: "https://example.com/track-1.mp3", title: "Track 1" }],
      index: 0,
      progress: 42,
      isPlaying: true,
      muted: true,
    }));
    localStorage.setItem(`ostrify-player-history:${source}`, JSON.stringify([{ id: "track-1" }]));

    const text = await encodePairingSnapshot(source);
    expect(text).not.toBeNull();

    localStorage.setItem(appKey(target), JSON.stringify({ theme: "light" }));
    localStorage.setItem(`ostrify-player-state:${target}`, JSON.stringify({
      queue: [],
      index: -1,
      progress: 0,
      isPlaying: false,
      muted: false,
    }));

    expect(await applyPairingSnapshot(target, text!)).toBeNull();
    expect(JSON.parse(localStorage.getItem(appKey(target)) ?? "{}").theme).toBe("dark");
    expect(JSON.parse(localStorage.getItem(`ostrify-player-state:${target}`) ?? "{}")).toMatchObject({
      progress: 42,
      isPlaying: false,
    });
    // Mute is local to the receiving browser and is not copied from the pairing snapshot.
    expect(JSON.parse(localStorage.getItem(`ostrify-player-state:${target}`) ?? "{}").muted).not.toBe(true);
    expect(JSON.parse(localStorage.getItem(`ostrify-player-history:${target}`) ?? "[]")).toEqual([{ id: "track-1" }]);
    expect(readBackup(target)?.snapshot.app.theme).toBe("light");
  });

  it("rejects an unreadable state without changing storage or saving a backup", async () => {
    const target = owner("9");
    localStorage.setItem(appKey(target), JSON.stringify({ theme: "light" }));
    expect(await applyPairingSnapshot(target, "not a snapshot")).toBe("The state sent over the connection could not be read.");
    expect(JSON.parse(localStorage.getItem(appKey(target)) ?? "{}").theme).toBe("light");
    expect(readBackup(target)).toBeNull();
  });
});
