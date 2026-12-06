// TEMPORARY diagnostic for the Ostrify relay catalog count. Remove after the investigation.
import type { NostrEvent, NostrFilter, NPool } from '@nostrify/nostrify';
import { OSTRIFY_RELAY_URL } from '@/lib/appRelays';

interface RequestSummary {
  label: string;
  filter: string;
  outcome: string;
  received: number;
  uniqueIds: number;
  firstEventMs: number | null;
  ms: number;
  oldest: number | null;
  newest: number | null;
  events: NostrEvent[];
}

const TIMEOUT_MS = 60_000;
const MAX_PAGES = 50;
let running = false;

async function runRequest(nostr: NPool, label: string, filter: NostrFilter): Promise<RequestSummary> {
  const started = performance.now();
  const events: NostrEvent[] = [];
  let firstEventMs: number | null = null;
  let outcome = 'no terminal message';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    for await (const message of nostr.relay(OSTRIFY_RELAY_URL).req([filter], { signal: controller.signal })) {
      if (message[0] === 'EVENT') {
        if (firstEventMs === null) firstEventMs = Math.round(performance.now() - started);
        events.push(message[2]);
      } else if (message[0] === 'EOSE') {
        outcome = 'EOSE';
        break;
      } else if (message[0] === 'CLOSED') {
        outcome = `CLOSED: ${message[1]}`;
        break;
      }
    }
  } catch (error) {
    outcome = `error: ${String(error)}`;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
  const times = events.map(event => event.created_at);
  const summary: RequestSummary = {
    label,
    filter: JSON.stringify(filter),
    outcome,
    received: events.length,
    uniqueIds: new Set(events.map(event => event.id)).size,
    firstEventMs,
    ms: Math.round(performance.now() - started),
    oldest: times.length ? Math.min(...times) : null,
    newest: times.length ? Math.max(...times) : null,
    events,
  };
  console.info('[catalog-diagnostic]', { ...summary, events: undefined });
  return summary;
}

/** Check 1: how response time changes with page size, for kind 1. */
async function checkSpeedByPageSize(nostr: NPool): Promise<void> {
  console.info('[catalog-diagnostic] CHECK 1: kind 1 speed by page size');
  const rows: Omit<RequestSummary, 'events'>[] = [];
  for (const limit of [100, 250, 500]) {
    const result = await runRequest(nostr, `kind 1 limit ${limit}`, { kinds: [1], limit });
    const { events: _events, ...row } = result;
    rows.push(row);
  }
  console.table(rows);
}

/** Check 2: page kind 36787 at limit 100 with an `until` cursor and count unique IDs. */
async function checkPagedTotal(nostr: NPool): Promise<void> {
  console.info('[catalog-diagnostic] CHECK 2: kind 36787 paged at limit 100 (expected single-request total: 499)');
  const ids = new Set<string>();
  let until: number | undefined;
  let pages = 0;
  let stopReason = 'max pages reached';
  while (pages < MAX_PAGES) {
    const filter: NostrFilter = { kinds: [36787], limit: 100, ...(until !== undefined ? { until } : {}) };
    const page = await runRequest(nostr, `36787 page ${pages + 1}`, filter);
    pages++;
    if (page.outcome !== 'EOSE') { stopReason = `page ${pages} ${page.outcome}`; break; }
    const before = ids.size;
    for (const event of page.events) ids.add(event.id);
    if (page.received < 100) { stopReason = 'short page (end of data)'; break; }
    if (ids.size === before) { stopReason = 'page added no new IDs'; break; }
    // Keep the boundary second (inclusive) and dedupe, so no same-second events are skipped.
    if (page.oldest === null) { stopReason = 'no timestamps'; break; }
    until = page.oldest;
  }
  console.info('[catalog-diagnostic] CHECK 2 RESULT', { pages, uniqueIds: ids.size, stopReason, singleRequestTotalExpected: 499 });
}

/** Check 3: the same-second boundary queries, at limit 500. */
async function checkBoundary(nostr: NPool): Promise<void> {
  console.info('[catalog-diagnostic] CHECK 3: boundary queries at limit 500');
  const base = await runRequest(nostr, 'kind 1 boundary source', { kinds: [1], limit: 500 });
  const boundary = base.oldest;
  if (boundary === null) {
    console.info('[catalog-diagnostic] CHECK 3 skipped: no events to take a boundary from');
    return;
  }
  const sameSecond = base.events.filter(event => event.created_at === boundary).length;
  console.info('[catalog-diagnostic] events at boundary second', boundary, 'in the 500 result:', sameSecond);
  const rows = [
    await runRequest(nostr, `kind 1 since=until=${boundary}`, { kinds: [1], since: boundary, until: boundary, limit: 500 }),
    await runRequest(nostr, `kind 1 until=${boundary}`, { kinds: [1], until: boundary, limit: 500 }),
    await runRequest(nostr, `kind 1 window ${boundary - 1}..${boundary + 1}`, { kinds: [1], since: boundary - 1, until: boundary + 1, limit: 500 }),
  ].map(({ events: _events, ...row }) => row);
  console.table(rows);
}

/** Runs the three checks in sequence. Only one run can be active at a time. */
export async function runCatalogDiagnostic(nostr: NPool): Promise<void> {
  if (running) {
    console.info('[catalog-diagnostic] already running; ignoring click');
    return;
  }
  running = true;
  try {
    console.info('[catalog-diagnostic] starting against', OSTRIFY_RELAY_URL);
    await checkSpeedByPageSize(nostr);
    await checkPagedTotal(nostr);
    await checkBoundary(nostr);
    console.info('[catalog-diagnostic] finished. Copy every [catalog-diagnostic] line and the tables.');
  } finally {
    running = false;
  }
}
