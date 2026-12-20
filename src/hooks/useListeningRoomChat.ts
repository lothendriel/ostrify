import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNostr } from "@nostrify/react";
import type { NostrEvent } from "@nostrify/nostrify";
import { verifyEvent } from "nostr-tools";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useLibraryPublish } from "@/hooks/useNostrPublish";
import { getUserDataReadRelays } from "@/lib/appRelays";
import { queryLibraryEventsSafe } from "@/lib/libraryQuery";
import { outboxRelaysForAuthors } from "@/lib/outboxRelays";
import { appWriteRelays, subscribeLive } from "@/lib/roomLiveChannel";
import { useRoomMeshFor } from "@/contexts/roomMeshState";
import { acceptMeshChatEvent } from "@/lib/roomRtc";
import { decryptForRoom, encryptForRoom, isRoomKey, ROOM_APP_TAG, ROOM_CHAT_KIND } from "@/lib/listeningRoom";

/** A chat message in a room, after decryption. */
export interface RoomChatMessage {
  id: string;
  pubkey: string;
  createdAt: number;
  text: string;
  /** Optional https image or GIF, sanitized before it is rendered. */
  image?: string;
}

const MAX_MESSAGE_LENGTH = 500;
/** Safety refresh of the history, in case a live update was missed while the page was hidden. */
const HISTORY_REFRESH_MS = 30_000;
/** Relays for a room's chat change rarely, so they are looked up once in a while, not on every read. */
const CHAT_RELAYS_STALE_MS = 10 * 60_000;

/**
 * The host's write relays, where the room record and chat are published. Read from the host's relay list
 * (NIP-65) so a member can find the room's history even when it is not on their own relays.
 */
export function useHostWriteRelays(host: string): string[] {
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const { user } = useCurrentUser();
  const readRelays = getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? "", config.excludedUserRelays);
  const { data = [] } = useQuery({
    queryKey: ["room-host-write-relays", host, readRelays.join("|")],
    enabled: /^[0-9a-f]{64}$/.test(host) && readRelays.length > 0,
    staleTime: CHAT_RELAYS_STALE_MS,
    queryFn: ({ signal }) => outboxRelaysForAuthors(nostr, readRelays, [host], AbortSignal.any([signal, AbortSignal.timeout(8_000)])),
  });
  return data;
}

/** Only https images are kept; anything else is dropped rather than rendered. */
export function safeChatImage(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.href.length > 2048) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

/**
 * Chat for one room. Messages are kind 1311 events tagged to the room's address, read from each
 * member's write relays (outbox) plus the account's own relays, and published to the account's
 * write relays. Content is encrypted with the room key, so anyone without it sees ciphertext only.
 *
 * New messages arrive over a live subscription, so they show without waiting for a poll. A message
 * you send appears at once and is confirmed when your relays accept it.
 */
export function useListeningRoomChat(roomAddress: string, roomKey: string | undefined, members: string[], enabled = true, hostRelayUrls: string[] = []) {
  // The room id is the last part of the address "30311:<host>:<id>".
  const roomId = roomAddress.split(":").slice(2).join(":");
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const { mutateAsync: publish } = useLibraryPublish();
  const queryClient = useQueryClient();
  // The shared mesh, only when it serves this room. Chat still goes through Nostr, so history persists.
  const mesh = useRoomMeshFor(roomId);
  // The stable listener, not the whole mesh state, so peer changes do not restart the relay subscription.
  const meshOnMessage = mesh?.onMessage;
  const ownRelays = getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? "", config.excludedUserRelays);
  const memberKey = [...new Set(members.filter(pubkey => /^[0-9a-f]{64}$/.test(pubkey)))].sort().join("|");
  const ready = enabled && !!roomKey && isRoomKey(roomKey);
  // App write relays are where members publish, so they are read too, and they belong in the cache key.
  const ownRelayKey = `${ownRelays.join("|")}#${appWriteRelays(config).join("|")}`;
  const hostRelayKey = hostRelayUrls.join("|");
  const chatKey = ["listening-room-chat", roomAddress, memberKey, ownRelayKey, hostRelayKey];

  /** The relays a room's chat is read from: our own, plus the members' write relays. Cached, so reads stay quick. */
  const resolveRelays = (signal: AbortSignal) => queryClient.fetchQuery({
    queryKey: ["listening-room-chat-relays", memberKey, ownRelayKey, hostRelayKey],
    staleTime: CHAT_RELAYS_STALE_MS,
    queryFn: async () => {
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
      const memberPubkeys = memberKey ? memberKey.split("|") : [];
      const memberOutbox = memberPubkeys.length ? await outboxRelaysForAuthors(nostr, ownRelays, memberPubkeys, timeout).catch(() => [] as string[]) : [];
      // The host's room record is read from the host's write relays, and the chat is published there too.
      // Including the host's own relays here keeps history visible even when an outbox lookup came back empty.
      return [...new Set([...ownRelays, ...memberOutbox, ...hostRelayUrls, ...appWriteRelays(config)])];
    },
  });

  // Messages sent from this device that relays have not confirmed yet.
  const [pending, setPending] = useState<RoomChatMessage[]>([]);

  const query = useQuery({
    queryKey: chatKey,
    enabled: ready,
    staleTime: HISTORY_REFRESH_MS,
    refetchInterval: ready ? HISTORY_REFRESH_MS : false,
    queryFn: async ({ signal }) => {
      if (!roomKey) return [] as RoomChatMessage[];
      // The relay lookup and the message read each get their own time limit. A slow outbox lookup must
      // not starve the read, which is what made the chat look empty.
      const relays = await resolveRelays(AbortSignal.any([signal, AbortSignal.timeout(8_000)])).catch(() => ownRelays);
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
      // Safe read: events that arrived before an interruption are kept, so one slow relay cannot hide history.
      const result = await queryLibraryEventsSafe(nostr, relays.length ? relays : ownRelays, [{ kinds: [ROOM_CHAT_KIND], '#a': [roomAddress], limit: 200 }], timeout);
      // Nothing found and no relay finished is a failure, not an empty room. Throwing keeps the last messages
      // on screen and shows the error, instead of replacing them with "no messages".
      if (result.events.length === 0 && result.completedRelays.length === 0) throw new Error("Could not reach the relays for this chat.");
      // A refresh can miss a message a live subscription already delivered, so keep what is on screen.
      const previous = queryClient.getQueryData<RoomChatMessage[]>(chatKeyRef.current) ?? [];
      return mergeMessages(previous, decryptMessages(result.events, roomKey));
    },
  });

  // New messages from the relays, as they are published.
  const chatKeyString = JSON.stringify(chatKey);
  const chatKeyRef = useRef(chatKey);
  chatKeyRef.current = chatKey;
  useEffect(() => {
    if (!ready || !roomKey) return;
    const controller = new AbortController();

    const handle = (event: NostrEvent) => {
      if (event.kind !== ROOM_CHAT_KIND || !verifyEvent(event)) return;
      const message = decryptMessage(event, roomKey);
      if (!message) return;
      queryClient.setQueryData<RoomChatMessage[]>(chatKeyRef.current, old => mergeMessages(old ?? [], [message]));
    };

    // Messages from peers over the mesh. The same id dedupes them against the relay copy.
    // A mesh peer may relay a chat event, but it is trusted only after the same checks as a relay copy:
    // a valid signature, the right kind, this room's address tag, and a decryptable body.
    const unsubscribe = meshOnMessage?.((_from, msg) => {
      if (msg.t !== "chat") return;
      const event = acceptMeshChatEvent(msg.event, roomAddress, ROOM_CHAT_KIND, e => verifyEvent(e as NostrEvent));
      if (event) handle(event as NostrEvent);
    });

    // Shared live channel: it reconnects with a growing pause and resumes when the network returns.
    void (async () => {
      const relays = await resolveRelays(controller.signal).catch(() => ownRelays);
      if (controller.signal.aborted) return;
      subscribeLive({
        nostr,
        relays,
        signal: controller.signal,
        filters: since => [{ kinds: [ROOM_CHAT_KIND], "#a": [roomAddress], since }],
        onEvent: handle,
      });
    })();

    return () => {
      controller.abort();
      unsubscribe?.();
    };
    // The chat key is compared as a string, so a new array with the same contents does not restart the subscription.
  }, [ready, roomAddress, roomKey, chatKeyString, hostRelayKey, meshOnMessage]);

  const send = useMutation({
    mutationFn: async ({ text, image }: { text: string; image?: string }) => {
      if (!user) throw new Error("Log in to send a message.");
      if (!roomKey || !isRoomKey(roomKey)) throw new Error("This room's key is not available on this device.");
      const trimmed = text.trim().slice(0, MAX_MESSAGE_LENGTH);
      const safeImage = safeChatImage(image);
      if (!trimmed && !safeImage) throw new Error("Write a message or add an image first.");
      // Published to the account's own write relays, where members read it through their outbox.
      const event = await publish({
        kind: ROOM_CHAT_KIND,
        content: encryptForRoom(roomKey, { text: trimmed, ...(safeImage ? { image: safeImage } : {}) }),
        tags: [["a", roomAddress, "", "root"], ["t", ROOM_APP_TAG]],
      });
      const message = { id: event.id, pubkey: event.pubkey, createdAt: event.created_at, text: trimmed, image: safeImage } satisfies RoomChatMessage;
      // Dual-write: the relay copy keeps history; the signed event goes over the mesh so connected members see it at once.
      // Sent after the publish, so a message that fails to publish is never shown to peers.
      if (mesh?.active) mesh.broadcast({ t: "chat", event: event as NostrEvent });
      return message;
    },
    onMutate: ({ text, image }) => {
      const trimmed = text.trim().slice(0, MAX_MESSAGE_LENGTH);
      const safeImage = safeChatImage(image);
      const optimistic: RoomChatMessage = {
        id: `pending-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        pubkey: user?.pubkey ?? "",
        createdAt: Math.floor(Date.now() / 1000),
        text: trimmed,
        image: safeImage,
      };
      setPending(items => [...items, optimistic]);
      return { optimisticId: optimistic.id };
    },
    onSuccess: (message, _variables, context) => {
      setPending(items => items.filter(item => item.id !== context?.optimisticId));
      queryClient.setQueryData<RoomChatMessage[]>(chatKeyRef.current, old => mergeMessages(old ?? [], [message]));
    },
    onError: (_error, _variables, context) => {
      setPending(items => items.filter(item => item.id !== context?.optimisticId));
    },
  });

  return {
    ...query,
    // Messages already on screen stay visible if a later refresh fails.
    data: mergeMessages(query.data ?? [], pending),
    send,
  };
}

function decryptMessage(event: NostrEvent, roomKey: string): RoomChatMessage | undefined {
  const payload = decryptForRoom<{ text?: unknown; image?: unknown }>(roomKey, event.content);
  if (!payload || (typeof payload.text !== "string" && payload.image === undefined)) return undefined;
  return {
    id: event.id,
    pubkey: event.pubkey,
    createdAt: event.created_at,
    text: typeof payload.text === "string" ? payload.text.slice(0, MAX_MESSAGE_LENGTH) : "",
    image: safeChatImage(payload.image),
  };
}

function decryptMessages(events: NostrEvent[], roomKey: string): RoomChatMessage[] {
  const messages: RoomChatMessage[] = [];
  for (const event of events) {
    if (event.kind !== ROOM_CHAT_KIND) continue;
    const message = decryptMessage(event, roomKey);
    if (message) messages.push(message);
  }
  return sortMessages(messages);
}

/** Add messages without duplicates, keeping the list in time order. */
export function mergeMessages(existing: RoomChatMessage[], incoming: RoomChatMessage[]): RoomChatMessage[] {
  const byId = new Map(existing.map(message => [message.id, message] as const));
  for (const message of incoming) {
    // A message id is the signed event id. A different author under the same id is a forgery, so keep the original.
    const current = byId.get(message.id);
    if (current && current.pubkey !== message.pubkey) continue;
    byId.set(message.id, message);
  }
  return sortMessages([...byId.values()]);
}

function sortMessages(messages: RoomChatMessage[]): RoomChatMessage[] {
  return messages.sort((left, right) => left.createdAt - right.createdAt);
}
