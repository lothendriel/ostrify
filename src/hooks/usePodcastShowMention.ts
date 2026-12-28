import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent } from '@nostrify/nostrify';
import { useAuthorReadRelays } from '@/hooks/useAuthor';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useShareMention, type ShareMention } from '@/hooks/useShareMention';
import { PROFILE_SEARCH_RELAYS } from '@/lib/sources';
import {
  profileMetadataFromEvent,
  selectPodcastShowProfile,
  type PodcastShowIdentity,
  type ShowProfileCandidate,
} from '@/lib/podcastShowIdentity';

const SEARCH_LIMIT = 40;
const SEARCH_TIMEOUT_MS = 5000;
const SEARCH_TITLE_MAX = 120;
const RESULT_STALE_MS = 30 * 60 * 1000;

interface ResolvedShowProfile {
  pubkey: string;
  name?: string;
}

/**
 * Resolves the Nostr account of a podcast show that has no pubkey in the catalog data
 * (for example a Fountain or Podcast Index show). The show is found with a NIP-50 kind 0
 * search and verified against its title, website, Fountain ID, or feed GUID before use.
 */
export function usePodcastShowMention(identity: PodcastShowIdentity | undefined): ShareMention | undefined {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const readRelays = useAuthorReadRelays();
  const title = identity?.title?.replace(/\s+/g, ' ').trim().slice(0, SEARCH_TITLE_MAX) || undefined;
  const website = identity?.website;
  const fountainShowId = identity?.fountainShowId;
  const feedGuid = identity?.feedGuid;
  const relays = useMemo(
    () => [...new Set([...readRelays, ...PROFILE_SEARCH_RELAYS])].sort(),
    [readRelays],
  );
  const relayKey = relays.join('|');
  const identityKey = [title?.toLowerCase() ?? '', website ?? '', fountainShowId ?? '', feedGuid ?? ''].join('|');

  const query = useQuery<ResolvedShowProfile | null>({
    queryKey: ['podcast-show-mention', identityKey, relayKey, user?.pubkey ?? 'public'],
    enabled: !!title && relays.length > 0,
    staleTime: RESULT_STALE_MS,
    gcTime: RESULT_STALE_MS,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!title) return null;
      const results = await Promise.allSettled(relays.map(relay =>
        nostr.relay(relay).query([{ kinds: [0], search: title, limit: SEARCH_LIMIT }], {
          signal: AbortSignal.any([signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)]),
        }),
      ));
      const newest = new Map<string, NostrEvent>();
      for (const result of results) {
        if (result.status !== 'fulfilled') continue;
        for (const event of result.value) {
          if (event.kind !== 0 || !/^[0-9a-f]{64}$/i.test(event.pubkey)) continue;
          const pubkey = event.pubkey.toLowerCase();
          const previous = newest.get(pubkey);
          if (!previous || event.created_at > previous.created_at) newest.set(pubkey, event);
        }
      }
      const profiles = [...newest.values()]
        .map(profileMetadataFromEvent)
        .filter((profile): profile is ShowProfileCandidate => !!profile);
      const selected = selectPodcastShowProfile({ title, website, fountainShowId, feedGuid }, profiles, user?.pubkey);
      return selected ? { pubkey: selected.pubkey, name: selected.displayName ?? selected.name } : null;
    },
  });

  return useShareMention(query.data?.pubkey, query.data?.name ?? identity?.title ?? identity?.publisher);
}
