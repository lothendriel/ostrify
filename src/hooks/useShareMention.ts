import { useMemo } from 'react';
import { useAuthor, authorDisplayName } from '@/hooks/useAuthor';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { genUserName } from '@/lib/sanitize';

const HEX_PUBKEY = /^[0-9a-f]{64}$/i;
const MENTION_NAME_MAX = 64;

/** A Nostr identity that a share post should @-mention. */
export interface ShareMention {
  /** Display text placed in the share draft, e.g. "@Name". Publishing turns it into a NIP-27 mention. */
  display: string;
  /** Lowercase hex pubkey the mention resolves to. */
  pubkey: string;
}

/** Normalize a hex pubkey, ignoring empty placeholders and external catalog identifiers. */
export function sharePubkey(pubkey: string | undefined): string | undefined {
  return pubkey && HEX_PUBKEY.test(pubkey) ? pubkey.toLowerCase() : undefined;
}

function mentionName(value: string | undefined): string | undefined {
  const cleaned = value
    ?.replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^@+/, '')
    .trim();
  if (!cleaned) return undefined;
  return cleaned.length > MENTION_NAME_MAX ? cleaned.slice(0, MENTION_NAME_MAX).trimEnd() : cleaned;
}

/**
 * Resolves the @ mention for an artist, publisher, show, or curator identified by a Nostr pubkey.
 * Uses the account's profile name when it is loaded and the caller's label otherwise. Returns
 * undefined for missing/non-Nostr identities and for the signed-in user's own account, since a
 * share should not @-mention the person posting it.
 */
export function useShareMention(pubkey: string | undefined, fallbackName?: string): ShareMention | undefined {
  const validPubkey = sharePubkey(pubkey);
  const author = useAuthor(validPubkey);
  const { user } = useCurrentUser();
  const profileName = mentionName(authorDisplayName(author.data));
  const fallback = mentionName(fallbackName);
  const isSelf = !!validPubkey && !!user && validPubkey === user.pubkey.toLowerCase();
  return useMemo(() => {
    if (!validPubkey || isSelf) return undefined;
    const name = profileName ?? fallback ?? genUserName(validPubkey);
    return { display: `@${name}`, pubkey: validPubkey };
  }, [validPubkey, isSelf, profileName, fallback]);
}
