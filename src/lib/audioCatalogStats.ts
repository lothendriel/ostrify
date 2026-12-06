import type { NostrEvent, NostrFilter, NPool } from '@nostrify/nostrify';
import { eventToTrack, parsePodcastEpisodeTrack } from '@/lib/music';
import { OSTRIFY_RELAY_URL } from '@/lib/appRelays';

const PAGE_SIZE = 500;
const MAX_EVENTS_PER_KIND = 10_000;
const CATALOG_EVENT_KINDS = [1, 54, 1063, 31337, 32123, 30440, 36787];
const ATTEMPT_TIMEOUTS = [12_000, 20_000];

export interface AudioCatalogCount {
  total: number;
  estimatedBytes: number;
  complete: boolean;
  completedKinds: number;
  totalKinds: number;
  issues: string[];
}

export interface AudioCatalogProgress {
  total: number;
  kindIndex: number;
  totalKinds: number;
}

function isAudioCatalogEvent(event: NostrEvent): boolean {
  const track = event.kind === 54 ? parsePodcastEpisodeTrack(event) : eventToTrack(event);
  return !!track && track.visibility !== 'hidden' && !event.tags.some(([name, value]) => name === 'ostrify_visibility' && value === 'hidden');
}

/** Keep events received before a timeout, but only regard EOSE as a completed page. */
async function readPage(nostr: NPool, filter: NostrFilter, signal: AbortSignal): Promise<{ events: NostrEvent[]; partialEvents: NostrEvent[]; complete: boolean }> {
  const partialEvents = new Map<string, NostrEvent>();
  for (const timeout of ATTEMPT_TIMEOUTS) {
    if (signal.aborted) throw signal.reason;
    const events = new Map<string, NostrEvent>();
    const controller = new AbortController();
    const timer = setTimeout(() => {
      console.info('[catalog-scan] timeout fired', JSON.stringify(filter), `budget=${timeout}ms`, `events=${events.size}`);
      controller.abort();
    }, timeout);
    const startedAt = performance.now();
    let firstEventAt = 0;
    try {
      for await (const message of nostr.relay(OSTRIFY_RELAY_URL).req([filter], { signal: AbortSignal.any([signal, controller.signal]) })) {
        const elapsed = Math.round(performance.now() - startedAt);
        if (message[0] === 'EVENT') {
          if (!firstEventAt) firstEventAt = elapsed;
          events.set(message[2].id, message[2]);
          partialEvents.set(message[2].id, message[2]);
        } else {
          console.info('[catalog-scan]', message[0], JSON.stringify(filter), `at ${elapsed}ms`, message[0] === 'CLOSED' ? message[1] : '');
        }
        if (message[0] === 'EOSE') {
          console.info('[catalog-scan] EOSE', JSON.stringify(filter), `events=${events.size}`, `firstEvent=${firstEventAt}ms`, `eose=${elapsed}ms`, `timeoutBudget=${timeout}ms`);
          return { events: [...events.values()], partialEvents: [...partialEvents.values()], complete: true };
        }
        if (message[0] === 'CLOSED') break;
      }
      console.info('[catalog-scan] stream ended without EOSE', JSON.stringify(filter), `events=${events.size}`, `after=${Math.round(performance.now() - startedAt)}ms`, `timeoutBudget=${timeout}ms`);
    } catch (error) {
      console.info('[catalog-scan] error', JSON.stringify(filter), String(error), `events=${events.size}`);
      // Retry a slow or interrupted subscription without discarding its events.
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }
  if (signal.aborted) throw signal.reason;
  return { events: [], partialEvents: [...partialEvents.values()], complete: false };
}

/** Scan distinct playable events, preserving partial results if the relay is slow or unavailable. */
export async function countAudioCatalogEvents(
  nostr: NPool,
  signal: AbortSignal,
  onProgress?: (progress: AudioCatalogProgress) => void,
): Promise<AudioCatalogCount> {
  const seen = new Map<string, number>();
  const encoder = new TextEncoder();
  const issues = new Set<string>();
  let completedKinds = 0;
  let completedPages = 0;
  let consecutiveFailedKinds = 0;

  for (const [index, kind] of CATALOG_EVENT_KINDS.entries()) {
    let until: number | undefined;
    let kindComplete = true;
    let kindInterrupted = false;
    const scanned = new Set<string>();
    onProgress?.({ total: seen.size, kindIndex: index + 1, totalKinds: CATALOG_EVENT_KINDS.length });

    const collect = (events: NostrEvent[]) => {
      for (const event of events) {
        if (event.kind !== kind || scanned.has(event.id)) continue;
        if (scanned.size >= MAX_EVENTS_PER_KIND) {
          kindComplete = false;
          issues.add('safety limit');
          break;
        }
        scanned.add(event.id);
        if (isAudioCatalogEvent(event) && !seen.has(event.id)) {
          seen.set(event.id, encoder.encode(JSON.stringify(event)).byteLength);
        }
      }
      onProgress?.({ total: seen.size, kindIndex: index + 1, totalKinds: CATALOG_EVENT_KINDS.length });
    };

    while (true) {
      const filter = { kinds: [kind], limit: PAGE_SIZE, ...(until !== undefined ? { until } : {}) };
      const page = await readPage(nostr, filter, signal);
      collect(page.partialEvents);
      if (!page.complete) {
        kindComplete = false;
        issues.add('relay timeout or interruption');
        kindInterrupted = true;
        break;
      }
      completedPages++;
      if (scanned.size >= MAX_EVENTS_PER_KIND) {
        kindComplete = false;
        issues.add('safety limit');
        break;
      }
      if (page.events.length < PAGE_SIZE) break;
      const oldest = Math.min(...page.events.map(event => event.created_at));
      if (!Number.isSafeInteger(oldest) || oldest < 0 || (until !== undefined && oldest > until)) {
        kindComplete = false;
        issues.add('invalid relay response');
        break;
      }

      // `until` has one-second resolution. Fetch the entire boundary second before
      // moving past it; otherwise a full page can silently skip events sharing it.
      const boundary = await readPage(nostr, { kinds: [kind], since: oldest, until: oldest, limit: PAGE_SIZE }, signal);
      collect(boundary.partialEvents);
      if (!boundary.complete) {
        kindComplete = false;
        issues.add('relay timeout or interruption');
        kindInterrupted = true;
        break;
      }
      completedPages++;
      if (boundary.events.length >= PAGE_SIZE) {
        kindComplete = false;
        issues.add('too many events in one second');
      }
      if (scanned.size >= MAX_EVENTS_PER_KIND) {
        kindComplete = false;
        issues.add('safety limit');
        break;
      }
      if (oldest === 0) break;
      until = oldest - 1;
    }

    if (kindComplete) completedKinds++;
    if (kindInterrupted) consecutiveFailedKinds++;
    else consecutiveFailedKinds = 0;
    // Avoid waiting through every event kind when the relay is clearly unreachable.
    if (consecutiveFailedKinds >= 2) break;
  }

  if (signal.aborted) throw signal.reason;
  if (completedPages === 0 && seen.size === 0) throw new Error('The relay did not finish a catalog query. Please try again.');
  return {
    total: seen.size,
    estimatedBytes: [...seen.values()].reduce((total, bytes) => total + bytes, 0),
    complete: completedKinds === CATALOG_EVENT_KINDS.length,
    completedKinds,
    totalKinds: CATALOG_EVENT_KINDS.length,
    issues: [...issues],
  };
}
