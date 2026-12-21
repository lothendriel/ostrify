/**
 * Batches kind 0 profile lookups. Components on the same screen ask for profiles at the same
 * moment; instead of one relay query per author, requests made within a short window share one
 * query with all their `authors`.
 */
import type { NostrEvent, NPool } from '@nostrify/nostrify';
import { newestEventForCoordinate } from '@/lib/libraryQuery';
import { outboxRelaysForCheck, relayListsForAuthors } from '@/lib/outboxRelays';

/** How long to collect profile requests before sending them as one query. */
const BATCH_WINDOW_MS = 25;
/** Most authors in one query. Larger batches are split so relays don't reject them. */
const MAX_AUTHORS_PER_QUERY = 50;
/** Most kind 0 events to request for a batch; many relays cap filters at 500. */
const MAX_PROFILE_LIMIT = 500;
/** Deadline for reading profiles from the given relays. */
const PROFILE_TIMEOUT_MS = 4000;
/** Deadline for looking up an author's NIP-65 write relays. */
const OUTBOX_LOOKUP_TIMEOUT_MS = 2500;
/** Deadline for reading profiles from an author's own write relays. */
const OUTBOX_QUERY_TIMEOUT_MS = 3000;

export interface ProfileFetchResult {
  /** Kind 0 events returned for this pubkey (possibly empty). */
  events: NostrEvent[];
  /** True when at least one relay answered the query. */
  answered: boolean;
  /** True when no relay answered before the deadline; an empty result is not trustworthy. */
  failed: boolean;
}

export interface ProfileFetchOptions {
  /** Relays to query. When omitted, the connection pool's routing is used. */
  readRelays?: string[];
  /** Also check the author's NIP-65 write relays when the read relays have no profile. Defaults to true. */
  outbox?: boolean;
  /** Deadline for reading from the given relays. */
  timeoutMs?: number;
}

interface Pending {
  pubkey: string;
  readRelays: string[];
  outbox: boolean;
  timeoutMs: number;
  resolve: (result: ProfileFetchResult) => void;
}

let pending: Pending[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

function sortedRelays(relays: string[] | undefined): string[] {
  return [...new Set((relays ?? []).map(url => url.trim()).filter(Boolean))].sort();
}

interface RelayResult {
  events: NostrEvent[];
  answered: boolean;
}

/**
 * Query every relay with the same filter and report whether any of them actually answered.
 * The pool's own query swallows timeouts and returns an empty array, which cannot be told apart
 * from "the profile does not exist"; querying relays individually and waiting for EOSE preserves
 * that distinction. Events received before a timeout are kept even if no relay finishes.
 */
async function queryProfileRelays(
  nostr: NPool,
  readRelays: string[],
  authors: string[],
  timeoutMs: number,
): Promise<RelayResult> {
  const filters = [{ kinds: [0], authors, limit: Math.min(MAX_PROFILE_LIMIT, Math.max(10, authors.length * 5)) }];
  const signal = AbortSignal.timeout(timeoutMs);
  if (!readRelays.length) {
    // Without an explicit relay list the pool decides where to send the query.
    const events = await nostr.query(filters, { signal }).catch(() => []);
    return { events, answered: !signal.aborted };
  }
  const results = await Promise.all(readRelays.map(async url => {
    const events: NostrEvent[] = [];
    let answered = false;
    try {
      for await (const message of nostr.relay(url).req(filters, { signal })) {
        if (message[0] === 'EVENT') {
          events.push(message[2]);
        } else if (message[0] === 'EOSE') {
          answered = true;
          break;
        }
      }
    } catch {
      // A timeout or disconnect is not an answer; keep events received before it.
    }
    return { events, answered };
  }));
  const byId = new Map<string, NostrEvent>();
  for (const result of results) {
    for (const event of result.events) byId.set(event.id, event);
  }
  return { events: [...byId.values()], answered: results.some(result => result.answered) };
}

async function queryOutboxProfiles(nostr: NPool, readRelays: string[], authors: string[]): Promise<NostrEvent[]> {
  if (!readRelays.length || !authors.length) return [];
  try {
    const lists = await relayListsForAuthors(nostr, readRelays, authors, AbortSignal.timeout(OUTBOX_LOOKUP_TIMEOUT_MS));
    const extraRelays = outboxRelaysForCheck(lists, readRelays);
    if (!extraRelays.length) return [];
    const { events } = await queryProfileRelays(nostr, extraRelays, authors, OUTBOX_QUERY_TIMEOUT_MS);
    return events;
  } catch {
    return [];
  }
}

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size));
  return chunks;
}

async function flushGroup(nostr: NPool, group: Pending[]): Promise<void> {
  const first = group[0];
  const readRelays = first.readRelays;
  const timeoutMs = first.timeoutMs;
  const authors = [...new Set(group.map(request => request.pubkey))];
  const slices = chunk(authors, MAX_AUTHORS_PER_QUERY);
  const results = await Promise.all(slices.map(slice => queryProfileRelays(nostr, readRelays, slice, timeoutMs)));

  const eventsByPubkey = new Map<string, NostrEvent[]>(authors.map(pubkey => [pubkey, []]));
  const answeredByPubkey = new Map<string, boolean>();
  slices.forEach((slice, index) => {
    for (const pubkey of slice) answeredByPubkey.set(pubkey, results[index].answered);
    for (const event of results[index].events) eventsByPubkey.get(event.pubkey)?.push(event);
  });

  if (first.outbox) {
    const unresolved = authors.filter(pubkey => answeredByPubkey.get(pubkey) && !eventsByPubkey.get(pubkey)?.length);
    if (unresolved.length) {
      const outboxEvents = await queryOutboxProfiles(nostr, readRelays, unresolved);
      for (const event of outboxEvents) eventsByPubkey.get(event.pubkey)?.push(event);
    }
  }

  for (const request of group) {
    const events = eventsByPubkey.get(request.pubkey) ?? [];
    const answered = answeredByPubkey.get(request.pubkey) ?? false;
    request.resolve({ events, answered, failed: !answered && events.length === 0 });
  }
}

/** Send everything queued so far as one or more queries, then answer each waiting caller. */
async function flush(nostr: NPool): Promise<void> {
  const batch = pending;
  pending = [];
  timer = undefined;

  // Requests made with different relay sets or settings run as separate batches.
  const groups = new Map<string, Pending[]>();
  for (const request of batch) {
    const key = `${request.timeoutMs}|${request.outbox ? '1' : '0'}|${request.readRelays.join('|')}`;
    const group = groups.get(key);
    if (group) group.push(request);
    else groups.set(key, [request]);
  }
  await Promise.all([...groups.values()].map(async group => {
    try {
      await flushGroup(nostr, group);
    } catch {
      for (const request of group) request.resolve({ events: [], answered: false, failed: true });
    }
  }));
}

/**
 * Fetch kind 0 events for one pubkey, sharing a query with other requests made in the same window.
 * Resolves to the events for that pubkey and whether any relay answered, so callers can tell
 * "this profile does not exist" apart from "the profile could not be loaded".
 */
export function fetchProfileEvents(nostr: NPool, pubkey: string, options: ProfileFetchOptions = {}): Promise<ProfileFetchResult> {
  return new Promise(resolve => {
    pending.push({
      pubkey,
      readRelays: sortedRelays(options.readRelays),
      outbox: options.outbox ?? true,
      timeoutMs: options.timeoutMs ?? PROFILE_TIMEOUT_MS,
      resolve,
    });
    if (!timer) timer = setTimeout(() => void flush(nostr), BATCH_WINDOW_MS);
  });
}

/** The newest kind 0 for a pubkey, or undefined when none came back. */
export function newestProfile(events: NostrEvent[], pubkey: string): NostrEvent | undefined {
  return newestEventForCoordinate(events, pubkey, 0);
}
