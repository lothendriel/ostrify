import type { NostrEvent } from '@nostrify/nostrify';
import { newestEventForCoordinate } from '@/lib/libraryQuery';

/** Most DM relays one private message is sent to. NIP-17 recommends lists of one to three relays. */
const MAX_DM_RELAYS = 5;

/** A plain `wss:` relay address with no credentials. Anything else cannot be connected to. */
function isRelayAddress(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'wss:' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

/**
 * The relays in a person's newest kind 10050 list. NIP-17 says a private message goes only to
 * these, so a list that is missing or names a relay that is gone is why a message cannot reach them.
 * Addresses are kept as written, so they match the other connections opened for the same relay.
 */
export function dmRelaysFrom(events: NostrEvent[], pubkey: string): string[] {
  const newest = newestEventForCoordinate(events, pubkey, 10050);
  const urls: string[] = [];
  for (const [name, url] of newest?.tags ?? []) {
    if (name !== 'relay' || typeof url !== 'string' || !isRelayAddress(url) || urls.includes(url)) continue;
    urls.push(url);
  }
  return urls.slice(0, MAX_DM_RELAYS);
}

/** Why one of a person's DM relays could not take a private message. */
export type DeliveryProblem = 'authenticate' | 'rejected' | 'no-answer';

export interface RelayDeliveryFailure {
  url: string;
  problem: DeliveryProblem;
  /** The relay's own reason, when it refused the message. */
  reason?: string;
}

/**
 * Name what kept one relay from taking a message, from the error its publish ended with. A relay
 * that cannot be reached never answers, so its publish ends at the deadline instead of with a reason.
 */
export function deliveryFailure(url: string, error: unknown): RelayDeliveryFailure {
  const message = error instanceof Error ? error.message : '';
  // A relay that wants NIP-42 authentication refuses the message this way until the account authenticates.
  if (message.startsWith('auth-required:')) return { url, problem: 'authenticate' };
  const name = error instanceof Error ? error.name : '';
  if (name === 'AbortError' || name === 'TimeoutError') return { url, problem: 'no-answer' };
  return { url, problem: 'rejected', reason: message || 'The relay closed the connection without giving a reason.' };
}

/** `wss://a`, `wss://a and wss://b`, or `wss://a, wss://b and wss://c`. */
function relayList(urls: string[]): string {
  if (urls.length <= 1) return urls[0];
  return `${urls.slice(0, -1).join(', ')} and ${urls[urls.length - 1]}`;
}

/**
 * What to tell the person who sent a message that none of someone's DM relays would take. Each
 * kind of problem gets one sentence, the one the sender can act on first. The sentences describe
 * the problem only: where the message can be sent again depends on the screen that shows them.
 */
export function describeDeliveryFailures(failures: RelayDeliveryFailure[]): string {
  const relays = (problem: DeliveryProblem) => [...new Set(failures.filter(failure => failure.problem === problem).map(failure => failure.url))];
  const named = (urls: string[]) => `DM relay${urls.length > 1 ? 's' : ''} ${relayList(urls)}`;
  const sentences: string[] = [];

  const authenticate = relays('authenticate');
  if (authenticate.length) {
    sentences.push(`their ${named(authenticate)} ${authenticate.length > 1 ? 'ask' : 'asks'} you to authenticate. Allow the request when Ostrify asks, or allow the relay under Settings > Relays > Relay authentication.`);
  }
  const rejected = failures.filter(failure => failure.problem === 'rejected');
  if (rejected.length) {
    const reasons = [...new Set(rejected.flatMap(failure => failure.reason ? [failure.reason] : []))];
    sentences.push(`their ${named(relays('rejected'))} refused the invite${reasons.length ? `: ${reasons.join('; ')}` : ''}.`);
  }
  const silent = relays('no-answer');
  if (silent.length) {
    sentences.push(`their ${named(silent)} ${silent.length > 1 ? 'are' : 'is'} not answering, so ${silent.length > 1 ? 'they may be' : 'it may be'} offline. Ask them to check the DM relays in their Nostr settings.`);
  }
  return sentences.join(' ');
}
