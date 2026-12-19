import { verifyEvent } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import {
  BLOCKLIST_KIND,
  BLOCKLIST_MODERATOR_PUBKEYS,
  isBlocklistModerator,
  resolveBlockedArtists,
  type ArtistBlocklistNostr,
  type BlocklistEntry,
  type BlocklistList,
} from '@/lib/artistBlocklist';
import { isNewerReplaceableEvent } from '@/lib/libraryQuery';
import { AUDIOBOOK_REPORT_LABEL, AUDIOBOOK_REPORT_NAMESPACE, parseNostrAudiobookCatalogId } from '@/lib/audiobooks';

/**
 * Book-level takedowns. Each moderator keeps one replaceable list of audiobooks removed from
 * Ostrify; entries are keyed by the book's catalog ID (`<publisher pubkey>_<album_id>`).
 * Blocking a publisher entirely is still done with the artist blocklist.
 */
export const TAKEDOWN_LIST_ID = 'ostrify-audiobook-takedowns-v1';
const STORAGE_KEY = 'ostrify-audiobook-takedowns-v1';
const TAKEDOWN_TAG = 'book';

export const AUDIOBOOK_REPORT_KIND = 1984;
export const AUDIOBOOK_REPORT_MAX_LENGTH = 1000;

export interface AudiobookReport {
  id: string;
  reporter: string;
  catalogId: string;
  reason: string;
  createdAt: number;
}

/** Parse one moderator's takedown list. Returns undefined for anything that isn't a valid, signed list. */
export function parseTakedownEvent(event: NostrEvent): BlocklistList | undefined {
  if (event.kind !== BLOCKLIST_KIND || !isBlocklistModerator(event.pubkey) || !verifyEvent(event)) return undefined;
  if (!event.tags.some(([name, value]) => name === 'd' && value === TAKEDOWN_LIST_ID)) return undefined;
  const entries = new Map<string, BlocklistEntry>();
  for (const tag of event.tags) {
    const catalogId = tag[1] ?? '';
    if (tag[0] !== TAKEDOWN_TAG || !parseNostrAudiobookCatalogId(catalogId)) continue;
    const action = tag[2];
    if (action !== 'block' && action !== 'unblock') continue;
    const at = Number(tag[3]);
    entries.set(catalogId, { action, at: Number.isFinite(at) ? at : event.created_at });
  }
  return { pubkey: event.pubkey, createdAt: event.created_at, entries };
}

/** Fetch the newest takedown list from each moderator. `answered` counts relays that responded. */
export async function fetchTakedownLists(nostr: ArtistBlocklistNostr, relays: string[]): Promise<{ lists: BlocklistList[]; answered: number }> {
  const results = await Promise.allSettled(relays.map(relay => nostr.relay(relay).query(
    [{ kinds: [BLOCKLIST_KIND], authors: [...BLOCKLIST_MODERATOR_PUBKEYS], '#d': [TAKEDOWN_LIST_ID], limit: 20 }],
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
  const lists = [...newest.values()].map(parseTakedownEvent).filter((list): list is BlocklistList => !!list);
  return { lists, answered };
}

/** Combine both moderators' lists. The newest decision per book wins; on a tie, the takedown wins. */
export function resolveTakedowns(lists: BlocklistList[]): Map<string, { by: string; at: number }> {
  return resolveBlockedArtists(lists);
}

/** Unsigned replaceable event holding a moderator's full takedown list. */
export function takedownTemplate(entries: Map<string, BlocklistEntry>) {
  const tags = [
    ['d', TAKEDOWN_LIST_ID],
    ['alt', 'Ostrify audiobook takedowns: audiobooks removed from Ostrify by moderators'],
    ...[...entries].map(([catalogId, entry]) => [TAKEDOWN_TAG, catalogId, entry.action, String(entry.at)]),
  ];
  return { kind: BLOCKLIST_KIND, content: '', tags, created_at: Math.floor(Date.now() / 1000) };
}

/** Unsigned NIP-56 report asking the moderators to review an audiobook. */
export function audiobookReportTemplate(catalogId: string, reason: string) {
  const parsed = parseNostrAudiobookCatalogId(catalogId);
  const content = reason.trim();
  if (!parsed) throw new Error('This audiobook can’t be reported.');
  if (!content) throw new Error('Describe the problem so the moderators can review it.');
  if (content.length > AUDIOBOOK_REPORT_MAX_LENGTH) throw new Error(`Keep the report under ${AUDIOBOOK_REPORT_MAX_LENGTH} characters.`);
  return {
    kind: AUDIOBOOK_REPORT_KIND,
    content,
    tags: [
      ['p', parsed.pubkey, 'other'],
      ['L', AUDIOBOOK_REPORT_NAMESPACE],
      ['l', AUDIOBOOK_REPORT_LABEL, AUDIOBOOK_REPORT_NAMESPACE],
      [TAKEDOWN_TAG, catalogId],
    ],
    created_at: Math.floor(Date.now() / 1000),
  };
}

export function parseAudiobookReport(event: NostrEvent): AudiobookReport | undefined {
  if (event.kind !== AUDIOBOOK_REPORT_KIND || !verifyEvent(event)) return undefined;
  if (!event.tags.some(([name, value, namespace]) => name === 'l' && value === AUDIOBOOK_REPORT_LABEL && namespace === AUDIOBOOK_REPORT_NAMESPACE)) return undefined;
  const catalogId = event.tags.find(([name]) => name === TAKEDOWN_TAG)?.[1] ?? '';
  if (!parseNostrAudiobookCatalogId(catalogId)) return undefined;
  return { id: event.id, reporter: event.pubkey, catalogId, reason: event.content.slice(0, AUDIOBOOK_REPORT_MAX_LENGTH), createdAt: event.created_at };
}

// ---- Shared store, synchronous so it works inside query functions. ----

function readStored(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string' && !!parseNostrAudiobookCatalogId(item)) : []);
  } catch {
    return new Set();
  }
}

let takenDown = readStored();

/** True when the moderators removed this book from Ostrify. Applies to everyone, including the publisher. */
export function isAudiobookTakenDown(catalogId: string | undefined): boolean {
  return !!catalogId && takenDown.has(catalogId);
}

/** Replace the store with the latest resolved list. Returns true when the set changed. */
export function setTakenDownAudiobooks(catalogIds: Iterable<string>): boolean {
  const next = new Set(catalogIds);
  const changed = next.size !== takenDown.size || [...next].some(catalogId => !takenDown.has(catalogId));
  if (!changed) return false;
  takenDown = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...next]));
  } catch { /* Storage can be unavailable; the list is still applied for this session. */ }
  return true;
}
