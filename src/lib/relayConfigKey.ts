/**
 * A stable description of the relay set Ostrify is configured to use.
 *
 * AppProvider rebuilds the config objects on every render, so comparing object identity would
 * treat every config change as a relay change. Comparing this key instead means queries are only
 * invalidated when the relays that would answer them actually change.
 */

export interface RelayConfigMetadata {
  relays: { url: string; read: boolean; write: boolean }[];
}

export interface RelayConfigExclusions {
  pubkey: string;
  read: string[];
  write: string[];
}

function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase();
}

function normalizeList(urls: string[]): string {
  return [...new Set(urls.map(normalizeUrl))].sort().join(',');
}

export function relayConfigKey(metadata: RelayConfigMetadata, exclusions: RelayConfigExclusions): string {
  const relays = metadata.relays
    .map((relay) => `${normalizeUrl(relay.url)}:${relay.read ? 'r' : '-'}${relay.write ? 'w' : '-'}`)
    .sort()
    .join('|');
  return [
    relays,
    exclusions.pubkey,
    normalizeList(exclusions.read),
    normalizeList(exclusions.write),
  ].join(';');
}
