import { afterEach, describe, expect, it } from "vitest";
import {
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
  onicecandidate?: (e: { candidate: null }) => void;
  onconnectionstatechange?: () => void;
  ondatachannel?: (e: { channel: FakeDC }) => void;
  constructor() { FakePC.all.set(this.id, this); }
  createDataChannel(label: string) { this.dc = new FakeDC(label); return this.dc; }
  async createOffer() { return { type: "offer", sdp: `offer:${this.id}` }; }
  async createAnswer() { return { type: "answer", sdp: `answer:${this.id}` }; }
  async setLocalDescription(desc: { type: string; sdp: string }) {
    this.localDescription = desc;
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
