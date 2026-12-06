import type { Track } from "@/lib/music";
import { accountStorageKey } from "@/lib/utils";
import { readDiscoveryFeedback, discoveryArtistKeys } from "@/lib/dailyDiscovery";

/**
 * Local, per-account feedback for Smart Shuffle. Nothing here is published to Nostr.
 *
 * Explicit dislikes ("Not for me") are kept separate from ordinary skips so that a skip
 * does not penalize a track the way an explicit dislike does. Artist blocking is shared with
 * Daily Discovery, so blocking an artist in either place applies in both.
 */

const STORAGE_KEY = "ostrify-smart-shuffle-feedback-v1";
const UPDATE_EVENT = "ostrify-smart-shuffle-feedback-update";
const MAX_ENTRIES = 2000;
/** A play counts as a skip below this share of the track's duration (when known). */
export const SKIP_THRESHOLD = 0.3;

export interface SmartShuffleFeedback {
  /** Track keys the listener explicitly dismissed. Never recommended again. */
  dismissed: string[];
  /** Track keys the listener saved from a recommendation. */
  saved: string[];
  /** Ordinary skips, counted per track key. */
  skips: Record<string, number>;
  /** Seconds listened per track key, capped per entry. */
  listened: Record<string, number>;
}

const empty = (): SmartShuffleFeedback => ({ dismissed: [], saved: [], skips: {}, listened: {} });

function cleanList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is string => typeof item === "string" && item.length > 0 && item.length <= 512))].slice(-MAX_ENTRIES);
}

function cleanRecord(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const entries = Object.entries(value as Record<string, unknown>)
    .filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1]) && entry[1] >= 0 && entry[0].length <= 512);
  return Object.fromEntries(entries.slice(-MAX_ENTRIES));
}

function parse(value: unknown): SmartShuffleFeedback {
  if (!value || typeof value !== "object" || Array.isArray(value)) return empty();
  const data = value as Record<string, unknown>;
  return {
    dismissed: cleanList(data.dismissed),
    saved: cleanList(data.saved),
    skips: cleanRecord(data.skips),
    listened: cleanRecord(data.listened),
  };
}

export function readSmartShuffleFeedback(owner = "anonymous"): SmartShuffleFeedback {
  try {
    if (typeof localStorage === "undefined") return empty();
    return parse(JSON.parse(localStorage.getItem(accountStorageKey(localStorage, STORAGE_KEY, owner)) ?? "null"));
  } catch {
    return empty();
  }
}

function write(update: (feedback: SmartShuffleFeedback) => SmartShuffleFeedback, owner: string): SmartShuffleFeedback {
  const next = update(readSmartShuffleFeedback(owner));
  try {
    localStorage.setItem(accountStorageKey(localStorage, STORAGE_KEY, owner), JSON.stringify(next));
    window.dispatchEvent(new Event(UPDATE_EVENT));
  } catch {
    // Feedback is best-effort when browser storage is unavailable.
  }
  return next;
}

/** Stable key for a track across sessions. Matches the queue key used by the planner. */
export function feedbackKey(track: Track): string {
  return `${track.id}\n${track.url}`;
}

export function markSmartDismissed(track: Track, owner = "anonymous"): SmartShuffleFeedback {
  const key = feedbackKey(track);
  return write(feedback => ({ ...feedback, dismissed: feedback.dismissed.includes(key) ? feedback.dismissed : [...feedback.dismissed, key].slice(-MAX_ENTRIES) }), owner);
}

export function markSmartSaved(track: Track, owner = "anonymous"): SmartShuffleFeedback {
  const key = feedbackKey(track);
  return write(feedback => ({ ...feedback, saved: feedback.saved.includes(key) ? feedback.saved : [...feedback.saved, key].slice(-MAX_ENTRIES) }), owner);
}

/**
 * Record how far a track played. A track that stopped early counts as a skip; anything longer
 * adds to the listened total. Seconds are capped so one long session cannot dominate.
 */
export function recordSmartPlay(track: Track, seconds: number, duration: number | undefined, owner = "anonymous"): SmartShuffleFeedback {
  const key = feedbackKey(track);
  const played = Math.max(0, Math.min(seconds, 60 * 60));
  const skipped = duration !== undefined && duration > 0 && played / duration < SKIP_THRESHOLD;
  return write(feedback => {
    const listened = { ...feedback.listened, [key]: Math.min((feedback.listened[key] ?? 0) + played, 24 * 60 * 60) };
    const skips = skipped ? { ...feedback.skips, [key]: (feedback.skips[key] ?? 0) + 1 } : feedback.skips;
    return { ...feedback, listened, skips };
  }, owner);
}

/** Artist keys blocked for this account, shared with Daily Discovery. */
export function smartShuffleBlockedArtists(owner = "anonymous"): Set<string> {
  return new Set(readDiscoveryFeedback(owner).blockedArtists);
}

export { discoveryArtistKeys };
