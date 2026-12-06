import type { NostrEvent } from "@nostrify/nostrify";
import { MUSIC_PLAYLIST_TOPIC, PLAYLIST_VISIBILITY_TAG } from "@/lib/musicPlaylists";

/**
 * Saved playlists: a playlist owned by someone else, added to the listener's library.
 *
 * A saved playlist is stored like the listener's own playlists: a kind 30003 event signed by the
 * listener, with a `d` tag, the Ostrify music topic, and an `a` tag that points to the owner's
 * playlist (30003:<owner>:<d>). The owner's playlist is never changed. Its title and track count
 * are read from the owner's current event, so they stay up to date. If the owner deletes it, the
 * reference reads as unavailable and the listener can remove it.
 */

export const SAVED_PLAYLIST_PREFIX = "saved-playlist-";
const PLAYLIST_KIND = 30003;

/** Stable `d` tag for the reference, unique per owner playlist. */
export function savedPlaylistId(ownerPubkey: string, ownerDTag: string): string {
  return `${SAVED_PLAYLIST_PREFIX}${ownerPubkey.toLowerCase()}-${ownerDTag}`;
}

/** Owner coordinate for a saved reference, e.g. 30003:<pubkey>:<d>. */
export function savedPlaylistCoordinate(ownerPubkey: string, ownerDTag: string): string {
  return `${PLAYLIST_KIND}:${ownerPubkey.toLowerCase()}:${ownerDTag}`;
}

export interface SavedPlaylistReference {
  /** The listener's reference id (`d` tag of the saved event). */
  id: string;
  ownerPubkey: string;
  ownerDTag: string;
  /** Event that records the reference in the listener's library. */
  event: NostrEvent;
}

/** Parse a listener's saved-playlist reference event. Returns undefined for anything else. */
export function parseSavedPlaylistReference(event: NostrEvent): SavedPlaylistReference | undefined {
  if (event.kind !== PLAYLIST_KIND) return undefined;
  const id = event.tags.find(([name]) => name === "d")?.[1];
  if (!id || !id.startsWith(SAVED_PLAYLIST_PREFIX)) return undefined;
  const address = event.tags.find(([name]) => name === "a")?.[1];
  const match = address ? /^30003:([0-9a-f]{64}):(.+)$/i.exec(address) : null;
  if (!match) return undefined;
  return { id, ownerPubkey: match[1].toLowerCase(), ownerDTag: match[2], event };
}

/** Tags for a new saved-playlist reference event. */
export function buildSavedPlaylistTags(ownerPubkey: string, ownerDTag: string, visibility: "public" | "private"): string[][] {
  return [
    ["d", savedPlaylistId(ownerPubkey, ownerDTag)],
    ["a", savedPlaylistCoordinate(ownerPubkey, ownerDTag)],
    ["t", MUSIC_PLAYLIST_TOPIC],
    [PLAYLIST_VISIBILITY_TAG, visibility],
  ];
}

/** Owner playlist track references, the same as the listener's own playlists. */
export function ownerTrackRefs(event: NostrEvent | undefined): string[] {
  if (!event) return [];
  return event.tags.flatMap(([name, value]) => {
    if (name === "e" && /^[0-9a-f]{64}$/i.test(value ?? "")) return [value.toLowerCase()];
    if (name === "a" && /^(31337|36787|32123|30440|30311):[0-9a-f]{64}:.+$/i.test(value ?? "")) return [value];
    return [];
  });
}
