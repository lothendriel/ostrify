import { verifyEvent } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import type { useNostr } from '@nostrify/react';
import { CHAT_OWNER } from '@/lib/chat';
import { isNewerReplaceableEvent } from '@/lib/libraryQuery';

/** The two Ostrify Chat moderators. Only these keys can hide or restore messages. */
export const CHAT_MODERATOR_PUBKEYS: readonly string[] = [
  CHAT_OWNER,
  '266872954d8054eef7af09b06bc0b950f73da500553e192aa700532a4d94119a',
];

export const CHAT_MODERATION_KIND = 30078;
export const CHAT_MODERATION_ID = 'ostrify-chat-moderation-v1';
const REASON_LENGTH = 280;
const HEX64 = /^[0-9a-f]{64}$/;

export type ModerationAction = 'hide' | 'show';
export type ModerationEntry = { action: ModerationAction; at: number };
export type HiddenMessage = { by: string; at: number; reason?: string };
export type ModeratorList = {
  pubkey: string;
  createdAt: number;
  entries: Map<string, ModerationEntry>;
  /** Moderator-only reasons, keyed by message id. Empty for viewers who cannot decrypt them. */
  reasons: Map<string, string>;
};

export interface Nip44Like {
  encrypt(pubkey: string, plaintext: string): Promise<string>;
  decrypt(pubkey: string, ciphertext: string): Promise<string>;
}
export type ModerationViewer = { pubkey: string; nip44?: Nip44Like };
export type ChatNostr = ReturnType<typeof useNostr>['nostr'];

export function isChatModerator(pubkey: string | undefined): boolean {
  return !!pubkey && CHAT_MODERATOR_PUBKEYS.includes(pubkey);
}

/** The other moderator. Reasons are encrypted between the two moderators, so either can read both lists. */
function otherModerator(pubkey: string): string | undefined {
  return CHAT_MODERATOR_PUBKEYS.find(key => key !== pubkey);
}

async function decryptReasons(content: string, viewer?: ModerationViewer): Promise<Map<string, string>> {
  const reasons = new Map<string, string>();
  if (!viewer?.nip44 || !content || !isChatModerator(viewer.pubkey)) return reasons;
  const peer = otherModerator(viewer.pubkey);
  if (!peer) return reasons;
  try {
    const parsed: unknown = JSON.parse(await viewer.nip44.decrypt(peer, content));
    if (parsed && typeof parsed === 'object') {
      for (const [id, reason] of Object.entries(parsed)) {
        if (HEX64.test(id) && typeof reason === 'string') reasons.set(id, reason.slice(0, REASON_LENGTH));
      }
    }
  } catch { /* Reasons are optional; hiding and restoring work without them. */ }
  return reasons;
}

/** Parse one moderator's list. Returns undefined for anything that isn't a valid moderation list. */
export async function parseModeratorList(event: NostrEvent, viewer?: ModerationViewer): Promise<ModeratorList | undefined> {
  if (event.kind !== CHAT_MODERATION_KIND || !isChatModerator(event.pubkey) || !verifyEvent(event)) return undefined;
  if (!event.tags.some(([name, value]) => name === 'd' && value === CHAT_MODERATION_ID)) return undefined;
  const entries = new Map<string, ModerationEntry>();
  for (const tag of event.tags) {
    const id = tag[1] ?? '';
    if (tag[0] !== 'e' || !HEX64.test(id)) continue;
    const action = tag[2];
    if (action !== 'hide' && action !== 'show') continue;
    const at = Number(tag[3]);
    entries.set(id, { action, at: Number.isFinite(at) ? at : event.created_at });
  }
  return { pubkey: event.pubkey, createdAt: event.created_at, entries, reasons: await decryptReasons(event.content, viewer) };
}

/** Fetch the newest list from each moderator across the given relays. `answered` counts relays that responded. */
export async function fetchModeratorLists(nostr: ChatNostr, relays: string[], viewer?: ModerationViewer): Promise<{ lists: ModeratorList[]; answered: number }> {
  const results = await Promise.allSettled(relays.map(relay => nostr.relay(relay).query(
    [{ kinds: [CHAT_MODERATION_KIND], authors: [...CHAT_MODERATOR_PUBKEYS], '#d': [CHAT_MODERATION_ID], limit: 20 }],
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
  const parsed = await Promise.all([...newest.values()].map(event => parseModeratorList(event, viewer)));
  return { lists: parsed.filter((list): list is ModeratorList => !!list), answered };
}

/**
 * Combine both moderators' lists. For each message, the newest action wins;
 * on a tie, hiding wins so a message is never shown by accident.
 */
export function resolveHiddenMessages(lists: ModeratorList[]): Map<string, HiddenMessage> {
  const best = new Map<string, { list: ModeratorList; entry: ModerationEntry }>();
  for (const list of lists) {
    for (const [id, entry] of list.entries) {
      const prior = best.get(id);
      if (!prior || entry.at > prior.entry.at || (entry.at === prior.entry.at && entry.action === 'hide')) best.set(id, { list, entry });
    }
  }
  const hidden = new Map<string, HiddenMessage>();
  for (const [id, { list, entry }] of best) {
    if (entry.action === 'hide') hidden.set(id, { by: list.pubkey, at: entry.at, reason: list.reasons.get(id) });
  }
  return hidden;
}

/** Build the unsigned replaceable event for a moderator's full list. */
export async function moderatorListTemplate(entries: Map<string, ModerationEntry>, reasons: Map<string, string>, viewer: ModerationViewer) {
  const peer = otherModerator(viewer.pubkey);
  if (!peer) throw new Error('This account is not a chat moderator.');
  const hiddenReasons = Object.fromEntries([...reasons].filter(([id]) => entries.get(id)?.action === 'hide'));
  const content = viewer.nip44 && Object.keys(hiddenReasons).length
    ? await viewer.nip44.encrypt(peer, JSON.stringify(hiddenReasons))
    : '';
  const tags = [
    ['d', CHAT_MODERATION_ID],
    ['alt', 'Ostrify chat moderation: messages hidden or restored by moderators'],
    ...[...entries].map(([id, entry]) => ['e', id, entry.action, String(entry.at)]),
  ];
  return { kind: CHAT_MODERATION_KIND, content, tags, created_at: Math.floor(Date.now() / 1000) };
}
