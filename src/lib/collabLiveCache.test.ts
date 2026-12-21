import { describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools";
import type { NostrEvent } from "@nostrify/nostrify";
import { COLLAB_PLAYLIST_OP_KIND, COLLAB_PLAYLIST_TOPIC, collabPlaylistCoordinate, type CollabOpEvent } from "./collabPlaylists";
import { applyLiveCollabOp, applyOpToCollabEntry, applyOpToOwnerEntry } from "./collabLiveCache";

const ownerSk = generateSecretKey();
const collabSk = generateSecretKey();
const otherSk = generateSecretKey();
const ownerPk = getPublicKey(ownerSk);
const collabPk = getPublicKey(collabSk);
const otherPk = getPublicKey(otherSk);
const ID = "road-trip";
const coordinate = collabPlaylistCoordinate(ownerPk, ID);
const track = (n: number) => n.toString(16).padStart(64, "0");

function snapshotEvent(options: { trackIds?: string[]; collaborators?: string[]; appliedOpIds?: string[] } = {}): NostrEvent {
  const tags: string[][] = [["d", ID], ["title", "Road trip"]];
  for (const pubkey of options.collaborators ?? [collabPk]) tags.push(["ostrify-collaborator", pubkey]);
  for (const id of options.appliedOpIds ?? []) tags.push(["ostrify-collab-applied", id]);
  for (const trackId of options.trackIds ?? [track(1), track(2)]) tags.push(["e", trackId]);
  return finalizeEvent({ kind: 30003, created_at: 1700000000, tags, content: "" }, ownerSk) as unknown as NostrEvent;
}

function op(sk: Uint8Array, ops: unknown[], createdAt: number, coord = coordinate): CollabOpEvent {
  const event = finalizeEvent({
    kind: COLLAB_PLAYLIST_OP_KIND,
    created_at: createdAt,
    tags: [["a", coord], ["t", COLLAB_PLAYLIST_TOPIC]],
    content: JSON.stringify({ ops }),
  }, sk) as unknown as NostrEvent;
  return { event, coordinate: coord, ops: ops as CollabOpEvent["ops"] };
}

function collabEntry(event = snapshotEvent(), pendingOps: CollabOpEvent[] = []) {
  return { id: ID, ownerPubkey: ownerPk, event, trackIds: [track(1), track(2)], collaborators: [collabPk], pendingOps };
}

function ownerEntry(event = snapshotEvent(), extra: { collabPendingOps?: CollabOpEvent[] } = {}) {
  return {
    id: ID,
    event,
    trackIds: [track(1), track(2)],
    collaborators: [collabPk],
    collabAppliedOpIds: [] as string[],
    pendingOpIds: [] as string[],
    collabPendingOps: extra.collabPendingOps ?? [],
  };
}

function makeClient() {
  const queryClient = new QueryClient();
  queryClient.setQueryData(["collab-playlist", collabPk, ownerPk, ID, "relays"], collabEntry());
  queryClient.setQueryData(["collab-playlists", collabPk, "relays"], [collabEntry()]);
  queryClient.setQueryData(["playlists", ownerPk, "relays"], [ownerEntry()]);
  return queryClient;
}

describe("applyOpToCollabEntry", () => {
  it("adds, removes and reorders tracks from live operations", () => {
    const entry = collabEntry();
    const added = applyOpToCollabEntry(entry, op(collabSk, [{ op: "add", trackId: track(3) }], 10));
    expect(added.trackIds).toEqual([track(1), track(2), track(3)]);
    expect(added.pendingOps?.map(item => item.event.id)).toHaveLength(1);

    const removed = applyOpToCollabEntry(entry, op(collabSk, [{ op: "remove", trackId: track(1) }], 10));
    expect(removed.trackIds).toEqual([track(2)]);

    const reordered = applyOpToCollabEntry(entry, op(collabSk, [{ op: "reorder", trackIds: [track(2), track(1)] }], 10));
    expect(reordered.trackIds).toEqual([track(2), track(1)]);
  });

  it("settles on the same order however operations arrive", () => {
    const first = op(collabSk, [{ op: "add", trackId: track(3) }], 10);
    const second = op(collabSk, [{ op: "add", trackId: track(4) }], 11);
    const inOrder = applyOpToCollabEntry(applyOpToCollabEntry(collabEntry(), first), second);
    const reversed = applyOpToCollabEntry(applyOpToCollabEntry(collabEntry(), second), first);
    expect(inOrder.trackIds).toEqual([track(1), track(2), track(3), track(4)]);
    expect(reversed.trackIds).toEqual(inOrder.trackIds);
  });

  it("folds a late live operation in among operations already read from relays", () => {
    const early = op(collabSk, [{ op: "add", trackId: track(3) }], 10);
    const late = op(collabSk, [{ op: "add", trackId: track(4) }], 11);
    const entry = applyOpToCollabEntry(collabEntry(snapshotEvent(), [late]), early);
    expect(entry.trackIds).toEqual([track(1), track(2), track(3), track(4)]);
  });

  it("ignores duplicates, already folded operations, other playlists and non-collaborators", () => {
    const live = op(collabSk, [{ op: "add", trackId: track(3) }], 10);
    const once = applyOpToCollabEntry(collabEntry(), live);
    expect(applyOpToCollabEntry(once, live)).toBe(once);

    const folded = op(collabSk, [{ op: "add", trackId: track(3) }], 10);
    const withFolded = collabEntry(snapshotEvent({ appliedOpIds: [folded.event.id] }));
    expect(applyOpToCollabEntry(withFolded, folded)).toBe(withFolded);

    const elsewhere = op(collabSk, [{ op: "add", trackId: track(3) }], 10, collabPlaylistCoordinate(ownerPk, "other"));
    const entry = collabEntry();
    expect(applyOpToCollabEntry(entry, elsewhere)).toBe(entry);

    const stranger = op(otherSk, [{ op: "add", trackId: track(3) }], 10);
    expect(applyOpToCollabEntry(entry, stranger)).toBe(entry);

    const byOwner = op(ownerSk, [{ op: "add", trackId: track(3) }], 10);
    expect(applyOpToCollabEntry(entry, byOwner)).toBe(entry);
  });
});

describe("applyOpToOwnerEntry", () => {
  it("updates the owner's track list and pending ids", () => {
    const entry = ownerEntry();
    const live = op(collabSk, [{ op: "add", trackId: track(3) }], 10);
    const updated = applyOpToOwnerEntry(entry, live);
    expect(updated.trackIds).toEqual([track(1), track(2), track(3)]);
    expect(updated.pendingOpIds).toEqual([live.event.id]);
    expect(updated.collabPendingOps?.map(item => item.event.id)).toEqual([live.event.id]);
  });

  it("ignores playlists without collaborators, other owners' playlists and operations by the owner", () => {
    const plain = { ...ownerEntry(), collaborators: [] };
    const live = op(collabSk, [{ op: "add", trackId: track(3) }], 10);
    expect(applyOpToOwnerEntry(plain, live)).toBe(plain);

    const otherOwnerOp = op(collabSk, [{ op: "add", trackId: track(3) }], 10, collabPlaylistCoordinate(otherPk, ID));
    const entry = ownerEntry();
    expect(applyOpToOwnerEntry(entry, otherOwnerOp)).toBe(entry);

    const byOwner = op(ownerSk, [{ op: "add", trackId: track(3) }], 10);
    expect(applyOpToOwnerEntry(entry, byOwner)).toBe(entry);
  });
});

describe("applyLiveCollabOp", () => {
  it("updates every cached view of the playlist", () => {
    const queryClient = makeClient();
    const live = op(collabSk, [{ op: "add", trackId: track(3) }], 10);
    applyLiveCollabOp(queryClient, live);

    const collab = queryClient.getQueryData<ReturnType<typeof collabEntry>>(["collab-playlist", collabPk, ownerPk, ID, "relays"]);
    expect(collab?.trackIds).toEqual([track(1), track(2), track(3)]);
    expect(collab?.pendingOps?.map(item => item.event.id)).toEqual([live.event.id]);

    const list = queryClient.getQueryData<ReturnType<typeof collabEntry>[]>(["collab-playlists", collabPk, "relays"]);
    expect(list?.[0].trackIds).toEqual([track(1), track(2), track(3)]);

    const owner = queryClient.getQueryData<ReturnType<typeof ownerEntry>[]>(["playlists", ownerPk, "relays"]);
    expect(owner?.[0].trackIds).toEqual([track(1), track(2), track(3)]);
    expect(owner?.[0].pendingOpIds).toEqual([live.event.id]);
  });

  it("leaves other playlists in the lists alone and is idempotent", () => {
    const queryClient = makeClient();
    const other = { ...collabEntry(), id: "another", event: snapshotEvent(), trackIds: [track(2)] };
    queryClient.setQueryData(["collab-playlists", collabPk, "relays"], [collabEntry(), other]);
    const live = op(collabSk, [{ op: "remove", trackId: track(1) }], 10);
    applyLiveCollabOp(queryClient, live);
    applyLiveCollabOp(queryClient, live);

    const list = queryClient.getQueryData<ReturnType<typeof collabEntry>[]>(["collab-playlists", collabPk, "relays"]);
    expect(list?.[0].trackIds).toEqual([track(2)]);
    expect(list?.[1]).toBe(other);
    const owner = queryClient.getQueryData<ReturnType<typeof ownerEntry>[]>(["playlists", ownerPk, "relays"]);
    expect(owner?.[0].trackIds).toEqual([track(2)]);
    expect(owner?.[0].pendingOpIds).toEqual([live.event.id]);
  });
});
