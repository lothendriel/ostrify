import { useEffect, useRef } from 'react';
import { useNostr } from '@nostrify/react';
import { useLocation } from 'react-router-dom';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAppContext } from '@/hooks/useAppContext';
import type { AppConfig } from '@/contexts/AppContext';
import { getUserRelayUrls, normalizeRelayAddress } from '@/lib/appRelays';
import { newestEventForCoordinate, nextLibraryTimestamp, queryLibraryEventsSafe } from '@/lib/libraryQuery';
import { hasRealState, mayPublish } from '@/lib/deviceSyncPolicy';
import {
  DEVICE_SYNC_ALT,
  DEVICE_SYNC_KIND,
  DEVICE_SYNC_PREFIX,
  clearStaleApplyingFlag,
  parseSnapshot,
  setApplyingRevision,
  writeLocalSnapshot,
  describeLocalState,
  deviceSnapshotId,
  writeHeartbeat,
  isDeviceSyncApplying,
  readDeviceId,
  readLocalSnapshot,
  serializeSnapshot,
  snapshotFingerprint,
  writeSyncStatus,
  type DeviceSnapshot,
} from '@/lib/deviceSync';

/** Local changes are published this long after the last change, so a burst of skips makes one signed event. */
const PUSH_DELAY_MS = 20_000;
/** How often this device checks for local changes. */
const CHECK_INTERVAL_MS = 10_000;

function syncRelays(config: AppConfig, pubkey: string): string[] {
  const excluded = new Set([...config.excludedUserRelays.read, ...config.excludedUserRelays.write].map(normalizeRelayAddress));
  const app = config.relayMetadata.relays
    .filter(relay => relay.write && !excluded.has(normalizeRelayAddress(relay.url)))
    .map(relay => relay.url);
  const own = getUserRelayUrls(config.userRelayMetadata, config.userRelayPubkey, pubkey, 'write', config.excludedUserRelays, 'both');
  return [...new Set([...app, ...own])].sort();
}

/**
 * Publishes this browser's settings and playback to the account's relays, so other devices can see them.
 *
 * Each browser writes only its own snapshot (see deviceSync.ts), so two browsers on one account never overwrite
 * each other. Nothing is applied automatically. Taking another device's state is an explicit action, handled
 * by the device list in Settings. Changes are published after a short quiet period, so a burst of skips makes
 * one signed event.
 */
export function useDeviceSync(): void {
  const { user } = useCurrentUser();
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const pubkey = user?.pubkey;
  const { pathname } = useLocation();
  const onSettings = pathname === '/settings';
  const relays = pubkey ? syncRelays(config, pubkey) : [];
  const relayKey = relays.join('|');

  // Refs let the long-running loop read the latest pool and relays without restarting.
  const latest = useRef({ nostr, relays });
  latest.current = { nostr, relays };

  useEffect(() => {
    // Sync runs only on the Settings page, when someone is looking to link or compare browsers. Elsewhere it
    // does nothing: no publishing, no signing, no decrypting, so ordinary listening never prompts the signer.
    if (!pubkey || !onSettings) return;
    // Record that the sync started for this account, even if it cannot run. A blank status then means the
    // sync never started, not that it stopped silently after starting.
    writeSyncStatus(pubkey, { kind: 'waiting-for-state', at: Date.now() });
    if (!user?.signer.nip44) {
      // The signer cannot encrypt, so nothing can be synced. Say so instead of doing nothing.
      writeSyncStatus(pubkey, { kind: 'no-encryption', at: Date.now() });
      return;
    }
    const signer = user.signer;
    const owner = pubkey;
    clearStaleApplyingFlag();
    const dTag = deviceSnapshotId(readDeviceId());
    let cancelled = false;
    let lastPushedFingerprint: string | null = null;
    let pushTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingFingerprint: string | null = null;

    const publish = async (snapshot: DeviceSnapshot, fingerprint: string) => {
      const { nostr: pool, relays: targets } = latest.current;
      if (cancelled || isDeviceSyncApplying()) return;
      if (!targets.length) {
        writeSyncStatus(owner, { kind: 'failed', at: Date.now(), reason: 'No write relays are configured.' });
        return;
      }
      const text = serializeSnapshot(snapshot);
      if (text === null) {
        writeSyncStatus(owner, { kind: 'failed', at: Date.now(), reason: 'Your settings are too large to sync.' });
        return;
      }
      writeSyncStatus(owner, { kind: 'publishing', at: Date.now() });
      try {
        const content = await signer.nip44!.encrypt(owner, text);
        const createdAt = await nextLibraryTimestamp(0);
        const event = await signer.signEvent({
          kind: DEVICE_SYNC_KIND,
          content,
          created_at: createdAt,
          tags: [['d', dTag], ['alt', DEVICE_SYNC_ALT]],
        });
        if (event.pubkey !== owner) {
          writeSyncStatus(owner, { kind: 'failed', at: Date.now(), reason: 'Your signer returned a different account.' });
          return;
        }
        const outcomes = await Promise.allSettled(
          targets.map(relay => pool.relay(relay).event(event, { signal: AbortSignal.timeout(8000) })),
        );
        const accepted = outcomes.filter(outcome => outcome.status === 'fulfilled').length;
        if (!accepted) {
          writeSyncStatus(owner, { kind: 'failed', at: Date.now(), reason: 'No relay accepted the snapshot.' });
          return;
        }
        lastPushedFingerprint = fingerprint;
        writeSyncStatus(owner, { kind: 'published', at: Date.now(), accepted, total: targets.length });
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'Publishing failed.';
        writeSyncStatus(owner, { kind: 'failed', at: Date.now(), reason });
      }
    };

    const check = () => {
      writeHeartbeat(owner);
      const snapshot = readLocalSnapshot(owner);
      const hasState = hasRealState({
        queueLength: Array.isArray(snapshot.player?.queue) ? snapshot.player.queue.length : 0,
        historyLength: snapshot.history?.length ?? 0,
        settingCount: Object.keys(snapshot.prefs).length + Object.keys(snapshot.app).length,
      });
      if (!hasState) writeSyncStatus(owner, { kind: 'waiting-for-state', at: Date.now(), detail: describeLocalState(owner) });
      const allowed = mayPublish({
        // This browser only ever publishes its own snapshot, so there is nothing remote to read first.
        hasAppliedOnce: true,
        hasLocalState: hasRealState({
          queueLength: Array.isArray(snapshot.player?.queue) ? snapshot.player.queue.length : 0,
          historyLength: snapshot.history?.length ?? 0,
          settingCount: Object.keys(snapshot.prefs).length + Object.keys(snapshot.app).length,
        }),
        isApplying: isDeviceSyncApplying(),
      });
      if (cancelled || !allowed) return;
      const fingerprint = snapshotFingerprint(snapshot);
      if (fingerprint === lastPushedFingerprint) return;
      // Schedule a publish once per change. Restarting the timer on every check meant a publish never fired
      // while the state kept changing, so only schedule when nothing is already waiting for this content.
      if (pendingFingerprint === fingerprint) return;
      if (pushTimer) clearTimeout(pushTimer);
      pendingFingerprint = fingerprint;
      writeSyncStatus(owner, { kind: 'scheduled', at: Date.now() });
      pushTimer = setTimeout(() => {
        pendingFingerprint = null;
        void publish(snapshot, fingerprint);
      }, PUSH_DELAY_MS);
    };

    // A device with nothing of its own (for example, a newly linked phone) takes the newest snapshot from the
    // account's other browsers once, at startup. A device with real state is never changed without a choice.
    const adoptIfEmpty = async () => {
      const local = readLocalSnapshot(owner);
      const localHasState = hasRealState({
        queueLength: Array.isArray(local.player?.queue) ? local.player.queue.length : 0,
        historyLength: local.history?.length ?? 0,
        settingCount: Object.keys(local.prefs).length + Object.keys(local.app).length,
      });
      if (localHasState) return;
      const { nostr: pool, relays: targets } = latest.current;
      if (!targets.length) return;
      const result = await queryLibraryEventsSafe(
        pool,
        targets,
        [{ kinds: [DEVICE_SYNC_KIND], authors: [owner], limit: 50 }],
        AbortSignal.timeout(8000),
      );
      if (cancelled) return;
      const others = result.events
        .filter(event => {
          const eventTag = event.tags.find(([name]) => name === 'd')?.[1] ?? '';
          // Skip this browser's own snapshot; only adopt from other browsers.
          return eventTag.startsWith(DEVICE_SYNC_PREFIX) && eventTag !== dTag;
        })
        .sort((a, b) => b.created_at - a.created_at);
      const newest = others[0];
      if (!newest) return;
      const text = await signer.nip44!.decrypt(owner, newest.content).catch(() => null);
      const snapshot = text === null ? null : parseSnapshot(text);
      // Adopt only a snapshot with real state. Adopting an empty one would reload into the same empty state and
      // could repeat on every page load.
      if (!snapshot || cancelled) return;
      const hasState = hasRealState({
        queueLength: Array.isArray(snapshot.player?.queue) ? snapshot.player.queue.length : 0,
        historyLength: snapshot.history?.length ?? 0,
        settingCount: Object.keys(snapshot.prefs).length + Object.keys(snapshot.app).length,
      });
      if (!hasState) return;
      setApplyingRevision(newest.created_at);
      writeLocalSnapshot(owner, snapshot);
      writeSyncStatus(owner, { kind: 'waiting-for-state', at: Date.now(), detail: 'Took the newest state from another browser.' });
      window.location.reload();
    };

    void adoptIfEmpty();
    const checkTimer = setInterval(check, CHECK_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(checkTimer);
      if (pushTimer) clearTimeout(pushTimer);
    };
    // relayKey is the stable identity of the relay list; the refs above carry the live value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pubkey, user?.signer, relayKey, onSettings]);
}
