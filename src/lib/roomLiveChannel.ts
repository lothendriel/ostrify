import type { NPool, NostrEvent, NostrFilter } from "@nostrify/nostrify";
import { encryptForRoom, ROOM_APP_TAG, ROOM_KIND } from "@/lib/listeningRoom";
import { getUserRelayUrls, normalizeRelayAddress } from "@/lib/appRelays";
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

/** The relay settings a host publishes with, so a room's live events reach the same relays as its record. */
export interface RoomRelayConfig {
  relayMetadata: RelayMetadata;
  userRelayMetadata: RelayMetadata;
  userRelayPubkey: string;
  excludedUserRelays: UserRelayExclusions;
}

/** Relays a host publishes live room events to: the app's write relays plus the host's own write relays. */
export function hostWriteRelays(config: RoomRelayConfig, pubkey: string): string[] {
  const excluded = new Set(config.excludedUserRelays.write.map(normalizeRelayAddress));
  const appWrite = config.relayMetadata.relays
    .filter(relay => relay.write && !excluded.has(normalizeRelayAddress(relay.url)))
    .map(relay => relay.url);
  const userWrite = getUserRelayUrls(config.userRelayMetadata, config.userRelayPubkey, pubkey, "write", config.excludedUserRelays, "write");
  return [...new Set([...appWrite, ...userWrite])];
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

/**
 * Keep a live subscription open on each relay until `signal` aborts. Ephemeral events are only
 * delivered to open subscriptions, so a dropped relay is reconnected after a short pause.
 */
export function subscribeLive({ nostr, relays, filters, onEvent, onRelayState, signal }: LiveSubscription): void {
  const listen = async (url: string) => {
    while (!signal.aborted) {
      try {
        const since = Math.floor(Date.now() / 1000) - 5;
        for await (const message of nostr.relay(url).req(filters(since), { signal })) {
          if (message[0] === "EOSE") onRelayState?.(url, true);
          if (message[0] === "EVENT") {
            onRelayState?.(url, true);
            onEvent(message[2]);
          }
        }
      } catch {
        // The relay dropped or refused the subscription. Reconnect below.
      }
      onRelayState?.(url, false);
      if (signal.aborted) return;
      await new Promise<void>(resolve => {
        const timer = window.setTimeout(resolve, 3_000);
        signal.addEventListener("abort", () => { window.clearTimeout(timer); resolve(); }, { once: true });
      });
    }
  };
  for (const url of [...new Set(relays)]) void listen(url);
}
