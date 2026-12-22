import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeviceSignalClient, deviceSignalUrl } from "@/lib/deviceSignalClient";
import {
  DEVICE_SIGNAL_MAX_SDP_CHARS,
  DEVICE_SIGNAL_PATH,
  DEVICE_SIGNAL_PING_MS,
  DEVICE_SIGNAL_RECONNECT_MIN_MS,
} from "@/lib/deviceSignalProtocol";

const DEVICE_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const PEER_ID = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

class FakeSocket {
  readyState = 0;
  sent: string[] = [];
  closed?: { code?: number; reason?: string };
  onopen: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;

  constructor(readonly url: string) {}

  send(data: string): void {
    this.sent.push(data);
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.(new Event("open"));
  }

  message(data: string): void {
    this.onmessage?.({ data } as MessageEvent);
  }

  close(code?: number, reason?: string): void {
    this.closed = { code, reason };
    this.readyState = 3;
  }

  serverClose(): void {
    this.readyState = 3;
    this.onclose?.({} as CloseEvent);
  }
}

function parse(socket: FakeSocket, index = -1): Record<string, unknown> {
  const text = socket.sent.at(index);
  if (!text) throw new Error("socket sent no message");
  return JSON.parse(text) as Record<string, unknown>;
}

function setupClient(overrides: Partial<ConstructorParameters<typeof DeviceSignalClient>[0]> = {}) {
  const sockets: FakeSocket[] = [];
  const events = {
    onWelcome: vi.fn(),
    onPeerJoined: vi.fn(),
    onPeerLeft: vi.fn(),
    onOffer: vi.fn(),
    onAnswer: vi.fn(),
    onError: vi.fn(),
  };
  const createWebSocket = vi.fn((url: string) => {
    const socket = new FakeSocket(url);
    sockets.push(socket);
    return socket as unknown as WebSocket;
  });
  const client = new DeviceSignalClient({
    roomId: "room-abc",
    deviceId: DEVICE_ID,
    name: "  Chrome\n on Linux ",
    url: "wss://signal.example/ws?room=room-abc",
    createWebSocket,
    events,
    ...overrides,
  });
  return { client, sockets, events, createWebSocket };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("deviceSignalUrl", () => {
  it("uses the current host and the dedicated Worker path", () => {
    const url = new URL(deviceSignalUrl("room-abc"));
    expect(url.protocol).toBe(window.location.protocol === "https:" ? "wss:" : "ws:");
    expect(url.host).toBe(window.location.host);
    expect(url.pathname).toBe(DEVICE_SIGNAL_PATH);
    expect(url.searchParams.get("room")).toBe("room-abc");
  });
});

describe("DeviceSignalClient", () => {
  it("sends hello on open with a cleaned name and pings while open", () => {
    const { client, sockets } = setupClient();
    client.start();
    expect(sockets).toHaveLength(1);
    expect(client.sendOffer("b2ZmZXI=")).toBe(false);
    expect(sockets[0].sent).toEqual([]);

    sockets[0].open();
    expect(parse(sockets[0])).toEqual({ t: "hello", deviceId: DEVICE_ID, name: "Chrome on Linux" });

    vi.advanceTimersByTime(DEVICE_SIGNAL_PING_MS);
    expect(parse(sockets[0])).toEqual({ t: "ping" });
    expect(sockets[0].sent).toHaveLength(2);
    client.stop();
  });

  it("dispatches validated welcome, peer, signal and error events", () => {
    const { client, sockets, events } = setupClient();
    client.start();
    sockets[0].open();

    sockets[0].message(JSON.stringify({ t: "welcome", peers: [{ deviceId: PEER_ID, name: "  Safari\n on iPhone " }] }));
    expect(events.onWelcome).toHaveBeenCalledWith([{ deviceId: PEER_ID, name: "Safari on iPhone" }]);

    sockets[0].message(JSON.stringify({ t: "peer-joined", deviceId: PEER_ID, name: "Firefox" }));
    expect(events.onPeerJoined).toHaveBeenCalledWith({ deviceId: PEER_ID, name: "Firefox" });

    sockets[0].message(JSON.stringify({ t: "offer", from: PEER_ID, name: "Firefox", data: "b2ZmZXI=" }));
    expect(events.onOffer).toHaveBeenCalledWith(PEER_ID, "b2ZmZXI=", "Firefox");

    sockets[0].message(JSON.stringify({ t: "answer", from: PEER_ID, data: "YW5zd2Vy" }));
    expect(events.onAnswer).toHaveBeenCalledWith(PEER_ID, "YW5zd2Vy", undefined);

    sockets[0].message(JSON.stringify({ t: "peer-left", deviceId: PEER_ID }));
    expect(events.onPeerLeft).toHaveBeenCalledWith(PEER_ID);

    sockets[0].message(JSON.stringify({ t: "error", message: "Room is full" }));
    expect(events.onError).toHaveBeenCalledWith("Room is full");

    sockets[0].message(JSON.stringify({ t: "pong" }));
    sockets[0].message("not json");
    sockets[0].message(JSON.stringify({ t: "offer", from: "bad", data: "b2ZmZXI=" }));
    expect(events.onOffer).toHaveBeenCalledTimes(1);
    expect(events.onWelcome).toHaveBeenCalledTimes(1);
    client.stop();
  });

  it("sends offers and answers only while the socket is open and within the SDP limit", () => {
    const { client, sockets } = setupClient();
    client.start();
    sockets[0].open();
    expect(client.sendOffer("b2ZmZXI=")).toBe(true);
    expect(client.sendAnswer("YW5zd2Vy")).toBe(true);
    expect(client.sendOffer("")).toBe(false);
    expect(client.sendOffer("a".repeat(DEVICE_SIGNAL_MAX_SDP_CHARS + 1))).toBe(false);
    expect(sockets[0].sent.slice(1)).toEqual([
      JSON.stringify({ t: "offer", data: "b2ZmZXI=" }),
      JSON.stringify({ t: "answer", data: "YW5zd2Vy" }),
    ]);
    client.stop();
  });

  it("stops cleanly: sends bye, closes, clears ping and ignores later events", () => {
    const { client, sockets, events } = setupClient();
    client.start();
    sockets[0].open();
    sockets[0].sent.length = 0;
    client.stop();

    expect(parse(sockets[0])).toEqual({ t: "bye" });
    expect(sockets[0].closed).toEqual({ code: 1000, reason: "Closed" });

    const socket = sockets[0];
    vi.advanceTimersByTime(DEVICE_SIGNAL_PING_MS * 4);
    expect(sockets).toHaveLength(1);
    expect(socket.sent).toHaveLength(1);

    socket.message(JSON.stringify({ t: "error", message: "late" }));
    expect(events.onError).not.toHaveBeenCalled();
  });

  it("reconnects with bounded backoff after an unexpected close and resets on welcome", () => {
    const { client, sockets } = setupClient();
    client.start();
    sockets[0].open();
    sockets[0].serverClose();

    vi.advanceTimersByTime(DEVICE_SIGNAL_RECONNECT_MIN_MS - 1);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
    expect(sockets[1].sent).toEqual([]);
    sockets[1].open();
    expect(parse(sockets[1])).toEqual({ t: "hello", deviceId: DEVICE_ID, name: "Chrome on Linux" });
    sockets[1].message(JSON.stringify({ t: "welcome", peers: [] }));

    // A welcome resets backoff, so the next drop schedules the minimum delay.
    sockets[1].serverClose();
    vi.advanceTimersByTime(DEVICE_SIGNAL_RECONNECT_MIN_MS);
    expect(sockets).toHaveLength(3);
    sockets[2].open();
    sockets[2].serverClose();
    // Without a welcome between drops the delay doubles.
    vi.advanceTimersByTime(DEVICE_SIGNAL_RECONNECT_MIN_MS);
    expect(sockets).toHaveLength(3);
    vi.advanceTimersByTime(DEVICE_SIGNAL_RECONNECT_MIN_MS);
    expect(sockets).toHaveLength(4);
    client.stop();
  });

  it("reconnects immediately on the browser online event and removes the listener on stop", () => {
    const { client, sockets } = setupClient();
    client.start();
    sockets[0].open();
    sockets[0].serverClose();
    window.dispatchEvent(new Event("online"));
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(DEVICE_SIGNAL_RECONNECT_MIN_MS * 2);
    expect(sockets).toHaveLength(2);

    client.stop();
    window.dispatchEvent(new Event("online"));
    expect(sockets).toHaveLength(2);
  });

  it("retries when constructing a WebSocket throws", () => {
    const createWebSocket = vi.fn(() => {
      throw new Error("blocked");
    });
    const { client } = setupClient({ createWebSocket });
    client.start();
    expect(createWebSocket).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(DEVICE_SIGNAL_RECONNECT_MIN_MS);
    expect(createWebSocket).toHaveBeenCalledTimes(2);
    client.stop();
  });

  it("ignores non-text and stale-socket events", () => {
    const { client, sockets, events } = setupClient();
    client.start();
    sockets[0].open();
    sockets[0].onmessage?.({ data: new ArrayBuffer(1) } as MessageEvent);
    expect(events.onWelcome).not.toHaveBeenCalled();

    sockets[0].serverClose();
    vi.advanceTimersByTime(DEVICE_SIGNAL_RECONNECT_MIN_MS);
    expect(sockets).toHaveLength(2);
    sockets[0].open();
    sockets[0].message(JSON.stringify({ t: "error", message: "stale" }));
    expect(events.onError).not.toHaveBeenCalled();
    client.stop();
  });
});
