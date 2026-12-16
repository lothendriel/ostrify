import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAppContext } from '@/hooks/useAppContext';
import { getUserRelayUrls, normalizeRelayAddress } from '@/lib/appRelays';
import { queryLibraryEventsSafe } from '@/lib/libraryQuery';
import { sendThisBrowserState } from '@/lib/deviceSyncActions';
import {
  DEVICE_SYNC_KIND,
  DEVICE_SYNC_PREFIX,
  flushPlayerState,
  parseSnapshot,
  readDeviceId,
  readLocalSnapshot,
  setApplyingRevision,
  writeLocalSnapshot,
} from '@/lib/deviceSync';
import type { NostrEvent } from '@nostrify/nostrify';

/** A browser's published snapshot. The content stays encrypted until the user continues from it. */
interface DeviceEntry {
  dTag: string;
  deviceId: string;
  createdAt: number;
  event: NostrEvent;
}

/** How long a single signer decryption may take before it is treated as unavailable. */
const DECRYPT_TIMEOUT_MS = 30_000;

function formatWhen(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Reject after a time limit, so a signer that never answers cannot hold the page forever. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Your signer did not respond in time.')), ms);
    promise.then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); },
    );
  });
}

/**
 * The browsers on this account and the explicit sync actions. Nothing syncs in the background.
 *
 * Listing browsers never calls the signer: snapshots stay encrypted until the user presses Continue, so a
 * slow or unresponsive signer cannot leave the list stuck. Continuing decrypts that one snapshot and reloads.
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

  // Reads happen on open and on Refresh only, and never require the signer.
  const query = useQuery({
    queryKey: listKey,
    enabled: !!pubkey && relays.length > 0,
    staleTime: Infinity,
    retry: false,
    queryFn: async ({ signal }): Promise<DeviceEntry[]> => {
      if (!pubkey) return [];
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
      return [...newest].map(([dTag, event]) => ({
        dTag,
        deviceId: dTag.slice(DEVICE_SYNC_PREFIX.length),
        createdAt: event.created_at,
        event,
      })).sort((a, b) => b.createdAt - a.createdAt);
    },
  });

  if (!user) return <p className="text-sm text-muted-foreground">Log in to see your browsers.</p>;
  if (!user.signer.nip44) return <p role="alert" className="text-sm text-destructive">Your signer does not support encryption (NIP-44), so browsers cannot sync. Use a signer that supports NIP-44.</p>;

  const send = async () => {
    setBusy('send');
    setNotice(null);
    try {
      // Save the player's current queue first, so the snapshot is what is playing now, not what was last written.
      flushPlayerState();
      const result = await sendThisBrowserState(user, nostr, relays);
      if (result.ok) {
        setNotice({ tone: 'ok', text: `Sent ${result.queueLength} queued track${result.queueLength === 1 ? '' : 's'} and ${result.settingCount} settings. Accepted by ${result.accepted} of ${result.total} relays.` });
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

  const continueOn = async (entry: DeviceEntry) => {
    if (!pubkey) return;
    setBusy(entry.dTag);
    setNotice(null);
    try {
      // Only this one snapshot is decrypted, and only now. A signer that never answers becomes an error
      // message rather than a stuck button.
      const text = await withTimeout(user.signer.nip44!.decrypt(pubkey, entry.event.content), DECRYPT_TIMEOUT_MS);
      const snapshot = parseSnapshot(text);
      if (!snapshot) throw new Error('That browser’s saved state could not be read.');
      // Guard the unloading player so its old queue cannot be saved over the copy, then reload to apply it.
      setApplyingRevision(entry.createdAt);
      writeLocalSnapshot(pubkey, snapshot);
      window.location.reload();
    } catch (error) {
      setApplyingRevision(null);
      setBusy(null);
      setNotice({ tone: 'error', text: error instanceof Error ? error.message : 'Could not copy that state.' });
    }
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
          {query.isFetching ? 'Looking for browsers…' :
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
          const local = isThisBrowser ? readLocalSnapshot(pubkey!) : null;
          const queue = Array.isArray(local?.player?.queue) ? local.player.queue.length : 0;
          const settings = local ? Object.keys(local.prefs).length + Object.keys(local.app).length : 0;
          return (
            <li key={entry.dTag} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 p-3">
              <div className="min-w-0">
                <p className="font-medium">{isThisBrowser ? 'This browser' : 'Another browser'}</p>
                <p className="text-xs text-muted-foreground">Sent {formatWhen(entry.createdAt)}</p>
                {local && <p className="text-xs text-muted-foreground">{queue} in queue, {settings} settings</p>}
              </div>
              {!isThisBrowser && (
                <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => void continueOn(entry)}>
                  {busy === entry.dTag ? 'Continuing…' : 'Continue on this browser'}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
