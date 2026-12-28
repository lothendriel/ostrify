import { useMemo } from "react";
import { useQueries } from "@tanstack/react-query";
import type { NPool } from "@nostrify/nostrify";
import { authorQueryKey, fetchAuthorData, type AuthorData } from "@/lib/authorQueries";
import { useAuthorReadRelays } from "@/hooks/useAuthor";
import { sanitizeUrl } from "@/lib/sanitize";

export interface CommunityChatProfile {
  name?: string;
  picture?: string;
}

/**
 * Kind-0 profiles for the authors currently shown in community chat.
 *
 * Uses the shared author cache and batched profile lookup with NIP-65 outbox fallback,
 * and checks the chat relays in addition to the user's read relays so participants are
 * not limited to profiles mirrored on the configured read relays.
 */
export function useCommunityChatProfiles(authors: readonly string[], nostr: NPool, chatRelays: readonly string[] = []): Record<string, CommunityChatProfile> {
  const authorReadRelays = useAuthorReadRelays();
  const authorKey = [...new Set(authors)].sort().join('|');
  const authorList = useMemo(() => authorKey ? authorKey.split('|') : [], [authorKey]);
  const chatRelayKey = chatRelays.join('|');
  const readRelays = useMemo(
    () => [...new Set([...authorReadRelays, ...chatRelayKey.split('|')])].filter(Boolean).sort(),
    [authorReadRelays, chatRelayKey],
  );
  const results = useQueries({
    queries: authorList.map(pubkey => ({
      queryKey: authorQueryKey(pubkey),
      enabled: !!pubkey,
      staleTime: 5 * 60 * 1000,
      retry: 1,
      queryFn: (): Promise<AuthorData> => fetchAuthorData(nostr, pubkey, readRelays),
    })),
  });

  const profiles: Record<string, CommunityChatProfile> = {};
  for (let index = 0; index < authorList.length; index += 1) {
    const metadata = results[index]?.data?.metadata;
    if (!metadata) continue;
    const name = metadata.display_name || metadata.name;
    const picture = sanitizeUrl(metadata.picture);
    profiles[authorList[index]] = {
      ...(name ? { name } : {}),
      ...(picture ? { picture } : {}),
    };
  }
  return profiles;
}
