import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceLinkContextValue, DeviceLinkMessageHandler } from "@/contexts/deviceLinkContext";
import type { DeviceChannelMessage } from "@/lib/deviceRtc";
import type { PlayerState } from "@/contexts/PlayerContext";
import type { Track } from "@/lib/music";

const mocks = vi.hoisted(() => ({
  link: null as unknown as DeviceLinkContextValue,
  player: null as unknown as PlayerState,
  deviceId: "0".repeat(32),
}));

vi.mock("@/contexts/deviceLinkContext", () => ({
  useDeviceLinkContext: () => mocks.link,
}));
vi.mock("@/hooks/usePlayer", () => ({
  usePlayer: () => mocks.player,
}));
/** Lets a test make one message's decode finish late, to check that messages are applied in order. */
const slowDecode = vi.hoisted(() => ({ gates: [] as Array<Promise<void>> }));
vi.mock("@/lib/deviceLive", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/deviceLive")>();
  return {
    ...actual,
    decodeLiveState: async (text: string) => {
      const gate = slowDecode.gates.shift();
      if (gate) await gate;
      return actual.decodeLiveState(text);
    },
  };
});
vi.mock("@/lib/deviceSync", async importOriginal => ({
  ...(await importOriginal<typeof import("@/lib/deviceSync")>()),
  readDeviceId: () => mocks.deviceId,
}));

import { LIVE_SYNC_RECONNECT_MS, LiveDeviceSync } from "@/hooks/useLiveDeviceSync";

function track(n: number): Track {
  return {
    id: `id-${n}`,
    url: `https://example.com/${n}.mp3`,
    title: `Track ${n}`,
    pubkey: "a".repeat(64),
    kind: "music",
    topics: [],
    createdAt: 1_700_000_000,
  };
}

function makeLink(overrides: Partial<DeviceLinkContextValue> = {}) {
  const handlers = new Set<DeviceLinkMessageHandler>();
  let selectHandler: ((deviceId: string) => void) | null = null;
  const link = {
    owner: "a".repeat(64),
    canLink: true,
    liveSync: true,
    setLiveSync: vi.fn(),
    subscribe: (handler: DeviceLinkMessageHandler) => {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    status: "idle" as const,
    peers: [] as string[],
    peerNames: {} as Record<string, string>,
    busy: false,
    connect: vi.fn(async () => true),
    cancel: vi.fn(),
    send: vi.fn(async () => 1),
    sendTo: vi.fn(async () => true),
    activeDeviceId: mocks.deviceId,
    setActiveDeviceId: vi.fn(),
    autoplayBlocked: false,
    setAutoplayBlocked: vi.fn(),
    selectDevice: vi.fn((deviceId: string) => { selectHandler?.(deviceId); }),
    registerSelectDevice: vi.fn((handler: (deviceId: string) => void) => {
      selectHandler = handler;
      return () => {
        if (selectHandler === handler) selectHandler = null;
      };
    }),
    ...overrides,
  } as unknown as DeviceLinkContextValue;
  const emit = (from: string, msg: DeviceChannelMessage) => {
    for (const handler of [...handlers]) handler(from, msg);
  };
  return { link, emit };
}

function makePlayer(overrides: Partial<PlayerState> = {}) {
  return {
    queue: [track(1), track(2)],
    index: 0,
    progress: 0,
    isPlaying: false,
    shuffle: false,
    repeat: "off" as const,
    getPlaybackElement: () => null,
    applyLiveState: vi.fn(() => true),
    ...overrides,
  } as unknown as PlayerState;
}

const APPLY_SETTLE_MS_FOR_TEST = 10_000;
const liveBody = (body: string) => JSON.parse(body) as Record<string, unknown>;

beforeEach(() => {
  vi.useFakeTimers();
  mocks.deviceId = "0".repeat(32);
  try { window.localStorage.clear(); } catch { /* storage unavailable */ }
});

afterEach(() => {
  vi.useRealTimers();
});

describe("LiveDeviceSync", () => {
  it("keeps trying to open the link while live sync is on", async () => {
    const { link } = makeLink();
    mocks.link = link;
    mocks.player = makePlayer();
    render(<LiveDeviceSync />);
    expect(link.connect).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIVE_SYNC_RECONNECT_MS);
    });
    expect(link.connect).toHaveBeenCalledTimes(2);
  });

  it("does nothing while live sync is off", async () => {
    const { link } = makeLink({ liveSync: false });
    mocks.link = link;
    mocks.player = makePlayer();
    render(<LiveDeviceSync />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIVE_SYNC_RECONNECT_MS * 2);
    });
    expect(link.connect).not.toHaveBeenCalled();
  });

  it("applies a received state, advancing the position by the time it took to arrive", async () => {
    const { link, emit } = makeLink();
    mocks.link = link;
    mocks.player = makePlayer();
    render(<LiveDeviceSync />);
    const remote = { v: 1, queue: [track(1)], index: 0, position: 10, playing: true, shuffle: true, repeat: "all", updatedAt: 1 };
    emit("peer-b", { t: "live", body: JSON.stringify(remote) });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5);
    });
    expect(mocks.player.applyLiveState).toHaveBeenCalledTimes(1);
    const applied = vi.mocked(mocks.player.applyLiveState).mock.calls[0][0];
    expect(applied.position).toBeGreaterThanOrEqual(10);
    expect(applied.position).toBeLessThan(10.1);
    expect(applied).toMatchObject({ queue: [track(1)], index: 0, playing: true, shuffle: true, repeat: "all" });
  });

  it("ignores a received state that is malformed or not for live sync", async () => {
    const { link, emit } = makeLink();
    mocks.link = link;
    mocks.player = makePlayer();
    render(<LiveDeviceSync />);
    emit("peer-b", { t: "live", body: "not json" });
    emit("peer-b", { t: "live", body: JSON.stringify({ v: 1 }) });
    emit("peer-b", { t: "snapshot", body: JSON.stringify({ v: 1 }) });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(mocks.player.applyLiveState).not.toHaveBeenCalled();
  });

  it("answers live-ask with this browser's state", async () => {
    const { link, emit } = makeLink({ peers: ["peer-b"] });
    mocks.link = link;
    mocks.player = makePlayer({ progress: 12.5, isPlaying: true });
    render(<LiveDeviceSync />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    vi.mocked(link.sendTo).mockClear();
    emit("peer-b", { t: "live-ask" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(link.sendTo).toHaveBeenCalledWith("peer-b", expect.objectContaining({ t: "live", body: expect.any(String) }));
    const body = liveBody((vi.mocked(link.sendTo).mock.calls[0][1] as { body: string }).body);
    expect(body).toMatchObject({ v: 1, index: 0, playing: true, shuffle: false, repeat: "off" });
    expect(body.position).toBeCloseTo(12.5, 2);
  });

  it("on peer join, the smaller device ID sends its state and the larger asks for it", async () => {
    const first = makeLink({ peers: ["peer-b"] });
    mocks.link = first.link;
    mocks.player = makePlayer({ progress: 3 });
    const view = render(<LiveDeviceSync />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(first.link.sendTo).toHaveBeenCalledWith("peer-b", expect.objectContaining({ t: "live", body: expect.any(String) }));

    view.unmount();
    mocks.deviceId = "f".repeat(32);
    const second = makeLink({ peers: ["a".repeat(32)] });
    mocks.link = second.link;
    render(<LiveDeviceSync />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(second.link.sendTo).toHaveBeenCalledWith("a".repeat(32), { t: "live-ask" });
    expect(second.link.sendTo).not.toHaveBeenCalledWith("a".repeat(32), expect.objectContaining({ t: "live" }));
  });

  it("sends a live state when the queue or play state changes, once per burst", async () => {
    const { link } = makeLink({ peers: ["peer-b"], status: "connected" });
    mocks.link = link;
    mocks.player = makePlayer({ progress: 1, isPlaying: false });
    const view = render(<LiveDeviceSync />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    vi.mocked(link.send).mockClear();

    mocks.player = makePlayer({ progress: 1, isPlaying: true });
    view.rerender(<LiveDeviceSync />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(link.send).not.toHaveBeenCalled(); // still inside the debounce window

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(link.send).toHaveBeenCalledTimes(1);
    const sent = vi.mocked(link.send).mock.calls[0][0] as { t: string; body: string };
    expect(sent.t).toBe("live");
    expect(liveBody(sent.body)).toMatchObject({ v: 1, playing: true, index: 0 });
  });

  it("sends when the position jumps, as with a seek, and not while it advances normally", async () => {
    const { link } = makeLink({ peers: ["peer-b"], status: "connected" });
    mocks.link = link;
    mocks.player = makePlayer({ progress: 10, isPlaying: true });
    const view = render(<LiveDeviceSync />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    vi.mocked(link.send).mockClear();

    // Normal playback: progress follows the clock. No send.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    mocks.player = makePlayer({ progress: 11, isPlaying: true });
    view.rerender(<LiveDeviceSync />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(link.send).not.toHaveBeenCalled();

    // A seek: progress jumps far ahead of the clock. Sent.
    mocks.player = makePlayer({ progress: 60, isPlaying: true });
    view.rerender(<LiveDeviceSync />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(link.send).toHaveBeenCalledTimes(1);
    const sent = vi.mocked(link.send).mock.calls[0][0] as { body: string };
    expect(liveBody(sent.body).position).toBeCloseTo(60, 2);
  });

  it("does not echo a state it just applied", async () => {
    const { link, emit } = makeLink({ peers: ["peer-b"], status: "connected" });
    mocks.link = link;
    mocks.player = makePlayer();
    const view = render(<LiveDeviceSync />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    vi.mocked(link.send).mockClear();

    const remote = { v: 1, queue: [track(2)], index: 0, position: 5, playing: true, shuffle: false, repeat: "off", updatedAt: 1 };
    emit("peer-b", { t: "live", body: JSON.stringify(remote) });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5);
    });
    const applied = vi.mocked(mocks.player.applyLiveState).mock.calls[0][0];

    // The player now reflects the applied state, as PlayerProvider would after applying it.
    mocks.player = makePlayer({
      queue: applied.queue as Track[],
      index: applied.index,
      progress: applied.position,
      isPlaying: applied.playing,
      shuffle: applied.shuffle,
      repeat: applied.repeat,
    });
    view.rerender(<LiveDeviceSync />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(link.send).not.toHaveBeenCalled();
  });
  it("blocked autoplay: local isPlaying stays false after applying playing=true, and nothing is sent back", async () => {
    const { link, emit } = makeLink({ peers: ["peer-b"], status: "connected" });
    mocks.link = link;
    mocks.player = makePlayer();
    const view = render(<LiveDeviceSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    vi.mocked(link.send).mockClear();

    emit("peer-b", { t: "live", body: JSON.stringify({ v: 1, queue: [track(1)], index: 0, position: 0, playing: true, shuffle: false, repeat: "off", updatedAt: 1 }) });
    await act(async () => { await vi.advanceTimersByTimeAsync(5); });
    // The browser refused to start: the player still reports paused.
    mocks.player = makePlayer({ queue: [track(1)], index: 0, isPlaying: false });
    view.rerender(<LiveDeviceSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(APPLY_SETTLE_MS_FOR_TEST + 2_000); });
    expect(link.send).not.toHaveBeenCalled();
  });

  it("slow local load (over 1.2 s): no intermediate paused state is sent back", async () => {
    const { link, emit } = makeLink({ peers: ["peer-b"], status: "connected" });
    mocks.link = link;
    mocks.player = makePlayer();
    const view = render(<LiveDeviceSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    vi.mocked(link.send).mockClear();

    emit("peer-b", { t: "live", body: JSON.stringify({ v: 1, queue: [track(2)], index: 0, position: 5, playing: true, shuffle: false, repeat: "off", updatedAt: 1 }) });
    await act(async () => { await vi.advanceTimersByTimeAsync(5); });
    // Still loading after 1.5 s: the queue and index already changed, playback has not started.
    mocks.player = makePlayer({ queue: [track(2)], index: 0, progress: 0, isPlaying: false });
    view.rerender(<LiveDeviceSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(link.send).not.toHaveBeenCalled();

    // Playback starts: the state now matches the remote one, so still nothing is sent.
    mocks.player = makePlayer({ queue: [track(2)], index: 0, progress: 5, isPlaying: true });
    view.rerender(<LiveDeviceSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(link.send).not.toHaveBeenCalled();
  });

  it("video active / ignored apply: the remote state is not later echoed back as local state", async () => {
    const { link, emit } = makeLink({ peers: ["peer-b"], status: "connected" });
    mocks.link = link;
    mocks.player = makePlayer();
    const view = render(<LiveDeviceSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    vi.mocked(link.send).mockClear();

    emit("peer-b", { t: "live", body: JSON.stringify({ v: 1, queue: [track(2)], index: 1, position: 0, playing: true, shuffle: false, repeat: "off", updatedAt: 1 }) });
    await act(async () => { await vi.advanceTimersByTimeAsync(5); });
    // applyLiveState returns false (ignored), so the local player stays on track 1, paused.
    vi.mocked(mocks.player.applyLiveState).mockReturnValue(false);
    mocks.player = makePlayer({ queue: [track(1), track(2)], index: 0, isPlaying: false });
    view.rerender(<LiveDeviceSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(APPLY_SETTLE_MS_FOR_TEST + 5_000); });
    expect(link.send).not.toHaveBeenCalled();

    // A real local change after the window is sent.
    mocks.player = makePlayer({ queue: [track(1), track(2)], index: 0, isPlaying: true });
    view.rerender(<LiveDeviceSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(link.send).toHaveBeenCalledTimes(1);
  });

  it("after a blocked-autoplay apply, a local skip inside the settle window IS sent", async () => {
    const { link, emit } = makeLink({ peers: ["peer-b"], status: "connected" });
    mocks.link = link;
    mocks.player = makePlayer();
    const view = render(<LiveDeviceSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    vi.mocked(link.send).mockClear();

    emit("peer-b", { t: "live", body: JSON.stringify({ v: 1, queue: [track(1), track(2)], index: 0, position: 0, playing: true, shuffle: false, repeat: "off", updatedAt: 1 }) });
    await act(async () => { await vi.advanceTimersByTimeAsync(5); });
    // Autoplay blocked: still paused locally, same queue.
    mocks.player = makePlayer({ queue: [track(1), track(2)], index: 0, isPlaying: false });
    view.rerender(<LiveDeviceSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(link.send).not.toHaveBeenCalled();

    // The user skips to track 2 inside the 10 s window: a real action, so it is sent.
    mocks.player = makePlayer({ queue: [track(1), track(2)], index: 1, isPlaying: false });
    view.rerender(<LiveDeviceSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(link.send).toHaveBeenCalledTimes(1);
    expect(liveBody((vi.mocked(link.send).mock.calls[0][0] as { body: string }).body)).toMatchObject({ index: 1 });
  });

  it("a local queue edit or shuffle/repeat change inside the settle window IS sent", async () => {
    const { link, emit } = makeLink({ peers: ["peer-b"], status: "connected" });
    mocks.link = link;
    mocks.player = makePlayer();
    const view = render(<LiveDeviceSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    vi.mocked(link.send).mockClear();

    emit("peer-b", { t: "live", body: JSON.stringify({ v: 1, queue: [track(1), track(2)], index: 0, position: 0, playing: true, shuffle: false, repeat: "off", updatedAt: 1 }) });
    await act(async () => { await vi.advanceTimersByTimeAsync(5); });
    mocks.player = makePlayer({ queue: [track(1), track(2)], index: 0, isPlaying: false });
    view.rerender(<LiveDeviceSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(link.send).not.toHaveBeenCalled();

    // Queue edit: a track is added locally.
    mocks.player = makePlayer({ queue: [track(1), track(2), track(3)], index: 0, isPlaying: false });
    view.rerender(<LiveDeviceSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(link.send).toHaveBeenCalledTimes(1);
    expect(liveBody((vi.mocked(link.send).mock.calls[0][0] as { body: string }).body)).toMatchObject({ queue: expect.any(Array) });
    vi.mocked(link.send).mockClear();

    // Shuffle changed locally.
    mocks.player = makePlayer({ queue: [track(1), track(2), track(3)], index: 0, isPlaying: false, shuffle: true });
    view.rerender(<LiveDeviceSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(link.send).toHaveBeenCalledTimes(1);
    vi.mocked(link.send).mockClear();

    // Repeat changed locally.
    mocks.player = makePlayer({ queue: [track(1), track(2), track(3)], index: 0, isPlaying: false, shuffle: true, repeat: "all" });
    view.rerender(<LiveDeviceSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(link.send).toHaveBeenCalledTimes(1);
  });

  it("play/position settling with the same queue, index, shuffle and repeat is still not sent back", async () => {
    const { link, emit } = makeLink({ peers: ["peer-b"], status: "connected" });
    mocks.link = link;
    mocks.player = makePlayer();
    const view = render(<LiveDeviceSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    vi.mocked(link.send).mockClear();

    emit("peer-b", { t: "live", body: JSON.stringify({ v: 1, queue: [track(1), track(2)], index: 1, position: 30, playing: true, shuffle: true, repeat: "all", updatedAt: 1 }) });
    await act(async () => { await vi.advanceTimersByTimeAsync(5); });
    // Still loading: the same track, paused, at a different position.
    mocks.player = makePlayer({ queue: [track(1), track(2)], index: 1, isPlaying: false, progress: 0, shuffle: true, repeat: "all" });
    view.rerender(<LiveDeviceSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    mocks.player = makePlayer({ queue: [track(1), track(2)], index: 1, isPlaying: true, progress: 30, shuffle: true, repeat: "all" });
    view.rerender(<LiveDeviceSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(link.send).not.toHaveBeenCalled();
  });

  it("applyLiveState returning false (video active) does not mark the state applied and does not swallow a local change", async () => {
    const { link, emit } = makeLink({ peers: ["peer-b"], status: "connected" });
    mocks.link = link;
    mocks.player = makePlayer({
      applyLiveState: vi.fn(() => false),
    } as Partial<PlayerState>);
    const view = render(<LiveDeviceSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    vi.mocked(link.send).mockClear();

    emit("peer-b", { t: "live", body: JSON.stringify({ v: 1, queue: [track(2)], index: 0, position: 0, playing: true, shuffle: false, repeat: "off", updatedAt: 1 }) });
    await act(async () => { await vi.advanceTimersByTimeAsync(5); });
    expect(mocks.player.applyLiveState).toHaveBeenCalledTimes(1);

    // The apply was ignored, so the local user's change (a play) is sent as normal.
    mocks.player = makePlayer({
      queue: [track(1), track(2)],
      index: 0,
      isPlaying: true,
      applyLiveState: vi.fn(() => false),
    } as Partial<PlayerState>);
    view.rerender(<LiveDeviceSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(link.send).toHaveBeenCalledTimes(1);
  });


  it("a slow decoded message followed by a fast one ends with the later message applied last", async () => {
    const { link, emit } = makeLink({ peers: ["peer-b"], status: "connected" });
    mocks.link = link;
    mocks.player = makePlayer();
    render(<LiveDeviceSync />);
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });

    const state = (index: number) => JSON.stringify({ v: 1, queue: [track(1), track(2)], index, position: 0, playing: true, shuffle: false, repeat: "off", updatedAt: 1 });
    // The first message's decode is held until released; the second decodes at once.
    let release!: () => void;
    slowDecode.gates.push(new Promise<void>(resolve => { release = resolve; }));
    emit("peer-b", { t: "live", body: state(1) }); // older, slow
    emit("peer-b", { t: "live", body: state(0) }); // newer, fast
    await act(async () => { await vi.advanceTimersByTimeAsync(20); });
    release();
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });

    const calls = vi.mocked(mocks.player.applyLiveState).mock.calls;
    // The older message is superseded by the newer one, so only the newer one is applied, and last.
    expect(calls.length).toBeGreaterThan(0);
    expect(calls[calls.length - 1][0].index).toBe(0);
  });

  it("does not resend when only the progress changes", async () => {
    const { link } = makeLink({ peers: ["peer-b"], status: "connected" });
    mocks.link = link;
    mocks.player = makePlayer({ progress: 1, isPlaying: false });
    const view = render(<LiveDeviceSync />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    vi.mocked(link.send).mockClear();
    mocks.player = makePlayer({ progress: 1.1, isPlaying: false });
    view.rerender(<LiveDeviceSync />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(link.send).not.toHaveBeenCalled();
  });

  describe("active device handoff", () => {
    const remoteState = (overrides: Record<string, unknown> = {}) => JSON.stringify({
      v: 1,
      queue: [track(1)],
      index: 0,
      position: 10,
      playing: true,
      shuffle: false,
      repeat: "off",
      updatedAt: 1,
      active: "peer-b",
      ...overrides,
    });

    it("a follower applies remote state paused and never plays audio", async () => {
      const { link, emit } = makeLink({ peers: ["peer-b"], status: "connected", activeDeviceId: "peer-b" });
      mocks.link = link;
      mocks.player = makePlayer({ isPlaying: false });
      const view = render(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      vi.mocked(link.send).mockClear();
      vi.mocked(link.sendTo).mockClear();

      emit("peer-b", { t: "live", body: remoteState() });
      await act(async () => { await vi.advanceTimersByTimeAsync(5); });
      expect(mocks.player.applyLiveState).toHaveBeenCalledWith(expect.objectContaining({ playing: false }));
      const applied = vi.mocked(mocks.player.applyLiveState).mock.calls[0][0];

      mocks.player = makePlayer({
        queue: applied.queue as Track[],
        index: applied.index,
        progress: applied.position,
        isPlaying: false,
      });
      view.rerender(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(link.send).not.toHaveBeenCalled();
      expect(link.sendTo).not.toHaveBeenCalled();
      expect(vi.mocked(mocks.player.applyLiveState).mock.calls.every(([state]) => state.playing === false)).toBe(true);
    });

    it("a follower sends nothing on signature change, seek or heartbeat", async () => {
      const { link, emit } = makeLink({ peers: ["peer-b"], status: "connected", activeDeviceId: "peer-b" });
      mocks.link = link;
      mocks.player = makePlayer({ isPlaying: false });
      const view = render(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      vi.mocked(link.send).mockClear();
      vi.mocked(link.sendTo).mockClear();

      // Remote state playing true; the follower applies it paused, so its local signature differs
      // from the remote key. Nothing may be sent back for that.
      emit("peer-b", { t: "live", body: remoteState({ position: 10 }) });
      await act(async () => { await vi.advanceTimersByTimeAsync(5); });
      let applied = vi.mocked(mocks.player.applyLiveState).mock.calls.at(-1)![0];
      mocks.player = makePlayer({ queue: applied.queue as Track[], index: applied.index, progress: applied.position, isPlaying: false });
      view.rerender(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(40_000); });
      expect(link.send).not.toHaveBeenCalled();

      // A remote seek also applies paused and is not sent back.
      emit("peer-b", { t: "live", body: remoteState({ position: 75 }) });
      await act(async () => { await vi.advanceTimersByTimeAsync(5); });
      applied = vi.mocked(mocks.player.applyLiveState).mock.calls.at(-1)![0];
      mocks.player = makePlayer({ queue: applied.queue as Track[], index: applied.index, progress: applied.position, isPlaying: false });
      view.rerender(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(link.send).not.toHaveBeenCalled();
      expect(link.sendTo).not.toHaveBeenCalled();
    });

    it("a claim for this device makes it active and plays at the predicted position", async () => {
      const { link, emit } = makeLink({ peers: ["peer-b"], status: "connected", activeDeviceId: "peer-b" });
      mocks.link = link;
      mocks.player = makePlayer({ isPlaying: false });
      const view = render(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });

      emit("peer-b", { t: "live", body: remoteState({ position: 10 }) });
      await act(async () => { await vi.advanceTimersByTimeAsync(5); });
      const applied = vi.mocked(mocks.player.applyLiveState).mock.calls.at(-1)![0];
      mocks.player = makePlayer({ queue: applied.queue as Track[], index: 0, progress: applied.position, isPlaying: false });
      view.rerender(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      vi.mocked(link.send).mockClear();
      vi.mocked(link.sendTo).mockClear();
      vi.mocked(mocks.player.applyLiveState).mockClear();

      emit("peer-b", { t: "claim", active: mocks.deviceId });
      await act(async () => { await vi.advanceTimersByTimeAsync(5); });
      expect(link.setActiveDeviceId).toHaveBeenCalledWith(mocks.deviceId);
      const takeover = vi.mocked(mocks.player.applyLiveState).mock.calls.at(-1)?.[0];
      expect(takeover).toMatchObject({ playing: true, index: 0 });
      expect(takeover?.position).toBeGreaterThanOrEqual(11);

      // Playback starts: the device reports itself active so the others follow.
      mocks.player = makePlayer({ queue: applied.queue as Track[], index: 0, progress: takeover?.position ?? 0, isPlaying: true });
      view.rerender(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(link.send).toHaveBeenCalled();
      const sent = vi.mocked(link.send).mock.calls.at(-1)![0] as { t: string; body: string };
      expect(sent.t).toBe("live");
      expect(liveBody(sent.body)).toMatchObject({ active: mocks.deviceId, playing: true });
    });

    it("a claim for another device pauses this one and makes it a follower", async () => {
      const { link, emit } = makeLink({ peers: ["peer-b"], status: "connected" });
      mocks.link = link;
      mocks.player = makePlayer({ isPlaying: true, progress: 5 });
      const view = render(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      vi.mocked(link.send).mockClear();
      vi.mocked(mocks.player.applyLiveState).mockClear();

      emit("peer-b", { t: "claim", active: "peer-b" });
      await act(async () => { await vi.advanceTimersByTimeAsync(5); });
      expect(link.setActiveDeviceId).toHaveBeenCalledWith("peer-b");
      expect(mocks.player.applyLiveState).toHaveBeenCalledWith(expect.objectContaining({ playing: false }));
      expect(link.send).not.toHaveBeenCalled();

      mocks.player = makePlayer({ isPlaying: false, progress: 5 });
      view.rerender(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(link.send).not.toHaveBeenCalled();
    });

    it("pressing play on a follower takes playback back with a claim and resumes", async () => {
      const { link } = makeLink({ peers: ["peer-b"], status: "connected", activeDeviceId: "peer-b" });
      mocks.link = link;
      mocks.player = makePlayer({ isPlaying: false, progress: 10 });
      const view = render(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      vi.mocked(link.send).mockClear();
      vi.mocked(mocks.player.applyLiveState).mockClear();

      mocks.player = makePlayer({ isPlaying: true, progress: 10 });
      view.rerender(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(5); });
      expect(link.send).toHaveBeenCalledWith({ t: "claim", active: mocks.deviceId });
      expect(link.setActiveDeviceId).toHaveBeenCalledWith(mocks.deviceId);
      expect(mocks.player.applyLiveState).toHaveBeenCalledWith(expect.objectContaining({ playing: true }));
    });

    it("a claim to this device with autoplay blocked shows a notice and does not echo the paused state", async () => {
      const { link, emit } = makeLink({ peers: ["peer-b"], status: "connected", activeDeviceId: "peer-b" });
      mocks.link = link;
      mocks.player = makePlayer({ isPlaying: false });
      const view = render(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });

      emit("peer-b", { t: "live", body: remoteState({ position: 10 }) });
      await act(async () => { await vi.advanceTimersByTimeAsync(5); });
      const applied = vi.mocked(mocks.player.applyLiveState).mock.calls.at(-1)![0];
      mocks.player = makePlayer({ queue: applied.queue as Track[], index: 0, progress: applied.position, isPlaying: false });
      view.rerender(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      vi.mocked(link.send).mockClear();
      vi.mocked(link.sendTo).mockClear();
      vi.mocked(mocks.player.applyLiveState).mockClear();

      emit("peer-b", { t: "claim", active: mocks.deviceId });
      await act(async () => { await vi.advanceTimersByTimeAsync(5); });
      expect(mocks.player.applyLiveState).toHaveBeenCalledWith(expect.objectContaining({ playing: true }));

      // The browser rejects audio.play(): the player stays paused and reports the error.
      mocks.player = makePlayer({
        queue: applied.queue as Track[],
        index: 0,
        progress: applied.position,
        isPlaying: false,
        playbackError: "Playback was blocked. Press Play to try again.",
      });
      view.rerender(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      expect(link.setAutoplayBlocked).toHaveBeenCalledWith(true);

      await act(async () => { await vi.advanceTimersByTimeAsync(APPLY_SETTLE_MS_FOR_TEST + 5_000); });
      expect(link.send).not.toHaveBeenCalled();
    });

    it("picking a peer pauses here and carries the current playing state to that peer", async () => {
      const { link } = makeLink({ peers: ["peer-b"], status: "connected" });
      mocks.link = link;
      mocks.player = makePlayer({ isPlaying: true, progress: 12 });
      render(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      vi.mocked(link.send).mockClear();
      vi.mocked(link.sendTo).mockClear();
      vi.mocked(mocks.player.applyLiveState).mockClear();

      await act(async () => {
        link.selectDevice("peer-b");
        await vi.advanceTimersByTimeAsync(5);
      });
      expect(link.setActiveDeviceId).toHaveBeenCalledWith("peer-b");
      expect(mocks.player.applyLiveState).toHaveBeenCalledWith(expect.objectContaining({ playing: false }));
      expect(link.sendTo).toHaveBeenCalledWith("peer-b", expect.objectContaining({ t: "live" }));
      const handoff = vi.mocked(link.sendTo).mock.calls.at(-1)?.[1] as { t: string; body: string };
      expect(liveBody(handoff.body)).toMatchObject({
        v: 1,
        active: "peer-b",
        playing: true,
        index: 0,
        position: 12,
        queue: [expect.objectContaining({ id: "id-1" }), expect.objectContaining({ id: "id-2" })],
      });
      expect(link.send).toHaveBeenCalledWith({ t: "claim", active: "peer-b", playing: true });
    });

    it("picking a peer while stopped carries playing false so the other device stays stopped", async () => {
      const { link } = makeLink({ peers: ["peer-b"], status: "connected" });
      mocks.link = link;
      mocks.player = makePlayer({ isPlaying: false, progress: 25 });
      render(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      vi.mocked(link.send).mockClear();
      vi.mocked(link.sendTo).mockClear();
      vi.mocked(mocks.player.applyLiveState).mockClear();

      await act(async () => {
        link.selectDevice("peer-b");
        await vi.advanceTimersByTimeAsync(5);
      });
      expect(link.sendTo).toHaveBeenCalledWith("peer-b", expect.objectContaining({ t: "live" }));
      const handoff = vi.mocked(link.sendTo).mock.calls.at(-1)?.[1] as { t: string; body: string };
      expect(liveBody(handoff.body)).toMatchObject({
        active: "peer-b",
        playing: false,
        position: 25,
      });
      expect(link.send).toHaveBeenCalledWith({ t: "claim", active: "peer-b", playing: false });
    });

    it("applies a handoff state that arrives just before its claim before auto-playing", async () => {
      const { link, emit } = makeLink({ peers: ["peer-b"], status: "connected", activeDeviceId: "peer-b" });
      mocks.link = link;
      mocks.player = makePlayer({ isPlaying: false });
      render(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      vi.mocked(link.send).mockClear();
      vi.mocked(link.sendTo).mockClear();
      vi.mocked(mocks.player.applyLiveState).mockClear();

      emit("peer-b", { t: "live", body: remoteState({ position: 10 }) });
      emit("peer-b", { t: "claim", active: mocks.deviceId, playing: true });
      await act(async () => { await vi.advanceTimersByTimeAsync(5); });
      const calls = vi.mocked(mocks.player.applyLiveState).mock.calls;
      expect(calls.length).toBeGreaterThanOrEqual(2);
      expect(calls[0][0]).toMatchObject({ playing: false });
      expect(calls.at(-1)![0]).toMatchObject({ playing: true, index: 0 });
      expect(calls.at(-1)![0].position).toBeGreaterThanOrEqual(10);
      expect(link.setActiveDeviceId).toHaveBeenCalledWith(mocks.deviceId);
    });

    it("a claim with playing true resumes even if its last state was stopped", async () => {
      const { link, emit } = makeLink({ peers: ["peer-b"], status: "connected", activeDeviceId: "peer-b" });
      mocks.link = link;
      mocks.player = makePlayer({ isPlaying: false });
      const view = render(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });

      emit("peer-b", { t: "live", body: remoteState({ position: 10, playing: false }) });
      await act(async () => { await vi.advanceTimersByTimeAsync(5); });
      const applied = vi.mocked(mocks.player.applyLiveState).mock.calls.at(-1)![0];
      mocks.player = makePlayer({ queue: applied.queue as Track[], index: 0, progress: applied.position, isPlaying: false });
      view.rerender(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      vi.mocked(mocks.player.applyLiveState).mockClear();

      emit("peer-b", { t: "claim", active: mocks.deviceId, playing: true });
      await act(async () => { await vi.advanceTimersByTimeAsync(5); });
      expect(mocks.player.applyLiveState).toHaveBeenCalledWith(expect.objectContaining({ playing: true }));
    });

    it("a claim with playing false keeps this device stopped even if its last state was playing", async () => {
      const { link, emit } = makeLink({ peers: ["peer-b"], status: "connected", activeDeviceId: "peer-b" });
      mocks.link = link;
      mocks.player = makePlayer({ isPlaying: false });
      const view = render(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });

      emit("peer-b", { t: "live", body: remoteState({ position: 10, playing: true }) });
      await act(async () => { await vi.advanceTimersByTimeAsync(5); });
      const applied = vi.mocked(mocks.player.applyLiveState).mock.calls.at(-1)![0];
      mocks.player = makePlayer({ queue: applied.queue as Track[], index: 0, progress: applied.position, isPlaying: false });
      view.rerender(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      vi.mocked(link.send).mockClear();
      vi.mocked(link.sendTo).mockClear();
      vi.mocked(mocks.player.applyLiveState).mockClear();

      emit("peer-b", { t: "claim", active: mocks.deviceId, playing: false });
      await act(async () => { await vi.advanceTimersByTimeAsync(5); });
      expect(link.setActiveDeviceId).toHaveBeenCalledWith(mocks.deviceId);
      expect(mocks.player.applyLiveState).toHaveBeenCalledWith(expect.objectContaining({ playing: false }));
      expect(link.setAutoplayBlocked).not.toHaveBeenCalledWith(true);
    });

    it("when the active peer disconnects, this device becomes active but stays paused", async () => {
      const { link } = makeLink({ peers: ["peer-b"], status: "connected", activeDeviceId: "peer-b" });
      mocks.link = link;
      mocks.player = makePlayer({ isPlaying: false, progress: 10 });
      const view = render(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      vi.mocked(link.send).mockClear();
      vi.mocked(link.sendTo).mockClear();
      vi.mocked(mocks.player.applyLiveState).mockClear();

      link.peers = [];
      view.rerender(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      expect(link.setActiveDeviceId).toHaveBeenCalledWith(mocks.deviceId);
      expect(mocks.player.applyLiveState).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(link.send).not.toHaveBeenCalled();
    });

    it("a fresh browser with no stored active adopts the sender's active device and stays paused", async () => {
      const { link, emit } = makeLink({ peers: ["peer-b"], status: "connected" });
      mocks.link = link;
      mocks.player = makePlayer({ isPlaying: false });
      render(<LiveDeviceSync />);
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      vi.mocked(mocks.player.applyLiveState).mockClear();

      emit("peer-b", { t: "live", body: remoteState() });
      await act(async () => { await vi.advanceTimersByTimeAsync(5); });
      expect(link.setActiveDeviceId).toHaveBeenCalledWith("peer-b");
      expect(mocks.player.applyLiveState).toHaveBeenCalledWith(expect.objectContaining({ playing: false }));
    });
  });
});
