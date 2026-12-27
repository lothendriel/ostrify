import type { NostrEvent } from '@nostrify/nostrify';
import { verifyEvent } from 'nostr-tools';
import { audioDetailPath } from '@/lib/audioDetail';
import { cleanPodcastGuid, fountainShowGuid, type Track } from '@/lib/music';
import { sanitizeUrl } from '@/lib/sanitize';

export const PUBLIC_APP_ORIGIN = 'https://ostrify.studio314.us';
const HEX_KEY = /^[0-9a-f]{64}$/i;

export interface BoostagramContext {
  /** Ostrify page path or URL for the boosted episode or show. */
  url?: string;
  podcastGuid?: string;
  episodeGuid?: string;
  /** Verified Nostr episode/show event to reference with a `q` tag. */
  event?: NostrEvent;
}

export interface BoostagramNoteInput extends BoostagramContext {
  message: string;
  sats: number;
  recipientPubkey?: string;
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
export function buildBoostagramNote({ message, sats, recipientPubkey, podcastGuid, episodeGuid, url, event, track }: BoostagramNoteInput): { content: string; tags: string[][] } | undefined {
  const trimmed = message.trim();
  if (!trimmed) return undefined;

  const showIdGuid = cleanPodcastGuid(fountainShowGuid(track?.showId));
  const feedGuid = cleanPodcastGuid(podcastGuid) ?? cleanPodcastGuid(track?.podcastGuid) ?? showIdGuid;
  const itemGuid = cleanPodcastGuid(episodeGuid) ?? cleanPodcastGuid(track?.episodeGuid);
  const link = resolveBoostUrl(url) ?? (track ? resolveBoostUrl(audioDetailPath(track)) : undefined);
  const tags: string[][] = [];

  if (itemGuid) {
    tags.push(['k', 'podcast:item:guid']);
    tags.push(['i', `podcast:item:guid:${itemGuid}`, ...(link ? [link] : [])]);
  }
  if (feedGuid) {
    tags.push(['k', 'podcast:guid']);
    tags.push(['i', `podcast:guid:${feedGuid}`, ...(!itemGuid && link ? [link] : [])]);
  }

  const referenced = event ?? track?.event;
  if (referenced && verifyEvent(referenced)) {
    const identifier = referenced.tags.find(([name]) => name === 'd')?.[1];
    if (referenced.kind >= 30000 && referenced.kind < 40000 && identifier) {
      tags.push(['q', `${referenced.kind}:${referenced.pubkey}:${identifier}`, '', referenced.pubkey]);
    } else {
      tags.push(['q', referenced.id, '', referenced.pubkey]);
    }
  }

  tags.push(['t', 'boostagram'], ['t', 'value4value']);
  if (recipientPubkey && HEX_KEY.test(recipientPubkey)) tags.push(['p', recipientPubkey.toLowerCase()]);
  if (Number.isSafeInteger(sats) && sats > 0) tags.push(['amount', String(sats * 1000)]);
  if (link) tags.push(['r', link]);

  return {
    content: link ? `${trimmed}\n\n${link}` : trimmed,
    tags,
  };
}
