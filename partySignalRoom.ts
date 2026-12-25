import {
  PARTY_SIGNAL_IDLE_MS,
  PARTY_SIGNAL_MAX_LIVE_ENTRIES,
  PARTY_SIGNAL_MAX_MESSAGE_BYTES,
  PARTY_SIGNAL_MAX_PEERS,
  PARTY_SIGNAL_STATE_PATH,
  isValidPartySignalRoomId,
  parseClientPartySignalMessage,
  type ClientPartySignalMessage,
  type PartyLiveEntry,
  type PartySignalState,
  type ServerPartySignalMessage,
} from "./src/lib/partySignalProtocol";

interface DurableObjectStorageLike {
  setAlarm(scheduledTime: number): Promise<void>;
  deleteAlarm(): Promise<void>;
}

interface DurableObjectStateLike {
  storage: DurableObjectStorageLike;
}

interface WebSocketPairLike {
  0: WebSocket;
  1: WebSocket;
}

interface WebSocketPairConstructor {
  new (): WebSocketPairLike;
}

interface RoomSocket {
  socket: WebSocket;
  pubkey?: string;
}

const UTF8 = new TextEncoder();
/** Allow room for a reconnect overlapping a stale socket. */
const MAX_SOCKETS = PARTY_SIGNAL_MAX_PEERS * 2;

function byteLength(text: string): number {
  return UTF8.encode(text).byteLength;
}

function sendJson(socket: WebSocket, message: ServerPartySignalMessage): void {
  try {
    socket.send(JSON.stringify(message));
  } catch {
    // A socket that closed mid-send is cleaned up by its close handler.
  }
}

function closeSocket(socket: WebSocket, code: number, reason: string): void {
  try {
    socket.close(code, reason);
  } catch {
    // Already closed.
  }
}

/**
 * One ephemeral room for a party room's WebRTC signaling and encrypted live state.
 *
 * Members derive the opaque room ID from the room key, so the room never learns the key. Encrypted
 * SDP/ICE envelopes are relayed to one member pubkey at a time, and encrypted live envelopes are
 * broadcast to the other members. The latest encrypted playback and queue envelopes are kept for
 * late joiners and reconnects until the room expires after inactivity; nothing is persisted to disk.
 */
export class PartySignalRoom {
  private sockets = new Map<WebSocket, RoomSocket>();
  /** Latest encrypted live envelope per slot and sender, in insertion order for bounded eviction. */
  private liveEntries = new Map<string, PartyLiveEntry>();

  constructor(private state: DurableObjectStateLike) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const roomId = url.searchParams.get("room");
    if (!isValidPartySignalRoomId(roomId)) return new Response("Invalid room", { status: 400 });
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET" } });
    if (url.pathname === PARTY_SIGNAL_STATE_PATH) {
      this.scheduleAlarm();
      const state: PartySignalState = { live: [...this.liveEntries.values()] };
      return new Response(JSON.stringify(state), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    }
    if ((request.headers.get("Upgrade") ?? "").toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket upgrade", { status: 426 });
    }
    if (this.sockets.size >= MAX_SOCKETS) {
      return new Response("Signaling room is busy", { status: 429 });
    }

    const ctor = (globalThis as unknown as { WebSocketPair?: WebSocketPairConstructor }).WebSocketPair;
    if (!ctor) return new Response("WebSocket support is unavailable", { status: 503 });
    const pair = new ctor();
    const client = pair[0];
    const server = pair[1] as WebSocket & { accept(): void };

    try {
      server.accept();
    } catch {
      return new Response("Could not accept WebSocket", { status: 500 });
    }

    const entry: RoomSocket = { socket: server };
    this.sockets.set(server, entry);

    server.addEventListener("message", event => {
      const data = (event as MessageEvent).data;
      this.handleMessage(entry, data);
    });
    server.addEventListener("close", () => this.removeSocket(server));
    server.addEventListener("error", () => this.removeSocket(server));

    this.scheduleAlarm();

    return new Response(null, {
      status: 101,
      webSocket: client,
    } as ResponseInit & { webSocket: WebSocket });
  }

  async alarm(): Promise<void> {
    const sockets = [...this.sockets.values()];
    this.sockets.clear();
    this.liveEntries.clear();
    for (const entry of sockets) closeSocket(entry.socket, 1001, "Signaling room expired");
    try {
      await this.state.storage.deleteAlarm();
    } catch {
      // The alarm may already have been consumed.
    }
  }

  private scheduleAlarm(): void {
    void this.state.storage.setAlarm(Date.now() + PARTY_SIGNAL_IDLE_MS).catch(() => {});
  }

  private handleMessage(entry: RoomSocket, data: unknown): void {
    if (typeof data !== "string") {
      closeSocket(entry.socket, 1003, "Binary messages are not supported");
      this.removeSocket(entry.socket);
      return;
    }
    if (byteLength(data) > PARTY_SIGNAL_MAX_MESSAGE_BYTES) {
      closeSocket(entry.socket, 1009, "Message too large");
      this.removeSocket(entry.socket);
      return;
    }

    const message = parseClientPartySignalMessage(data);
    if (!message) return;
    this.scheduleAlarm();

    if (message.t === "hello") {
      this.handleHello(entry, message);
      return;
    }
    if (entry.pubkey === undefined) {
      sendJson(entry.socket, { t: "error", message: "Send hello before signaling" });
      return;
    }
    if (message.t === "ping") {
      sendJson(entry.socket, { t: "pong" });
      return;
    }
    if (message.t === "bye") {
      this.removeSocket(entry.socket);
      closeSocket(entry.socket, 1000, "Goodbye");
      return;
    }
    if (message.t === "live") {
      this.broadcastLive(entry, message);
      return;
    }
    this.relaySignal(entry, message);
  }

  private handleHello(entry: RoomSocket, message: Extract<ClientPartySignalMessage, { t: "hello" }>): void {
    if (entry.pubkey !== undefined) {
      sendJson(entry.socket, { t: "error", message: "This connection already sent hello" });
      return;
    }

    for (const existing of [...this.sockets.values()]) {
      if (existing === entry || existing.pubkey !== message.pubkey) continue;
      this.sockets.delete(existing.socket);
      closeSocket(existing.socket, 1000, "Replaced by a newer connection");
    }

    const occupied = [...this.sockets.values()].filter(other => other.pubkey !== undefined);
    if (occupied.length >= PARTY_SIGNAL_MAX_PEERS) {
      sendJson(entry.socket, { t: "error", message: "This room already has the maximum number of members" });
      this.removeSocket(entry.socket);
      closeSocket(entry.socket, 1008, "Room is full");
      return;
    }

    entry.pubkey = message.pubkey;
    const peers: string[] = [];
    for (const other of this.sockets.values()) {
      if (other === entry || other.pubkey === undefined) continue;
      peers.push(other.pubkey);
      sendJson(other.socket, { t: "peer-joined", pubkey: message.pubkey });
    }
    sendJson(entry.socket, { t: "welcome", peers });
    // Catch a late joiner or reconnecting member up with the latest playback and queue envelopes.
    for (const live of this.liveEntries.values()) {
      if (live.from === message.pubkey) continue;
      sendJson(entry.socket, { t: "live", from: live.from, body: live.body, slot: live.slot });
    }
  }

  private relaySignal(entry: RoomSocket, message: Extract<ClientPartySignalMessage, { t: "signal" }>): void {
    if (entry.pubkey === undefined || message.to === entry.pubkey) return;
    for (const other of this.sockets.values()) {
      if (other === entry || other.pubkey !== message.to) continue;
      sendJson(other.socket, { t: "signal", from: entry.pubkey, body: message.body });
    }
  }

  private broadcastLive(entry: RoomSocket, message: Extract<ClientPartySignalMessage, { t: "live" }>): void {
    if (entry.pubkey === undefined) return;
    if (message.slot) this.rememberLive(entry.pubkey, message.slot, message.body);
    for (const other of this.sockets.values()) {
      if (other === entry || other.pubkey === undefined) continue;
      sendJson(other.socket, { t: "live", from: entry.pubkey, body: message.body, ...(message.slot ? { slot: message.slot } : {}) });
    }
  }

  private rememberLive(from: string, slot: PartyLiveEntry["slot"], body: string): void {
    const key = `${slot}\u0000${from}`;
    this.liveEntries.delete(key);
    this.liveEntries.set(key, { slot, from, body });
    while (this.liveEntries.size > PARTY_SIGNAL_MAX_LIVE_ENTRIES) {
      const oldest = this.liveEntries.keys().next().value;
      if (oldest === undefined) break;
      this.liveEntries.delete(oldest);
    }
  }

  private removeSocket(socket: WebSocket): void {
    const entry = this.sockets.get(socket);
    if (!entry) return;
    this.sockets.delete(socket);
    if (entry.pubkey === undefined) return;
    for (const other of this.sockets.values()) {
      if (other.pubkey === undefined) continue;
      sendJson(other.socket, { t: "peer-left", pubkey: entry.pubkey });
    }
  }
}
