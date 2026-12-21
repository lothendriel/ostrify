/**
 * WebRTC link between two of the same account's devices, used to copy a snapshot without a relay
 * carrying the data. Signaling travels as ephemeral Nostr events, encrypted with NIP-44 to the
 * account's own pubkey, so only that account's signer can read them.
 *
 * Signaling is non-trickle: each side gathers all its ICE candidates first, then sends one complete
 * SDP. That is one signed event per side, so a remote signer is asked only a couple of times.
 *
 * Only the snapshot travels over the DataChannel. The Nostr path ("Send this browser's state") stays
 * as the fallback when WebRTC cannot connect.
 */

/** Ephemeral kind for device-link signaling. Distinct from the party-room signal kind (27392). */
export const DEVICE_SIGNAL_KIND = 27394;

/** Label for the single DataChannel that carries the snapshot. */
export const DEVICE_CHANNEL_LABEL = "ostrify-device-sync";

/** A complete SDP description. There are no separate ICE messages (non-trickle). */
export interface DeviceSignal {
  kind: "offer" | "answer";
  data: string;
}

/** Signaling payload, sent to the account's own pubkey. `from` is the sending device's ID. */
export interface DeviceSignalPayload {
  from: string;
  /** Human-readable name for the sending browser, for example "Chrome on Linux". Optional for older clients. */
  name?: string;
  sig: DeviceSignal;
}

/** Longest device name accepted from a signal or used in a claim. */
export const MAX_DEVICE_NAME_LENGTH = 64;

/** Clean a device name from the wire: strip control characters, trim, cap its length. */
export function sanitizeDeviceName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let cleaned = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) continue;
    cleaned += char;
  }
  cleaned = cleaned.trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, MAX_DEVICE_NAME_LENGTH);
}

/** Parse a decrypted signaling payload. Returns undefined if malformed. */
export function parseDeviceSignal(value: unknown): DeviceSignalPayload | undefined {
  if (!value || typeof value !== "object") return undefined;
  const payload = value as Record<string, unknown>;
  if (typeof payload.from !== "string" || payload.from.length === 0 || payload.from.length > 128) return undefined;
  const sig = payload.sig as Record<string, unknown> | undefined;
  if (!sig || typeof sig !== "object") return undefined;
  if (sig.kind !== "offer" && sig.kind !== "answer") return undefined;
  if (typeof sig.data !== "string" || sig.data.length === 0 || sig.data.length > 16_000) return undefined;
  const name = sanitizeDeviceName(payload.name);
  return {
    from: payload.from,
    ...(name ? { name } : {}),
    sig: { kind: sig.kind, data: sig.data },
  };
}

/** Largest piece of text sent in one DataChannel message. Kept well under the ~16 KiB safe size. */
export const CHUNK_CHARS = 12_000;
/** Most pieces one snapshot may be split into. */
export const MAX_CHUNKS = 16;
/** Largest snapshot text we will accept over the channel. */
export const MAX_CHANNEL_BODY_CHARS = CHUNK_CHARS * MAX_CHUNKS;

/** Messages the app sees. A snapshot or live state arrives whole, after its pieces are reassembled. */
export type DeviceChannelMessage =
  | { t: "snapshot"; body: string }
  | { t: "live"; body: string }
  | { t: "live-ask" }
  | { t: "claim"; active: string }
  | { t: "done" }
  | { t: "request" };

/** What travels on the wire: a snapshot or live state is split into numbered parts. */
export type WireMessage =
  | { t: "part"; id: string; i: number; n: number; d: string }
  | { t: "live-part"; id: string; i: number; n: number; d: string }
  | { t: "live-ask" }
  | { t: "claim"; active: string }
  | { t: "done" }
  | { t: "request" };

/** Kinds of chunked body, kept apart so an interleaved snapshot and live state never mix. */
type ChunkKind = "part" | "live-part";

function parsePartMessage(msg: Record<string, unknown>, t: ChunkKind): WireMessage | undefined {
  const { id, i, n, d } = msg;
  if (typeof id !== "string" || id.length === 0 || id.length > 64) return undefined;
  if (typeof i !== "number" || !Number.isInteger(i) || typeof n !== "number" || !Number.isInteger(n)) return undefined;
  if (n < 1 || n > MAX_CHUNKS || i < 0 || i >= n) return undefined;
  if (typeof d !== "string" || d.length > CHUNK_CHARS) return undefined;
  return { t, id, i, n, d };
}

export function parseWireMessage(text: string): WireMessage | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== "object") return undefined;
  const msg = value as Record<string, unknown>;
  if (msg.t === "done") return { t: "done" };
  if (msg.t === "request") return { t: "request" };
  if (msg.t === "live-ask") return { t: "live-ask" };
  if (msg.t === "claim") {
    if (typeof msg.active !== "string" || msg.active.length === 0 || msg.active.length > 128) return undefined;
    return { t: "claim", active: msg.active };
  }
  if (msg.t !== "part" && msg.t !== "live-part") return undefined;
  return parsePartMessage(msg, msg.t);
}

/** Split snapshot text into DataChannel-sized pieces. Always returns at least one piece. */
export function splitForChannel(text: string): string[] {
  const count = Math.max(1, Math.ceil(text.length / CHUNK_CHARS));
  const parts: string[] = [];
  for (let i = 0; i < count; i++) parts.push(text.slice(i * CHUNK_CHARS, (i + 1) * CHUNK_CHARS));
  return parts;
}

/** Wait this long for the other device to answer an offer, then give up and return to idle. */
export const OFFER_TIMEOUT_MS = 60_000;
/** After an offer is answered, the channel must open within this time or the attempt is dropped. */
export const CONNECT_TIMEOUT_MS = 30_000;
/** A "disconnected" peer gets this long to recover before it is dropped. */
export const DISCONNECT_GRACE_MS = 5_000;
/** An incomplete multi-part snapshot is discarded after this long. */
export const REASSEMBLY_TIMEOUT_MS = 15_000;
const ICE_GATHER_TIMEOUT_MS = 3_000;
const BUFFER_HIGH_WATER = 256 * 1024;
const BUFFER_WAIT_STEP_MS = 50;
const BUFFER_WAIT_MAX_STEPS = 200;

export interface DeviceLinkState {
  /** Device IDs with an open channel. */
  peers: string[];
  /** Names the peers sent with their signals, keyed by device ID. */
  peerNames: Record<string, string>;
  /** True while an offer is out or a connection is still being set up. */
  busy: boolean;
}

export interface DeviceLinkHandlers {
  onState?: (state: DeviceLinkState) => void;
  onMessage?: (from: string, msg: DeviceChannelMessage) => void;
}

interface Reassembly {
  kind: ChunkKind;
  id: string;
  n: number;
  parts: Array<string | undefined>;
  received: number;
}

/** Key for a peer's in-progress body of one kind, so a snapshot and a live state can arrive together. */
function reassemblyKey(peer: string, kind: ChunkKind): string {
  return `${peer}:${kind}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function newPartId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, "0")).join("");
}

/**
 * A live WebRTC link between two of this account's browsers.
 *
 * `connect()` broadcasts one offer. Another browser of the account answers it, and the DataChannel
 * opens. Both sides can then send a snapshot. If both browsers press connect at once, the higher
 * device ID yields and answers the lower one's offer.
 *
 * Timers and callbacks are cleaned up when a peer drops, and after `close()` no callbacks fire.
 */
export class DeviceLink {
  private pcs = new Map<string, RTCPeerConnection>();
  private channels = new Map<string, RTCDataChannel>();
  /** Names remembered from each peer's signaling payload. */
  private peerNames = new Map<string, string>();
  /** Our own offer, before any device has answered it. */
  private pendingOffer: { pc: RTCPeerConnection; dc: RTCDataChannel } | undefined;
  private reassembly = new Map<string, Reassembly>();
  /** One timer per key, e.g. "device-x:connect". Setting a key replaces its previous timer. */
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private closed = false;
  /** Set by the caller so the link can send signaling messages through Nostr. */
  onSignal?: (sig: DeviceSignal) => void;
  handlers: DeviceLinkHandlers;

  constructor(
    private selfId: string,
    handlers: DeviceLinkHandlers,
    private iceServers: RTCIceServer[] = [{ urls: "stun:stun.l.google.com:19302" }],
  ) {
    this.handlers = handlers;
    // Report the starting state (idle) so a new link replaces any state left by a previous one.
    this.emit();
  }

  /** Device IDs with an open channel. */
  get connectedPeers(): string[] {
    return [...this.channels].filter(([, dc]) => dc.readyState === "open").map(([peer]) => peer);
  }

  isConnected(peer: string): boolean {
    return this.channels.get(peer)?.readyState === "open";
  }

  /** Broadcast an offer and wait for another browser of this account to answer. Returns false if not started. */
  async connect(): Promise<boolean> {
    if (this.closed || !this.onSignal || this.pendingOffer || this.connectedPeers.length > 0) return false;
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const dc = pc.createDataChannel(DEVICE_CHANNEL_LABEL, { ordered: true });
    this.pendingOffer = { pc, dc };
    this.emit();
    this.setTimer("offer", OFFER_TIMEOUT_MS, () => {
      if (this.pendingOffer?.pc === pc) this.cancelOffer();
    });
    try {
      await pc.setLocalDescription(await pc.createOffer());
      await waitForIce(pc);
      // The offer may have been cancelled, answered or timed out while we gathered.
      if (this.pendingOffer?.pc !== pc || this.closed) return false;
      this.onSignal({ kind: "offer", data: btoa(pc.localDescription?.sdp ?? "") });
      return true;
    } catch (err) {
      console.warn("[deviceRtc] offer failed", err);
      if (this.pendingOffer?.pc === pc) this.cancelOffer();
      return false;
    }
  }

  /** Withdraw our offer if nobody has answered it yet. */
  cancelOffer(): void {
    if (!this.pendingOffer) return;
    const { pc } = this.pendingOffer;
    this.pendingOffer = undefined;
    this.clearTimer("offer");
    pc.onconnectionstatechange = null;
    try { pc.close(); } catch { /* already closed */ }
    this.emit();
  }

  /** Withdraw our offer and drop any connection that has not opened yet. Open peers stay. */
  cancel(): void {
    this.cancelOffer();
    for (const peer of [...this.pcs.keys()]) {
      if (!this.isConnected(peer)) this.cleanup(peer);
    }
  }

  async handleSignal(from: string, sig: DeviceSignal, name?: string): Promise<void> {
    if (this.closed || !this.onSignal || from === this.selfId) return;
    const cleanName = sanitizeDeviceName(name);
    if (cleanName && this.peerNames.get(from) !== cleanName) {
      this.peerNames.set(from, cleanName);
      this.emit();
    }

    if (sig.kind === "offer") {
      // Both sides offered at once: the higher device ID yields and answers.
      if (this.pendingOffer && this.selfId < from) return;
      if (this.pendingOffer) this.cancelOffer();
      if (this.pcs.has(from)) this.cleanup(from);
      const pc = this.createPeer(from);
      pc.ondatachannel = e => this.wireChannel(e.channel, from);
      this.setTimer(`${from}:connect`, CONNECT_TIMEOUT_MS, () => {
        if (!this.isConnected(from)) this.cleanup(from);
      });
      try {
        await pc.setRemoteDescription({ type: "offer", sdp: atob(sig.data) });
        await pc.setLocalDescription(await pc.createAnswer());
        await waitForIce(pc);
        if (this.pcs.get(from) !== pc || this.closed) return;
        this.onSignal({ kind: "answer", data: btoa(pc.localDescription?.sdp ?? "") });
      } catch (err) {
        console.warn("[deviceRtc] answer failed", err);
        this.cleanup(from);
      }
      return;
    }

    // An answer to our offer. Only the first answer counts.
    const pending = this.pendingOffer;
    if (!pending || this.pcs.has(from)) return;
    this.pendingOffer = undefined;
    this.clearTimer("offer");
    const { pc, dc } = pending;
    this.pcs.set(from, pc);
    this.wirePeer(pc, from);
    this.wireChannel(dc, from);
    this.setTimer(`${from}:connect`, CONNECT_TIMEOUT_MS, () => {
      if (!this.isConnected(from)) this.cleanup(from);
    });
    try {
      await pc.setRemoteDescription({ type: "answer", sdp: atob(sig.data) });
    } catch (err) {
      console.warn("[deviceRtc] setRemoteDescription(answer) failed", err);
      this.cleanup(from);
    }
    this.emit();
  }

  /** Send a message to one connected device. Snapshots are split into parts and paced. */
  async send(peer: string, msg: DeviceChannelMessage): Promise<boolean> {
    const dc = this.channels.get(peer);
    if (!dc || dc.readyState !== "open") return false;
    try {
      if (msg.t === "done") {
        dc.send(JSON.stringify({ t: "done" }));
        return true;
      }
      if (msg.t === "request") {
        dc.send(JSON.stringify({ t: "request" }));
        return true;
      }
      if (msg.t === "live-ask") {
        dc.send(JSON.stringify({ t: "live-ask" }));
        return true;
      }
      if (msg.t === "claim") {
        dc.send(JSON.stringify({ t: "claim", active: msg.active }));
        return true;
      }
      const parts = splitForChannel(msg.body);
      if (parts.length > MAX_CHUNKS) return false;
      const id = newPartId();
      const partType = msg.t === "live" ? "live-part" : "part";
      for (let i = 0; i < parts.length; i++) {
        for (let waited = 0; dc.bufferedAmount > BUFFER_HIGH_WATER; waited++) {
          if (waited >= BUFFER_WAIT_MAX_STEPS || dc.readyState !== "open") return false;
          await sleep(BUFFER_WAIT_STEP_MS);
        }
        if (dc.readyState !== "open") return false;
        dc.send(JSON.stringify({ t: partType, id, i, n: parts.length, d: parts[i] }));
      }
      return true;
    } catch {
      return false;
    }
  }

  /** Send a message to every connected device. Returns how many channels took it. */
  async broadcast(msg: DeviceChannelMessage): Promise<number> {
    const results = await Promise.all(this.connectedPeers.map(peer => this.send(peer, msg)));
    return results.filter(Boolean).length;
  }

  /** Stop everything. No callbacks fire after this. */
  close(): void {
    this.closed = true;
    for (const peer of new Set([...this.pcs.keys(), ...this.channels.keys()])) this.cleanup(peer);
    this.cancelOffer();
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.reassembly.clear();
  }

  private state(): DeviceLinkState {
    const peers = this.connectedPeers;
    const settling = [...this.pcs.keys()].some(peer => !this.isConnected(peer));
    const peerNames: Record<string, string> = {};
    for (const [peer, name] of this.peerNames) peerNames[peer] = name;
    return { peers, peerNames, busy: this.pendingOffer !== undefined || settling };
  }

  private emit(): void {
    if (!this.closed) this.handlers.onState?.(this.state());
  }

  private setTimer(key: string, ms: number, fn: () => void): void {
    this.clearTimer(key);
    this.timers.set(key, setTimeout(() => {
      this.timers.delete(key);
      fn();
    }, ms));
  }

  private clearTimer(key: string): void {
    const timer = this.timers.get(key);
    if (timer !== undefined) clearTimeout(timer);
    this.timers.delete(key);
  }

  private createPeer(peer: string): RTCPeerConnection {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    this.pcs.set(peer, pc);
    this.wirePeer(pc, peer);
    return pc;
  }

  private wirePeer(pc: RTCPeerConnection, peer: string): void {
    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      if (state === "connected") {
        this.clearTimer(`${peer}:disconnect`);
      } else if (state === "disconnected") {
        this.setTimer(`${peer}:disconnect`, DISCONNECT_GRACE_MS, () => this.cleanup(peer));
      } else if (state === "failed" || state === "closed") {
        this.cleanup(peer);
      }
    };
  }

  private wireChannel(dc: RTCDataChannel, peer: string): void {
    this.channels.set(peer, dc);
    const onOpen = () => {
      this.clearTimer(`${peer}:connect`);
      this.emit();
    };
    dc.onopen = onOpen;
    dc.onclose = () => this.cleanup(peer);
    dc.onmessage = e => {
      if (typeof e.data === "string") this.receive(peer, e.data);
    };
    // The channel can already be open by the time we wire it (answering side).
    if (dc.readyState === "open") onOpen();
  }

  private receive(peer: string, text: string): void {
    const msg = parseWireMessage(text);
    if (!msg) return;
    if (msg.t === "done") {
      this.handlers.onMessage?.(peer, { t: "done" });
      return;
    }
    if (msg.t === "request") {
      this.handlers.onMessage?.(peer, { t: "request" });
      return;
    }
    if (msg.t === "live-ask") {
      this.handlers.onMessage?.(peer, { t: "live-ask" });
      return;
    }
    if (msg.t === "claim") {
      this.handlers.onMessage?.(peer, { t: "claim", active: msg.active });
      return;
    }
    const key = reassemblyKey(peer, msg.t);
    let entry = this.reassembly.get(key);
    if (!entry || entry.id !== msg.id || entry.n !== msg.n) {
      entry = { kind: msg.t, id: msg.id, n: msg.n, parts: new Array<string | undefined>(msg.n), received: 0 };
      this.reassembly.set(key, entry);
      this.setTimer(`${key}:reassemble`, REASSEMBLY_TIMEOUT_MS, () => {
        if (this.reassembly.get(key) === entry) this.reassembly.delete(key);
      });
    }
    if (entry.parts[msg.i] === undefined) {
      entry.parts[msg.i] = msg.d;
      entry.received++;
    }
    if (entry.received < entry.n) return;
    this.clearTimer(`${key}:reassemble`);
    this.reassembly.delete(key);
    const body = entry.parts.join("");
    this.handlers.onMessage?.(peer, msg.t === "live-part" ? { t: "live", body } : { t: "snapshot", body });
  }

  private cleanup(peer: string): void {
    this.clearTimer(`${peer}:connect`);
    this.clearTimer(`${peer}:disconnect`);
    this.peerNames.delete(peer);
    for (const kind of ["part", "live-part"] as const) {
      const key = reassemblyKey(peer, kind);
      this.clearTimer(`${key}:reassemble`);
      this.reassembly.delete(key);
    }

    // Detach handlers before closing, so closing does not call back into cleanup.
    const dc = this.channels.get(peer);
    this.channels.delete(peer);
    if (dc) {
      dc.onopen = null;
      dc.onclose = null;
      dc.onmessage = null;
      try { dc.close(); } catch { /* already closed */ }
    }
    const pc = this.pcs.get(peer);
    this.pcs.delete(peer);
    if (pc) {
      pc.onconnectionstatechange = null;
      pc.ondatachannel = null;
      try { pc.close(); } catch { /* already closed */ }
    }
    this.emit();
  }
}

function waitForIce(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise<void>(resolve => {
    const timeout = setTimeout(resolve, ICE_GATHER_TIMEOUT_MS);
    pc.addEventListener("icegatheringstatechange", () => {
      if (pc.iceGatheringState === "complete") {
        clearTimeout(timeout);
        resolve();
      }
    }, { once: true });
  });
}
