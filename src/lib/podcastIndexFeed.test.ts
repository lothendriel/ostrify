import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchPodcastIndexFeedSummary, parseNewestPodcastIndexEpisode } from '@/lib/podcastIndexFeed';

afterEach(() => vi.unstubAllGlobals());

const episodes = {
  items: [
    { id: 16795088, title: 'Gotham', datePublished: 1546399813, feedId: 75075 },
    { id: 16795087, title: 'Older episode', datePublished: 1543800000, feedId: 75075 },
    // Newer than both, but without a title it is not a usable release.
    { id: 16795086, datePublished: 1546399900 },
  ],
};

describe('parseNewestPodcastIndexEpisode', () => {
  it('picks the most recently published dated episode, whatever the order', () => {
    expect(parseNewestPodcastIndexEpisode(episodes, 1_800_000_000)).toEqual({
      itemId: 'podcast-index:episode:id:16795088',
      itemTitle: 'Gotham',
      datePublished: 1546399813,
    });
  });

  it('ignores episodes without an id, title or date, and ones dated in the far future', () => {
    expect(parseNewestPodcastIndexEpisode({
      items: [
        { id: 1, title: 'Future', datePublished: 1_800_000_000 + 2 * 86400 },
        { id: 2, title: 'No date' },
        { id: 3, datePublished: 1700000000 },
        { title: 'No id', datePublished: 1700000000 },
        { id: 0, title: 'Zero id', datePublished: 1700000000 },
        // An episode dated within a day ahead (a scheduler's clock) still counts.
        { id: 4, title: 'Soon', datePublished: 1_800_000_000 + 3600 },
      ],
    }, 1_800_000_000)).toEqual({ itemId: 'podcast-index:episode:id:4', itemTitle: 'Soon', datePublished: 1_800_003_600 });
    expect(parseNewestPodcastIndexEpisode({ items: [{ id: 1, title: 'Future', datePublished: 1_900_000_000 }] }, 1_800_000_000)).toBeUndefined();
  });

  it('returns undefined for malformed responses', () => {
    expect(parseNewestPodcastIndexEpisode(null)).toBeUndefined();
    expect(parseNewestPodcastIndexEpisode({})).toBeUndefined();
    expect(parseNewestPodcastIndexEpisode({ items: 'nope' })).toBeUndefined();
    expect(parseNewestPodcastIndexEpisode({ items: [{ nope: true }] })).toBeUndefined();
  });
});

describe('fetchPodcastIndexFeedSummary', () => {
  const feedResponse = () => new Response(JSON.stringify({ feed: { id: 42, title: ' Night Tapes ', lastUpdateTime: 1797151212 } }), { status: 200 });
  const episodesResponse = () => new Response(JSON.stringify(episodes), { status: 200 });

  it('reads the title from the feed record and the newest episode from the episode list', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/podcasts/byfeedid?')) return feedResponse();
      if (url.includes('/episodes/byfeedid?')) return episodesResponse();
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchPodcastIndexFeedSummary('42', new AbortController().signal)).resolves.toEqual({
      feedId: '42',
      title: 'Night Tapes',
      newestItemAt: 1546399813,
      itemId: 'podcast-index:episode:id:16795088',
      itemTitle: 'Gotham',
    });
    const urls = fetchMock.mock.calls.map(call => new URL(String(call[0])));
    expect(urls.map(url => url.pathname)).toEqual(['/api/podcast-index/podcasts/byfeedid', '/api/podcast-index/episodes/byfeedid']);
    expect(urls.every(url => url.searchParams.get('id') === '42')).toBe(true);
  });

  it('still trusts the feed record date of an older API when the episode list is unavailable', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      if (String(input).includes('/podcasts/byfeedid?')) {
        return new Response(JSON.stringify({ feed: { title: 'Night Tapes', newestItemPubdate: 1700000000 } }), { status: 200 });
      }
      return new Response('busy', { status: 429 });
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchPodcastIndexFeedSummary('42', new AbortController().signal)).resolves.toEqual({ feedId: '42', title: 'Night Tapes', newestItemAt: 1700000000 });
  });

  it('reports a feed without a dated episode when the episode list fails and the record has no date', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      if (String(input).includes('/podcasts/byfeedid?')) return feedResponse();
      throw new TypeError('network error');
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchPodcastIndexFeedSummary('42', new AbortController().signal)).resolves.toEqual({ feedId: '42', title: 'Night Tapes' });
  });

  it('stops when the caller aborts during the episode request', async () => {
    const controller = new AbortController();
    const reason = new DOMException('Aborted', 'AbortError');
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      if (String(input).includes('/episodes/byfeedid?')) {
        controller.abort(reason);
        throw reason;
      }
      return feedResponse();
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchPodcastIndexFeedSummary('42', controller.signal)).rejects.toBe(reason);
  });

  it('rejects invalid ids without a request, and bad feed responses', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchPodcastIndexFeedSummary('../etc', new AbortController().signal)).rejects.toThrow('Invalid Podcast Index feed id');
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockImplementation(async (input: string | URL | Request) => {
      if (String(input).includes('/episodes/byfeedid?')) return episodesResponse();
      return new Response(JSON.stringify({ feed: {} }), { status: 200 });
    });
    await expect(fetchPodcastIndexFeedSummary('42', new AbortController().signal)).rejects.toThrow('Invalid Podcast Index feed response');
    fetchMock.mockImplementation(async () => new Response('busy', { status: 503 }));
    await expect(fetchPodcastIndexFeedSummary('42', new AbortController().signal)).rejects.toThrow('Podcast Index feed unavailable');
  });
});
