import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import { nip19 } from 'nostr-tools';
import { NSchema, type NostrEvent } from '@nostrify/nostrify';
import { useAppContext } from '@/hooks/useAppContext';
import { genUserName, sanitizeUrl } from '@/lib/sanitize';

export interface MentionCandidate {
  pubkey: string;
  name: string;
  picture?: string;
  /** Lowercased name and npub, used for client-side matching. */
  haystack: string;
}

const MAX_RESULTS = 8;
const RESULT_LIMIT = 40;
const DEBOUNCE_MS = 250;
const HEX = /^[0-9a-f]{64}$/;

function profileName(event: NostrEvent): { name: string; picture?: string } | undefined {
  try {
    const metadata = NSchema.json().pipe(NSchema.metadata()).parse(event.content);
    const name = (metadata.display_name || metadata.name || '').trim();
    return { name: name || genUserName(event.pubkey), picture: sanitizeUrl(metadata.picture) };
  } catch {
    return undefined;
  }
}

/** Matches a typed query against a name or an npub prefix. Empty queries match nothing. */
export function matchMention(candidate: MentionCandidate, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return false;
  if (q.startsWith('npub1')) return candidate.haystack.includes(q);
  return candidate.name.toLowerCase().includes(q);
}

/**
 * Searches Nostr profiles (kind 0) for the chat @-mention picker.
 * Relays that support NIP-50 narrow the results; client-side matching then keeps only the real matches,
 * so relays without search support still work.
 */
export function useMentionSearch(query: string, enabled: boolean) {
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const [debounced, setDebounced] = useState(query);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(query), DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  const term = debounced.trim();
  const relays = config.relayMetadata.relays.filter(relay => relay.read).map(relay => relay.url);
  const relayKey = relays.join('|');

  return useQuery<MentionCandidate[]>({
    queryKey: ['mention-search', term.toLowerCase(), relayKey],
    enabled: enabled && term.length >= 1 && relays.length > 0,
    staleTime: 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
      const npubPrefix = term.toLowerCase().startsWith('npub1');
      // A full npub resolves directly to its profile.
      if (npubPrefix && term.length >= 60) {
        try {
          const decoded = nip19.decode(term);
          if (decoded.type === 'npub') {
            const events = await nostr.query([{ kinds: [0], authors: [decoded.data], limit: 1 }], { signal: requestSignal });
            const profile = events[0] && profileName(events[0]);
            return profile ? [{ pubkey: decoded.data, name: profile.name, picture: profile.picture, haystack: `${profile.name} ${term}`.toLowerCase() }] : [];
          }
        } catch { /* Not a complete npub; fall through to the general search. */ }
      }
      // NIP-50 search for names. Relays without search support return the newest profiles, which the client filter then narrows.
      const results = await Promise.allSettled(relays.map(relay =>
        nostr.relay(relay).query([{ kinds: [0], search: term, limit: RESULT_LIMIT }], { signal: requestSignal }),
      ));
      const events = [...new Map(results.flatMap(result => result.status === 'fulfilled' ? result.value : []).map(event => [event.id, event])).values()];
      const byPubkey = new Map<string, MentionCandidate>();
      for (const event of events) {
        if (event.kind !== 0 || !HEX.test(event.pubkey)) continue;
        const profile = profileName(event);
        if (!profile) continue;
        const candidate: MentionCandidate = { pubkey: event.pubkey, name: profile.name, picture: profile.picture, haystack: `${profile.name} ${nip19.npubEncode(event.pubkey)}`.toLowerCase() };
        if (!matchMention(candidate, term)) continue;
        byPubkey.set(event.pubkey, candidate);
      }
      return [...byPubkey.values()].slice(0, MAX_RESULTS);
    },
  });
}
