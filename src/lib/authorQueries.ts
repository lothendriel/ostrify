import { type NostrEvent, type NostrMetadata, NSchema as n } from '@nostrify/nostrify';
import { fetchProfileEvents, newestProfile } from '@/lib/profileBatch';

export interface AuthorData {
  event?: NostrEvent;
  metadata?: NostrMetadata;
  /** True when the kind 0 event exists but its content is not valid metadata JSON. */
  metadataInvalid?: boolean;
}

/** The key `useAuthor` keeps a profile under, for reading a profile a page has already loaded. */
export function authorQueryKey(pubkey: string): ['nostr', 'author', string] {
  return ['nostr', 'author', pubkey];
}

/** A profile's display name, or its name, or undefined when it has neither. */
export function authorDisplayName(data: AuthorData | undefined): string | undefined {
  return data?.metadata?.display_name || data?.metadata?.name || undefined;
}

export async function fetchAuthorData(nostr: Parameters<typeof fetchProfileEvents>[0], pubkey: string, readRelays: string[]): Promise<AuthorData> {
  if (!pubkey) {
    return {};
  }

  // Profile requests made together share one relay query (see profileBatch).
  const result = await fetchProfileEvents(nostr, pubkey, { readRelays });
  const event = newestProfile(result.events, pubkey);

  if (!event) {
    // Only report "not found" when every relay finished checking; partial or failed lookups
    // are errors so the page can say the profile could not be verified rather than absent.
    if (!result.complete) throw new Error('Couldn’t verify this profile from relays.');
    return {};
  }

  try {
    const metadata = n.json().pipe(n.metadata()).parse(event.content);
    return { event, metadata };
  } catch {
    return { event, metadataInvalid: true };
  }
}
