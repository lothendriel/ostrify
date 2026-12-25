import {
  PARTY_SIGNAL_MAX_MESSAGE_BYTES,
  PARTY_SIGNAL_MAX_SIGNAL_CHARS,
  PARTY_SIGNAL_PATH,
  PARTY_SIGNAL_PING_MS,
  PARTY_SIGNAL_PONG_TIMEOUT_MS,
  PARTY_SIGNAL_RECONNECT_MAX_MS,
  PARTY_SIGNAL_RECONNECT_MIN_MS,
  PARTY_SIGNAL_STATE_PATH,
  PARTY_SIGNAL_VISIBILITY_PROBE_MS,
  isPartyLiveSlot,
  isValidPartyPubkey,
  isValidPartySignalBody,
  parsePartySignalState,
  parseServerPartySignalMessage,
  type ClientPartySignalMessage,
  type PartyLiveSlot,
  type PartySignalState,
} from "@/lib/partySignalProtocol";

const WS_OPEN = 1;
const UTF8 = new TextEncoder();

export interface PartySignalEvents {
  onWelcome: (peers: string[]) => void;
  onPeerJoined: (pubkey: string) => void;
  onPeerLeft: (pubkey: string) => void;
  onSignal: (from: string, body: string) => void;
  onLive?: (from: string, body: string, slot?: PartyLiveSlot) => void;
  onDisconnected?: () => void;
  onError?: (message: string) => void;
}

export interface PartySignalClientOptions {
  roomId: string;
  selfPubkey: string;
  events: PartySignalEvents;
  /** Test hook. Defaults to a same-origin WebSocket to the Worker route. */
  createWebSocket?: (url: string) => WebSocket;
  /** Test hook. Defaults to the current page origin. */
  url?: string;
  /** Test hook. Defaults to the Worker HTTP state route on the current origin. */
  stateUrl?: string;
  /** Test hook. Defaults to the global fetch. */
  fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

export function partySignalUrl(roomId: string): string {
  const location = window.location;
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${location.host}${PARTY_SIGNAL_PATH}?room=${encodeURIComponent(roomId)}`;
}

export function partySignalStateUrl(roomId: string): string {
  const location = window.location;
  return `${location.origin}${PARTY_SIGNAL_STATE_PATH}?room=${encodeURIComponent(roomId)}`;
}

/**
 * Reconnecting WebSocket to one party-room room. It identifies with the member pubkey, relays opaque
 * encrypted SDP/ICE envelopes to named peers, broadcasts opaque encrypted live envelopes, pings while
 * open, and reconnects with bounded backoff. It carries no room key or plaintext payloads.
 */
export class PartySignalClient {
  private stopped = true;
  private ws: WebSocket | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private probeTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectAttempts = 0;
  private lastAliveAt = 0;
  private readonly socketUrl: string;
  private readonly stateUrl: string;
  private readonly createWebSocket: (url: string) => WebSocket;
  private readonly fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  private readonly events: PartySignalEvents;
  private readonly handleOnline = () => {
    if (this.stopped || this.isOpen()) return;
    this.reconnectNow();
  };
  private readonly handleVisibility = () => {
    if (this.stopped || typeof document === "undefined" || document.visibilityState !== "visible") return;
    if (!this.isOpen() || Date.now() - this.lastAliveAt >= PARTY_SIGNAL_PONG_TIMEOUT_MS) {
      this.reconnectNow();
      return;
    }
    // Confirm the socket is still alive after the browser wakes the page from the background.
    this.send(JSON.stringify({ t: "ping" }));
    this.armProbe();
  };

  constructor(private options: PartySignalClientOptions) {
    this.events = options.events;
    this.socketUrl = options.url ?? partySignalUrl(options.roomId);
    this.stateUrl = options.stateUrl ?? partySignalStateUrl(options.roomId);
    this.createWebSocket = options.createWebSocket ?? (url => new WebSocket(url));
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  isOpen(): boolean {
    return this.isOpenSocket();
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    if (typeof window !== "undefined") window.addEventListener("online", this.handleOnline);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", this.handleVisibility);
    this.open();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (typeof window !== "undefined") window.removeEventListener("online", this.handleOnline);
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", this.handleVisibility);
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    this.stopPing();
    this.stopProbe();
    const ws = this.ws;
    this.ws = undefined;
    if (!ws) return;
    ws.onopen = null;
    ws.onclose = null;
    ws.onerror = null;
    ws.onmessage = null;
    if (ws.readyState === WS_OPEN) {
      this.sendRaw(JSON.stringify({ t: "bye" }), ws);
      try {
        ws.close(1000, "Closed");
      } catch {
        // Already closed.
      }
    }
  }

  sendSignal(to: string, body: string): boolean {
    if (!isValidPartyPubkey(to) || !isValidPartySignalBody(body)) return false;
    if (body.length > PARTY_SIGNAL_MAX_SIGNAL_CHARS) return false;
    const message: ClientPartySignalMessage = { t: "signal", to, body };
    const text = JSON.stringify(message);
    if (UTF8.encode(text).byteLength > PARTY_SIGNAL_MAX_MESSAGE_BYTES) return false;
    return this.send(text);
  }

  sendLive(body: string, slot?: PartyLiveSlot): boolean {
    if (!isValidPartySignalBody(body)) return false;
    if (slot !== undefined && !isPartyLiveSlot(slot)) return false;
    const message: ClientPartySignalMessage = slot ? { t: "live", body, slot } : { t: "live", body };
    const text = JSON.stringify(message);
    if (UTF8.encode(text).byteLength > PARTY_SIGNAL_MAX_MESSAGE_BYTES) return false;
    return this.send(text);
  }

  /** Fetch the Worker's latest encrypted playback and queue entries for catch-up over HTTP. */
  async fetchState(signal?: AbortSignal): Promise<PartySignalState | undefined> {
    try {
      const response = await this.fetchImpl(this.stateUrl, {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
        credentials: "omit",
        signal,
      });
      if (!response.ok) return undefined;
      const body: unknown = await response.json();
      return parsePartySignalState(body);
    } catch {
      return undefined;
    }
  }

  private isOpenSocket(): boolean {
    return this.ws?.readyState === WS_OPEN;
  }

  private sendRaw(text: string, ws: WebSocket): boolean {
    try {
      ws.send(text);
      return true;
    } catch {
      return false;
    }
  }

  private send(text: string): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WS_OPEN) return false;
    return this.sendRaw(text, ws);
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
      this.lastAliveAt = Date.now();
      this.stopProbe();
      this.send(JSON.stringify({ t: "hello", pubkey: this.options.selfPubkey }));
      this.startPing();
    };

    ws.onmessage = event => {
      if (this.stopped || this.ws !== ws) return;
      if (typeof event.data !== "string") return;
      this.lastAliveAt = Date.now();
      this.stopProbe();
      const message = parseServerPartySignalMessage(event.data);
      if (!message) return;
      if (message.t === "pong") return;
      if (message.t === "welcome") {
        this.reconnectAttempts = 0;
        this.events.onWelcome(message.peers);
        return;
      }
      if (message.t === "peer-joined") {
        this.events.onPeerJoined(message.pubkey);
        return;
      }
      if (message.t === "peer-left") {
        this.events.onPeerLeft(message.pubkey);
        return;
      }
      if (message.t === "signal") {
        this.events.onSignal(message.from, message.body);
        return;
      }
      if (message.t === "live") {
        if (message.slot) this.events.onLive?.(message.from, message.body, message.slot);
        else this.events.onLive?.(message.from, message.body);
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
      this.stopProbe();
      this.events.onDisconnected?.();
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      // The close event that follows schedules the reconnect.
    };
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== undefined) return;
    const delay = Math.min(
      PARTY_SIGNAL_RECONNECT_MAX_MS,
      PARTY_SIGNAL_RECONNECT_MIN_MS * 2 ** Math.min(this.reconnectAttempts, 10),
    );
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.open();
    }, delay);
  }

  /** Drop the current socket without waiting for a close event that a dead mobile connection may never send. */
  private disconnectSocket(reason: string): void {
    const ws = this.ws;
    if (!ws) return;
    this.ws = undefined;
    this.stopPing();
    this.stopProbe();
    ws.onopen = null;
    ws.onclose = null;
    ws.onerror = null;
    ws.onmessage = null;
    try {
      ws.close(1000, reason);
    } catch {
      // Already closed.
    }
    this.events.onDisconnected?.();
  }

  private reconnectNow(): void {
    if (this.stopped) return;
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    this.reconnectAttempts = 0;
    if (this.ws) this.disconnectSocket("Reconnecting");
    this.open();
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (this.ws?.readyState !== WS_OPEN) {
        // A closing socket can miss its close event or delay it; drop it so open() can reconnect.
        if (this.ws) this.disconnectSocket("Connection closed");
        this.scheduleReconnect();
        return;
      }
      if (Date.now() - this.lastAliveAt >= PARTY_SIGNAL_PONG_TIMEOUT_MS) {
        this.disconnectSocket("Connection timed out");
        this.scheduleReconnect();
        return;
      }
      this.send(JSON.stringify({ t: "ping" }));
    }, PARTY_SIGNAL_PING_MS);
  }

  private stopPing(): void {
    if (this.pingTimer === undefined) return;
    clearInterval(this.pingTimer);
    this.pingTimer = undefined;
  }

  /** Replace a socket that does not answer a visibility probe before the normal pong deadline. */
  private armProbe(): void {
    this.stopProbe();
    this.probeTimer = setTimeout(() => {
      this.probeTimer = undefined;
      if (this.stopped || !this.isOpen()) return;
      this.reconnectNow();
    }, PARTY_SIGNAL_VISIBILITY_PROBE_MS);
  }

  private stopProbe(): void {
    if (this.probeTimer === undefined) return;
    clearTimeout(this.probeTimer);
    this.probeTimer = undefined;
  }
}
