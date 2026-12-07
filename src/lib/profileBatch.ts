/**
 * Batches kind 0 profile lookups. Components on the same screen ask for profiles at the same
 * moment; instead of one relay query per author, requests made within a short window share one
 * query with all their `authors`.
 */
import type { NostrEvent, NPool } from '@nostrify/nostrify';
import { newestEventForCoordinate } from '@/lib/libraryQuery';

/** How long to collect profile requests before sending them as one query. */
const BATCH_WINDOW_MS = 25;
/** Most authors in one query. Larger batches are split so relays don't reject them. */
const MAX_AUTHORS_PER_QUERY = 100;
const PROFILE_TIMEOUT_MS = 1500;

interface Pending {
  pubkey: string;
  resolve: (events: NostrEvent[]) => void;
  reject: (error: unknown) => void;
}

let pending: Pending[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

/** Send everything queued so far as one or more queries, then answer each waiting caller. */
async function flush(nostr: NPool): Promise<void> {
  const batch = pending;
  pending = [];
  timer = undefined;
  for (let index = 0; index < batch.length; index += MAX_AUTHORS_PER_QUERY) {
    const slice = batch.slice(index, index + MAX_AUTHORS_PER_QUERY);
    const authors = [...new Set(slice.map(request => request.pubkey))];
    try {
      const events = await nostr.query(
        // Room for several revisions per author, so the newest one is not cut off by the limit.
        [{ kinds: [0], authors, limit: Math.max(10, authors.length * 10) }],
        { signal: AbortSignal.timeout(PROFILE_TIMEOUT_MS) },
      );
      for (const request of slice) {
        // Each caller gets the events for its own pubkey, so they can apply the same newest-wins rule.
        request.resolve(events.filter(event => event.pubkey === request.pubkey));
      }
    } catch (error) {
      for (const request of slice) request.reject(error);
    }
  }
}

/**
 * Fetch kind 0 events for one pubkey, sharing a query with other requests made in the same window.
 * Resolves to the events for that pubkey, from which the caller picks the newest profile.
 */
export function fetchProfileEvents(nostr: NPool, pubkey: string): Promise<NostrEvent[]> {
  return new Promise((resolve, reject) => {
    pending.push({ pubkey, resolve, reject });
    if (!timer) timer = setTimeout(() => void flush(nostr), BATCH_WINDOW_MS);
  });
}

/** The newest kind 0 for a pubkey, or undefined when none came back. */
export function newestProfile(events: NostrEvent[], pubkey: string): NostrEvent | undefined {
  return newestEventForCoordinate(events, pubkey, 0);
}
