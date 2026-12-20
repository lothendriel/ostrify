import { describe, expect, it } from "vitest";
import {
  DEVICE_SIGNAL_KIND,
  DeviceLink,
  MAX_CHANNEL_BODY_CHARS,
  parseChannelMessage,
  parseDeviceSignal,
  type DeviceChannelMessage,
} from "@/lib/deviceRtc";
import { ROOM_SIGNAL_KIND } from "@/lib/roomLiveChannel";

/** Just enough of RTCPeerConnection to run two DeviceLink instances against each other. */
class FakeDC {
  readyState: "connecting" | "open" | "closed" = "connecting";
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (e: { data: unknown }) => void;
  peer?: FakeDC;
  constructor(readonly label: string) {}
  open() {
    if (this.readyState === "open") return;
    this.readyState = "open";
    this.onopen?.();
  }
  close() {
    this.readyState = "closed";
    this.onclose?.();
  }
  send(data: string) {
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
      const mine = new FakeDC("ostrify-device-sync");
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
  async addIceCandidate() {}
  addEventListener() {}
  close() { this.connectionState = "closed"; }
}

function installFakeRtc(): void {
  (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = FakePC;
}

describe("parseDeviceSignal", () => {
  it("accepts a well-formed offer", () => {
    const payload = { from: "device-a", sig: { kind: "offer", data: "v=0..." } };
    expect(parseDeviceSignal(payload)).toEqual(payload);
  });

  it("accepts answer and ice", () => {
    expect(parseDeviceSignal({ from: "d", sig: { kind: "answer", data: "x" } })).toBeDefined();
    expect(parseDeviceSignal({ from: "d", sig: { kind: "ice", data: "x" } })).toBeDefined();
  });

  it("rejects an unknown kind", () => {
    expect(parseDeviceSignal({ from: "d", sig: { kind: "bogus", data: "x" } })).toBeUndefined();
  });

  it("rejects an empty or oversized sender id", () => {
    expect(parseDeviceSignal({ from: "", sig: { kind: "offer", data: "x" } })).toBeUndefined();
    expect(parseDeviceSignal({ from: "a".repeat(129), sig: { kind: "offer", data: "x" } })).toBeUndefined();
  });

  it("rejects non-objects and missing fields", () => {
    expect(parseDeviceSignal(null)).toBeUndefined();
    expect(parseDeviceSignal("hello")).toBeUndefined();
    expect(parseDeviceSignal({ from: "d" })).toBeUndefined();
  });
});

describe("parseChannelMessage", () => {
  it("parses a snapshot message", () => {
    expect(parseChannelMessage(JSON.stringify({ t: "snapshot", body: "{}" }))).toEqual({ t: "snapshot", body: "{}" });
  });

  it("parses a done message", () => {
    expect(parseChannelMessage(JSON.stringify({ t: "done" }))).toEqual({ t: "done" });
  });

  it("rejects bad JSON, unknown types, and oversized bodies", () => {
    expect(parseChannelMessage("not json")).toBeUndefined();
    expect(parseChannelMessage(JSON.stringify({ t: "other" }))).toBeUndefined();
    expect(parseChannelMessage(JSON.stringify({ t: "snapshot", body: "x".repeat(MAX_CHANNEL_BODY_CHARS + 1) }))).toBeUndefined();
  });
});

describe("kinds", () => {
  it("device signaling does not reuse the party-room signal kind", () => {
    expect(DEVICE_SIGNAL_KIND).not.toBe(ROOM_SIGNAL_KIND);
  });
});

const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));

function pair(aId: string, bId: string) {
  installFakeRtc();
  FakePC.all.clear();
  const aPeers = new Set<string>();
  const bPeers = new Set<string>();
  const aMsgs: Array<{ from: string; msg: DeviceChannelMessage }> = [];
  const bMsgs: Array<{ from: string; msg: DeviceChannelMessage }> = [];
  const a = new DeviceLink(aId, {
    onPeer: (peer, connected) => { if (connected) aPeers.add(peer); else aPeers.delete(peer); },
    onMessage: (from, msg) => aMsgs.push({ from, msg }),
  });
  const b = new DeviceLink(bId, {
    onPeer: (peer, connected) => { if (connected) bPeers.add(peer); else bPeers.delete(peer); },
    onMessage: (from, msg) => bMsgs.push({ from, msg }),
  });
  a.onSignal = sig => { queueMicrotask(() => void b.handleSignal(aId, sig)); };
  b.onSignal = sig => { queueMicrotask(() => void a.handleSignal(bId, sig)); };
  return { a, b, aPeers, bPeers, aMsgs, bMsgs };
}

describe("DeviceLink", () => {
  it("connects when one side offers", async () => {
    const { a, b, aPeers, bPeers } = pair("device-aaa", "device-bbb");
    await a.connect();
    await flush();
    await flush();
    expect(aPeers.has("device-bbb")).toBe(true);
    expect(bPeers.has("device-aaa")).toBe(true);
    expect(a.connectedPeers).toEqual(["device-bbb"]);
    expect(b.connectedPeers).toEqual(["device-aaa"]);
  });

  it("sends a message in both directions once connected", async () => {
    const { a, b, aMsgs, bMsgs } = pair("device-aaa", "device-bbb");
    await a.connect();
    await flush();
    await flush();

    expect(a.send("device-bbb", { t: "snapshot", body: '{"v":1}' })).toBe(true);
    await flush();
    expect(bMsgs).toEqual([{ from: "device-aaa", msg: { t: "snapshot", body: '{"v":1}' } }]);

    expect(b.send("device-aaa", { t: "done" })).toBe(true);
    await flush();
    expect(aMsgs).toEqual([{ from: "device-bbb", msg: { t: "done" } }]);
  });

  it("resolves a simultaneous offer: the higher device ID yields", async () => {
    const { a, b, aPeers, bPeers } = pair("device-aaa", "device-bbb");
    await Promise.all([a.connect(), b.connect()]);
    await flush();
    await flush();
    await flush();
    expect(aPeers.size).toBe(1);
    expect(bPeers.size).toBe(1);
  });

  it("ignores a signal signed by its own device ID", async () => {
    const { a } = pair("device-aaa", "device-bbb");
    const signals: unknown[] = [];
    a.onSignal = sig => signals.push(sig);
    await a.handleSignal("device-aaa", { kind: "offer", data: btoa("offer:1") });
    expect(signals).toEqual([]);
  });

  it("does not send when there is no open channel", () => {
    const { a } = pair("device-aaa", "device-bbb");
    expect(a.send("device-bbb", { t: "done" })).toBe(false);
  });

  it("closes cleanly", async () => {
    const { a } = pair("device-aaa", "device-bbb");
    await a.connect();
    await flush();
    a.close();
    expect(a.connectedPeers).toEqual([]);
  });
});
