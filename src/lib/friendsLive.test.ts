import { afterEach, describe, expect, it } from "vitest";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools";
import type { RoomInvite, RoomTrack } from "@/hooks/useListeningRooms";
import { newRoomKey } from "@/lib/listeningRoom";
import {
  acceptFriendStatus,
  friendInvitePushFromInvite,
  FRIENDS_LIVE_SIGNAL_KIND,
  FRIENDS_LIVE_TOPIC,
  getOwnStatus,
  inviteFromFriendPush,
  invitePushFits,
  isLiveStatus,
  MAX_FRIEND_LINKS,
  MAX_PUSHED_INVITE_CHARS,
  MAX_REMOTE_FRIEND_LINKS,
  noteOwnStatus,
  parseFriendInvitePush,
  parseFriendPushTrack,
  pickFriendLinks,
  pushFriendInvite,
  registerFriendInviteSender,
  subscribeOwnStatus,
} from "./friendsLive";

const sk = generateSecretKey();
const friendSk = generateSecretKey();
const pk = getPublicKey(sk);
const friendPk = getPublicKey(friendSk);
const otherPk = "c".repeat(64);
const ROOM = "a".repeat(24);
const KEY = newRoomKey();

const track: RoomTrack = { id: "track-1", url: "https://example.com/a.mp3", title: "Song", artist: "Band", kind: "music", topics: [], pubkey: pk, createdAt: 1 };

function invite(over: Partial<RoomInvite> = {}): RoomInvite {
  return {
    id: "invite-1",
    from: pk,
    createdAt: 1700000000,
    roomId: ROOM,
    host: pk,
    key: KEY,
    title: "Friday night",
    track,
    queue: [track],
    queueVersion: 3,
    members: [pk, friendPk],
    ...over,
  };
}

function statusEvent(over: { content?: string; tags?: string[][]; kind?: number; sk?: Uint8Array; createdAt?: number } = {}) {
  return finalizeEvent({
    kind: over.kind ?? 30315,
    created_at: over.createdAt ?? 1700000000,
    tags: over.tags ?? [["d", "music"], ["t", "ostrify:music"]],
    content: over.content ?? "Song — Band",
  }, over.sk ?? friendSk) as unknown as { id: string; pubkey: string; created_at: number; kind: number; tags: string[][]; content: string; sig: string };
}

afterEach(() => {
  noteOwnStatus(pk, null);
  noteOwnStatus(friendPk, null);
});

describe("parseFriendPushTrack", () => {
  it("keeps the fields the room player needs", () => {
    const parsed = parseFriendPushTrack({ ...track, extra: "ignored" });
    expect(parsed).toMatchObject({ id: "track-1", url: "https://example.com/a.mp3", title: "Song", artist: "Band", pubkey: pk });
  });

  it("rejects a track without an http url", () => {
    expect(parseFriendPushTrack({ ...track, url: "javascript:alert(1)" })).toBeUndefined();
    expect(parseFriendPushTrack({ ...track, url: "" })).toBeUndefined();
  });

  it("rejects non-objects and missing ids", () => {
    expect(parseFriendPushTrack(null)).toBeUndefined();
    expect(parseFriendPushTrack({ url: track.url, title: "x" })).toBeUndefined();
  });
});

describe("friendInvitePushFromInvite / parseFriendInvitePush", () => {
  it("round-trips an invite from its host", () => {
    const push = friendInvitePushFromInvite(invite());
    expect(push).toBeDefined();
    const friends = new Set([pk]);
    expect(parseFriendInvitePush(push, pk, friends)).toEqual(push);
  });

  it("rejects an invite whose key is not a room key", () => {
    expect(friendInvitePushFromInvite(invite({ key: "nope" }))).toBeUndefined();
  });

  it("rejects a push from someone who is not a mutual friend", () => {
    const push = friendInvitePushFromInvite(invite())!;
    expect(parseFriendInvitePush(push, pk, new Set([otherPk]))).toBeUndefined();
  });

  it("rejects a push that claims a different host than the sender", () => {
    const push = { ...friendInvitePushFromInvite(invite())!, host: otherPk };
    expect(parseFriendInvitePush(push, pk, new Set([pk]))).toBeUndefined();
  });

  it("rejects a push whose member list does not include the host", () => {
    const push = { ...friendInvitePushFromInvite(invite())!, members: [friendPk] };
    expect(parseFriendInvitePush(push, pk, new Set([pk]))).toBeUndefined();
  });

  it("rejects malformed payloads", () => {
    const friends = new Set([pk]);
    expect(parseFriendInvitePush(null, pk, friends)).toBeUndefined();
    expect(parseFriendInvitePush({ ...friendInvitePushFromInvite(invite())!, roomId: "short" }, pk, friends)).toBeUndefined();
    expect(parseFriendInvitePush({ ...friendInvitePushFromInvite(invite())!, key: "bad" }, pk, friends)).toBeUndefined();
    expect(parseFriendInvitePush({ ...friendInvitePushFromInvite(invite())!, track: { id: "x" } }, pk, friends)).toBeUndefined();
  });

  it("builds the room-list invite shape from a push", () => {
    const push = friendInvitePushFromInvite(invite())!;
    expect(inviteFromFriendPush(push)).toMatchObject({ roomId: ROOM, host: pk, key: KEY, title: "Friday night", queueVersion: 3, members: [pk, friendPk] });
  });
});

describe("invitePushFits", () => {
  it("accepts a normal invite and rejects one over the message cap", () => {
    const push = friendInvitePushFromInvite(invite())!;
    expect(invitePushFits(push)).toBe(true);
    const big = { ...push, title: "x".repeat(MAX_PUSHED_INVITE_CHARS) };
    expect(invitePushFits(big)).toBe(false);
  });
});

describe("acceptFriendStatus", () => {
  const friends = new Set([friendPk]);

  it("accepts a valid music status signed by the friend", () => {
    const event = statusEvent();
    expect(acceptFriendStatus(event, friendPk, friends)).toMatchObject({ id: event.id, pubkey: friendPk, kind: 30315, content: event.content });
  });

  it("rejects a status from a non-friend", () => {
    expect(acceptFriendStatus(statusEvent(), friendPk, new Set([otherPk]))).toBeUndefined();
  });

  it("rejects a status claiming another author", () => {
    expect(acceptFriendStatus(statusEvent({ sk }), friendPk, friends)).toBeUndefined();
  });

  it("rejects the wrong kind or identifier", () => {
    expect(acceptFriendStatus(statusEvent({ kind: 1 }), friendPk, friends)).toBeUndefined();
    expect(acceptFriendStatus(statusEvent({ tags: [["d", "video"]] }), friendPk, friends)).toBeUndefined();
  });

  it("rejects a bad signature", () => {
    expect(acceptFriendStatus(statusEvent(), friendPk, friends, () => false)).toBeUndefined();
  });

  it("rejects oversized content and malformed shapes", () => {
    expect(acceptFriendStatus(statusEvent({ content: "x".repeat(2001) }), friendPk, friends)).toBeUndefined();
    expect(acceptFriendStatus("nope", friendPk, friends)).toBeUndefined();
    expect(acceptFriendStatus(null, friendPk, friends)).toBeUndefined();
  });

  it("uses the real verifier by default", () => {
    const event = statusEvent();
    const tampered = { ...event, content: "Tampered" };
    expect(acceptFriendStatus(tampered, friendPk, friends)).toBeUndefined();
  });
});

describe("isLiveStatus", () => {
  it("treats an empty or cleared status as not live", () => {
    expect(isLiveStatus(statusEvent({ content: "" }), 1)).toBe(false);
    expect(isLiveStatus(statusEvent({ content: "   " }), 1)).toBe(false);
    expect(isLiveStatus(null, 1)).toBe(false);
  });

  it("honours the expiration tag", () => {
    expect(isLiveStatus(statusEvent({ tags: [["d", "music"], ["expiration", "200"]] }), 199)).toBe(true);
    expect(isLiveStatus(statusEvent({ tags: [["d", "music"], ["expiration", "200"]] }), 200)).toBe(false);
    expect(isLiveStatus(statusEvent({ tags: [["d", "music"], ["expiration", "soon"]] }), 1)).toBe(false);
  });

  it("treats a status without expiration as live while it has content", () => {
    expect(isLiveStatus(statusEvent(), 9999999999)).toBe(true);
  });
});

describe("pickFriendLinks", () => {
  const self = "5".repeat(64);
  const low1 = "1".repeat(64);
  const low2 = "2".repeat(64);
  const high = "9".repeat(64);

  it("only opens links to lower pubkeys, so two friends never offer at once", () => {
    const picked = pickFriendLinks({ self, friends: [high, low1], liveFriends: new Set([high, low1]), includeIdle: true });
    expect(picked).toEqual([low1]);
  });

  it("puts live friends first", () => {
    const picked = pickFriendLinks({ self, friends: [low1, low2], liveFriends: new Set([low2]), includeIdle: true });
    expect(picked).toEqual([low2, low1]);
  });

  it("leaves idle friends out unless asked to include them", () => {
    const picked = pickFriendLinks({ self, friends: [low1, low2], liveFriends: new Set([low2]), includeIdle: false });
    expect(picked).toEqual([low2]);
  });

  it("caps the number of links, keeping the live ones", () => {
    const many = Array.from({ length: MAX_FRIEND_LINKS + 5 }, (_, index) => index.toString(16).padStart(64, "0"));
    const last = many[many.length - 1];
    const picked = pickFriendLinks({ self, friends: many, liveFriends: new Set([last]), includeIdle: true });
    expect(picked).toHaveLength(MAX_FRIEND_LINKS);
    expect(picked[0]).toBe(last);
  });

  it("caps remote signer links to live friends at the remote limit", () => {
    const many = Array.from({ length: MAX_REMOTE_FRIEND_LINKS + 5 }, (_, index) => index.toString(16).padStart(64, "0"));
    const picked = pickFriendLinks({
      self,
      friends: many,
      liveFriends: new Set(many),
      includeIdle: false,
      max: MAX_REMOTE_FRIEND_LINKS,
    });
    expect(picked).toHaveLength(MAX_REMOTE_FRIEND_LINKS);
  });

  it("ignores self, duplicates and non-hex entries", () => {
    const picked = pickFriendLinks({ self, friends: [self, low1, low1, "zz"], liveFriends: new Set([low1]), includeIdle: true });
    expect(picked).toEqual([low1]);
  });

  it("returns nothing for an invalid self pubkey", () => {
    expect(pickFriendLinks({ self: "nope", friends: [low1], liveFriends: new Set([low1]), includeIdle: true })).toEqual([]);
  });
});

describe("own status store", () => {
  it("remembers the latest status per account and notifies listeners", () => {
    const seen: Array<string | null> = [];
    const unsubscribe = subscribeOwnStatus((pubkey, event) => {
      if (pubkey === pk) seen.push(event?.id ?? null);
    });
    const event = statusEvent({ sk });
    noteOwnStatus(pk, event);
    expect(getOwnStatus(pk)).toBe(event);
    expect(getOwnStatus(otherPk)).toBeNull();
    noteOwnStatus(pk, null);
    expect(getOwnStatus(pk)).toBeNull();
    unsubscribe();
    noteOwnStatus(pk, event);
    expect(seen).toEqual([event.id, null]);
  });
});

describe("invite push registry", () => {
  it("returns true when a sender delivers the invite", () => {
    const received: string[] = [];
    const unregister = registerFriendInviteSender((recipient) => {
      received.push(recipient);
      return true;
    });
    expect(pushFriendInvite(friendPk, invite())).toBe(true);
    expect(received).toEqual([friendPk]);
    unregister();
    expect(pushFriendInvite(friendPk, invite())).toBe(false);
  });

  it("keeps trying after a sender throws", () => {
    const un1 = registerFriendInviteSender(() => {
      throw new Error("boom");
    });
    const un2 = registerFriendInviteSender(() => true);
    expect(pushFriendInvite(friendPk, invite())).toBe(true);
    un1();
    un2();
  });
});

describe("friends live constants", () => {
  it("uses a signaling kind and topic distinct from the room ones", () => {
    expect(FRIENDS_LIVE_SIGNAL_KIND).toBe(27396);
    expect(FRIENDS_LIVE_TOPIC).toBe("ostrify-friends-live");
  });
});
