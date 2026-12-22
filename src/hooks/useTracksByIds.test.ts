import { describe, expect, it } from 'vitest';
import { hashTrackIds } from '@/hooks/useTracksByIds';

describe('hashTrackIds', () => {
  it('is deterministic for the same list', () => {
    const ids = ['a'.repeat(64), 'wavlake:track-1', '30311:artist:live'];
    expect(hashTrackIds(ids)).toBe(hashTrackIds([...ids]));
    expect(hashTrackIds([])).toBe(hashTrackIds([]));
  });

  it('distinguishes order and duplicates', () => {
    expect(hashTrackIds(['a', 'b'])).not.toBe(hashTrackIds(['b', 'a']));
    expect(hashTrackIds(['a', 'a'])).not.toBe(hashTrackIds(['a']));
  });

  it('does not collide when id boundaries differ', () => {
    expect(hashTrackIds(['ab', 'c'])).not.toBe(hashTrackIds(['a', 'bc']));
    expect(hashTrackIds(['a:b', 'c'])).not.toBe(hashTrackIds(['a', 'b:c']));
  });
});
