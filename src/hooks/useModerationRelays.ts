import { useMemo } from 'react';
import { useAppContext } from '@/hooks/useAppContext';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { getUserRelayUrls } from '@/lib/appRelays';
import { moderationRelayUrls } from '@/lib/moderationRelays';

/**
 * Relays used to read and publish moderation lists. Besides the fixed moderation relays, this
 * includes the app's write relays and the logged-in account's NIP-65 write (outbox) relays, so a
 * moderator's update reaches whatever relays will accept it and stays readable by visitors.
 */
export function useModerationRelays(): string[] {
  const { config } = useAppContext();
  const { user } = useCurrentUser();
  const relayMetadata = config.relayMetadata.relays;
  const userRelayMetadata = config.userRelayMetadata;
  const userRelayPubkey = config.userRelayPubkey;
  const excludedUserRelays = config.excludedUserRelays;
  const userPubkey = user?.pubkey ?? '';

  return useMemo(() => {
    const userWriteRelays = getUserRelayUrls(
      userRelayMetadata,
      userRelayPubkey,
      userPubkey,
      'write',
      excludedUserRelays,
    ).map(url => ({ url, read: false, write: true }));
    return moderationRelayUrls([...relayMetadata, ...userWriteRelays]);
  }, [relayMetadata, userRelayMetadata, userRelayPubkey, excludedUserRelays, userPubkey]);
}
