import { describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools";
import type { NostrEvent } from "@nostrify/nostrify";
import type { NostrEventLike } from "@/lib/roomRtc";
import { applyFriendStatusToCache, recordFriendActivity, type FriendActivityOrder } from "./friendStatusCache";

const selfSk = generateSecretKey();
const self = getPublicKey(selfSk);
const friendSk = generateSecretKey();
const friend = getPublicKey(friendSk);
const otherSk = generateSecretKey();
const other = getPublicKey(otherSk);
const authorsKey = [friend, other].sort().join("|");
const onlyFriendKey = friend;

function status(sk: Uint8Array, createdAt: number, content: string): NostrEventLike {
  return finalizeEvent({ kind: 30315, created_at: createdAt, tags: [["d", "music"]], content }, sk) as unknown as NostrEventLike;
}

function seed() {
  const client = new QueryClient();
  const statusKey = ["friend-statuses", self, authorsKey, "wss://relay.example"];
  const revisionKey = ["friend-status-revisions", self, authorsKey];
  const orderKey = ["friend-activity-order", self];
  return { client, statusKey, revisionKey, orderKey };
}

describe("recordFriendActivity", () => {
  it("records the first status for a friend", () => {
    const event = status(friendSk, 100, "Song");
    const order = recordFriendActivity(undefined, [event as unknown as NostrEvent]);
    expect(order[friend]).toMatchObject({ revisionId: event.id, revisionTime: 100, changedAt: 100 });
  });

  it("keeps the change time when a newer revision has the same visible content", () => {
    const first = status(friendSk, 100, "Song");
    const refreshed = status(friendSk, 160, "Song");
    const order = recordFriendActivity(recordFriendActivity(undefined, [first as unknown as NostrEvent]), [refreshed as unknown as NostrEvent]);
    expect(order[friend]).toMatchObject({ revisionId: refreshed.id, revisionTime: 160, changedAt: 100 });
  });

  it("moves the change time when the visible content changes", () => {
    const first = status(friendSk, 100, "Song");
    const next = status(friendSk, 160, "Another song");
    const order = recordFriendActivity(recordFriendActivity(undefined, [first as unknown as NostrEvent]), [next as unknown as NostrEvent]);
    expect(order[friend]).toMatchObject({ revisionId: next.id, changedAt: 160 });
  });

  it("ignores an older revision", () => {
    const first = status(friendSk, 100, "Song");
    const older = status(friendSk, 50, "Old");
    const before = recordFriendActivity(undefined, [first as unknown as NostrEvent]);
    const after = recordFriendActivity(before, [older as unknown as NostrEvent]);
    expect(after).toEqual(before);
  });
});

describe("applyFriendStatusToCache", () => {
  it("updates loaded status, revision and order caches for the friend", () => {
    const { client, statusKey, revisionKey, orderKey } = seed();
    const oldFriend = status(friendSk, 100, "Old song");
    const oldOther = status(otherSk, 90, "Other song");
    client.setQueryData(statusKey, [oldFriend, oldOther]);
    client.setQueryData(revisionKey, [oldFriend, oldOther]);
    client.setQueryData<Record<string, FriendActivityOrder>>(orderKey, recordFriendActivity(undefined, [oldFriend as unknown as NostrEvent]));

    const fresh = status(friendSk, 200, "New song");
    expect(applyFriendStatusToCache(client, self, fresh)).toBe(true);

    const list = client.getQueryData<NostrEventLike[]>(statusKey)!;
    expect(list.find(item => item.pubkey === friend)?.id).toBe(fresh.id);
    expect(list.find(item => item.pubkey === other)?.id).toBe(oldOther.id);
    expect(list).toHaveLength(2);
    expect(client.getQueryData<NostrEventLike[]>(revisionKey)!.find(item => item.pubkey === friend)?.id).toBe(fresh.id);
    expect(client.getQueryData<Record<string, FriendActivityOrder>>(orderKey)![friend]).toMatchObject({ revisionId: fresh.id, changedAt: 200 });
  });

  it("ignores a pushed event that is older than the cached one", () => {
    const { client, statusKey } = seed();
    const fresh = status(friendSk, 200, "New song");
    client.setQueryData(statusKey, [fresh]);
    const stale = status(friendSk, 100, "Old song");
    expect(applyFriendStatusToCache(client, self, stale)).toBe(false);
    expect(client.getQueryData<NostrEventLike[]>(statusKey)![0].id).toBe(fresh.id);
  });

  it("ignores a pushed event that is already cached", () => {
    const { client, statusKey } = seed();
    const fresh = status(friendSk, 200, "New song");
    client.setQueryData(statusKey, [fresh]);
    expect(applyFriendStatusToCache(client, self, fresh)).toBe(false);
  });

  it("clears a friend immediately with an empty pushed status", () => {
    const { client, statusKey } = seed();
    const live = status(friendSk, 100, "Song");
    client.setQueryData(statusKey, [live]);
    const cleared = status(friendSk, 110, "");
    expect(applyFriendStatusToCache(client, self, cleared)).toBe(true);
    expect(client.getQueryData<NostrEventLike[]>(statusKey)![0].content).toBe("");
  });

  it("leaves queries that do not include the author alone", () => {
    const { client } = seed();
    const key = ["friend-statuses", self, onlyFriendKey, "wss://relay.example"];
    const old = status(friendSk, 100, "Old");
    client.setQueryData(key, [old]);
    expect(applyFriendStatusToCache(client, self, status(otherSk, 200, "New"))).toBe(false);
    expect(client.getQueryData<NostrEventLike[]>(key)).toEqual([old]);
  });

  it("does not create caches that were never loaded", () => {
    const { client, statusKey, revisionKey, orderKey } = seed();
    expect(applyFriendStatusToCache(client, self, status(friendSk, 200, "New"))).toBe(false);
    expect(client.getQueryData(statusKey)).toBeUndefined();
    expect(client.getQueryData(revisionKey)).toBeUndefined();
    expect(client.getQueryData(orderKey)).toBeUndefined();
  });

  it("ignores caches that belong to another account", () => {
    const { client } = seed();
    const key = ["friend-statuses", other, authorsKey, "wss://relay.example"];
    const old = status(friendSk, 100, "Old");
    client.setQueryData(key, [old]);
    expect(applyFriendStatusToCache(client, self, status(friendSk, 200, "New"))).toBe(false);
    expect(client.getQueryData<NostrEventLike[]>(key)).toEqual([old]);
  });
});
