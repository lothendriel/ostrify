import { describe, expect, it, vi } from "vitest";
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent } from "nostr-tools";
import type { NostrEvent } from "@nostrify/nostrify";
import { COLLAB_PLAYLIST_OP_KIND, COLLAB_PLAYLIST_TOPIC, collabPlaylistCoordinate } from "./collabPlaylists";
import {
  COLLAB_PRESENCE_TTL_MS,
  MAX_LIVE_COLLAB_OPS,
  acceptMeshCollabOp,
  addPendingOp,
  applyPresence,
  broadcastCollabPlaylistOp,
  collabSignalTags,
  coordinateFromOpEvent,
  parseCollabPresenceMessage,
  pendingCollabOps,
  prunePresence,
  registerCollabOpBroadcaster,
  type CollabPresence,
} from "./collabPlaylistLive";
import type { CollabOpEvent } from "./collabPlaylists";

const ownerSk = generateSecretKey();
const collabSk = generateSecretKey();
const otherSk = generateSecretKey();
const ownerPk = getPublicKey(ownerSk);
const collabPk = getPublicKey(collabSk);
const otherPk = getPublicKey(otherSk);
const ID = "road-trip";
const coordinate = collabPlaylistCoordinate(ownerPk, ID);
const collaborators = [collabPk];
const track = (n: number) => n.toString(16).padStart(64, "0");

function opEvent(
  sk: Uint8Array,
  options: { coordinate?: string; ops?: unknown; createdAt?: number; kind?: number; topic?: boolean } = {},
): NostrEvent {
  const tags: string[][] = [["a", options.coordinate ?? coordinate]];
  if (options.topic !== false) tags.push(["t", COLLAB_PLAYLIST_TOPIC]);
  return finalizeEvent({
    kind: options.kind ?? COLLAB_PLAYLIST_OP_KIND,
    created_at: options.createdAt ?? 1700000000,
    tags,
    content: JSON.stringify({ ops: options.ops ?? [{ op: "add", trackId: track(1) }] }),
  }, sk) as unknown as NostrEvent;
}

describe("acceptMeshCollabOp", () => {
  it("accepts a signed operation by a collaborator for this playlist", () => {
    const event = opEvent(collabSk);
    const accepted = acceptMeshCollabOp(event, coordinate, collaborators, verifyEvent);
    expect(accepted?.event.id).toBe(event.id);
    expect(accepted?.coordinate).toBe(coordinate);
    expect(accepted?.ops).toEqual([{ op: "add", trackId: track(1) }]);
  });

  it("accepts collaborators listed in uppercase", () => {
    const accepted = acceptMeshCollabOp(opEvent(collabSk), coordinate.toUpperCase(), [collabPk.toUpperCase()], verifyEvent);
    expect(accepted?.event.id).toBeTruthy();
  });

  it("rejects operations signed by the owner or a stranger", () => {
    expect(acceptMeshCollabOp(opEvent(ownerSk), coordinate, collaborators, verifyEvent)).toBeUndefined();
    expect(acceptMeshCollabOp(opEvent(otherSk), coordinate, collaborators, verifyEvent)).toBeUndefined();
  });

  it("rejects operations for another playlist", () => {
    const otherCoordinate = collabPlaylistCoordinate(ownerPk, "another-playlist");
    expect(acceptMeshCollabOp(opEvent(collabSk, { coordinate: otherCoordinate }), coordinate, collaborators, verifyEvent)).toBeUndefined();
  });

  it("rejects tampered content, wrong kind, missing topic tag and malformed values", () => {
    const event = opEvent(collabSk);
    const tampered = { ...event, content: JSON.stringify({ ops: [{ op: "add", trackId: track(9) }] }) };
    expect(acceptMeshCollabOp(tampered, coordinate, collaborators, verifyEvent)).toBeUndefined();
    expect(acceptMeshCollabOp(opEvent(collabSk, { kind: 1 }), coordinate, collaborators, verifyEvent)).toBeUndefined();
    expect(acceptMeshCollabOp(opEvent(collabSk, { topic: false }), coordinate, collaborators, verifyEvent)).toBeUndefined();
    expect(acceptMeshCollabOp(null, coordinate, collaborators, verifyEvent)).toBeUndefined();
    expect(acceptMeshCollabOp({ id: "x" }, coordinate, collaborators, verifyEvent)).toBeUndefined();
    expect(acceptMeshCollabOp(event, coordinate, collaborators, () => false)).toBeUndefined();
  });
});

describe("parseCollabPresenceMessage", () => {
  it("parses presence with a track, without one, and leaving", () => {
    expect(parseCollabPresenceMessage({ t: "collab-presence", pubkey: collabPk.toUpperCase(), at: 5, trackId: track(1) }))
      .toEqual({ pubkey: collabPk, at: 5, trackId: track(1) });
    expect(parseCollabPresenceMessage({ t: "collab-presence", pubkey: collabPk, at: 5, trackId: null }))
      .toEqual({ pubkey: collabPk, at: 5, trackId: null });
    expect(parseCollabPresenceMessage({ t: "collab-presence", pubkey: collabPk, at: 5, trackId: track(1), leaving: true }))
      .toEqual({ pubkey: collabPk, at: 5, trackId: track(1), leaving: true });
  });

  it("rejects malformed presence messages", () => {
    expect(parseCollabPresenceMessage({ t: "presence", pubkey: collabPk, at: 5, trackId: null })).toBeUndefined();
    expect(parseCollabPresenceMessage({ t: "collab-presence", pubkey: "abc", at: 5, trackId: null })).toBeUndefined();
    expect(parseCollabPresenceMessage({ t: "collab-presence", pubkey: collabPk, at: Number.NaN, trackId: null })).toBeUndefined();
    expect(parseCollabPresenceMessage({ t: "collab-presence", pubkey: collabPk, at: 5, trackId: 7 })).toBeUndefined();
    expect(parseCollabPresenceMessage({ t: "collab-presence", pubkey: collabPk, at: 5, trackId: "", })).toBeUndefined();
    expect(parseCollabPresenceMessage({ t: "collab-presence", pubkey: collabPk, at: 5, trackId: null, leaving: "yes" })).toBeUndefined();
    expect(parseCollabPresenceMessage(null)).toBeUndefined();
  });
});

describe("presence map", () => {
  const empty = new Map<string, CollabPresence>();

  it("adds, updates and removes presence", () => {
    let presence = applyPresence(empty, { pubkey: collabPk, at: 1, trackId: track(1) }, 100);
    expect(presence.get(collabPk)).toEqual({ pubkey: collabPk, trackId: track(1), at: 100 });
    presence = applyPresence(presence, { pubkey: collabPk, at: 2, trackId: track(2) }, 200);
    expect(presence.get(collabPk)).toEqual({ pubkey: collabPk, trackId: track(2), at: 200 });
    presence = applyPresence(presence, { pubkey: collabPk, at: 3, trackId: null, leaving: true }, 300);
    expect(presence.size).toBe(0);
  });

  it("drops entries that have not refreshed within the TTL", () => {
    const fresh = applyPresence(empty, { pubkey: collabPk, at: 1, trackId: null }, 1000);
    const both = applyPresence(fresh, { pubkey: otherPk, at: 1, trackId: null }, 2000);
    const pruned = prunePresence(both, 1000 + COLLAB_PRESENCE_TTL_MS + 1);
    expect([...pruned.keys()]).toEqual([otherPk]);
    expect(prunePresence(both, 1000 + COLLAB_PRESENCE_TTL_MS)).toBe(both);
  });
});

describe("pending operations", () => {
  it("keeps only unapplied operations for this playlist from current collaborators, without duplicates", () => {
    const kept = opEvent(collabSk, { createdAt: 10 });
    const applied = opEvent(collabSk, { createdAt: 11 });
    const stranger = opEvent(otherSk, { createdAt: 12 });
    const elsewhere = opEvent(collabSk, { coordinate: collabPlaylistCoordinate(ownerPk, "other"), createdAt: 13 });
    const ops = [kept, applied, stranger, elsewhere, kept].map(event => ({ event, coordinate: event.tags[0][1], ops: [{ op: "add" as const, trackId: track(1) }] }));
    const pending = pendingCollabOps(ops, coordinate, collaborators, [applied.id]);
    expect(pending.map(op => op.event.id)).toEqual([kept.id]);
  });

  it("addPendingOp ignores duplicates and keeps the newest entries", () => {
    const one = { event: opEvent(collabSk, { createdAt: 1 }), coordinate, ops: [] };
    const list = [one];
    expect(addPendingOp(list, one)).toBe(list);
    const many = Array.from({ length: MAX_LIVE_COLLAB_OPS + 5 }, (_, index) => ({
      event: opEvent(collabSk, { createdAt: index }),
      coordinate,
      ops: [],
    }));
    let kept: CollabOpEvent[] = [];
    for (const op of many) kept = addPendingOp(kept, op);
    expect(kept).toHaveLength(MAX_LIVE_COLLAB_OPS);
    expect(kept[0].event.id).toBe(many[5].event.id);
    expect(kept.at(-1)?.event.id).toBe(many.at(-1)?.event.id);
  });
});

describe("coordinates and signals", () => {
  it("reads the playlist coordinate from an operation event", () => {
    expect(coordinateFromOpEvent(opEvent(collabSk))).toBe(coordinate);
    expect(coordinateFromOpEvent({ tags: [] })).toBeUndefined();
    expect(coordinateFromOpEvent({ tags: [["a", "30003:nope:x"]] })).toBeUndefined();
  });

  it("tags signals with the playlist, the peer and the topic", () => {
    expect(collabSignalTags(coordinate, collabPk)).toEqual(expect.arrayContaining([
      ["a", coordinate],
      ["p", collabPk],
      ["t", COLLAB_PLAYLIST_TOPIC],
    ]));
  });
});

describe("live operation broadcaster registry", () => {
  it("sends operations to the registered mesh for their playlist and stops after unregistering", () => {
    const send = vi.fn();
    const unregister = registerCollabOpBroadcaster(coordinate, send);
    const event = opEvent(collabSk);
    broadcastCollabPlaylistOp(event);
    expect(send).toHaveBeenCalledWith(event);

    broadcastCollabPlaylistOp(opEvent(collabSk, { coordinate: collabPlaylistCoordinate(ownerPk, "elsewhere") }));
    broadcastCollabPlaylistOp({ ...event, tags: [] });
    expect(send).toHaveBeenCalledTimes(1);

    unregister();
    broadcastCollabPlaylistOp(event);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
