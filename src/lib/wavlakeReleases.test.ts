import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchWavlakeArtistRelease, parseWavlakeArtistTracks } from '@/lib/wavlakeReleases';

const artistId = 'fa8936c7-2f33-4264-b1fc-e6286b0eb577';
const otherArtist = '07822f2e-bfb4-40a4-9ca5-d0afd74c3caf';

afterEach(() => vi.unstubAllGlobals());

describe('parseWavlakeArtistTracks', () => {
  const newestTrackId = '5929f74d-e130-47c8-86f8-c791667f5fee';
  const olderTrackId = '871f4b3d-ca18-4d85-9200-2ab6189fe6d1';

  it('picks the newest track of that artist, with the id the audio page looks up', () => {
    const summary = parseWavlakeArtistTracks({
      tracks: [
        { id: olderTrackId, title: 'Older', artist: 'Lake Artist', artistId: artistId.toUpperCase(), releaseDate: '2026-01-02T03:04:05.000Z' },
        { id: newestTrackId.toUpperCase(), title: 'Newest', artist: 'Lake Artist', artistId, releaseDate: '2026-11-13T02:57:10.513Z' },
        { id: '5929f74d-e130-47c8-86f8-c791667f5fee', title: 'Someone Else', artist: 'Other', artistId: otherArtist, releaseDate: '2026-12-01T00:00:00.000Z' },
        { id: 't4', title: 'Bad date', artist: 'Lake Artist', artistId, releaseDate: 'not a date' },
      ],
    }, artistId);
    expect(summary).toEqual({
      source: 'wavlake',
      artistId,
      artist: 'Lake Artist',
      newestItemAt: Math.floor(Date.parse('2026-11-13T02:57:10.513Z') / 1000),
      itemTitle: 'Newest',
      itemId: `wavlake:${newestTrackId}`,
    });
  });

  it('leaves the item id out when the track has no valid UUID id', () => {
    const summary = parseWavlakeArtistTracks({ tracks: [{ id: 'track-1', title: 'Newest', artistId, releaseDate: '2026-11-13T02:57:10.513Z' }] }, artistId);
    expect(summary?.itemTitle).toBe('Newest');
    expect(summary?.itemId).toBeUndefined();
  });

  it('returns undefined when the artist has no dated tracks or the response is malformed', () => {
    expect(parseWavlakeArtistTracks({ tracks: [] }, artistId)).toBeUndefined();
    expect(parseWavlakeArtistTracks({ tracks: [{ title: 'No date', artistId }] }, artistId)).toBeUndefined();
    expect(parseWavlakeArtistTracks({ tracks: [{ title: 'Other', artistId: otherArtist, releaseDate: '2026-11-13T02:57:10.513Z' }] }, artistId)).toBeUndefined();
    expect(parseWavlakeArtistTracks(null, artistId)).toBeUndefined();
    expect(parseWavlakeArtistTracks({ tracks: 'nope' }, artistId)).toBeUndefined();
  });
});

describe('fetchWavlakeArtistRelease', () => {
  it('reads the artist tracks from one request', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      tracks: [{ id: '5929f74d-e130-47c8-86f8-c791667f5fee', title: 'Newest', artist: 'Lake Artist', artistId, releaseDate: '2026-11-13T02:57:10.513Z' }],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const summary = await fetchWavlakeArtistRelease(artistId, new AbortController().signal);
    expect(summary?.itemTitle).toBe('Newest');
    expect(summary?.itemId).toBe('wavlake:5929f74d-e130-47c8-86f8-c791667f5fee');
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.origin + url.pathname).toBe('https://wavlake.com/api/v1/content/tracks');
    expect(url.searchParams.get('artistId')).toBe(artistId);
    expect(url.searchParams.get('limit')).toBe('50');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid ids without a request', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchWavlakeArtistRelease('../etc', new AbortController().signal)).rejects.toThrow('Invalid Wavlake artist id');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('throws on a client error and on an empty artist', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('missing', { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchWavlakeArtistRelease(artistId, new AbortController().signal)).rejects.toThrow('Wavlake artist unavailable');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ tracks: [] }), { status: 200 }));
    await expect(fetchWavlakeArtistRelease(artistId, new AbortController().signal)).rejects.toThrow('Invalid Wavlake artist response');
  });
});
