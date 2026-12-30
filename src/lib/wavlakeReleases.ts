import { corsProxyUrl } from '@/lib/corsProxy';
import { proxyResponseError } from '@/lib/httpErrors';
import type { ReleaseSummary } from '@/lib/notifications';

// Same artist id shape and endpoint as hooks/useWavlake.ts.
const WAVLAKE_ARTIST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const API = 'https://wavlake.com/api/v1/content/';
const REQUEST_TIMEOUT_MS = 7000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/**
 * Newest dated track by one Wavlake artist from a `tracks?artistId=` response.
 * Returns undefined when the artist has no dated tracks or the response is malformed.
 * The track's UUID becomes the item id the audio page looks up, when the response carries a valid one.
 */
export function parseWavlakeArtistTracks(data: unknown, artistId: string): ReleaseSummary | undefined {
  if (!isRecord(data) || !Array.isArray(data.tracks)) return undefined;
  const wanted = artistId.toLowerCase();
  let newest: { at: number; artist: string; title: string; id?: string } | undefined;
  for (const raw of data.tracks) {
    if (!isRecord(raw)) continue;
    if (text(raw.artistId)?.toLowerCase() !== wanted) continue;
    const releaseDate = text(raw.releaseDate);
    const ms = releaseDate ? Date.parse(releaseDate) : NaN;
    if (!Number.isFinite(ms) || ms <= 0) continue;
    const at = Math.floor(ms / 1000);
    if (newest && at <= newest.at) continue;
    const trackId = text(raw.id);
    newest = {
      at,
      artist: text(raw.artist) ?? '',
      title: text(raw.title) ?? '',
      ...(trackId && WAVLAKE_ARTIST_ID.test(trackId) ? { id: `wavlake:${trackId.toLowerCase()}` } : {}),
    };
  }
  if (!newest) return undefined;
  return {
    source: 'wavlake',
    artistId: wanted,
    artist: newest.artist || 'Wavlake artist',
    newestItemAt: newest.at,
    ...(newest.title ? { itemTitle: newest.title.slice(0, 200) } : {}),
    ...(newest.id ? { itemId: newest.id } : {}),
  };
}

/**
 * One request per followed Wavlake artist, polled every 10 minutes by the notification bell.
 * Mirrors the direct-then-proxy fetch in hooks/useWavlake.ts: client errors are final,
 * network/server errors get one attempt through Ostrify's Worker proxy.
 */
export async function fetchWavlakeArtistRelease(artistId: string, signal: AbortSignal): Promise<ReleaseSummary> {
  if (!WAVLAKE_ARTIST_ID.test(artistId)) throw new Error('Invalid Wavlake artist id');
  const url = new URL('tracks', API);
  url.searchParams.set('artistId', artistId);
  url.searchParams.set('limit', '50');
  const attempt = (target: string | URL) => fetch(target, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
  });
  const unavailable = () => new Error('Wavlake artist unavailable');
  let response: Response | undefined;
  let directError: unknown;
  try {
    response = await attempt(url);
  } catch (error) {
    if (signal.aborted) throw error;
    directError = error;
  }
  if (response && !response.ok && response.status < 500) throw unavailable();
  let usedProxy = false;
  if (!response?.ok) {
    try {
      usedProxy = true;
      response = await attempt(corsProxyUrl(url));
    } catch (error) {
      if (signal.aborted) throw error;
      throw directError ?? unavailable();
    }
  }
  if (!response.ok) throw usedProxy ? proxyResponseError(response, 'Wavlake artist unavailable') : unavailable();
  const summary = parseWavlakeArtistTracks(await response.json(), artistId);
  if (!summary) throw new Error('Invalid Wavlake artist response');
  return summary;
}
