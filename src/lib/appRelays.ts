import type { RelayMetadata, UserRelayExclusions } from '@/contexts/AppContext';

/**
 * Ostrify's recommended relay defaults. These initialize the app-specific
 * relay configuration and are not imported from or published to NIP-65.
 */
export const OSTRIFY_RELAY_URL = 'wss://relay.studio314.us/nostrrelay/ostrify';

export function normalizeRelayAddress(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase();
}

export function isRequiredAppRelay(url: string): boolean {
  return normalizeRelayAddress(url) === normalizeRelayAddress(OSTRIFY_RELAY_URL);
}

/** No local switches are off. */
export const NO_USER_RELAY_EXCLUSIONS: UserRelayExclusions = { pubkey: '', read: [], write: [] };

/** Normalized URLs switched off for `purpose`, or none when the switches belong to another account. */
function switchedOff(exclusions: UserRelayExclusions, userPubkey: string, purpose: 'read' | 'write'): Set<string> {
  return new Set(exclusions.pubkey === userPubkey ? exclusions[purpose].map(normalizeRelayAddress) : []);
}

/**
 * Relay URLs from the account's NIP-65 list that carry `permission` (the list's marker), minus relays
 * switched off for `purpose`. Reads use `purpose: 'read'`, and publishing uses `purpose: 'write'`.
 * Syncing a library both reads and publishes, so it passes `purpose: 'both'` to honor either switch.
 */
export function getUserRelayUrls(
  userRelays: RelayMetadata,
  relayListPubkey: string,
  userPubkey: string,
  permission: 'read' | 'write',
  exclusions: UserRelayExclusions = NO_USER_RELAY_EXCLUSIONS,
  purpose: 'read' | 'write' | 'both' = permission,
): string[] {
  if (!userPubkey || relayListPubkey !== userPubkey) return [];
  const excluded = purpose === 'both'
    ? new Set([...switchedOff(exclusions, userPubkey, 'read'), ...switchedOff(exclusions, userPubkey, 'write')])
    : switchedOff(exclusions, userPubkey, purpose);
  return userRelays.relays
    .filter(relay => relay[permission] && !excluded.has(normalizeRelayAddress(relay.url)))
    .map(relay => relay.url);
}

/**
 * Read locations for the current user's authored data: app-readable relays plus their NIP-65 write
 * relays. Those write relays are read from, so the read switch applies to them.
 */
export function getUserDataReadRelays(
  appRelays: RelayMetadata,
  userRelays: RelayMetadata,
  relayListPubkey: string,
  userPubkey: string,
  exclusions: UserRelayExclusions = NO_USER_RELAY_EXCLUSIONS,
): string[] {
  return [...new Set([
    ...appRelays.relays.filter(relay => relay.read).map(relay => relay.url),
    ...getUserRelayUrls(userRelays, relayListPubkey, userPubkey, 'write', exclusions, 'read'),
  ])].sort();
}

/**
 * Write locations for the current user's authored data: the app's write relays plus their NIP-65 write
 * relays, minus any switched off locally. Events other clients look up from the author (listening
 * statuses, room records) go to both, so a client that reads a user's own relays finds them.
 */
export function getUserDataWriteRelays(
  appRelays: RelayMetadata,
  userRelays: RelayMetadata,
  relayListPubkey: string,
  userPubkey: string,
  exclusions: UserRelayExclusions = NO_USER_RELAY_EXCLUSIONS,
): string[] {
  const excluded = switchedOff(exclusions, userPubkey, 'write');
  return [...new Set([
    ...appRelays.relays.filter(relay => relay.write && !excluded.has(normalizeRelayAddress(relay.url))).map(relay => relay.url),
    ...getUserRelayUrls(userRelays, relayListPubkey, userPubkey, 'write', exclusions, 'write'),
  ])];
}

export const APP_RELAYS: RelayMetadata = {
  relays: [
    // Ostrify's own catalog and user-library relay; always available to read and publish.
    { url: OSTRIFY_RELAY_URL, read: true, write: true },
    // --- Music and podcast sources (read) ---
    // DROPS is dedicated to Nostr kind 36787 music tracks.
    { url: 'wss://drops.basspistol.org/', read: true, write: false },
    // Lightning FM's artist catalog uses kind 31337; reads are public.
    { url: 'wss://relay.lightning.fm/', read: true, write: false },
    // Wavlake is the biggest source of artist-published music tracks.
    { url: 'wss://relay.wavlake.com/', read: true, write: false },
    // Fountain hosts podcasts, music, and NIP-53 streams.
    { url: 'wss://relay.fountain.fm/', read: true, write: false },
    // TuneStr's community uses Lightning Relay and nostr.land for live music events.
    { url: 'wss://lightningrelay.com/', read: true, write: false },
    { url: 'wss://nostr.land/', read: true, write: false },

    // --- Additional community and discovery relays ---
    { url: 'wss://nos.lol/', read: true, write: true },
    { url: 'wss://relay.nostr.net/', read: true, write: true },
    { url: 'wss://nostr.wine/', read: true, write: false },
    { url: 'wss://relay.noswhere.com/', read: true, write: false },
    // Specializes in profiles/metadata — resolves artist names & avatars.
    { url: 'wss://purplepag.es/', read: true, write: false },
  ],
  updatedAt: 0,
};
