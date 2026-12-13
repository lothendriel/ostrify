import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNostr } from "@nostrify/react";
import type { NostrEvent } from "@nostrify/nostrify";
import { verifyEvent } from "nostr-tools";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useLibraryPublish } from "@/hooks/useNostrPublish";
import { getUserDataReadRelays } from "@/lib/appRelays";
import { queryLibraryEvents } from "@/lib/libraryQuery";
import { outboxRelaysForAuthors } from "@/lib/outboxRelays";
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
export function useListeningRoomChat(roomAddress: string, roomKey: string | undefined, members: string[], enabled = true) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const { mutateAsync: publish } = useLibraryPublish();
  const queryClient = useQueryClient();
  const ownRelays = getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? "", config.excludedUserRelays);
  const memberKey = [...new Set(members.filter(pubkey => /^[0-9a-f]{64}$/.test(pubkey)))].sort().join("|");
  const ready = enabled && !!roomKey && isRoomKey(roomKey);
  const ownRelayKey = ownRelays.join("|");
  const chatKey = ["listening-room-chat", roomAddress, memberKey, ownRelayKey];

  /** The relays a room's chat is read from: our own, plus the members' write relays. Cached, so reads stay quick. */
  const resolveRelays = (signal: AbortSignal) => queryClient.fetchQuery({
    queryKey: ["listening-room-chat-relays", memberKey, ownRelayKey],
    staleTime: CHAT_RELAYS_STALE_MS,
    queryFn: async () => {
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
      const memberPubkeys = memberKey ? memberKey.split("|") : [];
      const memberOutbox = memberPubkeys.length ? await outboxRelaysForAuthors(nostr, ownRelays, memberPubkeys, timeout) : [];
      return [...new Set([...ownRelays, ...memberOutbox])];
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
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
      const relays = await resolveRelays(timeout);
      const result = await queryLibraryEvents(nostr, relays, [{ kinds: [ROOM_CHAT_KIND], '#a': [roomAddress], limit: 200 }], timeout, { waitForAll: false });
      return decryptMessages(result.events, roomKey);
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

    const listen = async (url: string) => {
      while (!controller.signal.aborted) {
        try {
          const since = Math.floor(Date.now() / 1000) - 5;
          for await (const message of nostr.relay(url).req([{ kinds: [ROOM_CHAT_KIND], "#a": [roomAddress], since }], { signal: controller.signal })) {
            if (message[0] === "EVENT") handle(message[2]);
          }
        } catch {
          // The relay dropped or refused the subscription. Reconnect below.
        }
        if (controller.signal.aborted) return;
        await new Promise<void>(resolve => {
          const timer = window.setTimeout(resolve, 3_000);
          controller.signal.addEventListener("abort", () => { window.clearTimeout(timer); resolve(); }, { once: true });
        });
      }
    };

    void (async () => {
      const relays = await resolveRelays(controller.signal).catch(() => ownRelays);
      await Promise.all(relays.map(listen));
    })();

    return () => controller.abort();
    // The chat key is compared as a string, so a new array with the same contents does not restart the subscription.
  }, [ready, roomAddress, roomKey, chatKeyString]);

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
      return { id: event.id, pubkey: event.pubkey, createdAt: event.created_at, text: trimmed, image: safeImage } satisfies RoomChatMessage;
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
function mergeMessages(existing: RoomChatMessage[], incoming: RoomChatMessage[]): RoomChatMessage[] {
  const byId = new Map(existing.map(message => [message.id, message] as const));
  for (const message of incoming) byId.set(message.id, message);
  return sortMessages([...byId.values()]);
}

function sortMessages(messages: RoomChatMessage[]): RoomChatMessage[] {
  return messages.sort((left, right) => left.createdAt - right.createdAt);
}
