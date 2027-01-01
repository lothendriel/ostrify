import { nip19 } from "nostr-tools";
import { audioDetailPath, encodeAudioDetailFallback } from "@/lib/audioDetail";
import { AUDIO_EXT_RE, cleanPodcastGuid, isLocalTrack, sanitizeAudioFallbacks, type Track } from "@/lib/music";
import { sanitizeUrl } from "@/lib/sanitize";

/** Canonical production origin for every embed URL and iframe snippet. */
export const EMBED_APP_ORIGIN = "https://ostrify.studio314.us";

/**
 * Local dev and preview keep generated embed URLs on the running origin so the
 * copied iframe snippet and preview link can be tested against the local server.
 * Every deployed origin continues to use the canonical production domain.
 */
export function embedAppOrigin(): string {
  if (typeof window !== "undefined") {
    const { hostname, origin } = window.location;
    if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]") {
      return origin;
    }
  }
  return EMBED_APP_ORIGIN;
}

/** Matches the compact track player; the iframe snippet defaults to this height. */
export const EMBED_TRACK_HEIGHT = 160;

/** Matches the playlist and album players; the iframe snippet defaults to this height. */
export const EMBED_COLLECTION_HEIGHT = 480;

/** Encode an escape-safe HTML attribute value for the copyable iframe snippet. */
function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Self-contained embed URL for a single track. The packed metadata fallback covers every
 * source (Nostr, Wavlake, podcasts, radio, audiobooks) without needing a relay lookup.
 * A `track` id is kept alongside it so the embed can still resolve the item when the
 * fallback payload is not available.
 */
export function embedTrackUrl(track: Track): string | undefined {
  // Local files live only in the listener's browser, so they cannot be embedded on another site.
  if (isLocalTrack(track)) return undefined;
  const url = new URL("/embed/track", embedAppOrigin());
  const fallback = encodeAudioDetailFallback(track);
  if (fallback) {
    url.searchParams.set("fallback", fallback);
    url.searchParams.set("track", track.id.slice(0, 2048));
    return url.toString();
  }
  const detail = new URL(audioDetailPath(track), embedAppOrigin());
  url.search = detail.search;
  const directUrl = sanitizeUrl(track.url);
  if (!directUrl || directUrl.length > 2048) return undefined;
  return url.toString();
}

/** Public playlist embed URL (`d` is the playlist's addressable identifier). */
export function embedPlaylistUrl(pubkey: string, id: string): string | undefined {
  try {
    const identifier = nip19.npubEncode(pubkey);
    const url = new URL(`/embed/playlist/${identifier}`, embedAppOrigin());
    url.searchParams.set("d", id);
    return url.toString();
  } catch {
    return undefined;
  }
}

/** Album embed URL. Mirrors the `/artist/:npub/album` page parameters. */
export function embedAlbumPath(identifier: string, title: string, albumId?: string): string {
  const params = new URLSearchParams({ title });
  if (albumId) params.set("albumId", albumId);
  return `/embed/album/${encodeURIComponent(identifier)}?${params.toString()}`;
}

/** Public album page path for the `/artist/:npub/album` route. */
export function albumPagePath(identifier: string, title: string, albumId?: string): string {
  const params = new URLSearchParams({ title });
  if (albumId) params.set("albumId", albumId);
  return `/artist/${encodeURIComponent(identifier)}/album?${params.toString()}`;
}

export function embedAlbumUrl(identifier: string, title: string, albumId?: string): string {
  return new URL(embedAlbumPath(identifier, title, albumId), embedAppOrigin()).toString();
}

/** The copyable `<iframe>` snippet shown in the embed dialog. */
export function embedIframeSnippet({ src, title, height }: { src: string; title: string; height: number }): string {
  const safeSrc = escapeHtmlAttribute(src);
  const safeTitle = escapeHtmlAttribute(`${title} — Ostrify`);
  return `<iframe src="${safeSrc}" width="100%" height="${height}" style="max-width:640px;border:0;border-radius:12px" title="${safeTitle}" loading="lazy" allow="autoplay; encrypted-media; fullscreen" referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
}

function titleFromAudioUrl(url: string): string | undefined {
  try {
    const name = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '');
    const base = name.replace(/\.[a-z0-9]{1,8}$/i, '').replace(/[-_+]+/g, ' ').trim();
    return base && base.length <= 500 ? base : undefined;
  } catch {
    return undefined;
  }
}

/** Parse the same metadata query parameters produced by `audioDetailPath`. */
export function trackFromEmbedParams(searchParams: URLSearchParams): Track | undefined {
  const trackId = searchParams.get('track')?.trim();
  if (!trackId || trackId.length > 2048) return undefined;
  const urlParam = searchParams.get('url');
  const idIsAudioUrl = urlParam === null && /^https:\/\//i.test(trackId) && AUDIO_EXT_RE.test(trackId);
  if (urlParam === null && !idIsAudioUrl) return undefined;
  const url = sanitizeUrl(urlParam ?? trackId);
  if (!url || url.length > 2048) return undefined;
  const title = searchParams.get('title')?.trim() || (idIsAudioUrl ? titleFromAudioUrl(url) : undefined);
  if (!title || title.length > 500) return undefined;
  const kindParam = searchParams.get('kind');
  const kind: Track['kind'] = kindParam === 'podcast' || kindParam === 'audiobook' ? kindParam : 'music';
  const rawEventKind = Number(searchParams.get('eventKind'));
  const eventKind = Number.isInteger(rawEventKind) && [1, 54, 1063, 1053, 31337, 36787, 32123, 30440, 30311].includes(rawEventKind) ? rawEventKind : undefined;
  const sourceValue = searchParams.get('source');
  const source = sourceValue === 'radio-browser' && /^radio-browser:[\da-f-]{36}$/i.test(trackId)
    ? 'radio-browser'
    : (['wavlake', 'librivox', 'gutenberg', 'tunestr', 'fountain', 'podcast-index'] as const).find(value => value === sourceValue);
  const rawDuration = Number(searchParams.get('duration'));
  const duration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : undefined;
  const rawCreatedAt = Number(searchParams.get('createdAt'));
  const rawArtistPubkey = searchParams.get('artistPubkey');
  const rawPubkey = searchParams.get('pubkey');
  return {
    id: trackId,
    source,
    eventKind,
    artistId: searchParams.get('artistId')?.slice(0, 100) || undefined,
    artistPubkey: rawArtistPubkey && /^[0-9a-f]{64}$/i.test(rawArtistPubkey) ? rawArtistPubkey.toLowerCase() : undefined,
    showId: searchParams.get('showId')?.slice(0, 256) || undefined,
    podcastGuid: cleanPodcastGuid(searchParams.get('podcastGuid') ?? undefined),
    episodeGuid: cleanPodcastGuid(searchParams.get('episodeGuid') ?? undefined),
    url,
    fallbackUrls: sanitizeAudioFallbacks(searchParams.getAll('audioFallback'), url),
    mimeType: source === 'radio-browser' && searchParams.get('mimeType') === 'application/vnd.apple.mpegurl' ? 'application/vnd.apple.mpegurl' : undefined,
    title,
    artist: searchParams.get('artist')?.slice(0, 300) || undefined,
    album: searchParams.get('album')?.slice(0, 300) || undefined,
    image: sanitizeUrl(searchParams.get('image')),
    duration,
    kind,
    pubkey: rawPubkey && /^[0-9a-f]{64}$/i.test(rawPubkey) ? rawPubkey.toLowerCase() : '',
    topics: (searchParams.get('topics') ?? '').slice(0, 700).split(',').filter(topic => /^[a-z0-9_-]{1,50}$/i.test(topic)).slice(0, 12),
    createdAt: Number.isFinite(rawCreatedAt) && rawCreatedAt > 0 ? rawCreatedAt : 0,
  };
}
