import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  formatSuggestionWait,
  readSuggestionTimes,
  recordSuggestionTime,
  SUGGESTION_COOLDOWN_MS,
  SUGGESTION_WINDOW_LIMIT,
  SUGGESTION_WINDOW_MS,
  suggestionGate,
  suggestionRate,
  type SuggestionGateInput,
} from './partyRoomSuggestions';

const MEMBER = 'a'.repeat(64);
const OTHER_MEMBER = 'b'.repeat(64);
const ROOM = '0123456789abcdef01234567';
const OTHER_ROOM = 'fedcba9876543210fedcba98';
const NOW = 1_700_000_000_000;

/** A member who follows an open room and may send a suggestion for this track. */
function gateInput(overrides: Partial<SuggestionGateInput> = {}): SuggestionGateInput {
  return {
    track: { kind: 'music', url: 'https://example.org/track.mp3' },
    signedIn: true,
    hasRoom: true,
    isHost: false,
    isMember: true,
    closed: false,
    inRoomQueue: false,
    alreadySuggested: false,
    rate: { allowed: true, retryAfterMs: 0, used: 0 },
    ...overrides,
  };
}

beforeEach(() => localStorage.clear());
afterEach(() => localStorage.clear());

describe('suggestion rate limits', () => {
  it('allows the first suggestion and blocks the next for ten seconds', () => {
    expect(suggestionRate([], NOW)).toMatchObject({ allowed: true, used: 0 });

    const one = suggestionRate([NOW - 3_000], NOW);
    expect(one.allowed).toBe(false);
    expect(one.blockedBy).toBe('cooldown');
    expect(one.retryAfterMs).toBe(SUGGESTION_COOLDOWN_MS - 3_000);

    expect(suggestionRate([NOW - SUGGESTION_COOLDOWN_MS], NOW).allowed).toBe(true);
  });

  it('blocks the sixth suggestion inside thirty minutes until the oldest leaves the window', () => {
    const times = [NOW - 29 * 60_000, NOW - 20 * 60_000, NOW - 15 * 60_000, NOW - 10 * 60_000, NOW - 5 * 60_000];
    expect(suggestionRate(times.slice(0, 4), NOW).allowed).toBe(true);

    const capped = suggestionRate(times, NOW);
    expect(capped.allowed).toBe(false);
    expect(capped.blockedBy).toBe('limit');
    expect(capped.used).toBe(SUGGESTION_WINDOW_LIMIT);
    // The oldest of the five falls out of the window one minute from now, which frees a slot.
    expect(capped.retryAfterMs).toBe(60_000);
    expect(suggestionRate(times, NOW + 60_000).allowed).toBe(true);
  });

  it('forgets timestamps outside the window and ignores ones dated in the future', () => {
    const stale = [NOW - SUGGESTION_WINDOW_MS - 1, NOW - SUGGESTION_WINDOW_MS - 1_000];
    const rate = suggestionRate(stale, NOW);
    expect(rate).toMatchObject({ allowed: true, used: 0 });
    expect(suggestionRate([NOW + 60_000], NOW).allowed).toBe(true);
  });
});

describe('suggestion rate storage', () => {
  it('keeps timestamps per account and room', () => {
    recordSuggestionTime(MEMBER, ROOM, NOW);
    expect(readSuggestionTimes(MEMBER, ROOM, NOW)).toEqual([NOW]);
    expect(readSuggestionTimes(OTHER_MEMBER, ROOM, NOW)).toEqual([]);
    expect(readSuggestionTimes(MEMBER, OTHER_ROOM, NOW)).toEqual([]);
  });

  it('drops expired timestamps when a new one is recorded, so the stored list stays bounded', () => {
    const old = Array.from({ length: SUGGESTION_WINDOW_LIMIT + 3 }, (_, index) => NOW - SUGGESTION_WINDOW_MS - index);
    for (const time of old) recordSuggestionTime(MEMBER, ROOM, time);
    recordSuggestionTime(MEMBER, ROOM, NOW);
    expect(readSuggestionTimes(MEMBER, ROOM, NOW)).toEqual([NOW]);
  });

  it('treats unreadable storage as no suggestions', () => {
    localStorage.setItem(`ostrify-party-room-suggestion-rate-v1:${MEMBER}:${ROOM}`, '{"not":"a list"}');
    expect(readSuggestionTimes(MEMBER, ROOM, NOW)).toEqual([]);
    localStorage.setItem(`ostrify-party-room-suggestion-rate-v1:${MEMBER}:${ROOM}`, `[${NOW - 2_000},"two",null,${NOW - 1_000}]`);
    expect(readSuggestionTimes(MEMBER, ROOM, NOW)).toEqual([NOW - 2_000, NOW - 1_000]);
  });
});

describe('suggestion menu gate', () => {
  it('offers the item to a member following an open room', () => {
    expect(suggestionGate(gateInput())).toEqual({ visible: true, canSuggest: true });
  });

  it('hides the item when it cannot apply at all', () => {
    expect(suggestionGate(gateInput({ signedIn: false })).visible).toBe(false);
    expect(suggestionGate(gateInput({ track: { kind: 'podcast', url: 'https://example.org/ep.mp3' } })).visible).toBe(false);
    expect(suggestionGate(gateInput({ track: { kind: 'audiobook', url: 'https://example.org/book.mp3' } })).visible).toBe(false);
    expect(suggestionGate(gateInput({ track: { kind: 'music', url: '' } })).visible).toBe(false);
  });

  it('hides the item when there is no room to suggest to, the member hosts it, or the member is not in it', () => {
    expect(suggestionGate(gateInput({ hasRoom: false }))).toMatchObject({ visible: false, canSuggest: false, reason: 'no-room' });
    expect(suggestionGate(gateInput({ isHost: true }))).toMatchObject({ visible: false, canSuggest: false, reason: 'you-host' });
    expect(suggestionGate(gateInput({ isMember: false }))).toMatchObject({ visible: false, canSuggest: false, reason: 'not-member' });
  });

  it('shows a reason and blocks sending when the room is closed, the track is queued, or it was already suggested', () => {
    expect(suggestionGate(gateInput({ closed: true }))).toMatchObject({ visible: true, canSuggest: false, reason: 'closed' });
    expect(suggestionGate(gateInput({ inRoomQueue: true }))).toMatchObject({ visible: true, canSuggest: false, reason: 'in-queue', reasonLabel: 'Already in the room queue' });
    expect(suggestionGate(gateInput({ alreadySuggested: true }))).toMatchObject({ visible: true, canSuggest: false, reason: 'already-suggested', reasonLabel: 'Already suggested' });
  });

  it('counts down a cooldown in seconds and a spent allowance in minutes', () => {
    expect(suggestionGate(gateInput({ rate: { allowed: false, blockedBy: 'cooldown', retryAfterMs: 7_000, used: 1 } })))
      .toMatchObject({ visible: true, canSuggest: false, reason: 'cooldown', reasonLabel: 'Try again in 7s' });
    expect(suggestionGate(gateInput({ rate: { allowed: false, blockedBy: 'limit', retryAfterMs: 12 * 60_000, used: 5 } })))
      .toMatchObject({ visible: true, canSuggest: false, reason: 'limit', reasonLabel: `Limit reached (${SUGGESTION_WINDOW_LIMIT} in 30 minutes) — try again in 12m` });
  });

  it('prefers a settled reason over a countdown', () => {
    const blocked = { allowed: false, blockedBy: 'cooldown' as const, retryAfterMs: 9_000, used: 1 };
    expect(suggestionGate(gateInput({ inRoomQueue: true, rate: blocked })).reason).toBe('in-queue');
    expect(suggestionGate(gateInput({ alreadySuggested: true, rate: blocked })).reason).toBe('already-suggested');
  });

  it('formats a wait as seconds under a minute and as minutes above it', () => {
    expect(formatSuggestionWait(1)).toBe('1s');
    expect(formatSuggestionWait(7_000)).toBe('7s');
    expect(formatSuggestionWait(59_400)).toBe('1m');
    expect(formatSuggestionWait(90_000)).toBe('1m 30s');
    expect(formatSuggestionWait(12 * 60_000)).toBe('12m');
  });
});
