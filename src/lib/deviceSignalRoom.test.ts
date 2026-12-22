import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeviceSignalRoom } from "../../deviceSignalRoom";
import {
  DEVICE_SIGNAL_IDLE_MS,
  DEVICE_SIGNAL_MAX_MESSAGE_BYTES,
} from "@/lib/deviceSignalProtocol";

const ROOM = "room-1234567890abcd";
const ALICE = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const CAROL = "cccccccccccccccccccccccccccccccc";
const SDP = "b2ZmZXI=";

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

interface SocketPair {
  client: FakeSocket;
  server: FakeSocket;
}

/**
 * Node's Response rejects 101, while Cloudflare accepts it with a `webSocket` field.
 * Provide just enough of Response for the Durable Object's request handling.
 */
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
  let latest: SocketPair | undefined;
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
  const setAlarm = vi.fn(async (time: number) => {
    alarm = time;
  });
  const deleteAlarm = vi.fn(async () => {
    alarm = undefined;
  });
  const room = new DeviceSignalRoom({ storage: { setAlarm, deleteAlarm } });
  return { room, setAlarm, deleteAlarm, alarm: () => alarm };
}

async function upgrade(room: DeviceSignalRoom, roomId = ROOM) {
  const response = await room.fetch(new Request(`https://signal.example/api/device-signal/ws?room=${encodeURIComponent(roomId)}`, {
    headers: { Upgrade: "websocket" },
  }));
  return response;
}

function message(socket: FakeSocket, value: unknown): void {
  socket.emit("message", { data: typeof value === "string" ? value : JSON.stringify(value) });
}

beforeEach(() => {
  installResponseStub();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("DeviceSignalRoom request validation", () => {
  it("rejects invalid rooms, methods and non-upgrade requests", async () => {
    const nextPair = installWebSocketPair();
    const { room } = makeRoom();

    const invalidRoom = await upgrade(room, "short");
    expect(invalidRoom.status).toBe(400);
    expect(await invalidRoom.text()).toBe("Invalid room");

    const post = await room.fetch(new Request(`https://signal.example/ws?room=${ROOM}`, { method: "POST" }));
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET");

    const plainGet = await room.fetch(new Request(`https://signal.example/ws?room=${ROOM}`));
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
    expect(setAlarm).toHaveBeenCalledWith(expect.any(Number));
  });
});

describe("DeviceSignalRoom signaling", () => {
  it("welcomes the first peer, answers pings and requires hello before signaling", async () => {
    const nextPair = installWebSocketPair();
    const { room } = makeRoom();
    await upgrade(room);
    const alice = nextPair().server;

    message(alice, { t: "ping" });
    expect(alice.lastMessage()).toEqual({ t: "error", message: "Send hello before signaling" });
    message(alice, { t: "offer", data: SDP });
    expect(alice.lastMessage()).toEqual({ t: "error", message: "Send hello before signaling" });

    message(alice, { t: "hello", deviceId: ALICE, name: "  Chrome\n on Linux " });
    expect(alice.lastMessage()).toEqual({ t: "welcome", peers: [] });

    message(alice, { t: "ping" });
    expect(alice.lastMessage()).toEqual({ t: "pong" });
  });

  it("notifies peers on join and relays SDP with sender identity and name", async () => {
    const nextPair = installWebSocketPair();
    const { room } = makeRoom();
    await upgrade(room);
    const alice = nextPair().server;
    message(alice, { t: "hello", deviceId: ALICE, name: "Chrome on Linux" });
    alice.sent.length = 0;

    await upgrade(room);
    const bob = nextPair().server;
    message(bob, { t: "hello", deviceId: BOB, name: "Safari on iPhone" });
    expect(alice.lastMessage()).toEqual({
      t: "peer-joined",
      deviceId: BOB,
      name: "Safari on iPhone",
    });
    expect(bob.lastMessage()).toEqual({
      t: "welcome",
      peers: [{ deviceId: ALICE, name: "Chrome on Linux" }],
    });

    alice.sent.length = 0;
    bob.sent.length = 0;
    message(alice, { t: "offer", data: SDP });
    expect(bob.lastMessage()).toEqual({
      t: "offer",
      from: ALICE,
      name: "Chrome on Linux",
      data: SDP,
    });
    expect(alice.sent).toEqual([]);

    message(bob, { t: "answer", data: "YW5zd2Vy" });
    expect(alice.lastMessage()).toEqual({
      t: "answer",
      from: BOB,
      name: "Safari on iPhone",
      data: "YW5zd2Vy",
    });
  });

  it("rejects a third peer once the pairwise room is full", async () => {
    const nextPair = installWebSocketPair();
    const { room } = makeRoom();
    await upgrade(room);
    const alice = nextPair().server;
    message(alice, { t: "hello", deviceId: ALICE });

    await upgrade(room);
    const bob = nextPair().server;
    message(bob, { t: "hello", deviceId: BOB });

    await upgrade(room);
    const carol = nextPair().server;
    message(carol, { t: "hello", deviceId: CAROL });
    expect(carol.messages()).toEqual([{ t: "error", message: "This pairing room is already full" }]);
    expect(carol.closed).toEqual({ code: 1008, reason: "Room is full" });
    expect(alice.messages().some(entry => entry.deviceId === CAROL)).toBe(false);
    expect(bob.messages().some(entry => entry.deviceId === CAROL)).toBe(false);
  });

  it("tells the other peer when one says bye or its socket closes", async () => {
    const nextPair = installWebSocketPair();
    const { room } = makeRoom();
    await upgrade(room);
    const alice = nextPair().server;
    message(alice, { t: "hello", deviceId: ALICE });

    await upgrade(room);
    const bob = nextPair().server;
    message(bob, { t: "hello", deviceId: BOB });
    alice.sent.length = 0;
    bob.sent.length = 0;

    message(alice, { t: "bye" });
    expect(alice.closed).toEqual({ code: 1000, reason: "Goodbye" });
    expect(bob.lastMessage()).toEqual({ t: "peer-left", deviceId: ALICE });

    bob.sent.length = 0;
    bob.emit("close");
    expect(bob.sent).toEqual([]);
  });

  it("replaces a stale connection with the same device ID", async () => {
    const nextPair = installWebSocketPair();
    const { room } = makeRoom();
    await upgrade(room);
    const aliceOld = nextPair().server;
    message(aliceOld, { t: "hello", deviceId: ALICE, name: "Old Alice" });

    await upgrade(room);
    const bob = nextPair().server;
    message(bob, { t: "hello", deviceId: BOB });
    bob.sent.length = 0;

    await upgrade(room);
    const aliceNew = nextPair().server;
    message(aliceNew, { t: "hello", deviceId: ALICE, name: "New Alice" });

    expect(aliceOld.closed).toEqual({ code: 1000, reason: "Replaced by a newer connection" });
    expect(aliceNew.lastMessage()).toEqual({
      t: "welcome",
      peers: [{ deviceId: BOB }],
    });
    expect(bob.lastMessage()).toEqual({
      t: "peer-joined",
      deviceId: ALICE,
      name: "New Alice",
    });
  });

  it("ignores malformed messages and closes binary or oversized messages", async () => {
    const nextPair = installWebSocketPair();
    const { room } = makeRoom();
    await upgrade(room);
    const alice = nextPair().server;
    message(alice, { t: "hello", deviceId: ALICE });
    alice.sent.length = 0;

    message(alice, "not json");
    message(alice, { t: "offer", data: "not base64!" });
    message(alice, { t: "unknown" });
    expect(alice.sent).toEqual([]);
    expect(alice.closed).toBeUndefined();

    message(alice, "x".repeat(DEVICE_SIGNAL_MAX_MESSAGE_BYTES + 1));
    expect(alice.closed).toEqual({ code: 1009, reason: "Message too large" });
  });

  it("closes a binary message with 1003 and notifies its peer", async () => {
    const nextPair = installWebSocketPair();
    const { room } = makeRoom();
    await upgrade(room);
    const alice = nextPair().server;
    message(alice, { t: "hello", deviceId: ALICE });
    await upgrade(room);
    const bob = nextPair().server;
    message(bob, { t: "hello", deviceId: BOB });
    alice.sent.length = 0;

    bob.emit("message", { data: new ArrayBuffer(4) });
    expect(bob.closed).toEqual({ code: 1003, reason: "Binary messages are not supported" });
    expect(alice.lastMessage()).toEqual({ t: "peer-left", deviceId: BOB });
  });

  it("pushes the idle alarm out on each message", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const nextPair = installWebSocketPair();
    const { room, setAlarm, alarm } = makeRoom();
    await upgrade(room);
    const alice = nextPair().server;
    expect(alarm()).toBe(1_000_000 + DEVICE_SIGNAL_IDLE_MS);

    vi.setSystemTime(1_030_000);
    message(alice, { t: "hello", deviceId: ALICE });
    expect(setAlarm).toHaveBeenLastCalledWith(1_030_000 + DEVICE_SIGNAL_IDLE_MS);
    expect(alarm()).toBe(1_030_000 + DEVICE_SIGNAL_IDLE_MS);
  });

  it("closes every socket and clears its alarm when the room expires", async () => {
    const nextPair = installWebSocketPair();
    const { room, deleteAlarm, alarm } = makeRoom();
    await upgrade(room);
    const alice = nextPair().server;
    message(alice, { t: "hello", deviceId: ALICE });

    await upgrade(room);
    const bob = nextPair().server;
    message(bob, { t: "hello", deviceId: BOB });

    await room.alarm();
    expect(alice.closed).toEqual({ code: 1001, reason: "Signaling room expired" });
    expect(bob.closed).toEqual({ code: 1001, reason: "Signaling room expired" });
    expect(deleteAlarm).toHaveBeenCalled();
    expect(alarm()).toBeUndefined();

    // The room is empty again and accepts a new connection.
    await upgrade(room);
    const carol = nextPair().server;
    message(carol, { t: "hello", deviceId: CAROL });
    expect(carol.lastMessage()).toEqual({ t: "welcome", peers: [] });
  });
});
