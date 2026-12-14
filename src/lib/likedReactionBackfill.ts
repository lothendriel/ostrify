/**
 * Local bookkeeping for publishing reactions on likes made before likes produced reactions.
 *
 * The backfill runs only from the listener's own browser and is signed by their own signer, so this
 * state is per account and per device. It is advisory, not authoritative: clearing site data resets it,
 * and the run always re-reads the relays for reactions that already exist.
 */

/** Reactions published per run. Each one is its own signer prompt, so a run stays short. */
export const BACKFILL_BATCH = 10;
/** Most reactions one account publishes this way in a day, to stay welcome on relays. */
export const BACKFILL_DAILY_CAP = 100;
/** Reactions withdrawn per deletion event, so one request stays a reasonable size. */
export const WITHDRAW_CHUNK = 100;
const MAX_PUBLISHED = 1000;
const MAX_SKIPPED = 500;

export interface BackfilledReaction {
  /** The published reaction's event id, kept so it can be withdrawn later. */
  id: string;
  /** The liked track the reaction points at. */
  target: string;
}

export interface BackfillState {
  /** Local day the counter belongs to, as `YYYY-MM-DD`. */
  day: string;
  dayCount: number;
  /** Tracks that cannot carry a reaction, so they are not retried on every run. */
  skipped: string[];
  published: BackfilledReaction[];
}

const HEX_EVENT_ID = /^[0-9a-f]{64}$/i;
const ADDRESS_ID = /^(\d+):([0-9a-f]{64}):(.+)$/i;

function storageKey(pubkey: string): string {
  return `ostrify-liked-reactions-backfill-v1:${pubkey}`;
}

/** Local calendar day, so the daily cap resets at midnight rather than on a rolling window. */
export function backfillDay(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function readBackfillState(pubkey: string): BackfillState {
  const empty: BackfillState = { day: backfillDay(), dayCount: 0, skipped: [], published: [] };
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey(pubkey)) ?? "null") as unknown;
    if (!parsed || typeof parsed !== "object") return empty;
    const value = parsed as Partial<BackfillState>;
    const published: BackfilledReaction[] = Array.isArray(value.published)
      ? value.published
        .filter((item): item is BackfilledReaction => !!item && typeof item === "object"
          && typeof (item as BackfilledReaction).id === "string" && HEX_EVENT_ID.test((item as BackfilledReaction).id)
          && typeof (item as BackfilledReaction).target === "string")
        .slice(-MAX_PUBLISHED)
      : [];
    const day = typeof value.day === "string" ? value.day : empty.day;
    return {
      // A counter from another day starts over at zero.
      day: backfillDay(),
      dayCount: day === backfillDay() && typeof value.dayCount === "number" && Number.isFinite(value.dayCount)
        ? Math.max(0, Math.floor(value.dayCount))
        : 0,
      skipped: Array.isArray(value.skipped)
        ? value.skipped.filter((item): item is string => typeof item === "string").slice(-MAX_SKIPPED)
        : [],
      published,
    };
  } catch {
    return empty;
  }
}

function saveBackfillState(pubkey: string, state: BackfillState): void {
  try {
    localStorage.setItem(storageKey(pubkey), JSON.stringify(state));
  } catch {
    // Storage unavailable: the run still works, but progress and the undo list are lost on reload.
  }
}

/** Reactions left in today's allowance. */
export function remainingDailyCapacity(state: BackfillState): number {
  return Math.max(0, BACKFILL_DAILY_CAP - state.dayCount);
}

/** Record a published reaction, so it can be counted against the daily cap and withdrawn later. */
export function recordBackfilledReaction(pubkey: string, reaction: BackfilledReaction): void {
  const state = readBackfillState(pubkey);
  if (state.published.some(item => item.id === reaction.id)) return;
  saveBackfillState(pubkey, {
    ...state,
    dayCount: state.dayCount + 1,
    published: [...state.published, reaction].slice(-MAX_PUBLISHED),
  });
}

/** Remember tracks that cannot carry a reaction, so every run does not retry them. */
export function recordBackfillSkipped(pubkey: string, targets: string[]): void {
  if (targets.length === 0) return;
  const state = readBackfillState(pubkey);
  const known = new Set(state.skipped);
  for (const target of targets) known.add(target);
  saveBackfillState(pubkey, { ...state, skipped: [...known].slice(-MAX_SKIPPED) });
}

/** Forget withdrawn reactions, keeping the skip list and the day's count. */
export function forgetBackfilledReactions(pubkey: string, ids: string[]): void {
  if (ids.length === 0) return;
  const state = readBackfillState(pubkey);
  const gone = new Set(ids);
  saveBackfillState(pubkey, { ...state, published: state.published.filter(item => !gone.has(item.id)) });
}

/** Whether a liked track id refers to a Nostr event a reaction can point at. */
export function isReactableTrackId(id: string): boolean {
  const address = ADDRESS_ID.exec(id);
  if (address) {
    const kind = Number(address[1]);
    return Number.isInteger(kind) && kind >= 30000 && kind < 40000;
  }
  return HEX_EVENT_ID.test(id);
}

/** The `#a` value a reaction to this track id would carry, when it is addressable. */
export function addressCoordinateFor(id: string): string | undefined {
  const address = ADDRESS_ID.exec(id);
  if (!address) return undefined;
  const kind = Number(address[1]);
  if (!Number.isInteger(kind) || kind < 30000 || kind >= 40000) return undefined;
  return `${kind}:${address[2].toLowerCase()}:${address[3]}`;
}

/** Split a list into chunks, for filters that must stay a reasonable size. */
export function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size));
  return chunks;
}
