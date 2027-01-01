import { nip19 } from "nostr-tools";
import { isLocalTrack, type Track } from "@/lib/music";
import { RADIO_STATION_ID } from "@/lib/radio";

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

/** Artist badge variants and their fixed iframe dimensions. */
export type EmbedArtistStyle = "card" | "pill";
export const EMBED_ARTIST_CARD_WIDTH = 280;
export const EMBED_ARTIST_CARD_HEIGHT = 72;
export const EMBED_ARTIST_PILL_WIDTH = 200;
export const EMBED_ARTIST_PILL_HEIGHT = 48;

/** Encode an escape-safe HTML attribute value for the copyable iframe snippet. */
function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** A supported track identifier that the embed page can resolve from a trusted source. */
export type EmbedTrackReference =
  | { kind: "relay"; id: string }
  | { kind: "radio"; stationId: string }
  | { kind: "audiobook"; source: "librivox" | "gutenberg"; catalogId: string; fileName?: string };

const EMBED_EVENT_ID_RE = /^[0-9a-f]{64}$/i;
const EMBED_ADDRESSABLE_ID_RE = /^(?:30311|31337|36787|32123|30440):[0-9a-f]{64}:.+$/i;
const EMBED_WAVLAKE_ID_RE = /^wavlake:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMBED_FOUNTAIN_ID_RE = /^fountain:episode:id:\S{20}$/;
const EMBED_PODCAST_INDEX_ID_RE = /^podcast-index:episode:id:\d{1,12}$/;
const EMBED_AUDIOBOOK_ID_RE = /^(librivox|gutenberg):(.+)$/i;
const EMBED_AUDIOBOOK_CATALOG_ID_RE = /^[a-z0-9][a-z0-9_-]{0,159}$/i;

/**
 * Parse a track identifier accepted by the embed route. Direct media URLs and unknown
 * identifiers are rejected; the embed page only plays media fetched from an authoritative
 * Nostr/catalog/directory resolver for one of these references.
 */
export function parseEmbedTrackReference(value: string): EmbedTrackReference | undefined {
  const id = value.trim();
  if (!id || id.length > 2048) return undefined;
  if (EMBED_EVENT_ID_RE.test(id) || EMBED_ADDRESSABLE_ID_RE.test(id)) return { kind: "relay", id };
  if (EMBED_WAVLAKE_ID_RE.test(id) || EMBED_FOUNTAIN_ID_RE.test(id) || EMBED_PODCAST_INDEX_ID_RE.test(id)) {
    return { kind: "relay", id };
  }
  const radio = /^radio-browser:(.+)$/i.exec(id);
  if (radio && RADIO_STATION_ID.test(radio[1])) return { kind: "radio", stationId: radio[1].toLowerCase() };
  const audiobook = EMBED_AUDIOBOOK_ID_RE.exec(id);
  if (audiobook) {
    const rest = audiobook[2];
    const separator = rest.indexOf(":");
    const catalogId = separator < 0 ? rest : rest.slice(0, separator);
    const fileName = separator < 0 ? undefined : rest.slice(separator + 1);
    if (EMBED_AUDIOBOOK_CATALOG_ID_RE.test(catalogId) && (!fileName || fileName.length <= 512)) {
      return {
        kind: "audiobook",
        source: audiobook[1].toLowerCase() as "librivox" | "gutenberg",
        catalogId,
        fileName,
      };
    }
  }
  return undefined;
}

export function isEmbeddableTrackId(value: string): boolean {
  return !!parseEmbedTrackReference(value);
}

/** Read an accepted track identifier from embed route query parameters. */
export function trackIdFromEmbedParams(searchParams: URLSearchParams): string | undefined {
  const trackId = searchParams.get("track")?.trim();
  return trackId && isEmbeddableTrackId(trackId) ? trackId : undefined;
}

/**
 * Embed URL for a single track. The URL carries only a trusted track identifier so the
 * embed page resolves playable media from relays or its catalog/directory instead of
 * trusting a URL or metadata snapshot supplied by the caller.
 */
export function embedTrackUrl(track: Track): string | undefined {
  // Local files live only in the listener's browser, and direct URL tracks have no
  // authoritative source to verify before playback.
  if (isLocalTrack(track)) return undefined;
  if (!isEmbeddableTrackId(track.id)) return undefined;
  const url = new URL("/embed/track", embedAppOrigin());
  url.searchParams.set("track", track.id);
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

const EMBED_PUBKEY_RE = /^[0-9a-f]{64}$/i;

/** Unknown or missing artist badge styles fall back to the standard card. */
export function parseEmbedArtistStyle(value: string | null | undefined): EmbedArtistStyle {
  return value?.trim().toLowerCase() === "pill" ? "pill" : "card";
}

/**
 * Decode an artist embed identifier. Only npub and nprofile identifiers are accepted;
 * the returned pubkey is always lowercase hex.
 */
export function parseEmbedArtistIdentifier(value: string | undefined): string | undefined {
  const identifier = value?.trim();
  if (!identifier || identifier.length > 4096) return undefined;
  try {
    const decoded = nip19.decode(identifier);
    if (decoded.type === "npub" && EMBED_PUBKEY_RE.test(decoded.data)) return decoded.data.toLowerCase();
    if (decoded.type === "nprofile" && EMBED_PUBKEY_RE.test(decoded.data.pubkey)) return decoded.data.pubkey.toLowerCase();
  } catch {
    return undefined;
  }
  return undefined;
}

/** Public embed URL for an artist badge linking to the artist's Ostrify profile. */
export function embedArtistUrl(pubkey: string, style: EmbedArtistStyle = "card"): string | undefined {
  const key = pubkey.trim().toLowerCase();
  if (!EMBED_PUBKEY_RE.test(key)) return undefined;
  try {
    const identifier = nip19.npubEncode(key);
    const url = new URL(`/embed/artist/${identifier}`, embedAppOrigin());
    url.searchParams.set("style", style);
    return url.toString();
  } catch {
    return undefined;
  }
}

/** The copyable `<iframe>` snippet shown in the embed dialog. */
export function embedIframeSnippet({ src, title, height }: { src: string; title: string; height: number }): string {
  const safeSrc = escapeHtmlAttribute(src);
  const safeTitle = escapeHtmlAttribute(`${title} — Ostrify`);
  return `<iframe src="${safeSrc}" width="100%" height="${height}" style="max-width:640px;border:0;border-radius:12px" title="${safeTitle}" loading="lazy" referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
}

/** Fixed-size `<iframe>` snippet for the artist card or compact pill badge. */
export function embedArtistIframeSnippet({ src, title, style }: { src: string; title: string; style: EmbedArtistStyle }): string {
  const safeSrc = escapeHtmlAttribute(src);
  const safeTitle = escapeHtmlAttribute(`${title} — Ostrify`);
  const width = style === "pill" ? EMBED_ARTIST_PILL_WIDTH : EMBED_ARTIST_CARD_WIDTH;
  const height = style === "pill" ? EMBED_ARTIST_PILL_HEIGHT : EMBED_ARTIST_CARD_HEIGHT;
  const radius = style === "pill" ? "9999px" : "12px";
  return `<iframe src="${safeSrc}" width="${width}" height="${height}" style="max-width:100%;border:0;border-radius:${radius}" title="${safeTitle}" loading="lazy" referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
}
