import { describe, it, expect, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import type { NostrEvent } from '@nostrify/nostrify';
import type { Track } from '@/lib/music';
import { TestApp } from '@/test/TestApp';

const EVENT_ID = '47d6876ee7ee10b0ab0c228488847549c1e3f89f206f0cd56bd68b6f44f1ca4c';

const testEvent = {
  id: EVENT_ID,
  kind: 36787,
  pubkey: '677a3b4a2ca9a85562a033ac800310789cfed4856739ef187eb919fb34394489',
  created_at: 1796475075,
  content: '',
  sig: '0'.repeat(128),
  tags: [
    ['d', 'lyrics-test-1'],
    ['title', 'Synced Lyrics Test'],
    ['lyrics', '[00:00.00] First line sung\n[00:05.00] Second line sung\n[00:10.00] Third line sung'],
  ],
} as NostrEvent;

const query = vi.fn(async () => [testEvent]);
vi.mock('@nostrify/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nostrify/react')>();
  return { ...actual, useNostr: () => ({ nostr: { query } }) };
});

import { useLyrics } from '@/hooks/useLyrics';

// The shape a shared link produces: URL metadata only, no event or lyrics tag.
const sharedLinkTrack: Track = {
  id: EVENT_ID,
  url: 'https://d12wklypp119aj.cloudfront.net/track/10b4cca0-fced-482d-99d2-7bbbeb10c015.mp3',
  title: 'Synced Lyrics Test',
  artist: 'Lyrics Test Artist',
  pubkey: '',
  kind: 'music',
  topics: [],
  createdAt: 0,
} as Track;

describe('useLyrics on a shared link', () => {
  it('reads the lyrics tag from the Nostr event and parses it', async () => {
    query.mockClear();
    const { result } = renderHook(() => useLyrics(sharedLinkTrack), { wrapper: TestApp });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(query).toHaveBeenCalledWith(
      [expect.objectContaining({ ids: [EVENT_ID] })],
      expect.anything(),
    );
    expect(result.current.data?.synced).toBe(true);
    expect(result.current.data?.lines).toHaveLength(3);
  });
});
