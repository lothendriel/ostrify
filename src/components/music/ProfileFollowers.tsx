import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { Link } from 'react-router-dom';
import { nip19 } from 'nostr-tools';
import { Users } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAuthor } from '@/hooks/useAuthor';
import { useAppContext } from '@/hooks/useAppContext';
import { useViewerReadRelays } from '@/hooks/useViewerReadRelays';
import { genUserName, sanitizeUrl } from '@/lib/sanitize';
import { getUserRelayUrls } from '@/lib/appRelays';
import { libraryReadRetryOptions, queryLibraryEvents, reconcileLibraryEvent, saveLibraryCoverage, useLibraryCoverage } from '@/lib/libraryQuery';
import { fetchWriteRelayLists, outboxRelaysForCheck, recordFriendRelayResult } from '@/lib/friendRelays';

export function ProfilePersonCard({ pubkey, label = 'Profile' }: { pubkey: string; label?: string }) {
  const { data } = useAuthor(pubkey);
  const name = data?.metadata?.display_name || data?.metadata?.name || genUserName(pubkey);
  const picture = sanitizeUrl(data?.metadata?.picture);
  return <Link to={`/${nip19.npubEncode(pubkey)}`} className="group block min-w-0 rounded-lg p-2 text-left transition-colors hover:bg-white/[0.08] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"><span className="ostrify-avatar-ring block aspect-square w-full rounded-full shadow-lg motion-safe:transition-transform motion-safe:group-hover:scale-105"><span className="block size-full overflow-hidden rounded-full">{picture ? <img src={picture} alt={name} loading="lazy" decoding="async" className="size-full object-cover" /> : <span className="flex size-full items-center justify-center rounded-full bg-gradient-to-br from-emerald-900 to-slate-800 text-2xl text-white"><Users className="size-8" /></span>}</span></span><span className="mt-3 block truncate text-sm font-medium">{name}</span><span className="mt-1 block text-xs text-muted-foreground">{label}</span></Link>;
}

// Inline retry buttons: look and behave like links, with a visible hover, focus, and busy state.
export const retryButtonClass = 'cursor-pointer font-medium text-foreground underline underline-offset-4 transition-colors hover:text-primary focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-wait disabled:opacity-60';

// Must match the follow sets the notification bell counts as a follow of you.
const FOLLOWER_SET_IDS = ['ostrify-artists', 'ostrify-people'];

export function ProfileFollowers({ pubkey }: { pubkey: string }) {
  const [showAll, setShowAll] = useState(false);
  const client = useQueryClient();
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const readRelays = [...new Set([
    ...config.relayMetadata.relays.filter(relay => relay.read).map(relay => relay.url),
    ...getUserRelayUrls(config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? '', 'read', config.excludedUserRelayUrls, config.excludedUserRelayPubkey),
  ])].sort();
  const key = ['public-ostrify-followers-v3', pubkey, readRelays.join('|')];
  const coverage = useLibraryCoverage(key);
  const followers = useQuery({
    queryKey: key,
    enabled: readRelays.length > 0,
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const options = libraryReadRetryOptions(client, key);
      // The #p query only finds candidates: an unfollow no longer matches it.
      const candidates = await queryLibraryEvents(nostr, readRelays, [{ kinds: [30000], '#d': FOLLOWER_SET_IDS, '#p': [pubkey], limit: 500 }], AbortSignal.any([signal, AbortSignal.timeout(8000)]), options);
      const matching = candidates.events.filter(event => event.kind === 30000 && event.pubkey !== pubkey && /^[0-9a-f]{64}$/.test(event.pubkey) && FOLLOWER_SET_IDS.includes(event.tags.find(([name]) => name === 'd')?.[1] ?? '') && event.tags.some(([name, value]) => name === 'p' && value === pubkey));
      const previous = client.getQueryData<{ pubkeys: string[]; unconfirmed: boolean }>(key)?.pubkeys ?? [];
      const authors = [...new Set([...matching.map(event => event.pubkey), ...previous])];
      if (!authors.length) {
        saveLibraryCoverage(client, key, candidates);
        return { pubkeys: [], unconfirmed: false };
      }
      // Batch author-constrained follow-set reads, without #p, so unfollows can be seen.
      const filters = Array.from({ length: Math.ceil(authors.length / 50) }, (_, index) => {
        const batch = authors.slice(index * 50, index * 50 + 50);
        return { kinds: [30000], authors: batch, '#d': FOLLOWER_SET_IDS, limit: batch.length * 20 };
      });
      const checked = await queryLibraryEvents(nostr, readRelays, filters, AbortSignal.any([signal, AbortSignal.timeout(8000)]), options);
      // Outbox step: also check each author on the write relays they publish to (kind 10002).
      const authorRelays = await client.fetchQuery({
        queryKey: ['outbox-write-relays', authors.join('|')],
        staleTime: 10 * 60 * 1000,
        queryFn: () => fetchWriteRelayLists(nostr, readRelays, authors, AbortSignal.timeout(8000)),
      });
      const outboxRelays = outboxRelaysForCheck(authorRelays, readRelays);
      const outboxChecked = outboxRelays.length
        ? await queryLibraryEvents(nostr, outboxRelays, filters, AbortSignal.any([signal, AbortSignal.timeout(8000)]), { waitForAll: true })
        : null;
      for (const url of outboxRelays) recordFriendRelayResult(url, outboxChecked?.completedRelays.includes(url) ?? false);
      const checkedEvents = [...checked.events, ...(outboxChecked?.events ?? [])];
      // Coverage describes only the read relays; outbox relays are best-effort extras.
      const incompleteRelays = [...new Set([...candidates.incompleteRelays, ...checked.incompleteRelays])];
      saveLibraryCoverage(client, key, { complete: incompleteRelays.length === 0, incompleteRelays, completedRelays: readRelays.filter(relay => !incompleteRelays.includes(relay)) });
      const setIdOf = (event: NostrEvent) => event.tags.find(([name]) => name === 'd')?.[1] ?? '';
      const checkedAuthors = new Set(checkedEvents.filter(event => event.kind === 30000 && authors.includes(event.pubkey) && FOLLOWER_SET_IDS.includes(setIdOf(event))).map(event => event.pubkey));
      const followers = authors.filter(author => {
        const candidatesForAuthor = [...matching.filter(item => item.pubkey === author), ...checkedEvents.filter(item => item.pubkey === author)];
        // Any follow set that still lists you counts. Missing data is not evidence of an unfollow.
        const verdicts = FOLLOWER_SET_IDS.map(setId => {
          const event = reconcileLibraryEvent(client, author, 30000, setId, candidatesForAuthor.filter(item => setIdOf(item) === setId));
          return event ? event.tags.some(([name, value]) => name === 'p' && value === pubkey) : undefined;
        });
        if (verdicts.some(verdict => verdict === true)) return true;
        return verdicts.every(verdict => verdict === undefined) ? previous.includes(author) : false;
      });
      return { pubkeys: followers, unconfirmed: authors.some(author => !checkedAuthors.has(author)) };
    },
  });
  const pubkeys = followers.data?.pubkeys ?? [];
  // Header row: title on the left, See all on the right, like the other profile sections.
  const canToggle = !followers.isLoading && !followers.isError && pubkeys.length > 6;
  const header = <div className="flex items-center justify-between gap-3"><h2 className="text-xl font-bold tracking-tight sm:text-2xl">Followers</h2>{canToggle && <button type="button" aria-expanded={showAll} aria-controls="public-followers-list" onClick={() => setShowAll(value => !value)} className="shrink-0 text-xs font-semibold text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary">{showAll ? 'Show less' : 'See all'}</button>}</div>;
  const section = (children: React.ReactNode) => <section className="space-y-4 border-t border-border/80 py-5">{header}{children}</section>;
  if (followers.isLoading) return section(<div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">{Array.from({ length: 6 }, (_, index) => <Skeleton key={index} className="aspect-square w-full rounded-full" />)}</div>);
  if (followers.isError) return section(<p role="status" className="text-sm text-muted-foreground">Followers aren’t available from your relays right now.</p>);
  return section(<div className="space-y-3">
    {!readRelays.length && <p role="status" className="text-sm text-muted-foreground">Enable a read relay to check followers.</p>}
    {(coverage && !coverage.complete || followers.data?.unconfirmed) && <p role="status" className="text-sm text-muted-foreground">Some relays or current follow lists could not be checked; followers may be incomplete or out of date. <button type="button" className={retryButtonClass} disabled={followers.isFetching} onClick={() => void followers.refetch()}>{followers.isFetching ? 'Checking…' : 'Try again'}</button></p>}
    {!followers.data?.pubkeys.length ? <p className="text-sm text-muted-foreground">No Ostrify followers found in the relay responses received.</p> : <div id="public-followers-list" className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">{(showAll ? pubkeys : pubkeys.slice(0, 6)).map(follower => <ProfilePersonCard key={follower} pubkey={follower} />)}</div>}
  </div>);
}

