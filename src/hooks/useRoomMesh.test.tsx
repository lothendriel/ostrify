import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { finalizeEvent, getPublicKey } from "nostr-tools";
import type { ListeningRoom } from "@/hooks/useListeningRooms";
import { decryptForRoom, encryptForRoom } from "@/lib/listeningRoom";

const PEER_SK = new Uint8Array(32).fill(7);
const PEER = getPublicKey(PEER_SK);

const SELF = "f".repeat(64);
const OTHER = "b".repeat(64);
const ROOM_ID = "1".repeat(24);
const ROOM_KEY = "c".repeat(64);

const mocks = vi.hoisted(() => {
  interface FakeMesh {
    onSignal?: (peer: string, sig: { kind: string; data: string }) => void;
    connectCalls: string[];
    handled: Array<{ peer: string; sig: { kind: string; data: string } }>;
    closed: boolean;
  }
  interface ClientOptions {
    roomId: string;
    selfPubkey: string;
    events: {
      onWelcome: (peers: string[]) => void;
      onPeerJoined: (pubkey: string) => void;
      onPeerLeft: (pubkey: string) => void;
      onSignal: (from: string, body: string) => void;
      onLive?: (from: string, body: string, slot?: "playback" | "queue") => void;
      onDisconnected?: () => void;
    };
  }
  const user = {
    pubkey: "f".repeat(64),
    signer: { nip44: {}, signEvent: vi.fn(async () => ({})) },
  };
  const nostr = {};
  interface SignedEvent {
    id: string;
    pubkey: string;
    created_at: number;
    kind: number;
    tags: string[][];
    content: string;
    sig: string;
  }
  const liveEvents: Array<(event: SignedEvent) => void> = [];
  const state = {
    user,
    nostr,
    meshes: [] as FakeMesh[],
    clients: [] as FakePartyClient[],
    wsSendResult: true,
    remoteSigner: false,
    liveState: undefined as { live: Array<{ slot: "playback" | "queue"; from: string; body: string }> } | undefined,
    sendLiveRoomEvent: vi.fn(async (..._args: unknown[]) => 1),
    subscribeLive: vi.fn((...args: unknown[]) => {
      const options = args[0] as { onEvent?: (event: SignedEvent) => void } | undefined;
      if (options?.onEvent) liveEvents.push(options.onEvent);
    }),
    liveEvents,
    appWriteRelays: vi.fn(() => ["wss://relay.example"]),
  };

  class FakeRoomMesh {
    onSignal?: (peer: string, sig: { kind: string; data: string }) => void;
    connectCalls: string[] = [];
    handled: Array<{ peer: string; sig: { kind: string; data: string } }> = [];
    closed = false;
    constructor(_handlers: unknown, _selfPubkey: string) {
      state.meshes.push(this);
    }
    connect(peer: string) {
      this.connectCalls.push(peer);
      return Promise.resolve();
    }
    handleSignal(peer: string, sig: { kind: string; data: string }) {
      this.handled.push({ peer, sig });
      return Promise.resolve();
    }
    close() {
      this.closed = true;
    }
    pingAll() {}
    broadcast() {}
    send() {}
  }

  class FakePartyClient {
    options: ClientOptions;
    started = false;
    stopped = false;
    sent: Array<{ to: string; body: string }> = [];
    liveSent: string[] = [];
    liveSlots: Array<string | undefined> = [];
    constructor(options: ClientOptions) {
      this.options = options;
      state.clients.push(this);
    }
    start() {
      this.started = true;
    }
    stop() {
      this.stopped = true;
    }
    sendSignal(to: string, body: string) {
      if (!state.wsSendResult) return false;
      this.sent.push({ to, body });
      return true;
    }
    sendLive(body: string, slot?: string) {
      if (!state.wsSendResult) return false;
      this.liveSent.push(body);
      this.liveSlots.push(slot);
      return true;
    }
    async fetchState(signal?: AbortSignal) {
      if (signal?.aborted) return undefined;
      return state.liveState;
    }
    emitWelcome(peers: string[]) {
      this.options.events.onWelcome(peers);
    }
    emitPeerJoined(pubkey: string) {
      this.options.events.onPeerJoined(pubkey);
    }
    emitPeerLeft(pubkey: string) {
      this.options.events.onPeerLeft(pubkey);
    }
    emitSignal(from: string, body: string) {
      this.options.events.onSignal(from, body);
    }
    emitLive(from: string, body: string, slot?: "playback" | "queue") {
      this.options.events.onLive?.(from, body, slot);
    }
    emitDisconnected() {
      this.options.events.onDisconnected?.();
    }
  }

  return { state, FakeRoomMesh, FakePartyClient };
});

vi.mock("@nostrify/react", () => ({ useNostr: () => ({ nostr: mocks.state.nostr }) }));
vi.mock("@/hooks/useAppContext", () => ({ useAppContext: () => ({ config: {} }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: mocks.state.user }) }));
vi.mock("@/lib/roomLiveChannel", () => ({
  ROOM_SIGNAL_KIND: 27392,
  appWriteRelays: () => mocks.state.appWriteRelays(),
  sendLiveRoomEvent: (...args: unknown[]) => mocks.state.sendLiveRoomEvent(...args),
  subscribeLive: (...args: unknown[]) => mocks.state.subscribeLive(...args),
}));
vi.mock("@/lib/roomRtc", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/roomRtc")>();
  return { ...actual, RoomMesh: mocks.FakeRoomMesh };
});
vi.mock("@/lib/remoteSigner", () => ({ useRemoteSigner: () => mocks.state.remoteSigner }));
vi.mock("@/lib/partySignalClient", () => ({ PartySignalClient: mocks.FakePartyClient }));

import { useRoomMesh } from "@/hooks/useRoomMesh";

function room(): ListeningRoom {
  return {
    id: ROOM_ID,
    host: SELF,
    key: ROOM_KEY,
    closed: false,
    details: {
      title: "Test room",
      track: null,
      queue: [],
      members: [SELF, PEER],
    },
  } as unknown as ListeningRoom;
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.state.meshes.length = 0;
  mocks.state.clients.length = 0;
  mocks.state.wsSendResult = true;
  mocks.state.remoteSigner = false;
  mocks.state.liveState = undefined;
  mocks.state.sendLiveRoomEvent.mockClear();
  mocks.state.subscribeLive.mockClear();
  mocks.state.liveEvents.length = 0;
  mocks.state.appWriteRelays.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useRoomMesh Worker signaling", () => {
  it("starts the Worker signaling client and offers only after the peer is present in the signaling room", async () => {
    const { unmount } = renderHook(() => useRoomMesh(room(), true));
    const mesh = mocks.state.meshes[0];
    const client = mocks.state.clients[0];
    expect(mesh).toBeDefined();
    expect(client?.started).toBe(true);
    expect(mesh.connectCalls).toEqual([]);

    await act(async () => {
      client.emitWelcome([PEER]);
    });
    expect(mesh.connectCalls).toEqual([PEER]);

    await act(async () => {
      mesh.onSignal?.(PEER, { kind: "offer", data: "b2ZmZXI=" });
    });
    expect(client.sent).toHaveLength(1);
    expect(client.sent[0].to).toBe(PEER);
    expect(decryptForRoom(ROOM_KEY, client.sent[0].body)).toBeDefined();
    expect(decryptForRoom(ROOM_KEY, client.sent[0].body)).toEqual({
      from: SELF,
      sig: { kind: "offer", data: "b2ZmZXI=" },
    });
    expect(mocks.state.sendLiveRoomEvent).not.toHaveBeenCalled();

    unmount();
    expect(client.stopped).toBe(true);
    expect(mesh.closed).toBe(true);
  });

  it("uses Worker signaling for peer announcements and decrypts incoming signals", async () => {
    renderHook(() => useRoomMesh(room(), true));
    const mesh = mocks.state.meshes[0];
    const client = mocks.state.clients[0];
    await act(async () => {
      client.emitWelcome([]);
      client.emitPeerJoined(PEER);
    });
    expect(mesh.connectCalls).toEqual([PEER]);

    const incoming = (await import("@/lib/listeningRoom")).encryptForRoom(ROOM_KEY, {
      from: PEER,
      sig: { kind: "answer", data: "YW5zd2Vy" },
    });
    await act(async () => {
      client.emitSignal(PEER, incoming);
      client.emitSignal(OTHER, incoming);
    });
    expect(mesh.handled).toEqual([{
      peer: PEER,
      sig: { kind: "answer", data: "YW5zd2Vy" },
    }]);
  });

  it("handles a Nostr room signal delivered by several relays only once", async () => {
    renderHook(() => useRoomMesh(room(), true));
    const mesh = mocks.state.meshes[0];
    const onEvent = mocks.state.liveEvents.at(-1);
    if (!onEvent) throw new Error("Expected a live subscription");
    const sig = { kind: "offer" as const, data: "b2ZmZXI=" };
    const event = finalizeEvent({
      kind: 27392,
      created_at: Math.floor(Date.now() / 1000),
      tags: [["a", `30311:${SELF}:${ROOM_ID}`]],
      content: encryptForRoom(ROOM_KEY, { from: PEER, sig }),
    }, PEER_SK);

    await act(async () => {
      onEvent(event);
      onEvent(event);
    });
    expect(mesh.handled).toEqual([{ peer: PEER, sig }]);
  });

  it("falls back to Nostr signaling when the Worker room is unavailable", async () => {
    mocks.state.wsSendResult = false;
    renderHook(() => useRoomMesh(room(), true));
    const mesh = mocks.state.meshes[0];
    expect(mesh.connectCalls).toEqual([]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(mesh.connectCalls).toEqual([PEER]);

    await act(async () => {
      mesh.onSignal?.(PEER, { kind: "offer", data: "b2ZmZXI=" });
    });
    expect(mocks.state.sendLiveRoomEvent).toHaveBeenCalledWith(expect.objectContaining({
      kind: 27392,
      payload: { from: SELF, sig: { kind: "offer", data: "b2ZmZXI=" } },
    }));
  });

  it("keeps a remote signer waiting for the Worker room instead of offering over Nostr after 1.5s", async () => {
    mocks.state.remoteSigner = true;
    mocks.state.wsSendResult = false;
    renderHook(() => useRoomMesh(room(), true));
    const mesh = mocks.state.meshes[0];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(mesh.connectCalls).toEqual([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(mesh.connectCalls).toEqual([PEER]);
  });

  it("falls back to Nostr signaling as soon as the Worker room disconnects for a remote signer", async () => {
    mocks.state.remoteSigner = true;
    mocks.state.wsSendResult = false;
    renderHook(() => useRoomMesh(room(), true));
    const mesh = mocks.state.meshes[0];
    const client = mocks.state.clients[0];
    expect(mesh.connectCalls).toEqual([]);
    await act(async () => {
      client.emitDisconnected();
    });
    expect(mesh.connectCalls).toEqual([PEER]);
  });

  it("sends and receives encrypted live state over the Worker room and deduplicates deliveries", async () => {
    const { result } = renderHook(() => useRoomMesh(room(), true));
    const client = mocks.state.clients[0];
    const seen: Array<{ from: string; msg: unknown }> = [];
    const unsubscribe = result.current.onMessage((from, msg) => seen.push({ from, msg }));
    await act(async () => {
      client.emitWelcome([PEER]);
    });
    expect(result.current.liveActive).toBe(true);

    await act(async () => {
      expect(result.current.sendLive({
        t: "reaction",
        pubkey: SELF,
        emoji: "🎉",
        trackKey: "track|url",
        at: 10,
      })).toBe(true);
    });
    expect(client.liveSent).toHaveLength(1);
    expect(decryptForRoom(ROOM_KEY, client.liveSent[0])).toEqual({
      from: SELF,
      msg: { t: "reaction", pubkey: SELF, emoji: "🎉", trackKey: "track|url", at: 10 },
    });
    expect(result.current.sendLive({
      t: "chat",
      event: { id: "1".repeat(64), pubkey: SELF, created_at: 1, kind: 1311, tags: [], content: "", sig: "2".repeat(128) },
    })).toBe(false);

    const encrypted = (await import("@/lib/listeningRoom")).encryptForRoom(ROOM_KEY, {
      from: PEER,
      msg: { t: "reaction", pubkey: PEER, emoji: "🔥", trackKey: "track|url", at: 11 },
    });
    await act(async () => {
      client.emitLive(PEER, encrypted);
      client.emitLive(PEER, encrypted);
    });
    expect(seen).toEqual([{
      from: PEER,
      msg: { t: "reaction", pubkey: PEER, emoji: "🔥", trackKey: "track|url", at: 11 },
    }]);

    const spoofed = (await import("@/lib/listeningRoom")).encryptForRoom(ROOM_KEY, {
      from: SELF,
      msg: { t: "reaction", pubkey: SELF, emoji: "🔥", trackKey: "track|url", at: 12 },
    });
    await act(async () => {
      client.emitLive(PEER, spoofed);
      client.emitDisconnected();
    });
    expect(seen).toHaveLength(1);
    expect(result.current.liveActive).toBe(false);
    unsubscribe();
  });

  it("sends playback and queue slots and catches up from Worker HTTP state", async () => {
    const encrypted = (await import("@/lib/listeningRoom")).encryptForRoom(ROOM_KEY, {
      from: PEER,
      msg: { t: "playback", payload: { active: true, trackKey: "track|url", position: 10, playing: false, sentAt: 99 } },
    });
    mocks.state.liveState = { live: [{ slot: "playback", from: PEER, body: encrypted }] };
    const { result } = renderHook(() => useRoomMesh(room(), true));
    const client = mocks.state.clients[0];
    const seen: Array<{ from: string; msg: unknown }> = [];
    result.current.onMessage((from, msg) => seen.push({ from, msg }));

    await act(async () => {
      client.emitWelcome([PEER]);
      await Promise.resolve();
    });
    expect(seen).toEqual([{
      from: PEER,
      msg: { t: "playback", payload: { active: true, trackKey: "track|url", position: 10, playing: false, sentAt: 99 } },
    }]);

    await act(async () => {
      expect(result.current.sendLive({ t: "playback", payload: { active: false, trackKey: "", position: 0, playing: false, sentAt: 100 } }, "playback")).toBe(true);
      expect(result.current.sendLive({ t: "queue", version: 2, queue: [], updatedAt: 100 }, "queue")).toBe(true);
    });
    expect(client.liveSlots).toEqual(["playback", "queue"]);
  });

  it("ignores replayed entries whose slot and message type disagree", async () => {
    const mismatch = (await import("@/lib/listeningRoom")).encryptForRoom(ROOM_KEY, {
      from: PEER,
      msg: { t: "queue", version: 1, queue: [], updatedAt: 1 },
    });
    mocks.state.liveState = { live: [{ slot: "playback", from: PEER, body: mismatch }] };
    const { result } = renderHook(() => useRoomMesh(room(), true));
    const client = mocks.state.clients[0];
    const seen: Array<{ from: string; msg: unknown }> = [];
    result.current.onMessage((from, msg) => seen.push({ from, msg }));

    await act(async () => {
      client.emitWelcome([PEER]);
      await Promise.resolve();
      client.emitLive(PEER, mismatch, "playback");
    });
    expect(seen).toEqual([]);
  });

  it("replaces an earlier state catch-up and times out a hanging fetch", async () => {
    const { result, unmount } = renderHook(() => useRoomMesh(room(), true));
    const client = mocks.state.clients[0];
    const signals: AbortSignal[] = [];
    client.fetchState = (signal?: AbortSignal) => new Promise(resolve => {
      if (signal) signals.push(signal);
      signal?.addEventListener("abort", () => resolve(undefined), { once: true });
    });
    result.current.onMessage(() => {});

    await act(async () => {
      client.emitWelcome([PEER]);
      await Promise.resolve();
    });
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);

    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });
    expect(signals).toHaveLength(2);
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);

    await act(async () => {
      vi.advanceTimersByTime(8_000);
      await Promise.resolve();
    });
    expect(signals[1].aborted).toBe(true);
    unmount();
  });

  it("starts signed Nostr fallback only once when the Worker room disconnects repeatedly", async () => {
    mocks.state.remoteSigner = true;
    renderHook(() => useRoomMesh(room(), true));
    const mesh = mocks.state.meshes[0];
    const client = mocks.state.clients[0];
    await act(async () => {
      client.emitDisconnected();
      client.emitDisconnected();
    });
    expect(mesh.connectCalls).toEqual([PEER]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(mesh.connectCalls).toEqual([PEER]);
  });
});
