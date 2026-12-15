import { verifyEvent, nip19 } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import type { useNostr } from '@nostrify/react';
import { CHAT_OWNER } from '@/lib/chat';
import { isNewerReplaceableEvent } from '@/lib/libraryQuery';

/** The two accounts that can block artists site-wide. Only these keys' lists are honored. */
export const BLOCKLIST_MODERATOR_PUBKEYS: readonly string[] = [
  CHAT_OWNER,
  '266872954d8054eef7af09b06bc0b950f73da500553e192aa700532a4d94119a',
];

export const BLOCKLIST_KIND = 30078;
export const BLOCKLIST_ID = 'ostrify-artist-blocklist-v1';
const STORAGE_KEY = 'ostrify-artist-blocklist-v1';
const HEX64 = /^[0-9a-f]{64}$/;

export type BlocklistAction = 'block' | 'unblock';
export type BlocklistEntry = { action: BlocklistAction; at: number };
export type BlocklistList = { pubkey: string; createdAt: number; entries: Map<string, BlocklistEntry> };
export type BlockedArtist = { by: string; at: number };
export type ArtistBlocklistNostr = ReturnType<typeof useNostr>['nostr'];

export function isBlocklistModerator(pubkey: string | undefined): boolean {
  return !!pubkey && BLOCKLIST_MODERATOR_PUBKEYS.includes(pubkey);
}

/** Accepts an npub or a 64-character hex pubkey. Returns lowercase hex, or undefined. */
export function parseArtistPubkey(input: string): string | undefined {
  const value = input.trim();
  if (HEX64.test(value.toLowerCase())) return value.toLowerCase();
  try {
    const decoded = nip19.decode(value);
    return decoded.type === 'npub' ? decoded.data : undefined;
  } catch {
    return undefined;
  }
}

/** Parse one moderator's list. Returns undefined for anything that isn't a valid, signed blocklist. */
export function parseBlocklistEvent(event: NostrEvent): BlocklistList | undefined {
  if (event.kind !== BLOCKLIST_KIND || !isBlocklistModerator(event.pubkey) || !verifyEvent(event)) return undefined;
  if (!event.tags.some(([name, value]) => name === 'd' && value === BLOCKLIST_ID)) return undefined;
  const entries = new Map<string, BlocklistEntry>();
  for (const tag of event.tags) {
    const pubkey = (tag[1] ?? '').toLowerCase();
    if (tag[0] !== 'p' || !HEX64.test(pubkey)) continue;
    const action = tag[2];
    if (action !== 'block' && action !== 'unblock') continue;
    const at = Number(tag[3]);
    entries.set(pubkey, { action, at: Number.isFinite(at) ? at : event.created_at });
  }
  return { pubkey: event.pubkey, createdAt: event.created_at, entries };
}

/** Fetch the newest list from each moderator across the given relays. `answered` counts relays that responded. */
export async function fetchBlocklists(nostr: ArtistBlocklistNostr, relays: string[]): Promise<{ lists: BlocklistList[]; answered: number }> {
  const results = await Promise.allSettled(relays.map(relay => nostr.relay(relay).query(
    [{ kinds: [BLOCKLIST_KIND], authors: [...BLOCKLIST_MODERATOR_PUBKEYS], '#d': [BLOCKLIST_ID], limit: 20 }],
    { signal: AbortSignal.timeout(8000) },
  )));
  const newest = new Map<string, NostrEvent>();
  let answered = 0;
  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    answered++;
    for (const event of result.value) {
      const prior = newest.get(event.pubkey);
      if (!prior || isNewerReplaceableEvent(event, prior)) newest.set(event.pubkey, event);
    }
  }
  const lists = [...newest.values()].map(parseBlocklistEvent).filter((list): list is BlocklistList => !!list);
  return { lists, answered };
}

/**
 * Combine both moderators' lists. For each artist the newest decision wins;
 * on a tie, blocking wins so a blocked artist is never shown by accident.
 */
export function resolveBlockedArtists(lists: BlocklistList[]): Map<string, BlockedArtist> {
  const best = new Map<string, { list: BlocklistList; entry: BlocklistEntry }>();
  for (const list of lists) {
    for (const [pubkey, entry] of list.entries) {
      const prior = best.get(pubkey);
      if (!prior || entry.at > prior.entry.at || (entry.at === prior.entry.at && entry.action === 'block')) best.set(pubkey, { list, entry });
    }
  }
  const blocked = new Map<string, BlockedArtist>();
  for (const [pubkey, { list, entry }] of best) {
    if (entry.action === 'block') blocked.set(pubkey, { by: list.pubkey, at: entry.at });
  }
  return blocked;
}

/** Unsigned replaceable event holding a moderator's full list. */
export function blocklistTemplate(entries: Map<string, BlocklistEntry>) {
  const tags = [
    ['d', BLOCKLIST_ID],
    ['alt', 'Ostrify artist blocklist: artists hidden from Ostrify by moderators'],
    ...[...entries].map(([pubkey, entry]) => ['p', pubkey, entry.action, String(entry.at)]),
  ];
  return { kind: BLOCKLIST_KIND, content: '', tags, created_at: Math.floor(Date.now() / 1000) };
}

// ---- Shared store used by every discovery filter (synchronous, so it works inside query functions). ----

function readStored(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string' && HEX64.test(item)) : []);
  } catch {
    return new Set();
  }
}

let blockedSet = readStored();
const blockListeners = new Set<() => void>();

/** True when the artist is blocked from every Ostrify surface. */
export function isBlockedArtist(pubkey: string | undefined): boolean {
  return !!pubkey && blockedSet.has(pubkey.toLowerCase());
}

/** Replace the store with the latest resolved list. Returns true when the set changed. */
export function setBlockedArtists(pubkeys: Iterable<string>): boolean {
  const next = new Set(pubkeys);
  const changed = next.size !== blockedSet.size || [...next].some(pubkey => !blockedSet.has(pubkey));
  if (!changed) return false;
  blockedSet = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...next]));
  } catch { /* Storage can be unavailable; the list is still applied for this session. */ }
  for (const listener of blockListeners) listener();
  return true;
}

/** Run `listener` whenever the blocked set changes. Returns a function that stops listening. */
export function subscribeBlockedArtists(listener: () => void): () => void {
  blockListeners.add(listener);
  return () => {
    blockListeners.delete(listener);
  };
}

/** Snapshot of the blocked set, for `useSyncExternalStore`. Changes identity only when the set changes. */
export function getBlockedArtistsSnapshot(): ReadonlySet<string> {
  return blockedSet;
}
