import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ListeningRoom } from "@/hooks/useListeningRooms";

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
  };
});

vi.mock("@nostrify/react", () => ({ useNostr: () => ({ nostr: {} }) }));
vi.mock("@/hooks/useAppContext", () => ({ useAppContext: () => ({ config: {} }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: mocks.user }) }));
vi.mock("@/hooks/usePlayer", () => ({ usePlayer: () => ({}) }));
vi.mock("@/contexts/roomMeshState", () => ({ useRoomMeshFor: () => mocks.mesh }));
vi.mock("@/lib/remoteSigner", () => ({ useRemoteSigner: () => false, REMOTE_SIGNER_BEAT_MS: 300_000 }));
vi.mock("@/lib/roomSyncStatus", () => ({ updateRoomSync: vi.fn() }));
vi.mock("@/lib/roomLiveChannel", () => ({
  beatWaitMs: () => 0,
  hostWriteRelays: () => [],
  noteSignedBeat: vi.fn(),
  ROOM_QUEUE_KIND: 27391,
  sendLiveRoomEvent: (...args: unknown[]) => mocks.sendLiveRoomEvent(...args),
  subscribeLive: vi.fn(),
}));

import { expectedPosition, usePublishRoomPlayback } from "@/hooks/useListeningRoomPlayback";

const HOST = "a".repeat(64);
const ROOM = {
  id: "1".repeat(24),
  host: HOST,
  key: "c".repeat(64),
  closed: false,
  details: { title: "Test room", track: null, queue: [], members: [HOST] },
} as unknown as ListeningRoom;

beforeEach(() => {
  mocks.sendLive.mockClear();
  mocks.sendLiveRoomEvent.mockClear();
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
