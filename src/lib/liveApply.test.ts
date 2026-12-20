import { describe, expect, it } from "vitest";
import type { LivePlaybackState } from "@/lib/deviceLive";
import { planLiveApply, type LiveApplyInput } from "@/lib/liveApply";
import type { Track } from "@/lib/music";

function track(n: number, overrides: Partial<Track> = {}): Track {
  return {
    id: `id-${n}`,
    url: `https://example.com/${n}.mp3`,
    title: `Track ${n}`,
    pubkey: "a".repeat(64),
    kind: "music",
    topics: [],
    createdAt: 1_700_000_000,
    ...overrides,
  };
}

function remote(overrides: Partial<LivePlaybackState> = {}): LivePlaybackState {
  return { queue: [track(1)], index: 0, position: 30, playing: true, shuffle: false, repeat: "off", ...overrides };
}

function input(overrides: Partial<LiveApplyInput> = {}): LiveApplyInput {
  const tracks = [track(1), track(2)];
  return {
    videoActive: false,
    remote: remote(),
    tracks,
    currentTrack: tracks[0],
    currentIndex: 0,
    shuffle: false,
    repeat: "off",
    audio: { paused: true, currentTime: 0, duration: 180 },
    isStream: () => false,
    ...overrides,
  };
}

describe("planLiveApply", () => {
  it("ignores the state while a video is playing", () => {
    expect(planLiveApply(input({ videoActive: true }))).toEqual({ ignored: true });
  });

  it("clears the queue when the remote queue is empty, keeping preference changes", () => {
    const plan = planLiveApply(input({ remote: remote({ queue: [], index: 0, shuffle: true, repeat: "all" }), tracks: [] }));
    expect(plan).toEqual({ ignored: false, shuffle: true, repeat: "all", clear: true });
  });

  it("loads a different track through cueQueue, clamping the index", () => {
    const plan = planLiveApply(input({
      remote: remote({ index: 9, position: 12, playing: false }),
      currentTrack: track(1),
    }));
    expect(plan).toEqual({ ignored: false, cue: { index: 1, position: 12, playing: false } });
  });

  it("keeps loaded audio on the same track and slot, seeking only when the position differs", () => {
    const close = planLiveApply(input({ audio: { paused: false, currentTime: 30.4, duration: 180 }, remote: remote({ playing: true }) }));
    expect(close.seekTo).toBeUndefined();
    expect(close.togglePlay).toBeUndefined();
    expect(close.commit).toEqual({ index: 0 });

    const far = planLiveApply(input({ audio: { paused: false, currentTime: 10, duration: 180 }, remote: remote({ playing: true }) }));
    expect(far.seekTo).toBe(30);
    expect(far.togglePlay).toBeUndefined();
  });

  it("clamps a same-track seek to the track duration", () => {
    const plan = planLiveApply(input({ audio: { paused: true, currentTime: 0, duration: 120 }, remote: remote({ position: 500, playing: true }) }));
    expect(plan.seekTo).toBe(120);
    expect(plan.togglePlay).toBe(true);
  });

  it("toggles play only when the local play state differs from the remote one", () => {
    // Local paused, remote playing: start playing.
    expect(planLiveApply(input({ audio: { paused: true, currentTime: 30, duration: 180 }, remote: remote({ playing: true }) })).togglePlay).toBe(true);
    // Local playing, remote paused: pause.
    expect(planLiveApply(input({ audio: { paused: false, currentTime: 30, duration: 180 }, remote: remote({ playing: false }) })).togglePlay).toBe(true);
    // Both playing: nothing.
    expect(planLiveApply(input({ audio: { paused: false, currentTime: 30, duration: 180 }, remote: remote({ playing: true }) })).togglePlay).toBeUndefined();
  });

  it("never seeks a stream, neither same slot nor another slot", () => {
    const stream = track(1, { source: "radio-browser" });
    const tracks = [stream];
    const sameSlot = planLiveApply(input({
      tracks,
      currentTrack: stream,
      currentIndex: 0,
      remote: remote({ queue: tracks, position: 90, playing: true }),
      audio: { paused: true, currentTime: 0, duration: Infinity },
      isStream: t => t.source === "radio-browser",
    }));
    expect(sameSlot.seekTo).toBeUndefined();
    expect(sameSlot.togglePlay).toBe(true);

    const otherSlot = planLiveApply(input({
      tracks: [track(2), stream],
      currentTrack: stream,
      currentIndex: 0,
      remote: remote({ queue: [track(2), stream], index: 1, position: 90, playing: true }),
      audio: { paused: true, currentTime: 0, duration: Infinity },
      isStream: t => t.source === "radio-browser",
    }));
    expect(otherSlot.commit).toEqual({ index: 1 });
    expect(otherSlot.seekTo).toBeUndefined();
    expect(otherSlot.togglePlay).toBe(true);
  });

  it("keeps the loaded audio when the same track sits in another queue slot", () => {
    const t1 = track(1);
    const t2 = track(2);
    const plan = planLiveApply(input({
      tracks: [t2, t1],
      currentTrack: t1,
      currentIndex: 0,
      remote: remote({ queue: [t2, t1], index: 1, position: 45, playing: false }),
      audio: { paused: false, currentTime: 10, duration: 180 },
    }));
    expect(plan).toEqual({ ignored: false, commit: { index: 1 }, seekTo: 45, togglePlay: true });
    expect(plan.cue).toBeUndefined();
  });

  it("commits the queue without touching audio when there is no audio element", () => {
    const plan = planLiveApply(input({ audio: null, remote: remote({ position: 90 }) }));
    expect(plan).toEqual({ ignored: false, commit: { index: 0 } });
  });

  it("reports shuffle and repeat changes only when they differ", () => {
    const changed = planLiveApply(input({ remote: remote({ shuffle: true, repeat: "one" }) }));
    expect(changed.shuffle).toBe(true);
    expect(changed.repeat).toBe("one");
    const same = planLiveApply(input());
    expect(same.shuffle).toBeUndefined();
    expect(same.repeat).toBeUndefined();
  });
});
