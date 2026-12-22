import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "@/contexts/AppContext";
import type { PlayerState } from "@/contexts/PlayerContext";
import type { DeviceChannelMessage } from "@/lib/deviceRtc";
import type { RelayAuthSettings } from "@/lib/relayAuth";
import { buildDeviceStateSnapshot, encodeDeviceStateSnapshot, parseDeviceStateSnapshot } from "@/lib/deviceStateSync";

const MAX = "f".repeat(32);
const OWNER = "a".repeat(64);

const mocks = vi.hoisted(() => {
  const handlers = new Set<(from: string, msg: DeviceChannelMessage) => void>();
  return {
    owner: "a".repeat(64) as string | undefined,
    config: null as unknown,
    auth: null as unknown,
    player: null as unknown,
    link: null as unknown,
    handlers,
    subscribe: vi.fn((handler: (from: string, msg: DeviceChannelMessage) => void) => {
      handlers.add(handler);
      return () => handlers.delete(handler);
    }),
    send: vi.fn(async (_msg: DeviceChannelMessage) => 1),
    sendTo: vi.fn(async (_peer: string, _msg: DeviceChannelMessage) => true),
    updateConfig: vi.fn((updater: (current: Partial<AppConfig>) => Partial<AppConfig>) => {
      const config = mocks.config as AppConfig;
      mocks.config = { ...config, ...updater(config) } as AppConfig;
    }),
    replaceAuth: vi.fn((_owner: string | undefined, next: RelayAuthSettings) => {
      mocks.auth = next;
    }),
    getAuth: vi.fn(() => mocks.auth as RelayAuthSettings),
    applyPrefs: vi.fn((prefs: Record<string, unknown>) => {
      mocks.player = { ...(mocks.player as PlayerState), ...prefs };
    }),
    mergeHistory: vi.fn((_entries: unknown[]) => {}),
  };
});

vi.mock("@/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ user: mocks.owner ? { pubkey: mocks.owner } : undefined }),
}));

vi.mock("@/hooks/useAppContext", () => ({
  useAppContext: () => ({ config: mocks.config as AppConfig, updateConfig: mocks.updateConfig }),
}));

vi.mock("@/hooks/usePlayer", () => ({
  usePlayer: () => mocks.player as PlayerState,
}));

vi.mock("@/contexts/deviceLinkContext", () => ({
  useDeviceLinkContext: () => mocks.link as ReturnType<typeof import("@/contexts/deviceLinkContext").useDeviceLinkContext>,
}));

vi.mock("@/lib/relayAuth", () => ({
  useRelayAuthSettings: () => mocks.auth as RelayAuthSettings,
  getRelayAuthSettings: () => mocks.getAuth(),
  replaceRelayAuthSettings: (owner: string | undefined, next: RelayAuthSettings) => mocks.replaceAuth(owner, next),
}));

import { DeviceStateSync } from "@/hooks/useDeviceStateSync";

function baseConfig(): AppConfig {
  return {
    theme: "dark",
    colorTheme: "ostrify",
    overrideSeasonalTheme: false,
    likeReactionBackfill: false,
    relayMetadata: { relays: [], updatedAt: 0 },
    appRelayMetadata: { relays: [], updatedAt: 1 },
    userRelayMetadata: { relays: [], updatedAt: 2 },
    userRelayPubkey: OWNER,
    includeUserRelays: false,
    excludedUserRelays: { pubkey: OWNER, read: [], write: [] },
    blossomServerMetadata: { servers: [], updatedAt: 0 },
    useAppBlossomServers: true,
    ownedHolidayThemes: [],
  };
}

function baseAuth(): RelayAuthSettings {
  return { defaultMode: "ask", proactive: false, overrides: {} };
}

function makePlayer(overrides: Partial<PlayerState> = {}, history: unknown[] = []): PlayerState {
  const getDeviceHistory = vi.fn(() => history);
  return {
    volume: 0.5,
    loudnessNormalization: true,
    trackFades: false,
    smartShuffle: false,
    audiobookSpeed: 1,
    history: [],
    getDeviceHistory,
    mergeDeviceHistory: mocks.mergeHistory,
    applyRemotePreferences: mocks.applyPrefs,
    setVolume: vi.fn(),
    setLoudnessNormalization: vi.fn(),
    setTrackFades: vi.fn(),
    setSmartShuffle: vi.fn(),
    setAudiobookSpeed: vi.fn(),
    ...overrides,
  } as unknown as PlayerState;
}

function makeLink(peers: string[] = [], stateSyncReady = true): unknown {
  return {
    liveSync: true,
    canLink: true,
    stateSyncReady,
    peers,
    subscribe: mocks.subscribe,
    send: mocks.send,
    sendTo: mocks.sendTo,
  };
}

function sentSnapshot(call: unknown[]): ReturnType<typeof parseDeviceStateSnapshot> {
  const message = call[call.length - 1] as DeviceChannelMessage;
  if (message.t !== "state") throw new Error("Expected state message");
  return parseDeviceStateSnapshot(message.body);
}

function emitRemote(body: string): void {
  for (const handler of [...mocks.handlers]) handler("peer-1", { t: "state", body });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  localStorage.clear();
  localStorage.setItem("ostrify-device-sync-device-id", MAX);
  sessionStorage.clear();
  mocks.owner = OWNER;
  mocks.config = baseConfig();
  mocks.auth = baseAuth();
  mocks.player = makePlayer();
  mocks.link = makeLink();
  mocks.handlers.clear();
  mocks.subscribe.mockClear();
  mocks.send.mockClear();
  mocks.sendTo.mockClear();
  mocks.updateConfig.mockClear();
  mocks.replaceAuth.mockClear();
  mocks.getAuth.mockClear();
  mocks.applyPrefs.mockClear();
  mocks.mergeHistory.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
});

describe("DeviceStateSync", () => {
  it("sends the full state on peer join and broadcasts local setting, preference and history changes", async () => {
    const view = render(<DeviceStateSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(mocks.sendTo).not.toHaveBeenCalled();

    mocks.link = makeLink(["peer-1"]);
    view.rerender(<DeviceStateSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(mocks.sendTo).toHaveBeenCalledWith("peer-1", expect.objectContaining({ t: "state" }));
    const first = sentSnapshot(vi.mocked(mocks.sendTo).mock.calls[0]);
    expect(first?.fields.find(field => field.key === "app.theme")).toMatchObject({ value: "dark", rev: 0, origin: MAX });
    expect(first?.fields.find(field => field.key === "prefs.volume")).toMatchObject({ value: 0.5, rev: 0, origin: MAX });

    vi.mocked(mocks.sendTo).mockClear();
    mocks.player = makePlayer({ volume: 0.8 });
    view.rerender(<DeviceStateSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    const volumeSnapshot = sentSnapshot(vi.mocked(mocks.send).mock.calls[0]);
    expect(volumeSnapshot?.fields.find(field => field.key === "prefs.volume")).toMatchObject({ value: 0.8, rev: 1, origin: MAX });
    expect(volumeSnapshot?.fields.find(field => field.key === "app.theme")).toMatchObject({ value: "dark", rev: 0, origin: MAX });

    vi.mocked(mocks.send).mockClear();
    const history = [{ id: "track-1", url: "https://example.com/1.mp3", title: "Track 1", artist: "Artist", pubkey: "b".repeat(64), kind: "music", createdAt: 1 }];
    mocks.player = makePlayer({ volume: 0.8 }, history);
    view.rerender(<DeviceStateSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    const historySnapshot = sentSnapshot(vi.mocked(mocks.send).mock.calls[0]);
    expect(historySnapshot?.history).toEqual(history);
  });

  it("applies newer remote settings, auth and preferences without echoing them back", async () => {
    mocks.link = makeLink(["peer-1"]);
    const view = render(<DeviceStateSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    vi.mocked(mocks.send).mockClear();
    vi.mocked(mocks.sendTo).mockClear();

    const remote = buildDeviceStateSnapshot({
      "app.theme": "light",
      "auth.defaultMode": "always",
      "prefs.volume": 0.25,
      "prefs.smartShuffle": true,
    }, {
      "app.theme": { rev: 5, origin: "b".repeat(32) },
      "auth.defaultMode": { rev: 4, origin: "b".repeat(32) },
      "prefs.volume": { rev: 3, origin: "b".repeat(32) },
      "prefs.smartShuffle": { rev: 2, origin: "b".repeat(32) },
    }, "b".repeat(32), []);
    await act(async () => {
      emitRemote(encodeDeviceStateSnapshot(remote));
    });
    expect(mocks.updateConfig).toHaveBeenCalledWith(expect.any(Function));
    expect(mocks.replaceAuth).toHaveBeenCalledWith(OWNER, expect.objectContaining({ defaultMode: "always" }));
    expect(mocks.applyPrefs).toHaveBeenCalledWith({ volume: 0.25, smartShuffle: true });

    view.rerender(<DeviceStateSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.sendTo).not.toHaveBeenCalled();

    // A later local edit gets a revision above the received one, rather than reusing an old clock.
    mocks.config = { ...(mocks.config as AppConfig), theme: "dark" };
    view.rerender(<DeviceStateSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    const latest = sentSnapshot(vi.mocked(mocks.send).mock.calls[0]);
    expect(latest?.fields.find(field => field.key === "app.theme")).toEqual({
      key: "app.theme",
      value: "dark",
      rev: 6,
      origin: MAX,
    });
  });

  it("pauses state sync while a new pairing copy is in progress, then resumes", async () => {
    mocks.link = makeLink(["peer-1"], false);
    const view = render(<DeviceStateSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(mocks.sendTo).not.toHaveBeenCalled();
    expect(mocks.subscribe).not.toHaveBeenCalled();

    mocks.link = makeLink(["peer-1"], true);
    view.rerender(<DeviceStateSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(mocks.sendTo).toHaveBeenCalledWith("peer-1", expect.objectContaining({ t: "state" }));
    expect(mocks.subscribe).toHaveBeenCalled();
  });

  it("ignores invalid values and older revisions", async () => {
    mocks.link = makeLink(["peer-1"]);
    render(<DeviceStateSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    vi.mocked(mocks.send).mockClear();
    vi.mocked(mocks.updateConfig).mockClear();

    const remote = buildDeviceStateSnapshot({
      "app.theme": "purple",
      "prefs.volume": 0.4,
    }, {
      "app.theme": { rev: 99, origin: "z".repeat(32) },
      "prefs.volume": { rev: 0, origin: "b".repeat(32) },
    }, "b".repeat(32), []);
    await act(async () => {
      emitRemote(encodeDeviceStateSnapshot(remote));
    });
    expect(mocks.updateConfig).not.toHaveBeenCalled();
    expect(mocks.applyPrefs).not.toHaveBeenCalled();
  });

  it("applies a remote history merge and resolves revisions by origin tie-break", async () => {
    mocks.link = makeLink(["peer-1"]);
    render(<DeviceStateSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });

    const remote = buildDeviceStateSnapshot({
      "app.colorTheme": null,
    }, {
      "app.colorTheme": { rev: 1, origin: "b".repeat(32) },
    }, "b".repeat(32), [{ id: "remote-track", url: "https://example.com/remote.mp3" }]);
    await act(async () => {
      emitRemote(encodeDeviceStateSnapshot(remote));
    });
    expect(mocks.mergeHistory).toHaveBeenCalledWith([{ id: "remote-track", url: "https://example.com/remote.mp3" }]);
    expect(mocks.updateConfig).toHaveBeenCalledWith(expect.any(Function));
  });
});
