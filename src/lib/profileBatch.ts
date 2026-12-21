/**
 * Batches kind 0 profile lookups. Components on the same screen ask for profiles at the same
 * moment; instead of one relay query per author, requests made within a short window share one
 * query with all their `authors`.
 */
import type { NostrEvent, NostrFilter, NPool } from '@nostrify/nostrify';
import { newestEventForCoordinate } from '@/lib/libraryQuery';
import { outboxRelaysForCheck, writeRelaysFromRelayList } from '@/lib/outboxRelays';

/** How long to collect profile requests before sending them as one query. */
const BATCH_WINDOW_MS = 25;
/** Most authors in one query. Larger batches are split so relays don't reject them. */
const MAX_AUTHORS_PER_QUERY = 50;
/** Most kind 0 events to request for a batch; many relays cap filters at 500. */
const MAX_PROFILE_LIMIT = 500;
/** Deadline for the whole lookup, including the outbox stage. */
const PROFILE_TIMEOUT_MS = 4000;
/** After the first relay finishes, keep listening briefly for slower relays before returning. */
const PROFILE_EOSE_GRACE_MS = 300;
/** Longest share of the remaining budget spent looking up an author's NIP-65 write relays. */
const OUTBOX_LOOKUP_TIMEOUT_MS = 2500;
/** Longest share of the remaining budget spent reading profiles from an author's write relays. */
const OUTBOX_QUERY_TIMEOUT_MS = 3000;

export interface ProfileFetchResult {
  /** Kind 0 events returned for this pubkey (possibly empty). */
  events: NostrEvent[];
  /** True when at least one relay finished with EOSE (or the pool query finished). */
  answered: boolean;
  /** True when the lookup did not fully verify the profile (including explicit no relays). */
  failed: boolean;
  /** True only when every relay finished every required stage. */
  complete: boolean;
  /** Relays that finished every required stage with EOSE. */
  completedRelays: string[];
  /** Relays that did not finish before the grace period or deadline. */
  incompleteRelays: string[];
  /** Relays that errored or stayed silent until the hard deadline. */
  failedRelays: string[];
}

export interface ProfileFetchOptions {
  /** Relays to query. When omitted, the connection pool's routing is used. An explicit empty list fails closed. */
  readRelays?: string[];
  /** Also check the author's NIP-65 write relays when the read relays have no profile. Defaults to true. */
  outbox?: boolean;
  /** Deadline for the whole lookup, including the outbox stage. */
  timeoutMs?: number;
  /** Wait for every relay until the deadline instead of returning after a short EOSE grace period. */
  waitForAll?: boolean;
}

interface Pending {
  pubkey: string;
  readRelays: string[];
  usePoolRouting: boolean;
  outbox: boolean;
  timeoutMs: number;
  waitForAll: boolean;
  resolve: (result: ProfileFetchResult) => void;
}

let pending: Pending[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

function sortedRelays(relays: string[] | undefined): string[] {
  return [...new Set((relays ?? []).map(url => url.trim()).filter(Boolean))].sort();
}

interface RelayQueryResult {
  events: NostrEvent[];
  completedRelays: string[];
  incompleteRelays: string[];
  failedRelays: string[];
  complete: boolean;
  answered: boolean;
}

interface AuthorResult {
  events: NostrEvent[];
  completedRelays: string[];
  incompleteRelays: string[];
  failedRelays: string[];
  complete: boolean;
  answered: boolean;
}

function emptyRelayResult(complete = false, answered = false): RelayQueryResult {
  return { events: [], completedRelays: [], incompleteRelays: [], failedRelays: [], complete, answered };
}

function profileFilters(authors: string[]): NostrFilter[] {
  return [{ kinds: [0], authors, limit: Math.min(MAX_PROFILE_LIMIT, Math.max(10, authors.length * 5)) }];
}

function closeIterator<T>(iterator: AsyncIterator<T>): void {
  try {
    const result = iterator.return?.();
    if (result && typeof result.then === 'function') void result.catch(() => {});
  } catch {
    // Closing a cancelled subscription is best-effort.
  }
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    const error = signal.reason instanceof Error ? signal.reason : new Error('Aborted');
    return Promise.reject(error);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(value => {
      signal.removeEventListener('abort', onAbort);
      resolve(value);
    }, error => {
      signal.removeEventListener('abort', onAbort);
      reject(error);
    });
  });
}

/**
 * Query every relay with the same filters and report exact relay coverage. The pool's own query
 * swallows timeouts and cannot be told apart from "nothing exists"; querying relays individually
 * and waiting for EOSE preserves that distinction. Events received before a timeout are kept.
 * The query resolves early after the first EOSE plus a short grace period unless `waitForAll` is set.
 */
async function queryRelays(
  nostr: NPool,
  relays: string[],
  filters: NostrFilter[],
  timeoutMs: number,
  waitForAll: boolean,
): Promise<RelayQueryResult> {
  const targets = sortedRelays(relays);
  if (!targets.length || timeoutMs <= 0) return emptyRelayResult();
  if (filters.length === 0) return emptyRelayResult(true, true);

  const controller = new AbortController();
  const completed = new Set<string>();
  const errored = new Set<string>();
  const eventById = new Map<string, NostrEvent>();
  let deadlineHit = false;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;

  const startGraceTimer = () => {
    if (waitForAll || graceTimer || controller.signal.aborted) return;
    graceTimer = setTimeout(() => controller.abort(), Math.min(PROFILE_EOSE_GRACE_MS, timeoutMs));
  };
  const deadlineTimer = setTimeout(() => {
    deadlineHit = true;
    controller.abort();
  }, timeoutMs);

  try {
    await Promise.all(targets.map(async url => {
      let answered = false;
      let abortListener: (() => void) | undefined;
      const aborted = new Promise<'aborted'>(resolve => {
        if (controller.signal.aborted) resolve('aborted');
        else {
          abortListener = () => resolve('aborted');
          controller.signal.addEventListener('abort', abortListener, { once: true });
        }
      });

      try {
        const iterator = nostr.relay(url).req(filters, { signal: controller.signal })[Symbol.asyncIterator]();
        while (!controller.signal.aborted) {
          const next = iterator.next();
          const outcome = await Promise.race([
            next.then(value => ({ kind: 'next' as const, value })),
            aborted.then(() => ({ kind: 'aborted' as const })),
          ]);
          if (outcome.kind === 'aborted') {
            // If the relay ignores the abort signal, do not leave a rejected promise unhandled.
            void next.catch(() => {});
            closeIterator(iterator);
            return;
          }
          if (outcome.value.done) break;
          const message = outcome.value.value;
          if (message[0] === 'EVENT') {
            eventById.set(message[2].id, message[2]);
          } else if (message[0] === 'EOSE') {
            answered = true;
            completed.add(url);
            if (completed.size === targets.length) controller.abort();
            else startGraceTimer();
            break;
          }
        }
      } catch {
        if (!controller.signal.aborted) errored.add(url);
      } finally {
        if (abortListener) controller.signal.removeEventListener('abort', abortListener);
      }

      if (!answered && !controller.signal.aborted) {
        // The subscription ended without EOSE, so it did not answer the query.
        errored.add(url);
      }
    }));
  } finally {
    clearTimeout(deadlineTimer);
    if (graceTimer) clearTimeout(graceTimer);
  }

  const completedRelays = targets.filter(url => completed.has(url));
  const incompleteRelays = targets.filter(url => !completed.has(url));
  const failedRelays = incompleteRelays.filter(url => errored.has(url) || deadlineHit);
  return {
    events: [...eventById.values()],
    completedRelays,
    incompleteRelays,
    failedRelays,
    complete: incompleteRelays.length === 0,
    answered: completedRelays.length > 0,
  };
}

/** Pool routing fallback when no explicit relay list was supplied. */
async function queryPoolRouting(nostr: NPool, authors: string[], timeoutMs: number): Promise<RelayQueryResult> {
  if (timeoutMs <= 0) return emptyRelayResult();
  const controller = new AbortController();
  const deadlineTimer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const events = await raceWithAbort(nostr.query(profileFilters(authors), { signal: controller.signal }), controller.signal);
    return { events, completedRelays: [], incompleteRelays: [], failedRelays: [], complete: true, answered: true };
  } catch {
    return emptyRelayResult();
  } finally {
    clearTimeout(deadlineTimer);
  }
}

function mergeStage(coverage: AuthorResult, stage: RelayQueryResult): void {
  const stageCompleted = new Set(stage.completedRelays);
  // A relay has completed the lookup only if it finished every stage it took part in.
  // An earlier incomplete relay stays incomplete even when a later stage succeeds on it.
  const incomplete = new Set([...coverage.incompleteRelays, ...stage.incompleteRelays]);
  const completed = new Set([
    ...coverage.completedRelays,
    ...stageCompleted,
  ]);
  for (const url of incomplete) completed.delete(url);
  coverage.completedRelays = [...completed];
  coverage.incompleteRelays = [...incomplete];
  coverage.failedRelays = [...new Set([...coverage.failedRelays, ...stage.failedRelays])];
  coverage.complete = coverage.complete && stage.complete;
  coverage.answered = coverage.answered || stage.answered;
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
  const deadlineAt = Date.now() + timeoutMs;
  const authors = [...new Set(group.map(request => request.pubkey))];
  const slices = chunk(authors, MAX_AUTHORS_PER_QUERY);
  const remainingBudget = () => Math.max(0, deadlineAt - Date.now());
  const results = first.usePoolRouting
    ? await Promise.all(slices.map(slice => queryPoolRouting(nostr, slice, remainingBudget())))
    : await Promise.all(slices.map(slice => queryRelays(nostr, readRelays, profileFilters(slice), remainingBudget(), first.waitForAll)));

  const byAuthor = new Map<string, AuthorResult>();
  slices.forEach((slice, index) => {
    const result = results[index];
    for (const pubkey of slice) {
      byAuthor.set(pubkey, {
        events: [],
        completedRelays: [...result.completedRelays],
        incompleteRelays: [...result.incompleteRelays],
        failedRelays: [...result.failedRelays],
        complete: result.complete,
        answered: result.answered,
      });
    }
    for (const event of result.events) byAuthor.get(event.pubkey)?.events.push(event);
  });

  if (first.outbox && !first.usePoolRouting && readRelays.length) {
    const unresolved = authors.filter(pubkey => !(byAuthor.get(pubkey)?.events.length));
    if (unresolved.length) {
      const lookupBudget = Math.min(OUTBOX_LOOKUP_TIMEOUT_MS, remainingBudget());
      if (lookupBudget <= 0) {
        for (const pubkey of unresolved) {
          const coverage = byAuthor.get(pubkey);
          if (coverage) coverage.complete = false;
        }
      } else {
        const lookup = await queryRelays(
          nostr,
          readRelays,
          [{ kinds: [10002], authors: unresolved, limit: Math.min(MAX_PROFILE_LIMIT, Math.max(50, unresolved.length * 2)) }],
          lookupBudget,
          first.waitForAll,
        );
        const lists = Object.fromEntries(unresolved.map(author => [author, writeRelaysFromRelayList(lookup.events, author)]));
        const extraRelays = outboxRelaysForCheck(lists, readRelays);
        let extra: RelayQueryResult | undefined;
        if (extraRelays.length) {
          const extraBudget = Math.min(OUTBOX_QUERY_TIMEOUT_MS, remainingBudget());
          if (extraBudget > 0) {
            extra = await queryRelays(nostr, extraRelays, profileFilters(unresolved), extraBudget, first.waitForAll);
          }
        }
        for (const pubkey of unresolved) {
          const coverage = byAuthor.get(pubkey);
          if (!coverage) continue;
          mergeStage(coverage, lookup);
          if (extra) {
            mergeStage(coverage, extra);
            for (const event of extra.events) {
              if (event.pubkey === pubkey) coverage.events.push(event);
            }
          } else if (extraRelays.length) {
            // The outbox profile query ran out of budget and could not confirm anything.
            coverage.complete = false;
          }
        }
      }
    }
  }

  for (const request of group) {
    const coverage = byAuthor.get(request.pubkey);
    const events = coverage?.events ?? [];
    const complete = coverage?.complete ?? false;
    request.resolve({
      events,
      answered: coverage?.answered ?? false,
      failed: !complete,
      complete,
      completedRelays: coverage?.completedRelays ?? [],
      incompleteRelays: coverage?.incompleteRelays ?? [],
      failedRelays: coverage?.failedRelays ?? [],
    });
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
    const relayKey = request.usePoolRouting ? 'pool' : request.readRelays.join('|');
    const key = `${request.timeoutMs}|${request.outbox ? '1' : '0'}|${request.waitForAll ? '1' : '0'}|${relayKey}`;
    const group = groups.get(key);
    if (group) group.push(request);
    else groups.set(key, [request]);
  }
  await Promise.all([...groups.values()].map(async group => {
    try {
      await flushGroup(nostr, group);
    } catch {
      for (const request of group) {
        request.resolve({
          events: [],
          answered: false,
          failed: true,
          complete: false,
          completedRelays: [],
          incompleteRelays: [],
          failedRelays: [],
        });
      }
    }
  }));
}

/**
 * Fetch kind 0 events for one pubkey, sharing a query with other requests made in the same window.
 * Resolves to the events for that pubkey and full relay coverage, so callers can tell
 * "this profile does not exist" apart from "the profile could not be fully checked".
 */
export function fetchProfileEvents(nostr: NPool, pubkey: string, options: ProfileFetchOptions = {}): Promise<ProfileFetchResult> {
  return new Promise(resolve => {
    pending.push({
      pubkey,
      readRelays: sortedRelays(options.readRelays),
      usePoolRouting: options.readRelays === undefined,
      outbox: options.outbox ?? true,
      timeoutMs: options.timeoutMs ?? PROFILE_TIMEOUT_MS,
      waitForAll: options.waitForAll ?? false,
      resolve,
    });
    if (!timer) timer = setTimeout(() => void flush(nostr), BATCH_WINDOW_MS);
  });
}

/** The newest kind 0 for a pubkey, or undefined when none came back. */
export function newestProfile(events: NostrEvent[], pubkey: string): NostrEvent | undefined {
  return newestEventForCoordinate(events, pubkey, 0);
}
