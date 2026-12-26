import { nip19 } from 'nostr-tools';

/**
 * Detect a Nostr identifier (NIP-19) pasted into the search box, so it can be opened directly
 * instead of being sent to search sources. Secret keys are recognised only to be refused:
 * their value is never copied into a result, stored, logged, or searched for.
 */

const PREFIXES = ['npub', 'nprofile', 'note', 'nevent', 'naddr', 'nsec'] as const;
type Nip19Prefix = (typeof PREFIXES)[number];
const LINK_PREFIXES: readonly Nip19Prefix[] = ['npub', 'nprofile', 'note', 'nevent', 'naddr'];

/** A bech32 Nostr identifier as a whole word: prefix, `1`, then at least 8 bech32 characters. */
const IDENTIFIER = new RegExp(`(?:^|\\s)((?:${PREFIXES.join('|')})1[02-9ac-hj-np-z]{8,})(?=\\s|$)`, 'i');

export type Nip19LinkKind = 'npub' | 'nprofile' | 'note' | 'nevent' | 'naddr';

export type Nip19Detection =
  /**
   * A valid link the app can open at `/:nip19`. `value` is the identifier as typed, `href` is its
   * lowercase route.
   */
  | { type: 'link'; value: string; kind: Nip19LinkKind; label: string; href: string }
  /** The text contains a secret key. Never display or use it. */
  | { type: 'secret' }
  /** A Nostr identifier that fails its checksum or cannot be decoded. */
  | { type: 'invalid'; value: string; prefix: string };

const LINK_LABELS: Record<Nip19LinkKind, string> = {
  npub: 'Nostr profile',
  nprofile: 'Nostr profile',
  note: 'Note',
  nevent: 'Nostr event',
  naddr: 'Addressable event',
};

/** True when the text contains something shaped like a Nostr secret key. */
export function containsSecretKey(text: string): boolean {
  return /(?:^|\s)nsec1[02-9ac-hj-np-z]{8,}(?=\s|$)/i.test(text);
}

/** Inspect a search query for a Nostr identifier. Returns null for ordinary search text. */
export function detectNip19(text: string): Nip19Detection | null {
  const match = IDENTIFIER.exec(text);
  if (!match) return null;
  const value = match[1];
  const prefix = value.slice(0, value.indexOf('1')).toLowerCase() as Nip19Prefix;
  // Check the secret prefix on the raw text so a malformed key is still refused.
  if (prefix === 'nsec' || containsSecretKey(text)) return { type: 'secret' };
  if (!LINK_PREFIXES.includes(prefix)) return null;
  try {
    const decoded = nip19.decode(value);
    const kind = decoded.type as Nip19LinkKind;
    if (!LINK_PREFIXES.includes(kind)) return { type: 'invalid', value, prefix };
    return { type: 'link', value, kind, label: LINK_LABELS[kind], href: `/${value.toLowerCase()}` };
  } catch {
    return { type: 'invalid', value, prefix };
  }
}
