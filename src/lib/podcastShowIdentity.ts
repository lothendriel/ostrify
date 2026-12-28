import { NSchema, type NostrEvent } from '@nostrify/nostrify';
import { sanitizeUrl } from '@/lib/sanitize';

/** Metadata used to find a podcast show's own Nostr account. */
export interface PodcastShowIdentity {
  /** Show title, used for profile search and name verification. */
  title?: string;
  /** Publisher or author shown for the show. */
  publisher?: string;
  /** Public show website, when known. */
  website?: string;
  /** Fountain show content ID, which show profiles link to as fountain.fm/show/<id>. */
  fountainShowId?: string;
  /** Podcasting 2.0 feed GUID. */
  feedGuid?: string;
}

/** The parts of a kind 0 profile relevant to matching a podcast show. */
export interface ShowProfileCandidate {
  pubkey: string;
  name?: string;
  displayName?: string;
  website?: string;
  nip05?: string;
}

const FOUNTAIN_SHOW_ID = /^[A-Za-z0-9]{20}$/;
const FOUNTAIN_SHOW_PREFIX = /^fountain:show:id:([A-Za-z0-9]{20})$/;
const FOUNTAIN_SHOW_URL = /^https:\/\/fountain\.fm\/shows?\/([A-Za-z0-9]{20})(?:[/?#]|$)/i;
const FOUNTAIN_SITE = /^https:\/\/fountain\.fm\/shows?\/[a-z0-9]{20}(?:[/?#]|$)/i;

/** Lowercase letters and digits only, so emoji and punctuation do not stop a name match. */
export function normalizeShowName(value: string | undefined): string {
  return (value ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function normalizeHost(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    if (parsed.protocol !== 'https:' || !parsed.hostname) return undefined;
    return parsed.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return undefined;
  }
}

/** Accepts a Fountain content ID, `fountain:show:id:<id>`, or a Fountain show URL. */
export function fountainShowContentId(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return FOUNTAIN_SHOW_PREFIX.exec(trimmed)?.[1]
    ?? FOUNTAIN_SHOW_URL.exec(trimmed)?.[1]
    ?? (FOUNTAIN_SHOW_ID.test(trimmed) ? trimmed : undefined);
}

/** Parse a kind 0 event into the profile fields used for show matching. */
export function profileMetadataFromEvent(event: NostrEvent): ShowProfileCandidate | undefined {
  if (event.kind !== 0 || !/^[0-9a-f]{64}$/i.test(event.pubkey)) return undefined;
  try {
    const metadata = NSchema.json().pipe(NSchema.metadata()).parse(event.content);
    return {
      pubkey: event.pubkey.toLowerCase(),
      name: typeof metadata.name === 'string' ? metadata.name.trim() || undefined : undefined,
      displayName: typeof metadata.display_name === 'string' ? metadata.display_name.trim() || undefined : undefined,
      website: sanitizeUrl(typeof metadata.website === 'string' ? metadata.website : undefined),
      nip05: typeof metadata.nip05 === 'string' ? metadata.nip05.trim() || undefined : undefined,
    };
  } catch {
    return undefined;
  }
}

/**
 * Pick the Nostr profile that belongs to a podcast show.
 *
 * A candidate must either link to the show's Fountain page or feed GUID, or have the show's
 * exact name plus a website or NIP-05. A website or NIP-05 domain matching the show's website
 * ranks higher. Ambiguous top scores return undefined rather than guessing an account to notify.
 */
export function selectPodcastShowProfile(identity: PodcastShowIdentity, profiles: ShowProfileCandidate[], selfPubkey?: string): ShowProfileCandidate | undefined {
  const title = normalizeShowName(identity.title);
  const showId = fountainShowContentId(identity.fountainShowId);
  const feedGuid = identity.feedGuid?.trim().toLowerCase() || undefined;
  const showHost = normalizeHost(identity.website);
  const self = selfPubkey?.toLowerCase();
  const scored: { profile: ShowProfileCandidate; score: number }[] = [];

  for (const profile of profiles) {
    if (profile.pubkey === self) continue;
    const nameMatch = !!title && [profile.displayName, profile.name].some(name => normalizeShowName(name) === title);
    const website = sanitizeUrl(profile.website);
    const websiteLower = website?.toLowerCase() ?? '';
    const websiteHost = normalizeHost(website);
    const nip05Host = normalizeHost(profile.nip05?.split('@')[1]);
    const fountainIdMatch = !!showId && websiteLower.includes(`/show/${showId.toLowerCase()}`);
    const feedGuidMatch = !!feedGuid && websiteLower.includes(feedGuid);
    const hostMatch = !!showHost && (websiteHost === showHost || nip05Host === showHost);
    const fountainSite = FOUNTAIN_SITE.test(websiteLower);
    const hasIdentityHint = !!website || !!profile.nip05;
    if (!fountainIdMatch && !feedGuidMatch && !(nameMatch && (hostMatch || fountainSite || hasIdentityHint))) continue;
    const score = (fountainIdMatch ? 10 : 0)
      + (feedGuidMatch ? 10 : 0)
      + (nameMatch ? 4 : 0)
      + (hostMatch ? 4 : 0)
      + (fountainSite ? 2 : 0)
      + (website ? 1 : 0)
      + (profile.nip05 ? 1 : 0);
    if (score > 0) scored.push({ profile, score });
  }

  if (scored.length === 0) return undefined;
  scored.sort((left, right) => right.score - left.score);
  if (scored.length > 1 && scored[1].score === scored[0].score) return undefined;
  return scored[0].profile;
}
