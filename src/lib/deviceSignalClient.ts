import {
  DEVICE_SIGNAL_MAX_MESSAGE_BYTES,
  DEVICE_SIGNAL_MAX_SDP_CHARS,
  DEVICE_SIGNAL_PATH,
  DEVICE_SIGNAL_PING_MS,
  DEVICE_SIGNAL_RECONNECT_MAX_MS,
  DEVICE_SIGNAL_RECONNECT_MIN_MS,
  parseServerSignalMessage,
  sanitizeDeviceName,
  type ClientSignalMessage,
  type DevicePeerInfo,
} from "@/lib/deviceSignalProtocol";

const WS_OPEN = 1;
const UTF8 = new TextEncoder();

export interface DeviceSignalEvents {
  onWelcome: (peers: DevicePeerInfo[]) => void;
  onPeerJoined: (peer: DevicePeerInfo) => void;
  onPeerLeft: (deviceId: string) => void;
  onOffer: (from: string, data: string, name?: string) => void;
  onAnswer: (from: string, data: string, name?: string) => void;
  onError?: (message: string) => void;
}

export interface DeviceSignalClientOptions {
  roomId: string;
  deviceId: string;
  name?: string;
  events: DeviceSignalEvents;
  /** Test hook. Defaults to a same-origin WebSocket to the Worker route. */
  createWebSocket?: (url: string) => WebSocket;
  /** Test hook. Defaults to the current page origin. */
  url?: string;
}

export function deviceSignalUrl(roomId: string): string {
  const location = window.location;
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${location.host}${DEVICE_SIGNAL_PATH}?room=${encodeURIComponent(roomId)}`;
}

/**
 * A reconnecting WebSocket to one pairing room. It sends `hello` on every connection, pings while
 * open, and reconnects with bounded backoff when the network or Worker drops it. It carries only
 * WebRTC SDP, never account keys or snapshot data.
 */
export class DeviceSignalClient {
  private stopped = true;
  private ws: WebSocket | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private reconnectAttempts = 0;
  private readonly name: string | undefined;
  private readonly socketUrl: string;
  private readonly createWebSocket: (url: string) => WebSocket;
  private readonly events: DeviceSignalEvents;
  private readonly handleOnline = () => {
    if (this.stopped || this.isOpen()) return;
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    this.reconnectAttempts = 0;
    this.open();
  };

  constructor(private options: DeviceSignalClientOptions) {
    this.events = options.events;
    this.name = sanitizeDeviceName(options.name);
    this.socketUrl = options.url ?? deviceSignalUrl(options.roomId);
    this.createWebSocket = options.createWebSocket ?? (url => new WebSocket(url));
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    if (typeof window !== "undefined") window.addEventListener("online", this.handleOnline);
    this.open();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (typeof window !== "undefined") window.removeEventListener("online", this.handleOnline);
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    this.stopPing();
    const ws = this.ws;
    this.ws = undefined;
    if (!ws) return;
    ws.onopen = null;
    ws.onclose = null;
    ws.onerror = null;
    ws.onmessage = null;
    if (ws.readyState === WS_OPEN) {
      try {
        ws.send(JSON.stringify({ t: "bye" }));
      } catch {
        // The close below still cleans up.
      }
      try {
        ws.close(1000, "Closed");
      } catch {
        // Already closed.
      }
    }
  }

  sendOffer(data: string): boolean {
    return this.sendSignal({ t: "offer", data });
  }

  sendAnswer(data: string): boolean {
    return this.sendSignal({ t: "answer", data });
  }

  private sendSignal(message: Extract<ClientSignalMessage, { t: "offer" | "answer" }>): boolean {
    if (message.data.length === 0 || message.data.length > DEVICE_SIGNAL_MAX_SDP_CHARS) return false;
    const text = JSON.stringify(message);
    if (UTF8.encode(text).byteLength > DEVICE_SIGNAL_MAX_MESSAGE_BYTES) return false;
    return this.send(text);
  }

  private send(text: string): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WS_OPEN) return false;
    try {
      ws.send(text);
      return true;
    } catch {
      return false;
    }
  }

  private isOpen(): boolean {
    return this.ws?.readyState === WS_OPEN;
  }

  private open(): void {
    if (this.stopped) return;
    if (this.ws) return;
    let ws: WebSocket;
    try {
      ws = this.createWebSocket(this.socketUrl);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      if (this.stopped || this.ws !== ws) return;
      this.send(JSON.stringify({
        t: "hello",
        deviceId: this.options.deviceId,
        ...(this.name ? { name: this.name } : {}),
      }));
      this.startPing();
    };

    ws.onmessage = event => {
      if (this.stopped || this.ws !== ws) return;
      if (typeof event.data !== "string") return;
      const message = parseServerSignalMessage(event.data);
      if (!message) return;
      if (message.t === "pong") return;
      if (message.t === "welcome") {
        this.reconnectAttempts = 0;
        this.events.onWelcome(message.peers);
        return;
      }
      if (message.t === "peer-joined") {
        this.events.onPeerJoined({ deviceId: message.deviceId, ...(message.name ? { name: message.name } : {}) });
        return;
      }
      if (message.t === "peer-left") {
        this.events.onPeerLeft(message.deviceId);
        return;
      }
      if (message.t === "offer") {
        this.events.onOffer(message.from, message.data, message.name);
        return;
      }
      if (message.t === "answer") {
        this.events.onAnswer(message.from, message.data, message.name);
        return;
      }
      if (message.t === "error") {
        this.events.onError?.(message.message);
      }
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = undefined;
      this.stopPing();
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      // The close event that follows schedules the reconnect.
    };
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== undefined) return;
    const delay = Math.min(
      DEVICE_SIGNAL_RECONNECT_MAX_MS,
      DEVICE_SIGNAL_RECONNECT_MIN_MS * 2 ** Math.min(this.reconnectAttempts, 10),
    );
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.open();
    }, delay);
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      this.send(JSON.stringify({ t: "ping" }));
    }, DEVICE_SIGNAL_PING_MS);
  }

  private stopPing(): void {
    if (this.pingTimer === undefined) return;
    clearInterval(this.pingTimer);
    this.pingTimer = undefined;
  }
}
