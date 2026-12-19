import type { NostrEvent } from '@nostrify/nostrify';
import { getEventHash, verifyEvent } from 'nostr-tools';

/**
 * What a NIP-17 gift wrap turned out to hold after the signer opened it. Remembering this per
 * account and per wrap lets the friends inbox and the room-invite inbox skip the same message
 * instead of opening it again on every load. Only the classification is stored — never a
 * message's text or any other decrypted content.
 */
export type WrapLabel = 'friend-message' | 'room-invite' | 'playlist-invite' | 'audiobook-report' | 'other';

/** Tag an Ostrify friend message carries inside its encrypted rumor. */
export const FRIEND_MESSAGE_TAG = 'ostrify-friends-v1';
/** Tag a party room invite carries inside its encrypted rumor. */
export const ROOM_INVITE_TAG = 'ostrify-listening-room-invite-v1';
/** Tag a collaborative playlist invite carries inside its encrypted rumor. */
export const PLAYLIST_INVITE_TAG = 'ostrify-collab-playlist-invite-v1';

const HEX = /^[0-9a-f]{64}$/;
const ROOM_ID = /^[0-9a-f]{24}$/;
/** Most wraps remembered per account. The same ceiling the friends inbox cache used. */
const MAX_WRAP_LEDGER = 1500;
const LEDGER_VERSION = 1;
const ledgerKey = (pubkey: string) => `ostrify:wrap-ledger:v${LEDGER_VERSION}:${pubkey}`;

export interface WrapLedgerEntry {
  /** The gift wrap's event ID. */
  id: string;
  label: WrapLabel;
  /** The wrap's author (its one-time public key), so a join link can forget and retry its own message. */
  author?: string;
  /** For a room invite: the room the message invited to, so the invite can be rebuilt from this device's copy. */
  roomId?: string;
  /** For a playlist invite: the invited playlist id. */
  playlistId?: string;
  host?: string;
  /** When the wrap was classified, in milliseconds. The oldest entries are dropped first. */
  at: number;
}

export interface Rumor {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
}

function isLabel(value: unknown): value is WrapLabel {
  return value === 'friend-message' || value === 'room-invite' || value === 'playlist-invite' || value === 'audiobook-report' || value === 'other';
}

function optionalHex(value: unknown): string | undefined {
  return typeof value === 'string' && HEX.test(value) ? value : undefined;
}

function optionalRoomId(value: unknown): string | undefined {
  return typeof value === 'string' && ROOM_ID.test(value) ? value : undefined;
}

function optionalPlaylistId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : undefined;
}

function parseEntry(value: unknown): WrapLedgerEntry | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const entry = value as Record<string, unknown>;
  if (typeof entry.id !== 'string' || !HEX.test(entry.id) || !isLabel(entry.label)) return undefined;
  return {
    id: entry.id,
    label: entry.label,
    author: optionalHex(entry.author),
    roomId: optionalRoomId(entry.roomId),
    playlistId: optionalPlaylistId(entry.playlistId),
    host: optionalHex(entry.host),
    at: typeof entry.at === 'number' && Number.isFinite(entry.at) ? entry.at : 0,
  };
}

/** Each account's ledger, read once per tab. The stored copy is the durable one. */
const ledgers = new Map<string, Map<string, WrapLedgerEntry>>();

function loadLedger(pubkey: string): Map<string, WrapLedgerEntry> {
  const cached = ledgers.get(pubkey);
  if (cached) return cached;
  const ledger = new Map<string, WrapLedgerEntry>();
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(ledgerKey(pubkey)) ?? '[]');
    if (Array.isArray(stored)) {
      for (const item of stored) {
        const entry = parseEntry(item);
        if (entry) ledger.set(entry.id, entry);
      }
    }
  } catch {
    // Storage unavailable or the stored copy is unreadable: start empty for this tab.
  }
  ledgers.set(pubkey, ledger);
  return ledger;
}

function saveLedger(pubkey: string, ledger: Map<string, WrapLedgerEntry>): void {
  let kept = ledger;
  if (ledger.size > MAX_WRAP_LEDGER) {
    const newest = [...ledger.values()].sort((left, right) => left.at - right.at).slice(-MAX_WRAP_LEDGER);
    kept = new Map(newest.map(entry => [entry.id, entry]));
    ledgers.set(pubkey, kept);
  }
  try {
    localStorage.setItem(ledgerKey(pubkey), JSON.stringify([...kept.values()].sort((left, right) => left.at - right.at)));
  } catch {
    // Storage is optional: the in-memory ledger still avoids repeat work for this session.
  }
}

/** The wraps this account has already classified, keyed by wrap event ID. */
export function wrapLedgerFor(pubkey: string): ReadonlyMap<string, WrapLedgerEntry> {
  return loadLedger(pubkey);
}

/** Remember what a wrap turned out to be, so neither inbox opens it again. */
export function rememberWrapLabel(pubkey: string, entry: Omit<WrapLedgerEntry, 'at'>): void {
  const ledger = loadLedger(pubkey);
  ledger.set(entry.id, {
    id: entry.id,
    label: entry.label,
    author: optionalHex(entry.author),
    roomId: optionalRoomId(entry.roomId),
    playlistId: optionalPlaylistId(entry.playlistId),
    host: optionalHex(entry.host),
    at: Date.now(),
  });
  saveLedger(pubkey, ledger);
}

/** Forget everything remembered about the wraps sent by one one-time key (a join link names it). */
export function forgetWrapByAuthor(pubkey: string, author: string): void {
  const ledger = loadLedger(pubkey);
  let changed = false;
  for (const [id, entry] of ledger) {
    if (entry.author === author) {
      ledger.delete(id);
      changed = true;
    }
  }
  if (changed) saveLedger(pubkey, ledger);
}

/**
 * Wraps the signer could not open in this tab, kept only in memory. A request that was denied,
 * left unanswered, or failed is not retried automatically; a new session, a new message, or an
 * explicit "check again" asks the signer again.
 */
const failures = new Map<string, Map<string, string | undefined>>();

export function rememberWrapFailure(pubkey: string, id: string, author?: string): void {
  let forAccount = failures.get(pubkey);
  if (!forAccount) {
    forAccount = new Map();
    failures.set(pubkey, forAccount);
  }
  forAccount.set(id, author);
}

export function hasWrapFailure(pubkey: string, id: string): boolean {
  return failures.get(pubkey)?.has(id) === true;
}

/** Allow failed wraps to be tried again, for one author or for the whole account. */
export function forgetWrapFailures(pubkey: string, author?: string): void {
  const forAccount = failures.get(pubkey);
  if (!forAccount) return;
  if (!author) {
    failures.delete(pubkey);
    return;
  }
  for (const [id, wrapAuthor] of forAccount) {
    if (wrapAuthor === author) forAccount.delete(id);
  }
}

/** Whether a rumor carries the tag naming it as an Ostrify friend message. */
export function rumorHasFriendTag(tags: unknown): boolean {
  return Array.isArray(tags) && tags.some(tag => Array.isArray(tag) && tag[0] === FRIEND_MESSAGE_TAG);
}

/**
 * The kind-14 rumor inside a gift wrap, when it opened and verifies. Both inboxes read this
 * before deciding what a wrap is, so they always agree.
 */
export function readRumor(rumorJson: string, sealPubkey: string): Rumor | undefined {
  let value: unknown;
  try {
    value = JSON.parse(rumorJson);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== 'object') return undefined;
  const rumor = value as Partial<Rumor> & { sig?: unknown };
  if (rumor.kind !== 14
    || typeof rumor.pubkey !== 'string' || rumor.pubkey !== sealPubkey
    || typeof rumor.id !== 'string'
    || typeof rumor.created_at !== 'number' || !Number.isFinite(rumor.created_at)
    || typeof rumor.content !== 'string'
    || !Array.isArray(rumor.tags)
    || !rumor.tags.every((tag): tag is string[] => Array.isArray(tag) && tag.every(item => typeof item === 'string'))) return undefined;
  if (getEventHash(rumor as Rumor) !== rumor.id) return undefined;
  return rumor as Rumor;
}

/** A verified seal event, read from the first decrypted layer. */
export function readSeal(sealJson: string): NostrEvent | undefined {
  let value: unknown;
  try {
    value = JSON.parse(sealJson);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== 'object') return undefined;
  const seal = value as Partial<NostrEvent>;
  if (seal.kind !== 13
    || typeof seal.pubkey !== 'string' || !HEX.test(seal.pubkey)
    || typeof seal.content !== 'string'
    || typeof seal.id !== 'string'
    || typeof seal.sig !== 'string'
    || typeof seal.created_at !== 'number'
    || !Array.isArray(seal.tags)) return undefined;
  return verifyEvent(seal as NostrEvent) ? seal as NostrEvent : undefined;
}
