import { useEffect, useState } from 'react';
import { Ban, Check, Circle, Clock, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAppContext } from '@/hooks/useAppContext';
import { relayKey, relayHealthSnapshot, onRelayHealthChange, resetRelayHealth, type RelayHealthEntry } from '@/lib/relayHealth';
import {
  blockOutboxRelay,
  onOutboxChange,
  outboxBlockedRelays,
  outboxUsageSnapshot,
  unblockOutboxRelay,
  type OutboxUsage,
} from '@/lib/outboxRelays';

type Tone = 'cooling' | 'failing' | 'blocked' | 'working' | 'unchecked';

interface RelayRow {
  key: string;
  url: string;
  source: string;
  health?: RelayHealthEntry;
  usage?: OutboxUsage;
  blocked: boolean;
  tone: Tone;
  label: string;
}

const TONE_ORDER: Record<Tone, number> = { cooling: 0, failing: 1, blocked: 2, working: 3, unchecked: 4 };

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
}

function buildRows(now: number, appRelayKeys: Set<string>): RelayRow[] {
  const health = relayHealthSnapshot();
  const usage = outboxUsageSnapshot();
  const blockedUrls = outboxBlockedRelays();
  const blockedByKey = new Map(blockedUrls.map(url => [relayKey(url), url]));
  const keys = new Set([...health.keys(), ...usage.keys(), ...blockedByKey.keys()]);

  return [...keys].map((key): RelayRow => {
    const entry = health.get(key);
    const use = usage.get(key);
    const blocked = blockedByKey.has(key);
    // Show the URL without a trailing slash; the stored URL is still used for connecting.
    const url = (use?.url ?? blockedByKey.get(key) ?? key).replace(/\/$/, '');
    const source = appRelayKeys.has(key) ? 'Ostrify relay' : use ? 'Author outbox relay' : 'Other';

    let tone: Tone = 'unchecked';
    let label = 'Not checked yet';
    if (blocked) {
      tone = 'blocked';
      label = 'Blocked for outbox lookups';
    } else if (entry && entry.cooldownUntil > now) {
      tone = 'cooling';
      label = `Cooling down until ${formatTime(entry.cooldownUntil)}`;
    } else if (entry && entry.failures > 0) {
      tone = 'failing';
      label = `Failing · ${entry.failures} in a row`;
    } else if (entry?.lastOkAt) {
      tone = 'working';
      label = 'Working';
    }
    return { key, url, source, health: entry, usage: use, blocked, tone, label };
  }).sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone] || a.url.localeCompare(b.url));
}

function ToneIcon({ tone }: { tone: Tone }) {
  const className = 'size-4 shrink-0';
  switch (tone) {
    case 'working':
      return <Check className={`${className} text-primary`} aria-hidden="true" />;
    case 'cooling':
      return <Clock className={`${className} text-amber-600 dark:text-amber-400`} aria-hidden="true" />;
    case 'failing':
      return <Circle className={`${className} fill-amber-500 text-amber-500`} aria-hidden="true" />;
    case 'blocked':
      return <Ban className={`${className} text-destructive`} aria-hidden="true" />;
    default:
      return <Circle className={`${className} text-muted-foreground`} aria-hidden="true" />;
  }
}

/**
 * Relay health and outbox usage on this device. Shows what Ostrify has learned while reading from
 * relays, lets the user reset a relay's failure history, and lets them block a relay for outbox lookups.
 */
export function RelayHealthPanel() {
  const { config } = useAppContext();
  const [now, setNow] = useState(() => Date.now());
  const [, setVersion] = useState(0);

  useEffect(() => {
    const bump = () => setVersion(value => value + 1);
    const unsubscribeHealth = onRelayHealthChange(bump);
    const unsubscribeOutbox = onOutboxChange(bump);
    // Cooldown times and "cooling down" states change with the clock, so refresh the view regularly.
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      unsubscribeHealth();
      unsubscribeOutbox();
      clearInterval(timer);
    };
  }, []);

  const appRelayKeys = new Set(config.appRelayMetadata.relays.map(relay => relayKey(relay.url)));
  const rows = buildRows(now, appRelayKeys);

  return (
    <div className="space-y-3 border-t pt-4">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">Relay health and outbox usage</h3>
        <p className="text-xs text-muted-foreground">
          Shows relays Ostrify has recently read from on this device. Cooling-down relays are queried last and never hold up results.
          Blocking a relay stops Ostrify from querying it when it looks up where people publish. It does not change your Ostrify relay list, your NIP-65 list, or the relays Ostrify reads from directly.
          Health and blocks are saved on this device. Usage counts are for this session only.
        </p>
      </div>

      {rows.length === 0 ? (
        <p className="rounded-md border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
          Relay health appears here after Ostrify reads from relays on this device.
        </p>
      ) : (
        <ul aria-label="Relay health and outbox usage" className="space-y-2">
          {rows.map(row => (
            <li key={row.key} className="space-y-2 rounded-md border bg-muted/20 px-3 py-2">
              <div className="flex min-w-0 items-center gap-3">
                <ToneIcon tone={row.tone} />
                <span className="min-w-0 flex-1 truncate font-mono text-xs" title={row.url}>{row.url}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{row.source}</span>
              </div>
              <p className="pl-7 text-xs" role="status">{row.label}</p>
              <p className="pl-7 text-xs text-muted-foreground">
                {row.health?.lastOkAt ? `Last success ${formatTime(row.health.lastOkAt)} · ` : ''}
                {row.usage
                  ? `Outbox lookups this session: ${row.usage.selections} · events: ${row.usage.events}`
                  : 'No outbox lookups this session'}
              </p>
              <div className="flex flex-wrap justify-end gap-2 pl-7">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!row.health}
                  onClick={() => resetRelayHealth(row.url)}
                  aria-label={`Reset health for ${row.url}`}
                >
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  Reset
                </Button>
                <Button
                  type="button"
                  variant={row.blocked ? 'secondary' : 'outline'}
                  size="sm"
                  aria-pressed={row.blocked}
                  onClick={() => row.blocked ? unblockOutboxRelay(row.url) : blockOutboxRelay(row.url)}
                  aria-label={row.blocked ? `Allow outbox lookups on ${row.url}` : `Block outbox lookups on ${row.url}`}
                >
                  <Ban className="size-3.5" aria-hidden="true" />
                  {row.blocked ? 'Allow for outbox' : 'Block for outbox'}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
