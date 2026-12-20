import { describe, expect, it } from 'vitest';
import { finalizeEvent, generateSecretKey, verifiedSymbol, verifyEvent } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';

import { isVerifiedCached, markVerified, rememberVerified, verifyEventCached } from './verifiedEvents';

const sk = generateSecretKey();

function signedEvent(id: number): NostrEvent {
  return JSON.parse(JSON.stringify(finalizeEvent({ kind: 1, created_at: 1700000000 + id, tags: [], content: `cached ${id}` }, sk))) as NostrEvent;
}

describe('verified event cache', () => {
  it('remembers an event that passed verification', () => {
    const event = signedEvent(1);
    expect(isVerifiedCached(event)).toBe(false);
    expect(verifyEventCached(event)).toBe(true);
    expect(isVerifiedCached(event)).toBe(true);
  });

  it('does not remember an event that failed verification', () => {
    const event = { ...signedEvent(2), content: 'tampered' };
    expect(verifyEventCached(event)).toBe(false);
    expect(isVerifiedCached(event)).toBe(false);
  });

  it('rejects a forged event that reuses the id and signature of a verified event', () => {
    const event = signedEvent(4);
    rememberVerified(event);
    const forged = JSON.parse(JSON.stringify({ ...event, content: 'forged' })) as NostrEvent;
    expect(isVerifiedCached(forged)).toBe(false);
  });

  it('marks a verified event so nostr-tools verifyEvent accepts it without re-checking', () => {
    const event = JSON.parse(JSON.stringify(signedEvent(5))) as NostrEvent;
    expect((event as unknown as Record<symbol, boolean>)[verifiedSymbol]).toBeUndefined();
    markVerified(event);
    expect((event as unknown as Record<symbol, boolean>)[verifiedSymbol]).toBe(true);
    expect(verifyEvent(event)).toBe(true);
  });

  it('keys the cache on id, pubkey and signature', () => {
    const event = signedEvent(3);
    rememberVerified(event);
    expect(isVerifiedCached(event)).toBe(true);
    expect(isVerifiedCached({ ...event, sig: '00'.repeat(64) })).toBe(false);
    expect(isVerifiedCached({ ...event, pubkey: '00'.repeat(32) })).toBe(false);
  });
});
