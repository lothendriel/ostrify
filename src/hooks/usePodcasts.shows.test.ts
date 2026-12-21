import { describe, expect, it } from 'vitest';
import { isPodcastIndexMusicShow, parsePodcastIndexShow, splitPodcastIndexShows, type PodcastShow } from './usePodcasts';

const feed = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 424242,
  title: 'A feed',
  author: 'An artist',
  artwork: 'https://example.com/art.jpg',
  url: 'https://example.com/feed.xml',
  medium: 'podcast',
  ...overrides,
});

describe('Podcast Index feed medium', () => {
  it('marks a music feed as music and not a podcast show', () => {
    const show = parsePodcastIndexShow(feed({ medium: 'music', title: 'An album' }));
    expect(show?.medium).toBe('music');
    expect(show?.title).toBe('An album');
    expect(show && isPodcastIndexMusicShow(show)).toBe(true);
  });

  it('keeps podcast feeds as podcast shows', () => {
    const show = parsePodcastIndexShow(feed({ medium: 'podcast' }));
    expect(show?.medium).toBe('podcast');
    expect(show && isPodcastIndexMusicShow(show)).toBe(false);
  });

  it('normalizes medium case and whitespace', () => {
    const show = parsePodcastIndexShow(feed({ medium: '  Music ' }));
    expect(show?.medium).toBe('music');
    expect(show && isPodcastIndexMusicShow(show)).toBe(true);
  });

  it('keeps audiobook and video media, which are not music', () => {
    for (const medium of ['audiobook', 'video']) {
      const show = parsePodcastIndexShow(feed({ medium }));
      expect(show?.medium).toBe(medium);
      expect(show && isPodcastIndexMusicShow(show)).toBe(false);
    }
  });

  it('treats a missing or unknown medium as an ordinary podcast show', () => {
    for (const medium of [undefined, '', 'something-new']) {
      const show = parsePodcastIndexShow(feed({ medium }));
      expect(show?.medium).toBeUndefined();
      expect(show && isPodcastIndexMusicShow(show)).toBe(false);
    }
  });

  it('returns null for feeds without a usable id or title', () => {
    expect(parsePodcastIndexShow(null)).toBeNull();
    expect(parsePodcastIndexShow('nope')).toBeNull();
    expect(parsePodcastIndexShow(feed({ id: 'not-a-number' }))).toBeNull();
    expect(parsePodcastIndexShow(feed({ id: 1.5 }))).toBeNull();
    expect(parsePodcastIndexShow(feed({ title: '   ' }))).toBeNull();
  });

  it('only treats Podcast Index music feeds as music', () => {
    const nostr: PodcastShow = { id: 'nostr:abc', title: 'Nostr show', source: 'nostr', medium: 'music' };
    expect(isPodcastIndexMusicShow(nostr)).toBe(false);
  });

  it('splits music feeds away from podcast shows while keeping order', () => {
    const shows = [
      parsePodcastIndexShow(feed({ id: 1, title: 'Show one', medium: 'podcast' }))!,
      parsePodcastIndexShow(feed({ id: 2, title: 'Album one', medium: 'music' }))!,
      parsePodcastIndexShow(feed({ id: 3, title: 'Show two', medium: 'podcast' }))!,
      parsePodcastIndexShow(feed({ id: 4, title: 'Album two', medium: 'music' }))!,
    ];
    const { shows: podcasts, music } = splitPodcastIndexShows(shows);
    expect(podcasts.map(show => show.title)).toEqual(['Show one', 'Show two']);
    expect(music.map(show => show.title)).toEqual(['Album one', 'Album two']);
    expect(music.map(show => show.feedId)).toEqual([2, 4]);
  });
});
