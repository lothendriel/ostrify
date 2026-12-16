/**
 * The account's own NIP-65 relay list (kind 10002): reading one from a published event, building the
 * tags to publish, and accepting a relay address typed by hand.
 *
 * Relay addresses in a published list are untrusted input, so only plain `ws:` or `wss:` addresses
 * without credentials are accepted. Order is kept: relays are listed in the order the author wrote
 * them, and a relay that appears twice keeps its first position and its last marker.
 */
import type { NostrEvent } from '@nostrify/nostrify';
import { normalizeRelayAddress } from '@/lib/appRelays';
import { normalizeRelayUrl } from '@/lib/outboxRelays';

/** One relay in a NIP-65 list: where the account reads from and where it publishes to. */
export interface Nip65Relay {
  url: string;
  read: boolean;
  write: boolean;
}

/**
 * Relays from a kind 10002 event. A plain `r` tag means read and write, `read` and `write` markers
 * narrow that, and any address that is not a usable relay is dropped.
 */
export function parseNip65Relays(event: NostrEvent | undefined): Nip65Relay[] {
  if (!event) return [];
  const relays = event.tags.flatMap(([name, value, marker]): Nip65Relay[] => {
    if (name !== 'r') return [];
    const url = normalizeRelayUrl(value);
    return url ? [{ url, read: marker !== 'write', write: marker !== 'read' }] : [];
  });
  return [...new Map(relays.map(relay => [normalizeRelayAddress(relay.url), relay])).values()];
}

/**
 * Tags for publishing a kind 10002 event. NIP-65 gives a relay used in both directions the unmarked
 * `r` tag, so other clients do not read a preference into it that was never expressed.
 */
export function nip65Tags(relays: Nip65Relay[]): string[][] {
  return relays.map(relay => (relay.read && relay.write
    ? ['r', relay.url]
    : ['r', relay.url, relay.read ? 'read' : 'write']));
}

/**
 * A relay address typed by hand. A bare host gets `wss://`, and only `ws:`/`wss:` addresses without
 * credentials are accepted, so a pasted `https://` address is rejected rather than connected to.
 */
export function parseRelayInput(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return normalizeRelayUrl(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `wss://${trimmed}`);
}

/** Where a relay list is written; used to decide whether two lists are the same list. */
export function relayListSignature(relays: Nip65Relay[]): string {
  return relays.map(relay => `${normalizeRelayAddress(relay.url)}:${relay.read ? 'r' : ''}${relay.write ? 'w' : ''}`).join('|');
}
