import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNostr } from "@nostrify/react";
import type { NostrEvent } from "@nostrify/nostrify";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useLibraryPublish } from "@/hooks/useNostrPublish";
import { getUserDataReadRelays } from "@/lib/appRelays";
import { queryLibraryEvents } from "@/lib/libraryQuery";
import { outboxRelaysForAuthors } from "@/lib/outboxRelays";
import { decryptForRoom, encryptForRoom, isRoomKey, ROOM_CHAT_KIND } from "@/lib/listeningRoom";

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
 */
export function useListeningRoomChat(roomAddress: string, roomKey: string | undefined, members: string[], enabled = true) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const { mutateAsync: publish } = useLibraryPublish();
  const queryClient = useQueryClient();
  const key = ["listening-room-chat", roomAddress];
  const ownRelays = getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? "", config.excludedUserRelays);
  const memberKey = [...new Set(members.filter(pubkey => /^[0-9a-f]{64}$/.test(pubkey)))].sort().join("|");

  const query = useQuery({
    queryKey: [...key, memberKey, ownRelays.join("|")],
    enabled: enabled && !!roomKey && isRoomKey(roomKey),
    staleTime: 5_000,
    refetchInterval: 8_000,
    queryFn: async ({ signal }) => {
      if (!roomKey) return [] as RoomChatMessage[];
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
      const memberPubkeys = memberKey ? memberKey.split("|") : [];
      const memberOutbox = memberPubkeys.length ? await outboxRelaysForAuthors(nostr, ownRelays, memberPubkeys, timeout) : [];
      const relays = [...new Set([...ownRelays, ...memberOutbox])];
      const result = await queryLibraryEvents(nostr, relays, [{ kinds: [ROOM_CHAT_KIND], '#a': [roomAddress], limit: 200 }], timeout, { waitForAll: false });
      return decryptMessages(result.events, roomKey);
    },
  });

  const send = useMutation({
    mutationFn: async ({ text, image }: { text: string; image?: string }) => {
      if (!user) throw new Error("Log in to send a message.");
      if (!roomKey || !isRoomKey(roomKey)) throw new Error("This room's key is not available on this device.");
      const trimmed = text.trim().slice(0, MAX_MESSAGE_LENGTH);
      const safeImage = safeChatImage(image);
      if (!trimmed && !safeImage) throw new Error("Write a message or add an image first.");
      // Published to the account's own write relays, where members read it through their outbox.
      await publish({
        kind: ROOM_CHAT_KIND,
        content: encryptForRoom(roomKey, { text: trimmed, ...(safeImage ? { image: safeImage } : {}) }),
        tags: [["a", roomAddress, "", "root"], ["t", "ostrify-listening-room-v1"]],
      });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: key }),
  });

  return { ...query, send };
}

function decryptMessages(events: NostrEvent[], roomKey: string): RoomChatMessage[] {
  const messages: RoomChatMessage[] = [];
  for (const event of events) {
    if (event.kind !== ROOM_CHAT_KIND) continue;
    const payload = decryptForRoom<{ text?: unknown; image?: unknown }>(roomKey, event.content);
    if (!payload || (typeof payload.text !== "string" && payload.image === undefined)) continue;
    messages.push({
      id: event.id,
      pubkey: event.pubkey,
      createdAt: event.created_at,
      text: typeof payload.text === "string" ? payload.text.slice(0, MAX_MESSAGE_LENGTH) : "",
      image: safeChatImage(payload.image),
    });
  }
  return sortMessages(messages);
}

function sortMessages(messages: RoomChatMessage[]): RoomChatMessage[] {
  return messages.sort((left, right) => left.createdAt - right.createdAt);
}
