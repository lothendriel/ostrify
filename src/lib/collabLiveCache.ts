import type { QueryClient } from "@tanstack/react-query";
import type { NostrEvent } from "@nostrify/nostrify";
import {
  collabPlaylistCoordinate,
  mergeCollaborativeTracks,
  parsePlaylistSnapshot,
  type CollabOpEvent,
} from "@/lib/collabPlaylists";
import { addPendingOp, pendingCollabOps } from "@/lib/collabPlaylistLive";

/** The fields of a collaborator's playlist view that live operations update. */
export interface CollabPlaylistCacheEntry {
  id: string;
  ownerPubkey: string;
  event: NostrEvent;
  trackIds: string[];
  collaborators: string[];
  pendingOps?: CollabOpEvent[];
}

/** The fields of the owner's playlist view that live operations update. */
export interface OwnerPlaylistCacheEntry {
  id: string;
  event: NostrEvent;
  trackIds: string[];
  collaborators: string[];
  collabAppliedOpIds: string[];
  pendingOpIds: string[];
  collabPendingOps?: CollabOpEvent[];
}

function splitCoordinate(coordinate: string): { owner: string; id: string } | undefined {
  const match = /^30003:([0-9a-f]{64}):(.+)$/i.exec(coordinate);
  return match ? { owner: match[1].toLowerCase(), id: match[2] } : undefined;
}

function sameTrackIds(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

/**
 * Fold one live operation into a collaborator's playlist view. The merged track list is always
 * recomputed from the owner's snapshot plus every pending operation, so operations that arrive out
 * of order still settle on the same list as a relay read.
 */
export function applyOpToCollabEntry<T extends CollabPlaylistCacheEntry>(entry: T, op: CollabOpEvent): T {
  const target = splitCoordinate(op.coordinate);
  if (!target || entry.ownerPubkey.toLowerCase() !== target.owner || entry.id !== target.id) return entry;
  if (!entry.collaborators.some(pubkey => pubkey.toLowerCase() === op.event.pubkey.toLowerCase())) return entry;
  const snapshot = parsePlaylistSnapshot(entry.event);
  if (!snapshot || snapshot.appliedOpIds.includes(op.event.id)) return entry;
  const coordinate = collabPlaylistCoordinate(target.owner, target.id);
  const base = entry.pendingOps ?? [];
  const pendingOps = addPendingOp(base, op);
  const allPending = pendingCollabOps(pendingOps, coordinate, snapshot.collaborators, snapshot.appliedOpIds);
  const merged = mergeCollaborativeTracks(snapshot.trackIds, snapshot.appliedOpIds, coordinate, snapshot.collaborators, allPending);
  if (pendingOps === base && sameTrackIds(merged.trackIds, entry.trackIds)) return entry;
  return { ...entry, trackIds: merged.trackIds, pendingOps };
}

/** Fold one live operation into the owner's own playlist view. */
export function applyOpToOwnerEntry<T extends OwnerPlaylistCacheEntry>(entry: T, op: CollabOpEvent): T {
  if (entry.collaborators.length === 0) return entry;
  const target = splitCoordinate(op.coordinate);
  const owner = entry.event.pubkey.toLowerCase();
  if (!target || owner !== target.owner || entry.id !== target.id) return entry;
  if (!entry.collaborators.some(pubkey => pubkey.toLowerCase() === op.event.pubkey.toLowerCase())) return entry;
  const snapshot = parsePlaylistSnapshot(entry.event);
  if (!snapshot || snapshot.appliedOpIds.includes(op.event.id)) return entry;
  const coordinate = collabPlaylistCoordinate(target.owner, target.id);
  const base = entry.collabPendingOps ?? [];
  const pendingOps = addPendingOp(base, op);
  const allPending = pendingCollabOps(pendingOps, coordinate, snapshot.collaborators, snapshot.appliedOpIds);
  const merged = mergeCollaborativeTracks(snapshot.trackIds, snapshot.appliedOpIds, coordinate, snapshot.collaborators, allPending);
  const pendingOpIds = merged.appliedIds.filter(id => !snapshot.appliedOpIds.includes(id));
  if (pendingOps === base && sameTrackIds(merged.trackIds, entry.trackIds) && sameTrackIds(pendingOpIds, entry.pendingOpIds)) return entry;
  return { ...entry, trackIds: merged.trackIds, pendingOpIds, collabPendingOps: pendingOps };
}

/**
 * Apply a verified live operation to every cached view of its playlist: a collaborator's open
 * playlist and list, and the owner's playlist list. Views that are not loaded are left alone.
 */
export function applyLiveCollabOp(queryClient: QueryClient, op: CollabOpEvent): void {
  if (!splitCoordinate(op.coordinate)) return;
  queryClient.setQueriesData<CollabPlaylistCacheEntry | null>({ queryKey: ["collab-playlist"] }, data => (data ? applyOpToCollabEntry(data, op) : data));
  queryClient.setQueriesData<CollabPlaylistCacheEntry[]>({ queryKey: ["collab-playlists"] }, data => (data ? data.map(entry => applyOpToCollabEntry(entry, op)) : data));
  queryClient.setQueriesData<OwnerPlaylistCacheEntry[]>({ queryKey: ["playlists"] }, data => (data ? data.map(entry => applyOpToOwnerEntry(entry, op)) : data));
}
