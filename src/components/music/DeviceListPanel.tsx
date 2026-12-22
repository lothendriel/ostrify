import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useDeviceLinkContext } from '@/contexts/deviceLinkContext';
import { Switch } from '@/components/ui/switch';
import { useAppContext } from '@/hooks/useAppContext';
import { getUserRelayUrls, normalizeRelayAddress } from '@/lib/appRelays';
import { isModeratorHubUser } from '@/lib/moderatorHub';
import { queryLibraryEventsSafe } from '@/lib/libraryQuery';
import { decryptDeviceEvent, forgetBrowser, SYNC_KEY_TAG, sendThisBrowserState } from '@/lib/deviceSyncActions';
import { partitionByAge, DEVICE_LIST_MAX_AGE_DAYS } from '@/lib/deviceListAge';
import { type DeviceChannelMessage } from '@/lib/deviceRtc';
import {
  DEVICE_SYNC_KIND,
  DEVICE_SYNC_PREFIX,
  type DeviceSnapshot,
  decodeSyncedSnapshot,
  encodeSnapshotForChannel,
  flushPlayerState,
  isQueueDTag,
  queueDTagFor,
  readBackup,
  readDeviceId,
  readLocalSnapshot,
  saveBackup,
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
  /** Relays that answered the list read. */
  answered: number;
  /** Relays that returned the newest copy. */
  newestOn: number;
  /** Relays that returned an older copy of this browser's snapshot. */
  olderOn: number;
}

/** A decrypted copy waiting for the user to confirm before it replaces this browser's state. */
interface PendingCopy {
  snapshot: DeviceSnapshot;
  sentAt: number;
  newerFound: boolean;
}

function formatWhen(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function dTagOf(event: NostrEvent): string {
  return event.tags.find(([name]) => name === 'd')?.[1] ?? '';
}

/** The batch ID of a send, if the event has one. Events from before the queue was split have none. */
function batchOf(event: NostrEvent): string | undefined {
  return event.tags.find(([name]) => name === 'batch')?.[1];
}

/** Counts shown to the user before they copy a state. */
function describeSnapshot(snapshot: DeviceSnapshot) {
  return {
    queue: Array.isArray(snapshot.player?.queue) ? snapshot.player.queue.length : 0,
    history: Array.isArray(snapshot.history) ? snapshot.history.length : 0,
    settings: Object.keys(snapshot.prefs).length + Object.keys(snapshot.app).length,
    theme: snapshot.app.theme ?? 'not set',
    relays: snapshot.app.appRelayMetadata?.relays.length ?? null,
  };
}

/**
 * The browsers on this account and the explicit sync actions. Snapshot sync is manual: nothing is sent
 * until the user presses a button. Live sync is the only background part, and only while its switch is on.
 *
 * Listing browsers never calls the signer: snapshots stay encrypted until the user presses Continue. Continue
 * reads the newest copy from every relay, decrypts it once, and asks for confirmation. Before anything is
 * replaced, this browser's current state is saved as a backup that can be restored.
 */
export function DeviceListPanel() {
  const { user } = useCurrentUser();
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<'send' | string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [pending, setPending] = useState<PendingCopy | null>(null);
  const [removing, setRemoving] = useState<DeviceEntry | null>(null);
  const [liveBusy, setLiveBusy] = useState(false);
  const [liveNotice, setLiveNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [showOlder, setShowOlder] = useState(false);
  /** Captured once, for the age cutoff when the list has not been fetched yet. */
  const [mountedAt] = useState(() => Math.floor(Date.now() / 1000));
  /** Mirrors `pending` so a second live snapshot can see one already waiting, even before a re-render. */
  const pendingRef = useRef<PendingCopy | null>(null);
  const liveReplyRef = useRef(false);
  useEffect(() => { pendingRef.current = pending; }, [pending]);
  const pubkey = user?.pubkey;
  const canUse = isModeratorHubUser(pubkey);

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
    enabled: canUse && !!pubkey && relays.length > 0,
    staleTime: Infinity,
    retry: false,
    queryFn: async ({ signal }): Promise<DeviceEntry[]> => {
      if (!pubkey) return [];
      const result = await queryLibraryEventsSafe(
        nostr,
        relays,
        [{ kinds: [DEVICE_SYNC_KIND], authors: [pubkey], limit: 100 }],
        AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      );
      const responded = new Set([
        ...result.completedRelays,
        ...Object.entries(result.eventsByRelay).filter(([, list]) => list.length > 0).map(([url]) => url),
      ]);

      // Keep only the newest snapshot per browser.
      const newest = new Map<string, NostrEvent>();
      for (const event of result.events) {
        const dTag = dTagOf(event);
        if (!dTag.startsWith(DEVICE_SYNC_PREFIX) || isQueueDTag(dTag)) continue;
        const current = newest.get(dTag);
        if (!current || event.created_at > current.created_at) newest.set(dTag, event);
      }
      return [...newest].map(([dTag, event]) => {
        const perRelay = Object.values(result.eventsByRelay).map(list => list.filter(item => dTagOf(item) === dTag));
        return {
          dTag,
          deviceId: dTag.slice(DEVICE_SYNC_PREFIX.length),
          createdAt: event.created_at,
          event,
          answered: responded.size,
          newestOn: perRelay.filter(list => list.some(item => item.id === event.id)).length,
          olderOn: perRelay.filter(list => list.some(item => item.id !== event.id)).length,
        };
      }).sort((a, b) => b.createdAt - a.createdAt);
    },
  });

  /**
   * Messages arriving over the live DataChannel. A received snapshot opens the same confirmation dialog
   * as the Nostr path; nothing replaces this browser's state until the user confirms. `done` is sent back
   * only after a snapshot was decoded and accepted into the dialog, so the sender is not told "received"
   * for a copy that was rejected or skipped. A request is answered with this browser's current state.
   */
  function handleLiveMessage(from: string, msg: DeviceChannelMessage) {
    // Live playback state, live-ask and claims belong to live device sync (useLiveDeviceSync), not to snapshots.
    if (msg.t === 'live' || msg.t === 'live-ask' || msg.t === 'claim') return;
    if (msg.t === 'done') {
      setLiveNotice({ tone: 'ok', text: 'The other browser received this browser’s state. Confirm the copy there to finish.' });
      return;
    }
    if (msg.t === 'request') {
      if (liveReplyRef.current || !user) return;
      liveReplyRef.current = true;
      setLiveBusy(true);
      setLiveNotice(null);
      void (async () => {
        try {
          flushPlayerState();
          const text = await encodeSnapshotForChannel(readLocalSnapshot(user.pubkey));
          if (text === null) {
            setLiveNotice({ tone: 'error', text: 'Your saved state is too large to send over the live connection, even compressed. Remove some queued tracks and try again.' });
            return;
          }
          const sent = await link.sendTo(from, { t: 'snapshot', body: text });
          if (!sent) {
            setLiveNotice({ tone: 'error', text: 'Could not send this browser’s state to the other browser.' });
            return;
          }
          setLiveNotice({ tone: 'ok', text: 'Sent this browser’s state to the other browser. Confirm the copy there to finish.' });
        } catch (error) {
          setLiveNotice({ tone: 'error', text: error instanceof Error ? error.message : 'Sending failed.' });
        } finally {
          liveReplyRef.current = false;
          setLiveBusy(false);
        }
      })();
      return;
    }
    void (async () => {
      const snapshot = await decodeSyncedSnapshot(msg.body);
      if (!snapshot) {
        setLiveNotice({ tone: 'error', text: 'The state sent over the live connection could not be read.' });
        return;
      }
      if (pendingRef.current) {
        setLiveNotice({ tone: 'error', text: 'A copy is already waiting for you to confirm. Confirm or dismiss it first, then ask the other browser to send again.' });
        return;
      }
      const copy = { snapshot, sentAt: Math.floor(Date.now() / 1000), newerFound: false };
      pendingRef.current = copy;
      setPending(copy);
      void link.sendTo(from, { t: 'done' });
    })();
  }

  const link = useDeviceLinkContext();
  // The link lives app-wide in DeviceLinkHost; subscribe this panel to the messages it cares about.
  const handleLiveMessageRef = useRef(handleLiveMessage);
  useEffect(() => {
    handleLiveMessageRef.current = handleLiveMessage;
  });
  const { subscribe, acquire } = link;
  useEffect(() => {
    if (!canUse) return;
    return subscribe((from, msg) => handleLiveMessageRef.current(from, msg));
  }, [subscribe, canUse]);
  // Keep the link open while this panel is visible, so Connect live works with Live sync off.
  useEffect(() => {
    if (!canUse) return;
    return acquire();
  }, [acquire, canUse]);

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

  /** Read the newest copy from every relay, then decrypt that one copy and ask the user to confirm. */
  const continueOn = async (entry: DeviceEntry) => {
    setBusy(entry.dTag);
    setNotice(null);
    try {
      const queueDTag = queueDTagFor(entry.dTag);
      const fresh = await queryLibraryEventsSafe(
        nostr,
        relays,
        [{ kinds: [DEVICE_SYNC_KIND], authors: [user.pubkey], '#d': [entry.dTag, queueDTag], limit: 40 }],
        AbortSignal.timeout(8000),
      );
      const newest = (events: NostrEvent[]) => events.reduce((best, event) => (event.created_at > best.created_at ? event : best));
      const settingsEvents = [entry.event, ...fresh.events.filter(event => dTagOf(event) === entry.dTag)];
      const chosen = newest(settingsEvents);

      // Decrypt only the chosen events, and only now. A signer that never answers becomes an error message.
      const readEvent = async (event: NostrEvent): Promise<DeviceSnapshot> => {
        const text = await decryptDeviceEvent(user, event);
        const snapshot = await decodeSyncedSnapshot(text);
        if (!snapshot) throw new Error('That browser’s saved state could not be read.');
        return snapshot;
      };

      // A single event holds the whole state. The two-event copies from an earlier build pair up by batch ID.
      const batch = batchOf(chosen);
      const isTwoEventCopy = batch !== undefined && !chosen.tags.some(([name]) => name === SYNC_KEY_TAG);
      let snapshot: DeviceSnapshot;
      if (!isTwoEventCopy) {
        snapshot = await readEvent(chosen);
      } else {
        // Pair the settings with the queue from the same send. A queue that is not on these relays yet, or
        // belongs to a different send, is not copied, so the settings are never applied without their queue.
        const queueEvents = fresh.events.filter(event => dTagOf(event) === queueDTag && batchOf(event) === batch);
        if (queueEvents.length === 0) {
          throw new Error('The queue from that browser’s latest send is not on these relays yet. Try Refresh, or send again from that browser.');
        }
        const settings = await readEvent(chosen);
        const queue = await readEvent(newest(queueEvents));
        snapshot = { v: 1, app: settings.app, prefs: settings.prefs, player: queue.player, history: queue.history, ...(settings.relayAuth ? { relayAuth: settings.relayAuth } : {}) };
      }
      setPending({ snapshot, sentAt: chosen.created_at, newerFound: chosen.created_at > entry.createdAt });
    } catch (error) {
      setNotice({ tone: 'error', text: error instanceof Error ? error.message : 'Could not copy that state.' });
    } finally {
      setBusy(null);
    }
  };

  /**
   * Replace this browser's state with a copy. The current state is saved as the backup first, and nothing is
   * replaced if that backup cannot be saved. Returns an error message, or null once the page is reloading.
   */
  const applyCopy = (snapshot: DeviceSnapshot): string | null => {
    flushPlayerState();
    if (!saveBackup(user.pubkey, readLocalSnapshot(user.pubkey))) {
      return 'Could not save a backup of this browser’s current state, so nothing was changed.';
    }
    try {
      // Guard the unloading player so its old queue cannot be saved over the copy, then reload to apply it.
      setApplyingRevision(Date.now());
      writeLocalSnapshot(user.pubkey, snapshot);
    } catch {
      setApplyingRevision(null);
      return 'Could not finish copying. Use Restore backup to return this browser to its previous state.';
    }
    window.location.reload();
    return null;
  };

  /** Swap the backup with this browser's current state. Restoring again undoes the restore. */
  const restoreBackup = () => {
    const backup = readBackup(user.pubkey);
    if (!backup) {
      setNotice({ tone: 'error', text: 'No backup is saved in this browser.' });
      return;
    }
    const error = applyCopy(backup.snapshot);
    if (error) setNotice({ tone: 'error', text: error });
  };

  const confirmCopy = () => {
    if (!pending) return;
    const error = applyCopy(pending.snapshot);
    setPending(null);
    if (error) setNotice({ tone: 'error', text: error });
  };

  /** Ask the relays to delete another browser's snapshot. The list is re-read afterwards. */
  const remove = async (entry: DeviceEntry) => {
    setBusy(`remove:${entry.dTag}`);
    setNotice(null);
    try {
      const result = await forgetBrowser(user, nostr, relays, { dTag: entry.dTag, eventId: entry.event.id, createdAt: entry.createdAt });
      if (result.ok) {
        setNotice({ tone: 'ok', text: `Removal requested from ${result.accepted} of ${result.total} relays. Relays that ignore the request may still list this browser.` });
      } else {
        setNotice({ tone: 'error', text: result.reason });
      }
      await queryClient.invalidateQueries({ queryKey: ['device-sync-list', pubkey ?? ''] });
    } catch (error) {
      setNotice({ tone: 'error', text: error instanceof Error ? error.message : 'Could not remove that browser.' });
    } finally {
      setBusy(null);
    }
  };

  /** Send this browser's state over the open live channel. The other browser asks before replacing its own state. */
  const sendLive = async () => {
    setLiveBusy(true);
    setLiveNotice(null);
    try {
      flushPlayerState();
      const text = await encodeSnapshotForChannel(readLocalSnapshot(user.pubkey));
      if (text === null) {
        setLiveNotice({ tone: 'error', text: 'Your saved state is too large to send over the live connection, even compressed. Remove some queued tracks and try again.' });
        return;
      }
      const sent = await link.send({ t: 'snapshot', body: text });
      if (sent === 0) {
        setLiveNotice({ tone: 'error', text: 'No connected browser could take it. Press Connect live again.' });
        return;
      }
      setLiveNotice({ tone: 'ok', text: 'Sent over the live connection. Confirm the copy on the other browser.' });
    } catch (error) {
      setLiveNotice({ tone: 'error', text: error instanceof Error ? error.message : 'Sending failed.' });
    } finally {
      setLiveBusy(false);
    }
  };

  /** Ask the other browser for its state over the open live channel. */
  const requestLive = async () => {
    setLiveBusy(true);
    setLiveNotice(null);
    try {
      const sent = await link.send({ t: 'request' });
      if (sent === 0) {
        setLiveNotice({ tone: 'error', text: 'No connected browser could take the request. Press Connect live again.' });
        return;
      }
      setLiveNotice({ tone: 'ok', text: 'Asked the other browser for its state. Confirm the copy here when it arrives.' });
    } catch (error) {
      setLiveNotice({ tone: 'error', text: error instanceof Error ? error.message : 'Request failed.' });
    } finally {
      setLiveBusy(false);
    }
  };

  const entries = query.data ?? [];
  const ageNow = query.dataUpdatedAt ? Math.floor(query.dataUpdatedAt / 1000) : mountedAt;
  const { recent: recentEntries, older: olderEntries } = partitionByAge(entries, ageNow);
  const backup = readBackup(user.pubkey);
  const pendingSummary = pending ? describeSnapshot(pending.snapshot) : null;

  const renderEntry = (entry: DeviceEntry) => {
    const isThisBrowser = entry.deviceId === ownId;
    const local = isThisBrowser ? describeSnapshot(readLocalSnapshot(user.pubkey)) : null;
    return (
      <li key={entry.dTag} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 p-3">
        <div className="min-w-0">
          <p className="font-medium">{isThisBrowser ? 'This browser' : 'Another browser'}</p>
          <p className="text-xs text-muted-foreground">Sent {formatWhen(entry.createdAt)}</p>
          {local && <p className="text-xs text-muted-foreground">{local.queue} in queue, {local.settings} settings</p>}
          {entry.answered > 0 && <p className="text-xs text-muted-foreground">Newest copy on {entry.newestOn} of {entry.answered} relays</p>}
          {entry.olderOn > 0 && <p className="text-xs text-muted-foreground">Some relays have an older copy. Continue uses the newest one found.</p>}
        </div>
        {!isThisBrowser && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={busy !== null || pending !== null} onClick={() => void continueOn(entry)}>
              {busy === entry.dTag ? 'Reading…' : 'Continue on this browser'}
            </Button>
            <Button variant="ghost" size="sm" disabled={busy !== null || pending !== null} onClick={() => setRemoving(entry)}>
              {busy === `remove:${entry.dTag}` ? 'Removing…' : 'Remove'}
            </Button>
          </div>
        )}
      </li>
    );
  };

  return (
    <div className="space-y-4">
      <div className="space-y-2 rounded-lg border border-border/60 p-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="font-medium">Live connection</p>
            <p className="text-xs text-muted-foreground">
              {link.status === 'connected'
                ? `Connected to ${link.peers.length} other browser${link.peers.length === 1 ? '' : 's'}. Either side can send or request its state.`
                : link.status === 'connecting'
                  ? 'Looking for another browser on this account…'
                  : 'Open this page on both browsers, then press Connect live on one of them. State goes straight from one browser to the other.'}
            </p>
          </div>
          {link.status === 'connected' ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => void requestLive()} disabled={liveBusy || pending !== null}>
                {liveBusy ? 'Working…' : 'Request other browser’s state'}
              </Button>
              <Button size="sm" onClick={() => void sendLive()} disabled={liveBusy || pending !== null}>
                {liveBusy ? 'Working…' : 'Send over live connection'}
              </Button>
            </div>
          ) : link.status === 'connecting' ? (
            <Button variant="outline" size="sm" onClick={link.cancel}>
              Cancel
            </Button>
          ) : (
            <Button variant="outline" size="sm" onClick={link.connect} disabled={relays.length === 0}>
              Connect live
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/40 pt-2">
          <div className="min-w-0">
            <label htmlFor="device-live-sync" className="font-medium">Live sync</label>
            <p className="text-xs text-muted-foreground">
              One device plays and the others stay in step: play, pause, seek, track changes and queue edits apply as they happen. Pick the playing device from the chip above the player bar. Turn it on in both browsers; while it is on, this browser keeps the live connection open and listens for requests from your other browsers.
            </p>
          </div>
          <Switch id="device-live-sync" checked={link.liveSync} onCheckedChange={link.setLiveSync} aria-label="Live sync" />
        </div>
        {liveNotice && (
          <p role={liveNotice.tone === 'error' ? 'alert' : 'status'} className={liveNotice.tone === 'error' ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>
            {liveNotice.text}
          </p>
        )}
      </div>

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
              recentEntries.length === 0 ? 'No recent browsers found.' : `${recentEntries.length} browser${recentEntries.length === 1 ? '' : 's'} found.`}
        </p>
        <Button variant="outline" size="sm" onClick={() => void query.refetch()} disabled={query.isFetching}>
          {query.isFetching ? 'Refreshing…' : 'Refresh'}
        </Button>
      </div>

      <ul className="space-y-2">
        {recentEntries.map(renderEntry)}
      </ul>

      {olderEntries.length > 0 && (
        <div className="space-y-2">
          <Button variant="ghost" size="sm" onClick={() => setShowOlder(value => !value)} aria-expanded={showOlder}>
            {showOlder ? 'Hide' : 'Show'} older browsers · {olderEntries.length}
          </Button>
          {showOlder && (
            <>
              <p className="text-xs text-muted-foreground">Not synced in the last {DEVICE_LIST_MAX_AGE_DAYS} days.</p>
              <ul className="space-y-2">
                {olderEntries.map(renderEntry)}
              </ul>
            </>
          )}
        </div>
      )}

      {backup && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-border p-3">
          <div className="min-w-0">
            <p className="font-medium">Backup</p>
            <p className="text-xs text-muted-foreground">
              This browser’s state from {formatWhen(backup.savedAt)}, saved before the last copy. Restoring swaps it with the current state.
            </p>
          </div>
          <Button variant="outline" size="sm" disabled={busy !== null || pending !== null} onClick={restoreBackup}>
            Restore backup
          </Button>
        </div>
      )}

      <AlertDialog open={removing !== null} onOpenChange={open => { if (!open) setRemoving(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this browser from the list?</AlertDialogTitle>
            <AlertDialogDescription>
              This asks your relays to delete the state that browser sent, so it stops appearing here. Relays that ignore the request may keep it.
              If that browser is still in use, it will be listed again the next time it sends its state.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const target = removing;
                setRemoving(null);
                if (target) void remove(target);
              }}
            >
              Remove browser
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={pending !== null} onOpenChange={open => { if (!open) setPending(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Copy another browser’s state?</AlertDialogTitle>
            <AlertDialogDescription>
              This replaces this browser’s queue, history and settings with the copy sent {pending ? formatWhen(pending.sentAt) : ''}.
              This browser’s current state is saved as a backup first.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {pendingSummary && (
            <ul className="space-y-1 text-sm">
              <li>Queue: {pendingSummary.queue} track{pendingSummary.queue === 1 ? '' : 's'}</li>
              <li>History: {pendingSummary.history} item{pendingSummary.history === 1 ? '' : 's'}</li>
              <li>Settings: {pendingSummary.settings}</li>
              <li>Theme: {pendingSummary.theme}</li>
              {pendingSummary.relays !== null && <li>Ostrify relays: {pendingSummary.relays}</li>}
            </ul>
          )}
          {pending?.newerFound && (
            <p className="text-sm text-muted-foreground">A newer copy was found on your relays after the list loaded. This is the newest copy.</p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmCopy}>Replace this browser’s state</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
