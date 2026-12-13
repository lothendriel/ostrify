import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNostr } from "@nostrify/react";
import type { NostrEvent } from "@nostrify/nostrify";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { decryptForRoom, encryptForRoom, isRoomKey, ROOM_CHAT_KIND } from "@/lib/listeningRoom";

/** A chat message in a room, after decryption. */
export interface RoomChatMessage {
  id: string;
  pubkey: string;
  createdAt: number;
  text: string;
}

const MAX_MESSAGE_LENGTH = 500;

/**
 * Chat for one room. Messages are kind 1311 events tagged to the room's address,
 * and their content is encrypted with the room key. Anyone without the key sees ciphertext only.
 */
export function useListeningRoomChat(roomAddress: string, roomKey: string | undefined, enabled = true) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const queryClient = useQueryClient();
  const key = ["listening-room-chat", roomAddress];

  const query = useQuery({
    queryKey: key,
    enabled: enabled && !!roomKey && isRoomKey(roomKey),
    staleTime: 5_000,
    refetchInterval: 8_000,
    queryFn: async ({ signal }) => {
      if (!roomKey) return [] as RoomChatMessage[];
      const events = await nostr.query([{ kinds: [ROOM_CHAT_KIND], '#a': [roomAddress], limit: 200 }], { signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]) });
      return decryptMessages(events, roomKey);
    },
  });

  const send = useMutation({
    mutationFn: async (text: string) => {
      if (!user) throw new Error("Log in to send a message.");
      if (!roomKey || !isRoomKey(roomKey)) throw new Error("This room's key is not available on this device.");
      const trimmed = text.trim().slice(0, MAX_MESSAGE_LENGTH);
      if (!trimmed) throw new Error("Write a message first.");
      const content = encryptForRoom(roomKey, { text: trimmed });
      const event = await user.signer.signEvent({
        kind: ROOM_CHAT_KIND,
        content,
        tags: [["a", roomAddress, "", "root"], ["t", "ostrify-listening-room-v1"]],
        created_at: Math.floor(Date.now() / 1000),
      });
      await nostr.event(event, { signal: AbortSignal.timeout(8_000) });
      return event;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  });

  return { ...query, send };
}

function decryptMessages(events: NostrEvent[], roomKey: string): RoomChatMessage[] {
  const messages: RoomChatMessage[] = [];
  for (const event of events) {
    if (event.kind !== ROOM_CHAT_KIND) continue;
    const payload = decryptForRoom<{ text?: unknown }>(roomKey, event.content);
    if (!payload || typeof payload.text !== "string") continue;
    messages.push({ id: event.id, pubkey: event.pubkey, createdAt: event.created_at, text: payload.text.slice(0, MAX_MESSAGE_LENGTH) });
  }
  return messages.sort((left, right) => left.createdAt - right.createdAt);
}
