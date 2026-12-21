import { useEffect } from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { finalizeEvent, generateSecretKey, getPublicKey, nip44 } from "nostr-tools";
import type { NostrEvent } from "@nostrify/nostrify";
import { COLLAB_PLAYLIST_OP_KIND, COLLAB_PLAYLIST_TOPIC, collabPlaylistCoordinate } from "@/lib/collabPlaylists";
import { COLLAB_PLAYLIST_SIGNAL_KIND, collabSignalTags } from "@/lib/collabPlaylistLive";
import { RoomMesh, parseRoomSignal, type RoomMeshMessage, type RtcSignal } from "@/lib/roomRtc";
import { useCollabPlaylistLive, type CollabLivePlaylist, type CollabPlaylistLiveState } from "@/hooks/useCollabPlaylistLive";

const mocks = vi.hoisted(() => ({
  user: null as unknown,
  nostr: null as unknown,
  listeners: [] as Array<(event: NostrEvent) => void>,
  published: [] as NostrEvent[],
}));

vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: mocks.user }) }));
vi.mock("@nostrify/react", () => ({ useNostr: () => ({ nostr: mocks.nostr }) }));
vi.mock("@/hooks/useAppContext", () => ({
  useAppContext: () => ({
    config: {
      relayMetadata: { relays: [{ url: "wss://relay.test", read: true, write: true }], updatedAt: 0 },
      excludedUserRelays: { read: [], write: [] },
    },
    updateConfig: () => {},
  }),
}));
vi.mock("@/lib/roomLiveChannel", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/roomLiveChannel")>();
  return {
    ...actual,
    subscribeLive: ({ onEvent, signal }: { onEvent: (event: NostrEvent) => void; signal: AbortSignal }) => {
      mocks.listeners.push(onEvent);
      signal.addEventListener("abort", () => {
        const index = mocks.listeners.indexOf(onEvent);
        if (index >= 0) mocks.listeners.splice(index, 1);
      });
    },
  };
});

/** Just enough of RTCDataChannel/RTCPeerConnection to run RoomMesh instances against each other. */
class FakeDC {
  readyState: "connecting" | "open" | "closed" = "connecting";
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (e: { data: unknown }) => void;
  peer?: FakeDC;
  /** Messages sent before the remote channel opened, delivered when it does (like SCTP buffering). */
  pending: string[] = [];
  constructor(readonly label: string) {}
  open() {
    if (this.readyState === "open") return;
    this.readyState = "open";
    this.onopen?.();
    const queued = this.peer?.pending ?? [];
    if (this.peer) this.peer.pending = [];
    for (const data of queued) queueMicrotask(() => this.onmessage?.({ data }));
  }
  close() {
    if (this.readyState === "closed") return;
    this.readyState = "closed";
    this.onclose?.();
  }
  send(data: string) {
    if (this.peer?.readyState === "open") queueMicrotask(() => this.peer?.onmessage?.({ data }));
    else this.pending.push(data);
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

const ID = "road-trip";
const track = (n: number) => n.toString(16).padStart(64, "0");
const ownerSk = generateSecretKey();
const ownerPk = getPublicKey(ownerSk);
const collabSk = generateSecretKey();
const collabPk = getPublicKey(collabSk);
const strangerSk = generateSecretKey();
const strangerPk = getPublicKey(strangerSk);
const coordinate = collabPlaylistCoordinate(ownerPk, ID);

function conversationKey(sk: Uint8Array, pubkey: string): Uint8Array {
  return nip44.v2.utils.getConversationKey(sk, pubkey);
}

const ownerUser = {
  pubkey: ownerPk,
  signer: {
    signEvent: async (template: Parameters<typeof finalizeEvent>[0]) => finalizeEvent(template, ownerSk),
    nip44: {
      encrypt: async (peer: string, plaintext: string) => nip44.v2.encrypt(plaintext, conversationKey(ownerSk, peer)),
      decrypt: async (peer: string, ciphertext: string) => nip44.v2.decrypt(ciphertext, conversationKey(ownerSk, peer)),
    },
  },
};

function publish(event: NostrEvent) {
  queueMicrotask(() => {
    for (const listener of [...mocks.listeners]) listener(event);
  });
}

/** The other side of the mesh: a collaborator who speaks the signal protocol directly. */
let activePeer: RoomMesh | undefined;

function startPeer() {
  const received: Array<{ from: string; msg: RoomMeshMessage }> = [];
  const mesh = new RoomMesh({ onMessage: (from, msg) => received.push({ from, msg }) }, collabPk);
  mesh.onSignal = (_peer, sig: RtcSignal) => {
    const content = nip44.v2.encrypt(JSON.stringify({ from: collabPk, sig }), conversationKey(collabSk, ownerPk));
    const event = finalizeEvent({
      kind: COLLAB_PLAYLIST_SIGNAL_KIND,
      created_at: Math.floor(Date.now() / 1000),
      tags: collabSignalTags(coordinate, ownerPk),
      content,
    }, collabSk) as unknown as NostrEvent;
    publish(event);
  };
  activePeer = mesh;
  return { mesh, received };
}

function deliverToPeer(event: NostrEvent, mesh: RoomMesh) {
  const plain = nip44.v2.decrypt(event.content, conversationKey(collabSk, event.pubkey));
  const payload = parseRoomSignal(JSON.parse(plain));
  if (!payload) throw new Error("Expected a signal payload");
  return mesh.handleSignal(payload.from, payload.sig);
}

function signedOp(sk: Uint8Array, ops: unknown[], createdAt = 1700000000): NostrEvent {
  return finalizeEvent({
    kind: COLLAB_PLAYLIST_OP_KIND,
    created_at: createdAt,
    tags: [["a", coordinate], ["t", COLLAB_PLAYLIST_TOPIC]],
    content: JSON.stringify({ ops }),
  }, sk) as unknown as NostrEvent;
}

function snapshotEvent(): NostrEvent {
  return finalizeEvent({
    kind: 30003,
    created_at: 1699999000,
    tags: [["d", ID], ["title", "Road trip"], ["ostrify-collaborator", collabPk], ["e", track(1)], ["e", track(2)]],
    content: "",
  }, ownerSk) as unknown as NostrEvent;
}

let latest: CollabPlaylistLiveState | undefined;

function Harness({ playlist }: { playlist: CollabLivePlaylist }) {
  const state = useCollabPlaylistLive(playlist);
  useEffect(() => {
    latest = state;
  });
  return null;
}

let queryClient: QueryClient;

function renderOwner() {
  queryClient = new QueryClient();
  queryClient.setQueryData(["playlists", ownerPk, "relays"], [{
    id: ID,
    event: snapshotEvent(),
    trackIds: [track(1), track(2)],
    collaborators: [collabPk],
    collabAppliedOpIds: [],
    pendingOpIds: [],
  }]);
  return render(
    <QueryClientProvider client={queryClient}>
      <Harness playlist={{ ownerPubkey: ownerPk, id: ID, collaborators: [collabPk] }} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = FakePC;
  FakePC.all.clear();
  FakePC.next = 0;
  mocks.listeners = [];
  mocks.published = [];
  mocks.user = ownerUser;
  mocks.nostr = {
    relay: () => ({
      event: async (event: NostrEvent) => {
        mocks.published.push(event);
        // Signals from the owner go to the test peer once it exists; everything else fans out to
        // the hook's live subscription, like a relay would.
        if (event.pubkey === ownerPk && activePeer) await deliverToPeer(event, activePeer);
        else publish(event);
      },
    }),
  };
  latest = undefined;
  activePeer = undefined;
});

afterEach(() => {
  cleanup();
  FakePC.all.clear();
  vi.restoreAllMocks();
});

describe("useCollabPlaylistLive", () => {
  it("connects to a collaborator over encrypted signals, shares presence and cursor, and applies live operations", async () => {
    const view = renderOwner();
    await waitFor(() => expect(latest?.active).toBe(true));

    // The impolite peer (higher pubkey) offers first. Whichever side that is, the owner's signal
    // event is encrypted, addressed to the collaborator and tagged with the playlist.
    const peer = startPeer();
    if (ownerPk > collabPk) {
      await waitFor(() => expect(mocks.published.length).toBeGreaterThan(0), { timeout: 3000 });
      for (const event of [...mocks.published]) await deliverToPeer(event, peer.mesh);
    } else {
      await peer.mesh.connect(ownerPk);
    }

    await waitFor(() => expect(peer.mesh.isConnected(ownerPk)).toBe(true));
    await waitFor(() => expect(latest?.peers.has(collabPk)).toBe(true));

    const signal = mocks.published.find(event => event.pubkey === ownerPk)!;
    expect(signal.kind).toBe(COLLAB_PLAYLIST_SIGNAL_KIND);
    expect(signal.tags).toEqual(expect.arrayContaining([["a", coordinate], ["p", collabPk], ["t", COLLAB_PLAYLIST_TOPIC]]));
    expect(signal.content).not.toContain("offer");

    // The owner announces presence on connect; the collaborator answers with the track they are on.
    await waitFor(() => expect(peer.received.some(({ msg }) => msg.t === "collab-presence")).toBe(true));
    act(() => {
      peer.mesh.broadcast({ t: "collab-presence", pubkey: collabPk, at: Date.now(), trackId: track(2) });
    });
    await waitFor(() => expect(latest?.presence.get(collabPk)?.trackId).toBe(track(2)));

    // Moving the cursor sends the new track to the collaborator.
    act(() => latest?.cursor(track(1)));
    await waitFor(() => {
      const presence = peer.received.filter(({ msg }) => msg.t === "collab-presence").map(({ msg }) => msg as { trackId: string | null; pubkey: string });
      expect(presence.at(-1)).toMatchObject({ pubkey: ownerPk, trackId: track(1) });
    });

    // A signed operation from the collaborator lands in the owner's cached playlist immediately.
    const add = signedOp(collabSk, [{ op: "add", trackId: track(3) }]);
    act(() => {
      peer.mesh.broadcast({ t: "collab-op", event: add });
    });
    await waitFor(() => {
      const playlists = queryClient.getQueryData<Array<{ trackIds: string[]; pendingOpIds: string[] }>>(["playlists", ownerPk, "relays"]);
      expect(playlists?.[0].trackIds).toEqual([track(1), track(2), track(3)]);
      expect(playlists?.[0].pendingOpIds).toEqual([add.id]);
    });

    // Operations from a stranger or with tampered content are ignored.
    const stranger = signedOp(strangerSk, [{ op: "add", trackId: track(9) }]);
    const tampered = { ...signedOp(collabSk, [{ op: "add", trackId: track(4) }]), content: JSON.stringify({ ops: [{ op: "add", trackId: track(9) }] }) };
    act(() => {
      peer.mesh.broadcast({ t: "collab-op", event: stranger });
      peer.mesh.broadcast({ t: "collab-op", event: tampered });
      peer.mesh.broadcast({ t: "collab-op", event: { ...add, pubkey: strangerPk } });
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    const playlists = queryClient.getQueryData<Array<{ trackIds: string[] }>>(["playlists", ownerPk, "relays"]);
    expect(playlists?.[0].trackIds).toEqual([track(1), track(2), track(3)]);

    // Leaving clears the collaborator from the presence strip.
    act(() => {
      peer.mesh.broadcast({ t: "collab-presence", pubkey: collabPk, at: Date.now(), trackId: null, leaving: true });
    });
    await waitFor(() => expect(latest?.presence.has(collabPk)).toBe(false));

    // Closing the page tells the collaborator we left.
    act(() => view.unmount());
    await waitFor(() => {
      const leaving = peer.received.some(({ msg }) => msg.t === "collab-presence" && msg.pubkey === ownerPk && msg.leaving === true);
      expect(leaving).toBe(true);
    });
  });

  it("stays idle without a collaborator or NIP-44 signer", async () => {
    const view = renderOwner();
    view.unmount();
    mocks.user = { pubkey: ownerPk, signer: { signEvent: ownerUser.signer.signEvent } };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Harness playlist={{ ownerPubkey: ownerPk, id: ID, collaborators: [collabPk] }} />
      </QueryClientProvider>,
    );
    expect(latest?.active).toBe(false);
    expect(mocks.listeners).toHaveLength(0);

    cleanup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Harness playlist={{ ownerPubkey: ownerPk, id: ID, collaborators: [] }} />
      </QueryClientProvider>,
    );
    expect(latest?.active).toBe(false);
  });
});
