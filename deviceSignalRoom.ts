import {
  DEVICE_SIGNAL_IDLE_MS,
  DEVICE_SIGNAL_MAX_MESSAGE_BYTES,
  DEVICE_SIGNAL_ROOM_MAX_PEERS,
  isValidDeviceSignalRoomId,
  parseClientSignalMessage,
  type ClientSignalMessage,
  type DevicePeerInfo,
  type ServerSignalMessage,
} from "./src/lib/deviceSignalProtocol";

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
  deviceId?: string;
  name?: string;
}

const UTF8 = new TextEncoder();
/** Allow room for a reconnect overlapping a stale socket while keeping idle connections bounded. */
const MAX_SOCKETS = 4;

function byteLength(text: string): number {
  return UTF8.encode(text).byteLength;
}

function sendJson(socket: WebSocket, message: ServerSignalMessage): void {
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
 * One ephemeral, pairwise signaling room per pairing secret.
 *
 * The room only relays WebRTC SDP between the two browsers that know the pairing secret. It never
 * persists messages, never sees account keys, and drops everything when it has been idle long enough.
 */
export class DeviceSignalRoom {
  private sockets = new Map<WebSocket, RoomSocket>();

  constructor(private state: DurableObjectStateLike) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const roomId = url.searchParams.get("room");
    if (!isValidDeviceSignalRoomId(roomId)) return new Response("Invalid room", { status: 400 });
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET" } });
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
      void this.handleMessage(entry, data);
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
    for (const entry of sockets) {
      closeSocket(entry.socket, 1001, "Signaling room expired");
    }
    try {
      await this.state.storage.deleteAlarm();
    } catch {
      // The alarm may already have been consumed.
    }
  }

  private scheduleAlarm(): void {
    // Every message pushes the idle expiry out; clients keep an open room alive with pings.
    void this.state.storage.setAlarm(Date.now() + DEVICE_SIGNAL_IDLE_MS).catch(() => {});
  }

  private async handleMessage(entry: RoomSocket, data: unknown): Promise<void> {
    if (typeof data !== "string") {
      closeSocket(entry.socket, 1003, "Binary messages are not supported");
      this.removeSocket(entry.socket);
      return;
    }
    if (byteLength(data) > DEVICE_SIGNAL_MAX_MESSAGE_BYTES) {
      closeSocket(entry.socket, 1009, "Message too large");
      this.removeSocket(entry.socket);
      return;
    }

    const message = parseClientSignalMessage(data);
    if (!message) return;
    this.scheduleAlarm();

    if (message.t === "hello") {
      this.handleHello(entry, message);
      return;
    }
    if (entry.deviceId === undefined) {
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

    this.relaySignal(entry, message);
  }

  private handleHello(entry: RoomSocket, message: Extract<ClientSignalMessage, { t: "hello" }>): void {
    if (entry.deviceId !== undefined) {
      sendJson(entry.socket, { t: "error", message: "This connection already sent hello" });
      return;
    }

    for (const existing of [...this.sockets.values()]) {
      if (existing === entry || existing.deviceId !== message.deviceId) continue;
      this.sockets.delete(existing.socket);
      closeSocket(existing.socket, 1000, "Replaced by a newer connection");
    }

    const occupied = [...this.sockets.values()].filter(other => other.deviceId !== undefined);
    if (occupied.length >= DEVICE_SIGNAL_ROOM_MAX_PEERS) {
      sendJson(entry.socket, { t: "error", message: "This pairing room is already full" });
      this.removeSocket(entry.socket);
      closeSocket(entry.socket, 1008, "Room is full");
      return;
    }

    entry.deviceId = message.deviceId;
    entry.name = message.name;

    const peers: DevicePeerInfo[] = [];
    for (const other of this.sockets.values()) {
      if (other === entry || other.deviceId === undefined) continue;
      peers.push({ deviceId: other.deviceId, ...(other.name ? { name: other.name } : {}) });
      sendJson(other.socket, {
        t: "peer-joined",
        deviceId: message.deviceId,
        ...(message.name ? { name: message.name } : {}),
      });
    }
    sendJson(entry.socket, { t: "welcome", peers });
  }

  private relaySignal(entry: RoomSocket, message: Exclude<ClientSignalMessage, { t: "hello" | "ping" | "bye" }>): void {
    if (entry.deviceId === undefined) return;
    for (const other of this.sockets.values()) {
      if (other === entry || other.deviceId === undefined) continue;
      sendJson(other.socket, {
        t: message.t,
        from: entry.deviceId,
        ...(entry.name ? { name: entry.name } : {}),
        data: message.data,
      });
    }
  }

  private removeSocket(socket: WebSocket): void {
    const entry = this.sockets.get(socket);
    if (!entry) return;
    this.sockets.delete(socket);
    if (entry.deviceId === undefined) return;
    for (const other of this.sockets.values()) {
      if (other.deviceId === undefined) continue;
      sendJson(other.socket, { t: "peer-left", deviceId: entry.deviceId });
    }
  }
}
