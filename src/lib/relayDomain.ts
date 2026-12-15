import { DROPS_MUSIC_RELAY } from '@/lib/sources';
import { isRequiredAppRelay, normalizeRelayAddress } from '@/lib/appRelays';

/** Short host name for a relay URL, e.g. `wss://relay.damus.io/` → `relay.damus.io`. */
export function relayDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/**
 * Relays that are queried for discovery but are not counted in failure badges.
 * Ostrify's catalog relay and the shared DROPS relay are best-effort extras.
 */
export function isCountedRelay(url: string): boolean {
  return !isRequiredAppRelay(url) && normalizeRelayAddress(url) !== normalizeRelayAddress(DROPS_MUSIC_RELAY);
}

/** Unique, counted relays in first-seen order. */
export function uniqueCountedRelays(urls: string[]): string[] {
  return [...new Set(urls.filter(isCountedRelay))];
}
