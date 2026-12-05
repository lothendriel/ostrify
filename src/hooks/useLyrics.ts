import { useQuery } from "@tanstack/react-query";
import { corsProxyUrl } from "@/lib/corsProxy";
import { MAX_LYRICS_LENGTH, parseLyrics, type ParsedLyrics } from "@/lib/lyrics";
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

/** Resolve lyrics for a track. Resolves to null when none are available. */
export function useLyrics(track: Track | undefined) {
  const hasSource = !!track && (!!track.lyrics || !!track.transcriptUrl);
  return useQuery({
    queryKey: ["lyrics", track?.id ?? "", track?.lyrics ?? "", track?.transcriptUrl ?? ""],
    enabled: hasSource,
    staleTime: 30 * 60 * 1000,
    retry: false,
    queryFn: async ({ signal }) => (track ? (await resolveLyrics(track, signal)) ?? null : null),
  });
}
