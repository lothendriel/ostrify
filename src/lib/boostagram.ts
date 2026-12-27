import type { NostrEvent } from '@nostrify/nostrify';
import { nip19, verifyEvent } from 'nostr-tools';
import { audioDetailPath } from '@/lib/audioDetail';
import { cleanPodcastGuid, fountainShowGuid, type Track } from '@/lib/music';
import { sanitizeUrl } from '@/lib/sanitize';

export const PUBLIC_APP_ORIGIN = 'https://ostrify.studio314.us';
const HEX_KEY = /^[0-9a-f]{64}$/i;

export interface BoostagramContext {
  /** Ostrify page path or URL for the boosted episode or show. */
  url?: string;
  /** Nostr pubkey of the artist or podcast show to mention. */
  pubkey?: string;
  podcastGuid?: string;
  episodeGuid?: string;
  /** Verified Nostr episode/show event to reference with a `q` tag. */
  event?: NostrEvent;
}

export interface BoostagramNoteInput extends BoostagramContext {
  message: string;
  sats: number;
  recipientPubkey?: string;
  /** Pubkey of the listener publishing the note, used to avoid mentioning themselves. */
  viewerPubkey?: string;
  track?: Track | null;
}

function resolveBoostUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    return sanitizeUrl(new URL(value, PUBLIC_APP_ORIGIN).toString());
  } catch {
    return undefined;
  }
}

/**
 * Build the public kind 1 note for a confirmed podcast boostagram.
 *
 * The message is the note content with a link to the episode or show for
 * clients that do not understand podcast references. Tags follow NIP-73 for
 * podcast GUIDs, NIP-18 `q` for Nostr episode events, and the common
 * boostagram conventions (`t=boostagram`, `t=value4value`, `amount` msats).
 */
export function buildBoostagramNote({ message, sats, recipientPubkey, viewerPubkey, pubkey, podcastGuid, episodeGuid, url, event, track }: BoostagramNoteInput): { content: string; tags: string[][] } | undefined {
  const trimmed = message.trim();
  if (!trimmed) return undefined;

  const showIdGuid = cleanPodcastGuid(fountainShowGuid(track?.showId));
  const feedGuid = cleanPodcastGuid(podcastGuid) ?? cleanPodcastGuid(track?.podcastGuid) ?? showIdGuid;
  const itemGuid = cleanPodcastGuid(episodeGuid) ?? cleanPodcastGuid(track?.episodeGuid);
  const link = resolveBoostUrl(url) ?? (track ? resolveBoostUrl(audioDetailPath(track)) : undefined);
  const referenced = event ?? track?.event;
  const verifiedEvent = referenced && verifyEvent(referenced) ? referenced : undefined;
  const hexKey = (value: string | undefined): string | undefined => value && HEX_KEY.test(value) ? value.toLowerCase() : undefined;
  const viewer = hexKey(viewerPubkey);
  const mentionPubkey = [
    hexKey(track?.artistPubkey),
    hexKey(pubkey),
    hexKey(verifiedEvent?.pubkey),
    hexKey(track?.pubkey),
    hexKey(recipientPubkey),
  ].find(candidate => candidate && candidate !== viewer);
  const amount = Number.isSafeInteger(sats) && sats > 0 ? sats : undefined;
  const tags: string[][] = [];

  if (itemGuid) {
    tags.push(['k', 'podcast:item:guid']);
    tags.push(['i', `podcast:item:guid:${itemGuid}`, ...(link ? [link] : [])]);
  }
  if (feedGuid) {
    tags.push(['k', 'podcast:guid']);
    tags.push(['i', `podcast:guid:${feedGuid}`, ...(!itemGuid && link ? [link] : [])]);
  }

  if (verifiedEvent) {
    const identifier = verifiedEvent.tags.find(([name]) => name === 'd')?.[1];
    if (verifiedEvent.kind >= 30000 && verifiedEvent.kind < 40000 && identifier) {
      tags.push(['q', `${verifiedEvent.kind}:${verifiedEvent.pubkey}:${identifier}`, '']);
    } else {
      tags.push(['q', verifiedEvent.id, '', verifiedEvent.pubkey]);
    }
  }

  tags.push(['t', 'boostagram'], ['t', 'value4value']);
  const tagged = new Set<string>();
  if (mentionPubkey) {
    tags.push(['p', mentionPubkey]);
    tagged.add(mentionPubkey);
  }
  const recipient = hexKey(recipientPubkey);
  if (recipient && recipient !== viewer && !tagged.has(recipient)) tags.push(['p', recipient]);
  if (amount) tags.push(['amount', String(amount * 1000)]);
  if (link) tags.push(['r', link]);

  const mentionNpub = mentionPubkey ? nip19.npubEncode(mentionPubkey) : undefined;
  const boostLine = [
    'Boosted',
    mentionNpub ? `nostr:${mentionNpub}` : undefined,
    amount ? (mentionNpub ? `with ${amount} sats` : `${amount} sats`) : undefined,
  ].filter(Boolean).join(' ');

  return {
    content: [trimmed, boostLine, link].filter(Boolean).join('\n\n'),
    tags,
  };
}
