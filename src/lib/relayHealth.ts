/**
 * Shared relay health for the whole app. Every feature that reads from a relay records its outcome
 * here, and every feature asks here whether a relay is cooling down.
 *
 * Cooling-down relays are never removed from a query. They are de-prioritized: queried last and not
 * waited for, so one slow or failing relay can't hold up a result.
 *
 * Health is kept in memory and saved on this device (see `outboxRelays.ts`). It is not synced.
 */
import { normalizeRelayAddress } from '@/lib/appRelays';
import { OUTBOX_MAX_AGE_MS } from '@/lib/outboxStorage';

/** Failures in a row before a relay starts cooling down. */
export const RELAY_FAILURE_THRESHOLD = 2;
const BASE_COOLDOWN_MS = 5 * 60 * 1000;
const MAX_COOLDOWN_MS = 30 * 60 * 1000;
/** Most relays kept when saving or loading health. */
const MAX_PERSISTED_RELAYS = 500;
/** Stored timestamps further in the future than this are treated as invalid. */
const CLOCK_SKEW_MS = 5 * 60 * 1000;

export interface RelayHealthEntry {
  /** Consecutive failures. Reset by any success. */
  failures: number;
  /** The relay is de-prioritized until this time (epoch ms). */
  cooldownUntil: number;
  lastOkAt?: number;
  lastFailureAt?: number;
}

const health = new Map<string, RelayHealthEntry>();
const listeners = new Set<() => void>();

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
  } else {
    const failures = (previous?.failures ?? 0) + 1;
    health.set(key, {
      failures,
      cooldownUntil: now + cooldownForFailures(failures),
      lastOkAt: previous?.lastOkAt,
      lastFailureAt: now,
    });
  }
  for (const listener of listeners) listener();
}

/** Forget a relay's failures and cooldown, so it is tried normally again. Usage is not affected. */
export function resetRelayHealth(url: string): void {
  health.delete(relayKey(url));
  for (const listener of listeners) listener();
}

/**
 * Forget failure history for several relays at once. An explicit retry should check
 * them like healthy relays instead of treating them as dormant and cutting them short.
 */
export function resetRelayHealthFor(urls: Iterable<string>): void {
  let changed = false;
  for (const url of urls) {
    if (health.delete(relayKey(url))) changed = true;
  }
  if (changed) for (const listener of listeners) listener();
}

/** Run `listener` after each recorded outcome. Returns a function that stops listening. */
export function onRelayHealthChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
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

function latestActivity(entry: RelayHealthEntry): number {
  return Math.max(entry.lastOkAt ?? 0, entry.lastFailureAt ?? 0, entry.cooldownUntil);
}

/** The most recent health entries, for saving. */
export function persistableRelayHealth(): [string, RelayHealthEntry][] {
  return [...health]
    .sort(([, a], [, b]) => latestActivity(b) - latestActivity(a))
    .slice(0, MAX_PERSISTED_RELAYS)
    .map(([key, entry]) => [key, { ...entry }]);
}

function isRelayKey(key: string): boolean {
  try {
    const url = new URL(key);
    return (url.protocol === 'wss:' || url.protocol === 'ws:') && !url.username && !url.password;
  } catch {
    return false;
  }
}

function timeOrUndefined(value: unknown, now: number): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value <= now + CLOCK_SKEW_MS ? value : undefined;
}

/**
 * Validate stored health. Anything malformed, too old, or from the future is dropped.
 * Storage is not trusted as input.
 */
export function parseRelayHealth(value: unknown, now = Date.now()): [string, RelayHealthEntry][] {
  if (!Array.isArray(value)) return [];
  const result: [string, RelayHealthEntry][] = [];
  for (const item of value.slice(0, MAX_PERSISTED_RELAYS)) {
    if (!Array.isArray(item) || item.length !== 2) continue;
    const [key, raw] = item as unknown[];
    if (typeof key !== 'string' || !isRelayKey(key) || typeof raw !== 'object' || raw === null) continue;
    const { failures, cooldownUntil, lastOkAt, lastFailureAt } = raw as Record<string, unknown>;
    const cooldown = timeOrUndefined(cooldownUntil, now);
    const ok = timeOrUndefined(lastOkAt, now);
    const failed = timeOrUndefined(lastFailureAt, now);
    if (typeof failures !== 'number' || !Number.isInteger(failures) || failures < 0 || failures > 1000 || cooldown === undefined) continue;
    if (latestActivity({ failures, cooldownUntil: cooldown, lastOkAt: ok, lastFailureAt: failed }) < now - OUTBOX_MAX_AGE_MS) continue;
    result.push([key, { failures, cooldownUntil: cooldown, lastOkAt: ok, lastFailureAt: failed }]);
  }
  return result;
}

/**
 * Load saved health. Relays already changed in this session keep their in-memory state, which is
 * newer than anything saved.
 */
export function restoreRelayHealth(entries: [string, RelayHealthEntry][]): void {
  for (const [key, entry] of entries) {
    if (!health.has(key)) health.set(key, entry);
  }
}
