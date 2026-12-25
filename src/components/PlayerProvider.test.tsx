import type { ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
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

class FakeAudio {
  src = "";
  currentTime = 0;
  duration = 180;
  paused = true;
  volume = 1;
  muted = false;
  playbackRate = 1;
  readyState = 0;
  error = null;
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

const TRACK: Track = {
  id: "track-1",
  url: "https://example.com/track.mp3",
  title: "Track",
  pubkey: "a".repeat(64),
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
