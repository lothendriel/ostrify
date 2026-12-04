import { useMemo } from 'react';
import { useAppContext } from '@/hooks/useAppContext';
import { chatRelayUrls } from '@/lib/chat';

/** The chat relays, using the spellings configured in the app's relay list. */
export function useChatRelays(): string[] {
  const { config } = useAppContext();
  // NPool caches connections by exact URL, so reuse configured spellings of the same relay.
  const relayUrlsKey = config.relayMetadata.relays.map(relay => relay.url).join('|');
  return useMemo(() => chatRelayUrls(relayUrlsKey.split('|').filter(Boolean)), [relayUrlsKey]);
}
