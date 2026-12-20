import type { RoomPlaybackPayload } from "@/hooks/useListeningRoomPlayback";
import type { ListeningRoom } from "@/hooks/useListeningRooms";
import type { RoomReactionEmoji } from "@/lib/listeningRoom";

/** Longest chat message that may cross the mesh, matching the room chat limit. */
export const ROOM_CHAT_MAX_LENGTH = 500;

/**
 * WebRTC mesh for a party room's live state.
 *
 * Members who are both online talk directly over RTCDataChannel. Nostr relays carry only the
 * one-time SDP/ICE signaling needed to establish each peer connection, then stay out of the way.
 * The room record (kind 30311) remains the durable copy for late joiners and offline members.
 *
 * Signer cost: ~4-6 ephemeral events per peer join (offer + answer + ICE candidates), then zero
 * for the rest of the session. Compare to ~80 presence beats + ~30 playback heartbeats per hour
 * per member on the Nostr path.
 */

/** A single SDP or ICE message exchanged over Nostr signaling. */
export interface RtcSignal {
  /** "offer" | "answer" | "ice" */
  kind: "offer" | "answer" | "ice";
  /** SDP string (offer/answer) or base64 ICE candidate JSON (ice). */
  data: string;
}

/** A chat message as it crosses the mesh. `id` is the signed Nostr event id, so the relay copy dedupes against it. */
export interface RoomMeshChatMessage {
  id: string;
  pubkey: string;
  createdAt: number;
  text: string;
  image?: string;
}

/** Messages that travel over the DataChannel. */
export type RoomMeshMessage =
  | { t: "playback"; payload: RoomPlaybackPayload }
  | { t: "queue"; version: number; queue: unknown[]; updatedAt: number }
  | { t: "presence"; pubkey: string; at: number; leaving?: boolean }
  | { t: "reaction"; pubkey: string; emoji: RoomReactionEmoji; trackKey: string; at: number }
  | { t: "chat"; message: RoomMeshChatMessage }
  | { t: "ping"; id: number; sentAt: number }
  | { t: "pong"; id: number; sentAt: number; at: number };

/** Only https images of sane length are allowed through, matching the room chat rules. */
function safeImageUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.href.length > 2048) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

/** Validate a chat message received over the mesh. Undefined when anything is off. */
export function parseRoomChatMessage(value: unknown): RoomMeshChatMessage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const item = value as Record<string, unknown>;
  if (typeof item.id !== "string" || item.id.length === 0 || item.id.length > 128) return undefined;
  if (typeof item.pubkey !== "string" || !/^[0-9a-f]{64}$/.test(item.pubkey)) return undefined;
  if (typeof item.createdAt !== "number" || !Number.isFinite(item.createdAt)) return undefined;
  if (typeof item.text !== "string" || item.text.length > ROOM_CHAT_MAX_LENGTH) return undefined;
  const image = item.image === undefined ? undefined : safeImageUrl(item.image);
  if (item.image !== undefined && image === undefined) return undefined;
  if (!item.text && !image) return undefined;
  return { id: item.id, pubkey: item.pubkey, createdAt: item.createdAt, text: item.text, ...(image ? { image } : {}) };
}

/**
 * Clock offset between two peers from one ping/pong round trip. Times are in milliseconds:
 * `sentAt` and `receivedAt` on the pinging side's clock, `at` on the answering side's clock.
 * Returns the answering side's clock minus the pinging side's clock, and the round-trip time.
 * Undefined when the numbers cannot be a real exchange.
 */
export function computeClockOffset(times: { sentAt: number; at: number; receivedAt: number }): { offset: number; rtt: number } | undefined {
  const { sentAt, at, receivedAt } = times;
  if (![sentAt, at, receivedAt].every(Number.isFinite)) return undefined;
  const rtt = receivedAt - sentAt;
  if (rtt < 0 || rtt > 60_000) return undefined;
  return { offset: at - (sentAt + receivedAt) / 2, rtt };
}

/** Where each role's room lives. Page beats the host session, which beats a followed room. */
export const MESH_ROOM_PRIORITY = ["page", "host", "member"] as const;
export type MeshRoomOwner = (typeof MESH_ROOM_PRIORITY)[number];

/**
 * The room one account's single mesh should serve: the open room page if there is one, else the
 * host's sharing session, else the room the member is following. Closed rooms are skipped.
 */
export function pickActiveMeshRoom(rooms: Partial<Record<MeshRoomOwner, ListeningRoom | undefined>>): ListeningRoom | undefined {
  for (const owner of MESH_ROOM_PRIORITY) {
    const room = rooms[owner];
    if (room && !room.closed) return room;
  }
  return undefined;
}

/** Callbacks the hook provides to receive mesh traffic. */
export interface RoomMeshHandlers {
  onMessage?: (from: string, msg: RoomMeshMessage) => void;
  onPeer?: (pubkey: string, connected: boolean) => void;
}

const DATA_CHANNEL_LABEL = "ostrify-room";
const ICE_GATHER_TIMEOUT_MS = 3_000;

/**
 * One mesh per room. Manages RTCPeerConnection instances for every other member.
 *
 * Glare handling: when two peers offer simultaneously, the "polite" peer (lower pubkey) yields
 * and waits for the other's answer. This is the standard WebRTC pattern and works for rooms up
 * to ~10 members; larger rooms would need a star topology instead.
 */
export class RoomMesh {
  private pcs = new Map<string, RTCPeerConnection>();
  private channels = new Map<string, RTCDataChannel>();
  handlers: RoomMeshHandlers;
  private selfPubkey: string;
  private makingOffer = new Set<string>();
  private ignoreOffer = new Set<string>();
  /** Set by the hook so the mesh can send signaling messages back through Nostr. */
  onSignal?: (peer: string, sig: RtcSignal) => void;

  constructor(
    handlers: RoomMeshHandlers,
    selfPubkey: string,
    private iceServers: RTCIceServer[] = [{ urls: "stun:stun.l.google.com:19302" }],
  ) {
    this.handlers = handlers;
    this.selfPubkey = selfPubkey;
  }

  /** Number of peers with an open DataChannel. */
  get peerCount(): number {
    let count = 0;
    for (const dc of this.channels.values()) if (dc.readyState === "open") count++;
    return count;
  }

  /** Whether a specific peer's channel is open. */
  isConnected(peer: string): boolean {
    return this.channels.get(peer)?.readyState === "open";
  }

  /** ICE candidates gathered before the other side's offer or answer can be applied. Flushed after each signal. */
  private pendingIce = new Map<string, RTCIceCandidateInit[]>();

  /** Best clock-offset sample per peer: that peer's clock minus this device's clock. */
  private offsets = new Map<string, { offset: number; rtt: number }>();
  private nextPingId = 1;

  /** This device's estimate of `peer`'s clock minus its own, in milliseconds. Undefined until a pong arrives. */
  offset(peer: string): number | undefined {
    return this.offsets.get(peer)?.offset;
  }

  /** Ping every connected peer, so the clock estimate stays fresh and a reconnected peer gets one. */
  pingAll(): void {
    for (const [peer, dc] of this.channels) {
      if (dc.readyState === "open") this.ping(peer);
    }
  }

  private ping(peer: string): void {
    this.send(peer, { t: "ping", id: this.nextPingId++, sentAt: Date.now() });
  }

  /**
   * Send an ICE candidate. If the peer has no PeerConnection yet (an early candidate from the other
   * side), hold it until `handleSignal` creates one. Candidates are tiny and a burst of them costs
   * one Nostr event each, so they are sent as they arrive once a connection exists.
   */
  private sendIce(peer: string, candidate: RTCIceCandidate): void {
    if (!this.onSignal) return;
    if (!this.pcs.has(peer)) {
      const list = this.pendingIce.get(peer) ?? [];
      list.push(candidate.toJSON());
      this.pendingIce.set(peer, list);
      return;
    }
    this.onSignal(peer, { kind: "ice", data: btoa(JSON.stringify(candidate.toJSON())) });
  }

  /** Send every candidate held back for this peer, now that a connection exists. */
  private flushIce(peer: string): void {
    const pc = this.pcs.get(peer);
    const list = this.pendingIce.get(peer);
    if (!pc || !list || !this.onSignal) return;
    this.pendingIce.delete(peer);
    for (const candidate of list) {
      this.onSignal(peer, { kind: "ice", data: btoa(JSON.stringify(candidate)) });
    }
  }

  /**
   * Initiate a connection to `peer`. Sends an offer through `onSignal`.
   * The caller must set `mesh.onSignal` before calling this.
   */
  async connect(peer: string): Promise<void> {
    if (this.pcs.has(peer) || peer === this.selfPubkey || !this.onSignal) return;
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    this.pcs.set(peer, pc);
    this.makingOffer.add(peer);

    pc.onicecandidate = e => {
      if (e.candidate) this.sendIce(peer, e.candidate);
    };

    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      if (state === "connected") {
        this.handlers.onPeer?.(peer, true);
      } else if (["failed", "closed", "disconnected"].includes(state)) {
        this.handlers.onPeer?.(peer, false);
        this.cleanup(peer);
      }
    };

    const dc = pc.createDataChannel(DATA_CHANNEL_LABEL, { ordered: true });
    this.wireChannel(dc, peer);

    try {
      await pc.setLocalDescription(await pc.createOffer());
      // Wait for ICE gathering to complete (or timeout) so the offer includes all candidates.
      if (pc.iceGatheringState !== "complete") {
        await new Promise<void>(resolve => {
          const timeout = setTimeout(resolve, ICE_GATHER_TIMEOUT_MS);
          pc.addEventListener("icegatheringstatechange", () => {
            if (pc.iceGatheringState === "complete") {
              clearTimeout(timeout);
              resolve();
            }
          }, { once: true });
        });
      }
      this.onSignal!(peer, { kind: "offer", data: btoa(pc.localDescription?.sdp ?? "") });
      this.flushIce(peer);
    } catch (err) {
      console.warn("[roomRtc] offer failed for", peer, err);
      this.cleanup(peer);
    } finally {
      this.makingOffer.delete(peer);
    }
  }

  /** Handle an incoming signal from `peer`. */
  async handleSignal(peer: string, sig: RtcSignal): Promise<void> {
    if (!this.onSignal) return;
    const polite = this.selfPubkey < peer;
    let pc = this.pcs.get(peer);

    if (sig.kind === "offer") {
      const offerCollision = this.makingOffer.has(peer) || pc?.signalingState === "have-local-offer";
      this.ignoreOffer.add(peer);
      if (offerCollision && !polite) return; // impolite peer ignores the offer
      this.ignoreOffer.delete(peer);

      if (!pc) {
        pc = new RTCPeerConnection({ iceServers: this.iceServers });
        this.pcs.set(peer, pc);
        pc.onicecandidate = e => {
          if (e.candidate) this.sendIce(peer, e.candidate);
        };
        pc.onconnectionstatechange = () => {
          const state = pc!.connectionState;
          if (state === "connected") {
            this.handlers.onPeer?.(peer, true);
          } else if (["failed", "closed", "disconnected"].includes(state)) {
            this.handlers.onPeer?.(peer, false);
            this.cleanup(peer);
          }
        };
        pc.ondatachannel = e => {
          this.wireChannel(e.channel, peer);
        };
      }

      try {
        await pc.setRemoteDescription({ type: "offer", sdp: atob(sig.data) });
        await pc.setLocalDescription(await pc.createAnswer());
        if (pc.iceGatheringState !== "complete") {
          await new Promise<void>(resolve => {
            const timeout = setTimeout(resolve, ICE_GATHER_TIMEOUT_MS);
            pc!.addEventListener("icegatheringstatechange", () => {
              if (pc!.iceGatheringState === "complete") {
                clearTimeout(timeout);
                resolve();
              }
            }, { once: true });
          });
        }
        this.onSignal!(peer, { kind: "answer", data: btoa(pc.localDescription?.sdp ?? "") });
        this.flushIce(peer);
      } catch (err) {
        console.warn("[roomRtc] answer failed for", peer, err);
      }
    } else if (sig.kind === "answer") {
      const pc = this.pcs.get(peer);
      if (!pc) return;
      try {
        await pc.setRemoteDescription({ type: "answer", sdp: atob(sig.data) });
      } catch (err) {
        console.warn("[roomRtc] setRemoteDescription(answer) failed", err);
      }
    } else if (sig.kind === "ice") {
      const pc = this.pcs.get(peer);
      if (!pc) {
        // A candidate can arrive before the offer that would have created this connection.
        const candidate = JSON.parse(atob(sig.data));
        const list = this.pendingIce.get(peer) ?? [];
        list.push(candidate);
        this.pendingIce.set(peer, list);
        return;
      }
      try {
        const candidate = JSON.parse(atob(sig.data));
        await pc.addIceCandidate(candidate);
      } catch {
        // Ignore malformed candidates
      }
    }
  }

  /** Send a message to a specific peer. No-op if not connected. */
  send(peer: string, msg: RoomMeshMessage): void {
    const dc = this.channels.get(peer);
    if (dc?.readyState === "open") {
      try {
        dc.send(JSON.stringify(msg));
      } catch {
        // Channel closed between check and send
      }
    }
  }

  /** Set the message handler. Called by the hook when it wants to receive mesh traffic. */
  set onMessage(handler: ((from: string, msg: RoomMeshMessage) => void) | undefined) {
    this.handlers.onMessage = handler;
  }

  /** Get the current message handler. */
  get onMessage(): ((from: string, msg: RoomMeshMessage) => void) | undefined {
    return this.handlers.onMessage;
  }

  /** Broadcast to all connected peers except `except`. */
  broadcast(msg: RoomMeshMessage, except?: string): void {
    for (const [peer, dc] of this.channels) {
      if (peer !== except && dc.readyState === "open") {
        try {
          dc.send(JSON.stringify(msg));
        } catch {
          // ignore
        }
      }
    }
  }

  /** Close all connections and clean up. */
  close(): void {
    for (const peer of [...this.pcs.keys()]) this.cleanup(peer);
    this.pcs.clear();
    this.channels.clear();
  }

  private wireChannel(dc: RTCDataChannel, peer: string): void {
    this.channels.set(peer, dc);
    dc.onopen = () => {
      this.handlers.onPeer?.(peer, true);
      // Start measuring the clock offset as soon as the channel is up.
      this.ping(peer);
    };
    dc.onclose = () => {
      this.handlers.onPeer?.(peer, false);
      this.cleanup(peer);
    };
    dc.onmessage = e => {
      try {
        const msg = JSON.parse(e.data) as RoomMeshMessage;
        // Clock pings are answered and timed here; listeners never see them.
        if (msg.t === "ping") {
          if (typeof msg.id === "number" && typeof msg.sentAt === "number") {
            this.send(peer, { t: "pong", id: msg.id, sentAt: msg.sentAt, at: Date.now() });
          }
          return;
        }
        if (msg.t === "pong") {
          if (typeof msg.id === "number" && typeof msg.sentAt === "number" && typeof msg.at === "number") {
            const sample = computeClockOffset({ sentAt: msg.sentAt, at: msg.at, receivedAt: Date.now() });
            const previous = this.offsets.get(peer);
            // Keep the sample with the smallest round trip; a slower one is more likely to be skewed.
            if (sample && (!previous || sample.rtt <= previous.rtt)) this.offsets.set(peer, sample);
          }
          return;
        }
        this.handlers.onMessage?.(peer, msg);
      } catch {
        // Malformed message
      }
    };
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
    this.makingOffer.delete(peer);
    this.ignoreOffer.delete(peer);
    this.pendingIce.delete(peer);
    this.offsets.delete(peer);
  }
}

/**
 * Signal payload carried inside the encrypted Nostr event.
 * The `from` field lets the receiver know which member sent it.
 */
export interface RoomSignalPayload {
  from: string;
  sig: RtcSignal;
}

/** Parse a decrypted signaling payload. Returns undefined if malformed. */
export function parseRoomSignal(value: unknown): RoomSignalPayload | undefined {
  if (!value || typeof value !== "object") return undefined;
  const payload = value as Record<string, unknown>;
  if (typeof payload.from !== "string" || payload.from.length !== 64) return undefined;
  const sig = payload.sig as Record<string, unknown> | undefined;
  if (!sig || typeof sig.kind !== "string" || typeof sig.data !== "string") return undefined;
  if (!["offer", "answer", "ice"].includes(sig.kind)) return undefined;
  return { from: payload.from, sig: { kind: sig.kind as RtcSignal["kind"], data: sig.data } };
}
