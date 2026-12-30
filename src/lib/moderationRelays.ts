import { normalizeRelayAddress, OSTRIFY_RELAY_URL } from '@/lib/appRelays';
import { CHAT_RELAYS } from '@/lib/chat';

/**
 * Public relays that moderation lists (artist blocklist, audiobook takedowns) are always read from
 * and published to. The chat relays keep existing lists reachable; the extra large public relays
 * and Ostrify's own relay keep moderation state available when one or two relays are down.
 */
export const MODERATION_BASE_RELAYS = [
  ...CHAT_RELAYS,
  'wss://relay.damus.io/',
  'wss://relay.ditto.pub/',
  OSTRIFY_RELAY_URL,
];

/**
 * Build the moderation relay set: the base moderation relays (using their configured spelling when
 * one exists), plus every write relay available to the app, including the current account's NIP-65
 * write (outbox) relays. URLs are deduplicated by normalized address.
 */
export function moderationRelayUrls(configured: { url: string; write: boolean }[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  const add = (url: string) => {
    const key = normalizeRelayAddress(url);
    if (!key || seen.has(key)) return;
    seen.add(key);
    result.push(url);
  };

  for (const base of MODERATION_BASE_RELAYS) {
    const match = configured.find(relay => normalizeRelayAddress(relay.url) === normalizeRelayAddress(base));
    add(match?.url ?? base);
  }
  for (const relay of configured) {
    if (relay.write) add(relay.url);
  }
  return result;
}
