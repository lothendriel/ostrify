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
const MAX_PAGES = 100;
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

/** Check A: page kind 36787 to the true end, ignoring short pages. Expected single-request total: 499. */
async function checkPagedToEnd(nostr: NPool): Promise<void> {
  console.info('[catalog-diagnostic] CHECK A: kind 36787 paged to the end at limit 100 (single-request total was 499)');
  const ids = new Set<string>();
  const pageSizes: number[] = [];
  let until: number | undefined;
  let stopReason = 'max pages reached';
  for (let page = 1; page <= MAX_PAGES; page++) {
    const filter: NostrFilter = { kinds: [36787], limit: 100, ...(until !== undefined ? { until } : {}) };
    const result = await runRequest(nostr, `36787 page ${page}`, filter);
    if (result.outcome !== 'EOSE') { stopReason = `page ${page}: ${result.outcome}`; break; }
    pageSizes.push(result.received);
    if (result.received === 0) { stopReason = 'empty page (end of data)'; break; }
    const before = ids.size;
    for (const event of result.events) ids.add(event.id);
    if (ids.size === before) { stopReason = 'page added no new IDs (possible same-second cluster larger than the page)'; break; }
    if (result.oldest === null) { stopReason = 'no timestamps'; break; }
    // until is inclusive, so the next page repeats the boundary second; duplicates are removed by ID.
    until = result.oldest;
  }
  console.info('[catalog-diagnostic] CHECK A RESULT', { uniqueIds: ids.size, pages: pageSizes.length, pageSizes, stopReason, singleRequestTotal: 499 });
}

/** Check B: is `since` inclusive? Compare events at a known second under different windows. */
async function checkSinceInclusive(nostr: NPool): Promise<void> {
  console.info('[catalog-diagnostic] CHECK B: since inclusivity on kind 1');
  const base = await runRequest(nostr, 'kind 1 source', { kinds: [1], limit: 500 });
  const t = base.oldest;
  if (t === null) { console.info('[catalog-diagnostic] CHECK B skipped: no source events'); return; }
  const atT = base.events.filter(event => event.created_at === t).length;
  const rows = [
    await runRequest(nostr, `since=${t} until=${t + 1}`, { kinds: [1], since: t, until: t + 1, limit: 500 }),
    await runRequest(nostr, `since=${t + 1} until=${t + 1}`, { kinds: [1], since: t + 1, until: t + 1, limit: 500 }),
    await runRequest(nostr, `since=${t} until=${t}`, { kinds: [1], since: t, until: t, limit: 500 }),
  ].map(({ events: _events, ...row }) => row);
  console.info('[catalog-diagnostic] CHECK B expectations: events at second', t, 'in source =', atT, '(if since is inclusive, "since=t until=t+1" should include them)');
  console.table(rows);
}

/** Check C: repeat the 499 single-request total to confirm it is stable. */
async function checkRepeatSingle(nostr: NPool): Promise<void> {
  console.info('[catalog-diagnostic] CHECK C: kind 36787 single request at limit 500, repeated');
  for (let run = 1; run <= 2; run++) {
    const result = await runRequest(nostr, `36787 limit 500 run ${run}`, { kinds: [36787], limit: 500 });
    console.info('[catalog-diagnostic] CHECK C RESULT run', run, { uniqueIds: result.uniqueIds, received: result.received, outcome: result.outcome });
  }
}

/** Runs the checks in sequence. Only one run can be active at a time. */
export async function runCatalogDiagnostic(nostr: NPool): Promise<void> {
  if (running) {
    console.info('[catalog-diagnostic] already running; ignoring click');
    return;
  }
  running = true;
  try {
    console.info('[catalog-diagnostic] starting against', OSTRIFY_RELAY_URL);
    await checkPagedToEnd(nostr);
    await checkSinceInclusive(nostr);
    await checkRepeatSingle(nostr);
    console.info('[catalog-diagnostic] finished. Copy every [catalog-diagnostic] line and the tables.');
  } finally {
    running = false;
  }
}
