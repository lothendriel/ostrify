/**
 * WebRTC link between two of the same account's devices, used to copy a snapshot without a relay
 * carrying the data. Signaling (SDP and ICE) travels as ephemeral Nostr events, encrypted with NIP-44
 * to the account's own pubkey, so only that account's signer can read them.
 *
 * Only the snapshot travels over the DataChannel. The Nostr path ("Send this browser's state") stays
 * as the fallback when WebRTC cannot connect.
 */

/** Ephemeral kind for device-link signaling. Distinct from the party-room signal kind (27392). */
export const DEVICE_SIGNAL_KIND = 27394;

/** Label for the single DataChannel that carries the snapshot. */
export const DEVICE_CHANNEL_LABEL = "ostrify-device-sync";

/** One SDP or ICE message. Same shape as the room mesh signal. */
export interface DeviceSignal {
  kind: "offer" | "answer" | "ice";
  data: string;
}

/** Signaling payload, sent to the account's own pubkey. `from` is the sending device's ID. */
export interface DeviceSignalPayload {
  from: string;
  sig: DeviceSignal;
}

/** Parse a decrypted signaling payload. Returns undefined if malformed. */
export function parseDeviceSignal(value: unknown): DeviceSignalPayload | undefined {
  if (!value || typeof value !== "object") return undefined;
  const payload = value as Record<string, unknown>;
  if (typeof payload.from !== "string" || payload.from.length === 0 || payload.from.length > 128) return undefined;
  const sig = payload.sig as Record<string, unknown> | undefined;
  if (!sig || typeof sig.kind !== "string" || typeof sig.data !== "string") return undefined;
  if (!["offer", "answer", "ice"].includes(sig.kind)) return undefined;
  return { from: payload.from, sig: { kind: sig.kind as DeviceSignal["kind"], data: sig.data } };
}

/** Messages over the DataChannel. The snapshot is sent as one JSON string. */
export type DeviceChannelMessage = { t: "snapshot"; body: string } | { t: "done" };

/** Largest snapshot body we will accept over the channel. Matches the Nostr path's size limit, plus headroom. */
export const MAX_CHANNEL_BODY_CHARS = 64_000;

export function parseChannelMessage(text: string): DeviceChannelMessage | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== "object") return undefined;
  const msg = value as Record<string, unknown>;
  if (msg.t === "done") return { t: "done" };
  if (msg.t === "snapshot" && typeof msg.body === "string" && msg.body.length <= MAX_CHANNEL_BODY_CHARS) {
    return { t: "snapshot", body: msg.body };
  }
  return undefined;
}

const ICE_GATHER_TIMEOUT_MS = 3_000;

export interface DeviceLinkHandlers {
  /** A device's channel opened or closed. `peer` is that device's ID. */
  onPeer?: (peer: string, connected: boolean) => void;
  onMessage?: (from: string, msg: DeviceChannelMessage) => void;
}

/**
 * A live WebRTC link between two of this account's browsers.
 *
 * `connect()` broadcasts an offer as a single signal; the other browser answers, and the DataChannel
 * opens. Both sides can send a snapshot over the channel. If both browsers press connect at once, the
 * higher device ID yields and answers the lower one's offer.
 */
export class DeviceLink {
  private pcs = new Map<string, RTCPeerConnection>();
  private channels = new Map<string, RTCDataChannel>();
  private pendingIce = new Map<string, RTCIceCandidateInit[]>();
  /** Our own broadcast offer, before any device has answered it. */
  private pendingOffer: { pc: RTCPeerConnection; dc: RTCDataChannel } | undefined;
  /** Set by the caller so the link can send signaling messages through Nostr. */
  onSignal?: (sig: DeviceSignal) => void;
  handlers: DeviceLinkHandlers;

  constructor(
    private selfId: string,
    handlers: DeviceLinkHandlers,
    private iceServers: RTCIceServer[] = [{ urls: "stun:stun.l.google.com:19302" }],
  ) {
    this.handlers = handlers;
  }

  /** Device IDs with an open channel. */
  get connectedPeers(): string[] {
    return [...this.channels].filter(([, dc]) => dc.readyState === "open").map(([peer]) => peer);
  }

  isConnected(peer: string): boolean {
    return this.channels.get(peer)?.readyState === "open";
  }

  /** Broadcast an offer and wait for another browser of this account to answer. */
  async connect(): Promise<void> {
    if (this.pendingOffer || this.pcs.size > 0 || !this.onSignal) return;
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const dc = pc.createDataChannel(DEVICE_CHANNEL_LABEL, { ordered: true });
    this.pendingOffer = { pc, dc };
    try {
      await pc.setLocalDescription(await pc.createOffer());
      await waitForIce(pc);
      // The other side could have answered or cancelled while we gathered.
      if (this.pendingOffer?.pc !== pc) return;
      this.onSignal({ kind: "offer", data: btoa(pc.localDescription?.sdp ?? "") });
    } catch (err) {
      console.warn("[deviceRtc] offer failed", err);
      if (this.pendingOffer?.pc === pc) {
        this.pendingOffer = undefined;
        try { pc.close(); } catch { /* already closed */ }
      }
    }
  }

  async handleSignal(from: string, sig: DeviceSignal): Promise<void> {
    if (!this.onSignal || from === this.selfId) return;

    if (sig.kind === "offer") {
      // Both sides offered at once: the higher device ID yields and answers.
      if (this.pendingOffer && this.selfId < from) return;
      if (this.pendingOffer) this.cancelOffer();
      let pc = this.pcs.get(from);
      if (!pc) {
        pc = this.createPeer(from);
        pc.ondatachannel = e => this.wireChannel(e.channel, from);
      }
      try {
        await pc.setRemoteDescription({ type: "offer", sdp: atob(sig.data) });
        await this.flushPendingIce(pc, from);
        await pc.setLocalDescription(await pc.createAnswer());
        await waitForIce(pc);
        this.onSignal({ kind: "answer", data: btoa(pc.localDescription?.sdp ?? "") });
      } catch (err) {
        console.warn("[deviceRtc] answer failed", err);
        this.cleanup(from);
      }
    } else if (sig.kind === "answer") {
      if (this.pcs.has(from)) return;
      const pending = this.pendingOffer;
      if (!pending) return;
      const { pc, dc } = pending;
      this.pendingOffer = undefined;
      this.pcs.set(from, pc);
      this.wirePeer(pc, from);
      this.wireChannel(dc, from);
      try {
        await pc.setRemoteDescription({ type: "answer", sdp: atob(sig.data) });
        await this.flushPendingIce(pc, from);
      } catch (err) {
        console.warn("[deviceRtc] setRemoteDescription(answer) failed", err);
        this.cleanup(from);
      }
    } else if (sig.kind === "ice") {
      const candidate = safeParseCandidate(sig.data);
      if (!candidate) return;
      const pc = this.pcs.get(from);
      if (!pc || !pc.remoteDescription) {
        const list = this.pendingIce.get(from) ?? [];
        list.push(candidate);
        this.pendingIce.set(from, list);
        return;
      }
      try {
        await pc.addIceCandidate(candidate);
      } catch {
        // Ignore malformed candidates.
      }
    }
  }

  /** Send a message to one connected device. */
  send(peer: string, msg: DeviceChannelMessage): boolean {
    const dc = this.channels.get(peer);
    if (dc?.readyState !== "open") return false;
    try {
      dc.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  /** Send a message to every connected device. Returns how many channels took it. */
  broadcast(msg: DeviceChannelMessage): number {
    return this.connectedPeers.filter(peer => this.send(peer, msg)).length;
  }

  close(): void {
    for (const peer of [...this.pcs.keys()]) this.cleanup(peer);
    this.cancelOffer();
    this.pcs.clear();
    this.channels.clear();
    this.pendingIce.clear();
  }

  private cancelOffer(): void {
    if (!this.pendingOffer) return;
    try { this.pendingOffer.pc.close(); } catch { /* already closed */ }
    this.pendingOffer = undefined;
  }

  private createPeer(peer: string): RTCPeerConnection {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    this.pcs.set(peer, pc);
    this.wirePeer(pc, peer);
    return pc;
  }

  private wirePeer(pc: RTCPeerConnection, peer: string): void {
    pc.onicecandidate = e => {
      if (e.candidate && this.onSignal) {
        this.onSignal({ kind: "ice", data: btoa(JSON.stringify(e.candidate.toJSON())) });
      }
    };
    pc.onconnectionstatechange = () => {
      if (["failed", "closed"].includes(pc.connectionState)) {
        this.handlers.onPeer?.(peer, false);
        this.cleanup(peer);
      }
    };
  }

  private wireChannel(dc: RTCDataChannel, peer: string): void {
    this.channels.set(peer, dc);
    dc.onopen = () => this.handlers.onPeer?.(peer, true);
    dc.onclose = () => {
      this.handlers.onPeer?.(peer, false);
      this.cleanup(peer);
    };
    dc.onmessage = e => {
      if (typeof e.data !== "string") return;
      const msg = parseChannelMessage(e.data);
      if (msg) this.handlers.onMessage?.(peer, msg);
    };
  }

  private async flushPendingIce(pc: RTCPeerConnection, peer: string): Promise<void> {
    const list = this.pendingIce.get(peer);
    if (!list) return;
    this.pendingIce.delete(peer);
    for (const candidate of list) {
      try { await pc.addIceCandidate(candidate); } catch { /* ignore */ }
    }
  }

  private cleanup(peer: string): void {
    const pc = this.pcs.get(peer);
    if (pc) {
      try { pc.close(); } catch { /* already closed */ }
      this.pcs.delete(peer);
    }
    const dc = this.channels.get(peer);
    if (dc) {
      try { dc.close(); } catch { /* already closed */ }
      this.channels.delete(peer);
    }
    this.pendingIce.delete(peer);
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

function safeParseCandidate(data: string): RTCIceCandidateInit | undefined {
  try {
    const value: unknown = JSON.parse(atob(data));
    return value && typeof value === "object" ? value as RTCIceCandidateInit : undefined;
  } catch {
    return undefined;
  }
}
