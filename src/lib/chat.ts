import { verifyEvent } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import { normalizeRelayAddress } from '@/lib/appRelays';

export const CHAT_OWNER = '0155373ac79b7ffb0f586c3e68396f9e82d46f7afe7016d46ed9ca46ba3e1bed';
export const CHAT_COORDINATE = `34550:${CHAT_OWNER}:0a9c42eb-50c8-4953-8de0-40c50019b574`;
export const CHAT_RELAYS = ['wss://nos.lol/', 'wss://relay.nostr.net/', 'wss://relay.primal.net/', 'wss://relay.snort.social/'];

/**
 * Use the configured spelling of each chat relay (NPool caches connections by
 * exact URL), falling back to the built-in spelling when it isn't configured.
 */
export function chatRelayUrls(configured: string[]): string[] {
  return CHAT_RELAYS.map(url => configured.find(candidate => normalizeRelayAddress(candidate) === normalizeRelayAddress(url)) ?? url);
}

/** A verified chat message in the Ostrify Chat community. */
export function isChatMessage(event: NostrEvent): boolean {
  return event.kind === 1111 && event.tags.some(tag => tag[0] === 'A' && tag[1] === CHAT_COORDINATE) && verifyEvent(event);
}

function chatReadKey(pubkey: string): string {
  return `ostrify-chat-read:${pubkey}`;
}

/** Unix seconds of the newest chat message this account has read on this device, or undefined on a first visit. */
export function readChatReadPoint(pubkey: string): number | undefined {
  try {
    const stored = localStorage.getItem(chatReadKey(pubkey));
    const value = Number(stored);
    return stored !== null && Number.isFinite(value) && value > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

export function writeChatReadPoint(pubkey: string, seconds: number): void {
  try {
    localStorage.setItem(chatReadKey(pubkey), String(seconds));
  } catch { /* Storage can be unavailable; the badge then resets on reload. */ }
}
