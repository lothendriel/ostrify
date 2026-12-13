import type { Track } from "@/lib/music";

/**
 * Suggestion limits for party rooms, and whether the queue menu may offer a suggestion.
 *
 * The host's accept and dismiss decisions stay on the host's device and are never published, so a
 * member's app cannot tell an accepted suggestion from an ignored one. A cap on pending suggestions is
 * therefore not enforceable, and not honest: these limits are time based, counted on the member's own
 * device from the suggestions it actually sent.
 */

/** One suggestion per this long, per member per room. */
export const SUGGESTION_COOLDOWN_MS = 10_000;
/** At most this many suggestions per member per room inside the window below. */
export const SUGGESTION_WINDOW_LIMIT = 5;
export const SUGGESTION_WINDOW_MS = 30 * 60_000;

/** Where a member's recent suggestion times are kept, per account and room. */
function rateKey(pubkey: string, roomId: string): string {
  return `ostrify-party-room-suggestion-rate-v1:${pubkey}:${roomId}`;
}

/** A member's suggestion times inside the window, oldest first. Never throws. */
export function readSuggestionTimes(pubkey: string, roomId: string, now = Date.now()): number[] {
  if (!pubkey || !roomId) return [];
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(rateKey(pubkey, roomId)) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((time): time is number => typeof time === "number" && Number.isFinite(time))
      .filter(time => time <= now && now - time < SUGGESTION_WINDOW_MS)
      .sort((left, right) => left - right)
      .slice(-SUGGESTION_WINDOW_LIMIT);
  } catch {
    return [];
  }
}

function saveSuggestionTimes(pubkey: string, roomId: string, times: number[]): void {
  try {
    localStorage.setItem(rateKey(pubkey, roomId), JSON.stringify(times));
  } catch {
    // Storage unavailable: the limits cannot be counted, and the member is not locked out.
  }
}

export interface SuggestionRate {
  allowed: boolean;
  /** Which limit is stopping the next suggestion. */
  blockedBy?: "cooldown" | "limit";
  /** How long until a suggestion may be sent again. */
  retryAfterMs: number;
  /** Suggestions already sent inside the window. */
  used: number;
}

/** Whether a suggestion may be sent now, from the times of the recent ones. */
export function suggestionRate(times: number[], now: number): SuggestionRate {
  const recent = times
    .filter(time => Number.isFinite(time) && time <= now && now - time < SUGGESTION_WINDOW_MS)
    .sort((left, right) => left - right)
    .slice(-SUGGESTION_WINDOW_LIMIT);
  const last = recent[recent.length - 1];
  const cooldownLeft = last === undefined ? 0 : last + SUGGESTION_COOLDOWN_MS - now;
  if (cooldownLeft > 0) return { allowed: false, blockedBy: "cooldown", retryAfterMs: cooldownLeft, used: recent.length };
  if (recent.length >= SUGGESTION_WINDOW_LIMIT) {
    // The window frees up when the oldest of the counted suggestions leaves it.
    const oldest = recent[recent.length - SUGGESTION_WINDOW_LIMIT];
    return { allowed: false, blockedBy: "limit", retryAfterMs: Math.max(1, oldest + SUGGESTION_WINDOW_MS - now), used: recent.length };
  }
  return { allowed: true, retryAfterMs: 0, used: recent.length };
}

/**
 * Count a suggestion that the relays accepted. A failed send is not counted, so the member can try
 * again at once. Returns the times to store.
 */
export function recordSuggestionTime(pubkey: string, roomId: string, now = Date.now()): number[] {
  const times = [...readSuggestionTimes(pubkey, roomId, now), now]
    .sort((left, right) => left - right)
    .slice(-SUGGESTION_WINDOW_LIMIT);
  saveSuggestionTimes(pubkey, roomId, times);
  return times;
}

/** A wait, as a short label: "7s", "1m", "1m 30s". */
export function formatSuggestionWait(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? `${minutes}m` : `${minutes}m ${rest}s`;
}

/** Why the queue menu cannot send a suggestion. */
export type SuggestionBlockReason =
  | "no-room"
  | "you-host"
  | "not-member"
  | "closed"
  | "in-queue"
  | "already-suggested"
  | "cooldown"
  | "limit";

export interface SuggestionGate {
  /** Whether the queue menu shows the item at all. */
  visible: boolean;
  /** Whether a suggestion can be sent right now. */
  canSuggest: boolean;
  reason?: SuggestionBlockReason;
  /** Short text for the disabled item. */
  reasonLabel?: string;
}

export interface SuggestionGateInput {
  track: Pick<Track, "kind" | "url">;
  signedIn: boolean;
  /** A room this member follows, rebuilt from this device's copy. */
  hasRoom: boolean;
  isHost: boolean;
  isMember: boolean;
  closed: boolean;
  /** The track is already in the room's queue, as last synced to this device. */
  inRoomQueue: boolean;
  alreadySuggested: boolean;
  rate: SuggestionRate;
}

/**
 * The queue menu item for one track. Only a signed-in member who follows someone else's room is shown
 * anything at all; the rest is a reason the item cannot be used. Settled states come before a countdown,
 * so a track that is already queued is not reported as "try again in 7s".
 */
export function suggestionGate(input: SuggestionGateInput): SuggestionGate {
  const { track } = input;
  if (!input.signedIn || track.kind !== "music" || !track.url) return { visible: false, canSuggest: false };
  if (!input.hasRoom) return { visible: false, canSuggest: false, reason: "no-room", reasonLabel: "Follow a party room to suggest tracks" };
  if (input.isHost) return { visible: false, canSuggest: false, reason: "you-host", reasonLabel: "You host this room" };
  if (!input.isMember) return { visible: false, canSuggest: false, reason: "not-member", reasonLabel: "You are not a member of this room" };
  if (input.closed) return { visible: true, canSuggest: false, reason: "closed", reasonLabel: "This room is closed" };
  if (input.inRoomQueue) return { visible: true, canSuggest: false, reason: "in-queue", reasonLabel: "Already in the room queue" };
  if (input.alreadySuggested) return { visible: true, canSuggest: false, reason: "already-suggested", reasonLabel: "Already suggested" };
  if (input.rate.blockedBy === "limit") {
    return {
      visible: true,
      canSuggest: false,
      reason: "limit",
      reasonLabel: `Limit reached (${SUGGESTION_WINDOW_LIMIT} in 30 minutes) — try again in ${formatSuggestionWait(input.rate.retryAfterMs)}`,
    };
  }
  if (!input.rate.allowed) {
    return { visible: true, canSuggest: false, reason: "cooldown", reasonLabel: `Try again in ${formatSuggestionWait(input.rate.retryAfterMs)}` };
  }
  return { visible: true, canSuggest: true };
}
