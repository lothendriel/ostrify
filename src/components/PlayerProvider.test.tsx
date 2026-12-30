import type { ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlayerProvider } from "@/components/PlayerProvider";
import { usePlayer } from "@/hooks/usePlayer";
import type { Track } from "@/lib/music";

vi.mock("@nostrify/react", () => ({ useNostr: () => ({ nostr: {} }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: null }) }));
vi.mock("@/hooks/useTracks", () => ({ useTracks: () => ({ data: undefined, refetch: vi.fn() }) }));
vi.mock("@/hooks/useWavlake", () => ({ useWavlakeCatalog: () => ({ refetch: vi.fn() }) }));
vi.mock("@/hooks/useFollowedArtists", () => ({ useFollowedArtists: () => ({ refetch: vi.fn() }) }));
vi.mock("@/hooks/usePodcasts", () => ({
  usePodcastIndexMusic: () => ({ refetch: vi.fn() }),
  fetchMusicFeedTracks: vi.fn(),
}));

const hls = vi.hoisted(() => ({ loadSource: vi.fn(), attachMedia: vi.fn(), destroy: vi.fn(), on: vi.fn(), supported: true }));
vi.mock("hls.js", () => ({
  default: class MockHls {
    static isSupported = () => hls.supported;
    static Events = { MEDIA_ATTACHED: "mediaAttached", ERROR: "error" };
    loadSource = hls.loadSource;
    attachMedia = hls.attachMedia;
    destroy = hls.destroy;
    on = hls.on;
  },
}));

class FakeAudio {
  src = "";
  currentTime = 0;
  duration = 180;
  paused = true;
  volume = 1;
  muted = false;
  playbackRate = 1;
  readyState = 0;
  error: MediaError | null = null;
  play = vi.fn(async () => {
    this.paused = false;
  });
  pause = vi.fn(() => {
    this.paused = true;
  });
  load = vi.fn();
  removeAttribute = vi.fn((name: string) => {
    if (name === "src") this.src = "";
  });
  addEventListener = vi.fn();
  removeEventListener = vi.fn();
  canPlayType = vi.fn(() => "");
}

/** A browser such as the Android WebView: it claims native HLS support, but the native player cannot play the manifest. */
class NativeHlsFailingAudio extends FakeAudio {
  canPlayType = vi.fn(() => "maybe");
  play = vi.fn(async () => {
    // Only the native attempt, which loads the manifest as the element's source, fails. hls.js attaches
    // a MediaSource instead and leaves the source empty.
    if (this.src === STREAM.url) {
      this.error = { code: 4 } as MediaError;
      throw new DOMException("NotSupportedError", "NotSupportedError");
    }
    this.paused = false;
  });
}

const TRACK: Track = {
  id: "track-1",
  url: "https://example.com/track.mp3",
  title: "Track",
  pubkey: "a".repeat(64),
  kind: "music",
  topics: [],
  createdAt: 1,
};

const STREAM: Track = {
  id: "b".repeat(64),
  url: "https://api.streamroad.money/show/hls/live.m3u8?vt=token",
  title: "Live stream",
  source: "tunestr",
  mimeType: "video/mp4",
  pubkey: "c".repeat(64),
  kind: "music",
  topics: [],
  createdAt: 1,
};

function wrapper({ children }: { children: ReactNode }) {
  return <PlayerProvider>{children}</PlayerProvider>;
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("Audio", FakeAudio);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("PlayerProvider cueQueue", () => {
  it("applies a same-source cue position and play state without restarting or leaving restore flags", async () => {
    const { result } = renderHook(() => usePlayer(), { wrapper });
    await act(async () => {
      result.current.playQueue([TRACK], 0);
    });
    await act(async () => {
      await Promise.resolve();
    });
    const audio = result.current.getPlaybackElement() as unknown as FakeAudio;
    expect(result.current.current?.id).toBe(TRACK.id);
    expect(audio.src).toBe(TRACK.url);

    await act(async () => {
      result.current.cueQueue([TRACK], 0, 42, false);
    });
    expect(audio.currentTime).toBe(42);
    expect(result.current.progress).toBe(42);
    expect(result.current.isPlaying).toBe(false);
    expect(audio.paused).toBe(true);

    // If the restore flag had been left set, seek() would only store a pending position.
    await act(async () => {
      result.current.seek(25);
    });
    expect(audio.currentTime).toBe(25);

    audio.play.mockClear();
    await act(async () => {
      result.current.cueQueue([TRACK], 0, 63, true);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(audio.currentTime).toBe(63);
    expect(result.current.progress).toBe(63);
    expect(audio.play).toHaveBeenCalledTimes(1);
    expect(audio.paused).toBe(false);
    expect(result.current.isPlaying).toBe(true);
  });
});

describe("PlayerProvider HLS streams", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hls.supported = true;
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("plays a TuneStr live stream's HLS manifest through hls.js instead of as a plain audio source", async () => {
    const { result } = renderHook(() => usePlayer(), { wrapper });
    act(() => result.current.playStation(STREAM));
    await waitFor(() => expect(hls.loadSource).toHaveBeenCalledWith(STREAM.url));
    const audio = result.current.getPlaybackElement() as unknown as FakeAudio;
    expect(hls.attachMedia).toHaveBeenCalledWith(audio);
    // A plain source would hand the .m3u8 manifest to the audio element, which only desktop Chrome can demux.
    expect(audio.src).not.toBe(STREAM.url);
    expect(result.current.current?.id).toBe(STREAM.id);
    expect(result.current.playbackError).toBeUndefined();
  });

  it("retries a stream through hls.js when the browser's native HLS player fails it", async () => {
    vi.stubGlobal("Audio", NativeHlsFailingAudio);
    const { result } = renderHook(() => usePlayer(), { wrapper });
    act(() => result.current.playStation(STREAM));
    const audio = result.current.getPlaybackElement() as unknown as FakeAudio;
    await waitFor(() => expect(hls.loadSource).toHaveBeenCalledWith(STREAM.url));
    expect(hls.attachMedia).toHaveBeenCalledWith(audio);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("native HLS failed"));
    await waitFor(() => expect(result.current.isPlaying).toBe(true));
    expect(result.current.playbackError).toBeUndefined();
  });

  it("keeps native HLS for browsers that play it", async () => {
    vi.stubGlobal("Audio", class extends FakeAudio {
      canPlayType = vi.fn(() => "maybe");
    });
    const { result } = renderHook(() => usePlayer(), { wrapper });
    act(() => result.current.playStation(STREAM));
    const audio = result.current.getPlaybackElement() as unknown as FakeAudio;
    expect(audio.src).toBe(STREAM.url);
    await act(async () => { await Promise.resolve(); });
    expect(hls.loadSource).not.toHaveBeenCalled();
    expect(result.current.playbackError).toBeUndefined();
  });
});
