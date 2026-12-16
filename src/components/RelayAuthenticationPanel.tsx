import { useMemo } from 'react';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useAppContext } from '@/hooks/useAppContext';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { normalizeRelayAddress } from '@/lib/appRelays';
import { normalizeRelayUrl } from '@/lib/outboxRelays';
import {
  setRelayAuthDefaultMode,
  setRelayAuthOverride,
  setRelayAuthProactive,
  useRelayAuthSettings,
  useRelayAuthStatusSnapshot,
  type RelayAuthMode,
  type RelayAuthStatusEntry,
  type RelayAuthStatusKind,
} from '@/lib/relayAuth';

const DEFAULT_MODE_LABELS: Record<RelayAuthMode, string> = {
  always: 'Always authenticate',
  ask: 'Ask every time',
  never: 'Never authenticate',
};

const SHORT_MODE_LABELS: Record<RelayAuthMode, string> = {
  always: 'Always',
  ask: 'Ask',
  never: 'Never',
};

const STATUS_LABELS: Record<RelayAuthStatusKind, string> = {
  requested: 'Requested',
  authenticated: 'Authenticated',
  declined: 'Declined',
  failed: 'Failed',
};

const STATUS_CLASSES: Record<RelayAuthStatusKind, string> = {
  requested: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  authenticated: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  declined: 'text-muted-foreground',
  failed: 'border-destructive/40 bg-destructive/10 text-destructive',
};

function formatRelayUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`;
  } catch {
    return url;
  }
}

function isMode(value: unknown): value is RelayAuthMode {
  return value === 'always' || value === 'ask' || value === 'never';
}

function StatusBadge({ entry }: { entry: RelayAuthStatusEntry }) {
  const label = STATUS_LABELS[entry.status];
  return (
    <Badge
      variant="outline"
      className={`px-1.5 py-0 text-[10px] ${STATUS_CLASSES[entry.status]}`}
      title={entry.reason}
      aria-label={entry.reason ? `${label}: ${entry.reason}` : label}
    >
      {label}
    </Badge>
  );
}

/**
 * Settings for NIP-42 relay authentication: the account default, the proactive answer switch,
 * per-relay overrides, and the outcome of authentication attempts during this session.
 */
export function RelayAuthenticationPanel() {
  const { config } = useAppContext();
  const { user } = useCurrentUser();
  const settings = useRelayAuthSettings(user?.pubkey);
  const statuses = useRelayAuthStatusSnapshot();

  const relays = useMemo(() => {
    const map = new Map<string, string>();
    const add = (url: string) => {
      const valid = normalizeRelayUrl(url);
      if (!valid) return;
      const key = normalizeRelayAddress(valid);
      if (!map.has(key)) map.set(key, valid);
    };
    for (const relay of config.appRelayMetadata.relays) add(relay.url);
    for (const relay of config.userRelayMetadata.relays) add(relay.url);
    for (const url of Object.keys(settings.overrides)) add(url);
    for (const url of statuses.keys()) add(url);
    return [...map.entries()].map(([key, url]) => ({ key, url }));
  }, [config.appRelayMetadata.relays, config.userRelayMetadata.relays, settings.overrides, statuses]);

  if (!user) {
    return (
      <p className="text-sm text-muted-foreground">
        Log in to choose how relays may authenticate you. Authentication choices apply to the
        signed-in account on this device.
      </p>
    );
  }

  const handleOverride = (url: string, value: string) => {
    if (value === 'default' || isMode(value)) setRelayAuthOverride(user.pubkey, url, value);
  };

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <Label htmlFor="relay-auth-default" className="text-sm font-medium">Default mode</Label>
        <Select
          value={settings.defaultMode}
          onValueChange={(value) => {
            if (isMode(value)) setRelayAuthDefaultMode(user.pubkey, value);
          }}
        >
          <SelectTrigger id="relay-auth-default" className="w-full max-w-xs" aria-describedby="relay-auth-default-description">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="always">{DEFAULT_MODE_LABELS.always}</SelectItem>
            <SelectItem value="ask">{DEFAULT_MODE_LABELS.ask}</SelectItem>
            <SelectItem value="never">{DEFAULT_MODE_LABELS.never}</SelectItem>
          </SelectContent>
        </Select>
        <p id="relay-auth-default-description" className="text-xs text-muted-foreground">
          When a relay asks for proof that you control your key (NIP-42), Ostrify can sign a one-time
          kind 22242 event for it. That shares your public key and the relay address, not your private
          key or content. Each relay can override this choice below.
        </p>
      </div>

      <div className="flex items-start gap-3">
        <Switch
          id="relay-auth-proactive"
          className="mt-0.5"
          checked={settings.proactive}
          onCheckedChange={(enabled) => setRelayAuthProactive(user.pubkey, enabled)}
          aria-describedby="relay-auth-proactive-description"
        />
        <div className="space-y-1">
          <label htmlFor="relay-auth-proactive" className="text-sm font-medium">
            Proactively authenticate to relays
          </label>
          <p id="relay-auth-proactive-description" className="text-xs text-muted-foreground">
            Authenticate to relays as soon as they send the authentication challenge. When off,
            Ostrify waits until a relay actually requires authentication for a request before asking
            or signing.
          </p>
        </div>
      </div>

      <div className="space-y-2">
        <div className="space-y-1">
          <h4 className="text-sm font-medium">Relay mode</h4>
          <p className="text-xs text-muted-foreground">
            Choose how Ostrify answers authentication for each relay. Status badges show what happened
            during this session on this device.
          </p>
        </div>
        {relays.length === 0 ? (
          <p className="rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground">
            Add a relay in the lists above to choose authentication for it.
          </p>
        ) : (
          <ul aria-label="Relay authentication modes" className="grid gap-2 sm:grid-cols-2">
            {relays.map(({ key, url }) => {
              const override = settings.overrides[key];
              const status = statuses.get(key);
              return (
                <li key={key} className="min-w-0 space-y-1.5 rounded-md border bg-muted/20 px-3 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-mono text-xs" title={url}>
                      {formatRelayUrl(url)}
                    </span>
                    {status && <StatusBadge entry={status} />}
                  </div>
                  <Select value={override ?? 'default'} onValueChange={(value) => handleOverride(url, value)}>
                    <SelectTrigger
                      size="sm"
                      className="h-8 w-full text-xs"
                      aria-label={`Authentication mode for ${url}`}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent align="end">
                      <SelectItem value="default">Default ({SHORT_MODE_LABELS[settings.defaultMode]})</SelectItem>
                      <SelectItem value="always">{DEFAULT_MODE_LABELS.always}</SelectItem>
                      <SelectItem value="ask">Ask every time</SelectItem>
                      <SelectItem value="never">Never authenticate</SelectItem>
                    </SelectContent>
                  </Select>
                  {status?.reason && (
                    <p className="text-[11px] leading-snug text-muted-foreground">{status.reason}</p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
