import type { NUser } from '@nostrify/react/login';
import type { NPool, NostrEvent } from '@nostrify/nostrify';
import { nip44 } from 'nostr-tools';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { nextLibraryTimestamp } from '@/lib/libraryQuery';
import {
  DEVICE_SYNC_ALT,
  DEVICE_SYNC_KIND,
  deviceSnapshotId,
  encodeSnapshotForSync,
  queueDTagFor,
  readDeviceId,
  readLocalSnapshot,
} from '@/lib/deviceSync';

export type SendResult =
  | { ok: true; accepted: number; total: number; queueLength: number; settingCount: number }
  | { ok: false; reason: string };

/** A signer that never answers must not leave "Sending…" on screen forever. */
const SIGNER_TIMEOUT_MS = 60_000;

/** Tag that holds a snapshot's random key, encrypted to the account by the signer. */
export const SYNC_KEY_TAG = 'key';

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
 * Ask the relays to delete a browser's sync events (NIP-09). The request names the current snapshot by its
 * address and event ID, and the queue events from the earlier two-event format by their addresses. Relays that
 * ignore deletion requests may keep them.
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

/**
 * Encrypt a snapshot for the sync event. The text is encrypted locally with a random 32-byte key, so the
 * signer never sees the snapshot. The signer only encrypts that small key to the account, which is what goes
 * in the key tag. Decrypting reverses this: the signer opens the key, and the snapshot is read locally.
 */
async function encryptForSync(user: NUser, text: string): Promise<{ content: string; keyTag: string }> {
  if (!user.signer.nip44) throw new Error('Your signer cannot encrypt (NIP-44).');
  const key = crypto.getRandomValues(new Uint8Array(32));
  const content = nip44.v2.encrypt(text, key);
  const keyTag = await withTimeout(
    user.signer.nip44.encrypt(user.pubkey, bytesToHex(key)),
    SIGNER_TIMEOUT_MS,
    'Your signer did not respond in time. Try again.',
  );
  return { content, keyTag };
}

/**
 * Read the text of a sync event. Events with a key tag are decrypted locally, with only the key sent to the
 * signer. Older events have no key tag, and the signer decrypts their content directly.
 */
export async function decryptDeviceEvent(user: NUser, event: NostrEvent): Promise<string> {
  if (!user.signer.nip44) throw new Error('Your signer cannot decrypt (NIP-44).');
  const keyTag = event.tags.find(([name]) => name === SYNC_KEY_TAG)?.[1];
  if (keyTag === undefined) {
    return withTimeout(
      user.signer.nip44.decrypt(user.pubkey, event.content),
      SIGNER_TIMEOUT_MS,
      'Your signer did not respond in time. Try again.',
    );
  }
  const keyHex = await withTimeout(
    user.signer.nip44.decrypt(user.pubkey, keyTag),
    SIGNER_TIMEOUT_MS,
    'Your signer did not respond in time. Try again.',
  );
  if (!/^[0-9a-f]{64}$/.test(keyHex)) throw new Error('That browser’s saved state could not be read.');
  return nip44.v2.decrypt(event.content, hexToBytes(keyHex));
}

/**
 * Publish this browser's state once, as a single event. Runs only when the user presses "Send this browser's
 * state". The settings, queue, current track and history all go in one encrypted event.
 */
export async function sendThisBrowserState(user: NUser, nostr: NPool, relays: string[]): Promise<SendResult> {
  if (!user.signer.nip44) return { ok: false, reason: 'Your signer cannot encrypt (NIP-44), so this browser cannot send its state.' };
  if (relays.length === 0) return { ok: false, reason: 'No write relays are configured.' };

  const snapshot = readLocalSnapshot(user.pubkey);
  const text = await encodeSnapshotForSync(snapshot);
  if (text === null) return { ok: false, reason: 'Your saved state is too large to send, even compressed. Remove some queued tracks and try again.' };

  const { content, keyTag } = await encryptForSync(user, text);
  const dTag = deviceSnapshotId(readDeviceId());
  const event = await withTimeout(
    user.signer.signEvent({
      kind: DEVICE_SYNC_KIND,
      content,
      created_at: await nextLibraryTimestamp(0),
      tags: [['d', dTag], ['alt', DEVICE_SYNC_ALT], [SYNC_KEY_TAG, keyTag]],
    }),
    SIGNER_TIMEOUT_MS,
    'Your signer did not respond in time. Try again.',
  );
  if (event.pubkey !== user.pubkey) return { ok: false, reason: 'Your signer returned a different account.' };

  const accepted = await publishToRelays(nostr, event, relays);
  if (accepted === 0) return { ok: false, reason: 'No relay accepted the update.' };

  // No deletion request is needed here. The snapshot kind (30078) is parameterized replaceable, so
  // relays keep only the newest snapshot per browser and drop the one this replaces. Its timestamp
  // comes from nextLibraryTimestamp, so it is always newer than the previous copy. An "a" tag
  // deletion would remove the whole address (including this new snapshot) and an "e" tag deletion
  // needs a relay lookup plus another signer call, which would make "Send" look hung. "Remove" in
  // the browser list still sends an explicit deletion for a browser the user wants gone.
  return {
    ok: true,
    accepted,
    total: relays.length,
    queueLength: Array.isArray(snapshot.player?.queue) ? snapshot.player.queue.length : 0,
    settingCount: Object.keys(snapshot.prefs).length + Object.keys(snapshot.app).length,
  };
}
