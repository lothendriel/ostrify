/**
 * Delivery of signed moderation events (artist blocklist, audiobook takedowns) to the moderation
 * relays. A publish succeeds as soon as one relay accepts it; relays that failed or timed out are
 * remembered and retried in the background with backoff until they accept the newest list.
 *
 * Pending deliveries are signed public events, so they can be kept in localStorage and resumed on
 * the next visit. A newer publish for the same list replaces any older pending copy.
 */
import type { NostrEvent } from '@nostrify/nostrify';
import type { useNostr } from '@nostrify/react';

export type ModerationRelayNostr = ReturnType<typeof useNostr>['nostr'];

const STORAGE_KEY = 'ostrify-moderation-pending-publishes-v1';
const SEND_TIMEOUT_MS = 5000;
const RETRY_DELAYS_MS = [10_000, 30_000, 60_000, 120_000, 300_000, 600_000, 900_000];
const MAX_PENDING_RECORDS = 100;

interface PendingPublish {
  relay: string;
  event: NostrEvent;
  /** Failed attempts so far, including the publish that queued it. */
  attempts: number;
  /** Unix milliseconds when this relay is next tried. */
  nextAttemptAt: number;
}

function isStoredEvent(value: unknown): value is NostrEvent {
  if (typeof value !== 'object' || value === null) return false;
  const event = value as Partial<NostrEvent>;
  return typeof event.id === 'string'
    && typeof event.pubkey === 'string'
    && typeof event.sig === 'string'
    && typeof event.kind === 'number'
    && typeof event.created_at === 'number'
    && typeof event.content === 'string'
    && Array.isArray(event.tags);
}

function isPendingPublish(value: unknown): value is PendingPublish {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Partial<PendingPublish>;
  return typeof record.relay === 'string'
    && record.relay.startsWith('wss://')
    && typeof record.attempts === 'number'
    && Number.isFinite(record.attempts)
    && typeof record.nextAttemptAt === 'number'
    && Number.isFinite(record.nextAttemptAt)
    && isStoredEvent(record.event);
}

function readPending(): PendingPublish[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isPendingPublish).slice(-MAX_PENDING_RECORDS);
  } catch {
    return [];
  }
}

function savePending(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (pending.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(pending));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage can be unavailable; pending deliveries still retry for this session.
  }
}

/** The replaceable list an event belongs to: kind, author and d tag. */
function listKey(event: NostrEvent): string {
  const d = event.tags.find(([name]) => name === 'd')?.[1] ?? '';
  return `${event.kind}:${event.pubkey}:${d}`;
}

function retryDelay(attempts: number): number {
  return RETRY_DELAYS_MS[Math.min(Math.max(attempts - 1, 0), RETRY_DELAYS_MS.length - 1)];
}

/** True for abort/timeout errors from a signer or relay, which are safe to report as a timeout. */
export function isAbortError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  return name === 'AbortError'
    || name === 'TimeoutError'
    || (typeof message === 'string' && /signal has been aborted|operation was aborted due to timeout/i.test(message));
}

let pending: PendingPublish[] = readPending();
let activeNostr: ModerationRelayNostr | undefined;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retrying = false;

function scheduleRetry(): void {
  if (retryTimer !== undefined) {
    clearTimeout(retryTimer);
    retryTimer = undefined;
  }
  if (!activeNostr || pending.length === 0 || typeof setTimeout === 'undefined') return;
  const dueAt = Math.min(...pending.map(record => record.nextAttemptAt));
  const delay = Math.max(0, dueAt - Date.now());
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    void retryDuePublishes();
  }, Math.min(delay, 2_147_483_647));
}

async function retryDuePublishes(): Promise<void> {
  if (retrying || !activeNostr) {
    scheduleRetry();
    return;
  }
  const now = Date.now();
  const due = pending.filter(record => record.nextAttemptAt <= now);
  if (due.length === 0) {
    scheduleRetry();
    return;
  }

  retrying = true;
  try {
    const nostr = activeNostr;
    const outcomes = await Promise.allSettled(due.map(record => Promise.resolve().then(() => nostr.relay(record.relay).event(record.event, {
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    }))));
    const finishedAt = Date.now();
    for (const [index, outcome] of outcomes.entries()) {
      const record = due[index];
      if (outcome.status === 'fulfilled') {
        pending = pending.filter(item => !(item.relay === record.relay && item.event.id === record.event.id));
      } else {
        pending = pending.map(item => {
          if (item.relay !== record.relay || item.event.id !== record.event.id) return item;
          const attempts = item.attempts + 1;
          return { ...item, attempts, nextAttemptAt: finishedAt + retryDelay(attempts) };
        });
      }
    }
    savePending();
  } finally {
    retrying = false;
    scheduleRetry();
  }
}

/** Start or resume background delivery of pending moderation events. Safe to call repeatedly. */
export function activateModerationRelayRetries(nostr: ModerationRelayNostr): void {
  activeNostr = nostr;
  scheduleRetry();
}

/**
 * Publish a signed moderation event to every relay. Returns how many accepted it immediately;
 * relays that failed are queued for automatic retries with backoff.
 */
export async function publishModerationEvent(
  nostr: ModerationRelayNostr,
  relays: string[],
  event: NostrEvent,
): Promise<{ accepted: number; total: number; queued: number }> {
  const uniqueRelays = [...new Set(relays)];
  activeNostr = nostr;
  const outcomes = await Promise.allSettled(uniqueRelays.map(relay => Promise.resolve().then(() => nostr.relay(relay).event(event, {
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  }))));

  const acceptedRelays = new Set<string>();
  const failedRelays: string[] = [];
  for (const [index, outcome] of outcomes.entries()) {
    if (outcome.status === 'fulfilled') acceptedRelays.add(uniqueRelays[index]);
    else failedRelays.push(uniqueRelays[index]);
  }

  const key = listKey(event);
  const now = Date.now();
  // A newer list supersedes older pending copies for the relays this publish targeted.
  pending = pending.filter(record => {
    if (listKey(record.event) !== key) return true;
    return !acceptedRelays.has(record.relay) && !failedRelays.includes(record.relay);
  });
  for (const relay of failedRelays) {
    pending.push({ relay, event, attempts: 1, nextAttemptAt: now + retryDelay(1) });
  }
  pending = pending.slice(-MAX_PENDING_RECORDS);
  savePending();
  scheduleRetry();

  return { accepted: acceptedRelays.size, total: uniqueRelays.length, queued: failedRelays.length };
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    if (!activeNostr || pending.length === 0) return;
    const now = Date.now();
    if (pending.some(record => record.nextAttemptAt > now)) {
      pending = pending.map(record => ({ ...record, nextAttemptAt: now }));
      savePending();
    }
    scheduleRetry();
  });
}
