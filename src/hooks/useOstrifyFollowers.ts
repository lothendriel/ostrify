import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAppContext } from '@/hooks/useAppContext';
import { getUserRelayUrls } from '@/lib/appRelays';
import { libraryReadRetryOptions, queryLibraryEvents, reconcileLibraryEvent, saveLibraryCoverage, useLibraryCoverage } from '@/lib/libraryQuery';
import { relayListsForAuthors, outboxRelaysForCheck } from '@/lib/outboxRelays';

/**
 * Follow sets Ostrify counts as a follow of a profile. Shared with the notification bell, so the
 * number an artist sees here matches what the app counts as their followers.
 */
export const OSTRIFY_FOLLOWER_SET_IDS = ['ostrify-artists', 'ostrify-people'];

export interface OstrifyFollowers {
  /** Pubkeys of accounts whose Ostrify follow sets still list this profile. */
  pubkeys: string[];
  /** Some follow lists could not be read, so the list may be missing followers. */
  unconfirmed: boolean;
  failedRelays: string[];
}

/**
 * Count Ostrify followers for a profile from kind 30000 follow sets.
 *
 * A follow is a `p` tag in an `ostrify-artists` or `ostrify-people` set, so an unfollow removes the
 * tag without removing the event. The `#p` query only finds candidates; each candidate's current
 * set is re-read (also from the author's own write relays) before counting them, and a relay that
 * fails is reported rather than treated as an unfollow.
 */
export function useOstrifyFollowers(pubkey: string | undefined) {
  const client = useQueryClient();
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const readRelays = [...new Set([
    ...config.relayMetadata.relays.filter(relay => relay.read).map(relay => relay.url),
    ...getUserRelayUrls(config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? '', 'read', config.excludedUserRelays),
  ])].sort();
  const key = ['public-ostrify-followers-v3', pubkey, readRelays.join('|')];
  const coverage = useLibraryCoverage(key);
  const followers = useQuery({
    queryKey: key,
    enabled: readRelays.length > 0 && !!pubkey,
    staleTime: 60_000,
    queryFn: async ({ signal }): Promise<OstrifyFollowers> => {
      if (!pubkey) return { pubkeys: [], unconfirmed: false, failedRelays: [] };
      const options = libraryReadRetryOptions(client, key);
      // The #p query only finds candidates: an unfollow no longer matches it.
      const candidates = await queryLibraryEvents(nostr, readRelays, [{ kinds: [30000], '#d': OSTRIFY_FOLLOWER_SET_IDS, '#p': [pubkey], limit: 500 }], AbortSignal.any([signal, AbortSignal.timeout(8000)]), options);
      const matching = candidates.events.filter(event => event.kind === 30000 && event.pubkey !== pubkey && /^[0-9a-f]{64}$/.test(event.pubkey) && OSTRIFY_FOLLOWER_SET_IDS.includes(event.tags.find(([name]) => name === 'd')?.[1] ?? '') && event.tags.some(([name, value]) => name === 'p' && value === pubkey));
      const previous = client.getQueryData<{ pubkeys: string[]; unconfirmed: boolean }>(key)?.pubkeys ?? [];
      const authors = [...new Set([...matching.map(event => event.pubkey), ...previous])];
      if (!authors.length) {
        saveLibraryCoverage(client, key, candidates);
        return { pubkeys: [], unconfirmed: false, failedRelays: candidates.failedRelays };
      }
      // Batch author-constrained follow-set reads, without #p, so unfollows can be seen.
      const filters: NostrFilter[] = Array.from({ length: Math.ceil(authors.length / 50) }, (_, index) => {
        const batch = authors.slice(index * 50, index * 50 + 50);
        return { kinds: [30000], authors: batch, '#d': OSTRIFY_FOLLOWER_SET_IDS, limit: batch.length * 20 };
      });
      const checked = await queryLibraryEvents(nostr, readRelays, filters, AbortSignal.any([signal, AbortSignal.timeout(8000)]), options);
      // Outbox step: also check each author on the write relays they publish to (kind 10002).
      const authorRelays = await client.fetchQuery({
        queryKey: ['outbox-write-relays', authors.join('|')],
        staleTime: 10 * 60 * 1000,
        queryFn: () => relayListsForAuthors(nostr, readRelays, authors, AbortSignal.timeout(8000)),
      });
      const outboxRelays = outboxRelaysForCheck(authorRelays, readRelays);
      const outboxChecked = outboxRelays.length
        ? await queryLibraryEvents(nostr, outboxRelays, filters, AbortSignal.any([signal, AbortSignal.timeout(8000)]), { waitForAll: true })
        : null;
      const checkedEvents = [...checked.events, ...(outboxChecked?.events ?? [])];
      // Coverage describes only the read relays; outbox relays are best-effort extras.
      const incompleteRelays = [...new Set([...candidates.incompleteRelays, ...checked.incompleteRelays])];
      const failedRelays = [...new Set([...candidates.failedRelays, ...checked.failedRelays])];
      saveLibraryCoverage(client, key, { complete: incompleteRelays.length === 0, incompleteRelays, completedRelays: readRelays.filter(relay => !incompleteRelays.includes(relay)) });
      const setIdOf = (event: NostrEvent) => event.tags.find(([name]) => name === 'd')?.[1] ?? '';
      const checkedAuthors = new Set(checkedEvents.filter(event => event.kind === 30000 && authors.includes(event.pubkey) && OSTRIFY_FOLLOWER_SET_IDS.includes(setIdOf(event))).map(event => event.pubkey));
      const followers = authors.filter(author => {
        const candidatesForAuthor = [...matching.filter(item => item.pubkey === author), ...checkedEvents.filter(item => item.pubkey === author)];
        // Any follow set that still lists you counts. Missing data is not evidence of an unfollow.
        const verdicts = OSTRIFY_FOLLOWER_SET_IDS.map(setId => {
          const event = reconcileLibraryEvent(client, author, 30000, setId, candidatesForAuthor.filter(item => setIdOf(item) === setId));
          return event ? event.tags.some(([name, value]) => name === 'p' && value === pubkey) : undefined;
        });
        if (verdicts.some(verdict => verdict === true)) return true;
        return verdicts.every(verdict => verdict === undefined) ? previous.includes(author) : false;
      });
      return { pubkeys: followers, unconfirmed: authors.some(author => !checkedAuthors.has(author)), failedRelays };
    },
  });
  return { ...followers, readRelays, coverage };
}
