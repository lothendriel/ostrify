import { buildRadioStation } from "@/lib/radio";
import type { Track } from "@/lib/music";

/** While Smart Shuffle is on, top up after this many naturally finished tracks. */
export const SMART_SHUFFLE_TOPUP_EVERY = 3;
/** Recommendations are interleaved while the upcoming queue has this many tracks or more. */
export const SMART_SHUFFLE_MIN_TRACKS = 15;
/** One recommendation follows every this many of the listener's own tracks. */
export const SMART_SHUFFLE_INTERVAL = 3;
/** When the listener's own tracks run out, keep this many recommendations queued ahead. */
export const SMART_SHUFFLE_TAIL = SMART_SHUFFLE_INTERVAL;
const SMART_SHUFFLE_STATION_SIZE = 40;

/** Stable key for a queue entry, so the same track can be flagged as a recommendation. */
export function smartShuffleKey(track: Track): string {
  return `${track.id}\n${track.url}`;
}

export interface SmartShuffleInput {
  /** Queue entries up to and including the current track. */
  played: Track[];
  /** Queue entries after the current track, including earlier recommendations. */
  upcoming: Track[];
  /** Whether a queue entry was inserted by Smart Shuffle. */
  isRecommended: (track: Track) => boolean;
  /** Recently played tracks, excluded so recommendations stay fresh. */
  history: Track[];
  /** Candidate pool, typically Nostr, Wavlake, and Tuniverse music. */
  candidates: Track[];
  /** Queue keys the listener skipped with "Not for me"; never planned again. */
  skipped: ReadonlySet<string>;
}

export interface SmartShuffleResult {
  /** The new upcoming queue. */
  upcoming: Track[];
  /** Recommendations newly chosen by this pass. */
  added: Track[];
}

/**
 * Re-plan the upcoming queue. While the queue has SMART_SHUFFLE_MIN_TRACKS or
 * more upcoming tracks (or already contains recommendations), one recommendation
 * follows every SMART_SHUFFLE_INTERVAL originals. Once the listener's own tracks run out,
 * a short run of recommendations is kept ahead so playback continues. Existing
 * recommendations are reused in order, so repeated passes over a planned queue are stable.
 */
export function planSmartShuffle(input: SmartShuffleInput): SmartShuffleResult {
  const { played, upcoming, isRecommended, history, candidates, skipped } = input;
  const originals = upcoming.filter(track => !isRecommended(track));
  const existing = upcoming.filter(track => isRecommended(track));
  const seed = [...played].reverse().find(track => !isRecommended(track)) ?? played[played.length - 1];
  const added: Track[] = [];
  if (!seed || seed.kind !== "music" || seed.source === "radio-browser") return { upcoming: originals, added };

  const queued = [...played, ...originals, ...history];
  const usedIds = new Set(queued.map(track => track.id));
  const usedUrls = new Set(queued.map(track => track.url));
  const station = buildRadioStation({ seed, candidates, limit: SMART_SHUFFLE_STATION_SIZE }).filter(track =>
    track.kind === "music" &&
    !usedIds.has(track.id) &&
    !usedUrls.has(track.url) &&
    !skipped.has(smartShuffleKey(track)),
  );
  let stationIndex = 0;
  let existingIndex = 0;

  const nextRecommendation = (): Track | undefined => {
    const reused = existing[existingIndex];
    if (reused) {
      existingIndex++;
      return reused;
    }
    while (stationIndex < station.length) {
      const track = station[stationIndex++];
      if (usedIds.has(track.id)) continue;
      usedIds.add(track.id);
      added.push(track);
      return track;
    }
    return undefined;
  };

  const result: Track[] = [];
  // Mix at 15 or more upcoming tracks. Once recommendations exist, keep mixing as the count changes,
  // so the queue does not suddenly change shape.
  const mixing = originals.length >= SMART_SHUFFLE_MIN_TRACKS || existing.length > 0;
  if (mixing) {
    originals.forEach((track, offset) => {
      result.push(track);
      if ((offset + 1) % SMART_SHUFFLE_INTERVAL === 0) {
        const recommendation = nextRecommendation();
        if (recommendation) result.push(recommendation);
      }
    });
  } else {
    result.push(...originals);
  }

  if (originals.length === 0) {
    // The listener's own tracks are finished, so keep a short run of recommendations ahead.
    while (result.length < SMART_SHUFFLE_TAIL) {
      const recommendation = nextRecommendation();
      if (!recommendation) break;
      result.push(recommendation);
    }
  }

  return { upcoming: result, added };
}
