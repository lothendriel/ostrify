import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAppContext } from '@/hooks/useAppContext';
import { getUserRelayUrls, normalizeRelayAddress } from '@/lib/appRelays';
import { queryLibraryEventsSafe } from '@/lib/libraryQuery';
import {
  DEVICE_SYNC_KIND,
  DEVICE_SYNC_PREFIX,
  parseSnapshot,
  readDeviceId,
  readHeartbeat,
  readSyncStatus,
  setApplyingRevision,
  subscribeSyncStatus,
  writeLocalSnapshot,
  type DeviceSnapshot,
  type SyncStep,
} from '@/lib/deviceSync';
import type { NostrEvent } from '@nostrify/nostrify';

interface DeviceEntry {
  dTag: string;
  deviceId: string;
  createdAt: number;
  snapshot: DeviceSnapshot;
}

function nowPlayingTitle(snapshot: DeviceSnapshot): string | undefined {
  const queue = Array.isArray(snapshot.player?.queue) ? snapshot.player.queue : [];
  const index = typeof snapshot.player?.index === 'number' ? snapshot.player.index : -1;
  const track = queue[index];
  if (!track || typeof track !== 'object' || !('title' in track) || typeof track.title !== 'string') return undefined;
  return track.title;
}

/** A plain-language account of this browser's last sync step, for the Settings page. */
function describeStatus(status: SyncStep | null): string {
  if (!status) return 'This browser has not tried to sync yet. Change something, like your theme or a song, then wait about 30 seconds.';
  switch (status.kind) {
    case 'no-encryption':
      return 'This browser cannot sync: your signer does not support encryption (NIP-44).';
    case 'waiting-for-state':
      return `Nothing to sync yet. ${status.detail ?? 'Play a song or change a setting to start.'}`;
    case 'scheduled':
      return 'Changes found. This browser will sync in about 20 seconds.';
    case 'publishing':
      return 'Syncing this browser…';
    case 'published':
      return `Last synced ${formatWhen(Math.floor(status.at / 1000))}, accepted by ${status.accepted} of ${status.total} relays.`;
    case 'failed':
      return `Sync failed: ${status.reason}`;
  }
}

function formatWhen(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/**
 * Lists the browsers on this account that have published their state, so the listener can see which one is
 * current and choose to continue from one. Nothing here changes this browser's state until a button is pressed.
 */
export function DeviceListPanel() {
  const { user } = useCurrentUser();
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [lastReadNote, setLastReadNote] = useState<string | null>(null);
  const pubkey = user?.pubkey;
  const excluded = new Set([...config.excludedUserRelays.read, ...config.excludedUserRelays.write].map(normalizeRelayAddress));
  const relays = [...new Set([
    ...config.relayMetadata.relays.filter(relay => relay.write && !excluded.has(normalizeRelayAddress(relay.url))).map(relay => relay.url),
    ...(pubkey ? getUserRelayUrls(config.userRelayMetadata, config.userRelayPubkey, pubkey, 'write', config.excludedUserRelays, 'both') : []),
  ])].sort();
  const ownId = readDeviceId();
  const queryClient = useQueryClient();
  const [, setTick] = useState(0);
  useEffect(() => subscribeSyncStatus(owner => {
    if (owner !== pubkey) return;
    setTick(value => value + 1);
    // A browser has just published, so the list should show it without a page refresh.
    void queryClient.invalidateQueries({ queryKey: ['device-sync-list', pubkey ?? ''] });
  }), [pubkey, queryClient]);
  // Re-read the saved status every two seconds while the panel is open, so the text can never be stale.
  useEffect(() => {
    const timer = setInterval(() => setTick(value => value + 1), 2000);
    return () => clearInterval(timer);
  }, []);

  const query = useQuery({
    queryKey: ['device-sync-list', pubkey ?? '', relays.join('|')],
    enabled: !!user?.signer.nip44 && !!pubkey && relays.length > 0,
    staleTime: 0,
    retry: false,
    queryFn: async ({ signal }): Promise<DeviceEntry[]> => {
      if (!user?.signer.nip44 || !pubkey) return [];
      const result = await queryLibraryEventsSafe(
        nostr,
        relays,
        [{ kinds: [DEVICE_SYNC_KIND], authors: [pubkey], limit: 50 }],
        AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      );
      // Keep only the newest snapshot per device.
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
        if (!snapshot) {
          // Report snapshots that exist but cannot be read, instead of hiding them.
          setLastReadNote(`A browser's snapshot was found but could not be decrypted or read (${dTag.slice(0, 40)}…).`);
          continue;
        }
        entries.push({ dTag, deviceId: dTag.slice(DEVICE_SYNC_PREFIX.length), createdAt: event.created_at, snapshot });
      }
      setLastReadNote(`Read ${result.events.length} sync event(s) from ${result.completedRelays.length} of ${relays.length} relays.`);
      return entries.sort((a, b) => b.createdAt - a.createdAt);
    },
  });

  if (!user) return <p className="text-sm text-muted-foreground">Log in to see your devices.</p>;
  if (!user.signer.nip44) return <p role="alert" className="text-sm text-destructive">Your signer does not support NIP-44 encryption, so this browser cannot sync. Use a signer that supports NIP-44, such as a current browser extension or Ostrify’s remote signer option.</p>;

  const continueOn = (entry: DeviceEntry) => {
    if (!pubkey) return;
    setBusy(entry.dTag);
    setMessage(null);
    try {
      // Stop the player from saving its old queue while the page unloads, or it overwrites the copy below.
      setApplyingRevision(entry.createdAt);
      writeLocalSnapshot(pubkey, entry.snapshot);
      window.location.reload();
    } catch {
      setBusy(null);
      setMessage('Could not copy that state to this browser. Check your browser storage and try again.');
    }
  };

  if (query.isPending) return <p role="status" className="text-sm text-muted-foreground">Looking for your devices…</p>;
  if (query.isError) return <p role="alert" className="text-sm text-destructive">Could not load your devices. Try again later.</p>;

  const entries = query.data ?? [];
  const status = pubkey ? readSyncStatus(pubkey) : null;
  const statusText = describeStatus(status);
  const heartbeat = pubkey ? readHeartbeat(pubkey) : null;
  const heartbeatText = heartbeat
    ? `Sync last checked at ${new Date(heartbeat).toLocaleTimeString()}.`
    : 'Sync has never checked in this browser. Reload the page once after the newest version is loaded.';

  return (
    <div className="space-y-3">
      {message && <p role="alert" className="text-sm text-destructive">{message}</p>}
      {lastReadNote && <p className="text-xs text-muted-foreground">{lastReadNote}</p>}
      <p role="status" className="text-sm text-muted-foreground">{statusText}</p>
      <p className="text-xs text-muted-foreground">{heartbeatText}</p>
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">{entries.length === 0 ? 'No browsers have synced yet.' : `${entries.length} browser${entries.length === 1 ? '' : 's'} found.`}</p>
        <Button variant="outline" size="sm" onClick={() => void query.refetch()} disabled={query.isFetching}>
          {query.isFetching ? 'Refreshing…' : 'Refresh'}
        </Button>
      </div>
      <ul className="space-y-2">
        {entries.map(entry => {
          const isThisBrowser = entry.deviceId === ownId;
          const title = nowPlayingTitle(entry.snapshot);
          return (
            <li key={entry.dTag} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 p-3">
              <div className="min-w-0">
                <p className="font-medium">{isThisBrowser ? 'This browser' : 'Another browser'}</p>
                <p className="text-xs text-muted-foreground">Last synced {formatWhen(entry.createdAt)}</p>
                <p className="text-xs text-muted-foreground truncate">{title ? `Playing: ${title}` : 'Nothing playing'}</p>
              </div>
              {!isThisBrowser && (
                <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => continueOn(entry)}>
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
