import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ListeningRoom } from "@/hooks/useListeningRooms";
import type { Track } from "@/lib/music";

const mocks = vi.hoisted(() => {
  const sendLive = vi.fn((..._args: unknown[]) => true);
  return {
    sendLive,
    sendLiveRoomEvent: vi.fn(async (..._args: unknown[]) => 1),
    mesh: {
      roomId: "1".repeat(24),
      liveActive: true,
      active: false,
      peers: new Set<string>(),
      sendLive,
      broadcast: vi.fn(),
      send: vi.fn(),
      onPeer: vi.fn(() => () => {}),
      onLivePeer: vi.fn(() => () => {}),
      onMessage: vi.fn(() => () => {}),
    },
    user: {
      pubkey: "a".repeat(64),
      signer: { nip44: {}, signEvent: vi.fn(async () => ({})) },
    },
    player: {} as Record<string, unknown>,
    remoteSigner: { value: false },
  };
});

vi.mock("@nostrify/react", () => ({ useNostr: () => ({ nostr: {} }) }));
vi.mock("@/hooks/useAppContext", () => ({ useAppContext: () => ({ config: {} }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: mocks.user }) }));
vi.mock("@/hooks/usePlayer", () => ({ usePlayer: () => mocks.player }));
vi.mock("@/contexts/roomMeshState", () => ({ useRoomMeshFor: () => mocks.mesh }));
vi.mock("@/lib/remoteSigner", () => ({ useRemoteSigner: () => mocks.remoteSigner.value, REMOTE_SIGNER_BEAT_MS: 300_000 }));
vi.mock("@/lib/roomSyncStatus", () => ({ updateRoomSync: vi.fn() }));
vi.mock("@/lib/roomLiveChannel", () => ({
  beatWaitMs: () => 0,
  hostWriteRelays: () => [],
  noteSignedBeat: vi.fn(),
  ROOM_QUEUE_KIND: 27391,
  sendLiveRoomEvent: (...args: unknown[]) => mocks.sendLiveRoomEvent(...args),
  subscribeLive: vi.fn(),
}));

import { MEMBER_PLAY_INTENT_MS, expectedPosition, followStatus, useFollowRoomPlayback, usePublishRoomPlayback, type ReceivedRoomPlayback } from "@/hooks/useListeningRoomPlayback";

const HOST = "a".repeat(64);
const ROOM = {
  id: "1".repeat(24),
  host: HOST,
  key: "c".repeat(64),
  closed: false,
  details: { title: "Test room", track: null, queue: [], members: [HOST] },
} as unknown as ListeningRoom;

const TRACK: Track = {
  id: "track-1",
  url: "https://example.com/track.mp3",
  title: "Track",
  pubkey: HOST,
  kind: "music",
  topics: [],
  createdAt: 1,
};
const TRACK_KEY = `${TRACK.id}|${TRACK.url}`;
const ROOM_WITH_TRACK = {
  ...ROOM,
  details: { ...ROOM.details, track: TRACK, queue: [TRACK], members: [HOST] },
} as unknown as ListeningRoom;

function makePlayer() {
  return {
    current: TRACK,
    isPlaying: false,
    progress: 10,
    cueQueue: vi.fn(),
    togglePlay: vi.fn(),
    seek: vi.fn(),
    playQueue: vi.fn(),
  };
}

beforeEach(() => {
  mocks.remoteSigner.value = false;
  mocks.sendLive.mockClear();
  mocks.sendLive.mockReturnValue(true);
  mocks.sendLiveRoomEvent.mockClear();
  mocks.mesh.broadcast.mockClear();
  mocks.mesh.liveActive = true;
  mocks.mesh.active = false;
  mocks.player = {};
});

describe("usePublishRoomPlayback", () => {
  it("publishes playback over the Worker live channel even when presence has not reported a listener", () => {
    const { unmount } = renderHook(() => usePublishRoomPlayback(
      ROOM,
      true,
      { trackKey: "track|https://example.com/a.mp3", playing: false, progress: 42 },
      false,
    ));
    expect(mocks.sendLive).toHaveBeenCalledWith(
      { t: "playback", payload: expect.objectContaining({ active: true, trackKey: "track|https://example.com/a.mp3", playing: false, position: 42 }) },
      "playback",
    );
    expect(mocks.sendLiveRoomEvent).not.toHaveBeenCalled();
    unmount();
  });

  it("resends over an active mesh when a peer connects while the Worker socket is down", () => {
    mocks.mesh.liveActive = false;
    mocks.mesh.active = false;
    mocks.sendLive.mockReturnValue(false);
    const { rerender } = renderHook(
      ({ listening }) => usePublishRoomPlayback(ROOM, true, { trackKey: TRACK_KEY, playing: false, progress: 42 }, listening),
      { initialProps: { listening: false } },
    );
    expect(mocks.sendLive).not.toHaveBeenCalled();

    mocks.mesh.active = true;
    rerender({ listening: false });
    expect(mocks.mesh.broadcast).toHaveBeenCalledWith({
      t: "playback",
      payload: expect.objectContaining({ active: true, trackKey: TRACK_KEY, playing: false, position: 42 }),
    });
    expect(mocks.sendLiveRoomEvent).not.toHaveBeenCalled();
  });
});

describe("usePublishRoomPlayback with a remote signer", () => {
  it("sends a change at once while the Worker live room is open", () => {
    mocks.remoteSigner.value = true;
    mocks.mesh.liveActive = true;
    const { rerender, unmount } = renderHook(
      ({ playing }) => usePublishRoomPlayback(ROOM, true, { trackKey: TRACK_KEY, playing, progress: 42 }, true),
      { initialProps: { playing: true } },
    );
    mocks.sendLive.mockClear();

    rerender({ playing: false });

    expect(mocks.sendLive).toHaveBeenCalledWith(
      { t: "playback", payload: expect.objectContaining({ active: true, playing: false }) },
      "playback",
    );
    expect(mocks.sendLiveRoomEvent).not.toHaveBeenCalled();
    unmount();
  });

  it("holds the signed update for the merge pause when no live channel is open", () => {
    vi.useFakeTimers();
    mocks.remoteSigner.value = true;
    mocks.mesh.liveActive = false;
    mocks.mesh.active = false;
    mocks.sendLive.mockReturnValue(false);
    const { unmount } = renderHook(() => usePublishRoomPlayback(
      ROOM,
      true,
      { trackKey: TRACK_KEY, playing: true, progress: 42 },
      true,
    ));
    try {
      expect(mocks.sendLiveRoomEvent).not.toHaveBeenCalled();
      vi.advanceTimersByTime(4_999);
      expect(mocks.sendLiveRoomEvent).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(mocks.sendLiveRoomEvent).toHaveBeenCalledTimes(1);
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });
});

describe("useFollowRoomPlayback", () => {
  function feed(overrides: Partial<ReceivedRoomPlayback> = {}): ReceivedRoomPlayback {
    return {
      active: true,
      trackKey: TRACK_KEY,
      position: 10,
      playing: true,
      sentAt: 100,
      receivedAt: Date.now(),
      ...overrides,
    };
  }

  it("applies a fresh host update immediately instead of waiting for the follow tick", () => {
    const player = makePlayer();
    mocks.player = player;
    const initial = feed({ playing: false });
    const { rerender } = renderHook(
      ({ state }) => useFollowRoomPlayback(ROOM_WITH_TRACK, state, true),
      { initialProps: { state: initial } },
    );
    expect(player.togglePlay).not.toHaveBeenCalled();

    rerender({ state: feed({ playing: true, sentAt: 101 }) });
    expect(player.togglePlay).toHaveBeenCalledTimes(1);
  });

  it("does not reverse join playback while isPlaying is catching up to the host", () => {
    const player = makePlayer();
    mocks.player = player;
    const state = feed({ playing: true });
    const { result, rerender } = renderHook(
      ({ following }) => useFollowRoomPlayback(ROOM_WITH_TRACK, state, following),
      { initialProps: { following: false } },
    );

    act(() => result.current.join());
    expect(player.cueQueue).toHaveBeenCalledTimes(1);

    // isPlaying is still false because cueQueue's play() promise has not resolved yet.
    rerender({ following: true });
    expect(player.togglePlay).not.toHaveBeenCalled();
    expect(player.cueQueue).toHaveBeenCalledTimes(1);
  });

  it("applies a host play or pause change within five seconds of an earlier toggle", () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const player = makePlayer();
    player.isPlaying = true;
    mocks.player = player;
    const { rerender, unmount } = renderHook(
      ({ state }) => useFollowRoomPlayback(ROOM_WITH_TRACK, state, true),
      { initialProps: { state: feed({ playing: true, position: 10, receivedAt: Date.now() }) } },
    );
    try {
      expect(player.togglePlay).not.toHaveBeenCalled();

      rerender({ state: feed({ playing: false, position: 10, receivedAt: Date.now(), sentAt: 101 }) });
      expect(player.togglePlay).toHaveBeenCalledTimes(1);

      vi.setSystemTime(11_000);
      rerender({ state: feed({ playing: true, position: 10, receivedAt: Date.now(), sentAt: 102 }) });
      expect(player.togglePlay).toHaveBeenCalledTimes(2);
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  it("uses React state again after the play-intent record expires", () => {
    vi.useFakeTimers();
    vi.setSystemTime(50_000);
    const player = makePlayer();
    mocks.player = player;
    const { rerender, unmount } = renderHook(
      ({ state }) => useFollowRoomPlayback(ROOM_WITH_TRACK, state, true),
      { initialProps: { state: feed({ playing: true, position: 10, receivedAt: Date.now() }) } },
    );
    try {
      // The first toggle records playing=true while isPlaying is still false.
      expect(player.togglePlay).toHaveBeenCalledTimes(1);

      vi.setSystemTime(50_000 + MEMBER_PLAY_INTENT_MS - 1);
      rerender({ state: feed({ playing: true, position: 10, receivedAt: Date.now(), sentAt: 101 }) });
      expect(player.togglePlay).toHaveBeenCalledTimes(1);

      vi.setSystemTime(50_000 + MEMBER_PLAY_INTENT_MS);
      rerender({ state: feed({ playing: true, position: 10, receivedAt: Date.now(), sentAt: 102 }) });
      expect(player.togglePlay).toHaveBeenCalledTimes(2);
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  it("pauses when the host pauses and seeks when the member drifts", () => {
    const player = makePlayer();
    player.current = TRACK;
    player.isPlaying = true;
    player.progress = 10;
    mocks.player = player;
    const { rerender } = renderHook(
      ({ state }) => useFollowRoomPlayback(ROOM_WITH_TRACK, state, true),
      { initialProps: { state: feed({ playing: true, position: 10, receivedAt: Date.now() }) } },
    );
    expect(player.togglePlay).not.toHaveBeenCalled();

    rerender({ state: feed({ playing: false, position: 10, receivedAt: Date.now(), sentAt: 101 }) });
    expect(player.togglePlay).toHaveBeenCalledTimes(1);

    player.isPlaying = false;
    player.progress = 1;
    rerender({ state: feed({ playing: false, position: 10, receivedAt: Date.now(), sentAt: 102 }) });
    expect(player.seek).toHaveBeenCalledWith(10);
  });
});

describe("podcast episodes in a room", () => {
  const EPISODE: Track = {
    id: "episode-1",
    url: "https://example.com/episode.mp3",
    title: "Episode",
    pubkey: HOST,
    kind: "podcast",
    topics: [],
    createdAt: 1,
  };
  const EPISODE_KEY = `${EPISODE.id}|${EPISODE.url}`;
  const ROOM_WITH_EPISODE = {
    ...ROOM,
    details: { ...ROOM.details, track: EPISODE, queue: [EPISODE], members: [HOST] },
  } as unknown as ListeningRoom;

  function episodeFeed(overrides: Partial<ReceivedRoomPlayback> = {}): ReceivedRoomPlayback {
    return { active: true, trackKey: EPISODE_KEY, position: 20, playing: true, sentAt: 100, receivedAt: Date.now(), ...overrides };
  }

  it("counts a podcast episode in the room queue as following", () => {
    const now = Date.now();
    expect(followStatus(true, episodeFeed(), [EPISODE], now)).toEqual({ state: "following", playing: true });
    expect(followStatus(true, episodeFeed({ playing: false }), [EPISODE], now)).toEqual({ state: "following", playing: false });
  });

  it("pauses the member's podcast episode when the host pauses", () => {
    const player = makePlayer();
    player.current = EPISODE;
    player.isPlaying = true;
    mocks.player = player;
    const { rerender } = renderHook(
      ({ state }) => useFollowRoomPlayback(ROOM_WITH_EPISODE, state, true),
      { initialProps: { state: episodeFeed({ playing: true }) } },
    );
    expect(player.togglePlay).not.toHaveBeenCalled();

    rerender({ state: episodeFeed({ playing: false, sentAt: 101 }) });
    expect(player.togglePlay).toHaveBeenCalledTimes(1);
  });

  it("joins a podcast episode at the host's position", () => {
    const player = makePlayer();
    mocks.player = player;
    const { result } = renderHook(() => useFollowRoomPlayback(ROOM_WITH_EPISODE, episodeFeed({ playing: false, position: 42 }), false));
    act(() => result.current.join());
    expect(player.cueQueue).toHaveBeenCalledWith([EPISODE], 0, 42, false);
  });
});

describe("expectedPosition", () => {
  it("predicts from the receive time when no clock offset is known", () => {
    expect(expectedPosition({ position: 10, playing: true, receivedAt: 1_000 }, 3_000)).toBe(12);
    expect(expectedPosition({ position: 10, playing: false, receivedAt: 1_000 }, 3_000)).toBe(10);
  });

  it("uses the host's send time on the local clock when the mesh measured an offset", () => {
    // The update took a second to arrive, so the track is a second further along than receivedAt implies.
    expect(expectedPosition({ position: 10, playing: true, receivedAt: 5_000, sentAtLocal: 4_000 }, 5_000)).toBe(11);
    // Never predicts from a send time in the future.
    expect(expectedPosition({ position: 10, playing: true, receivedAt: 5_000, sentAtLocal: 6_000 }, 5_000)).toBe(10);
  });
});
