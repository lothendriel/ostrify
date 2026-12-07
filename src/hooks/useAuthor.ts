import { type NostrEvent, type NostrMetadata, NSchema as n } from '@nostrify/nostrify';
import { useNostr } from '@nostrify/react';
import { useQuery } from '@tanstack/react-query';
import { fetchProfileEvents, newestProfile } from '@/lib/profileBatch';

export function useAuthor(pubkey: string | undefined, options: { persistForPublicArtistPage?: boolean } = {}) {
  const { nostr } = useNostr();
  const queryKey = options.persistForPublicArtistPage
    ? ['nostr', 'author', pubkey ?? '', 'public-artist-page']
    : ['nostr', 'author', pubkey ?? ''];

  return useQuery<{ event?: NostrEvent; metadata?: NostrMetadata }>({
    queryKey,
    queryFn: async () => {
      if (!pubkey) {
        return {};
      }

      // Profile requests made together share one relay query (see profileBatch).
      const events = await fetchProfileEvents(nostr, pubkey);
      const event = newestProfile(events, pubkey);

      if (!event) {
        throw new Error('No event found');
      }

      try {
        const metadata = n.json().pipe(n.metadata()).parse(event.content);
        return { metadata, event };
      } catch {
        return { event };
      }
    },
    staleTime: 5 * 60 * 1000, // Keep cached data fresh for 5 minutes
    enabled: !!pubkey,
    retry: 1,
  });
}
