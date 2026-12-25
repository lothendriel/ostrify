import { createContext, useContext, type Context } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { finalizeEvent, getPublicKey } from "nostr-tools";
import type { ListeningRoom } from "@/hooks/useListeningRooms";

type SignTemplate = {
  kind: number;
  content: string;
  created_at: number;
  tags: string[][];
};

type SignedEvent = ReturnType<typeof finalizeEvent>;

interface TestUser {
  pubkey: string;
  signer: {
    nip44: object;
    signEvent: (template: SignTemplate) => Promise<SignedEvent>;
  };
}

interface LiveSendOptions {
  kind: number;
  host: string;
  roomId: string;
  roomKey: string;
  payload: unknown;
  alt: string;
  signEvent: (template: SignTemplate) => Promise<SignedEvent>;
}

interface Subscription {
  onEvent?: (event: SignedEvent) => void;
  onRelayState?: (url: string, connected: boolean) => void;
}

const state = vi.hoisted(() => {
  interface ClientEvents {
    onWelcome: (peers: string[]) => void;
    onPeerJoined: (pubkey: string) => void;
    onPeerLeft: (pubkey: string) => void;
    onSignal: (from: string, body: string) => void;
    onLive?: (from: string, body: string, slot?: "playback" | "queue") => void;
    onDisconnected?: () => void;
  }
  class FakeClient {
    started = false;
    stopped = false;
    connected = false;
    constructor(private options: { roomId: string; selfPubkey: string; events: ClientEvents }) {}
    start() {
      this.started = true;
      if (fallbackPubkeys.has(this.options.selfPubkey)) return;
      this.connected = true;
      clients.push(this);
      const peers = clients.filter(c => c !== this && c.options.roomId === this.options.roomId && c.connected).map(c => c.options.selfPubkey);
      for (const c of clients) {
        if (c === this || c.options.roomId !== this.options.roomId || !c.connected) continue;
        c.options.events.onPeerJoined(this.options.selfPubkey);
      }
      queueMicrotask(() => {
        if (!this.stopped && this.connected) this.options.events.onWelcome(peers);
      });
    }
    stop() {
      this.stopped = true;
      this.connected = false;
    }
    sendSignal() { return this.connected; }
    sendLive(body: string) {
      if (this.stopped || !this.connected) return false;
      if (failNextLive.delete(this.options.selfPubkey)) return false;
      for (const c of clients) {
        if (c === this || c.options.roomId !== this.options.roomId || !c.connected) continue;
        queueMicrotask(() => {
          if (!c.stopped && c.connected) c.options.events.onLive?.(this.options.selfPubkey, body);
        });
      }
      return true;
    }
    async fetchState() { return { live: [] }; }
  }
  const clients: FakeClient[] = [];
  const fallbackPubkeys = new Set<string>();
  const failNextLive = new Set<string>();
  const subscribers: Subscription[] = [];
  return {
    FakeClient,
    clients,
    fallbackPubkeys,
    failNextLive,
    subscribers,
    userCtx: null as Context<TestUser | undefined> | null,
    nostr: {},
    appWriteRelays: () => ["wss://relay.example"],
    sendLiveRoomEvent: vi.fn(async (options: LiveSendOptions) => {
      const { encryptForRoom } = await import("@/lib/listeningRoom");
      const event = await options.signEvent({
        kind: options.kind,
        content: encryptForRoom(options.roomKey, options.payload),
        created_at: Math.floor(Date.now() / 1000),
        tags: [
          ["a", `30311:${options.host}:${options.roomId}`],
          ["t", "ostrify-listening-room-v1"],
          ["alt", options.alt],
        ],
      });
      for (const subscription of [...subscribers]) subscription.onEvent?.(event);
      return 1;
    }),
    subscribeLive: vi.fn((options: { onEvent?: (event: SignedEvent) => void; onRelayState?: (url: string, connected: boolean) => void; signal?: AbortSignal }) => {
      const subscription: Subscription = { onEvent: options.onEvent, onRelayState: options.onRelayState };
      subscribers.push(subscription);
      options.signal?.addEventListener("abort", () => {
        const index = subscribers.indexOf(subscription);
        if (index >= 0) subscribers.splice(index, 1);
      });
      queueMicrotask(() => {
        if (!options.signal?.aborted) options.onRelayState?.("wss://relay.example", true);
      });
    }),
  };
});

state.userCtx = createContext<TestUser | undefined>(undefined);

vi.mock("@nostrify/react", () => ({ useNostr: () => ({ nostr: state.nostr }) }));
vi.mock("@/hooks/useAppContext", () => ({ useAppContext: () => ({ config: {} }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: useContext(state.userCtx!) }) }));
vi.mock("@/lib/roomLiveChannel", () => ({
  ROOM_SIGNAL_KIND: 27392,
  ROOM_PRESENCE_KIND: 27193,
  appWriteRelays: () => state.appWriteRelays(),
  hostWriteRelays: () => [],
  beatWaitMs: () => 0,
  noteSignedBeat: vi.fn(),
  sendLiveRoomEvent: (...args: [LiveSendOptions]) => state.sendLiveRoomEvent(...args),
  subscribeLive: (...args: [{ onEvent?: (event: SignedEvent) => void; onRelayState?: (url: string, connected: boolean) => void; signal?: AbortSignal }]) => state.subscribeLive(...args),
}));
vi.mock("@/lib/remoteSigner", () => ({ useRemoteSigner: () => false, REMOTE_SIGNER_BEAT_MS: 300_000 }));
vi.mock("@/lib/partySignalClient", () => ({ PartySignalClient: state.FakeClient }));
vi.mock("@/lib/roomRtc", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/roomRtc")>();
  class FakeRoomMesh {
    onSignal?: () => void;
    connect() { return Promise.resolve(); }
    handleSignal() { return Promise.resolve(); }
    close() {}
    pingAll() {}
    broadcast() {}
    send() {}
  }
  return { ...actual, RoomMesh: FakeRoomMesh };
});

import { RoomMeshHost } from "@/contexts/RoomMeshHost";
import { useRegisterRoomMesh } from "@/hooks/useRegisterRoomMesh";
import { freshPresence, useRoomPresence } from "@/hooks/useRoomPresence";

const skA = new Uint8Array(32).fill(11);
const skB = new Uint8Array(32).fill(22);
const skC = new Uint8Array(32).fill(33);
const A = getPublicKey(skA);
const B = getPublicKey(skB);
const C = getPublicKey(skC);
const ROOM_ID = "1".repeat(24);
const ROOM_KEY = "c".repeat(64);
const signers: Record<string, TestUser> = {
  [A]: { pubkey: A, signer: { nip44: {}, signEvent: async template => finalizeEvent(template, skA) } },
  [B]: { pubkey: B, signer: { nip44: {}, signEvent: async template => finalizeEvent(template, skB) } },
  [C]: { pubkey: C, signer: { nip44: {}, signEvent: async template => finalizeEvent(template, skC) } },
};

function room(): ListeningRoom {
  return {
    id: ROOM_ID,
    host: A,
    key: ROOM_KEY,
    closed: false,
    createdAt: 1,
    details: { title: "Test", track: null as never, queue: [], members: [A, B, C], host: A },
  } as unknown as ListeningRoom;
}

const results: Record<string, string[]> = {};

function Page({ pubkey }: { pubkey: string }) {
  const roomObj = room();
  useRegisterRoomMesh("page", roomObj, true);
  const presence = useRoomPresence(roomObj, true);
  const now = Date.now();
  results[pubkey] = freshPresence(presence, now, roomObj.details.members).sort();
  return <div data-testid={`seen-${pubkey}`}>{results[pubkey].join(",")}</div>;
}

const UserContext = state.userCtx as Context<TestUser | undefined>;

function Tree({ pubkey }: { pubkey: string }) {
  return (
    <UserContext.Provider value={signers[pubkey]}>
      <RoomMeshHost>
        <Page pubkey={pubkey} />
      </RoomMeshHost>
    </UserContext.Provider>
  );
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("party room presence", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    state.clients.length = 0;
    state.fallbackPubkeys.clear();
    state.failNextLive.clear();
    state.subscribers.length = 0;
    state.sendLiveRoomEvent.mockClear();
    results[A] = [];
    results[B] = [];
    results[C] = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows every listener, including the current page, over the live channel", async () => {
    render(<Tree pubkey={A} />);
    render(<Tree pubkey={B} />);
    await advance(100);
    await advance(3_000);

    expect(results[A]).toEqual([A, B].sort());
    expect(results[B]).toEqual([A, B].sort());
    expect(state.sendLiveRoomEvent).not.toHaveBeenCalled();
  });

  it("keeps a Nostr-only listener visible to live-channel listeners and back", async () => {
    state.fallbackPubkeys.add(B);
    render(<Tree pubkey={A} />);
    render(<Tree pubkey={B} />);
    await advance(100);
    await advance(3_000);

    expect(results[A]).toEqual([A, B].sort());
    expect(results[B]).toEqual([A, B].sort());

    // Let every heartbeat window pass so a stale count cannot satisfy the assertion.
    await advance(130_000);
    expect(results[A]).toEqual([A, B].sort());
    expect(results[B]).toEqual([A, B].sort());
  });

  it("answers a Nostr-only listener while live listeners are also asking", async () => {
    state.fallbackPubkeys.add(B);
    render(<Tree pubkey={A} />);
    render(<Tree pubkey={C} />);
    render(<Tree pubkey={B} />);
    await advance(100);
    await advance(3_000);

    expect(results[A]).toEqual([A, B, C].sort());
    expect(results[B]).toEqual([A, B, C].sort());
    expect(results[C]).toEqual([A, B, C].sort());
  });

  it("drops a listener from the other page when they leave", async () => {
    render(<Tree pubkey={A} />);
    const b = render(<Tree pubkey={B} />);
    await advance(100);
    await advance(3_000);
    expect(results[A]).toEqual([A, B].sort());

    await act(async () => {
      b.unmount();
    });
    await advance(100);
    expect(results[A]).toEqual([A]);
  });

  it("stops signing Nostr beats once a fallback listener has left", async () => {
    state.fallbackPubkeys.add(B);
    render(<Tree pubkey={A} />);
    const b = render(<Tree pubkey={B} />);
    await advance(100);
    await advance(3_000);
    expect(state.sendLiveRoomEvent.mock.calls.length).toBeGreaterThan(0);
    expect(results[A]).toEqual([A, B].sort());

    await act(async () => {
      b.unmount();
    });
    await advance(5_000);
    expect(results[A]).toEqual([A]);
    const afterLeave = state.sendLiveRoomEvent.mock.calls.length;
    await advance(95_000);
    expect(state.sendLiveRoomEvent.mock.calls.length).toBe(afterLeave);
  });

  it("stops mirroring between live listeners once a fallback listener has left", async () => {
    state.fallbackPubkeys.add(B);
    render(<Tree pubkey={A} />);
    render(<Tree pubkey={C} />);
    const b = render(<Tree pubkey={B} />);
    await advance(100);
    await advance(3_000);
    // One periodic heartbeat while B is present makes A and C mirror to Nostr.
    await advance(50_000);
    expect(state.sendLiveRoomEvent.mock.calls.length).toBeGreaterThan(0);

    await act(async () => {
      b.unmount();
    });
    await advance(5_000);
    const afterLeave = state.sendLiveRoomEvent.mock.calls.length;
    await advance(95_000);
    expect(state.sendLiveRoomEvent.mock.calls.length).toBe(afterLeave);
  });

  it("stops mirroring after a live listener's Worker send drops for one beat and recovers", async () => {
    render(<Tree pubkey={A} />);
    render(<Tree pubkey={C} />);
    await advance(100);
    await advance(3_000);
    expect(state.sendLiveRoomEvent).not.toHaveBeenCalled();

    // C's next heartbeat misses the Worker path once and falls back to an unmarked Nostr beat.
    state.failNextLive.add(C);
    await advance(45_000);
    expect(state.sendLiveRoomEvent.mock.calls.length).toBeGreaterThan(0);

    // C recovers and A's tracked window for that fallback beat runs out.
    await advance(135_000);
    expect(results[A]).toEqual([A, C].sort());
    const afterWindow = state.sendLiveRoomEvent.mock.calls.length;
    await advance(95_000);
    expect(state.sendLiveRoomEvent.mock.calls.length).toBe(afterWindow);
  });
});
