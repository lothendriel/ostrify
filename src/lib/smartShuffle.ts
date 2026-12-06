import type { Track } from "@/lib/music";
import { buildPlaylistProfile, scoreCandidate, type PlaylistProfile, type ScoredTrack } from "@/lib/smartShuffleScore";
import type { SmartShuffleFeedback } from "@/lib/smartShuffleFeedback";
import { discoveryArtistKeys } from "@/lib/dailyDiscovery";
import { feedbackKey } from "@/lib/smartShuffleFeedback";

/** Queue key for a track. Recommendations and skips are matched on this key. */
export const smartShuffleKey = feedbackKey;
/** While Smart Shuffle is on, top up after this many naturally finished tracks. */
export const SMART_SHUFFLE_TOPUP_EVERY = 3;
/** Recommendations added by each scheduled top-up (one per three finished tracks). */
export const SMART_SHUFFLE_SCHEDULED_BATCH = 1;
/** Mixing starts when the source playlist has this many tracks or more. */
export const SMART_SHUFFLE_MIN_TRACKS = 15;
/** One recommendation follows every this many of the listener's own tracks. */
export const SMART_SHUFFLE_INTERVAL = 3;
/** Refill the planned queue when fewer than this many upcoming tracks remain. */
export const SMART_SHUFFLE_LOW_WATER = 3;
/** Refill target: upcoming tracks to plan up to when the queue is low. */
export const SMART_SHUFFLE_REFILL_TARGET = 5;
/** Diversity limits: a single artist or album may appear at most this often in the recommendations. */
export const SMART_SHUFFLE_ARTIST_CAP = 2;
export const SMART_SHUFFLE_ALBUM_CAP = 2;
/** Candidate pool size considered for each plan. */
const CANDIDATE_LIMIT = 80;

export interface SmartShuffleInput {
  /** Queue entries up to and including the current track. */
  played: Track[];
  /** Queue entries after the current track, including earlier recommendations. */
  upcoming: Track[];
  /** Whether a queue entry was inserted by Smart Shuffle. */
  isRecommended: (track: Track) => boolean;
  /** Tracks in the source playlist. Mixing is decided by this size, not the queue. */
  sourceSize: number;
  /** The source playlist, used to build the similarity profile. */
  sourceTracks: Track[];
  /** Candidate pool from Nostr, Wavlake, and Tuniverse music. */
  candidates: Track[];
  /** Recently played tracks, excluded so recommendations stay fresh. */
  history: Track[];
  feedback: SmartShuffleFeedback;
  /** Artist keys that are blocked (shared with Daily Discovery). */
  blockedArtists: ReadonlySet<string>;
  /** Artist keys the listener follows (strong relationship). */
  favoriteArtists: ReadonlySet<string>;
  /** Artist keys of tracks the listener has liked (weaker relationship). */
  likedArtists?: ReadonlySet<string>;
  /** Normalized community engagement (0..1) per candidate track id. Missing ids are neutral. */
  engagement?: ReadonlyMap<string, number>;
  /** Refill only when upcoming falls below the low-water mark. */
  refill?: boolean;
  /**
   * Scheduled top-up: add a fixed number of recommendations, whatever the queue length.
   * Used every SMART_SHUFFLE_TOPUP_EVERY finished tracks.
   */
  scheduled?: boolean;
}

export interface SmartShuffleResult {
  /** The new upcoming queue. */
  upcoming: Track[];
  /** Recommendations newly chosen by this pass. */
  added: Track[];
  /** Short explanation for each newly chosen recommendation, keyed by queue key. */
  reasons: Map<string, string>;
}

function albumKey(track: Track): string | undefined {
  return track.album?.trim().toLocaleLowerCase() || undefined;
}

/** Filters that make a candidate eligible at all. */
function isEligible(track: Track, excluded: { ids: Set<string>; urls: Set<string>; keys: Set<string> }, input: SmartShuffleInput): boolean {
  if (track.kind !== "music" || track.source === "radio-browser") return false;
  if (!/^https?:\/\//i.test(track.url)) return false;
  if (excluded.ids.has(track.id) || excluded.urls.has(track.url) || excluded.keys.has(feedbackKey(track))) return false;
  if (input.feedback.dismissed.includes(feedbackKey(track))) return false;
  if (discoveryArtistKeys(track).some(key => input.blockedArtists.has(key))) return false;
  return true;
}

/**
 * Rank eligible candidates, then take them in score order while respecting the artist and
 * album caps. Returns at most `count` tracks.
 */
export function pickRecommendations(input: SmartShuffleInput, count: number, excluded: Set<string>): ScoredTrack[] {
  if (count <= 0) return [];
  const profile: PlaylistProfile = buildPlaylistProfile(input.sourceTracks);
  const blockedKeys = new Set(excluded);
  const pool = input.candidates
    .filter(track => isEligible(track, {
      ids: new Set([...input.played, ...input.upcoming, ...input.history].map(track => track.id)),
      urls: new Set([...input.played, ...input.upcoming, ...input.history].map(track => track.url)),
      keys: blockedKeys,
    }, input))
    .filter((track, index, all) => all.findIndex(other => other.id === track.id || other.url === track.url) === index)
    .slice(0, CANDIDATE_LIMIT);

  const ranked = pool
    .map(track => scoreCandidate({
      track,
      profile,
      feedback: input.feedback,
      favoriteArtists: new Set(input.favoriteArtists),
      likedArtists: new Set(input.likedArtists ?? []),
      engagement: input.engagement ? new Map(input.engagement) : undefined,
    }))
    .sort((left, right) => right.score - left.score || left.track.id.localeCompare(right.track.id));

  const artistCounts = new Map<string, number>();
  const albumCounts = new Map<string, number>();
  const picked: ScoredTrack[] = [];
  for (const item of ranked) {
    if (picked.length >= count) break;
    const artists = discoveryArtistKeys(item.track);
    const album = albumKey(item.track);
    if (artists.some(key => (artistCounts.get(key) ?? 0) >= SMART_SHUFFLE_ARTIST_CAP)) continue;
    if (album && (albumCounts.get(album) ?? 0) >= SMART_SHUFFLE_ALBUM_CAP) continue;
    picked.push(item);
    for (const key of artists) artistCounts.set(key, (artistCounts.get(key) ?? 0) + 1);
    if (album) albumCounts.set(album, (albumCounts.get(album) ?? 0) + 1);
  }
  return picked;
}

/**
 * Plan the upcoming queue.
 *
 * - Mixing follows the source playlist size: at SMART_SHUFFLE_MIN_TRACKS or more, one
 *   recommendation follows every SMART_SHUFFLE_INTERVAL of the listener's own tracks.
 * - Existing recommendations are never removed by a re-plan. The planned queue is only
 *   extended, so a track the listener is about to hear does not disappear.
 * - With `refill`, new recommendations are added only when upcoming tracks fall below the
 *   low-water mark, up to the refill target.
 */
export function planSmartShuffle(input: SmartShuffleInput): SmartShuffleResult {
  const { played, upcoming, isRecommended } = input;
  const originals = upcoming.filter(track => !isRecommended(track));
  const existing = upcoming.filter(track => isRecommended(track));
  const mixing = input.sourceSize >= SMART_SHUFFLE_MIN_TRACKS || existing.length > 0;
  const added: Track[] = [];
  const reasons = new Map<string, string>();
  const keys = new Set([...upcoming, ...played].map(feedbackKey));

  // Scheduled top-up: add a fixed batch on every trigger, regardless of queue length, so the
  // recommendations keep arriving at a steady pace.
  if (input.scheduled) {
    const picks = pickRecommendations(input, SMART_SHUFFLE_SCHEDULED_BATCH, keys);
    for (const item of picks) reasons.set(feedbackKey(item.track), item.reason);
    const pickQueue = picks.map(item => item.track);
    added.push(...pickQueue);
    // Mix each new pick into the remaining queue, spaced evenly, rather than appending it. Existing
    // entries keep their order. Each insert shifts later positions, so the offset accounts for earlier inserts.
    const result = [...upcoming];
    pickQueue.forEach((pick, i) => {
      const spaced = Math.floor(((i + 1) * upcoming.length) / (pickQueue.length + 1));
      result.splice(Math.min(result.length, spaced + i), 0, pick);
    });
    return { upcoming: result, added, reasons };
  }

  if (input.refill && upcoming.length >= SMART_SHUFFLE_LOW_WATER) return { upcoming, added, reasons };

  // Slots: recommendations already planned are kept, and only missing slots are filled.
  const target = input.refill
    ? SMART_SHUFFLE_REFILL_TARGET
    : mixing ? Math.ceil(originals.length / SMART_SHUFFLE_INTERVAL) : SMART_SHUFFLE_LOW_WATER;
  const needed = Math.max(0, target - existing.length);
  const picks = pickRecommendations(input, needed, keys);
  for (const item of picks) reasons.set(feedbackKey(item.track), item.reason);
  const pickQueue = picks.map(item => item.track);
  added.push(...pickQueue);

  if (input.refill) return { upcoming: [...upcoming, ...pickQueue], added, reasons };
  if (!mixing) return { upcoming: [...originals, ...existing, ...pickQueue], added, reasons };

  // Mixing: interleave originals with recommendations, keeping every existing recommendation.
  const result: Track[] = [];
  const pending = [...existing, ...pickQueue];
  let pendingIndex = 0;
  originals.forEach((track, offset) => {
    result.push(track);
    if ((offset + 1) % SMART_SHUFFLE_INTERVAL === 0 && pendingIndex < pending.length) result.push(pending[pendingIndex++]);
  });
  while (pendingIndex < pending.length) result.push(pending[pendingIndex++]);
  return { upcoming: result, added, reasons };
}
