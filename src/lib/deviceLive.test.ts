import { describe, expect, it } from "vitest";
import {
  LIVE_QUEUE_LIMIT,
  decodeLiveState,
  encodeLiveStateForChannel,
  expectedLivePosition,
  liveStateFromPlayer,
  liveStateKey,
  parseLiveState,
  type LiveDeviceState,
} from "@/lib/deviceLive";
import { MAX_CHANNEL_BODY_CHARS } from "@/lib/deviceRtc";
import type { Track } from "@/lib/music";

function track(n: number, title = `Track ${n}`): Track {
  return {
    id: `id-${n}`,
    url: `https://example.com/${n}.mp3`,
    title,
    pubkey: "a".repeat(64),
    kind: "music",
    topics: [],
    createdAt: 1_700_000_000,
  };
}

function state(overrides: Partial<LiveDeviceState> = {}): LiveDeviceState {
  return {
    v: 1,
    queue: [track(1), track(2)],
    index: 0,
    position: 42.5,
    playing: true,
    shuffle: false,
    repeat: "off",
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

describe("parseLiveState", () => {
  it("reads a well-formed state", () => {
    const parsed = parseLiveState(JSON.stringify(state()));
    expect(parsed).toEqual(state());
  });

  it("accepts an empty queue with index 0", () => {
    expect(parseLiveState(JSON.stringify(state({ queue: [], index: 0 })))).not.toBeNull();
  });

  it("rejects bad JSON and wrong shapes", () => {
    expect(parseLiveState("not json")).toBeNull();
    expect(parseLiveState("null")).toBeNull();
    expect(parseLiveState(JSON.stringify({ ...state(), v: 2 }))).toBeNull();
    expect(parseLiveState(JSON.stringify({ ...state(), queue: "nope" }))).toBeNull();
    expect(parseLiveState(JSON.stringify({ ...state(), index: -1 }))).toBeNull();
    expect(parseLiveState(JSON.stringify({ ...state(), index: 1.5 }))).toBeNull();
    expect(parseLiveState(JSON.stringify({ ...state(), position: -1 }))).toBeNull();
    expect(parseLiveState(JSON.stringify({ ...state(), position: "1" }))).toBeNull();
    expect(parseLiveState(JSON.stringify({ ...state(), playing: 1 }))).toBeNull();
    expect(parseLiveState(JSON.stringify({ ...state(), shuffle: "yes" }))).toBeNull();
    expect(parseLiveState(JSON.stringify({ ...state(), repeat: "sometimes" }))).toBeNull();
    expect(parseLiveState(JSON.stringify({ ...state(), updatedAt: "now" }))).toBeNull();
  });

  it("rejects a queue longer than the limit", () => {
    const queue = Array.from({ length: LIVE_QUEUE_LIMIT + 1 }, (_, i) => track(i));
    expect(parseLiveState(JSON.stringify(state({ queue })))).toBeNull();
  });
});

describe("liveStateKey", () => {
  it("ignores the playback position and timestamp", () => {
    const a = liveStateKey(state({ position: 1, updatedAt: 1 }));
    const b = liveStateKey(state({ position: 500, updatedAt: 99 }));
    expect(a).toBe(b);
  });

  it("changes with the queue, index, playing, shuffle and repeat", () => {
    const base = liveStateKey(state());
    expect(liveStateKey(state({ queue: [track(1)] }))).not.toBe(base);
    expect(liveStateKey(state({ queue: [track(2), track(1)] }))).not.toBe(base);
    expect(liveStateKey(state({ queue: [track(1), track(2, "Renamed")] }))).toBe(base);
    expect(liveStateKey(state({ index: 1 }))).not.toBe(base);
    expect(liveStateKey(state({ playing: false }))).not.toBe(base);
    expect(liveStateKey(state({ shuffle: true }))).not.toBe(base);
    expect(liveStateKey(state({ repeat: "all" }))).not.toBe(base);
  });
});

describe("expectedLivePosition", () => {
  it("adds elapsed time only while playing", () => {
    expect(expectedLivePosition(state({ position: 10, playing: true }), 1_000, 4_000)).toBe(13);
    expect(expectedLivePosition(state({ position: 10, playing: false }), 1_000, 4_000)).toBe(10);
  });

  it("never moves backwards for a clock that is behind", () => {
    expect(expectedLivePosition(state({ position: 10, playing: true }), 4_000, 1_000)).toBe(10);
  });
});

describe("liveStateFromPlayer", () => {
  it("prefers the audio element for position and playing", () => {
    const player = {
      queue: [track(1)],
      index: 0,
      progress: 3,
      isPlaying: false,
      shuffle: true,
      repeat: "all" as const,
      getPlaybackElement: () => ({ currentTime: 12.25, paused: false }) as unknown as HTMLAudioElement,
    };
    const live = liveStateFromPlayer(player, 1234);
    expect(live).toMatchObject({ v: 1, index: 0, position: 12.25, playing: true, shuffle: true, repeat: "all", updatedAt: 1234 });
  });

  it("falls back to player state when there is no audio element", () => {
    const player = {
      queue: [],
      index: -1,
      progress: 7,
      isPlaying: true,
      shuffle: false,
      repeat: "off" as const,
      getPlaybackElement: () => null,
    };
    const live = liveStateFromPlayer(player, 1234);
    expect(live).toMatchObject({ index: 0, position: 7, playing: true, queue: [] });
  });
});

describe("encodeLiveStateForChannel and decodeLiveState", () => {
  it("round-trips a small state as plain JSON", async () => {
    const text = await encodeLiveStateForChannel(state());
    expect(text).not.toBeNull();
    expect(text!.startsWith("{")).toBe(true);
    expect(text!.length).toBeLessThanOrEqual(MAX_CHANNEL_BODY_CHARS);
    expect(await decodeLiveState(text!)).toEqual(state());
  });

  it("compresses a large queue to fit the channel", async () => {
    const queue = Array.from({ length: 900 }, (_, i) => track(i, `A reasonably long track title number ${i}`));
    const big = state({ queue });
    expect(JSON.stringify(big).length).toBeGreaterThan(MAX_CHANNEL_BODY_CHARS);
    const text = await encodeLiveStateForChannel(big);
    expect(text).not.toBeNull();
    expect(text!.length).toBeLessThanOrEqual(MAX_CHANNEL_BODY_CHARS);
    expect(text!.length).toBeLessThan(JSON.stringify(big).length);
    expect(await decodeLiveState(text!)).toEqual(big);
  });

  it("returns null when even compressed it cannot fit", async () => {
    const queue = Array.from({ length: LIVE_QUEUE_LIMIT }, (_, i) => ({
      ...track(i, `Title ${i}`),
      lyrics: Array.from({ length: 200 }, () => Math.random().toString(36)).join(" "),
    }));
    expect(await encodeLiveStateForChannel(state({ queue }))).toBeNull();
  });

  it("rejects text that is not a live state", async () => {
    expect(await decodeLiveState("nope")).toBeNull();
    expect(await decodeLiveState(JSON.stringify({ v: 2, z: "gzip", data: "not-base64!!" }))).toBeNull();
  });
});
