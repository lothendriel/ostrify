import { useEffect, useMemo, useState } from 'react';
import { Copy, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useToast } from '@/hooks/useToast';
import {
  SIGNER_LOG_ENABLED_EVENT,
  clearSignerLog,
  isAllowedSignerLogUser,
  isSignerLogEnabled,
  readSignerLog,
  setSignerLogEnabled,
  type SignerLogEntry,
} from '@/lib/signerDebug';

function entryLabel(entry: SignerLogEntry): string {
  const kind = entry.kind !== undefined ? ` · kind ${entry.kind}` : '';
  const relay = entry.relay ? ` · ${entry.relay}` : '';
  return `${entry.method}${kind}${relay}`;
}

function summarize(entries: SignerLogEntry[]): Array<{ label: string; count: number }> {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const key = entryLabel(entry);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count);
}

/** Allowlisted-only switch and viewer for the signer request log. */
export function SignerLogPanel() {
  const { user } = useCurrentUser();
  const { toast } = useToast();
  const allowed = isAllowedSignerLogUser(user?.pubkey);
  const [enabled, setEnabled] = useState(() => isSignerLogEnabled(user?.pubkey));
  const [entries, setEntries] = useState<SignerLogEntry[]>(() => readSignerLog());

  useEffect(() => {
    setEnabled(isSignerLogEnabled(user?.pubkey));
    setEntries(readSignerLog());
    const refresh = () => {
      setEnabled(isSignerLogEnabled(user?.pubkey));
      setEntries(readSignerLog());
    };
    window.addEventListener(SIGNER_LOG_ENABLED_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(SIGNER_LOG_ENABLED_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, [user?.pubkey]);

  useEffect(() => {
    if (!enabled) return;
    const timer = window.setInterval(() => setEntries(readSignerLog()), 1000);
    return () => window.clearInterval(timer);
  }, [enabled]);

  const summary = useMemo(() => summarize(entries), [entries]);
  const recent = useMemo(() => [...entries].reverse().slice(0, 100), [entries]);

  if (!allowed || !user) return null;

  const handleChange = (next: boolean) => {
    setSignerLogEnabled(user.pubkey, next);
    setEnabled(next);
    setEntries(readSignerLog());
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(readSignerLog(), null, 2));
      toast({ title: 'Signer log copied', description: `${readSignerLog().length} entries copied as JSON.` });
    } catch {
      toast({ title: 'Could not copy', description: 'Clipboard access is unavailable in this browser.', variant: 'destructive' });
    }
  };

  return (
    <section aria-labelledby="signer-log-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-card p-4 sm:p-5">
        <div className="space-y-1">
          <h3 id="signer-log-heading" className="font-semibold">Signer request log · allowlisted accounts only</h3>
          <p className="text-sm text-muted-foreground">
            Records each sign and decrypt request this browser makes (method, kind, caller file, relay for AUTH). No event content or message text is stored. Clearing or reloading starts a fresh log.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Switch id="signer-log-toggle" checked={enabled} onCheckedChange={handleChange} />
          <Label htmlFor="signer-log-toggle">{enabled ? 'On' : 'Off'}</Label>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={handleCopy} disabled={entries.length === 0}>
          <Copy className="mr-2 size-4" />Copy log
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => { clearSignerLog(); setEntries([]); }} disabled={entries.length === 0}>
          <Trash2 className="mr-2 size-4" />Clear
        </Button>
        <span className="text-sm text-muted-foreground" role="status">
          {entries.length.toLocaleString()} request{entries.length === 1 ? '' : 's'} recorded{!enabled && entries.length > 0 ? ' · recording off' : ''}
        </span>
      </div>

      {entries.length > 0 && (
        <div className="grid gap-4 lg:grid-cols-[0.8fr_1.2fr]">
          <article className="rounded-xl border border-border/60 bg-card p-4 sm:p-5">
            <h4 className="font-semibold">By request</h4>
            <ul className="mt-3 space-y-1.5 text-sm">
              {summary.map(item => (
                <li key={item.label} className="flex items-start justify-between gap-3">
                  <span className="min-w-0 break-words text-muted-foreground [overflow-wrap:anywhere]">{item.label}</span>
                  <span className="shrink-0 font-medium tabular-nums">{item.count.toLocaleString()}</span>
                </li>
              ))}
            </ul>
          </article>
          <article className="rounded-xl border border-border/60 bg-card p-4 sm:p-5">
            <h4 className="font-semibold">Recent requests</h4>
            <p className="text-xs text-muted-foreground">Newest first, up to 100 shown.</p>
            <ol className="mt-3 max-h-72 space-y-2 overflow-y-auto text-xs">
              {recent.map((entry, index) => (
                <li key={`${entry.at}-${index}`} className="border-b border-border/40 pb-2 last:border-0 last:pb-0">
                  <p className="font-medium">{entryLabel(entry)}</p>
                  <p className="text-muted-foreground">{entry.at.replace('T', ' ').replace('Z', ' UTC')} · {entry.source} · {entry.caller}</p>
                </li>
              ))}
            </ol>
          </article>
        </div>
      )}
    </section>
  );
}
