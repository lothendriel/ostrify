import type { SavedAlbum } from '@/lib/savedAlbums';
import type { Track } from '@/lib/music';
import { accountStorageKey } from '@/lib/utils';

const STORAGE_KEY = 'ostrify-library-organization-v1';
export const LIBRARY_ORGANIZATION_EVENT = 'ostrify-library-organization-update';

export type CollectionSort = 'recent' | 'played' | 'az' | 'original';

export interface PlaylistOrganization {
  folder?: string;
  tags: string[];
}

export interface LibraryOrganization {
  pinnedPlaylists: string[];
  pinnedAlbums: string[];
  playlists: Record<string, PlaylistOrganization>;
}

const EMPTY_ORGANIZATION: LibraryOrganization = {
  pinnedPlaylists: [],
  pinnedAlbums: [],
  playlists: {},
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= 240 ? trimmed : undefined;
}

function cleanFolder(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().slice(0, 40);
  return trimmed || undefined;
}

function cleanTag(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().replace(/^#+/, '').slice(0, 30);
  return trimmed || undefined;
}

function cleanTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of value) {
    const tag = cleanTag(item);
    if (!tag) continue;
    const key = tag.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
    if (tags.length >= 20) break;
  }
  return tags;
}

function cleanIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of value) {
    const id = cleanId(item);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    if (ids.length >= 500) break;
  }
  return ids;
}

function parseOrganization(value: unknown): LibraryOrganization {
  if (!isRecord(value)) return { ...EMPTY_ORGANIZATION, pinnedPlaylists: [], pinnedAlbums: [], playlists: {} };
  const playlists: Record<string, PlaylistOrganization> = {};
  if (isRecord(value.playlists)) {
    for (const [rawId, rawDetails] of Object.entries(value.playlists)) {
      const id = cleanId(rawId);
      if (!id || id === '__proto__' || id === 'constructor' || id === 'prototype' || !isRecord(rawDetails)) continue;
      const folder = cleanFolder(rawDetails.folder);
      const tags = cleanTags(rawDetails.tags);
      if (!folder && tags.length === 0) continue;
      playlists[id] = folder ? { folder, tags } : { tags };
    }
  }
  return {
    pinnedPlaylists: cleanIds(value.pinnedPlaylists),
    pinnedAlbums: cleanIds(value.pinnedAlbums),
    playlists,
  };
}

export function readLibraryOrganization(owner = 'anonymous'): LibraryOrganization {
  try {
    if (typeof localStorage === 'undefined') return parseOrganization(undefined);
    const raw = localStorage.getItem(accountStorageKey(localStorage, STORAGE_KEY, owner));
    if (!raw) return parseOrganization(undefined);
    return parseOrganization(JSON.parse(raw));
  } catch {
    return parseOrganization(undefined);
  }
}

export function writeLibraryOrganization(owner: string, organization: LibraryOrganization): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(accountStorageKey(localStorage, STORAGE_KEY, owner), JSON.stringify(organization));
  } catch {
    // Organization stays in memory when browser storage is unavailable.
  }
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(LIBRARY_ORGANIZATION_EVENT, { detail: { owner } }));
    }
  } catch {
    // A missing window event does not affect the saved metadata.
  }
}

/** Map each track id to its most recent position in listening history (0 is newest). */
export function historyTrackRanks(history: Track[]): Map<string, number> {
  const ranks = new Map<string, number>();
  history.forEach((track, index) => {
    if (!ranks.has(track.id)) ranks.set(track.id, index);
  });
  return ranks;
}

/** The most recent listening-history position of any track in a playlist, or Infinity when unplayed. */
export function playlistPlayedRank(trackIds: Iterable<string>, ranks: Map<string, number>): number {
  let best = Number.POSITIVE_INFINITY;
  for (const id of trackIds) {
    const rank = ranks.get(id);
    if (rank !== undefined && rank < best) best = rank;
  }
  return best;
}

/** Whether a track in listening history belongs to a saved album. */
export function albumMatchesHistoryTrack(album: SavedAlbum, track: Track): boolean {
  if (album.source === 'wavlake') {
    return track.source === 'wavlake' && !!track.albumId && track.albumId.toLocaleLowerCase() === album.id.toLocaleLowerCase();
  }
  if (album.source === 'tuniverse') {
    const feedId = Number(album.id.replace(/^tuniverse:/, ''));
    return Number.isSafeInteger(feedId) && track.podcastIndexFeedId === feedId;
  }
  return !!album.artistPubkey
    && track.pubkey.toLocaleLowerCase() === album.artistPubkey.toLocaleLowerCase()
    && !!track.album && track.album.toLocaleLowerCase() === album.title.toLocaleLowerCase();
}

/** The most recent listening-history position of any track on a saved album, or Infinity when unplayed. */
export function albumPlayedRank(album: SavedAlbum, history: Track[]): number {
  const index = history.findIndex(track => albumMatchesHistoryTrack(album, track));
  return index === -1 ? Number.POSITIVE_INFINITY : index;
}
