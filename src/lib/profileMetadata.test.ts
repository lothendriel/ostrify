import type { NostrEvent } from '@nostrify/nostrify';
import { describe, expect, it } from 'vitest';
import { profileSnapshotFromLookup } from '@/lib/profileMetadata';

const PUBKEY = 'a'.repeat(64);

function kind0(content: string): NostrEvent {
  return {
    id: 'b'.repeat(64),
    pubkey: PUBKEY,
    kind: 0,
    created_at: 100,
    content,
    tags: [],
    sig: '0'.repeat(128),
  };
}

describe('profileSnapshotFromLookup', () => {
  it('fails closed when an incomplete lookup found no profile', () => {
    expect(() => profileSnapshotFromLookup(PUBKEY, undefined, { failed: true }))
      .toThrow(/Could not verify your current profile/);
    expect(() => profileSnapshotFromLookup(PUBKEY, undefined, { complete: false }))
      .toThrow(/Could not verify your current profile/);
  });

  it('accepts the profile an incomplete lookup did find', () => {
    const event = kind0(JSON.stringify({ name: 'alice' }));
    expect(profileSnapshotFromLookup(PUBKEY, event, { failed: true, complete: false })).toEqual({
      pubkey: PUBKEY,
      event,
      record: { name: 'alice' },
    });
  });

  it('returns an empty record only after a complete lookup confirms no event', () => {
    expect(profileSnapshotFromLookup(PUBKEY, undefined, { complete: true })).toEqual({
      pubkey: PUBKEY,
      record: {},
    });
  });

  it('returns the event and parsed record for a valid profile', () => {
    const event = kind0(JSON.stringify({ name: 'alice', display_name: 'Alice', custom: { tier: 2 } }));
    expect(profileSnapshotFromLookup(PUBKEY, event, { complete: true })).toEqual({
      pubkey: PUBKEY,
      event,
      record: { name: 'alice', display_name: 'Alice', custom: { tier: 2 } },
    });
  });

  it('refuses to overwrite a profile whose content is not valid JSON', () => {
    expect(() => profileSnapshotFromLookup(PUBKEY, kind0('not json'), { complete: true }))
      .toThrow(/could not be read/);
    expect(() => profileSnapshotFromLookup(PUBKEY, kind0('[1,2,3]'), { complete: true }))
      .toThrow(/could not be read/);
  });
});
