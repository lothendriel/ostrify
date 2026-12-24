import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CLOCK_SAMPLE_WINDOW_MS,
  RoomMesh,
  computeClockOffset,
  parseRoomChatEvent,
  pickActiveMeshRoom,
  type RoomMeshMessage,
} from "@/lib/roomRtc";
import type { ListeningRoom } from "@/hooks/useListeningRooms";

/** Just enough of RTCDataChannel/RTCPeerConnection to run RoomMesh instances against each other. */
class FakeDC {
  readyState: "connecting" | "open" | "closed" = "connecting";
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (e: { data: unknown }) => void;
  peer?: FakeDC;
  sent: string[] = [];
  constructor(readonly label: string) {}
  open() {
    if (this.readyState === "open") return;
    this.readyState = "open";
    this.onopen?.();
  }
  close() {
    if (this.readyState === "closed") return;
    this.readyState = "closed";
    this.onclose?.();
  }
  send(data: string) {
    this.sent.push(data);
    if (this.peer?.readyState === "open") queueMicrotask(() => this.peer?.onmessage?.({ data }));
  }
}

class FakePC {
  static all = new Map<string, FakePC>();
  static next = 0;
  readonly id = String(++FakePC.next);
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescription: { type: string; sdp: string } | null = null;
  iceGatheringState = "complete";
  connectionState = "new";
  dc?: FakeDC;
  iceCandidates: RTCIceCandidateInit[] = [];
  onicecandidate?: (e: { candidate: { toJSON: () => Record<string, unknown> } | null }) => void;
  static emitCandidateOnLocalDescription = false;
  onconnectionstatechange?: () => void;
  ondatachannel?: (e: { channel: FakeDC }) => void;
  constructor() { FakePC.all.set(this.id, this); }
  createDataChannel(label: string) { this.dc = new FakeDC(label); return this.dc; }
  async createOffer() { return { type: "offer", sdp: `offer:${this.id}` }; }
  async createAnswer() { return { type: "answer", sdp: `answer:${this.id}` }; }
  emitCandidate(data: string) {
    this.onicecandidate?.({ candidate: { toJSON: () => ({ candidate: data, sdpMid: "0", sdpMLineIndex: 0 }) } });
  }
  async setLocalDescription(desc: { type: string; sdp: string }) {
    this.localDescription = desc;
    if (FakePC.emitCandidateOnLocalDescription) this.emitCandidate(`gathered:${this.id}`);
    if (desc.type === "answer" && this.remoteDescription) {
      const offerer = FakePC.all.get(this.remoteDescription.sdp.split(":")[1]);
      const mine = new FakeDC("ostrify-room");
      this.dc = mine;
      if (offerer?.dc) {
        offerer.dc.peer = mine;
        mine.peer = offerer.dc;
      }
      this.ondatachannel?.({ channel: mine });
      mine.open();
    }
  }
  async setRemoteDescription(desc: { type: string; sdp: string }) {
    this.remoteDescription = desc;
    if (desc.type === "answer") this.dc?.open();
  }
  async addIceCandidate(candidate: RTCIceCandidateInit) {
    this.iceCandidates.push(candidate);
  }
  addEventListener() {}
  close() { this.connectionState = "closed"; }
}

const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));

const A = "f".repeat(64);
const B = "0".repeat(64);

function pair() {
  (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = FakePC;
  FakePC.all.clear();
  const aMsgs: Array<{ from: string; msg: RoomMeshMessage }> = [];
  const bMsgs: Array<{ from: string; msg: RoomMeshMessage }> = [];
  const a = new RoomMesh({ onMessage: (from, msg) => aMsgs.push({ from, msg }) }, A);
  const b = new RoomMesh({ onMessage: (from, msg) => bMsgs.push({ from, msg }) }, B);
  a.onSignal = (_peer, sig) => { queueMicrotask(() => void b.handleSignal(A, sig)); };
  b.onSignal = (_peer, sig) => { queueMicrotask(() => void a.handleSignal(B, sig)); };
  return { a, b, aMsgs, bMsgs };
}

afterEach(() => {
  FakePC.all.clear();
  FakePC.emitCandidateOnLocalDescription = false;
  vi.restoreAllMocks();
});

/**
 * A mesh with one open fake channel whose peer never answers pings. Opening through RoomMesh's own
 * wiring sends its initial ping, so the ping/pong handler can be exercised directly.
 */
function openChannelWithoutPong() {
  const dc = new FakeDC("ostrify-room");
  const mesh = new RoomMesh({}, A);
  (mesh as unknown as { wireChannel(channel: FakeDC, peer: string): void }).wireChannel(dc, B);
  dc.open();
  const ping = JSON.parse(dc.sent[0] ?? "{}") as { id?: number; sentAt?: number };
  if (typeof ping.id !== "number" || typeof ping.sentAt !== "number") throw new Error("Expected an initial ping");
  return { mesh, dc, ping: { id: ping.id, sentAt: ping.sentAt } };
}

function deliverPong(dc: FakeDC, msg: { id: number; sentAt: number; at: number }) {
  dc.onmessage?.({ data: JSON.stringify({ t: "pong", ...msg }) });
}

describe("RoomMesh clock sync", () => {
  it("ignores an unsolicited pong and leaves the offset unknown", () => {
    const { mesh, dc, ping } = openChannelWithoutPong();
    deliverPong(dc, { id: ping.id + 1, sentAt: ping.sentAt, at: ping.sentAt + 500 });
    expect(mesh.offset(B)).toBeUndefined();
  });

  it("ignores a pong whose sentAt does not match the recorded ping", () => {
    const { mesh, dc, ping } = openChannelWithoutPong();
    deliverPong(dc, { id: ping.id, sentAt: ping.sentAt + 1, at: ping.sentAt + 500 });
    expect(mesh.offset(B)).toBeUndefined();
  });

  it("accepts a replayed pong only once", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(10_000);
    const { mesh, dc, ping } = openChannelWithoutPong();
    now.mockReturnValue(10_100);
    deliverPong(dc, { id: ping.id, sentAt: ping.sentAt, at: 10_050 });
    const first = mesh.offset(B);
    expect(first).toBe(0);
    // Move the local clock backwards so a wrongly accepted replay would have a smaller RTT and win.
    now.mockReturnValue(10_050);
    deliverPong(dc, { id: ping.id, sentAt: ping.sentAt, at: 20_000 });
    expect(mesh.offset(B)).toBe(first);
  });

  it("stops counting samples older than the two-minute window", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const { mesh, dc, ping } = openChannelWithoutPong();
    now.mockReturnValue(1_000_100);
    deliverPong(dc, { id: ping.id, sentAt: ping.sentAt, at: 1_000_050 });
    expect(mesh.offset(B)).toBeDefined();
    now.mockReturnValue(1_000_100 + CLOCK_SAMPLE_WINDOW_MS);
    expect(mesh.offset(B)).toBeDefined();
    now.mockReturnValue(1_000_100 + CLOCK_SAMPLE_WINDOW_MS + 1);
    expect(mesh.offset(B)).toBeUndefined();
  });
});

describe("RoomMesh data path", () => {
  it("delivers chat and queue messages with the sender's pubkey", async () => {
    const { a, bMsgs } = pair();
    await a.connect(B);
    await flush();
    await flush();
    expect(a.isConnected(B)).toBe(true);

    const chat = {
      t: "chat" as const,
      event: { id: "e".repeat(64), pubkey: A, created_at: 10, kind: 1311, tags: [["a", "x"]], content: "c", sig: "5".repeat(128) },
    };
    const queue = { t: "queue" as const, version: 3, queue: [{ id: "t1" }], updatedAt: 11 };
    a.broadcast(chat);
    a.broadcast(queue);

    await flush();
    expect(bMsgs).toEqual([{ from: A, msg: chat }, { from: A, msg: queue }]);
  });

  it("carries ICE gathered before offer and answer in their SDP, and sends only late candidates", async () => {
    FakePC.emitCandidateOnLocalDescription = true;
    (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = FakePC;
    FakePC.all.clear();
    const signals: Array<{ from: string; kind: string }> = [];
    const a = new RoomMesh({}, A);
    const b = new RoomMesh({}, B);
    a.onSignal = (_peer, sig) => {
      signals.push({ from: "a", kind: sig.kind });
      queueMicrotask(() => void b.handleSignal(A, sig));
    };
    b.onSignal = (_peer, sig) => {
      signals.push({ from: "b", kind: sig.kind });
      queueMicrotask(() => void a.handleSignal(B, sig));
    };

    await a.connect(B);
    await flush();
    await flush();
    // Each candidate gathered before sending is already part of the offer/answer SDP.
    expect(signals).toEqual([{ from: "a", kind: "offer" }, { from: "b", kind: "answer" }]);

    const offerer = [...FakePC.all.values()].find(pc => pc.localDescription?.type === "offer");
    if (!offerer) throw new Error("Expected the offerer's connection");
    offerer.emitCandidate("late");
    expect(signals.at(-1)).toEqual({ from: "a", kind: "ice" });
    FakePC.emitCandidateOnLocalDescription = false;
  });

  it("applies a remote candidate that arrived before the offer instead of signaling it back", async () => {
    (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = FakePC;
    FakePC.all.clear();
    const signals: Array<{ from: string; kind: string }> = [];
    const a = new RoomMesh({}, A);
    const b = new RoomMesh({}, B);
    a.onSignal = (_peer, sig) => {
      signals.push({ from: "a", kind: sig.kind });
      queueMicrotask(() => void b.handleSignal(A, sig));
    };
    b.onSignal = (_peer, sig) => {
      signals.push({ from: "b", kind: sig.kind });
      queueMicrotask(() => void a.handleSignal(B, sig));
    };

    const early = { candidate: "early-candidate", sdpMid: "0", sdpMLineIndex: 0 };
    await b.handleSignal(A, { kind: "ice", data: btoa(JSON.stringify(early)) });
    await a.connect(B);
    await flush();
    await flush();

    const answerer = [...FakePC.all.values()].find(pc => pc.localDescription?.type === "answer");
    expect(answerer?.iceCandidates).toEqual([early]);
    expect(signals.filter(signal => signal.from === "b")).toEqual([{ from: "b", kind: "answer" }]);
  });

  it("answers pings with a pong and records a clock offset", async () => {
    const { a, b } = pair();
    await a.connect(B);
    await flush();
    await flush();
    // The channel pings as soon as it opens, so the first offset sample is already in.
    expect(a.offset(B)).toBeDefined();

    a.pingAll();
    await flush();
    await flush();
    const offset = a.offset(B);
    expect(offset).toBeDefined();
    expect(Math.abs(offset!)).toBeLessThan(1000);
    // Ping and pong are handled inside the mesh, not forwarded to listeners.
    expect(a.peerCount).toBe(1);
    expect(b.peerCount).toBe(1);
  });

  it("computeClockOffset returns offset and round trip, and rejects bad input", () => {
    const offset = computeClockOffset({ sentAt: 1000, at: 1050, receivedAt: 1100 });
    expect(offset).toEqual({ offset: 0, rtt: 100 });
    expect(computeClockOffset({ sentAt: 1000, at: Number.NaN, receivedAt: 1100 })).toBeUndefined();
    expect(computeClockOffset({ sentAt: 1000, at: 900, receivedAt: 1100 })).toEqual({ offset: -150, rtt: 100 });
    expect(computeClockOffset({ sentAt: 1100, at: 1100, receivedAt: 1000 })).toBeUndefined();
  });
});

describe("parseRoomChatEvent", () => {
  const good = { id: "e".repeat(64), pubkey: "a".repeat(64), created_at: 123, kind: 1311, tags: [["a", "x"]], content: "c", sig: "5".repeat(128) };

  it("accepts a well-formed signed event", () => {
    expect(parseRoomChatEvent(good)).toEqual(good);
  });

  it("rejects a non-hex id, bad pubkey, short signature, or missing fields", () => {
    expect(parseRoomChatEvent(null)).toBeUndefined();
    expect(parseRoomChatEvent({ ...good, id: "abc" })).toBeUndefined();
    expect(parseRoomChatEvent({ ...good, pubkey: "short" })).toBeUndefined();
    expect(parseRoomChatEvent({ ...good, sig: "00" })).toBeUndefined();
    expect(parseRoomChatEvent({ ...good, created_at: Number.NaN })).toBeUndefined();
    expect(parseRoomChatEvent({ ...good, content: 7 })).toBeUndefined();
  });
});

function room(id: string, closed = false): ListeningRoom {
  return {
    id,
    host: "h".repeat(64),
    key: "k".repeat(64),
    closed,
    createdAt: 1,
    details: { title: id, host: "h".repeat(64), members: ["h".repeat(64)], track: { id: "t", url: "https://x", kind: "music" }, queue: [], queueVersion: 1, queueUpdatedAt: 1 },
  } as unknown as ListeningRoom;
}

describe("pickActiveMeshRoom", () => {
  it("prefers the open room page, then the host session, then a followed room", () => {
    const page = room("page");
    const host = room("host");
    const member = room("member");
    expect(pickActiveMeshRoom({ page, host, member })?.id).toBe("page");
    expect(pickActiveMeshRoom({ host, member })?.id).toBe("host");
    expect(pickActiveMeshRoom({ member })?.id).toBe("member");
    expect(pickActiveMeshRoom({})).toBeUndefined();
  });

  it("skips a closed room and falls through to the next registration", () => {
    const host = room("host");
    expect(pickActiveMeshRoom({ page: room("page", true), host })?.id).toBe("host");
    expect(pickActiveMeshRoom({ page: room("page", true) })).toBeUndefined();
  });
});
