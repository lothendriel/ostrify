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
  /** Title of the boosted show, when there is no track with a title. */
  title?: string;
  /** Publisher or creator shown beside the show title. */
  subtitle?: string;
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

/** Keep untrusted catalog titles on one readable line in the public note. */
function cleanNoteText(value: string | undefined): string | undefined {
  if (!value) return undefined;
  let printable = '';
  for (const char of value) {
    const code = char.charCodeAt(0);
    printable += code < 0x20 || code === 0x7f ? ' ' : char;
  }
  const cleaned = printable.replace(/\s+/g, ' ').trim();
  if (!cleaned) return undefined;
  return cleaned.length > 200 ? `${cleaned.slice(0, 199)}…` : cleaned;
}

/**
 * Build the public kind 1 note for a confirmed podcast boostagram.
 *
 * The message is quoted, followed by the boosted episode or show and a link
 * for clients that do not understand podcast references. Tags follow NIP-73
 * for podcast GUIDs, NIP-18 `q` for Nostr episode events, and the common
 * boostagram conventions (`t=boostagram`, `t=value4value`, `amount` msats).
 */
export function buildBoostagramNote({ message, sats, recipientPubkey, viewerPubkey, pubkey, title, subtitle, podcastGuid, episodeGuid, url, event, track }: BoostagramNoteInput): { content: string; tags: string[][] } | undefined {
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
  const boostLine = amount ? `⚡ Just boosted ${amount.toLocaleString('en-US')} sats ⚡ via Ostrify` : '⚡ Boosted via Ostrify';
  const quote = trimmed.split(/\r?\n/).map(line => `> ${line}`.trimEnd()).join('\n');
  const boostedTitle = cleanNoteText(track?.title) ?? cleanNoteText(title);
  const boostedSubtitle = cleanNoteText(track?.artist) ?? cleanNoteText(subtitle);
  const titleLine = boostedTitle
    ? `🎙️ ${boostedTitle}${boostedSubtitle && boostedSubtitle !== boostedTitle ? ` • ${boostedSubtitle}` : ''}`
    : boostedSubtitle ? `🎙️ ${boostedSubtitle}` : undefined;
  const mentionLine = mentionNpub ? `👤 nostr:${mentionNpub}` : undefined;
  const details = [titleLine, mentionLine].filter(Boolean).join('\n');

  return {
    content: [boostLine, quote, details, link].filter(Boolean).join('\n\n'),
    tags,
  };
}
