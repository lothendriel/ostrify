import type { NostrEvent } from "@nostrify/nostrify";
import {
  COLLAB_PLAYLIST_OP_KIND,
  COLLAB_PLAYLIST_TOPIC,
  collabPlaylistCoordinate,
  parseCollabOpEvent,
  type CollabOpEvent,
} from "@/lib/collabPlaylists";
import { parseMeshEvent, type NostrEventLike } from "@/lib/roomRtc";

/**
 * Live collaboration for collaborative playlists.
 *
 * Collaborators who both have the playlist open connect over the WebRTC mesh (one mesh per open
 * playlist). Edits travel over the mesh as the same signed kind 3423 operation events that are
 * published to relays: Nostr stays the durable copy, the mesh only delivers it sooner. Presence
 * (who has the playlist open and which track they are on) is ephemeral mesh-only traffic.
 */
/** Ephemeral kind for WebRTC signaling between collaborators who have the playlist open. */
export const COLLAB_PLAYLIST_SIGNAL_KIND = 27395;
/** A collaborator's presence is trusted for this long without a refresh. */
export const COLLAB_PRESENCE_TTL_MS = 45_000;
/** How often an open playlist repeats its presence over the mesh. */
export const COLLAB_PRESENCE_HEARTBEAT_MS = 15_000;
/** Most live operations kept per playlist between relay reads. */
export const MAX_LIVE_COLLAB_OPS = 200;

const HEX64 = /^[0-9a-f]{64}$/i;
const MAX_TRACK_ID_LENGTH = 512;

/** A collaborator who has the playlist open, and the track they are on (null when none). */
export interface CollabPresence {
  pubkey: string;
  trackId: string | null;
  /** Local time the last presence message arrived. */
  at: number;
}

/** Shape of a `collab-presence` mesh message. */
export interface CollabPresenceMessage {
  pubkey: string;
  at: number;
  trackId: string | null;
  leaving?: boolean;
}

/** A `collab-presence` message as sent over the mesh. */
export interface CollabPresenceMeshMessage extends CollabPresenceMessage {
  t: "collab-presence";
}

/** Validate a `collab-presence` mesh message. Returns undefined when it is malformed. */
export function parseCollabPresenceMessage(value: unknown): CollabPresenceMessage | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const message = value as Record<string, unknown>;
  if (message.t !== "collab-presence") return undefined;
  if (typeof message.pubkey !== "string" || !HEX64.test(message.pubkey)) return undefined;
  if (typeof message.at !== "number" || !Number.isFinite(message.at)) return undefined;
  const trackId = message.trackId ?? null;
  if (trackId !== null && (typeof trackId !== "string" || trackId.length === 0 || trackId.length > MAX_TRACK_ID_LENGTH)) return undefined;
  if (message.leaving !== undefined && typeof message.leaving !== "boolean") return undefined;
  return {
    pubkey: message.pubkey.toLowerCase(),
    at: message.at,
    trackId: trackId as string | null,
    ...(message.leaving ? { leaving: true } : {}),
  };
}

/**
 * Decide whether an operation event that arrived over the mesh may be applied. It must be a
 * well-formed, validly signed kind 3423 event for this playlist, signed by a current collaborator.
 */
export function acceptMeshCollabOp(
  value: unknown,
  coordinate: string,
  collaborators: string[],
  verify: (event: NostrEventLike) => boolean,
): CollabOpEvent | undefined {
  const event = parseMeshEvent(value);
  if (!event || event.kind !== COLLAB_PLAYLIST_OP_KIND) return undefined;
  if (!collaborators.some(pubkey => pubkey.toLowerCase() === event.pubkey)) return undefined;
  if (!verify(event)) return undefined;
  const parsed = parseCollabOpEvent(event as NostrEvent);
  if (!parsed || parsed.coordinate.toLowerCase() !== coordinate.toLowerCase()) return undefined;
  return parsed;
}

/** Fold one presence message into the presence map: set it, or remove it when leaving. */
export function applyPresence(
  presence: ReadonlyMap<string, CollabPresence>,
  message: CollabPresenceMessage,
  now: number,
): Map<string, CollabPresence> {
  const next = new Map(presence);
  if (message.leaving) {
    next.delete(message.pubkey);
    return next;
  }
  next.set(message.pubkey, { pubkey: message.pubkey, trackId: message.trackId, at: now });
  return next;
}

/** Drop presence entries that have not refreshed within the TTL. Returns the same map when unchanged. */
export function prunePresence(
  presence: ReadonlyMap<string, CollabPresence>,
  now: number,
  ttlMs: number = COLLAB_PRESENCE_TTL_MS,
): Map<string, CollabPresence> {
  let changed = false;
  const next = new Map<string, CollabPresence>();
  for (const [pubkey, entry] of presence) {
    if (now - entry.at <= ttlMs) next.set(pubkey, entry);
    else changed = true;
  }
  return changed ? next : (presence as Map<string, CollabPresence>);
}

/** Operation events for this playlist that are not folded into its snapshot yet, newest read wins duplicates. */
export function pendingCollabOps(
  ops: CollabOpEvent[],
  coordinate: string,
  collaborators: string[],
  appliedOpIds: string[],
): CollabOpEvent[] {
  const target = coordinate.toLowerCase();
  const allowed = new Set(collaborators.map(pubkey => pubkey.toLowerCase()));
  const applied = new Set(appliedOpIds);
  const seen = new Set<string>();
  const pending: CollabOpEvent[] = [];
  for (const op of ops) {
    const id = op.event.id;
    if (seen.has(id) || applied.has(id)) continue;
    if (op.coordinate.toLowerCase() !== target || !allowed.has(op.event.pubkey.toLowerCase())) continue;
    seen.add(id);
    pending.push(op);
  }
  return pending;
}

/** Add one operation to a pending list, ignoring duplicates and keeping the newest few. */
export function addPendingOp(ops: CollabOpEvent[], op: CollabOpEvent): CollabOpEvent[] {
  if (ops.some(existing => existing.event.id === op.event.id)) return ops;
  return [...ops, op].slice(-MAX_LIVE_COLLAB_OPS);
}

/** Playlist coordinate from an operation event, or undefined when the event does not carry one. */
export function coordinateFromOpEvent(event: Pick<NostrEvent, "tags">): string | undefined {
  const value = event.tags.find(([name]) => name === "a")?.[1];
  const match = value ? /^30003:([0-9a-f]{64}):(.+)$/i.exec(value) : null;
  return match ? collabPlaylistCoordinate(match[1], match[2]) : undefined;
}

/** Signal tags for an encrypted playlist signal sent to one collaborator. */
export function collabSignalTags(coordinate: string, peer: string): string[][] {
  return [
    ["a", coordinate],
    ["p", peer],
    ["t", COLLAB_PLAYLIST_TOPIC],
    ["alt", "Ostrify collaborative playlist signal"],
  ];
}

// Active meshes by playlist coordinate, so a change published from any page reaches the mesh when
// the playlist is open in this tab.
const broadcasters = new Map<string, Set<(event: NostrEvent) => void>>();

/** Register the mesh that carries live operations for a playlist. Returns an unregister function. */
export function registerCollabOpBroadcaster(coordinate: string, send: (event: NostrEvent) => void): () => void {
  const key = coordinate.toLowerCase();
  const sends = broadcasters.get(key) ?? new Set();
  sends.add(send);
  broadcasters.set(key, sends);
  return () => {
    sends.delete(send);
    if (sends.size === 0 && broadcasters.get(key) === sends) broadcasters.delete(key);
  };
}

/** Send a freshly published operation to any open mesh for its playlist. No-op when none is open. */
export function broadcastCollabPlaylistOp(event: NostrEvent): void {
  const coordinate = coordinateFromOpEvent(event);
  if (!coordinate) return;
  for (const send of broadcasters.get(coordinate.toLowerCase()) ?? []) send(event);
}
