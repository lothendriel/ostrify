import { nip19 } from "nostr-tools";
import { audioDetailPath, encodeAudioDetailFallback } from "@/lib/audioDetail";
import { isLocalTrack, type Track } from "@/lib/music";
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

export function embedAlbumUrl(identifier: string, title: string, albumId?: string): string {
  return new URL(embedAlbumPath(identifier, title, albumId), embedAppOrigin()).toString();
}

/** The copyable `<iframe>` snippet shown in the embed dialog. */
export function embedIframeSnippet({ src, title, height }: { src: string; title: string; height: number }): string {
  const safeSrc = escapeHtmlAttribute(src);
  const safeTitle = escapeHtmlAttribute(`${title} — Ostrify`);
  return `<iframe src="${safeSrc}" width="100%" height="${height}" style="max-width:640px;border:0;border-radius:12px" title="${safeTitle}" loading="lazy" allow="autoplay; encrypted-media; fullscreen" referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
}
