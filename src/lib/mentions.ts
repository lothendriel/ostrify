import { nip19 } from 'nostr-tools';

/**
 * Matches bech32 `npub1…` / `nprofile1…` references anywhere in text, including
 * inside URLs such as `https://ostrify.studio314.us/artist/npub1…`.
 * Bech32 has no punctuation, so the match stops at the first non-bech32 character.
 */
const PROFILE_REFERENCE = /(?:npub1|nprofile1)[02-9ac-hj-np-z]+/gi;

/** Picked mentions in a draft: display text (e.g. "@Name") mapped to the person's pubkey. */
export type MentionMap = Map<string, string>;

/**
 * Converts picked "@Name" display text into `nostr:npub…` references (NIP-27).
 * Publishing then adds `p` tags for the mentioned people automatically.
 */
export function resolveMentions(text: string, mentions: MentionMap, npubEncode: (pubkey: string) => string): string {
  let body = text;
  // Longer names first, so "@Ann" does not match inside "@Anna".
  for (const [display, pubkey] of [...mentions].sort((a, b) => b[0].length - a[0].length)) {
    if (body.includes(display)) body = body.split(display).join(`nostr:${npubEncode(pubkey)}`);
  }
  return body;
}

/** Extracts the hex pubkeys of every profile referenced in the text (NIP-27 mentions). */
export function mentionedPubkeys(content: string): string[] {
  const pubkeys: string[] = [];
  for (const [reference] of content.matchAll(PROFILE_REFERENCE)) {
    try {
      const decoded = nip19.decode(reference);
      const pubkey = decoded.type === 'npub' ? decoded.data : decoded.type === 'nprofile' ? decoded.data.pubkey : undefined;
      if (pubkey && /^[0-9a-f]{64}$/i.test(pubkey) && !pubkeys.includes(pubkey)) pubkeys.push(pubkey);
    } catch {
      // Not a valid bech32 profile reference; ignore it.
    }
  }
  return pubkeys;
}

/**
 * Returns the tags with a `p` tag added for every profile mentioned in `content`
 * that is not already tagged. Notifying mentioned people this way lets every
 * Nostr client surface the mention, not only clients that parse the text.
 */
export function withMentionTags(content: string, tags: string[][], selfPubkey?: string): string[][] {
  const result = tags.map(tag => [...tag]);
  const tagged = new Set(result.filter(([name]) => name === 'p').map(([, value]) => value?.toLowerCase()));
  for (const pubkey of mentionedPubkeys(content)) {
    if (pubkey.toLowerCase() === selfPubkey?.toLowerCase() || tagged.has(pubkey.toLowerCase())) continue;
    result.push(['p', pubkey]);
    tagged.add(pubkey.toLowerCase());
  }
  return result;
}
