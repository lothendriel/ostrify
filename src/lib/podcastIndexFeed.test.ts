import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchPodcastIndexFeedSummary } from '@/lib/podcastIndexFeed';

afterEach(() => vi.unstubAllGlobals());

describe('fetchPodcastIndexFeedSummary', () => {
  it('reads title and newest publish time from the feed response', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ feed: { title: ' Night Tapes ', newestItemPubdate: 1700000000 } }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchPodcastIndexFeedSummary('42', new AbortController().signal)).resolves.toEqual({ feedId: '42', title: 'Night Tapes', newestItemAt: 1700000000 });
    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/podcast-index/podcasts/byfeedid?id=42');
  });

  it('rejects invalid ids without a request, and bad responses', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchPodcastIndexFeedSummary('../etc', new AbortController().signal)).rejects.toThrow('Invalid Podcast Index feed id');
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ feed: {} }), { status: 200 }));
    await expect(fetchPodcastIndexFeedSummary('42', new AbortController().signal)).rejects.toThrow('Invalid Podcast Index feed response');
  });
});
