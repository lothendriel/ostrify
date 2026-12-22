import { DeviceLink, type DeviceChannelMessage } from "@/lib/deviceRtc";
import { DeviceSignalClient } from "@/lib/deviceSignalClient";
import {
  createPairingInvite,
  parsePairingToken,
  readPairings,
  removePairing,
  savePairing,
  type DevicePairing,
  type PairingInvite,
} from "@/lib/devicePairings";
import {
  pairingRoomId,
  sanitizeDeviceName,
  type DevicePeerInfo,
  type PairingTokenPayload,
} from "@/lib/deviceSignalProtocol";

export interface LinkSnapshot {
  peers: string[];
  peerNames: Record<string, string>;
  busy: boolean;
}

export interface DevicePairingEvent {
  owner: string;
  pairing: DevicePairing;
  /** The browser that displayed the pairing code sends its state on a new pairing. */
  role: "initiator" | "joiner";
}

export type JoinPairingResult =
  | { ok: true; payload: PairingTokenPayload }
  | { ok: false; reason: string };

type SessionKind = "pairing" | "invite" | "join";

interface RoomSession {
  kind: SessionKind;
  secret: string;
  roomId: string;
  owner: string;
  expectedPeerId?: string;
  expectedPeerName?: string;
  peer?: DevicePeerInfo;
  signaling: DeviceSignalClient;
  link?: DeviceLink;
  linkState: LinkSnapshot;
  saved: boolean;
  expiryTimer?: ReturnType<typeof setTimeout>;
}

const EMPTY_SNAPSHOT: LinkSnapshot = { peers: [], peerNames: {}, busy: false };

export interface DeviceLinkControllerOptions {
  deviceId: string;
  deviceName: string;
  onState: (state: LinkSnapshot) => void;
  onPairings: (owner: string, pairings: DevicePairing[]) => void;
  onPaired?: (event: DevicePairingEvent) => void;
  onMessage: (from: string, msg: DeviceChannelMessage) => void;
}

/**
 * Owns every active pairwise signaling room and its WebRTC link.
 *
 * Stored pairings reconnect through a fresh Worker room whenever the link is enabled. Pairing
 * invites and joins use the same room machinery and become stored pairings only after their data
 * channel opens, so a failed attempt is not remembered.
 */
export class DeviceLinkController {
  private sessions = new Map<string, RoomSession>();
  private active = false;
  private owner: string | undefined;

  constructor(private options: DeviceLinkControllerOptions) {}

  setEnabled(enabled: boolean, owner: string | undefined): void {
    if (!enabled || !owner) {
      if (!this.active && this.sessions.size === 0) return;
      this.active = false;
      this.owner = undefined;
      this.closeAllSessions();
      this.options.onState(EMPTY_SNAPSHOT);
      return;
    }
    if (this.active && this.owner === owner) return;
    this.closeAllSessions();
    this.active = true;
    this.owner = owner;
    for (const pairing of readPairings(owner)) this.openStoredSession(owner, pairing);
    this.options.onState(EMPTY_SNAPSHOT);
  }

  dispose(): void {
    this.active = false;
    this.owner = undefined;
    this.closeAllSessions();
  }

  createInvite(owner: string): PairingInvite | null {
    if (!this.active || this.owner !== owner) return null;
    for (const session of [...this.sessions.values()]) {
      if (session.kind === "invite" && !session.saved) this.closeSession(session);
    }
    const invite = createPairingInvite({
      owner,
      deviceId: this.options.deviceId,
      deviceName: this.options.deviceName,
    });
    const session = this.openSession({
      kind: "invite",
      owner,
      secret: invite.secret,
      expiresAt: invite.expiresAt,
    });
    if (!session) return null;
    return invite;
  }

  cancelInvite(secret: string): void {
    const session = this.findSessionBySecret(secret);
    if (session && session.kind === "invite" && !session.saved) {
      this.closeSession(session);
      this.emit();
    }
  }

  joinPairing(token: string, owner: string): JoinPairingResult {
    const payload = parsePairingToken(token);
    if (!payload) return { ok: false, reason: "This pairing link is invalid or has expired." };
    if (payload.p !== owner) return { ok: false, reason: "This pairing link belongs to a different account." };
    if (payload.d === this.options.deviceId) return { ok: false, reason: "This is a pairing link from this browser." };
    if (!this.active || this.owner !== owner) return { ok: false, reason: "Linking is not ready yet. Try again." };

    const roomId = pairingRoomId(payload.s);
    const existing = this.sessions.get(roomId);
    if (existing) {
      if (existing.saved || existing.kind === "join") return { ok: true, payload };
      existing.expectedPeerId ??= payload.d;
      existing.expectedPeerName ??= payload.n;
      if (!existing.expiryTimer) this.scheduleExpiry(existing, payload.e);
      return { ok: true, payload };
    }

    const session = this.openSession({
      kind: "join",
      owner,
      secret: payload.s,
      expectedPeerId: payload.d,
      expectedPeerName: payload.n,
      expiresAt: payload.e,
    });
    return session ? { ok: true, payload } : { ok: false, reason: "Linking could not start." };
  }

  leaveJoin(secret: string): void {
    const session = this.findSessionBySecret(secret);
    if (session && session.kind === "join" && !session.saved) {
      this.closeSession(session);
      this.emit();
    }
  }

  unlinkPairing(owner: string, secret: string): DevicePairing[] {
    const next = removePairing(owner, secret);
    const session = this.findSessionBySecret(secret);
    if (session) this.closeSession(session);
    this.options.onPairings(owner, next);
    this.emit();
    return next;
  }

  connect(): void {
    if (!this.active) return;
    for (const session of this.sessions.values()) {
      if (!session.peer || !session.link) continue;
      void session.link.connect();
    }
  }

  cancel(): void {
    for (const session of this.sessions.values()) session.link?.cancel();
  }

  async send(msg: DeviceChannelMessage): Promise<number> {
    if (!this.active) return 0;
    const results = await Promise.all(
      [...this.sessions.values()].map(session => session.link?.broadcast(msg) ?? Promise.resolve(0)),
    );
    return results.reduce((total, count) => total + count, 0);
  }

  async sendTo(peer: string, msg: DeviceChannelMessage): Promise<boolean> {
    if (!this.active) return false;
    for (const session of this.sessions.values()) {
      if (session.link?.isConnected(peer)) return session.link.send(peer, msg);
    }
    return false;
  }

  private openStoredSession(owner: string, pairing: DevicePairing): void {
    const session = this.openSession({
      kind: "pairing",
      owner,
      secret: pairing.secret,
      expectedPeerId: pairing.peerDeviceId,
      expectedPeerName: pairing.peerName,
    });
    if (session) session.saved = true;
  }

  private openSession(options: {
    kind: SessionKind;
    owner: string;
    secret: string;
    expectedPeerId?: string;
    expectedPeerName?: string;
    expiresAt?: number;
  }): RoomSession | undefined {
    if (!this.active || !this.owner || this.owner !== options.owner) return undefined;
    const roomId = pairingRoomId(options.secret);
    const existing = this.sessions.get(roomId);
    if (existing) return existing;

    const session: RoomSession = {
      kind: options.kind,
      secret: options.secret,
      roomId,
      owner: options.owner,
      expectedPeerId: options.expectedPeerId,
      expectedPeerName: options.expectedPeerName,
      signaling: undefined as unknown as DeviceSignalClient,
      linkState: EMPTY_SNAPSHOT,
      saved: false,
    };

    const signaling = new DeviceSignalClient({
      roomId,
      deviceId: this.options.deviceId,
      name: this.options.deviceName,
      events: {
        onWelcome: peers => {
          const peer = peers.find(entry => entry.deviceId !== this.options.deviceId);
          if (peer) this.handlePeerPresent(session, peer);
        },
        onPeerJoined: peer => this.handlePeerPresent(session, peer),
        onPeerLeft: deviceId => this.handlePeerLeft(session, deviceId),
        onOffer: (from, data, name) => this.handleSignal(session, from, "offer", data, name),
        onAnswer: (from, data, name) => this.handleSignal(session, from, "answer", data, name),
      },
    });
    session.signaling = signaling;
    this.sessions.set(roomId, session);
    if (options.expiresAt !== undefined) this.scheduleExpiry(session, options.expiresAt);
    signaling.start();
    return session;
  }

  private scheduleExpiry(session: RoomSession, expiresAt: number): void {
    if (session.expiryTimer !== undefined) clearTimeout(session.expiryTimer);
    const delay = Math.max(0, expiresAt - Date.now());
    session.expiryTimer = setTimeout(() => {
      session.expiryTimer = undefined;
      if (session.saved) return;
      if (this.sessions.get(session.roomId) !== session) return;
      this.closeSession(session);
      this.emit();
    }, Math.min(delay, 2_147_483_647));
  }

  private handlePeerPresent(session: RoomSession, peer: DevicePeerInfo): void {
    if (!this.active || this.sessions.get(session.roomId) !== session) return;
    if (peer.deviceId === this.options.deviceId) return;
    if (session.expectedPeerId && peer.deviceId !== session.expectedPeerId) return;
    if (session.peer && session.peer.deviceId !== peer.deviceId) return;

    const name = sanitizeDeviceName(peer.name) ?? session.expectedPeerName;
    session.peer = { deviceId: peer.deviceId, ...(name ? { name } : {}) };
    const link = this.ensureLink(session);
    if (this.options.deviceId < peer.deviceId) void link.connect();
    this.emit();
  }

  private handlePeerLeft(session: RoomSession, deviceId: string): void {
    if (!this.active || this.sessions.get(session.roomId) !== session) return;
    if (session.peer?.deviceId !== deviceId) return;
    session.peer = undefined;
    if (session.link) {
      session.link.close();
      session.link = undefined;
    }
    session.linkState = EMPTY_SNAPSHOT;
    this.emit();
  }

  private handleSignal(session: RoomSession, from: string, kind: "offer" | "answer", data: string, name?: string): void {
    if (!this.active || this.sessions.get(session.roomId) !== session) return;
    if (from === this.options.deviceId) return;
    if (session.expectedPeerId && from !== session.expectedPeerId) return;
    if (session.peer && session.peer.deviceId !== from) return;
    const cleanName = sanitizeDeviceName(name) ?? session.expectedPeerName;
    if (!session.peer) {
      session.peer = { deviceId: from, ...(cleanName ? { name: cleanName } : {}) };
    } else if (cleanName && !session.peer.name) {
      session.peer = { ...session.peer, name: cleanName };
    }
    const link = this.ensureLink(session);
    void link.handleSignal(from, { kind, data }, cleanName);
    this.emit();
  }

  private ensureLink(session: RoomSession): DeviceLink {
    if (session.link) return session.link;
    const link = new DeviceLink(this.options.deviceId, {
      onState: state => {
        if (this.sessions.get(session.roomId) !== session) return;
        let next = state;
        if (session.peer?.name) {
          const peerNames = { ...state.peerNames };
          for (const peer of state.peers) {
            if (peer === session.peer.deviceId && !peerNames[peer]) peerNames[peer] = session.peer.name;
          }
          next = { ...state, peerNames };
        }
        session.linkState = next;
        if (state.peers.length > 0) this.handleLinked(session);
        this.emit();
      },
      onMessage: (from, msg) => this.options.onMessage(from, msg),
    });
    link.onSignal = sig => {
      if (!this.active || this.sessions.get(session.roomId) !== session) return;
      const sent = sig.kind === "offer"
        ? session.signaling.sendOffer(sig.data)
        : session.signaling.sendAnswer(sig.data);
      if (!sent) {
        if (sig.kind === "offer") link.cancelOffer();
        else link.cancel();
      }
    };
    session.link = link;
    return link;
  }

  private handleLinked(session: RoomSession): void {
    if (session.saved || !session.peer || !this.owner) return;
    if (!this.active || this.owner !== session.owner) return;
    const owner = this.owner;
    const peer = session.peer;
    const pairings = savePairing(owner, {
      secret: session.secret,
      peerDeviceId: peer.deviceId,
      ...(peer.name ? { peerName: peer.name } : {}),
      pairedAt: Date.now(),
    });
    session.saved = true;
    // Keep the invite/join room bound to the browser that actually paired, not just its first visitor.
    session.expectedPeerId = peer.deviceId;
    if (session.expectedPeerName === undefined && peer.name) session.expectedPeerName = peer.name;
    if (session.expiryTimer !== undefined) {
      clearTimeout(session.expiryTimer);
      session.expiryTimer = undefined;
    }
    // Re-pairing with the same browser replaces its old secret; drop the old session too.
    for (const other of [...this.sessions.values()]) {
      if (other === session) continue;
      if (other.peer?.deviceId === peer.deviceId || other.expectedPeerId === peer.deviceId) {
        this.closeSession(other);
      }
    }
    this.options.onPairings(owner, pairings);
    const role = session.kind === "invite" ? "initiator" : session.kind === "join" ? "joiner" : undefined;
    const pairing = pairings.find(item => item.secret === session.secret);
    if (role && pairing) this.options.onPaired?.({ owner, pairing, role });
  }

  private findSessionBySecret(secret: string): RoomSession | undefined {
    const roomId = pairingRoomId(secret);
    const byRoom = this.sessions.get(roomId);
    if (byRoom?.secret === secret) return byRoom;
    for (const session of this.sessions.values()) {
      if (session.secret === secret) return session;
    }
    return undefined;
  }

  private closeSession(session: RoomSession): void {
    if (session.expiryTimer !== undefined) {
      clearTimeout(session.expiryTimer);
      session.expiryTimer = undefined;
    }
    if (this.sessions.get(session.roomId) === session) this.sessions.delete(session.roomId);
    session.signaling.stop();
    session.link?.close();
    session.link = undefined;
  }

  private closeAllSessions(): void {
    for (const session of [...this.sessions.values()]) this.closeSession(session);
    this.sessions.clear();
  }

  private emit(): void {
    if (!this.active) {
      this.options.onState(EMPTY_SNAPSHOT);
      return;
    }
    const peers = new Set<string>();
    const peerNames: Record<string, string> = {};
    let busy = false;
    for (const session of this.sessions.values()) {
      for (const peer of session.linkState.peers) {
        peers.add(peer);
        const name = session.linkState.peerNames[peer] ?? (session.peer?.deviceId === peer ? session.peer.name : undefined);
        if (name) peerNames[peer] = name;
      }
      if (session.linkState.busy) busy = true;
    }
    this.options.onState({ peers: [...peers].sort(), peerNames, busy });
  }
}
