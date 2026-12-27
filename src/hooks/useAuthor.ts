import { useNostr } from '@nostrify/react';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { normalizeRelayAddress } from '@/lib/appRelays';
import { useAppContext } from '@/hooks/useAppContext';
import { authorDisplayName, authorQueryKey, fetchAuthorData, type AuthorData } from '@/lib/authorQueries';

export { authorDisplayName, authorQueryKey, fetchAuthorData };
export type { AuthorData };

export function useAuthorReadRelays(): string[] {
  const { config } = useAppContext();
  return useMemo(() => {
    const relays = config?.relayMetadata?.relays ?? [];
    const excludedRead = config?.excludedUserRelays?.read ?? [];
    const excluded = new Set(excludedRead.map(normalizeRelayAddress));
    return [...new Set(relays
      .filter(relay => relay.read && !excluded.has(normalizeRelayAddress(relay.url)))
      .map(relay => relay.url))].sort();
  }, [config]);
}

export function useAuthor(pubkey: string | undefined) {
  const { nostr } = useNostr();
  // Same relays the connection pool routes to, so a lookup and the pool agree on where to look.
  const readRelays = useAuthorReadRelays();
  const queryKey = authorQueryKey(pubkey ?? '');

  return useQuery<AuthorData>({
    queryKey,
    queryFn: async () => {
      if (!pubkey) {
        return {};
      }
      return fetchAuthorData(nostr, pubkey, readRelays);
    },
    staleTime: 5 * 60 * 1000, // Keep cached data fresh for 5 minutes
    enabled: !!pubkey,
    retry: 1,
  });
}
