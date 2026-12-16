import type { NUser } from '@nostrify/react/login';
import type { NPool, NostrEvent } from '@nostrify/nostrify';
import { nextLibraryTimestamp } from '@/lib/libraryQuery';
import {
  DEVICE_SYNC_ALT,
  DEVICE_SYNC_KIND,
  deviceSnapshotId,
  readDeviceId,
  encodeSnapshotForSync,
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
 * Ask the relays to delete another browser's snapshot (NIP-09). The request names the snapshot by its address
 * and its event ID. Relays that ignore deletion requests may keep the snapshot.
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

/**
 * Publish this browser's state once. Runs only when the user presses "Send this browser's state".
 * It signs exactly one event and reports how many relays accepted it.
 */
export async function sendThisBrowserState(user: NUser, nostr: NPool, relays: string[]): Promise<SendResult> {
  if (!user.signer.nip44) return { ok: false, reason: 'Your signer cannot encrypt (NIP-44), so this browser cannot send its state.' };
  if (relays.length === 0) return { ok: false, reason: 'No write relays are configured.' };

  const snapshot = readLocalSnapshot(user.pubkey);
  const text = await encodeSnapshotForSync(snapshot);
  if (text === null) return { ok: false, reason: 'Your saved state is too large to send, even compressed. Remove some queued tracks and try again.' };

  const content = await withTimeout(
    user.signer.nip44.encrypt(user.pubkey, text),
    SIGNER_TIMEOUT_MS,
    'Your signer did not respond in time. Try again.',
  );
  const event = await withTimeout(
    user.signer.signEvent({
      kind: DEVICE_SYNC_KIND,
      content,
      created_at: await nextLibraryTimestamp(0),
      tags: [['d', deviceSnapshotId(readDeviceId())], ['alt', DEVICE_SYNC_ALT]],
    }),
    SIGNER_TIMEOUT_MS,
    'Your signer did not respond in time. Try again.',
  );
  if (event.pubkey !== user.pubkey) return { ok: false, reason: 'Your signer returned a different account.' };

  const accepted = await publishToRelays(nostr, event, relays);
  if (accepted === 0) return { ok: false, reason: 'No relay accepted the update.' };
  return {
    ok: true,
    accepted,
    total: relays.length,
    queueLength: Array.isArray(snapshot.player?.queue) ? snapshot.player.queue.length : 0,
    settingCount: Object.keys(snapshot.prefs).length + Object.keys(snapshot.app).length,
  };
}

