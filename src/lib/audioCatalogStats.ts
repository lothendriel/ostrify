import type { NostrEvent, NostrFilter, NPool } from '@nostrify/nostrify';
import { eventToTrack, parsePodcastEpisodeTrack } from '@/lib/music';
import { OSTRIFY_RELAY_URL } from '@/lib/appRelays';
import { beginAudioCatalogScan } from '@/lib/audioCatalogCapture';
import { isBlockedArtist } from '@/lib/artistBlocklist';

// The relay returns fewer events than requested for large pages and stalls on
// very large limits, so keep pages small. Short pages do not mean the end of data.
const PAGE_SIZE = 100;
const MAX_EVENTS_PER_KIND = 10_000;
const CATALOG_EVENT_KINDS = [1, 54, 1063, 31337, 32123, 30440, 36787];
/** Each attempt for the same page cursor gets a longer timeout, with a pause between attempts. */
const ATTEMPT_TIMEOUTS = [15_000, 25_000, 40_000, 40_000];
const ATTEMPT_BACKOFF_MS = [1_000, 2_000, 4_000];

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

export interface SavedAudioCatalogCount {
  total: number;
  estimatedBytes: number;
  /** When the complete scan finished (ms since epoch). */
  checkedAt: number;
}

const LAST_COMPLETE_KEY = 'ostrify:audio-catalog-relay-count:v1:last-complete';

/** The most recent scan that finished every kind. Partial scans are never saved. */
export function readLastCompleteAudioCatalogCount(): SavedAudioCatalogCount | null {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(LAST_COMPLETE_KEY) ?? 'null');
    if (!raw || typeof raw !== 'object') return null;
    const record = raw as Record<string, unknown>;
    const { total, estimatedBytes, checkedAt } = record;
    if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0) return null;
    if (typeof estimatedBytes !== 'number' || !Number.isFinite(estimatedBytes) || estimatedBytes < 0) return null;
    if (typeof checkedAt !== 'number' || !Number.isFinite(checkedAt)) return null;
    return { total, estimatedBytes, checkedAt };
  } catch {
    return null;
  }
}

export function writeLastCompleteAudioCatalogCount(value: SavedAudioCatalogCount): void {
  try {
    window.localStorage.setItem(LAST_COMPLETE_KEY, JSON.stringify(value));
  } catch {
    // The saved value is informational; a failed write only means the next load starts empty.
  }
}

function isAudioCatalogEvent(event: NostrEvent): boolean {
  const track = event.kind === 54 ? parsePodcastEpisodeTrack(event) : eventToTrack(event);
  return !!track && track.visibility !== 'hidden' && !isBlockedArtist(event.pubkey) && !event.tags.some(([name, value]) => name === 'ostrify_visibility' && value === 'hidden');
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Keep events received before a timeout, but only regard EOSE as a completed page. */
async function readPage(nostr: NPool, filter: NostrFilter, signal: AbortSignal): Promise<{ events: NostrEvent[]; partialEvents: NostrEvent[]; complete: boolean }> {
  const partialEvents = new Map<string, NostrEvent>();
  for (const [attempt, timeout] of ATTEMPT_TIMEOUTS.entries()) {
    if (signal.aborted) throw signal.reason;
    // Retry the same cursor rather than skipping the page, so no part of the kind is lost.
    if (attempt > 0) await sleep(ATTEMPT_BACKOFF_MS[Math.min(attempt - 1, ATTEMPT_BACKOFF_MS.length - 1)], signal);
    const events = new Map<string, NostrEvent>();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      for await (const message of nostr.relay(OSTRIFY_RELAY_URL).req([filter], { signal: AbortSignal.any([signal, controller.signal]) })) {
        if (message[0] === 'EVENT') {
          events.set(message[2].id, message[2]);
          partialEvents.set(message[2].id, message[2]);
        }
        if (message[0] === 'EOSE') return { events: [...events.values()], partialEvents: [...partialEvents.values()], complete: true };
        if (message[0] === 'CLOSED') break;
      }
    } catch {
      // Retry a slow or interrupted subscription without discarding its events.
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }
  if (signal.aborted) throw signal.reason;
  return { events: [], partialEvents: [...partialEvents.values()], complete: false };
}

/**
 * Scan distinct playable events, preserving partial results if the relay is slow or unavailable.
 *
 * Paging uses an inclusive `until` cursor (the oldest timestamp on each page) and
 * skips IDs already seen. A kind is only complete when the relay returns an empty page.
 * Short pages do not end the scan, because the relay can return fewer events than requested.
 */
export async function countAudioCatalogEvents(
  nostr: NPool,
  signal: AbortSignal,
  onProgress?: (progress: AudioCatalogProgress) => void,
): Promise<AudioCatalogCount> {
  // Pause capture for the whole scan so it does not compete with the scan on the relay.
  const endScan = beginAudioCatalogScan();
  try {
    return await scanAudioCatalogEvents(nostr, signal, onProgress);
  } finally {
    endScan();
  }
}

async function scanAudioCatalogEvents(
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
    const report = () => onProgress?.({ total: seen.size, kindIndex: index + 1, totalKinds: CATALOG_EVENT_KINDS.length });
    report();

    /** Adds unseen events from a page and returns how many were new. */
    const collect = (events: NostrEvent[]): number => {
      let added = 0;
      for (const event of events) {
        if (event.kind !== kind || scanned.has(event.id)) continue;
        if (scanned.size >= MAX_EVENTS_PER_KIND) {
          kindComplete = false;
          issues.add('safety limit');
          break;
        }
        scanned.add(event.id);
        added++;
        if (isAudioCatalogEvent(event) && !seen.has(event.id)) {
          seen.set(event.id, encoder.encode(JSON.stringify(event)).byteLength);
        }
      }
      report();
      return added;
    };

    while (true) {
      const filter: NostrFilter = { kinds: [kind], limit: PAGE_SIZE, ...(until !== undefined ? { until } : {}) };
      const page = await readPage(nostr, filter, signal);
      const added = collect(page.partialEvents);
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
      // Only an empty page proves the kind has no older events left.
      if (page.events.length === 0) break;

      const oldest = Math.min(...page.events.map(event => event.created_at));
      if (!Number.isSafeInteger(oldest) || oldest < 0 || (until !== undefined && oldest > until)) {
        kindComplete = false;
        issues.add('invalid relay response');
        break;
      }
      // A page with no new IDs means more than one page of events share this second.
      // Paging further would repeat the same events, so report the count as partial.
      if (added === 0) {
        kindComplete = false;
        issues.add('more events in one second than a page holds');
        break;
      }
      if (oldest === 0) break;
      // `until` is inclusive, so the next page repeats the boundary second; duplicates are skipped by ID.
      until = oldest;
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
