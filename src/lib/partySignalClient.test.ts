import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PartySignalClient, partySignalStateUrl, partySignalUrl } from "@/lib/partySignalClient";
import {
  PARTY_SIGNAL_MAX_MESSAGE_BYTES,
  PARTY_SIGNAL_PATH,
  PARTY_SIGNAL_PING_MS,
  PARTY_SIGNAL_PONG_TIMEOUT_MS,
  PARTY_SIGNAL_RECONNECT_MIN_MS,
  PARTY_SIGNAL_STATE_PATH,
  PARTY_SIGNAL_VISIBILITY_PROBE_MS,
} from "@/lib/partySignalProtocol";

const SELF = "a".repeat(64);
const PEER = "b".repeat(64);
const BODY = "A".concat("abcd+/=".repeat(4));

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

function setVisibility(state: "visible" | "hidden"): void {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
}

function setupClient(overrides: Partial<ConstructorParameters<typeof PartySignalClient>[0]> = {}) {
  const sockets: FakeSocket[] = [];
  const events = {
    onWelcome: vi.fn(),
    onPeerJoined: vi.fn(),
    onPeerLeft: vi.fn(),
    onSignal: vi.fn(),
    onLive: vi.fn(),
    onDisconnected: vi.fn(),
    onError: vi.fn(),
  };
  const createWebSocket = vi.fn((url: string) => {
    const socket = new FakeSocket(url);
    sockets.push(socket);
    return socket as unknown as WebSocket;
  });
  const client = new PartySignalClient({
    roomId: "room-abc",
    selfPubkey: SELF,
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
  setVisibility("visible");
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("partySignalUrl", () => {
  it("uses the current host and the dedicated Worker path", () => {
    const url = new URL(partySignalUrl("room-abc"));
    expect(url.protocol).toBe(window.location.protocol === "https:" ? "wss:" : "ws:");
    expect(url.host).toBe(window.location.host);
    expect(url.pathname).toBe(PARTY_SIGNAL_PATH);
    expect(url.searchParams.get("room")).toBe("room-abc");
  });

  it("uses the dedicated Worker HTTP state path", () => {
    const url = new URL(partySignalStateUrl("room-abc"));
    expect(url.origin).toBe(window.location.origin);
    expect(url.pathname).toBe(PARTY_SIGNAL_STATE_PATH);
    expect(url.searchParams.get("room")).toBe("room-abc");
  });
});

describe("PartySignalClient", () => {
  it("sends hello on open, pings while open and refuses signals before open", () => {
    const { client, sockets } = setupClient();
    client.start();
    expect(client.sendSignal(PEER, BODY)).toBe(false);
    sockets[0].open();
    expect(parse(sockets[0])).toEqual({ t: "hello", pubkey: SELF });
    vi.advanceTimersByTime(PARTY_SIGNAL_PING_MS);
    expect(parse(sockets[0])).toEqual({ t: "ping" });
    client.stop();
  });

  it("dispatches validated welcome, peer and signal events", () => {
    const { client, sockets, events } = setupClient();
    client.start();
    sockets[0].open();

    sockets[0].message(JSON.stringify({ t: "welcome", peers: [PEER] }));
    expect(events.onWelcome).toHaveBeenCalledWith([PEER]);
    sockets[0].message(JSON.stringify({ t: "peer-joined", pubkey: PEER }));
    expect(events.onPeerJoined).toHaveBeenCalledWith(PEER);
    sockets[0].message(JSON.stringify({ t: "signal", from: PEER, body: BODY }));
    expect(events.onSignal).toHaveBeenCalledWith(PEER, BODY);
    sockets[0].message(JSON.stringify({ t: "live", from: PEER, body: BODY }));
    expect(events.onLive).toHaveBeenCalledWith(PEER, BODY);
    sockets[0].message(JSON.stringify({ t: "live", from: PEER, body: BODY, slot: "queue" }));
    expect(events.onLive).toHaveBeenLastCalledWith(PEER, BODY, "queue");
    sockets[0].message(JSON.stringify({ t: "peer-left", pubkey: PEER }));
    expect(events.onPeerLeft).toHaveBeenCalledWith(PEER);
    sockets[0].message(JSON.stringify({ t: "error", message: "Room is full" }));
    expect(events.onError).toHaveBeenCalledWith("Room is full");

    sockets[0].message(JSON.stringify({ t: "pong" }));
    sockets[0].message("not json");
    sockets[0].message(JSON.stringify({ t: "signal", from: "bad", body: BODY }));
    expect(events.onSignal).toHaveBeenCalledTimes(1);
    expect(events.onWelcome).toHaveBeenCalledTimes(1);
    client.stop();
  });

  it("sends encrypted signal envelopes only while open and within limits", () => {
    const { client, sockets } = setupClient();
    client.start();
    sockets[0].open();
    expect(client.isOpen()).toBe(true);
    expect(client.sendSignal(PEER, BODY)).toBe(true);
    expect(parse(sockets[0])).toEqual({ t: "signal", to: PEER, body: BODY });
    expect(client.sendSignal("bad", BODY)).toBe(false);
    expect(client.sendSignal(PEER, "")).toBe(false);
    expect(client.sendSignal(PEER, "has space")).toBe(false);
    expect(client.sendSignal(PEER, "A".repeat(60_001))).toBe(false);
    expect(client.sendLive(BODY)).toBe(true);
    expect(parse(sockets[0])).toEqual({ t: "live", body: BODY });
    expect(client.sendLive(BODY, "playback")).toBe(true);
    expect(parse(sockets[0])).toEqual({ t: "live", body: BODY, slot: "playback" });
    expect(client.sendLive(BODY, "queue")).toBe(true);
    expect(parse(sockets[0])).toEqual({ t: "live", body: BODY, slot: "queue" });
    expect(client.sendLive("")).toBe(false);
    expect(client.sendLive("has space")).toBe(false);
    expect(PARTY_SIGNAL_MAX_MESSAGE_BYTES).toBeGreaterThan(60_000);
    client.stop();
    expect(client.isOpen()).toBe(false);
  });

  it("stops cleanly: sends bye, closes and ignores later events", () => {
    const { client, sockets, events } = setupClient();
    client.start();
    sockets[0].open();
    sockets[0].sent.length = 0;
    client.stop();

    expect(parse(sockets[0])).toEqual({ t: "bye" });
    expect(sockets[0].closed).toEqual({ code: 1000, reason: "Closed" });
    vi.advanceTimersByTime(PARTY_SIGNAL_PING_MS * 4);
    expect(sockets).toHaveLength(1);
    sockets[0].message(JSON.stringify({ t: "error", message: "late" }));
    expect(events.onError).not.toHaveBeenCalled();
  });

  it("reconnects with bounded backoff and resets on welcome", () => {
    const { client, sockets, events } = setupClient();
    client.start();
    sockets[0].open();
    sockets[0].serverClose();
    expect(events.onDisconnected).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(PARTY_SIGNAL_RECONNECT_MIN_MS - 1);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
    sockets[1].open();
    expect(parse(sockets[1])).toEqual({ t: "hello", pubkey: SELF });
    sockets[1].message(JSON.stringify({ t: "welcome", peers: [] }));
    sockets[1].serverClose();
    vi.advanceTimersByTime(PARTY_SIGNAL_RECONNECT_MIN_MS);
    expect(sockets).toHaveLength(3);
    sockets[2].open();
    sockets[2].serverClose();
    vi.advanceTimersByTime(PARTY_SIGNAL_RECONNECT_MIN_MS);
    expect(sockets).toHaveLength(3);
    vi.advanceTimersByTime(PARTY_SIGNAL_RECONNECT_MIN_MS);
    expect(sockets).toHaveLength(4);
    client.stop();
  });

  it("reconnects immediately on browser online and removes the listener on stop", () => {
    const { client, sockets } = setupClient();
    client.start();
    sockets[0].open();
    sockets[0].serverClose();
    window.dispatchEvent(new Event("online"));
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(PARTY_SIGNAL_RECONNECT_MIN_MS * 2);
    expect(sockets).toHaveLength(2);
    client.stop();
    window.dispatchEvent(new Event("online"));
    expect(sockets).toHaveLength(2);
  });

  it("probes the socket on visibility return and replaces it quickly when it stays silent", () => {
    const { client, sockets, events } = setupClient();
    client.start();
    sockets[0].open();
    setVisibility("visible");

    document.dispatchEvent(new Event("visibilitychange"));
    expect(parse(sockets[0])).toEqual({ t: "ping" });
    sockets[0].message(JSON.stringify({ t: "pong" }));
    vi.advanceTimersByTime(PARTY_SIGNAL_VISIBILITY_PROBE_MS);
    expect(events.onDisconnected).not.toHaveBeenCalled();

    document.dispatchEvent(new Event("visibilitychange"));
    expect(parse(sockets[0])).toEqual({ t: "ping" });
    vi.advanceTimersByTime(PARTY_SIGNAL_VISIBILITY_PROBE_MS - 1);
    expect(events.onDisconnected).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(events.onDisconnected).toHaveBeenCalledTimes(1);
    expect(sockets[0].closed).toEqual({ code: 1000, reason: "Reconnecting" });
    expect(sockets).toHaveLength(2);
    client.stop();
  });

  it("removes the visibility listener on stop", () => {
    const { client, sockets } = setupClient();
    client.start();
    sockets[0].open();
    client.stop();
    sockets[0].sent.length = 0;
    setVisibility("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(sockets[0].sent).toEqual([]);
    expect(sockets).toHaveLength(1);
  });

  it("drops a closing socket and reconnects instead of waiting for its close event", () => {
    const { client, sockets, events } = setupClient();
    client.start();
    sockets[0].open();
    sockets[0].readyState = 0;
    vi.advanceTimersByTime(PARTY_SIGNAL_PING_MS);
    expect(events.onDisconnected).toHaveBeenCalledTimes(1);
    expect(sockets[0].closed).toEqual({ code: 1000, reason: "Connection closed" });
    vi.advanceTimersByTime(PARTY_SIGNAL_RECONNECT_MIN_MS);
    expect(sockets).toHaveLength(2);
    client.stop();
  });

  it("reconnects when pings stop being answered, such as on a dead mobile socket", () => {
    const { client, sockets, events } = setupClient();
    client.start();
    sockets[0].open();
    vi.advanceTimersByTime(PARTY_SIGNAL_PING_MS * 2);
    expect(events.onDisconnected).not.toHaveBeenCalled();
    vi.advanceTimersByTime(PARTY_SIGNAL_PONG_TIMEOUT_MS - PARTY_SIGNAL_PING_MS * 2);
    expect(events.onDisconnected).toHaveBeenCalledTimes(1);
    expect(sockets[0].closed).toEqual({ code: 1000, reason: "Connection timed out" });
    vi.advanceTimersByTime(PARTY_SIGNAL_RECONNECT_MIN_MS);
    expect(sockets).toHaveLength(2);
    client.stop();
  });

  it("fetches and validates Worker live state over HTTP", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      live: [{ slot: "playback", from: PEER, body: BODY }],
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    const { client } = setupClient({
      stateUrl: "https://signal.example/state?room=room-abc",
      fetchImpl,
    });
    await expect(client.fetchState()).resolves.toEqual({
      live: [{ slot: "playback", from: PEER, body: BODY }],
    });
    expect(fetchImpl).toHaveBeenCalledWith("https://signal.example/state?room=room-abc", expect.objectContaining({
      method: "GET",
      cache: "no-store",
    }));

    fetchImpl.mockResolvedValueOnce(new Response("not json", { status: 200 }));
    await expect(client.fetchState()).resolves.toBeUndefined();
    fetchImpl.mockResolvedValueOnce(new Response("unavailable", { status: 503 }));
    await expect(client.fetchState()).resolves.toBeUndefined();
  });

  it("retries when constructing a WebSocket throws and ignores stale sockets", () => {
    const createWebSocket = vi.fn(() => {
      throw new Error("blocked");
    });
    const { client } = setupClient({ createWebSocket });
    client.start();
    expect(createWebSocket).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(PARTY_SIGNAL_RECONNECT_MIN_MS);
    expect(createWebSocket).toHaveBeenCalledTimes(2);
    client.stop();
  });

  it("ignores non-text, malformed and stale-socket events", () => {
    const { client, sockets, events } = setupClient();
    client.start();
    sockets[0].open();
    sockets[0].onmessage?.({ data: new ArrayBuffer(1) } as MessageEvent);
    sockets[0].serverClose();
    vi.advanceTimersByTime(PARTY_SIGNAL_RECONNECT_MIN_MS);
    expect(sockets).toHaveLength(2);
    sockets[0].open();
    sockets[0].message(JSON.stringify({ t: "error", message: "stale" }));
    expect(events.onError).not.toHaveBeenCalled();
    client.stop();
  });
});
