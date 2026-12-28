import { useInfiniteQuery, useQueries, useQuery } from '@tanstack/react-query';
import { homeSessionQueryKey } from '@/lib/homeSession';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { nip19 } from 'nostr-tools';
import { sanitizeUrl } from '@/lib/sanitize';
import { corsProxyUrl } from '@/lib/corsProxy';
import { HttpStatusError, proxyResponseError, shouldRetryQuery } from '@/lib/httpErrors';
import { isOriginalSoundTitle, type Track } from '@/lib/music';
import { resolveLnurlPay } from '@/lib/lnurlPay';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function wavlakeTrackUrl(trackId: string): string | undefined {
  const match = /^wavlake:([0-9a-f-]+)$/i.exec(trackId);
  return match && UUID.test(match[1]) ? `https://wavlake.com/track/${match[1].toLowerCase()}` : undefined;
}

export function wavlakeTrackId(url: string): string | undefined {
  const match = /^https:\/\/wavlake\.com\/track\/([0-9a-f-]+)$/i.exec(url);
  return match && UUID.test(match[1]) ? `wavlake:${match[1].toLowerCase()}` : undefined;
}

export function wavlakeArtistUrl(artistId: string): string | undefined {
  return UUID.test(artistId) ? `https://wavlake.com/artist/${artistId.toLowerCase()}` : undefined;
}

export function wavlakeArtistId(url: string): string | undefined {
  const match = /^https:\/\/wavlake\.com\/artist\/([0-9a-f-]+)$/i.exec(url);
  return match && UUID.test(match[1]) ? match[1].toLowerCase() : undefined;
}
const API = 'https://wavlake.com/api/v1/content/';

type RecordValue = Record<string, unknown>;
function object(value: unknown): RecordValue | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : undefined;
}
function text(value: unknown): string | undefined { return typeof value === 'string' && value.trim() ? value : undefined; }
function id(value: unknown): string | undefined { const v = text(value); return v && UUID.test(v) ? v : undefined; }

const WAVLAKE_REQUEST_TIMEOUT_MS = 8000;

function waitForCatalogStart(signal: AbortSignal, delayMs: number): Promise<void> {
  if (delayMs <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchAttempt(url: string, signal: AbortSignal): Promise<Response> {
  return fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(WAVLAKE_REQUEST_TIMEOUT_MS)]),
  });
}

function responseError(response: Response): Error {
  return new HttpStatusError(`Wavlake returned ${response.status}${response.status === 429 ? ' (rate limit)' : ''}`, response.status);
}

async function fetchApi(path: string, params: Record<string, string>, signal: AbortSignal): Promise<unknown> {
  // Paths are constructed locally, never taken from catalog data.
  const url = new URL(path, API);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  let directError: unknown;
  let response: Response | undefined;
  try {
    response = await fetchAttempt(url.href, signal);
  } catch (error) {
    if (signal.aborted) throw error;
    directError = error;
  }
  // Client errors and rate limits are final; network errors, timeouts, and
  // server errors get one bounded attempt through the configured proxy.
  if (response && !response.ok && response.status < 500) throw responseError(response);
  if (response && !response.ok) directError = responseError(response);

  let usedProxy = false;
  if (!response?.ok) {
    try {
      // Some catalog endpoints do not expose CORS headers to browser clients.
      response = await fetchAttempt(corsProxyUrl(url), signal);
      usedProxy = true;
    } catch (error) {
      if (signal.aborted) throw error;
      throw directError instanceof Error ? directError : error;
    }
  }
  if (!response.ok) throw usedProxy ? proxyResponseError(response, `Wavlake returned ${response.status}`) : responseError(response);
  return response.json() as Promise<unknown>;
}

export async function fetchWavlakeTrack(trackId: string, signal: AbortSignal): Promise<Track | null> {
  if (!UUID.test(trackId)) return null;
  const response = await fetchApi(`track/${trackId}`, {}, signal);
  // The single-track endpoint can return an array, even for one ID.
  const candidates = Array.isArray(response) ? response : [response];
  for (const candidate of candidates) {
    const track = parseTrack(candidate);
    if (track && track.id.toLowerCase() === `wavlake:${trackId.toLowerCase()}`) return track;
  }
  return null;
}

function parseTrack(value: unknown): Track | null {
  const item = object(value);
  if (!item) return null;
  const trackId = id(item.id);
  const url = sanitizeUrl(text(item.mediaUrl));
  const title = text(item.title);
  if (!trackId || !url || !title || isOriginalSoundTitle(title)) return null;
  let pubkey = '';
  const artistNpub = text(item.artistNpub);
  if (artistNpub) {
    try { const decoded = nip19.decode(artistNpub); if (decoded.type === 'npub') pubkey = decoded.data; } catch { /* not an npub */ }
  }
  const date = text(item.releaseDate);
  const timestamp = date ? Date.parse(date) : NaN;
  return {
    id: `wavlake:${trackId}`, source: 'wavlake', artistId: id(item.artistId), albumId: id(item.albumId),
    url, title, artist: text(item.artist), album: text(item.albumTitle),
    image: sanitizeUrl(text(item.albumArtUrl)), artistImage: sanitizeUrl(text(item.artistArtUrl)), pubkey,
    duration: typeof item.duration === 'number' && Number.isFinite(item.duration) ? item.duration : undefined,
    kind: 'music', topics: text(item.genre) ? [String(item.genre).toLowerCase()] : [],
    createdAt: Number.isFinite(timestamp) ? Math.floor(timestamp / 1000) : 0,
  };
}

export interface CatalogItem { id: string; type: 'artist' | 'album' | 'track'; title: string; artist?: string; image?: string; track?: Track }
export interface WavlakeRelease { id: string; type: 'artist' | 'album'; title: string; artist?: string; image?: string }

/** Browse artists or albums discovered through Wavlake's cursor-paginated track catalog. */
export function useWavlakeCatalogReleases(type: 'artist' | 'album') {
  return useInfiniteQuery({
    queryKey: ['wavlake', 'browse-releases', type],
    initialPageParam: '',
    queryFn: async ({ pageParam, signal }) => {
      const params: Record<string, string> = { limit: '50' };
      if (pageParam) params.cursor = pageParam;
      const data = object(await fetchApi('tracks', params, signal));
      if (!data || !Array.isArray(data.tracks)) throw new Error('Invalid Wavlake catalog response');
      const releases = data.tracks.flatMap((value): WavlakeRelease[] => {
        const item = object(value);
        if (!item) return [];
        const releaseId = id(type === 'artist' ? item.artistId : item.albumId);
        const title = text(type === 'artist' ? item.artist : item.albumTitle);
        if (!releaseId || !title) return [];
        const image = sanitizeUrl(text(type === 'artist' ? item.artistArtUrl : item.albumArtUrl));
        return [{ id: releaseId, type, title, artist: type === 'album' ? text(item.artist) : undefined, image }];
      });
      return { releases, next: text(data.nextCursor) };
    },
    getNextPageParam: page => page.next,
    staleTime: 5 * 60 * 1000,
    retry: shouldRetryQuery,
  });
}

/** Wavlake's track rankings, ordered by sats earned during the last 30 days. */
export function useWavlakeRankedReleases() {
  return useQuery({
    queryKey: ['wavlake', 'rankings', 'sats', 30],
    queryFn: async ({ signal }) => {
      const response = await fetchApi('rankings', { sort: 'sats', days: '30', limit: '100' }, signal);
      if (!Array.isArray(response)) throw new Error('Invalid Wavlake rankings response');
      const artists: CatalogItem[] = [];
      const albums: CatalogItem[] = [];
      const seenArtists = new Set<string>();
      const seenAlbums = new Set<string>();
      for (const entry of response) {
        const item = object(entry);
        if (!item) continue;
        const artistId = id(item.artistId);
        const albumId = id(item.albumId);
        const artist = text(item.artist);
        const album = text(item.albumTitle);
        if (artistId && artist && !seenArtists.has(artistId)) {
          seenArtists.add(artistId);
          artists.push({ id: artistId, type: 'artist', title: artist, image: sanitizeUrl(text(item.artistArtUrl)) });
        }
        if (albumId && album && !seenAlbums.has(albumId)) {
          seenAlbums.add(albumId);
          albums.push({ id: albumId, type: 'album', title: album, artist, image: sanitizeUrl(text(item.albumArtUrl)) });
        }
      }
      return { artists, albums };
    },
    staleTime: 5 * 60 * 1000,
    retry: shouldRetryQuery,
  });
}
function parseItem(value: unknown): CatalogItem | null {
  const item = object(value); if (!item) return null;
  const itemId = id(item.id); const title = text(item.title) || text(item.name);
  const type = item.type;
  if (!itemId || !title || (type !== 'track' && type !== 'album' && type !== 'artist')) return null;
  return { id: itemId, type, title, artist: text(item.artist), image: sanitizeUrl(text(item.albumArtUrl) || text(item.artistArtUrl)), track: type === 'track' ? parseTrack(item) ?? undefined : undefined };
}

export function useWavlakeCatalog(artistId?: string, enabled = true, sessionScope?: string) {
  const { user } = useCurrentUser();
  const scopedSession = sessionScope ? `${sessionScope}:${user?.pubkey ?? 'public'}` : undefined;
  return useInfiniteQuery({
    queryKey: homeSessionQueryKey(scopedSession, ['wavlake', 'catalog', artistId ?? '']),
    initialPageParam: '',
    queryFn: async ({ pageParam, signal }) => {
      const params: Record<string, string> = { limit: '50' };
      if (pageParam) params.cursor = pageParam;
      if (artistId) params.artistId = artistId;
      const data = object(await fetchApi('tracks', params, signal));
      if (!data || !Array.isArray(data.tracks)) throw new Error('Invalid Wavlake catalog response');
      return { tracks: data.tracks.map(parseTrack).filter((t): t is Track => !!t), next: text(data.nextCursor), total: typeof data.total === 'number' ? data.total : undefined };
    },
    getNextPageParam: (page) => page.next,
    enabled: enabled && (!artistId || UUID.test(artistId)),
    retry: shouldRetryQuery,
    staleTime: sessionScope ? Infinity : 5 * 60 * 1000,
    refetchOnMount: sessionScope ? false : true,
    refetchOnWindowFocus: sessionScope ? false : undefined,
  });
}

export function useWavlakeGenreCatalog(genres: string[], enabled = true, enabledGenres?: string[], sessionScope?: string, staggerRequests = false) {
  const { user } = useCurrentUser();
  const scopedSession = sessionScope ? `${sessionScope}:${user?.pubkey ?? 'public'}` : undefined;
  const enabledSet = enabledGenres ? new Set(enabledGenres) : undefined;
  return useQueries({
    queries: genres.map((genre, index) => ({
      queryKey: homeSessionQueryKey(scopedSession, ['wavlake', 'genre-catalog', genre]),
      queryFn: async ({ signal }) => {
        if (staggerRequests) await waitForCatalogStart(signal, Math.min(index * 120, 900));
        const data = object(await fetchApi('tracks', { limit: '50', genre }, signal));
        if (!data || !Array.isArray(data.tracks)) throw new Error('Invalid Wavlake catalog response');
        return data.tracks.map(parseTrack).filter((track): track is Track => !!track);
      },
      staleTime: sessionScope ? Infinity : 5 * 60 * 1000,
      refetchOnMount: sessionScope ? false : true,
      refetchOnWindowFocus: sessionScope ? false : undefined,
      retry: shouldRetryQuery,
      enabled: enabled && (!enabledSet || enabledSet.has(genre)),
    })),
  });
}

export function useWavlakeSearch(term: string) {
  return useQuery({
    queryKey: ['wavlake', 'search', term],
    queryFn: async ({ signal }) => {
      const data = await fetchApi('search', { term }, signal);
      if (!Array.isArray(data)) throw new Error('Invalid Wavlake search response');
      return data.map(parseItem).filter((item): item is CatalogItem => !!item);
    },
    enabled: term.trim().length >= 2,
    retry: shouldRetryQuery,
    staleTime: 60000,
  });
}

/**
 * Wavlake's own Lightning address for an artist (`<slug>@wavlake.com`), where the
 * slug is the last segment of the artist's public Wavlake URL. Resolves to
 * undefined when the artist has no Wavlake wallet or the lookup fails.
 */
/** A Wavlake artist's payment details: their slug wallet (when it resolves) and their declared Nostr key. */
export interface WavlakeArtistPayment {
  lightningAddress?: string;
  nostrPubkey?: string;
}

export function useWavlakeLightningAddress(artistId: string | undefined, enabled = true) {
  return useQuery<WavlakeArtistPayment>({
    queryKey: ['wavlake', 'lightning-address', artistId ?? ''],
    queryFn: async ({ signal }) => {
      if (!artistId || !UUID.test(artistId)) return {};
      const data = object(await fetchApi(`artist/${artistId}`, {}, signal));
      const nostrPubkey = decodeNpub(text(data?.artistNpub));
      const slug = text(data?.url)?.match(/^https:\/\/wavlake\.com\/([A-Za-z0-9_-]{1,64})\/?$/)?.[1];
      if (!slug) return { nostrPubkey };
      const address = `${slug}@wavlake.com`;
      // Only offer the address when Wavlake's Lightning service actually has a wallet for it.
      try {
        await resolveLnurlPay({ lud16: address }, AbortSignal.any([signal, AbortSignal.timeout(8000)]));
        return { lightningAddress: address, nostrPubkey };
      } catch {
        if (signal.aborted) throw signal.reason;
        return { nostrPubkey };
      }
    },
    enabled: enabled && !!artistId && UUID.test(artistId),
    staleTime: 60 * 60 * 1000,
    retry: false,
  });
}

function decodeNpub(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const decoded = nip19.decode(value);
    return decoded.type === 'npub' ? decoded.data : undefined;
  } catch {
    return undefined;
  }
}

export function useWavlakeRelease(type: 'artist' | 'album', itemId: string | undefined) {
  return useQuery({
    queryKey: ['wavlake', type, itemId],
    queryFn: async ({ signal }) => {
      if (!itemId || !UUID.test(itemId)) throw new Error('Invalid catalog identifier');
      const data = object(await fetchApi(`${type}/${itemId}`, {}, signal));
      if (!data) throw new Error('Invalid catalog response');
      const albums = Array.isArray(data.albums) ? data.albums.map((v): CatalogItem | null => {
        const a = object(v); if (!a) return null;
        return parseItem({ ...a, type: 'album' });
      }).filter((v): v is CatalogItem => !!v) : [];
      const artistNpub = text(data.artistNpub);
      let artistPubkey: string | undefined;
      if (artistNpub) {
        try { const decoded = nip19.decode(artistNpub); if (decoded.type === 'npub') artistPubkey = decoded.data; } catch { /* not an npub */ }
      }
      return { title: text(data.title) || text(data.name) || 'Untitled', artist: text(data.artist), image: sanitizeUrl(text(data.albumArtUrl) || text(data.artistArtUrl)), albums, tracks: Array.isArray(data.tracks) ? data.tracks.map(parseTrack).filter((v): v is Track => !!v) : [], artistPubkey };
    },
    enabled: !!itemId && UUID.test(itemId), retry: shouldRetryQuery,
  });
}
