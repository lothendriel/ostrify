import type { NUser } from '@nostrify/react/login';
import type { NPool } from '@nostrify/nostrify';
import { nextLibraryTimestamp } from '@/lib/libraryQuery';
import {
  DEVICE_SYNC_ALT,
  DEVICE_SYNC_KIND,
  deviceSnapshotId,
  readDeviceId,
  readLocalSnapshot,
  serializeSnapshot,
  type DeviceSnapshot,
} from '@/lib/deviceSync';

export type SendResult =
  | { ok: true; accepted: number; total: number }
  | { ok: false; reason: string };

/**
 * Publish this browser's state once. Runs only when the user presses "Send this browser's state".
 * It signs exactly one event and reports how many relays accepted it.
 */
export async function sendThisBrowserState(user: NUser, nostr: NPool, relays: string[]): Promise<SendResult> {
  if (!user.signer.nip44) return { ok: false, reason: 'Your signer cannot encrypt (NIP-44), so this browser cannot send its state.' };
  if (relays.length === 0) return { ok: false, reason: 'No write relays are configured.' };

  const snapshot = readLocalSnapshot(user.pubkey);
  const text = serializeSnapshot(snapshot);
  if (text === null) return { ok: false, reason: 'Your saved state is too large to send.' };

  const content = await user.signer.nip44.encrypt(user.pubkey, text);
  const event = await user.signer.signEvent({
    kind: DEVICE_SYNC_KIND,
    content,
    created_at: await nextLibraryTimestamp(0),
    tags: [['d', deviceSnapshotId(readDeviceId())], ['alt', DEVICE_SYNC_ALT]],
  });
  if (event.pubkey !== user.pubkey) return { ok: false, reason: 'Your signer returned a different account.' };

  const outcomes = await Promise.allSettled(
    relays.map(relay => nostr.relay(relay).event(event, { signal: AbortSignal.timeout(8000) })),
  );
  const accepted = outcomes.filter(outcome => outcome.status === 'fulfilled').length;
  if (accepted === 0) return { ok: false, reason: 'No relay accepted the update.' };
  return { ok: true, accepted, total: relays.length };
}

/** A short, plain description of what a browser's saved state holds, for the list. */
export function describeSnapshot(snapshot: DeviceSnapshot): string {
  const queue = Array.isArray(snapshot.player?.queue) ? snapshot.player.queue.length : 0;
  const settings = Object.keys(snapshot.prefs).length + Object.keys(snapshot.app).length;
  return `${queue} in queue, ${settings} settings`;
}
