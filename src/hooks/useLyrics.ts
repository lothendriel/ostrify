import { useQuery } from "@tanstack/react-query";
import { useNostr } from "@nostrify/react";
import { corsProxyUrl } from "@/lib/corsProxy";
import { MAX_LYRICS_LENGTH, lyricsFromContent, parseLyrics, type ParsedLyrics } from "@/lib/lyrics";
import { sanitizeUrl } from "@/lib/sanitize";
import type { Track } from "@/lib/music";

const FETCH_TIMEOUT_MS = 8000;

/** Fetch a text resource with a size cap. Failures resolve to undefined so lyrics stay optional. */
async function fetchText(url: string, signal: AbortSignal): Promise<string | undefined> {
  const safe = sanitizeUrl(url);
  if (!safe) return undefined;
  const direct = await fetch(safe, { signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]) }).catch(() => undefined);
  // Many hosts omit CORS headers for text files, so retry once through the app proxy.
  const response = direct?.ok ? direct : await fetch(corsProxyUrl(safe), { signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]) }).catch(() => undefined);
  if (!response?.ok) return undefined;
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > MAX_LYRICS_LENGTH) return undefined;
  const text = await response.text();
  return text.length > MAX_LYRICS_LENGTH ? undefined : text;
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value.trim());
}

/** Parse an inline lyrics value or fetch it when it points to a file. */
async function parseLyricsValue(value: string, signal: AbortSignal): Promise<ParsedLyrics | undefined> {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const body = isHttpUrl(trimmed) ? await fetchText(trimmed, signal) : trimmed;
  const parsed = body ? parseLyrics(body) : undefined;
  return parsed?.lines.length ? parsed : undefined;
}

/**
 * Lyrics for a track, in order of precedence:
 * 1. The Nostr `lyrics` tag (inline text or a URL to an LRC/SRT/VTT/JSON file).
 * 2. A Podcast Index `transcriptUrl` (Tuniverse feeds).
 */
export async function resolveLyrics(track: Track, signal: AbortSignal): Promise<ParsedLyrics | undefined> {
  if (track.lyrics) {
    const fromTag = await parseLyricsValue(track.lyrics, signal);
    if (fromTag) return fromTag;
  }
  if (track.transcriptUrl) {
    const fromTranscript = await parseLyricsValue(track.transcriptUrl, signal);
    if (fromTranscript) return fromTranscript;
  }
  return undefined;
}

/**
 * Lyrics for a track. Shared links carry only URL metadata, not the event's tags, so Nostr tracks
 * re-read their event to find the `lyrics` tag. This works however the page was reached.
 */
export function useLyrics(track: Track | undefined) {
  const { nostr } = useNostr();
  const eventId = track && /^[0-9a-f]{64}$/i.test(track.id) ? track.id.toLowerCase() : undefined;
  // Addressable track IDs look like `36787:<pubkey>:<d>`.
  const address = track ? /^(\d+):([0-9a-f]{64}):(.+)$/i.exec(track.id) : null;
  const isNostr = !!track && (!!track.event || !!eventId || !!address);
  return useQuery({
    queryKey: ["lyrics", track?.id ?? "", track?.lyrics ?? "", track?.transcriptUrl ?? "", track?.event?.id ?? ""],
    enabled: !!track && (isNostr || !!track.lyrics || !!track.transcriptUrl),
    staleTime: 30 * 60 * 1000,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!track) return null;
      let lyricsTag = track.lyrics;
      let content: string | undefined;
      // Shared links lack the event's tags, so read the event itself when the tag is unknown.
      if (!lyricsTag && isNostr) {
        const timeout = AbortSignal.timeout(8000);
        const queryFilter = track.event
          ? undefined
          : eventId
            ? { ids: [eventId], limit: 1 }
            : address
              ? { kinds: [Number(address[1])], authors: [address[2].toLowerCase()], "#d": [address[3]], limit: 1 }
              : undefined;
        const event = track.event ?? (queryFilter ? (await nostr.query([queryFilter], { signal: AbortSignal.any([signal, timeout]) }))[0] : undefined);
        lyricsTag = event?.tags.find(([name, value]) => name === "lyrics" && !!value)?.[1]?.trim() || undefined;
        content = event?.content;
      } else if (isNostr) {
        content = track.event?.content;
      }
      const resolved = await resolveLyrics({ ...track, lyrics: lyricsTag }, signal);
      if (resolved) return resolved;
      // Plain-text lyrics in `content`, accepted only with section labels (see lyricsFromContent).
      return (content ? lyricsFromContent(content) : undefined) ?? null;
    },
  });
}
