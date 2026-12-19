import { finalizeEvent, generateSecretKey, getEventHash, nip44 } from 'nostr-tools';
import type { NostrEvent, NPool } from '@nostrify/nostrify';
import { PLAYLIST_INVITE_TAG } from '@/lib/wrapLedger';
import { collabPlaylistUrl, isPlaylistId } from '@/lib/collabPlaylists';

const HEX = /^[0-9a-f]{64}$/;

/** The part of the signed-in user's signer needed to send a NIP-17 invite. */
interface InviteSigner {
  readonly nip44?: {
    encrypt(pubkey: string, plaintext: string): Promise<string>;
  };
  signEvent(template: { kind: number; content: string; tags: string[][]; created_at: number }): Promise<NostrEvent>;
}

function randomTime(): number {
  return Math.floor(Date.now() / 1000) - Math.floor(Math.random() * 172800);
}

/**
 * Send a NIP-17 private message inviting someone to edit an Ostrify collaborative playlist.
 * The invitation itself carries no secret — the playlist is public — so the gift wrap only
 * keeps the message and its link private. Delivery goes to the recipient's kind 10050 DM relays.
 */
export async function sendCollabPlaylistInvite(input: {
  signer: InviteSigner;
  nostr: NPool;
  senderPubkey: string;
  recipient: string;
  playlistId: string;
  title: string;
}): Promise<void> {
  const { signer, nostr, senderPubkey, recipient, playlistId, title } = input;
  if (!signer.nip44) throw new Error('Your signer must support NIP-44 to send invites.');
  if (!HEX.test(recipient)) throw new Error('Invalid recipient.');
  if (!isPlaylistId(playlistId)) throw new Error('Invalid playlist.');
  const wrapKey = generateSecretKey();
  const cleanTitle = title.trim().slice(0, 160) || 'Playlist';
  const unsigned = {
    kind: 14,
    pubkey: senderPubkey,
    created_at: Math.floor(Date.now() / 1000),
    content: `You're invited to collaborate on the Ostrify playlist “${cleanTitle}”. You can add, remove, and reorder tracks.\n\nOpen here: ${collabPlaylistUrl(senderPubkey, playlistId)}`,
    tags: [
      ['p', recipient],
      [PLAYLIST_INVITE_TAG, playlistId, senderPubkey, cleanTitle],
    ],
  };
  const rumor = { ...unsigned, id: getEventHash(unsigned) };
  const content = await signer.nip44.encrypt(recipient, JSON.stringify(rumor));
  const seal = await signer.signEvent({ kind: 13, content, created_at: randomTime(), tags: [] });
  const ciphertext = nip44.v2.encrypt(JSON.stringify(seal), nip44.v2.utils.getConversationKey(wrapKey, recipient));
  const wrap = finalizeEvent({ kind: 1059, created_at: randomTime(), tags: [['p', recipient]], content: ciphertext }, wrapKey);
  // Deliver to the recipient's NIP-17 DM relays (kind 10050), where their inbox is read.
  const relayEvents = await nostr.query([{ kinds: [10050], authors: [recipient], limit: 10 }], { signal: AbortSignal.timeout(6000) });
  const relayUrls = [...new Set((relayEvents.sort((left, right) => right.created_at - left.created_at)[0]?.tags ?? [])
    .filter(([name]) => name === 'relay')
    .map(([, url]) => url)
    .filter((url): url is string => typeof url === 'string' && url.startsWith('wss://')))].slice(0, 5);
  if (relayUrls.length === 0) throw new Error('This person has not published DM relays, so the invite cannot be delivered.');
  const delivered = await Promise.any(relayUrls.map(url => nostr.relay(url).event(wrap, { signal: AbortSignal.timeout(8000) })))
    .then(() => true, () => false);
  if (!delivered) throw new Error('Their DM relays did not accept the invite.');
}
