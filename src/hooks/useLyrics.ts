import { useQuery } from "@tanstack/react-query";
import { useNostr } from "@nostrify/react";
import type { NPool } from "@nostrify/nostrify";
import { corsProxyUrl } from "@/lib/corsProxy";
import { MAX_LYRICS_BYTES, MAX_LYRICS_LENGTH, lyricsFromContent, parseLyrics, type ParsedLyrics } from "@/lib/lyrics";
import { sanitizeUrl } from "@/lib/sanitize";
import type { Track } from "@/lib/music";

const FETCH_TIMEOUT_MS = 8000;

/** Read a response body as text, stopping (and rejecting the file) once it exceeds the byte cap. */
async function readBoundedText(response: Response): Promise<string | undefined> {
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    return new TextEncoder().encode(text).byteLength <= MAX_LYRICS_BYTES ? text : undefined;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_LYRICS_BYTES) {
        await reader.cancel().catch(() => undefined);
        return undefined;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

/** Fetch a text resource with a size cap. Failures resolve to undefined so lyrics stay optional. */
async function fetchText(url: string, signal: AbortSignal): Promise<string | undefined> {
  // Only HTTPS, credential-free URLs are ever requested.
  const safe = sanitizeUrl(url);
  if (!safe) return undefined;
  const direct = await fetch(safe, { signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]) }).catch(() => undefined);
  // Many hosts omit CORS headers for text files, so retry once through the app proxy.
  const response = direct?.ok ? direct : await fetch(corsProxyUrl(safe), { signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]) }).catch(() => undefined);
  if (!response?.ok) return undefined;
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > MAX_LYRICS_BYTES) return undefined;
  const text = await readBoundedText(response).catch(() => undefined);
  return text !== undefined && text.length <= MAX_LYRICS_LENGTH ? text : undefined;
}

/** Only `https:` links are fetched; other schemes are treated as inline text and fail to parse. */
function isHttpsUrl(value: string): boolean {
  return /^https:\/\//i.test(value.trim()) && !!sanitizeUrl(value);
}

/** Parse an inline lyrics value or fetch it when it points to a file. */
async function parseLyricsValue(value: string, signal: AbortSignal): Promise<ParsedLyrics | undefined> {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const body = isHttpsUrl(trimmed) ? await fetchText(trimmed, signal) : trimmed;
  const parsed = body ? parseLyrics(body) : undefined;
  return parsed?.lines.length ? parsed : undefined;
}

/** Which source the lines of a track came from, so search can label them "Lyrics" or "Transcript". */
export type TrackLyricsKind = "lyrics" | "transcript";

export interface ResolvedTrackLyrics {
  lyrics: ParsedLyrics;
  kind: TrackLyricsKind;
}

function trackReference(track: Track) {
  const eventId = /^[0-9a-f]{64}$/i.test(track.id) ? track.id.toLowerCase() : undefined;
  // Addressable track IDs look like `36787:<pubkey>:<d>`.
  const address = /^(\d+):([0-9a-f]{64}):(.+)$/i.exec(track.id);
  const isNostr = !!track.event || !!eventId || !!address;
  return { eventId, address, isNostr };
}

/**
 * Lyrics for a track, in order of precedence:
 * 1. The Nostr `lyrics` tag (inline text or a URL to an LRC/SRT/VTT/JSON file).
 * 2. A Podcast Index `transcriptUrl` (Tuniverse feeds).
 * 3. Lyrics in the event's `content`, when it has section labels.
 *
 * Shared links carry only URL metadata, not the event's tags, so Nostr tracks whose `lyrics` tag is
 * unknown have their event re-read. This works however the track was reached.
 */
export async function resolveTrackLyrics(track: Track, nostr: Pick<NPool, "query">, signal: AbortSignal): Promise<ResolvedTrackLyrics | undefined> {
  const { eventId, address, isNostr } = trackReference(track);
  let lyricsTag = track.lyrics;
  let content: string | undefined;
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
  if (lyricsTag) {
    const fromTag = await parseLyricsValue(lyricsTag, signal);
    if (fromTag) return { lyrics: fromTag, kind: "lyrics" };
  }
  if (track.transcriptUrl) {
    const fromTranscript = await parseLyricsValue(track.transcriptUrl, signal);
    if (fromTranscript) return { lyrics: fromTranscript, kind: "transcript" };
  }
  // Plain-text lyrics in `content`, accepted only with section labels (see lyricsFromContent).
  const fromContent = content ? lyricsFromContent(content) : undefined;
  return fromContent ? { lyrics: fromContent, kind: "lyrics" } : undefined;
}

/** At most this many lyrics files are downloaded at once, app-wide. */
const MAX_CONCURRENT_LYRIC_LOADS = 4;
/** A track that turned out to have no lyrics is not asked again for this long. */
const NEGATIVE_RESULT_TTL_MS = 60_000;
const MAX_CACHED_TRACKS = 500;

const parsedLyrics = new Map<string, Promise<ResolvedTrackLyrics | undefined>>();
const parsedAt = new Map<string, { found: boolean; at: number }>();
let activeLoads = 0;
const waitingLoads: (() => void)[] = [];

/** Run `task` once a download slot is free, so many searches cannot pile up requests. */
async function withLoadSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeLoads < MAX_CONCURRENT_LYRIC_LOADS) activeLoads += 1;
  else await new Promise<void>(resolve => { waitingLoads.push(resolve); });
  try {
    return await task();
  } finally {
    // Hand the slot to the next waiter, or release it when nobody is waiting.
    const next = waitingLoads.shift();
    if (next) next();
    else activeLoads = Math.max(0, activeLoads - 1);
  }
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const aborted = () => reject(signal.reason ?? new DOMException("The request was cancelled.", "AbortError"));
    if (signal.aborted) {
      aborted();
      return;
    }
    signal.addEventListener("abort", aborted, { once: true });
    promise.then(
      value => { signal.removeEventListener("abort", aborted); resolve(value); },
      error => { signal.removeEventListener("abort", aborted); reject(error); },
    );
  });
}

/**
 * Parsed lyrics for a track, shared by every caller (the track page, search, the queue) so each
 * track's lyrics are downloaded and parsed at most once per session. A track found to have no
 * lyrics is remembered for a short while instead of being re-fetched on every search.
 *
 * When `signal` is aborted the caller stops waiting at once; the download itself is bounded and
 * finishes in the background so its result can still be cached.
 */
export function loadTrackLyrics(track: Track, nostr: Pick<NPool, "query">, signal?: AbortSignal): Promise<ResolvedTrackLyrics | undefined> {
  const key = `${track.id}|${track.lyrics ?? ""}|${track.transcriptUrl ?? ""}|${track.event?.id ?? ""}`;
  const cached = parsedLyrics.get(key);
  const status = parsedAt.get(key);
  if (cached && status && (status.found || Date.now() - status.at < NEGATIVE_RESULT_TTL_MS)) {
    return signal ? abortable(cached, signal) : cached;
  }
  if (parsedLyrics.size >= MAX_CACHED_TRACKS) {
    parsedLyrics.clear();
    parsedAt.clear();
  }
  const promise = withLoadSlot(() => resolveTrackLyrics(track, nostr, new AbortController().signal))
    .catch(() => undefined)
    .then(value => {
      parsedAt.set(key, { found: !!value, at: Date.now() });
      return value;
    });
  parsedLyrics.set(key, promise);
  return signal ? abortable(promise, signal) : promise;
}

/**
 * Lyrics for a track. Shared links carry only URL metadata, not the event's tags, so Nostr tracks
 * re-read their event to find the `lyrics` tag. This works however the page was reached.
 */
export function useLyrics(track: Track | undefined) {
  const { nostr } = useNostr();
  const isNostr = track ? trackReference(track).isNostr : false;
  return useQuery({
    queryKey: ["lyrics", track?.id ?? "", track?.lyrics ?? "", track?.transcriptUrl ?? "", track?.event?.id ?? ""],
    enabled: !!track && (isNostr || !!track.lyrics || !!track.transcriptUrl),
    staleTime: 30 * 60 * 1000,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!track) return null;
      return (await loadTrackLyrics(track, nostr, signal))?.lyrics ?? null;
    },
  });
}
