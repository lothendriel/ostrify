/**
 * Which relays the Home feed asks for music.
 *
 * Relays that have been failing (and are cooling down) are skipped so the feed is not held up by
 * a relay that is not answering. If every relay is cooling down, all of them are tried anyway:
 * a slow feed is better than an empty one.
 */
import { isRelayCoolingDown } from './relayHealth';

export function homeReadRelays(relays: string[], now = Date.now()): string[] {
  const unique = [...new Set(relays)].sort();
  const healthy = unique.filter((url) => !isRelayCoolingDown(url, now));
  return healthy.length ? healthy : unique;
}
