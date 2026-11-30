import type { NPool, NostrEvent, NostrFilter } from "@nostrify/nostrify";

/**
 * Shared relay reads for music news and the music calendar. Every read goes
 * through one limiter so the two features don't stack subscriptions on the
 * same relay connection, and identical in-flight reads share one subscription.
 */

export const RELAY_READ_TIMEOUT_MS = 10000;
const MAX_CONCURRENT_PER_RELAY = 2;
const START_GAP_MS = 150;

export type RelayReadResult = {
  events: NostrEvent[];
  /** The relay sent EOSE or returned a full page before the deadline. */
  complete: boolean;
  /** No events and no EOSE: the relay gave us nothing usable. */
  failed: boolean;
};

type RelayState = {
  active: number;
  waiting: Array<() => void>;
  nextStart: number;
  timer?: ReturnType<typeof setTimeout>;
};

const relayStates = new Map<string, RelayState>();
const inFlight = new Map<string, Promise<RelayReadResult>>();

function stateFor(relay: string): RelayState {
  let state = relayStates.get(relay);
  if (!state) {
    state = { active: 0, waiting: [], nextStart: 0 };
    relayStates.set(relay, state);
  }
  return state;
}

/** Start queued reads for a relay, respecting the concurrency cap and start gap. */
function drain(relay: string): void {
  const state = stateFor(relay);
  if (state.waiting.length === 0 || state.active >= MAX_CONCURRENT_PER_RELAY) return;
  const wait = state.nextStart - Date.now();
  if (wait > 0) {
    state.timer ??= setTimeout(() => {
      state.timer = undefined;
      drain(relay);
    }, wait);
    return;
  }
  const start = state.waiting.shift();
  if (!start) return;
  state.active++;
  state.nextStart = Date.now() + START_GAP_MS;
  start();
  drain(relay);
}

function acquire(relay: string): Promise<() => void> {
  return new Promise((resolve) => {
    const state = stateFor(relay);
    state.waiting.push(() => resolve(() => {
      state.active--;
      drain(relay);
    }));
    drain(relay);
  });
}

async function runRead(nostr: NPool, relay: string, filters: NostrFilter[], maxEvents: number): Promise<RelayReadResult> {
  const release = await acquire(relay);
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), RELAY_READ_TIMEOUT_MS);
  const events: NostrEvent[] = [];
  let complete = false;
  try {
    for await (const message of nostr.relay(relay).req(filters, { signal: controller.signal })) {
      if (message[0] === "EVENT") events.push(message[2]);
      else if (message[0] === "EOSE") { complete = true; break; }
      else if (message[0] === "CLOSED") break;
      // A full page is a complete answer even without EOSE; stop early and close the subscription.
      if (events.length >= maxEvents) { complete = true; break; }
    }
  } catch {
    // Timeouts, closes, and disconnects keep any events already received.
  } finally {
    clearTimeout(deadline);
    controller.abort();
    release();
  }
  return { events, complete, failed: !complete && events.length === 0 };
}

/**
 * Read matching events from one relay. Never throws: callers inspect
 * `complete` and `failed` to decide what to show or retry.
 */
export function readRelayEvents(nostr: NPool, relay: string, filters: NostrFilter[], maxEvents = 1000): Promise<RelayReadResult> {
  const key = `${relay}\n${JSON.stringify(filters)}\n${maxEvents}`;
  const existing = inFlight.get(key);
  if (existing) return existing;
  const request = runRead(nostr, relay, filters, maxEvents).finally(() => inFlight.delete(key));
  inFlight.set(key, request);
  return request;
}
