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
 * Signer cost: typically an offer and an answer per peer join, plus extra events only for ICE
 * candidates gathered after the offer or answer is sent, then zero for the rest of the session.
 * Compare to ~80 presence beats + ~30 playback heartbeats per hour per member on the Nostr path.
 */

/** A single SDP or ICE message exchanged over Nostr signaling. */
export interface RtcSignal {
  /** "offer" | "answer" | "ice" */
  kind: "offer" | "answer" | "ice";
  /** SDP string (offer/answer) or base64 ICE candidate JSON (ice). */
  data: string;
}

/** A chat message crosses the mesh as its full signed Nostr event, verified on arrival like a relay copy. */
export type RoomMeshChatEvent = NostrEventLike;

/** The minimum shape of a signed Nostr event that the mesh carries. */
export interface NostrEventLike {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

/** Messages that travel over the DataChannel. */
export type RoomMeshMessage =
  | { t: "playback"; payload: RoomPlaybackPayload }
  | { t: "queue"; version: number; queue: unknown[]; updatedAt: number }
  | { t: "presence"; pubkey: string; at: number; leaving?: boolean; request?: boolean; ttl?: number }
  | { t: "reaction"; pubkey: string; emoji: RoomReactionEmoji; trackKey: string; at: number }
  | { t: "vote"; pubkey: string; trackKey: string; at: number }
  | { t: "chat"; event: RoomMeshChatEvent }
  | { t: "collab-op"; event: RoomMeshChatEvent }
  | { t: "collab-presence"; pubkey: string; at: number; trackId: string | null; leaving?: boolean }
  | { t: "friend-status"; event: NostrEventLike | null }
  | { t: "friend-invite"; invite: unknown }
  | { t: "ping"; id: number; sentAt: number }
  | { t: "pong"; id: number; sentAt: number; at: number };

const LIVE_ROOM_MESSAGE_TYPES = new Set<string>(["playback", "queue", "presence", "reaction", "vote"]);

/** Shape check for an ephemeral live message that may travel over the encrypted Worker room. */
export function isRoomLiveMessage(value: unknown): value is RoomMeshMessage {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const msg = value as Record<string, unknown>;
  return typeof msg.t === "string" && LIVE_ROOM_MESSAGE_TYPES.has(msg.t);
}

/**
 * Shape check for a signed Nostr event received over the mesh. This does NOT prove authorship: the
 * caller must also run `verifyEvent` (signature and id) and check its kind and tags before trusting it.
 */
export function parseMeshEvent(value: unknown): NostrEventLike | undefined {
  if (!value || typeof value !== "object") return undefined;
  const e = value as Record<string, unknown>;
  if (typeof e.id !== "string" || !/^[0-9a-f]{64}$/.test(e.id)) return undefined;
  if (typeof e.pubkey !== "string" || !/^[0-9a-f]{64}$/.test(e.pubkey)) return undefined;
  if (typeof e.sig !== "string" || !/^[0-9a-f]{128}$/.test(e.sig)) return undefined;
  if (typeof e.created_at !== "number" || !Number.isFinite(e.created_at)) return undefined;
  if (typeof e.kind !== "number") return undefined;
  if (typeof e.content !== "string" || e.content.length > 16_384) return undefined;
  if (!Array.isArray(e.tags) || e.tags.length > 50 || !e.tags.every(t => Array.isArray(t) && t.every(x => typeof x === "string"))) return undefined;
  return { id: e.id, pubkey: e.pubkey, created_at: e.created_at, kind: e.kind, tags: e.tags as string[][], content: e.content, sig: e.sig };
}

/** Shape check for a chat event received over the mesh. Same rules as any other signed event. */
export function parseRoomChatEvent(value: unknown): RoomMeshChatEvent | undefined {
  return parseMeshEvent(value);
}

/**
 * Decide whether a chat event that arrived over the mesh may be shown. It must be a well-formed,
 * validly signed kind-1311 chat event tagged with this room's address. The caller still decrypts it
 * with the room key. `verify` is injected so tests can run without real crypto.
 */
export function acceptMeshChatEvent(
  value: unknown,
  roomAddress: string,
  chatKind: number,
  verify: (event: RoomMeshChatEvent) => boolean,
): RoomMeshChatEvent | undefined {
  const event = parseRoomChatEvent(value);
  if (!event || event.kind !== chatKind) return undefined;
  if (!event.tags.some(tag => tag[0] === "a" && tag[1] === roomAddress)) return undefined;
  if (!verify(event)) return undefined;
  return event;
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

/** How long a clock sample stays useful before it is dropped. */
export const CLOCK_SAMPLE_WINDOW_MS = 120_000;
/** Most clock samples kept per peer. */
export const CLOCK_SAMPLE_MAX = 10;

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
  /**
   * Peers whose current offer or answer has been sent. Both descriptions wait for ICE gathering, so
   * they already carry every candidate gathered before sending. Candidates emitted after this point
   * are trickled separately.
   */
  private descriptionSent = new Set<string>();

  /** Best clock-offset sample per peer: that peer's clock minus this device's clock. */
  private offsets = new Map<string, { offset: number; rtt: number; at: number }[]>();
  /** Pings we sent and are waiting on, per peer: id -> the time we sent it. A pong must match one of these. */
  private outstanding = new Map<string, Map<number, number>>();
  private nextPingId = 1;

  /** This device's estimate of `peer`'s clock minus its own, in milliseconds. Undefined until a pong arrives. */
  offset(peer: string): number | undefined {
    const samples = this.offsets.get(peer);
    if (!samples?.length) return undefined;
    // The lowest-RTT sample in the recent window is the most accurate one. Old samples age out,
    // so the estimate follows clock drift rather than locking to the first good measurement.
    const now = Date.now();
    const fresh = samples.filter(sample => now - sample.at <= CLOCK_SAMPLE_WINDOW_MS);
    if (!fresh.length) return undefined;
    return fresh.reduce((best, sample) => (sample.rtt < best.rtt ? sample : best)).offset;
  }

  /** Ping every connected peer, so the clock estimate stays fresh and a reconnected peer gets one. */
  pingAll(): void {
    for (const [peer, dc] of this.channels) {
      if (dc.readyState === "open") this.ping(peer);
    }
  }

  private ping(peer: string): void {
    const id = this.nextPingId++;
    const sentAt = Date.now();
    let pending = this.outstanding.get(peer);
    if (!pending) {
      pending = new Map();
      this.outstanding.set(peer, pending);
    }
    pending.set(id, sentAt);
    // Forget pings that never got an answer, so the map stays small.
    if (pending.size > 20) pending.delete(pending.keys().next().value as number);
    this.send(peer, { t: "ping", id, sentAt });
  }

  /**
   * Send an ICE candidate. If the peer has no PeerConnection yet (an early candidate from the other
   * side), hold it until `handleSignal` creates one. Candidates gathered before our offer or answer
   * goes out are already inside its SDP, so those are not sent as separate signals: each Nostr
   * signal is a signer request for a remote signer.
   */
  private sendIce(peer: string, candidate: RTCIceCandidate): void {
    if (!this.onSignal) return;
    if (!this.descriptionSent.has(peer)) return;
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
    this.descriptionSent.delete(peer);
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
      const sdp = pc.localDescription?.sdp ?? "";
      this.descriptionSent.add(peer);
      this.onSignal!(peer, { kind: "offer", data: btoa(sdp) });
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
        this.descriptionSent.delete(peer);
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
        const sdp = pc.localDescription?.sdp ?? "";
        this.descriptionSent.add(peer);
        this.onSignal!(peer, { kind: "answer", data: btoa(sdp) });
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
          const pending = this.outstanding.get(peer);
          // Accept only an answer to a ping we actually sent, and only once, with the send time we recorded.
          const sentAt = pending?.get(msg.id);
          if (sentAt === undefined || sentAt !== msg.sentAt) return;
          pending?.delete(msg.id);
          if (typeof msg.at !== "number") return;
          const receivedAt = Date.now();
          const sample = computeClockOffset({ sentAt, at: msg.at, receivedAt });
          if (!sample) return;
          const samples = this.offsets.get(peer) ?? [];
          samples.push({ ...sample, at: receivedAt });
          // Keep only the recent window; older samples are dropped so drift is corrected.
          this.offsets.set(peer, samples.filter(item => receivedAt - item.at <= CLOCK_SAMPLE_WINDOW_MS).slice(-CLOCK_SAMPLE_MAX));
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
    this.descriptionSent.delete(peer);
    this.pendingIce.delete(peer);
    this.offsets.delete(peer);
    this.outstanding.delete(peer);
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
