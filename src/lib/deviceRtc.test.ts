import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CHUNK_CHARS,
  CONNECT_TIMEOUT_MS,
  DEVICE_SIGNAL_KIND,
  DISCONNECT_GRACE_MS,
  DeviceLink,
  MAX_CHANNEL_BODY_CHARS,
  MAX_CHUNKS,
  OFFER_TIMEOUT_MS,
  parseDeviceSignal,
  parseWireMessage,
  splitForChannel,
  type DeviceChannelMessage,
  type DeviceLinkState,
} from "@/lib/deviceRtc";
import { ROOM_SIGNAL_KIND } from "@/lib/roomLiveChannel";

/** Just enough of RTCPeerConnection to run DeviceLink instances against each other. */
class FakeDC {
  readyState: "connecting" | "open" | "closed" = "connecting";
  bufferedAmount = 0;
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

afterEach(() => {
  vi.useRealTimers();
});

describe("parseDeviceSignal", () => {
  it("accepts a well-formed offer", () => {
    const payload = { from: "device-a", sig: { kind: "offer", data: "v=0..." } };
    expect(parseDeviceSignal(payload)).toEqual(payload);
  });

  it("accepts an answer and no longer accepts per-candidate ice messages", () => {
    expect(parseDeviceSignal({ from: "d", sig: { kind: "answer", data: "x" } })).toBeDefined();
    expect(parseDeviceSignal({ from: "d", sig: { kind: "ice", data: "x" } })).toBeUndefined();
  });

  it("rejects an unknown kind, empty or oversized fields", () => {
    expect(parseDeviceSignal({ from: "d", sig: { kind: "bogus", data: "x" } })).toBeUndefined();
    expect(parseDeviceSignal({ from: "d", sig: { kind: "offer", data: "" } })).toBeUndefined();
    expect(parseDeviceSignal({ from: "d", sig: { kind: "offer", data: "x".repeat(16_001) } })).toBeUndefined();
    expect(parseDeviceSignal({ from: "", sig: { kind: "offer", data: "x" } })).toBeUndefined();
    expect(parseDeviceSignal({ from: "a".repeat(129), sig: { kind: "offer", data: "x" } })).toBeUndefined();
  });

  it("rejects non-objects and missing fields", () => {
    expect(parseDeviceSignal(null)).toBeUndefined();
    expect(parseDeviceSignal("hello")).toBeUndefined();
    expect(parseDeviceSignal({ from: "d" })).toBeUndefined();
  });

  it("keeps an optional device name, cleaned and capped", () => {
    expect(parseDeviceSignal({ from: "d", name: "Chrome on Linux", sig: { kind: "offer", data: "x" } })).toEqual({
      from: "d",
      name: "Chrome on Linux",
      sig: { kind: "offer", data: "x" },
    });
    expect(parseDeviceSignal({ from: "d", sig: { kind: "offer", data: "x" } })).toEqual({
      from: "d",
      sig: { kind: "offer", data: "x" },
    });
    // Control characters are stripped and surrounding whitespace trimmed.
    expect(parseDeviceSignal({ from: "d", name: "  \u0000Firefox\n on Android  ", sig: { kind: "answer", data: "x" } })?.name)
      .toBe("Firefox on Android");
    // Over-long names are truncated to the maximum length.
    const long = parseDeviceSignal({ from: "d", name: "A".repeat(100), sig: { kind: "offer", data: "x" } });
    expect(long?.name).toHaveLength(64);
    // A name that is only control characters or whitespace is omitted.
    expect(parseDeviceSignal({ from: "d", name: " \n\t ", sig: { kind: "offer", data: "x" } })).toEqual({
      from: "d",
      sig: { kind: "offer", data: "x" },
    });
    // A non-string name is ignored rather than breaking the signal.
    expect(parseDeviceSignal({ from: "d", name: 42, sig: { kind: "offer", data: "x" } })?.name).toBeUndefined();
  });
});

describe("parseWireMessage and splitForChannel", () => {
  it("parses a valid part, done and request", () => {
    expect(parseWireMessage(JSON.stringify({ t: "part", id: "p1", i: 0, n: 1, d: "abc" })))
      .toEqual({ t: "part", id: "p1", i: 0, n: 1, d: "abc" });
    expect(parseWireMessage(JSON.stringify({ t: "done" }))).toEqual({ t: "done" });
    expect(parseWireMessage(JSON.stringify({ t: "request" }))).toEqual({ t: "request" });
    expect(parseWireMessage(JSON.stringify({ t: "claim", active: "device-bbb" })))
      .toEqual({ t: "claim", active: "device-bbb" });
  });

  it("rejects malformed messages", () => {
    expect(parseWireMessage("not json")).toBeUndefined();
    expect(parseWireMessage("null")).toBeUndefined();
    expect(parseWireMessage(JSON.stringify({ t: "other" }))).toBeUndefined();
    expect(parseWireMessage(JSON.stringify({ t: "part", id: "", i: 0, n: 1, d: "x" }))).toBeUndefined();
    expect(parseWireMessage(JSON.stringify({ t: "part", id: "x".repeat(65), i: 0, n: 1, d: "x" }))).toBeUndefined();
    expect(parseWireMessage(JSON.stringify({ t: "part", id: "p", i: 1, n: 1, d: "x" }))).toBeUndefined();
    expect(parseWireMessage(JSON.stringify({ t: "part", id: "p", i: -1, n: 1, d: "x" }))).toBeUndefined();
    expect(parseWireMessage(JSON.stringify({ t: "part", id: "p", i: 0, n: 0, d: "x" }))).toBeUndefined();
    expect(parseWireMessage(JSON.stringify({ t: "part", id: "p", i: 0, n: MAX_CHUNKS + 1, d: "x" }))).toBeUndefined();
    expect(parseWireMessage(JSON.stringify({ t: "part", id: "p", i: 0, n: 1, d: "x".repeat(CHUNK_CHARS + 1) }))).toBeUndefined();
    expect(parseWireMessage(JSON.stringify({ t: "part", id: "p", i: 0.5, n: 1, d: "x" }))).toBeUndefined();
    expect(parseWireMessage(JSON.stringify({ t: "claim" }))).toBeUndefined();
    expect(parseWireMessage(JSON.stringify({ t: "claim", active: "" }))).toBeUndefined();
    expect(parseWireMessage(JSON.stringify({ t: "claim", active: "x".repeat(129) }))).toBeUndefined();
  });

  it("splits text into pieces of at most CHUNK_CHARS and keeps the text intact", () => {
    expect(splitForChannel("")).toEqual([""]);
    expect(splitForChannel("short")).toEqual(["short"]);
    expect(splitForChannel("a".repeat(CHUNK_CHARS))).toHaveLength(1);
    const body = "b".repeat(CHUNK_CHARS + 1);
    const parts = splitForChannel(body);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toHaveLength(CHUNK_CHARS);
    expect(parts.join("")).toBe(body);
  });

  it("keeps the maximum snapshot body inside the chunk limit", () => {
    expect(splitForChannel("c".repeat(MAX_CHANNEL_BODY_CHARS))).toHaveLength(MAX_CHUNKS);
    expect(splitForChannel("c".repeat(MAX_CHANNEL_BODY_CHARS + 1))).toHaveLength(MAX_CHUNKS + 1);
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
  const states = { a: [] as DeviceLinkState[], b: [] as DeviceLinkState[] };
  const aMsgs: Array<{ from: string; msg: DeviceChannelMessage }> = [];
  const bMsgs: Array<{ from: string; msg: DeviceChannelMessage }> = [];
  const signals: Array<{ from: string; kind: string }> = [];
  const a = new DeviceLink(aId, {
    onState: state => states.a.push(state),
    onMessage: (from, msg) => aMsgs.push({ from, msg }),
  });
  const b = new DeviceLink(bId, {
    onState: state => states.b.push(state),
    onMessage: (from, msg) => bMsgs.push({ from, msg }),
  });
  a.onSignal = sig => { signals.push({ from: aId, kind: sig.kind }); queueMicrotask(() => void b.handleSignal(aId, sig)); };
  b.onSignal = sig => { signals.push({ from: bId, kind: sig.kind }); queueMicrotask(() => void a.handleSignal(bId, sig)); };
  return { a, b, states, aMsgs, bMsgs, signals };
}

/** Answerer pcs (remoteDescription is an offer) — a's pcs when b or c offered to it. */
function answererPcs(): FakePC[] {
  return [...FakePC.all.values()].filter(pc => pc.remoteDescription?.type === "offer");
}

/** The offerer pc (localDescription is an offer) — a's pc after a.connect(). */
function offererPc(): FakePC | undefined {
  return [...FakePC.all.values()].find(pc => pc.localDescription?.type === "offer");
}

describe("DeviceLink", () => {
  it("connects when one side offers, with one offer and one answer and no ice signals", async () => {
    const { a, b, signals } = pair("device-aaa", "device-bbb");
    await a.connect();
    await flush();
    await flush();
    expect(a.connectedPeers).toEqual(["device-bbb"]);
    expect(b.connectedPeers).toEqual(["device-aaa"]);
    expect(signals).toEqual([
      { from: "device-aaa", kind: "offer" },
      { from: "device-bbb", kind: "answer" },
    ]);
  });

  it("reports busy while connecting and settled once connected", async () => {
    const { a, states } = pair("device-aaa", "device-bbb");
    const started = a.connect();
    expect(states.a.at(-1)).toEqual({ peers: [], peerNames: {}, busy: true });
    await started;
    await flush();
    await flush();
    expect(states.a.at(-1)).toEqual({ peers: ["device-bbb"], peerNames: {}, busy: false });
  });

  it("sends a message in both directions once connected", async () => {
    const { a, b, aMsgs, bMsgs } = pair("device-aaa", "device-bbb");
    await a.connect();
    await flush();
    await flush();

    expect(await a.send("device-bbb", { t: "snapshot", body: '{"v":1}' })).toBe(true);
    await flush();
    expect(bMsgs).toEqual([{ from: "device-aaa", msg: { t: "snapshot", body: '{"v":1}' } }]);

    expect(await b.send("device-aaa", { t: "done" })).toBe(true);
    await flush();
    expect(aMsgs).toEqual([{ from: "device-bbb", msg: { t: "done" } }]);
  });

  it("sends a request and receives it", async () => {
    const { a, bMsgs } = pair("device-aaa", "device-bbb");
    await a.connect();
    await flush();
    await flush();
    expect(await a.send("device-bbb", { t: "request" })).toBe(true);
    await flush();
    expect(bMsgs).toEqual([{ from: "device-aaa", msg: { t: "request" } }]);
  });

  it("chunks a large snapshot and reassembles it whole on the other side", async () => {
    const { a, bMsgs } = pair("device-aaa", "device-bbb");
    await a.connect();
    await flush();
    await flush();
    const body = JSON.stringify({ pad: "z".repeat(CHUNK_CHARS * 2 + 17) });
    expect(await a.send("device-bbb", { t: "snapshot", body })).toBe(true);
    await flush();
    expect(bMsgs).toEqual([{ from: "device-aaa", msg: { t: "snapshot", body } }]);
    const raw = [...FakePC.all.values()].flatMap(pc => pc.dc?.sent ?? []);
    expect(raw.length).toBe(3);
    for (const text of raw) expect(text.length).toBeLessThanOrEqual(CHUNK_CHARS + 200);
  });

  it("refuses a snapshot larger than the channel limit", async () => {
    const { a } = pair("device-aaa", "device-bbb");
    await a.connect();
    await flush();
    await flush();
    expect(await a.send("device-bbb", { t: "snapshot", body: "x".repeat(MAX_CHANNEL_BODY_CHARS + 1) })).toBe(false);
  });

  it("ignores malformed wire messages without calling onMessage", async () => {
    const { a, bMsgs } = pair("device-aaa", "device-bbb");
    await a.connect();
    await flush();
    await flush();
    const dc = [...FakePC.all.values()].find(pc => pc.dc?.readyState === "open" && pc.localDescription?.type === "offer")?.dc;
    g: {
      if (!dc) { a.close(); break g; }
      dc.send("not json");
      dc.send(JSON.stringify({ t: "part", id: "p", i: 5, n: 1, d: "x" }));
      dc.send(JSON.stringify({ t: "snapshot", body: "legacy-shape" }));
    }
    await flush();
    expect(bMsgs).toEqual([]);
  });

  it("resolves a simultaneous offer: the higher device ID yields", async () => {
    const { a, b } = pair("device-aaa", "device-bbb");
    await Promise.all([a.connect(), b.connect()]);
    await flush();
    await flush();
    await flush();
    expect(a.connectedPeers).toEqual(["device-bbb"]);
    expect(b.connectedPeers).toEqual(["device-aaa"]);
  });

  it("ignores a signal signed by its own device ID", async () => {
    const { a } = pair("device-aaa", "device-bbb");
    const signals: unknown[] = [];
    a.onSignal = sig => signals.push(sig);
    await a.handleSignal("device-aaa", { kind: "offer", data: btoa("offer:1") });
    expect(signals).toEqual([]);
  });

  it("does not send when there is no open channel", async () => {
    const { a } = pair("device-aaa", "device-bbb");
    expect(await a.send("device-bbb", { t: "done" })).toBe(false);
  });

  it("does not start a second offer while one is pending or connected", async () => {
    const { a, signals } = pair("device-aaa", "device-bbb");
    await a.connect();
    expect(await a.connect()).toBe(false);
    await flush();
    await flush();
    expect(await a.connect()).toBe(false);
    expect(signals.filter(s => s.kind === "offer")).toHaveLength(1);
  });

  it("returns to idle when nobody answers an offer before the timeout", async () => {
    vi.useFakeTimers();
    const { a, states } = pair("device-aaa", "device-bbb");
    a.onSignal = () => {}; // nobody hears us
    await a.connect();
    expect(states.a.at(-1)).toEqual({ peers: [], peerNames: {}, busy: true });
    await vi.advanceTimersByTimeAsync(OFFER_TIMEOUT_MS + 10);
    expect(states.a.at(-1)).toEqual({ peers: [], peerNames: {}, busy: false });
    // A new attempt is allowed afterwards.
    expect(await a.connect()).toBe(true);
  });

  it("cancel drops a pending offer and returns to idle", async () => {
    const { a, states } = pair("device-aaa", "device-bbb");
    a.onSignal = () => {};
    await a.connect();
    a.cancel();
    expect(states.a.at(-1)).toEqual({ peers: [], peerNames: {}, busy: false });
  });

  it("cancel keeps already connected peers", async () => {
    const { a, states } = pair("device-aaa", "device-bbb");
    await a.connect();
    await flush();
    await flush();
    a.cancel();
    expect(a.connectedPeers).toEqual(["device-bbb"]);
    expect(states.a.at(-1)).toEqual({ peers: ["device-bbb"], peerNames: {}, busy: false });
  });

  it("drops a peer that fails and reports idle", async () => {
    const { a, states } = pair("device-aaa", "device-bbb");
    await a.connect();
    await flush();
    await flush();
    const pc = offererPc();
    expect(pc).toBeDefined();
    if (!pc) return;
    pc.connectionState = "failed";
    pc.onconnectionstatechange?.();
    expect(a.connectedPeers).toEqual([]);
    expect(states.a.at(-1)).toEqual({ peers: [], peerNames: {}, busy: false });
  });

  it("keeps a disconnected peer through the grace period and drops it after", async () => {
    vi.useFakeTimers();
    const { a } = pair("device-aaa", "device-bbb");
    await a.connect();
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(10);
    const pc = offererPc();
    expect(pc).toBeDefined();
    if (!pc) return;
    pc.connectionState = "disconnected";
    pc.onconnectionstatechange?.();
    await vi.advanceTimersByTimeAsync(DISCONNECT_GRACE_MS - 100);
    expect(a.connectedPeers).toEqual(["device-bbb"]);
    await vi.advanceTimersByTimeAsync(200);
    expect(a.connectedPeers).toEqual([]);
  });

  it("a peer that reconnects within the grace period is kept", async () => {
    vi.useFakeTimers();
    const { a } = pair("device-aaa", "device-bbb");
    await a.connect();
    await vi.advanceTimersByTimeAsync(20);
    const pc = offererPc();
    expect(pc).toBeDefined();
    if (!pc) return;
    pc.connectionState = "disconnected";
    pc.onconnectionstatechange?.();
    await vi.advanceTimersByTimeAsync(DISCONNECT_GRACE_MS / 2);
    pc.connectionState = "connected";
    pc.onconnectionstatechange?.();
    await vi.advanceTimersByTimeAsync(DISCONNECT_GRACE_MS * 2);
    expect(a.connectedPeers).toEqual(["device-bbb"]);
  });

  it("drops a connection that never opens within the connect timeout", async () => {
    vi.useFakeTimers();
    const { a, states } = pair("device-aaa", "device-bbb");
    a.onSignal = () => {}; // nobody hears the offer
    await a.connect();
    await vi.advanceTimersByTimeAsync(10);
    const offerer = offererPc();
    expect(offerer?.dc).toBeDefined();
    // The channel never opens on this pc (simulates a peer that cannot complete the connection).
    if (offerer?.dc) offerer.dc.open = () => {};
    // Pretend the answer arrived but the peer never opened its channel.
    await a.handleSignal("device-bbb", { kind: "answer", data: btoa("answer:999") });
    expect(states.a.at(-1)).toEqual({ peers: [], peerNames: {}, busy: true });
    await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS + 10);
    expect(a.connectedPeers).toEqual([]);
    expect(states.a.at(-1)).toEqual({ peers: [], peerNames: {}, busy: false });
  });

  it("keeps other connected peers when one peer fails", async () => {
    installFakeRtc();
    FakePC.all.clear();
    const a = new DeviceLink("device-aaa", {});
    const b = new DeviceLink("device-bbb", {});
    const c = new DeviceLink("device-ccc", {});
    const route = (from: string, to: DeviceLink[]) => (sig: Parameters<NonNullable<DeviceLink["onSignal"]>>[0]) => {
      for (const other of to) queueMicrotask(() => void other.handleSignal(from, sig));
    };
    a.onSignal = route("device-aaa", [b, c]);
    b.onSignal = route("device-bbb", [a]);
    c.onSignal = route("device-ccc", [a]);
    await b.connect();
    await flush();
    await flush();
    await c.connect();
    await flush();
    await flush();
    expect([...a.connectedPeers].sort()).toEqual(["device-bbb", "device-ccc"]);
    const pcs = answererPcs();
    expect(pcs).toHaveLength(2);
    pcs[0].connectionState = "failed";
    pcs[0].onconnectionstatechange?.();
    expect(a.connectedPeers).toHaveLength(1);
  });

  it("delivers a live state chunked and reassembled, separate from snapshot chunks", async () => {
    const { a, bMsgs } = pair("device-aaa", "device-bbb");
    await a.connect();
    await flush();
    await flush();
    const live = JSON.stringify({ v: 1, pad: "l".repeat(CHUNK_CHARS * 2 + 5) });
    const snapshot = JSON.stringify({ v: 1, pad: "s".repeat(CHUNK_CHARS + 3) });
    expect(await a.send("device-bbb", { t: "snapshot", body: snapshot })).toBe(true);
    expect(await a.send("device-bbb", { t: "live", body: live })).toBe(true);
    await flush();
    expect(bMsgs).toEqual([
      { from: "device-aaa", msg: { t: "snapshot", body: snapshot } },
      { from: "device-aaa", msg: { t: "live", body: live } },
    ]);
    const raw = [...FakePC.all.values()].flatMap(pc => pc.dc?.sent ?? []);
    expect(raw.some(text => text.includes('"live-part"'))).toBe(true);
  });

  it("delivers live-ask and refuses an oversized live body", async () => {
    const { a, bMsgs } = pair("device-aaa", "device-bbb");
    await a.connect();
    await flush();
    await flush();
    expect(await a.send("device-bbb", { t: "live-ask" })).toBe(true);
    expect(await a.send("device-bbb", { t: "live", body: "x".repeat(MAX_CHANNEL_BODY_CHARS + 1) })).toBe(false);
    await flush();
    expect(bMsgs).toEqual([{ from: "device-aaa", msg: { t: "live-ask" } }]);
  });

  it("delivers a claim message whole", async () => {
    const { a, bMsgs } = pair("device-aaa", "device-bbb");
    await a.connect();
    await flush();
    await flush();
    expect(await a.send("device-bbb", { t: "claim", active: "device-bbb" })).toBe(true);
    await flush();
    expect(bMsgs).toEqual([{ from: "device-aaa", msg: { t: "claim", active: "device-bbb" } }]);
  });

  it("remembers the name each peer sent with its signal", async () => {
    installFakeRtc();
    FakePC.all.clear();
    const states: DeviceLinkState[] = [];
    const a = new DeviceLink("device-aaa", { onState: state => states.push(state) });
    const b = new DeviceLink("device-bbb", { onState: () => {} });
    a.onSignal = sig => { queueMicrotask(() => void b.handleSignal("device-aaa", sig, "Chrome on Linux")); };
    b.onSignal = sig => { queueMicrotask(() => void a.handleSignal("device-bbb", sig, "Safari on iPhone")); };
    await a.connect();
    await flush();
    await flush();
    expect(a.connectedPeers).toEqual(["device-bbb"]);
    expect(states.at(-1)?.peerNames).toEqual({ "device-bbb": "Safari on iPhone" });
  });

  it("closes cleanly and fires no callbacks afterwards", async () => {
    const { a, states } = pair("device-aaa", "device-bbb");
    await a.connect();
    await flush();
    await flush();
    const count = states.a.length;
    a.close();
    expect(a.connectedPeers).toEqual([]);
    const pc = [...FakePC.all.values()].find(candidate => candidate.connectionState !== "closed");
    if (pc) {
      pc.connectionState = "failed";
      pc.onconnectionstatechange?.();
    }
    expect(states.a.length).toBe(count);
  });
});
