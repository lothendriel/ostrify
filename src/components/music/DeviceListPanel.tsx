import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAppContext } from '@/hooks/useAppContext';
import { getUserRelayUrls, normalizeRelayAddress } from '@/lib/appRelays';
import { queryLibraryEventsSafe } from '@/lib/libraryQuery';
import { sendThisBrowserState, describeSnapshot } from '@/lib/deviceSyncActions';
import {
  DEVICE_SYNC_KIND,
  DEVICE_SYNC_PREFIX,
  parseSnapshot,
  readDeviceId,
  setApplyingRevision,
  writeLocalSnapshot,
  type DeviceSnapshot,
} from '@/lib/deviceSync';
import type { NostrEvent } from '@nostrify/nostrify';

interface DeviceEntry {
  dTag: string;
  deviceId: string;
  createdAt: number;
  snapshot: DeviceSnapshot;
}

function formatWhen(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/**
 * The browsers on this account and the explicit sync actions. Nothing runs in the background: a state is sent
 * only when "Send this browser's state" is pressed, and a browser's state is taken only when "Continue" is pressed.
 */
export function DeviceListPanel() {
  const { user } = useCurrentUser();
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<'send' | string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const pubkey = user?.pubkey;

  const excluded = new Set([...config.excludedUserRelays.read, ...config.excludedUserRelays.write].map(normalizeRelayAddress));
  const relays = [...new Set([
    ...config.relayMetadata.relays.filter(relay => relay.write && !excluded.has(normalizeRelayAddress(relay.url))).map(relay => relay.url),
    ...(pubkey ? getUserRelayUrls(config.userRelayMetadata, config.userRelayPubkey, pubkey, 'write', config.excludedUserRelays, 'both') : []),
  ])].sort();
  const ownId = readDeviceId();
  const listKey = ['device-sync-list', pubkey ?? '', relays.join('|')];

  // Reads happen only when the panel opens or when the user presses Refresh, never on a timer.
  const query = useQuery({
    queryKey: listKey,
    enabled: !!user?.signer.nip44 && !!pubkey && relays.length > 0,
    staleTime: Infinity,
    retry: false,
    queryFn: async ({ signal }): Promise<DeviceEntry[]> => {
      if (!user?.signer.nip44 || !pubkey) return [];
      const result = await queryLibraryEventsSafe(
        nostr,
        relays,
        [{ kinds: [DEVICE_SYNC_KIND], authors: [pubkey], limit: 50 }],
        AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      );
      // Keep only the newest snapshot per browser.
      const newest = new Map<string, NostrEvent>();
      for (const event of result.events) {
        const dTag = event.tags.find(([name]) => name === 'd')?.[1] ?? '';
        if (!dTag.startsWith(DEVICE_SYNC_PREFIX)) continue;
        const current = newest.get(dTag);
        if (!current || event.created_at > current.created_at) newest.set(dTag, event);
      }
      const entries: DeviceEntry[] = [];
      for (const [dTag, event] of newest) {
        const text = await user.signer.nip44.decrypt(pubkey, event.content).catch(() => null);
        const snapshot = text === null ? null : parseSnapshot(text);
        if (!snapshot) continue;
        entries.push({ dTag, deviceId: dTag.slice(DEVICE_SYNC_PREFIX.length), createdAt: event.created_at, snapshot });
      }
      return entries.sort((a, b) => b.createdAt - a.createdAt);
    },
  });

  if (!user) return <p className="text-sm text-muted-foreground">Log in to see your browsers.</p>;
  if (!user.signer.nip44) return <p role="alert" className="text-sm text-destructive">Your signer does not support encryption (NIP-44), so browsers cannot sync. Use a signer that supports NIP-44.</p>;

  const send = async () => {
    setBusy('send');
    setNotice(null);
    try {
      const result = await sendThisBrowserState(user, nostr, relays);
      if (result.ok) {
        setNotice({ tone: 'ok', text: `Sent. Accepted by ${result.accepted} of ${result.total} relays.` });
        await queryClient.invalidateQueries({ queryKey: ['device-sync-list', pubkey ?? ''] });
      } else {
        setNotice({ tone: 'error', text: result.reason });
      }
    } catch (error) {
      setNotice({ tone: 'error', text: error instanceof Error ? error.message : 'Sending failed.' });
    } finally {
      setBusy(null);
    }
  };

  const continueOn = (entry: DeviceEntry) => {
    if (!pubkey) return;
    // The copy takes effect after a reload. Guard the unloading player so it cannot save its old queue over it.
    setApplyingRevision(entry.createdAt);
    try {
      writeLocalSnapshot(pubkey, entry.snapshot);
    } catch {
      setApplyingRevision(null);
      setNotice({ tone: 'error', text: 'Could not copy that state into this browser. Check browser storage and try again.' });
      return;
    }
    window.location.reload();
  };

  const entries = query.data ?? [];

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Button onClick={() => void send()} disabled={busy !== null || relays.length === 0}>
          {busy === 'send' ? 'Sending…' : "Send this browser's state"}
        </Button>
        <p className="text-xs text-muted-foreground">
          Sends the queue, history and settings saved in this browser, once. Nothing is sent until you press this.
        </p>
        {notice && (
          <p role={notice.tone === 'error' ? 'alert' : 'status'} className={notice.tone === 'error' ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>
            {notice.text}
          </p>
        )}
      </div>

      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {query.isPending && query.fetchStatus !== 'idle' ? 'Looking for browsers…' :
            query.isError ? 'Could not load browsers. Try Refresh.' :
              entries.length === 0 ? 'No browsers found yet.' : `${entries.length} browser${entries.length === 1 ? '' : 's'} found.`}
        </p>
        <Button variant="outline" size="sm" onClick={() => void query.refetch()} disabled={query.isFetching}>
          {query.isFetching ? 'Refreshing…' : 'Refresh'}
        </Button>
      </div>

      <ul className="space-y-2">
        {entries.map(entry => {
          const isThisBrowser = entry.deviceId === ownId;
          return (
            <li key={entry.dTag} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 p-3">
              <div className="min-w-0">
                <p className="font-medium">{isThisBrowser ? 'This browser' : 'Another browser'}</p>
                <p className="text-xs text-muted-foreground">Sent {formatWhen(entry.createdAt)}</p>
                <p className="text-xs text-muted-foreground">{describeSnapshot(entry.snapshot)}</p>
              </div>
              {!isThisBrowser && (
                <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => continueOn(entry)}>
                  Continue on this browser
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
