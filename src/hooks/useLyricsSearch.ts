import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { Track } from '@/lib/music';
import { loadTrackLyrics, type ResolvedTrackLyrics } from '@/hooks/useLyrics';
import { hashTrackIds } from '@/hooks/useTracksByIds';
import { hasContentSearchTerms, matchesNormalizedText, normalizeSearchText, type ParsedSearchQuery } from '@/lib/searchMatch';
import { makeSnippet, type LyricsSearchHit, type LyricsSearchResults } from '@/lib/searchResults';

/** At most this many tracks have their lyrics or transcripts read for one query. */
export const MAX_LYRICS_CANDIDATES = 12;
/** How many tracks this search waits on at once (downloads are also capped app-wide). */
const LYRICS_CONCURRENCY = 4;
const STALE_TIME = 30 * 60 * 1000;

const EMPTY: LyricsSearchResults = { hits: [], searched: 0, skipped: 0, unavailable: 0, isLoading: false, isError: false };

/** True when a track could have lyrics: a known tag or transcript URL, or a Nostr event to read. */
function mayHaveLyrics(track: Track): boolean {
  return !!track.lyrics || !!track.transcriptUrl || !!track.event || /^[0-9a-f]{64}$/i.test(track.id) || /^\d+:[0-9a-f]{64}:.+/i.test(track.id);
}

/**
 * Keep each track once, in the given order, and stop at the bounded candidate cap. `skipped` counts
 * the tracks that could have had lyrics but were not checked.
 */
export function pickLyricsCandidates(tracks: readonly Track[], limit = MAX_LYRICS_CANDIDATES): { candidates: Track[]; skipped: number } {
  const seen = new Set<string>();
  const candidates: Track[] = [];
  let eligible = 0;
  for (const track of tracks) {
    const key = track.id.toLowerCase();
    if (seen.has(key) || !mayHaveLyrics(track)) continue;
    seen.add(key);
    eligible += 1;
    if (candidates.length >= limit) continue;
    candidates.push(track);
  }
  return { candidates, skipped: Math.max(0, eligible - candidates.length) };
}

function lineRelevance(normalized: string, query: ParsedSearchQuery): number {
  const words = normalized.split(' ');
  let score = 0;
  for (const term of query.freeTerms) {
    if (words.includes(term)) score += 3;
    else if (words.some(word => word.startsWith(term))) score += 2;
    else score += 1;
  }
  return score;
}

/**
 * The best matching line for a track. Each free query term must appear in one line, or in a pair of
 * neighbouring lines so a sentence split across two lines is still found. A single-line match wins
 * over a pair that starts on the same line, and earlier lines win when several lines match.
 */
function findLyricsHit(track: Track, resolved: ResolvedTrackLyrics, query: ParsedSearchQuery): LyricsSearchHit | undefined {
  const lines = resolved.lyrics.lines;
  let best: { hit: LyricsSearchHit; score: number } | undefined;
  const consider = (text: string, time: number | undefined, index: number, single: boolean) => {
    const normalized = normalizeSearchText(text);
    if (!normalized || !matchesNormalizedText(normalized, query)) return;
    const score = lineRelevance(normalized, query) + (single ? 1 : 0) - index / 100_000;
    if (!best || score > best.score) {
      best = {
        score,
        hit: {
          id: `${track.id}:${index}`,
          track,
          kind: resolved.kind,
          timestamp: time,
          line: text,
          snippet: makeSnippet(text, query.freeTerms),
          synced: resolved.lyrics.synced,
        },
      };
    }
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const next = lines[index + 1];
    if (line.text) consider(line.text, line.time, index, true);
    if (line.text && next?.text) consider(`${line.text} ${next.text}`, line.time ?? next.time, index, false);
  }
  return best?.hit;
}

/**
 * Search the text of lyrics and transcripts for a query. Only the given candidates (already ranked
 * by metadata relevance, plus the user's own tracks) are read, at most `MAX_LYRICS_CANDIDATES`. Each
 * track's lyrics are downloaded and parsed once and then reused by later queries. The search stops
 * waiting as soon as the query changes. Lyrics text is only ever matched and returned as plain text.
 */
export function useLyricsSearch(query: ParsedSearchQuery, tracks: readonly Track[], enabled: boolean): LyricsSearchResults {
  const { nostr } = useNostr();
  const { candidates, skipped } = useMemo(() => pickLyricsCandidates(tracks), [tracks]);
  const termsKey = JSON.stringify([query.freeTerms, query.phrases, query.excluded, query.excludedPhrases]);
  const tracksKey = hashTrackIds(candidates.map(track => track.id));
  const active = enabled && hasContentSearchTerms(query) && candidates.length > 0;

  const search = useQuery<LyricsSearchResults>({
    queryKey: ['lyrics-search', termsKey, tracksKey],
    enabled: active,
    staleTime: STALE_TIME,
    retry: false,
    queryFn: async ({ signal }) => {
      const abort = () => signal.reason ?? new DOMException('The search was cancelled.', 'AbortError');
      const found: { hit: LyricsSearchHit; order: number }[] = [];
      let unavailable = 0;
      let nextIndex = 0;
      const worker = async () => {
        for (;;) {
          const order = nextIndex++;
          const track = candidates[order];
          if (!track) return;
          if (signal.aborted) throw abort();
          const resolved = await loadTrackLyrics(track, nostr, signal);
          if (signal.aborted) throw abort();
          if (!resolved) {
            unavailable += 1;
            continue;
          }
          const hit = findLyricsHit(track, resolved, query);
          if (hit) found.push({ hit, order });
        }
      };
      await Promise.all(Array.from({ length: Math.min(LYRICS_CONCURRENCY, candidates.length) }, () => worker()));
      found.sort((a, b) => a.order - b.order);
      return { hits: found.map(entry => entry.hit), searched: candidates.length, skipped, unavailable, isLoading: false, isError: false };
    },
  });

  const data = search.data ?? EMPTY;
  return {
    ...data,
    isLoading: active && search.isLoading,
    isError: search.isError,
    retry: search.refetch,
  };
}
