import type { NPool, NostrEvent, NostrFilter } from "@nostrify/nostrify";
import { encryptForRoom, ROOM_APP_TAG, ROOM_KIND } from "@/lib/listeningRoom";
import { getUserDataWriteRelays, normalizeRelayAddress } from "@/lib/appRelays";
import type { RelayMetadata, UserRelayExclusions } from "@/contexts/AppContext";

/**
 * Ephemeral kind for a room's live queue. The host sends the full queue here when it changes, so
 * members get it in seconds. Relays do not store it, so the room record remains the durable copy.
 */
export const ROOM_QUEUE_KIND = 22207;
/**
 * Ephemeral kind for presence. Each member who has the room open sends a short encrypted heartbeat,
 * so others can see who is listening. Nothing is stored by relays.
 */
export const ROOM_PRESENCE_KIND = 27193;
/** Ephemeral kind for a quick reaction to the room's current track. Relays do not store it. */
export const ROOM_REACTION_KIND = 26777;
/** Ephemeral kind for a member's queue vote (which upcoming track plays next). Relays do not store it. */
export const ROOM_VOTE_KIND = 26778;
/** Ephemeral kind for WebRTC SDP/ICE signaling between room members (fallback when the Worker room is unavailable). Relays do not store it. */
export const ROOM_SIGNAL_KIND = 27392;

/** When each account last signed a room heartbeat (presence or playback), in this tab. */
const lastSignedBeat = new Map<string, number>();

/** Record that an account is about to sign a room heartbeat. */
export function noteSignedBeat(pubkey: string): void {
  lastSignedBeat.set(pubkey, Date.now());
}

/**
 * Milliseconds until an account may sign another heartbeat, given the spacing it wants between them.
 * Presence and playback are separate kinds, but one account's two beats close together are one burst
 * of approvals for a remote signer, so each one waits for the other.
 */
export function beatWaitMs(pubkey: string, spacingMs: number): number {
  return Math.max(0, (lastSignedBeat.get(pubkey) ?? 0) + spacingMs - Date.now());
}

/** The relay settings a host publishes with, so a room's live events reach the same relays as its record. */
export interface RoomRelayConfig {
  relayMetadata: RelayMetadata;
  userRelayMetadata: RelayMetadata;
  userRelayPubkey: string;
  excludedUserRelays: UserRelayExclusions;
}

/** Relays a host publishes live room events to: the app's write relays plus the host's own write relays. */
export function hostWriteRelays(config: RoomRelayConfig, pubkey: string): string[] {
  return getUserDataWriteRelays(config.relayMetadata, config.userRelayMetadata, config.userRelayPubkey, pubkey, config.excludedUserRelays);
}

/** Ostrify's own write relays, which every Ostrify account reads. Presence uses these as common ground. */
export function appWriteRelays(config: RoomRelayConfig): string[] {
  const excluded = new Set(config.excludedUserRelays.write.map(normalizeRelayAddress));
  return config.relayMetadata.relays
    .filter(relay => relay.write && !excluded.has(normalizeRelayAddress(relay.url)))
    .map(relay => relay.url);
}

export interface SignTemplate {
  kind: number;
  content: string;
  tags: string[][];
  created_at: number;
}

/**
 * Sign and send one live room event. The content is encrypted with the room key. Returns how many
 * relays accepted it. Sends are best effort: a missed update is covered by the next change, the next
 * heartbeat, or the room record.
 */
export async function sendLiveRoomEvent(options: {
  nostr: NPool;
  relays: string[];
  signEvent: (template: SignTemplate) => Promise<NostrEvent>;
  roomKey: string;
  host: string;
  roomId: string;
  kind: number;
  payload: unknown;
  alt: string;
}): Promise<number> {
  const { nostr, relays, signEvent, roomKey, host, roomId, kind, payload, alt } = options;
  const address = `${ROOM_KIND}:${host}:${roomId}`;
  const event = await signEvent({
    kind,
    content: encryptForRoom(roomKey, payload),
    created_at: Math.floor(Date.now() / 1000),
    tags: [["a", address], ["t", ROOM_APP_TAG], ["alt", alt]],
  });
  const outcomes = await Promise.allSettled(relays.map(url => nostr.relay(url).event(event, { signal: AbortSignal.timeout(5000) })));
  return outcomes.filter(outcome => outcome.status === "fulfilled").length;
}

/** Callbacks for a live subscription: each message, and whether each relay is currently connected. */
export interface LiveSubscription {
  nostr: NPool;
  relays: string[];
  /** Filters, computed on each (re)connect so `since` stays recent. */
  filters: (since: number) => NostrFilter[];
  onEvent: (event: NostrEvent) => void;
  onRelayState?: (url: string, connected: boolean) => void;
  signal: AbortSignal;
}

/** First pause before reconnecting a relay that dropped. Doubles on each failed attempt, up to the maximum. */
export const RECONNECT_MIN_MS = 3_000;
/** Longest pause between reconnect attempts to a relay that keeps failing. */
export const RECONNECT_MAX_MS = 60_000;

/**
 * How long to wait before reconnecting after `failures` attempts in a row produced nothing. A relay
 * that is down is retried less and less often, so a dead relay costs little. A little random spread
 * keeps many open rooms from reconnecting in step.
 */
export function reconnectDelay(failures: number, random: () => number = Math.random): number {
  const base = Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** Math.min(Math.max(0, failures), 10));
  return Math.round(base * (0.8 + random() * 0.4));
}

/**
 * Keep a live subscription open on each relay until `signal` aborts. Ephemeral events are only
 * delivered to open subscriptions, so a dropped relay is reconnected after a pause. The pause grows
 * while a relay stays unreachable and resets once it answers. The browser's `online` event retries
 * straight away instead of waiting out the pause.
 */
export function subscribeLive({ nostr, relays, filters, onEvent, onRelayState, signal }: LiveSubscription): void {
  // Wakes every relay that is waiting out a pause, when the network comes back.
  const wakers = new Set<() => void>();
  const wakeAll = () => { for (const wake of wakers) wake(); };
  window.addEventListener("online", wakeAll);
  signal.addEventListener("abort", () => window.removeEventListener("online", wakeAll), { once: true });

  const listen = async (url: string) => {
    // Consecutive connections that produced nothing at all. Any answer from the relay resets it.
    let failures = 0;
    while (!signal.aborted) {
      let answered = false;
      try {
        const since = Math.floor(Date.now() / 1000) - 5;
        for await (const message of nostr.relay(url).req(filters(since), { signal })) {
          if (message[0] === "EOSE") {
            answered = true;
            onRelayState?.(url, true);
          }
          if (message[0] === "EVENT") {
            answered = true;
            onRelayState?.(url, true);
            onEvent(message[2]);
          }
        }
      } catch {
        // The relay dropped or refused the subscription. Reconnect below.
      }
      failures = answered ? 0 : failures + 1;
      onRelayState?.(url, false);
      if (signal.aborted) return;
      await new Promise<void>(resolve => {
        const done = () => {
          window.clearTimeout(timer);
          wakers.delete(done);
          resolve();
        };
        const timer = window.setTimeout(done, reconnectDelay(failures));
        wakers.add(done);
        signal.addEventListener("abort", done, { once: true });
      });
    }
  };
  for (const url of [...new Set(relays)]) void listen(url);
}
