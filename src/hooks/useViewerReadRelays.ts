import { useAppContext } from '@/hooks/useAppContext';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { getUserRelayUrls } from '@/lib/appRelays';

/**
 * Relays used for public profile lookups: Ostrify's read relays plus the viewer's own NIP-65 read
 * relays. Sorted so the list can be used as a stable query-key part.
 */
export function useViewerReadRelays(): string[] {
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  return [...new Set([
    ...config.relayMetadata.relays.filter(relay => relay.read).map(relay => relay.url),
    ...getUserRelayUrls(config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? '', 'read', config.excludedUserRelayUrls, config.excludedUserRelayPubkey),
  ])].sort();
}
