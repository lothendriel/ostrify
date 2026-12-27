import { type NostrEvent } from '@nostrify/nostrify';
import { verifyEvent } from 'nostr-tools';

const HEX_KEY = /^[0-9a-f]{64}$/i;

export interface StreamParticipantCandidate {
  pubkey: string;
  role: string;
  priority: number;
}

/** Live stream event kinds: NIP-53 live events and NIP-94 live activities. */
export function isStreamEvent(event: NostrEvent | undefined): event is NostrEvent {
  return !!event && (event.kind === 30311 || event.kind === 1053);
}

export function isVerifiedStreamEvent(event: NostrEvent | undefined): event is NostrEvent {
  return isStreamEvent(event) && verifyEvent(event);
}

const STREAM_HOST_ROLES = new Set(['host', 'owner', 'broadcaster']);
const STREAM_PARTICIPANT_ROLES = new Set(['speaker', 'participant', 'guest', 'cohost']);

/**
 * Extract candidate pubkeys from a verified NIP-53 stream event (30311) or NIP-94 live activity (1053).
 * Prioritizes:
 * 1. Event author (priority 0)
 * 2. Tagged participants with explicit roles like "host", "speaker", "participant", "guest" (priority 1-2)
 * 3. Other tagged pubkeys (priority 3)
 */
export function extractStreamCandidates(event: NostrEvent | undefined): StreamParticipantCandidate[] {
  if (!event || !isStreamEvent(event) || !verifyEvent(event)) return [];
  const candidates: StreamParticipantCandidate[] = [];
  const seen = new Set<string>();

  const add = (pubkey: string | undefined, role: string, priority: number) => {
    if (!pubkey || !HEX_KEY.test(pubkey)) return;
    const lower = pubkey.toLowerCase();
    if (seen.has(lower)) return;
    seen.add(lower);
    candidates.push({ pubkey: lower, role: role.toLowerCase(), priority });
  };

  // 1. Author has highest priority
  add(event.pubkey, 'author', 0);

  // 2. Extract p tags: ["p", pubkey, relay, role, ...]
  for (const tag of event.tags) {
    if (tag[0] !== 'p') continue;
    const pubkey = tag[1];
    const role = (tag[3] ?? '').trim().toLowerCase();
    if (!pubkey || !HEX_KEY.test(pubkey)) continue;

    let priority = 3;
    if (STREAM_HOST_ROLES.has(role)) {
      priority = 1;
    } else if (STREAM_PARTICIPANT_ROLES.has(role)) {
      priority = 2;
    }
    add(pubkey, role || 'participant', priority);
  }

  return candidates.sort((a, b) => a.priority - b.priority);
}

/**
 * Whether a recipient may receive a zap request that references this stream event.
 * Only the event author and participants with an explicit stream role are trusted;
 * arbitrary `p` tags must not authorize attaching the event.
 */
export function isAuthorizedStreamRecipient(
  recipientPubkey: string,
  event: NostrEvent | undefined,
): boolean {
  if (!event || !isVerifiedStreamEvent(event)) return false;
  const target = recipientPubkey.toLowerCase();
  return extractStreamCandidates(event).some(candidate => candidate.pubkey === target && candidate.priority <= 2);
}
