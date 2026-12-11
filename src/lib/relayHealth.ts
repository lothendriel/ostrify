/**
 * Shared relay health for the whole app. Every feature that reads from a relay records its outcome
 * here, and every feature asks here whether a relay is cooling down.
 *
 * Cooling-down relays are never removed from a query. They are de-prioritized: queried last and not
 * waited for, so one slow or failing relay can't hold up a result.
 *
 * State lives in memory for this tab and resets on reload. Persistence is a later step.
 */
import { normalizeRelayAddress } from '@/lib/appRelays';

/** Failures in a row before a relay starts cooling down. */
export const RELAY_FAILURE_THRESHOLD = 2;
const BASE_COOLDOWN_MS = 5 * 60 * 1000;
const MAX_COOLDOWN_MS = 30 * 60 * 1000;

export interface RelayHealthEntry {
  /** Consecutive failures. Reset by any success. */
  failures: number;
  /** The relay is de-prioritized until this time (epoch ms). */
  cooldownUntil: number;
  lastOkAt?: number;
  lastFailureAt?: number;
}

const health = new Map<string, RelayHealthEntry>();

/**
 * Key for comparing relay URLs. It is lowercased, so use it only for comparisons. Connect using the
 * URL as written (see `normalizeRelayUrl` in outboxRelays), because some relay paths are case-sensitive.
 */
export function relayKey(url: string): string {
  return normalizeRelayAddress(url);
}

/** Cooldown after `failures` in a row: 0 below the threshold, then 5, 10, 20, and at most 30 minutes. */
export function cooldownForFailures(failures: number): number {
  if (failures < RELAY_FAILURE_THRESHOLD) return 0;
  return Math.min(MAX_COOLDOWN_MS, BASE_COOLDOWN_MS * 2 ** (failures - RELAY_FAILURE_THRESHOLD));
}

/** Record whether a relay finished a read. A success clears its failure count and cooldown. */
export function recordRelayOutcome(url: string, ok: boolean, now = Date.now()): void {
  const key = relayKey(url);
  const previous = health.get(key);
  if (ok) {
    health.set(key, { failures: 0, cooldownUntil: 0, lastOkAt: now, lastFailureAt: previous?.lastFailureAt });
    return;
  }
  const failures = (previous?.failures ?? 0) + 1;
  health.set(key, {
    failures,
    cooldownUntil: now + cooldownForFailures(failures),
    lastOkAt: previous?.lastOkAt,
    lastFailureAt: now,
  });
}

export function isRelayCoolingDown(url: string, now = Date.now()): boolean {
  const entry = health.get(relayKey(url));
  return !!entry && entry.cooldownUntil > now;
}

/** Healthy relays first, cooling-down relays last. Nothing is removed. */
export function orderRelaysByHealth(urls: string[], now = Date.now()): string[] {
  const healthy: string[] = [];
  const cooling: string[] = [];
  for (const url of urls) (isRelayCoolingDown(url, now) ? cooling : healthy).push(url);
  return [...healthy, ...cooling];
}

/** A copy of the current health table, for the settings view. */
export function relayHealthSnapshot(): ReadonlyMap<string, RelayHealthEntry> {
  return new Map(health);
}
