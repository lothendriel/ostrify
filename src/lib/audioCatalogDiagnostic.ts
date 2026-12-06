// TEMPORARY diagnostic for the Ostrify relay catalog count. Remove after the investigation.
import type { NostrEvent, NostrFilter, NPool } from '@nostrify/nostrify';
import { OSTRIFY_RELAY_URL } from '@/lib/appRelays';

interface RequestSummary {
  label: string;
  filter: string;
  outcome: string;
  received: number;
  uniqueIds: number;
  ms: number;
  oldest: number | null;
  newest: number | null;
  events: NostrEvent[];
}

const LONG_TIMEOUT_MS = 60_000;

async function runRequest(nostr: NPool, label: string, filter: NostrFilter): Promise<RequestSummary> {
  const started = performance.now();
  const events: NostrEvent[] = [];
  let outcome = 'no terminal message';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LONG_TIMEOUT_MS);
  try {
    for await (const message of nostr.relay(OSTRIFY_RELAY_URL).req([filter], { signal: controller.signal })) {
      if (message[0] === 'EVENT') {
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
    ms: Math.round(performance.now() - started),
    oldest: times.length ? Math.min(...times) : null,
    newest: times.length ? Math.max(...times) : null,
    events,
  };
  console.info('[catalog-diagnostic]', { ...summary, events: undefined });
  return summary;
}

/** Runs a fixed set of relay queries and logs the results. Returns nothing the UI depends on. */
export async function runCatalogDiagnostic(nostr: NPool): Promise<void> {
  console.info('[catalog-diagnostic] starting against', OSTRIFY_RELAY_URL);

  // 1. Does a 2000 limit return more than 500 for kind 36787 (the one that stopped at 499)?
  const addr500 = await runRequest(nostr, 'kind 36787 limit 500', { kinds: [36787], limit: 500 });
  const addr2000 = await runRequest(nostr, 'kind 36787 limit 2000', { kinds: [36787], limit: 2000 });

  // 2. Kind 1 with a 2000 limit: is the relay capping at 1000 or honoring 2000?
  const kind1 = await runRequest(nostr, 'kind 1 limit 2000', { kinds: [1], limit: 2000 });

  // 3. Boundary check using a real timestamp from kind 1 results.
  const boundary = kind1.oldest;
  if (boundary !== null) {
    const eventsAtBoundary = kind1.events.filter(event => event.created_at === boundary).length;
    console.info('[catalog-diagnostic] kind 1 events at oldest second in the 2000 result:', eventsAtBoundary);
    await runRequest(nostr, `kind 1 equal since/until ${boundary}`, { kinds: [1], since: boundary, until: boundary, limit: 2000 });
    await runRequest(nostr, `kind 1 until ${boundary} (inclusive)`, { kinds: [1], until: boundary, limit: 2000 });
    await runRequest(nostr, `kind 1 window ${boundary - 1}..${boundary + 1}`, { kinds: [1], since: boundary - 1, until: boundary + 1, limit: 2000 });
  }

  console.table([addr500, addr2000, kind1].map(({ events: _events, ...row }) => row));
  console.info('[catalog-diagnostic] finished. Copy every [catalog-diagnostic] line.');
}
