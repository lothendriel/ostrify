import type { NPool, NostrEvent } from '@nostrify/nostrify';
import { verifyEvent } from 'nostr-tools';
import { queryLibraryEvents } from '@/lib/libraryQuery';
import { isSupportedPlaylistTrackId, playlistTrackIds } from '@/lib/musicPlaylists';

/**
 * Collaborative Ostrify playlists — public.
 *
 * The playlist stays a NIP-51 kind 30003 bookmark set owned by its creator. Collaborators are
 * named in `ostrify-collaborator` tags (and matching `p` tags so relays can index them). Every
 * collaborator change is a signed kind 3423 operation event pointing at the playlist coordinate
 * (`a` tag `30003:<owner>:<d>`). Anyone reading the playlist folds the collaborator operations
 * that are not yet listed in the snapshot's `ostrify-collab-applied` tags on top of its track
 * list, in event order, so all clients agree. The owner's client folds pending operations into
 * the next snapshot it publishes.
 */
export const COLLAB_PLAYLIST_OP_KIND = 3423;
export const COLLAB_PLAYLIST_TOPIC = 'ostrify-collab-playlist-v1';
export const COLLABORATOR_TAG = 'ostrify-collaborator';
export const COLLAB_APPLIED_TAG = 'ostrify-collab-applied';
/** A playlist can have this many collaborators besides its owner. */
export const MAX_COLLABORATORS = 20;
/** Most tracks a collaborative playlist keeps. */
export const MAX_COLLAB_PLAYLIST_TRACKS = 500;

const HEX64 = /^[0-9a-f]{64}$/i;
const PLAYLIST_COORDINATE = /^30003:[0-9a-f]{64}:.+$/i;

export function collabPlaylistCoordinate(ownerPubkey: string, id: string): string {
  return `30003:${ownerPubkey.toLowerCase()}:${id}`;
}

/** Whether a playlist id is usable as a `d` tag. */
export function isPlaylistId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256;
}

/** Approved collaborators of a playlist event, excluding the owner, in tag order. */
export function parsePlaylistCollaborators(event: Pick<NostrEvent, 'pubkey' | 'tags'>): string[] {
  const owner = event.pubkey.toLowerCase();
  const seen = new Set<string>();
  for (const [name, value] of event.tags) {
    if (name !== COLLABORATOR_TAG || !value || !HEX64.test(value)) continue;
    const pubkey = value.toLowerCase();
    if (pubkey !== owner) seen.add(pubkey);
    if (seen.size >= MAX_COLLABORATORS) break;
  }
  return [...seen];
}

/** Operation ids already folded into this playlist snapshot. */
export function parseCollabAppliedIds(event: Pick<NostrEvent, 'tags'>): string[] {
  const seen = new Set<string>();
  for (const [name, value] of event.tags) {
    if (name === COLLAB_APPLIED_TAG && value && HEX64.test(value)) seen.add(value.toLowerCase());
  }
  return [...seen];
}

export function isCollaborativePlaylist(event: Pick<NostrEvent, 'kind' | 'pubkey' | 'tags'>): boolean {
  return event.kind === 30003 && parsePlaylistCollaborators(event).length > 0;
}

export function playlistIdFromEvent(event: Pick<NostrEvent, 'tags'>): string | undefined {
  const id = event.tags.find(([name]) => name === 'd')?.[1];
  return isPlaylistId(id) ? id : undefined;
}

export interface PlaylistTrackSnapshot {
  event: NostrEvent;
  id: string;
  ownerPubkey: string;
  title: string;
  description?: string;
  image?: string;
  trackIds: string[];
  collaborators: string[];
  appliedOpIds: string[];
  isListed: boolean;
}

/** Read the fields Ostrify keeps for a playlist, collaborative or not. */
export function parsePlaylistSnapshot(event: NostrEvent): PlaylistTrackSnapshot | undefined {
  if (event.kind !== 30003) return undefined;
  const id = playlistIdFromEvent(event);
  if (!id) return undefined;
  return {
    event,
    id,
    ownerPubkey: event.pubkey.toLowerCase(),
    title: event.tags.find(([name]) => name === 'title')?.[1]?.trim().slice(0, 160) || 'Untitled Playlist',
    description: event.tags.find(([name]) => name === 'description')?.[1],
    image: event.tags.find(([name]) => name === 'image')?.[1],
    trackIds: playlistTrackIds(event),
    collaborators: parsePlaylistCollaborators(event),
    appliedOpIds: parseCollabAppliedIds(event),
    isListed: !event.tags.some(([name, value]) => name === 'ostrify-visibility' && value === 'private'),
  };
}

export type PlaylistOperation =
  | { op: 'add'; trackId: string }
  | { op: 'remove'; trackId: string }
  | { op: 'reorder'; trackIds: string[] };

export function parsePlaylistOperations(content: string): PlaylistOperation[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const value = (parsed as { ops?: unknown }).ops;
  if (!Array.isArray(value)) return undefined;
  const ops: PlaylistOperation[] = [];
  for (const item of value.slice(0, 100)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const entry = item as { op?: unknown; trackId?: unknown; trackIds?: unknown };
    if ((entry.op === 'add' || entry.op === 'remove') && typeof entry.trackId === 'string' && isSupportedPlaylistTrackId(entry.trackId)) {
      ops.push({ op: entry.op, trackId: entry.trackId });
    } else if (entry.op === 'reorder' && Array.isArray(entry.trackIds)) {
      const trackIds = entry.trackIds.filter((id): id is string => typeof id === 'string' && isSupportedPlaylistTrackId(id));
      if (trackIds.length === entry.trackIds.length && trackIds.length <= MAX_COLLAB_PLAYLIST_TRACKS && new Set(trackIds).size === trackIds.length) {
        ops.push({ op: 'reorder', trackIds });
      }
    }
  }
  return ops.length ? ops : undefined;
}

export interface CollabOpEvent {
  event: NostrEvent;
  coordinate: string;
  ops: PlaylistOperation[];
}

/** Read an Ostrify collaborative playlist change event. */
export function parseCollabOpEvent(event: NostrEvent): CollabOpEvent | undefined {
  if (event.kind !== COLLAB_PLAYLIST_OP_KIND) return undefined;
  if (!event.tags.some(([name, value]) => name === 't' && value === COLLAB_PLAYLIST_TOPIC)) return undefined;
  const coordinate = event.tags.find(([name, value]) => name === 'a' && value && PLAYLIST_COORDINATE.test(value))?.[1];
  if (!coordinate) return undefined;
  const ops = parsePlaylistOperations(event.content);
  return ops ? { event, coordinate, ops } : undefined;
}

export interface MergedPlaylistTracks {
  trackIds: string[];
  /** Every allocated operation id (folded ones included), in the order they were applied. */
  appliedIds: string[];
}

/**
 * Fold collaborator operations onto a playlist snapshot. Operations by current collaborators
 * that are not yet applied are applied in (created_at, id) order: add appends, remove drops,
 * reorder replaces the order only when it names exactly the tracks already present.
 * Deterministic, so owner, collaborators and public readers agree.
 */
export function mergeCollaborativeTracks(
  baseTrackIds: string[],
  appliedIds: string[],
  coordinate: string,
  collaborators: string[],
  opEvents: CollabOpEvent[],
): MergedPlaylistTracks {
  const target = coordinate.toLowerCase();
  const allowed = new Set(collaborators.map(pubkey => pubkey.toLowerCase()));
  const applied = new Set(appliedIds);
  const pending = opEvents
    .filter(opEvent => opEvent.coordinate.toLowerCase() === target)
    .filter(opEvent => allowed.has(opEvent.event.pubkey.toLowerCase()))
    .filter(opEvent => !applied.has(opEvent.event.id))
    .sort((left, right) => left.event.created_at - right.event.created_at || left.event.id.localeCompare(right.event.id));

  let trackIds = [...baseTrackIds];
  for (const opEvent of pending) {
    applied.add(opEvent.event.id);
    for (const operation of opEvent.ops) {
      if (operation.op === 'add') {
        if (!trackIds.includes(operation.trackId) && trackIds.length < MAX_COLLAB_PLAYLIST_TRACKS) trackIds.push(operation.trackId);
      } else if (operation.op === 'remove') {
        trackIds = trackIds.filter(id => id !== operation.trackId);
      } else if (operation.op === 'reorder') {
        const current = new Set(trackIds);
        const next = operation.trackIds;
        if (next.length === trackIds.length && new Set(next).size === next.length && next.every(id => current.has(id))) {
          trackIds = [...next];
        }
      }
    }
  }
  return { trackIds, appliedIds: [...applied] };
}

/** Read and verify collaborator change events for the given playlist coordinates. */
export async function readPlaylistOps(
  nostr: NPool,
  relays: string[],
  coordinates: string[],
  authors: string[],
  signal: AbortSignal,
): Promise<CollabOpEvent[]> {
  const coordinateList = [...new Set(coordinates)];
  const authorList = [...new Set(authors.map(author => author.toLowerCase()))];
  if (!coordinateList.length || !authorList.length) return [];
  const result = await queryLibraryEvents(nostr, relays, [
    { kinds: [COLLAB_PLAYLIST_OP_KIND], authors: authorList, '#a': coordinateList, limit: 500 },
  ], signal);
  const seen = new Set<string>();
  const ops: CollabOpEvent[] = [];
  for (const event of result.events) {
    if (seen.has(event.id) || !verifyEvent(event)) continue;
    seen.add(event.id);
    const parsed = parseCollabOpEvent(event);
    if (parsed) ops.push(parsed);
  }
  return ops;
}

export interface CollabPlaylistInvite {
  /** The invited playlist's `d` tag. */
  id: string;
  /** The owner's public key. */
  owner: string;
  title?: string;
  invitedAt: number;
}

const INVITES_PREFIX = 'ostrify-collab-playlists-v1:';
const MAX_STORED_INVITES = 100;

function invitesKey(pubkey: string): string {
  return `${INVITES_PREFIX}${pubkey}`;
}

/** Playlists this account has been invited to collaborate on, kept on this device. */
export function readCollabPlaylistInvites(pubkey: string): CollabPlaylistInvite[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(invitesKey(pubkey)) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    const invites: CollabPlaylistInvite[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const value = item as Partial<CollabPlaylistInvite>;
      const owner = typeof value.owner === 'string' ? value.owner.toLowerCase() : '';
      if (!HEX64.test(owner) || !isPlaylistId(value.id)) continue;
      invites.push({
        id: value.id,
        owner,
        title: typeof value.title === 'string' ? value.title.slice(0, 160) : undefined,
        invitedAt: typeof value.invitedAt === 'number' && Number.isFinite(value.invitedAt) ? value.invitedAt : 0,
      });
    }
    return invites.slice(0, MAX_STORED_INVITES);
  } catch {
    return [];
  }
}

/** Keep a collaborative playlist invite on this device, so it stays listed without its DM. */
export function rememberCollabPlaylistInvite(pubkey: string, invite: CollabPlaylistInvite): void {
  const owner = invite.owner.toLowerCase();
  if (!HEX64.test(owner) || !isPlaylistId(invite.id) || owner === pubkey) return;
  const existing = readCollabPlaylistInvites(pubkey);
  const title = invite.title?.slice(0, 160);
  const same = existing.find(item => item.owner === owner && item.id === invite.id);
  if (same && same.title === title && same.invitedAt === invite.invitedAt) return;
  const next = [{ id: invite.id, owner, title, invitedAt: invite.invitedAt }, ...existing.filter(item => !(item.owner === owner && item.id === invite.id))].slice(0, MAX_STORED_INVITES);
  try {
    localStorage.setItem(invitesKey(pubkey), JSON.stringify(next));
  } catch {
    // Storage unavailable: the invite still works from its message while it can be read.
  }
}

/** Whether this playlist is already remembered as an invite on this device. */
export function hasCollabPlaylistInvite(pubkey: string, owner: string, id: string): boolean {
  return readCollabPlaylistInvites(pubkey).some(invite => invite.owner === owner.toLowerCase() && invite.id === id);
}

/** Public link to a collaborative playlist, used in invites and the library. */
export function collabPlaylistPath(ownerPubkey: string, id: string): string {
  return `/playlist/${encodeURIComponent(id)}?owner=${ownerPubkey.toLowerCase()}`;
}

/** Absolute live-domain link for a collaborative playlist invite message. */
export function collabPlaylistUrl(ownerPubkey: string, id: string): string {
  return `https://ostrify.studio314.us${collabPlaylistPath(ownerPubkey, id)}`;
}
