import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceChannelMessage } from "@/lib/deviceRtc";

const mocks = vi.hoisted(() => {
  interface PeerInfo {
    deviceId: string;
    name?: string;
  }

  interface SignalEvents {
    onWelcome: (peers: PeerInfo[]) => void;
    onPeerJoined: (peer: PeerInfo) => void;
    onPeerLeft: (deviceId: string) => void;
    onOffer: (from: string, data: string, name?: string) => void;
    onAnswer: (from: string, data: string, name?: string) => void;
  }

  interface SignalOptions {
    roomId: string;
    deviceId: string;
    name?: string;
    events: SignalEvents;
  }

  interface LinkState {
    peers: string[];
    peerNames: Record<string, string>;
    busy: boolean;
  }

  interface LinkHandlers {
    onState?: (state: LinkState) => void;
    onMessage?: (from: string, msg: DeviceChannelMessage) => void;
  }

  interface DeviceSignal {
    kind: "offer" | "answer";
    data: string;
  }

  const signaling: FakeSignalClient[] = [];
  const links: FakeDeviceLink[] = [];

  class FakeSignalClient {
    options: SignalOptions;
    started = false;
    stopped = false;
    offers: string[] = [];
    answers: string[] = [];
    failOffers = false;
    failAnswers = false;

    constructor(options: SignalOptions) {
      this.options = options;
      signaling.push(this);
    }

    start(): void {
      this.started = true;
    }

    stop(): void {
      this.stopped = true;
    }

    sendOffer(data: string): boolean {
      if (this.failOffers) return false;
      this.offers.push(data);
      return true;
    }

    sendAnswer(data: string): boolean {
      if (this.failAnswers) return false;
      this.answers.push(data);
      return true;
    }

    welcome(peers: PeerInfo[]): void {
      this.options.events.onWelcome(peers);
    }

    peerJoined(peer: PeerInfo): void {
      this.options.events.onPeerJoined(peer);
    }

    peerLeft(deviceId: string): void {
      this.options.events.onPeerLeft(deviceId);
    }

    offer(from: string, data: string, name?: string): void {
      this.options.events.onOffer(from, data, name);
    }

    answer(from: string, data: string, name?: string): void {
      this.options.events.onAnswer(from, data, name);
    }
  }

  class FakeDeviceLink {
    selfId: string;
    handlers: LinkHandlers;
    connected = new Set<string>();
    peerNames: Record<string, string> = {};
    closed = false;
    busy = false;
    connectCalls = 0;
    cancelOfferCalls = 0;
    cancelCalls = 0;
    signals: Array<{ from: string; sig: DeviceSignal; name?: string }> = [];
    sent: Array<{ peer: string; msg: DeviceChannelMessage }> = [];
    onSignal?: (sig: DeviceSignal) => void;

    constructor(selfId: string, handlers: LinkHandlers) {
      this.selfId = selfId;
      this.handlers = handlers;
      links.push(this);
    }

    connect(): Promise<boolean> {
      this.connectCalls += 1;
      if (this.closed || this.connected.size > 0 || this.busy) return Promise.resolve(false);
      this.busy = true;
      this.emitState();
      return Promise.resolve(true);
    }

    cancelOffer(): void {
      this.cancelOfferCalls += 1;
      this.busy = false;
      this.emitState();
    }

    cancel(): void {
      this.cancelCalls += 1;
      this.busy = false;
      this.emitState();
    }

    handleSignal(from: string, sig: DeviceSignal, name?: string): Promise<void> {
      this.signals.push({ from, sig, name });
      return Promise.resolve();
    }

    isConnected(peer: string): boolean {
      return this.connected.has(peer);
    }

    send(peer: string, msg: DeviceChannelMessage): Promise<boolean> {
      if (!this.connected.has(peer)) return Promise.resolve(false);
      this.sent.push({ peer, msg });
      return Promise.resolve(true);
    }

    broadcast(): Promise<number> {
      return Promise.resolve(this.connected.size);
    }

    close(): void {
      this.closed = true;
      this.connected.clear();
    }

    emitState(peers = [...this.connected], peerNames = this.peerNames, busy = this.busy): void {
      this.connected = new Set(peers);
      this.handlers.onState?.({ peers, peerNames, busy });
    }

    emitMessage(from: string, msg: DeviceChannelMessage): void {
      if (this.closed) return;
      this.handlers.onMessage?.(from, msg);
    }
  }

  return { FakeSignalClient, FakeDeviceLink, signaling, links };
});

vi.mock("@/lib/deviceSignalClient", () => ({ DeviceSignalClient: mocks.FakeSignalClient }));
vi.mock("@/lib/deviceRtc", () => ({ DeviceLink: mocks.FakeDeviceLink }));

import { DeviceLinkController, type DevicePairingEvent, type LinkSnapshot } from "@/lib/deviceLinkController";
import { readPairings, savePairing, type DevicePairing } from "@/lib/devicePairings";
import {
  PAIRING_TOKEN_TTL_MS,
  createPairingSecret,
  decodePairingToken,
  encodePairingToken,
  pairingRoomId,
  type PairingTokenPayload,
} from "@/lib/deviceSignalProtocol";
import { createPairingInvite, createPairingPayload } from "@/lib/devicePairings";

const OWNER = "a".repeat(64);
const OTHER_OWNER = "b".repeat(64);
const THIS = "1".repeat(32);
const PEER = "2".repeat(32);
const OTHER_PEER = "3".repeat(32);
const SDP_OFFER = "b2ZmZXI=";
const SDP_ANSWER = "YW5zd2Vy";

function pairing(secret: string, peerDeviceId: string, peerName = "Safari on iPhone") {
  return {
    secret,
    peerDeviceId,
    peerName,
    pairedAt: 1_700_000_000_000,
  };
}

function setup(overrides: { deviceId?: string; deviceName?: string } = {}) {
  const states: LinkSnapshot[] = [];
  const pairingUpdates: Array<{ owner: string; pairings: DevicePairing[] }> = [];
  const pairedEvents: DevicePairingEvent[] = [];
  const messages: Array<{ from: string; msg: DeviceChannelMessage }> = [];
  const controller = new DeviceLinkController({
    deviceId: overrides.deviceId ?? THIS,
    deviceName: overrides.deviceName ?? "Chrome on Linux",
    onState: state => states.push(state),
    onPairings: (owner, pairings) => pairingUpdates.push({ owner, pairings }),
    onPaired: event => pairedEvents.push(event),
    onMessage: (from, msg) => messages.push({ from, msg }),
  });
  return {
    controller,
    states,
    pairingUpdates,
    pairedEvents,
    messages,
    latestState: () => states.at(-1),
  };
}

function latestSignaling() {
  const client = mocks.signaling.at(-1);
  if (!client) throw new Error("No signaling client was created");
  return client;
}

function latestLink() {
  const link = mocks.links.at(-1);
  if (!link) throw new Error("No link was created");
  return link;
}

function joinToken(overrides: Partial<PairingTokenPayload> = {}, now = Date.now()): string {
  return encodePairingToken(createPairingPayload({
    owner: OWNER,
    deviceId: PEER,
    deviceName: "Safari on iPhone",
    now,
    ...overrides,
  }));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  localStorage.clear();
  mocks.signaling.length = 0;
  mocks.links.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("DeviceLinkController lifecycle", () => {
  it("opens a signaling room for each stored pairing while enabled and closes them on disable", () => {
    const firstSecret = createPairingSecret();
    const secondSecret = createPairingSecret();
    savePairing(OWNER, pairing(firstSecret, PEER));
    savePairing(OWNER, {
      secret: secondSecret,
      peerDeviceId: OTHER_PEER,
      pairedAt: 1_700_000_000_001,
    });
    const { controller, latestState } = setup();

    controller.setEnabled(true, OWNER);
    expect(mocks.signaling).toHaveLength(2);
    const first = mocks.signaling.find(client => client.options.roomId === pairingRoomId(firstSecret));
    const second = mocks.signaling.find(client => client.options.roomId === pairingRoomId(secondSecret));
    expect(first?.started).toBe(true);
    expect(first?.options.deviceId).toBe(THIS);
    expect(first?.options.name).toBe("Chrome on Linux");
    expect(second?.started).toBe(true);
    expect(latestState()).toEqual({ peers: [], peerNames: {}, busy: false });

    // Re-enabling the same account is a no-op; another account replaces the rooms.
    controller.setEnabled(true, OWNER);
    expect(mocks.signaling).toHaveLength(2);
    controller.setEnabled(true, OTHER_OWNER);
    expect(mocks.signaling).toHaveLength(2);
    expect(mocks.signaling.every(client => client.stopped)).toBe(true);

    controller.setEnabled(false, OTHER_OWNER);
    controller.setEnabled(false, undefined);
    expect(latestState()).toEqual({ peers: [], peerNames: {}, busy: false });
  });

  it("requires an active account to create invites and rejects invitations before enable", () => {
    const { controller } = setup();
    expect(controller.createInvite(OWNER)).toBeNull();
    controller.setEnabled(true, OWNER);
    expect(controller.createInvite(OTHER_OWNER)).toBeNull();
    controller.dispose();
  });

  it("creates one active invite room at a time, and cancels it cleanly", () => {
    const { controller, latestState } = setup();
    controller.setEnabled(true, OWNER);

    const firstInvite = controller.createInvite(OWNER);
    const firstClient = latestSignaling();
    expect(firstInvite).not.toBeNull();
    expect(firstClient.started).toBe(true);
    const inviteUrl = new URL(firstInvite!.url);
    expect(inviteUrl.pathname).toBe("/pair");
    expect(inviteUrl.hash).toBe(`#${firstInvite!.token}`);
    expect(firstInvite!.expiresAt).toBe(Date.now() + PAIRING_TOKEN_TTL_MS);

    const secondInvite = controller.createInvite(OWNER);
    expect(secondInvite?.secret).not.toBe(firstInvite!.secret);
    expect(firstClient.stopped).toBe(true);
    const secondClient = latestSignaling();

    controller.cancelInvite(secondInvite!.secret);
    expect(secondClient.stopped).toBe(true);
    expect(latestState()).toEqual({ peers: [], peerNames: {}, busy: false });
    controller.dispose();
  });

  it("closes an unlinked invite or join when its token expires, but keeps a saved pairing", () => {
    const { controller, latestState } = setup();
    controller.setEnabled(true, OWNER);
    const invite = controller.createInvite(OWNER)!;
    vi.advanceTimersByTime(PAIRING_TOKEN_TTL_MS);
    expect(latestSignaling().stopped).toBe(true);
    expect(latestState()).toEqual({ peers: [], peerNames: {}, busy: false });

    const token = joinToken({}, Date.now());
    expect(controller.joinPairing(token, OWNER).ok).toBe(true);
    const joinClient = latestSignaling();
    vi.advanceTimersByTime(PAIRING_TOKEN_TTL_MS);
    expect(joinClient.stopped).toBe(true);
    expect(latestState()).toEqual({ peers: [], peerNames: {}, busy: false });
    expect(readPairings(OWNER)).toEqual([]);
    expect(invite.secret).not.toBe("");
    controller.dispose();
  });
});

describe("DeviceLinkController pairing rooms", () => {
  it("validates a join token before opening a room", () => {
    const { controller } = setup();
    expect(controller.joinPairing("not-a-token", OWNER)).toEqual({
      ok: false,
      reason: "This pairing link is invalid or has expired.",
    });
    expect(controller.joinPairing(joinToken({}, Date.now() - PAIRING_TOKEN_TTL_MS), OWNER)).toEqual({
      ok: false,
      reason: "This pairing link is invalid or has expired.",
    });
    const valid = joinToken();
    expect(controller.joinPairing(valid, OTHER_OWNER)).toEqual({
      ok: false,
      reason: "This pairing link belongs to a different account.",
    });

    // A link created by this same browser is rejected.
    const ownInvite = createPairingInvite({ owner: OWNER, deviceId: THIS, now: Date.now() });
    expect(controller.joinPairing(ownInvite.token, OWNER)).toEqual({
      ok: false,
      reason: "This is a pairing link from this browser.",
    });
    expect(controller.joinPairing(valid, OWNER)).toEqual({
      ok: false,
      reason: "Linking is not ready yet. Try again.",
    });

    controller.setEnabled(true, OWNER);
    expect(controller.joinPairing(valid, OWNER).ok).toBe(true);
    expect(mocks.signaling).toHaveLength(1);
    expect(latestSignaling().options.roomId).toBe(pairingRoomId(decodePairingToken(valid)?.s ?? ""));
    controller.dispose();
  });

  it("joins the invite room, binds the expected peer and opens the offer from the lower device ID", () => {
    const { controller, latestState } = setup();
    controller.setEnabled(true, OWNER);
    const invite = createPairingInvite({
      owner: OWNER,
      deviceId: PEER,
      deviceName: "  Safari\n on iPhone  ",
      now: Date.now(),
    });
    const result = controller.joinPairing(invite.token, OWNER);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("join failed");
    expect(result.payload.p).toBe(OWNER);
    const signaling = latestSignaling();
    expect(signaling.options.roomId).toBe(invite.roomId);

    signaling.welcome([{ deviceId: OTHER_PEER, name: "Wrong browser" }]);
    expect(mocks.links).toHaveLength(0);

    signaling.welcome([{ deviceId: PEER, name: "  Safari\n on iPhone  " }]);
    const link = latestLink();
    expect(link.connectCalls).toBe(1);
    expect(latestState()).toEqual({ peers: [], peerNames: {}, busy: true });

    // A different peer joining later is ignored; the token already names the expected device.
    signaling.peerJoined({ deviceId: OTHER_PEER, name: "Wrong browser" });
    expect(mocks.links).toHaveLength(1);
    controller.dispose();
  });

  it("does not open an offer from the higher device ID", () => {
    const { controller, latestState } = setup({ deviceId: OTHER_PEER });
    controller.setEnabled(true, OWNER);
    const invite = createPairingInvite({ owner: OWNER, deviceId: PEER, now: Date.now() });
    controller.joinPairing(invite.token, OWNER);
    latestSignaling().welcome([{ deviceId: PEER, name: "Safari on iPhone" }]);
    expect(mocks.links).toHaveLength(1);
    expect(latestLink().connectCalls).toBe(0);
    expect(latestState()).toEqual({ peers: [], peerNames: {}, busy: false });
    controller.dispose();
  });

  it("relays offers and answers through the signaling client and drops failed sends", () => {
    const { controller } = setup();
    controller.setEnabled(true, OWNER);
    const invite = controller.createInvite(OWNER)!;
    const signaling = latestSignaling();

    signaling.peerJoined({ deviceId: PEER, name: "Safari on iPhone" });
    const link = latestLink();
    expect(link.connectCalls).toBe(1);

    link.onSignal?.({ kind: "offer", data: SDP_OFFER });
    link.onSignal?.({ kind: "answer", data: SDP_ANSWER });
    expect(signaling.offers).toEqual([SDP_OFFER]);
    expect(signaling.answers).toEqual([SDP_ANSWER]);

    signaling.failOffers = true;
    signaling.failAnswers = true;
    link.onSignal?.({ kind: "offer", data: SDP_OFFER });
    link.onSignal?.({ kind: "answer", data: SDP_ANSWER });
    expect(link.cancelOfferCalls).toBe(1);
    expect(link.cancelCalls).toBe(1);
    expect(invite.secret).toBeTruthy();
    controller.dispose();
  });

  it("forwards valid signals with sanitized peer names and ignores unexpected senders", () => {
    const { controller, latestState } = setup();
    controller.setEnabled(true, OWNER);
    const invite = createPairingInvite({ owner: OWNER, deviceId: PEER, now: Date.now() });
    controller.joinPairing(invite.token, OWNER);
    const signaling = latestSignaling();

    signaling.offer(OTHER_PEER, SDP_OFFER, "Wrong browser");
    expect(mocks.links).toHaveLength(0);

    signaling.offer(PEER, SDP_OFFER, "  Safari\n on iPhone  ");
    const link = latestLink();
    expect(link.signals).toEqual([{
      from: PEER,
      sig: { kind: "offer", data: SDP_OFFER },
      name: "Safari on iPhone",
    }]);

    signaling.answer(THIS, SDP_ANSWER);
    expect(link.signals).toHaveLength(1);
    signaling.answer(OTHER_PEER, SDP_ANSWER);
    expect(link.signals).toHaveLength(1);

    signaling.answer(PEER, SDP_ANSWER, "  Safari\r on iPhone ");
    expect(link.signals.at(-1)).toEqual({
      from: PEER,
      sig: { kind: "answer", data: SDP_ANSWER },
      name: "Safari on iPhone",
    });

    link.emitState([PEER], { [PEER]: "Safari on iPhone" });
    expect(latestState()).toEqual({
      peers: [PEER],
      peerNames: { [PEER]: "Safari on iPhone" },
      busy: false,
    });
    controller.dispose();
  });

  it("saves an invite pairing only after its data channel opens, then ignores other browsers", () => {
    const { controller, pairingUpdates, pairedEvents, states } = setup();
    controller.setEnabled(true, OWNER);
    const invite = controller.createInvite(OWNER)!;
    const signaling = latestSignaling();

    signaling.peerJoined({ deviceId: PEER, name: "  Safari\n on iPhone  " });
    const link = latestLink();
    expect(readPairings(OWNER)).toEqual([]);

    link.emitState([], { [PEER]: "Safari on iPhone" }, true);
    expect(readPairings(OWNER)).toEqual([]);
    expect(pairingUpdates).toEqual([]);

    link.emitState([PEER], { [PEER]: "Safari on iPhone" }, false);
    const stored = readPairings(OWNER);
    expect(stored).toEqual([{
      secret: invite.secret,
      peerDeviceId: PEER,
      peerName: "Safari on iPhone",
      pairedAt: Date.now(),
      roomId: invite.roomId,
    }]);
    expect(pairingUpdates).toEqual([{ owner: OWNER, pairings: stored }]);
    expect(pairedEvents).toEqual([{
      owner: OWNER,
      pairing: stored[0],
      role: "initiator",
    }]);
    expect(states.at(-1)).toEqual({
      peers: [PEER],
      peerNames: { [PEER]: "Safari on iPhone" },
      busy: false,
    });

    // The token expiry was cleared once the pairing became a stored one.
    vi.advanceTimersByTime(PAIRING_TOKEN_TTL_MS + 1_000);
    expect(signaling.stopped).toBe(false);
    expect(link.closed).toBe(false);

    // The invite room is now bound to the browser that paired; another peer is ignored.
    signaling.peerJoined({ deviceId: OTHER_PEER, name: "Other browser" });
    expect(mocks.links).toHaveLength(1);
    expect(states.at(-1)?.peers).toEqual([PEER]);
    controller.dispose();
  });

  it("reports a joining browser as the joiner once its channel opens, and does not report stored reconnects", () => {
    const storedSecret = createPairingSecret();
    savePairing(OWNER, pairing(storedSecret, PEER));
    const { controller, pairedEvents } = setup();
    controller.setEnabled(true, OWNER);
    const storedClient = latestSignaling();
    storedClient.welcome([{ deviceId: PEER, name: "Safari on iPhone" }]);
    latestLink().emitState([PEER], { [PEER]: "Safari on iPhone" }, false);
    expect(pairedEvents).toEqual([]);

    const invite = createPairingInvite({
      owner: OWNER,
      deviceId: OTHER_PEER,
      deviceName: "Firefox on Android",
      now: Date.now(),
    });
    expect(controller.joinPairing(invite.token, OWNER).ok).toBe(true);
    const joinClient = latestSignaling();
    joinClient.welcome([{ deviceId: OTHER_PEER, name: "Firefox on Android" }]);
    latestLink().emitState([OTHER_PEER], { [OTHER_PEER]: "Firefox on Android" }, false);

    expect(pairedEvents).toHaveLength(1);
    expect(pairedEvents[0]).toMatchObject({
      owner: OWNER,
      role: "joiner",
      pairing: { secret: invite.secret, peerDeviceId: OTHER_PEER, peerName: "Firefox on Android" },
    });
    controller.dispose();
  });

  it("replaces an older pairing to the same browser and closes its room", () => {
    const oldSecret = createPairingSecret();
    savePairing(OWNER, pairing(oldSecret, PEER, "Safari on iPhone"));
    const { controller, pairingUpdates } = setup();
    controller.setEnabled(true, OWNER);
    const oldSignaling = mocks.signaling.find(client => client.options.roomId === pairingRoomId(oldSecret))!;
    oldSignaling.welcome([{ deviceId: PEER, name: "Safari on iPhone" }]);
    const oldLink = latestLink();
    oldLink.emitState([PEER], { [PEER]: "Safari on iPhone" });

    const invite = controller.createInvite(OWNER)!;
    const newSignaling = latestSignaling();
    newSignaling.peerJoined({ deviceId: PEER, name: "Safari on iPhone" });
    const newLink = latestLink();
    newLink.emitState([PEER], { [PEER]: "Safari on iPhone" });

    expect(readPairings(OWNER).map(item => item.secret)).toEqual([invite.secret]);
    expect(oldSignaling.stopped).toBe(true);
    expect(oldLink.closed).toBe(true);
    expect(newSignaling.stopped).toBe(false);
    expect(newLink.closed).toBe(false);
    expect(pairingUpdates.at(-1)?.pairings.map(item => item.secret)).toEqual([invite.secret]);
    controller.dispose();
  });

  it("handles peer leave by closing its link and reopens on the next visit", () => {
    const secret = createPairingSecret();
    savePairing(OWNER, pairing(secret, PEER));
    const { controller, latestState } = setup();
    controller.setEnabled(true, OWNER);
    const signaling = latestSignaling();
    signaling.welcome([{ deviceId: PEER, name: "Safari on iPhone" }]);
    const firstLink = latestLink();
    firstLink.emitState([PEER], { [PEER]: "Safari on iPhone" });
    expect(latestState()?.peers).toEqual([PEER]);

    signaling.peerLeft(OTHER_PEER);
    expect(firstLink.closed).toBe(false);

    signaling.peerLeft(PEER);
    expect(firstLink.closed).toBe(true);
    expect(latestState()).toEqual({ peers: [], peerNames: {}, busy: false });

    signaling.peerJoined({ deviceId: PEER, name: "Safari on iPhone" });
    const secondLink = latestLink();
    expect(secondLink).not.toBe(firstLink);
    expect(secondLink.connectCalls).toBe(1);
    controller.dispose();
  });

  it("unlinks one pairing, closes its room and reports the remaining pairings", () => {
    const firstSecret = createPairingSecret();
    const secondSecret = createPairingSecret();
    savePairing(OWNER, pairing(firstSecret, PEER));
    savePairing(OWNER, pairing(secondSecret, OTHER_PEER, "Firefox on Android"));
    const { controller, pairingUpdates, latestState } = setup();
    controller.setEnabled(true, OWNER);
    const firstClient = mocks.signaling.find(client => client.options.roomId === pairingRoomId(firstSecret))!;
    const secondClient = mocks.signaling.find(client => client.options.roomId === pairingRoomId(secondSecret))!;
    firstClient.welcome([{ deviceId: PEER, name: "Safari on iPhone" }]);
    const firstLink = latestLink();
    firstLink.emitState([PEER], { [PEER]: "Safari on iPhone" }, false);
    secondClient.welcome([{ deviceId: OTHER_PEER, name: "Firefox on Android" }]);
    const secondLink = latestLink();
    secondLink.emitState([OTHER_PEER], { [OTHER_PEER]: "Firefox on Android" }, false);

    const remaining = controller.unlinkPairing(OWNER, firstSecret);
    expect(remaining.map(item => item.secret)).toEqual([secondSecret]);
    expect(readPairings(OWNER).map(item => item.secret)).toEqual([secondSecret]);
    expect(firstClient.stopped).toBe(true);
    expect(firstLink.closed).toBe(true);
    expect(secondClient.stopped).toBe(false);
    expect(secondLink.closed).toBe(false);
    expect(pairingUpdates.at(-1)?.pairings.map(item => item.secret)).toEqual([secondSecret]);
    expect(latestState()).toEqual({
      peers: [OTHER_PEER],
      peerNames: { [OTHER_PEER]: "Firefox on Android" },
      busy: false,
    });
    controller.dispose();
  });
});

describe("DeviceLinkController messaging", () => {
  it("routes send, sendTo, connect and cancel across active pairings", async () => {
    const firstSecret = createPairingSecret();
    const secondSecret = createPairingSecret();
    savePairing(OWNER, pairing(firstSecret, PEER));
    savePairing(OWNER, pairing(secondSecret, OTHER_PEER, "Firefox on Android"));
    const { controller, messages } = setup();
    controller.setEnabled(true, OWNER);
    const firstClient = mocks.signaling.find(client => client.options.roomId === pairingRoomId(firstSecret))!;
    const secondClient = mocks.signaling.find(client => client.options.roomId === pairingRoomId(secondSecret))!;
    firstClient.welcome([{ deviceId: PEER, name: "Safari on iPhone" }]);
    const firstLink = latestLink();
    secondClient.welcome([{ deviceId: OTHER_PEER, name: "Firefox on Android" }]);
    const secondLink = latestLink();
    firstLink.emitState([PEER], { [PEER]: "Safari on iPhone" });
    secondLink.emitState([OTHER_PEER], { [OTHER_PEER]: "Firefox on Android" });

    expect(await controller.send({ t: "done" })).toBe(2);
    expect(await controller.sendTo(PEER, { t: "request" })).toBe(true);
    expect(await controller.sendTo("missing-peer", { t: "request" })).toBe(false);
    expect(firstLink.sent.at(-1)).toEqual({ peer: PEER, msg: { t: "request" } });

    const callsBeforeConnect = firstLink.connectCalls;
    const secondCallsBeforeConnect = secondLink.connectCalls;
    controller.connect();
    expect(firstLink.connectCalls).toBe(callsBeforeConnect + 1);
    expect(secondLink.connectCalls).toBe(secondCallsBeforeConnect + 1);
    controller.cancel();
    expect(firstLink.cancelCalls).toBe(1);
    expect(secondLink.cancelCalls).toBe(1);

    controller.setEnabled(false, OWNER);
    expect(await controller.send({ t: "done" })).toBe(0);
    expect(await controller.sendTo(PEER, { t: "request" })).toBe(false);
    expect(messages).toEqual([]);
    controller.dispose();
  });

  it("forwards data channel messages from each link and stops after dispose", async () => {
    const { controller, messages } = setup();
    controller.setEnabled(true, OWNER);
    const invite = controller.createInvite(OWNER)!;
    latestSignaling().peerJoined({ deviceId: PEER, name: "Safari on iPhone" });
    const link = latestLink();
    const message: DeviceChannelMessage = { t: "snapshot", body: "body" };
    link.emitMessage(PEER, message);
    expect(messages).toEqual([{ from: PEER, msg: message }]);

    controller.dispose();
    expect(latestSignaling().stopped).toBe(true);
    expect(link.closed).toBe(true);
    link.emitMessage(PEER, { t: "done" });
    expect(invite.secret).toBeTruthy();
    expect(messages).toHaveLength(1);
  });
});
