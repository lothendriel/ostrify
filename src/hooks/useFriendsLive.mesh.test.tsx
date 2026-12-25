import { useEffect } from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { finalizeEvent, generateSecretKey, getPublicKey, nip44 } from "nostr-tools";
import type { NostrEvent } from "@nostrify/nostrify";
import type { RoomInvite } from "@/hooks/useListeningRooms";
import { FRIENDS_LIVE_SIGNAL_KIND, FRIENDS_LIVE_TOPIC, MAX_REMOTE_FRIEND_LINKS, noteOwnStatus, pushFriendInvite, type FriendInvitePush } from "@/lib/friendsLive";
import { newRoomKey } from "@/lib/listeningRoom";
import { RoomMesh, parseRoomSignal, type RoomMeshMessage, type RtcSignal } from "@/lib/roomRtc";
import { useFriendsLive, type FriendsLiveState } from "@/hooks/useFriendsLive";

const mocks = vi.hoisted(() => ({
  user: null as unknown,
  nostr: null as unknown,
  listeners: [] as Array<(event: NostrEvent) => void>,
  published: [] as NostrEvent[],
  toasts: [] as Array<{ title?: string; description?: string }>,
  remembered: [] as RoomInvite[],
  remoteSigner: false,
}));

vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user: mocks.user }) }));
vi.mock("@nostrify/react", () => ({ useNostr: () => ({ nostr: mocks.nostr }) }));
vi.mock("@/hooks/useToast", () => ({ useToast: () => ({ toast: (value: { title?: string; description?: string }) => mocks.toasts.push(value) }) }));
vi.mock("@/lib/remoteSigner", () => ({ useRemoteSigner: () => mocks.remoteSigner }));
vi.mock("@/hooks/useListeningRooms", async importOriginal => {
  const actual = await importOriginal<typeof import("@/hooks/useListeningRooms")>();
  return { ...actual, rememberJoined: (_pubkey: string, invite: RoomInvite) => mocks.remembered.push(invite) };
});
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

/** Make the account's key higher than the friend's, so the hook opens the link. */
function keysWithAccountHigher() {
  for (;;) {
    const a = generateSecretKey();
    const b = generateSecretKey();
    if (getPublicKey(a) > getPublicKey(b)) return { selfSk: a, friendSk: b };
  }
}
const { selfSk, friendSk } = keysWithAccountHigher();
const selfPk = getPublicKey(selfSk);
const friendPk = getPublicKey(friendSk);

function liveFriendsBelowSelf(count: number): string[] {
  const peers: string[] = [];
  while (peers.length < count) {
    const pk = getPublicKey(generateSecretKey());
    if (pk < selfPk && pk !== friendPk && !peers.includes(pk)) peers.push(pk);
  }
  return peers;
}

const conversationKey = (sk: Uint8Array, pubkey: string) => nip44.v2.utils.getConversationKey(sk, pubkey);

const selfUser = {
  pubkey: selfPk,
  signer: {
    signEvent: async (template: Parameters<typeof finalizeEvent>[0]) => finalizeEvent(template, selfSk),
    nip44: {
      encrypt: async (peer: string, plaintext: string) => nip44.v2.encrypt(plaintext, conversationKey(selfSk, peer)),
      decrypt: async (peer: string, ciphertext: string) => nip44.v2.decrypt(ciphertext, conversationKey(selfSk, peer)),
    },
  },
};

function publish(event: NostrEvent) {
  queueMicrotask(() => {
    for (const listener of [...mocks.listeners]) listener(event);
  });
}

let activePeer: RoomMesh | undefined;
const peerReceived: Array<{ from: string; msg: RoomMeshMessage }> = [];

function startPeer() {
  peerReceived.length = 0;
  const mesh = new RoomMesh({ onMessage: (from, msg) => peerReceived.push({ from, msg }) }, friendPk);
  mesh.onSignal = (_peer, sig: RtcSignal) => {
    const content = nip44.v2.encrypt(JSON.stringify({ from: friendPk, sig }), conversationKey(friendSk, selfPk));
    const event = finalizeEvent({
      kind: FRIENDS_LIVE_SIGNAL_KIND,
      created_at: Math.floor(Date.now() / 1000),
      tags: [["p", selfPk], ["t", FRIENDS_LIVE_TOPIC]],
      content,
    }, friendSk) as unknown as NostrEvent;
    publish(event);
  };
  activePeer = mesh;
  return mesh;
}

function deliverToPeer(event: NostrEvent, mesh: RoomMesh) {
  const plain = nip44.v2.decrypt(event.content, conversationKey(friendSk, event.pubkey));
  const payload = parseRoomSignal(JSON.parse(plain));
  if (!payload) throw new Error("Expected a signal payload");
  return mesh.handleSignal(payload.from, payload.sig);
}

function friendStatus(createdAt: number, content: string): NostrEvent {
  return finalizeEvent({ kind: 30315, created_at: createdAt, tags: [["d", "music"], ["t", "ostrify:music"]], content }, friendSk) as unknown as NostrEvent;
}

const ROOM = "a".repeat(24);
const track = { id: "track-1", url: "https://example.com/a.mp3", title: "Song", kind: "music" as const, topics: [], pubkey: friendPk, createdAt: 1 };
function invite(): RoomInvite {
  return {
    id: "invite-1", from: friendPk, createdAt: 1700000000, roomId: ROOM, host: friendPk, key: newRoomKey(),
    title: "Friday night", track, queue: [track], queueVersion: 2, members: [friendPk, selfPk],
  };
}

let latest: FriendsLiveState | undefined;

function Harness({ friends, liveFriends, panelOpen }: { friends: string[]; liveFriends: string[]; panelOpen: boolean }) {
  const state = useFriendsLive({ friends, liveFriends: new Set(liveFriends), panelOpen });
  useEffect(() => { latest = state; });
  return null;
}

let queryClient: QueryClient;
const statusKey = ["friend-statuses", selfPk, friendPk, "wss://relay.test"];
const inviteKey = ["listening-room-invites", selfPk, "opening"];

function renderHook(props: { friends?: string[]; liveFriends?: string[]; panelOpen?: boolean } = {}) {
  queryClient = new QueryClient();
  queryClient.setQueryData(statusKey, [friendStatus(100, "Old song")]);
  queryClient.setQueryData(inviteKey, []);
  return render(
    <QueryClientProvider client={queryClient}>
      <Harness friends={props.friends ?? [friendPk]} liveFriends={props.liveFriends ?? [friendPk]} panelOpen={props.panelOpen ?? false} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = FakePC;
  FakePC.all.clear();
  FakePC.next = 0;
  activePeer = undefined;
  peerReceived.length = 0;
  mocks.listeners = [];
  mocks.published = [];
  mocks.toasts = [];
  mocks.remembered = [];
  mocks.remoteSigner = false;
  mocks.user = selfUser;
  mocks.nostr = {
    relay: () => ({
      event: async (event: NostrEvent) => {
        mocks.published.push(event);
        if (event.pubkey === selfPk && activePeer) await deliverToPeer(event, activePeer);
        else publish(event);
      },
    }),
  };
});

afterEach(() => {
  cleanup();
  noteOwnStatus(selfPk, null);
  noteOwnStatus(friendPk, null);
});

describe("useFriendsLive", () => {
  it("stays closed when the panel is shut, nobody is live and no friend is live", async () => {
    renderHook({ liveFriends: [], panelOpen: false });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(mocks.listeners).toHaveLength(0);
    expect(mocks.published).toHaveLength(0);
    expect(latest?.online.size).toBe(0);
  });

  it("links to a live friend, pushes the own status and receives the friend's status", async () => {
    const peer = startPeer();
    renderHook({ liveFriends: [friendPk], panelOpen: false });

    await waitFor(() => expect(peer.isConnected(selfPk)).toBe(true));
    await waitFor(() => expect(latest?.online.has(friendPk)).toBe(true));

    // Own status changes are broadcast over the open link.
    const own = finalizeEvent({ kind: 30315, created_at: 1700000100, tags: [["d", "music"]], content: "My song" }, selfSk) as unknown as NostrEvent;
    act(() => { noteOwnStatus(selfPk, own); });
    await waitFor(() => expect(peerReceived.some(item => item.msg.t === "friend-status" && item.msg.event?.id === own.id)).toBe(true));
    expect(latest?.live).toBe(true);

    // A friend's newer status lands in the cached list at once, without a relay poll.
    const fresh = friendStatus(200, "New song");
    peer.send(selfPk, { t: "friend-status", event: fresh });
    await waitFor(() => expect((queryClient.getQueryData<NostrEvent[]>(statusKey) ?? []).some(event => event.id === fresh.id)).toBe(true));
  });

  it("ignores a status signed by someone other than the friend", async () => {
    const peer = startPeer();
    renderHook({ liveFriends: [friendPk], panelOpen: false });
    await waitFor(() => expect(peer.isConnected(selfPk)).toBe(true));

    const forged = finalizeEvent({ kind: 30315, created_at: 300, tags: [["d", "music"]], content: "Forged" }, selfSk) as unknown as NostrEvent;
    peer.send(selfPk, { t: "friend-status", event: forged });
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(queryClient.getQueryData<NostrEvent[]>(statusKey)?.map(event => event.id)).toEqual([friendStatus(100, "Old song").id]);
  });

  it("pushes an invite over the open link and lists it for the room page", async () => {
    const peer = startPeer();
    renderHook({ liveFriends: [friendPk], panelOpen: false });
    await waitFor(() => expect(latest?.online.has(friendPk)).toBe(true));

    const sent = invite();
    let pushed = false;
    act(() => { pushed = pushFriendInvite(friendPk, sent); });
    expect(pushed).toBe(true);

    await waitFor(() => expect(peerReceived.some(item => item.msg.t === "friend-invite")).toBe(true));
    const message = peerReceived.find(item => item.msg.t === "friend-invite");
    const push = (message?.msg as { invite: FriendInvitePush }).invite;
    expect(push).toMatchObject({ roomId: ROOM, host: friendPk, title: "Friday night", key: sent.key });

    // The other side: a friend pushes an invite to this account.
    const incoming = invite();
    peer.send(selfPk, { t: "friend-invite", invite: { ...push, roomId: "b".repeat(24), host: friendPk, members: [friendPk, selfPk], key: incoming.key } });
    await waitFor(() => expect(mocks.remembered).toHaveLength(1));
    expect(mocks.remembered[0]).toMatchObject({ roomId: "b".repeat(24), host: friendPk, key: incoming.key });
    expect((queryClient.getQueryData<RoomInvite[]>(inviteKey) ?? []).some(item => item.roomId === "b".repeat(24))).toBe(true);
    expect(mocks.toasts.at(-1)).toMatchObject({ title: "Party room invite" });
  });

  it("does not open background friend links for a remote signer when a friend is live", async () => {
    mocks.remoteSigner = true;
    renderHook({ liveFriends: [friendPk], panelOpen: false });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(mocks.listeners).toHaveLength(0);
    expect(mocks.published).toHaveLength(0);
    expect(latest?.online.size).toBe(0);
  });

  it("does not open background friend links for a remote signer while listening", async () => {
    mocks.remoteSigner = true;
    const own = finalizeEvent({ kind: 30315, created_at: 1700000200, tags: [["d", "music"]], content: "My song" }, selfSk) as unknown as NostrEvent;
    renderHook({ liveFriends: [], panelOpen: false });
    act(() => { noteOwnStatus(selfPk, own); });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(latest?.live).toBe(true);
    expect(mocks.listeners).toHaveLength(0);
    expect(mocks.published).toHaveLength(0);
    expect(latest?.online.size).toBe(0);
  });

  it("opens no friend links for a remote signer with the friends panel open and no friends live", async () => {
    mocks.remoteSigner = true;
    const connect = vi.spyOn(RoomMesh.prototype, "connect");
    renderHook({ liveFriends: [], panelOpen: true });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(connect).not.toHaveBeenCalled();
    expect(mocks.published).toHaveLength(0);
    expect(latest?.online.size).toBe(0);
    connect.mockRestore();
  });

  it("opens live friend links for a remote signer when the friends panel is open", async () => {
    mocks.remoteSigner = true;
    const peer = startPeer();
    renderHook({ liveFriends: [friendPk], panelOpen: true });
    await waitFor(() => expect(peer.isConnected(selfPk)).toBe(true));
    expect(latest?.online.has(friendPk)).toBe(true);
  });

  it("caps remote signer friend links at four live friends", async () => {
    mocks.remoteSigner = true;
    const friends = liveFriendsBelowSelf(MAX_REMOTE_FRIEND_LINKS + 2);
    const connect = vi.spyOn(RoomMesh.prototype, "connect").mockResolvedValue(undefined);
    try {
      renderHook({ friends, liveFriends: friends, panelOpen: true });
      await waitFor(() => expect(connect).toHaveBeenCalledTimes(MAX_REMOTE_FRIEND_LINKS));
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(connect).toHaveBeenCalledTimes(MAX_REMOTE_FRIEND_LINKS);
      expect(new Set(connect.mock.calls.map(([peer]) => peer)).size).toBe(MAX_REMOTE_FRIEND_LINKS);
    } finally {
      connect.mockRestore();
    }
  });

  it("decrypts a friend signal delivered by several relays only once", async () => {
    const decrypt = vi.fn(selfUser.signer.nip44.decrypt);
    mocks.user = {
      pubkey: selfPk,
      signer: { ...selfUser.signer, nip44: { encrypt: selfUser.signer.nip44.encrypt, decrypt } },
    };
    renderHook({ liveFriends: [friendPk], panelOpen: false });
    await waitFor(() => expect(mocks.listeners.length).toBeGreaterThan(0));

    const content = nip44.v2.encrypt(
      JSON.stringify({ from: friendPk, sig: { kind: "offer", data: "b2ZmZXI=" } }),
      conversationKey(friendSk, selfPk),
    );
    const event = finalizeEvent({
      kind: FRIENDS_LIVE_SIGNAL_KIND,
      created_at: Math.floor(Date.now() / 1000),
      tags: [["p", selfPk], ["t", FRIENDS_LIVE_TOPIC]],
      content,
    }, friendSk) as unknown as NostrEvent;

    act(() => {
      for (const listener of [...mocks.listeners]) listener(event);
      for (const listener of [...mocks.listeners]) listener(event);
    });
    await waitFor(() => expect(decrypt).toHaveBeenCalledTimes(1));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(decrypt).toHaveBeenCalledTimes(1);
  });

  it("does not mark an invalid friend signal as seen before verifying it", async () => {
    const decrypt = vi.fn(selfUser.signer.nip44.decrypt);
    mocks.user = {
      pubkey: selfPk,
      signer: { ...selfUser.signer, nip44: { encrypt: selfUser.signer.nip44.encrypt, decrypt } },
    };
    renderHook({ liveFriends: [friendPk], panelOpen: false });
    await waitFor(() => expect(mocks.listeners.length).toBeGreaterThan(0));

    const content = nip44.v2.encrypt(
      JSON.stringify({ from: friendPk, sig: { kind: "offer", data: "b2ZmZXI=" } }),
      conversationKey(friendSk, selfPk),
    );
    const genuine = finalizeEvent({
      kind: FRIENDS_LIVE_SIGNAL_KIND,
      created_at: Math.floor(Date.now() / 1000),
      tags: [["p", selfPk], ["t", FRIENDS_LIVE_TOPIC]],
      content,
    }, friendSk) as unknown as NostrEvent;
    // Build a plain event so the verified marker set by finalizeEvent is not copied with it.
    const corrupted = {
      id: genuine.id,
      pubkey: genuine.pubkey,
      created_at: genuine.created_at,
      kind: genuine.kind,
      tags: genuine.tags,
      content: genuine.content,
      sig: (genuine.sig[0] === "0" ? "1" : "0") + genuine.sig.slice(1),
    };

    act(() => {
      for (const listener of [...mocks.listeners]) listener(corrupted);
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(decrypt).not.toHaveBeenCalled();

    act(() => {
      for (const listener of [...mocks.listeners]) listener(genuine);
    });
    await waitFor(() => expect(decrypt).toHaveBeenCalledTimes(1));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(decrypt).toHaveBeenCalledTimes(1);
  });

  it("refuses an invite whose host is not the friend who sent it", async () => {
    const peer = startPeer();
    renderHook({ liveFriends: [friendPk], panelOpen: false });
    await waitFor(() => expect(peer.isConnected(selfPk)).toBe(true));

    const push = { roomId: "b".repeat(24), host: selfPk, key: newRoomKey(), title: "Spoof", track, queue: [track], members: [selfPk, friendPk], createdAt: 1 };
    peer.send(selfPk, { t: "friend-invite", invite: push });
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(mocks.remembered).toHaveLength(0);
    expect(mocks.toasts).toHaveLength(0);
  });
});
