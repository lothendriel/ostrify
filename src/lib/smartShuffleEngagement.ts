import type { NostrEvent, NostrFilter } from "@nostrify/nostrify";
import type { Track } from "@/lib/music";

/**
 * Community engagement for Smart Shuffle ranking.
 *
 * Counts public reactions (kind 7) and zap receipts (kind 9735) that point at candidate
 * track events, then normalizes them within the candidate pool. Only public relay data is
 * read; nothing about the listener is published or stored.
 *
 * Tracks that are not Nostr events (Wavlake, Tuniverse) have no reactions and are omitted,
 * so the ranking treats them as neutral.
 */

/** Keep the lookup small and bounded. */
const MAX_EVENT_IDS = 200;
const TIMEOUT_MS = 2500;

/** Event id to query for a candidate: the Nostr event when present, otherwise the track id if it is hex. */
export function engagementEventId(track: Track): string | undefined {
  const id = track.event?.id ?? track.id;
  return /^[0-9a-f]{64}$/i.test(id) ? id.toLowerCase() : undefined;
}

export interface EngagementCounts {
  reactions: number;
  zaps: number;
}

/**
 * Raw counts per track id. A track whose query fails or times out is absent from the map,
 * which the scorer treats as neutral.
 */
export async function fetchEngagementCounts(
  nostr: { query: (filters: NostrFilter[], opts?: { signal?: AbortSignal }) => Promise<NostrEvent[]> },
  candidates: Track[],
): Promise<Map<string, EngagementCounts>> {
  const byEventId = new Map<string, string[]>();
  for (const track of candidates) {
    const eventId = engagementEventId(track);
    if (!eventId) continue;
    const trackIds = byEventId.get(eventId) ?? [];
    trackIds.push(track.id);
    byEventId.set(eventId, trackIds);
  }
  const eventIds = [...byEventId.keys()].slice(0, MAX_EVENT_IDS);
  const counts = new Map<string, EngagementCounts>();
  if (eventIds.length === 0) return counts;

  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let events: NostrEvent[];
  try {
    events = await nostr.query([{ kinds: [7, 9735], "#e": eventIds, limit: 1000 }], { signal });
  } catch {
    return counts;
  }

  const seen = new Set<string>();
  for (const event of events) {
    const target = event.tags.find(([name]) => name === "e")?.[1]?.toLowerCase();
    if (!target || !byEventId.has(target)) continue;
    // One reaction per author per target. Zap receipts are signed by the wallet service, so each
    // receipt is deduplicated by its own id instead of by author.
    const dedupe = event.kind === 7 ? `7:${event.pubkey}:${target}` : `9735:${event.id}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    for (const trackId of byEventId.get(target) ?? []) {
      const current = counts.get(trackId) ?? { reactions: 0, zaps: 0 };
      if (event.kind === 7) current.reactions += 1;
      else current.zaps += 1;
      counts.set(trackId, current);
    }
  }
  return counts;
}

/**
 * Normalize counts to 0..1 within the candidate pool. The most engaged track in the pool gets 1.
 * Tracks with no counts are left out so the scorer uses its neutral value for them.
 */
export function normalizeEngagement(counts: Map<string, EngagementCounts>, zapWeight = 2): Map<string, number> {
  const raw = new Map<string, number>();
  let max = 0;
  for (const [trackId, { reactions, zaps }] of counts) {
    const value = reactions + zaps * zapWeight;
    if (value <= 0) continue;
    raw.set(trackId, value);
    max = Math.max(max, value);
  }
  const normalized = new Map<string, number>();
  if (max === 0) return normalized;
  for (const [trackId, value] of raw) normalized.set(trackId, Math.min(1, value / max));
  return normalized;
}
