import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";
import type { Track } from "@/lib/music";
import { eventToTrack } from "@/lib/music";
import { discoveryArtistKeys } from "@/lib/dailyDiscovery";
import { LIKED_TRACKS_IDENTIFIER } from "@/lib/musicPlaylists";

/**
 * Artist keys for tracks the listener has liked, used as the weaker artist-relationship tier.
 *
 * Liked Songs is the listener's own playlist event (kind 30000 with d = LIKED_TRACKS_IDENTIFIER).
 * Its track ids are read from that event, the tracks are loaded by id, and only their artist
 * keys are kept. A failed read returns an empty set so the plan still runs without the signal.
 */

const LIKED_LIMIT = 200;
const TIMEOUT_MS = 4000;

type Nostr = { query: (filters: NostrFilter[], opts?: { signal?: AbortSignal }) => Promise<NostrEvent[]> };

/**
 * Items in the Liked Songs playlist, split by how they are referenced. Matches the playlist
 * format in usePlaylists: `e` for plain event ids, `a` for addressable music tracks.
 * Wavlake and other external `i` items have no Nostr event, so they carry no artist keys here.
 */
function likedItems(event: NostrEvent | undefined): { eventIds: string[]; addresses: string[] } {
  if (!event) return { eventIds: [], addresses: [] };
  const eventIds: string[] = [];
  const addresses: string[] = [];
  for (const [name, value] of event.tags) {
    if (!value) continue;
    if (name === "e" && /^[0-9a-f]{64}$/i.test(value)) eventIds.push(value.toLowerCase());
    if (name === "a" && /^(31337|36787|32123|30440|30311):[0-9a-f]{64}:.+$/i.test(value)) addresses.push(value);
  }
  return { eventIds, addresses };
}

export async function fetchLikedArtistKeys(nostr: Nostr, pubkey: string | undefined): Promise<Set<string>> {
  const keys = new Set<string>();
  if (!pubkey) return keys;
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const [playlist] = await nostr.query(
      [{ kinds: [30000], authors: [pubkey], "#d": [LIKED_TRACKS_IDENTIFIER], limit: 1 }],
      { signal },
    );
    const { eventIds, addresses } = likedItems(playlist);
    const filters: NostrFilter[] = [];
    if (eventIds.length) filters.push({ ids: eventIds.slice(0, LIKED_LIMIT), limit: LIKED_LIMIT });
    // Addressable tracks: group by kind so each filter has one kind.
    const byKind = new Map<number, { authors: Set<string>; dtags: Set<string> }>();
    for (const address of addresses.slice(0, LIKED_LIMIT)) {
      const [kind, author, ...rest] = address.split(":");
      const entry = byKind.get(Number(kind)) ?? { authors: new Set(), dtags: new Set() };
      entry.authors.add(author.toLowerCase());
      entry.dtags.add(rest.join(":"));
      byKind.set(Number(kind), entry);
    }
    for (const [kind, entry] of byKind) {
      filters.push({ kinds: [kind], authors: [...entry.authors], "#d": [...entry.dtags], limit: LIKED_LIMIT });
    }
    if (filters.length === 0) return keys;
    const events = await nostr.query(filters, { signal });
    for (const event of events) {
      const track: Track | null = eventToTrack(event);
      if (!track) continue;
      for (const key of discoveryArtistKeys(track)) keys.add(key);
    }
  } catch {
    // Fall through: the liked tier is simply absent for this plan.
  }
  return keys;
}
