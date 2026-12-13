import type { NPool, NostrEvent } from "@nostrify/nostrify";
import { encryptForRoom, ROOM_APP_TAG, ROOM_KIND } from "@/lib/listeningRoom";
import { getUserRelayUrls, normalizeRelayAddress } from "@/lib/appRelays";
import type { RelayMetadata, UserRelayExclusions } from "@/contexts/AppContext";

/**
 * Ephemeral kind for a room's live queue. The host sends the full queue here when it changes, so
 * members get it in seconds. Relays do not store it, so the room record remains the durable copy.
 */
export const ROOM_QUEUE_KIND = 22207;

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

export interface SignTemplate {
  kind: number;
  content: string;
  tags: string[][];
  created_at: number;
}

/**
 * Sign and send one live room event. The content is encrypted with the room key, and the send is
 * best effort: a missed update is covered by the next change, the next heartbeat, or the room record.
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
}): Promise<void> {
  const { nostr, relays, signEvent, roomKey, host, roomId, kind, payload, alt } = options;
  const address = `${ROOM_KIND}:${host}:${roomId}`;
  const event = await signEvent({
    kind,
    content: encryptForRoom(roomKey, payload),
    created_at: Math.floor(Date.now() / 1000),
    tags: [["a", address], ["t", ROOM_APP_TAG], ["alt", alt]],
  });
  await Promise.allSettled(relays.map(url => nostr.relay(url).event(event, { signal: AbortSignal.timeout(5000) })));
}
