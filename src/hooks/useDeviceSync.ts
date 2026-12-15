import { useEffect, useRef } from 'react';
import { useNostr } from '@nostrify/react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAppContext } from '@/hooks/useAppContext';
import type { AppConfig } from '@/contexts/AppContext';
import { getUserRelayUrls, normalizeRelayAddress } from '@/lib/appRelays';
import { newestEventForCoordinate, nextLibraryTimestamp, queryLibraryEventsSafe } from '@/lib/libraryQuery';
import { decidePull, hasRealState, mayPublish } from '@/lib/deviceSyncPolicy';
import {
  DEVICE_SYNC_ALT,
  DEVICE_SYNC_ID,
  DEVICE_SYNC_KIND,
  isDeviceSyncApplying,
  parseSnapshot,
  readAppliedRevision,
  readLocalSnapshot,
  serializeSnapshot,
  setApplyingRevision,
  snapshotFingerprint,
  writeAppliedRevision,
  writeLocalSnapshot,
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
 * Keeps this account's settings and playback in step with its other devices.
 *
 * Each device publishes one encrypted replaceable event (NIP-78, kind 30078). The newest snapshot is pulled
 * when the account loads and every few minutes. A snapshot newer than this device's last applied revision is
 * written to local storage, and the page reloads so the player and settings start from it. Local changes are
 * published after a short quiet period, so rapid skips do not each become a signed event.
 */
export function useDeviceSync(): void {
  const { user } = useCurrentUser();
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const pubkey = user?.pubkey;
  const relays = pubkey ? syncRelays(config, pubkey) : [];
  const relayKey = relays.join('|');

  // Refs let the long-running loops below read the latest pool and relays without restarting.
  const latest = useRef({ nostr, relays });
  latest.current = { nostr, relays };

  useEffect(() => {
    if (!user?.signer.nip44 || !pubkey) return;
    const signer = user.signer;
    const owner = pubkey;
    // This page is a fresh load. Clear any guard left by a reload that began before the page did.
    setApplyingRevision(null);
    let cancelled = false;
    let lastPushedFingerprint: string | null = null;
    let pushTimer: ReturnType<typeof setTimeout> | undefined;
    // Local changes are not published until a startup pull has reached a relay. Otherwise a device whose
    // pull failed could publish its default state over a newer snapshot from another device.
    let pulled = false;

    const fetchLatest = async () => {
      const { nostr: pool, relays: targets } = latest.current;
      const result = await queryLibraryEventsSafe(
        pool,
        targets,
        [{ kinds: [DEVICE_SYNC_KIND], authors: [owner], '#d': [DEVICE_SYNC_ID], limit: 5 }],
        AbortSignal.timeout(8000),
      );
      return { result, event: newestEventForCoordinate(result.events, owner, DEVICE_SYNC_KIND, DEVICE_SYNC_ID) };
    };

    const pull = async () => {
      const { relays: targets } = latest.current;
      if (!targets.length || cancelled) return;
      let { result, event } = await fetchLatest();
      if (cancelled) return;
      // A relay can answer before a snapshot published moments ago is visible. Ask once more before
      // concluding that nothing exists, so an empty first answer does not publish over real data.
      if (!event && result.completedRelays.length > 0) {
        await new Promise(resolve => setTimeout(resolve, 2000));
        if (cancelled) return;
        ({ result, event } = await fetchLatest());
      }
      const local = readLocalSnapshot(owner);
      const outcome = decidePull({
        remoteCreatedAt: event?.created_at,
        appliedRevision: readAppliedRevision(owner),
        reachedRelays: result.completedRelays.length > 0,
        hasLocalState: hasRealState({
          queueLength: Array.isArray(local.player?.queue) ? local.player.queue.length : 0,
          historyLength: local.history?.length ?? 0,
          settingCount: Object.keys(local.prefs).length + Object.keys(local.app).length,
        }),
      });
      if (outcome.kind === 'unreachable') return;
      pulled = true;
      if (outcome.kind === 'publish-first') {
        lastPushedFingerprint = null;
        void publish(local, snapshotFingerprint(local));
        return;
      }
      if (outcome.kind !== 'apply' || !event) return;
      const text = await signer.nip44!.decrypt(owner, event.content).catch(() => null);
      if (cancelled || text === null) return;
      const snapshot = parseSnapshot(text);
      if (!snapshot) return;
      // Record the revision before writing, so a failed write cannot cause a reload loop.
      if (!writeAppliedRevision(owner, event.created_at)) return;
      setApplyingRevision(event.created_at);
      writeLocalSnapshot(owner, snapshot);
      // Applied at startup only. Reloading later would interrupt playback on this device.
      window.location.reload();
    };

    const publish = async (snapshot: DeviceSnapshot, fingerprint: string) => {
      const { nostr: pool, relays: targets } = latest.current;
      if (cancelled || !targets.length || isDeviceSyncApplying()) return;
      const text = serializeSnapshot(snapshot);
      if (text === null) return;
      try {
        // Never publish over a newer snapshot another device saved. Read the relays first. If a newer one is
        // there, a later pull applies it instead.
        const { event: remote } = await fetchLatest();
        if (cancelled) return;
        if (remote && remote.created_at > readAppliedRevision(owner)) return;
        const content = await signer.nip44!.encrypt(owner, text);
        const createdAt = await nextLibraryTimestamp(Math.max(readAppliedRevision(owner), remote?.created_at ?? 0));
        const event = await signer.signEvent({
          kind: DEVICE_SYNC_KIND,
          content,
          created_at: createdAt,
          tags: [['d', DEVICE_SYNC_ID], ['alt', DEVICE_SYNC_ALT]],
        });
        if (event.pubkey !== owner) return;
        const outcomes = await Promise.allSettled(
          targets.map(relay => pool.relay(relay).event(event, { signal: AbortSignal.timeout(8000) })),
        );
        if (!outcomes.some(outcome => outcome.status === 'fulfilled')) return;
        lastPushedFingerprint = fingerprint;
        writeAppliedRevision(owner, createdAt);
      } catch {
        // The next change retries. A failed publish never blocks playback.
      }
    };

    const check = () => {
      const snapshot = readLocalSnapshot(owner);
      const allowed = mayPublish({
        hasAppliedOnce: pulled,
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
      if (pushTimer) clearTimeout(pushTimer);
      pushTimer = setTimeout(() => void publish(snapshot, fingerprint), PUSH_DELAY_MS);
    };

    void pull();
    const checkTimer = setInterval(check, CHECK_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(checkTimer);
      if (pushTimer) clearTimeout(pushTimer);
    };
    // relayKey is the stable identity of the relay list; the refs above carry the live value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pubkey, user?.signer, relayKey]);
}
