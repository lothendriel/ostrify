import type { NUser } from '@nostrify/react/login';
import type { NPool, NostrEvent } from '@nostrify/nostrify';
import { nextLibraryTimestamp } from '@/lib/libraryQuery';
import {
  DEVICE_SYNC_ALT,
  DEVICE_SYNC_KIND,
  type DeviceSnapshot,
  deviceSnapshotId,
  encodeSnapshotForSync,
  newBatchId,
  queueDTagFor,
  readDeviceId,
  readLocalSnapshot,
} from '@/lib/deviceSync';

export type SendResult =
  | { ok: true; accepted: number; total: number; queueLength: number; settingCount: number }
  | { ok: false; reason: string };

/** A signer that never answers must not leave "Sending…" on screen forever. */
const SIGNER_TIMEOUT_MS = 60_000;

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); },
    );
  });
}

/** Send one signed event to each relay. Returns how many accepted it. */
async function publishToRelays(nostr: NPool, event: NostrEvent, relays: string[]): Promise<number> {
  const outcomes = await Promise.allSettled(
    relays.map(relay => nostr.relay(relay).event(event, { signal: AbortSignal.timeout(8000) })),
  );
  return outcomes.filter(outcome => outcome.status === 'fulfilled').length;
}

export type ForgetResult =
  | { ok: true; accepted: number; total: number }
  | { ok: false; reason: string };

/**
 * Ask the relays to delete a browser's settings and queue events (NIP-09). The request names both snapshots by
 * their addresses and the settings event by its ID. Relays that ignore deletion requests may keep them.
 */
export async function forgetBrowser(
  user: NUser,
  nostr: NPool,
  relays: string[],
  target: { dTag: string; eventId: string; createdAt: number },
): Promise<ForgetResult> {
  if (relays.length === 0) return { ok: false, reason: 'No write relays are configured.' };

  const event = await withTimeout(
    user.signer.signEvent({
      kind: 5,
      content: '',
      // A deletion only removes events created at or before its own timestamp, so it must not be earlier.
      created_at: Math.max(Math.floor(Date.now() / 1000), target.createdAt),
      tags: [
        ['a', `${DEVICE_SYNC_KIND}:${user.pubkey}:${target.dTag}`],
        ['a', `${DEVICE_SYNC_KIND}:${user.pubkey}:${queueDTagFor(target.dTag)}`],
        ['e', target.eventId],
        ['k', String(DEVICE_SYNC_KIND)],
        ['alt', 'Request to delete an Ostrify browser sync snapshot'],
      ],
    }),
    SIGNER_TIMEOUT_MS,
    'Your signer did not respond in time. Try again.',
  );
  if (event.pubkey !== user.pubkey) return { ok: false, reason: 'Your signer returned a different account.' };

  const accepted = await publishToRelays(nostr, event, relays);
  if (accepted === 0) return { ok: false, reason: 'No relay accepted the removal request.' };
  return { ok: true, accepted, total: relays.length };
}

/** Encrypt a snapshot with the signer and sign it as a device sync event with the given `d` tag. */
async function signSnapshotEvent(
  user: NUser,
  snapshot: string,
  dTag: string,
  batch: string,
): Promise<NostrEvent> {
  if (!user.signer.nip44) throw new Error('Your signer cannot encrypt (NIP-44).');
  const content = await withTimeout(
    user.signer.nip44.encrypt(user.pubkey, snapshot),
    SIGNER_TIMEOUT_MS,
    'Your signer did not respond in time. Try again.',
  );
  const event = await withTimeout(
    user.signer.signEvent({
      kind: DEVICE_SYNC_KIND,
      content,
      created_at: await nextLibraryTimestamp(0),
      tags: [['d', dTag], ['alt', DEVICE_SYNC_ALT], ['batch', batch]],
    }),
    SIGNER_TIMEOUT_MS,
    'Your signer did not respond in time. Try again.',
  );
  if (event.pubkey !== user.pubkey) throw new Error('Your signer returned a different account.');
  return event;
}

/**
 * Publish this browser's state once. Runs only when the user presses "Send this browser's state".
 *
 * The state goes out as two events so that a large queue cannot make the settings fail to send. The settings
 * event holds the app and preference settings. The queue event holds the queue, the current track and history.
 * Both carry the same batch ID. The queue is published first, so an interrupted send leaves a mismatch that
 * Continue detects, instead of a settings event with no matching queue.
 */
export async function sendThisBrowserState(user: NUser, nostr: NPool, relays: string[]): Promise<SendResult> {
  if (!user.signer.nip44) return { ok: false, reason: 'Your signer cannot encrypt (NIP-44), so this browser cannot send its state.' };
  if (relays.length === 0) return { ok: false, reason: 'No write relays are configured.' };

  const snapshot = readLocalSnapshot(user.pubkey);
  const settingsSnapshot: DeviceSnapshot = { ...snapshot, player: null, history: null };
  const queueSnapshot: DeviceSnapshot = { v: 1, app: {}, prefs: {}, player: snapshot.player, history: snapshot.history };

  const settingsText = await encodeSnapshotForSync(settingsSnapshot);
  if (settingsText === null) return { ok: false, reason: 'Your settings are too large to send.' };
  const queueText = await encodeSnapshotForSync(queueSnapshot);
  if (queueText === null) return { ok: false, reason: 'Your queue is too large to send, even compressed. Remove some queued tracks and try again.' };

  const dTag = deviceSnapshotId(readDeviceId());
  const batch = newBatchId();

  const queueEvent = await signSnapshotEvent(user, queueText, queueDTagFor(dTag), batch);
  const queueAccepted = await publishToRelays(nostr, queueEvent, relays);
  if (queueAccepted === 0) return { ok: false, reason: 'No relay accepted the queue update. Nothing was changed.' };

  const settingsEvent = await signSnapshotEvent(user, settingsText, dTag, batch);
  const accepted = await publishToRelays(nostr, settingsEvent, relays);
  if (accepted === 0) return { ok: false, reason: 'No relay accepted the settings update. Send again before copying this browser.' };

  return {
    ok: true,
    accepted,
    total: relays.length,
    queueLength: Array.isArray(snapshot.player?.queue) ? snapshot.player.queue.length : 0,
    settingCount: Object.keys(snapshot.prefs).length + Object.keys(snapshot.app).length,
  };
}
