import type { Track } from "@/lib/music";
import { discoveryArtistKeys } from "@/lib/dailyDiscovery";
import { inferCategory } from "@/lib/categories";
import type { SmartShuffleFeedback } from "@/lib/smartShuffleFeedback";
import { feedbackKey } from "@/lib/smartShuffleFeedback";

/**
 * Configurable ranking weights. These are Ostrify's own heuristic, not any vendor's algorithm.
 * Each signal is normalized to 0..1 before weighting; a signal with no data contributes 0.5
 * (neutral) so that missing data neither helps nor hurts a candidate.
 */
export const SMART_SHUFFLE_WEIGHTS = {
  playlistSimilarity: 0.30,
  listenerPreference: 0.25,
  genreCompatibility: 0.15,
  artistRelationships: 0.10,
  communityEngagement: 0.10,
  discoveryPotential: 0.10,
} as const;

export type SmartShuffleWeights = typeof SMART_SHUFFLE_WEIGHTS;

/** Summary of the source playlist used to judge similarity. */
export interface PlaylistProfile {
  artistCounts: Map<string, number>;
  topicCounts: Map<string, number>;
  categoryCounts: Map<string, number>;
  /** Track keys already in the source playlist, excluded from recommendations. */
  trackKeys: Set<string>;
  size: number;
}

const topicsOf = (track: Track): string[] => {
  const topics = track.topics.map(topic => topic.trim().toLocaleLowerCase()).filter(Boolean);
  const category = inferCategory(track);
  if (category) topics.push(`category:${category}`);
  return [...new Set(topics)];
};

const NEUTRAL = 0.5;
/** Relationship score for an artist the listener has liked a track by (a followed artist scores 1). */
export const LIKED_ARTIST_RELATIONSHIP = 0.7;

function share(count: number, total: number): number {
  return total > 0 ? Math.min(1, count / total) : 0;
}

export function buildPlaylistProfile(tracks: Track[]): PlaylistProfile {
  const artistCounts = new Map<string, number>();
  const topicCounts = new Map<string, number>();
  const categoryCounts = new Map<string, number>();
  const trackKeys = new Set<string>();
  for (const track of tracks) {
    trackKeys.add(feedbackKey(track));
    for (const key of discoveryArtistKeys(track)) artistCounts.set(key, (artistCounts.get(key) ?? 0) + 1);
    for (const topic of topicsOf(track)) {
      if (topic.startsWith("category:")) categoryCounts.set(topic, (categoryCounts.get(topic) ?? 0) + 1);
      else topicCounts.set(topic, (topicCounts.get(topic) ?? 0) + 1);
    }
  }
  return { artistCounts, topicCounts, categoryCounts, trackKeys, size: tracks.length };
}

/**
 * Convert followed-artist references (from useFollowedArtists) into the artist keys that
 * discoveryArtistKeys produces for tracks, so a followed artist matches a candidate.
 * Uses the same mapping as Daily Discovery.
 */
export function followedArtistKeys(references: string[]): Set<string> {
  return new Set(references.flatMap(value => value.startsWith("wavlake:")
    ? [value.toLowerCase(), `wavlake:${value.slice(8).toLowerCase()}`]
    : [`pubkey:${value.toLowerCase()}`, value.toLowerCase()]));
}

export interface ScoreInputs {
  track: Track;
  profile: PlaylistProfile;
  feedback: SmartShuffleFeedback;
  /** Artist keys the listener follows (strong relationship). */
  favoriteArtists: Set<string>;
  /** Artist keys of tracks the listener has liked (weaker relationship). */
  likedArtists?: Set<string>;
  /** Track ids from community or engagement signals, when available. */
  engagement?: Map<string, number>;
  weights?: SmartShuffleWeights;
}

export interface ScoredTrack {
  track: Track;
  score: number;
  reason: string;
}

/** Weighted score in 0..1 with a short human explanation. */
export function scoreCandidate({ track, profile, feedback, favoriteArtists, likedArtists = new Set(), engagement, weights = SMART_SHUFFLE_WEIGHTS }: ScoreInputs): ScoredTrack {
  const artists = discoveryArtistKeys(track);
  const topics = topicsOf(track);
  const key = feedbackKey(track);

  // Playlist similarity: how much the candidate's artists and topics overlap the playlist.
  const artistOverlap = artists.reduce((max, artist) => Math.max(max, share(profile.artistCounts.get(artist) ?? 0, profile.size)), 0);
  const topicOverlap = topics.filter(topic => !topic.startsWith("category:") && profile.topicCounts.has(topic)).length;
  const playlistSimilarity = profile.size === 0 ? NEUTRAL : Math.min(1, artistOverlap * 2 + topicOverlap / 3);

  // Listener preference: favoured artists and past listening raise the score; skips and saves are explicit.
  const skips = feedback.skips[key] ?? 0;
  const listened = feedback.listened[key] ?? 0;
  const saved = feedback.saved.includes(key);
  const preference = saved ? 1 : Math.max(0, Math.min(1, (listened > 0 ? 0.6 : NEUTRAL) - skips * 0.2));

  // Genre compatibility: category match with the playlist's dominant category.
  const category = inferCategory(track);
  const dominantCategory = [...profile.categoryCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const genre = profile.categoryCounts.size === 0 ? NEUTRAL : category && dominantCategory === `category:${category}` ? 1 : 0.2;

  // Artist relationships, in two tiers: a followed artist is the strongest link; an artist the
  // listener has liked a track by is a weaker one. Other candidates stay neutral.
  const followed = artists.some(artist => favoriteArtists.has(artist));
  const liked = !followed && artists.some(artist => likedArtists.has(artist));
  const relationships = followed ? 1 : liked ? LIKED_ARTIST_RELATIONSHIP : NEUTRAL;
  const related = followed || liked;

  // Community engagement: optional, neutral when unavailable.
  const engagementScore = engagement?.get(track.id);
  const community = engagementScore === undefined ? NEUTRAL : Math.max(0, Math.min(1, engagementScore));

  // Discovery potential: favour tracks the listener has not heard, with fresh releases a bonus.
  const freshDays = track.createdAt > 0 ? Math.max(0, (Date.now() / 1000 - track.createdAt) / 86400) : 365;
  const discovery = listened > 0 ? 0.3 : Math.max(0.5, 1 - freshDays / 365);

  const score = weights.playlistSimilarity * playlistSimilarity
    + weights.listenerPreference * preference
    + weights.genreCompatibility * genre
    + weights.artistRelationships * relationships
    + weights.communityEngagement * community
    + weights.discoveryPotential * discovery;

  const reason = followed ? "From an artist you follow"
    : liked ? "From an artist you like"
    : playlistSimilarity > 0.5 ? "Similar artists to this playlist"
    : genre === 1 ? "Matches this playlist’s style"
    : "Picked to round out this playlist";

  return { track, score, reason };
}
