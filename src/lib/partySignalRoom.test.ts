import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PartySignalRoom } from "../../partySignalRoom";
import { PARTY_SIGNAL_IDLE_MS, PARTY_SIGNAL_MAX_LIVE_ENTRIES, PARTY_SIGNAL_MAX_MESSAGE_BYTES, PARTY_SIGNAL_MAX_PEERS, PARTY_SIGNAL_STATE_PATH } from "@/lib/partySignalProtocol";

const ROOM = "room-1234567890abcd";
const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);
const BODY = "A".concat("abcd+/=".repeat(4));

class FakeSocket {
  accepted = false;
  sent: string[] = [];
  closed?: { code?: number; reason?: string };
  private listeners = new Map<string, Set<(event: unknown) => void>>();

  accept(): void {
    this.accepted = true;
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closed = { code, reason };
  }

  emit(type: string, event: unknown = {}): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }

  messages(): Record<string, unknown>[] {
    return this.sent.map(text => JSON.parse(text) as Record<string, unknown>);
  }

  lastMessage(): Record<string, unknown> | undefined {
    return this.messages().at(-1);
  }
}

function installResponseStub() {
  class FakeResponse {
    status: number;
    headers: Headers;
    webSocket?: unknown;
    private body: BodyInit | null | undefined;

    constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: unknown }) {
      this.status = init?.status ?? 200;
      this.headers = new Headers(init?.headers);
      this.webSocket = init?.webSocket;
      this.body = body;
    }

    async text(): Promise<string> {
      return typeof this.body === "string" ? this.body : "";
    }
  }
  vi.stubGlobal("Response", FakeResponse);
}

function installWebSocketPair() {
  let latest: { client: FakeSocket; server: FakeSocket } | undefined;
  class FakeWebSocketPair {
    0: FakeSocket;
    1: FakeSocket;
    constructor() {
      this[0] = new FakeSocket();
      this[1] = new FakeSocket();
      latest = { client: this[0], server: this[1] };
    }
  }
  vi.stubGlobal("WebSocketPair", FakeWebSocketPair);
  return () => {
    if (!latest) throw new Error("No WebSocketPair was created");
    return latest;
  };
}

function makeRoom() {
  let alarm: number | undefined;
  const setAlarm = vi.fn(async (time: number) => { alarm = time; });
  const deleteAlarm = vi.fn(async () => { alarm = undefined; });
  const room = new PartySignalRoom({ storage: { setAlarm, deleteAlarm } });
  return { room, setAlarm, deleteAlarm, alarm: () => alarm };
}

async function upgrade(room: PartySignalRoom, roomId = ROOM) {
  return room.fetch(new Request(`https://party.example/api/party-signal/ws?room=${encodeURIComponent(roomId)}`, {
    headers: { Upgrade: "websocket" },
  }));
}

function message(socket: FakeSocket, value: unknown): void {
  socket.emit("message", { data: typeof value === "string" ? value : JSON.stringify(value) });
}

async function join(room: PartySignalRoom, nextPair: () => { client: FakeSocket; server: FakeSocket }, pubkey: string) {
  await upgrade(room);
  const socket = nextPair().server;
  message(socket, { t: "hello", pubkey });
  return socket;
}

beforeEach(() => {
  installResponseStub();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("PartySignalRoom request validation", () => {
  it("rejects invalid rooms, methods and non-upgrade requests", async () => {
    const nextPair = installWebSocketPair();
    const { room } = makeRoom();

    const invalidRoom = await upgrade(room, "short");
    expect(invalidRoom.status).toBe(400);
    expect(await invalidRoom.text()).toBe("Invalid room");

    const post = await room.fetch(new Request(`https://party.example/ws?room=${ROOM}`, { method: "POST" }));
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET");

    const plainGet = await room.fetch(new Request(`https://party.example/ws?room=${ROOM}`));
    expect(plainGet.status).toBe(426);
    expect(() => nextPair()).toThrow();
  });

  it("returns 503 when WebSocketPair is unavailable", async () => {
    vi.stubGlobal("WebSocketPair", undefined);
    const { room } = makeRoom();
    const response = await upgrade(room);
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("WebSocket support is unavailable");
  });

  it("accepts a valid upgrade and returns the client socket pair", async () => {
    const nextPair = installWebSocketPair();
    const { room, setAlarm } = makeRoom();
    const response = await upgrade(room);
    expect(response.status).toBe(101);
    expect((response as Response & { webSocket?: WebSocket }).webSocket).toBe(nextPair().client as unknown as WebSocket);
    expect(nextPair().server.accepted).toBe(true);
    expect(setAlarm).toHaveBeenCalledTimes(1);
  });
});

describe("PartySignalRoom signaling", () => {
  it("welcomes the first peer, answers pings and requires hello before signaling", async () => {
    const nextPair = installWebSocketPair();
    const { room } = makeRoom();
    await upgrade(room);
    const alice = nextPair().server;

    message(alice, { t: "ping" });
    expect(alice.lastMessage()).toEqual({ t: "error", message: "Send hello before signaling" });
    message(alice, { t: "signal", to: B, body: BODY });
    expect(alice.lastMessage()).toEqual({ t: "error", message: "Send hello before signaling" });

    message(alice, { t: "hello", pubkey: A });
    expect(alice.lastMessage()).toEqual({ t: "welcome", peers: [] });
    message(alice, { t: "ping" });
    expect(alice.lastMessage()).toEqual({ t: "pong" });
  });

  it("welcomes later peers with the member list and notifies existing members", async () => {
    const nextPair = installWebSocketPair();
    const { room } = makeRoom();
    const alice = await join(room, nextPair, A);
    alice.sent.length = 0;
    const bob = await join(room, nextPair, B);
    expect(alice.lastMessage()).toEqual({ t: "peer-joined", pubkey: B });
    expect(bob.lastMessage()).toEqual({ t: "welcome", peers: [A] });
    alice.sent.length = 0;
    bob.sent.length = 0;
    const carol = await join(room, nextPair, C);
    expect(alice.lastMessage()).toEqual({ t: "peer-joined", pubkey: C });
    expect(bob.lastMessage()).toEqual({ t: "peer-joined", pubkey: C });
    expect(carol.lastMessage()).toEqual({ t: "welcome", peers: [A, B] });
  });

  it("relays an encrypted signal only to the addressed peer", async () => {
    const nextPair = installWebSocketPair();
    const { room } = makeRoom();
    const alice = await join(room, nextPair, A);
    const bob = await join(room, nextPair, B);
    const carol = await join(room, nextPair, C);
    alice.sent.length = 0;
    bob.sent.length = 0;
    carol.sent.length = 0;

    message(alice, { t: "signal", to: C, body: BODY });
    expect(carol.lastMessage()).toEqual({ t: "signal", from: A, body: BODY });
    expect(alice.sent).toEqual([]);
    expect(bob.sent).toEqual([]);

    message(alice, { t: "signal", to: A, body: BODY });
    message(alice, { t: "signal", to: "f".repeat(64), body: BODY });
    expect(alice.sent).toEqual([]);
    expect(bob.sent).toEqual([]);
    expect(carol.sent).toHaveLength(1);
  });

  it("broadcasts an encrypted live envelope to every other member", async () => {
    const nextPair = installWebSocketPair();
    const { room } = makeRoom();
    const alice = await join(room, nextPair, A);
    const bob = await join(room, nextPair, B);
    const carol = await join(room, nextPair, C);
    alice.sent.length = 0;
    bob.sent.length = 0;
    carol.sent.length = 0;

    message(alice, { t: "live", body: BODY });
    expect(bob.lastMessage()).toEqual({ t: "live", from: A, body: BODY });
    expect(carol.lastMessage()).toEqual({ t: "live", from: A, body: BODY });
    expect(alice.sent).toEqual([]);

    message(alice, { t: "live", body: "bad body" });
    expect(bob.sent).toHaveLength(1);
    expect(carol.sent).toHaveLength(1);
  });

  it("keeps the latest playback and queue envelopes for late joiners and HTTP catch-up", async () => {
    const nextPair = installWebSocketPair();
    const { room } = makeRoom();
    const alice = await join(room, nextPair, A);
    const bob = await join(room, nextPair, B);
    alice.sent.length = 0;
    bob.sent.length = 0;

    const playback = "P".concat("abcd+/=".repeat(4));
    message(alice, { t: "live", body: playback, slot: "playback" });
    expect(bob.lastMessage()).toEqual({ t: "live", from: A, body: playback, slot: "playback" });
    message(alice, { t: "live", body: BODY, slot: "queue" });
    message(alice, { t: "live", body: BODY });
    message(bob, { t: "live", body: BODY, slot: "playback" });

    const carol = await join(room, nextPair, C);
    expect(carol.messages()).toEqual([
      { t: "welcome", peers: [A, B] },
      { t: "live", from: A, body: playback, slot: "playback" },
      { t: "live", from: A, body: BODY, slot: "queue" },
      { t: "live", from: B, body: BODY, slot: "playback" },
    ]);

    const response = await room.fetch(new Request(`https://party.example${PARTY_SIGNAL_STATE_PATH}?room=${ROOM}`));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(JSON.parse(await response.text())).toEqual({
      live: [
        { slot: "playback", from: A, body: playback },
        { slot: "queue", from: A, body: BODY },
        { slot: "playback", from: B, body: BODY },
      ],
    });
  });

  it("refreshes a live entry to newest when the same sender slot is sent again", async () => {
    const nextPair = installWebSocketPair();
    const { room } = makeRoom();
    const alice = await join(room, nextPair, A);
    const bob = await join(room, nextPair, B);
    const refreshed = "P".concat("xyz+/=".repeat(4));
    message(alice, { t: "live", body: BODY, slot: "playback" });
    message(bob, { t: "live", body: BODY, slot: "queue" });
    message(alice, { t: "live", body: refreshed, slot: "playback" });

    const response = await room.fetch(new Request(`https://party.example${PARTY_SIGNAL_STATE_PATH}?room=${ROOM}`));
    expect(JSON.parse(await response.text())).toEqual({
      live: [
        { slot: "queue", from: B, body: BODY },
        { slot: "playback", from: A, body: refreshed },
      ],
    });
  });

  it("evicts the oldest live entry at the cap", async () => {
    const nextPair = installWebSocketPair();
    const { room } = makeRoom();
    const senders: string[] = [];
    for (let index = 0; index <= PARTY_SIGNAL_MAX_LIVE_ENTRIES; index++) {
      const pubkey = index.toString(16).padStart(64, "a");
      senders.push(pubkey);
      const socket = await join(room, nextPair, pubkey);
      message(socket, { t: "live", body: BODY, slot: "playback" });
      socket.emit("close");
    }
    const response = await room.fetch(new Request(`https://party.example${PARTY_SIGNAL_STATE_PATH}?room=${ROOM}`));
    const state = JSON.parse(await response.text()) as { live: Array<{ from: string }> };
    expect(state.live).toHaveLength(PARTY_SIGNAL_MAX_LIVE_ENTRIES);
    expect(state.live.some(entry => entry.from === senders[0])).toBe(false);
    expect(state.live.at(-1)?.from).toBe(senders[senders.length - 1]);
  });

  it("clears cached live state when the room expires", async () => {
    const nextPair = installWebSocketPair();
    const { room } = makeRoom();
    const alice = await join(room, nextPair, A);
    const bob = await join(room, nextPair, B);
    message(alice, { t: "live", body: BODY, slot: "playback" });
    bob.sent.length = 0;

    await room.alarm();
    const response = await room.fetch(new Request(`https://party.example${PARTY_SIGNAL_STATE_PATH}?room=${ROOM}`));
    expect(JSON.parse(await response.text())).toEqual({ live: [] });
    const carol = await join(room, nextPair, C);
    expect(carol.messages()).toEqual([{ t: "welcome", peers: [] }]);
  });

  it("rejects non-GET requests on the state endpoint", async () => {
    installWebSocketPair();
    const { room } = makeRoom();
    const response = await room.fetch(new Request(`https://party.example${PARTY_SIGNAL_STATE_PATH}?room=${ROOM}`, { method: "POST" }));
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
  });

  it("rejects peers past the room member cap", async () => {
    const nextPair = installWebSocketPair();
    const { room } = makeRoom();
    for (let index = 0; index < PARTY_SIGNAL_MAX_PEERS; index++) {
      await join(room, nextPair, index.toString(16).padStart(64, "a"));
    }
    await upgrade(room);
    const extra = nextPair().server;
    message(extra, { t: "hello", pubkey: "f".repeat(64) });
    expect(extra.messages()).toEqual([{ t: "error", message: "This room already has the maximum number of members" }]);
    expect(extra.closed).toEqual({ code: 1008, reason: "Room is full" });
  });

  it("tells the other members when one says bye or closes", async () => {
    const nextPair = installWebSocketPair();
    const { room } = makeRoom();
    const alice = await join(room, nextPair, A);
    const bob = await join(room, nextPair, B);
    const carol = await join(room, nextPair, C);
    alice.sent.length = 0;
    bob.sent.length = 0;
    carol.sent.length = 0;

    message(alice, { t: "bye" });
    expect(alice.closed).toEqual({ code: 1000, reason: "Goodbye" });
    expect(bob.lastMessage()).toEqual({ t: "peer-left", pubkey: A });
    expect(carol.lastMessage()).toEqual({ t: "peer-left", pubkey: A });

    bob.sent.length = 0;
    bob.emit("close");
    expect(carol.lastMessage()).toEqual({ t: "peer-left", pubkey: B });
    carol.sent.length = 0;
    carol.emit("close");
    expect(carol.sent).toHaveLength(0);
  });

  it("replaces a stale connection with the same pubkey", async () => {
    const nextPair = installWebSocketPair();
    const { room } = makeRoom();
    const oldAlice = await join(room, nextPair, A);
    const bob = await join(room, nextPair, B);
    bob.sent.length = 0;

    const newAlice = await join(room, nextPair, A);
    expect(oldAlice.closed).toEqual({ code: 1000, reason: "Replaced by a newer connection" });
    expect(newAlice.lastMessage()).toEqual({ t: "welcome", peers: [B] });
    expect(bob.lastMessage()).toEqual({ t: "peer-joined", pubkey: A });
  });

  it("ignores malformed messages and closes binary or oversized messages", async () => {
    const nextPair = installWebSocketPair();
    const { room } = makeRoom();
    const alice = await join(room, nextPair, A);
    alice.sent.length = 0;

    message(alice, "not json");
    message(alice, { t: "signal", to: B, body: "bad body" });
    message(alice, { t: "unknown" });
    expect(alice.sent).toEqual([]);
    expect(alice.closed).toBeUndefined();

    message(alice, "x".repeat(PARTY_SIGNAL_MAX_MESSAGE_BYTES + 1));
    expect(alice.closed).toEqual({ code: 1009, reason: "Message too large" });
  });

  it("closes a binary message and notifies peers", async () => {
    const nextPair = installWebSocketPair();
    const { room } = makeRoom();
    const alice = await join(room, nextPair, A);
    const bob = await join(room, nextPair, B);
    alice.sent.length = 0;

    bob.emit("message", { data: new ArrayBuffer(4) });
    expect(bob.closed).toEqual({ code: 1003, reason: "Binary messages are not supported" });
    expect(alice.lastMessage()).toEqual({ t: "peer-left", pubkey: B });
  });

  it("pushes the idle alarm out on each message", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const nextPair = installWebSocketPair();
    const { room, setAlarm, alarm } = makeRoom();
    await upgrade(room);
    expect(alarm()).toBe(1_000_000 + PARTY_SIGNAL_IDLE_MS);

    vi.setSystemTime(1_030_000);
    const alice = nextPair().server;
    message(alice, { t: "hello", pubkey: A });
    expect(setAlarm).toHaveBeenLastCalledWith(1_030_000 + PARTY_SIGNAL_IDLE_MS);
    expect(alarm()).toBe(1_030_000 + PARTY_SIGNAL_IDLE_MS);
  });

  it("closes every socket and clears its alarm when the room expires", async () => {
    const nextPair = installWebSocketPair();
    const { room, deleteAlarm, alarm } = makeRoom();
    const alice = await join(room, nextPair, A);
    const bob = await join(room, nextPair, B);

    await room.alarm();
    expect(alice.closed).toEqual({ code: 1001, reason: "Signaling room expired" });
    expect(bob.closed).toEqual({ code: 1001, reason: "Signaling room expired" });
    expect(deleteAlarm).toHaveBeenCalled();
    expect(alarm()).toBeUndefined();

    const carol = await join(room, nextPair, C);
    expect(carol.lastMessage()).toEqual({ t: "welcome", peers: [] });
  });
});
