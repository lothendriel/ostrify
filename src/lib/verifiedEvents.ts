/**
 * Remembers which events already passed signature verification, so the same event arriving from
 * several relays or queries is checked once instead of on every arrival.
 *
 * Only a successful result is cached, keyed on the full identity of the signed event: id, pubkey,
 * and signature. Matching on id alone would let a forged event with a copied id but a different
 * signature reuse a result, so all three must match exactly. Failures are never cached, so a bad
 * event is checked again each time it arrives.
 */
import type { NostrEvent } from '@nostrify/nostrify';
import { getEventHash, verifiedSymbol, verifyEvent } from 'nostr-tools';

/** Bounded so a long session can't grow the cache without limit. */
const MAX_ENTRIES = 5000;
const verified = new Set<string>();

function keyFor(event: NostrEvent): string {
  return `${event.id}:${event.pubkey}:${event.sig}`;
}

/**
 * Whether this exact signed event has already passed verification. The id is re-derived from the
 * event's fields so a relay cannot reuse a verified event's id and signature with different content.
 */
export function isVerifiedCached(event: NostrEvent): boolean {
  try {
    return verified.has(keyFor(event)) && event.id === getEventHash(event);
  } catch {
    return false;
  }
}

/**
 * Tell nostr-tools this event is already verified. Once an event is checked in a worker, the rest
 * of the app can keep calling verifyEvent() and get an instant true instead of re-checking the
 * signature on the main thread (nostr-tools memoizes on the event object itself, and the worker
 * only ever saw a copy).
 */
export function markVerified(event: NostrEvent): void {
  try {
    (event as unknown as Record<symbol, boolean>)[verifiedSymbol] = true;
  } catch {
    // A frozen event cannot be marked; callers fall back to the cache.
  }
}

/** Record an event that passed verification (for example in a background worker). */
export function rememberVerified(event: NostrEvent): void {
  const key = keyFor(event);
  if (verified.has(key)) return;
  if (verified.size >= MAX_ENTRIES) {
    // Drop the oldest entry (Sets iterate in insertion order).
    const oldest = verified.values().next().value;
    if (oldest !== undefined) verified.delete(oldest);
  }
  verified.add(key);
}

/** Verify an event's signature, reusing a previous successful result for the identical event. */
export function verifyEventCached(event: NostrEvent): boolean {
  if (isVerifiedCached(event)) return true;
  if (!verifyEvent(event)) return false;
  rememberVerified(event);
  return true;
}
