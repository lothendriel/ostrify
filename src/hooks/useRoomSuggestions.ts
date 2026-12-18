import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNostr } from "@nostrify/react";
import type { NostrEvent } from "@nostrify/nostrify";
import { verifyEvent } from "nostr-tools";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useLibraryPublish } from "@/hooks/useNostrPublish";
import { roomTrackFrom, normalizeRoomTrack, type ListeningRoom, type RoomTrack } from "@/hooks/useListeningRooms";
import { queryLibraryEventsSafe } from "@/lib/libraryQuery";
import { getUserDataReadRelays } from "@/lib/appRelays";
import { decryptForRoom, encryptForRoom, isRoomKey, ROOM_APP_TAG, ROOM_KIND, ROOM_SUGGESTION_KIND } from "@/lib/listeningRoom";
import { appWriteRelays, hostWriteRelays } from "@/lib/roomLiveChannel";
import type { Track } from "@/lib/music";

/** A track a member suggested, after decryption. */
export interface RoomSuggestion {
  /** The suggestion event's id. Used to remember decisions on this device. */
  id: string;
  pubkey: string;
  createdAt: number;
  track: RoomTrack;
  note?: string;
}

const MAX_NOTE_LENGTH = 200;
const MAX_REMEMBERED_DECISIONS = 500;
const SUGGESTIONS_REFRESH_MS = 30_000;

/** Decisions the host has made on this device, so accepted or dismissed suggestions do not return. */
function decisionsKey(pubkey: string, roomId: string) {
  return `ostrify-party-room-suggestion-decisions-v1:${pubkey}:${roomId}`;
}

export function readSuggestionDecisions(pubkey: string, roomId: string): Set<string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(decisionsKey(pubkey, roomId)) ?? "[]") as unknown;
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string").slice(-MAX_REMEMBERED_DECISIONS) : []);
  } catch {
    return new Set();
  }
}

function saveSuggestionDecisions(pubkey: string, roomId: string, decided: Set<string>): void {
  try {
    localStorage.setItem(decisionsKey(pubkey, roomId), JSON.stringify([...decided].slice(-MAX_REMEMBERED_DECISIONS)));
  } catch {
    // Storage unavailable: a dismissed suggestion may show again once.
  }
}

function suggestionFromEvent(event: NostrEvent, roomKey: string): RoomSuggestion | undefined {
  const payload = decryptForRoom<{ track?: unknown; note?: unknown }>(roomKey, event.content);
  const track = normalizeRoomTrack(payload?.track);
  if (!track || !track.url) return undefined;
  return {
    id: event.id,
    pubkey: event.pubkey,
    createdAt: event.created_at,
    track,
    note: typeof payload?.note === "string" ? payload.note.slice(0, MAX_NOTE_LENGTH) : undefined,
  };
}

/**
 * Track suggestions for a room. Members publish an encrypted suggestion to Ostrify's relays. Only the
 * host sees pending ones, and only the host can add them to the queue. Decisions stay on the host's device.
 */
export function useRoomSuggestions(room: ListeningRoom, enabled: boolean) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const isHost = user?.pubkey === room.host;
  const address = `${ROOM_KIND}:${room.host}:${room.id}`;
  const ownRelays = getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? "", config.excludedUserRelays);
  // Suggestions are published to Ostrify's shared write relays, so those are read as well as the host's.
  const relays = [...new Set([...ownRelays, ...hostWriteRelays(config, room.host), ...appWriteRelays(config)])];
  const relayKey = relays.join("|");
  const ready = enabled && isRoomKey(room.key) && !!user && room.details.members.includes(user.pubkey);

  const [decided, setDecided] = useState<Set<string>>(() => user && isHost ? readSuggestionDecisions(user.pubkey, room.id) : new Set());
  useEffect(() => {
    setDecided(user && isHost ? readSuggestionDecisions(user.pubkey, room.id) : new Set());
  }, [user?.pubkey, isHost, room.id]);

  const query = useQuery({
    queryKey: ["listening-room-suggestions", room.id, room.host, room.key, relayKey],
    enabled: ready && relays.length > 0,
    staleTime: SUGGESTIONS_REFRESH_MS,
    refetchInterval: ready ? SUGGESTIONS_REFRESH_MS : false,
    queryFn: async ({ signal }) => {
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
      const result = await queryLibraryEventsSafe(nostr, relays, [{ kinds: [ROOM_SUGGESTION_KIND], "#a": [address], "#t": [ROOM_APP_TAG], limit: 200 }], timeout);
      // Nothing found and no relay finished means the check failed, not that nobody has suggested anything.
      if (result.events.length === 0 && result.completedRelays.length === 0 && relays.length > 0) {
        throw new Error("Could not reach the relays for this room's suggestions.");
      }
      const suggestions: RoomSuggestion[] = [];
      for (const event of result.events) {
        // Only members' suggestions count, and only with a valid signature.
        if (event.kind !== ROOM_SUGGESTION_KIND || !verifyEvent(event) || !room.details.members.includes(event.pubkey)) continue;
        const suggestion = suggestionFromEvent(event, room.key);
        if (suggestion) suggestions.push(suggestion);
      }
      return suggestions.sort((left, right) => right.createdAt - left.createdAt);
    },
  });

  const all = useMemo(() => query.data ?? [], [query.data]);
  // Hosts see suggestions they have not decided on. Members see only their own, so they know it arrived.
  const pending = useMemo(() => isHost ? all.filter(item => !decided.has(item.id)) : [], [all, decided, isHost]);
  const mine = useMemo(() => all.filter(item => item.pubkey === user?.pubkey), [all, user?.pubkey]);

  /** Record that the host accepted or dismissed a suggestion. It is hidden at once and stays hidden after a reload. */
  const decide = (suggestionId: string) => {
    if (!user) return;
    setDecided(current => {
      const next = new Set(current);
      next.add(suggestionId);
      saveSuggestionDecisions(user.pubkey, room.id, next);
      return next;
    });
  };

  return { ...query, pending, mine, decide };
}

/** A member suggests a track for the room. Anyone in the room can suggest; the host decides. */
export function useSuggestTrack(room: ListeningRoom) {
  const { user } = useCurrentUser();
  const { mutateAsync: publish } = useLibraryPublish();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ track, note }: { track: Track; note?: string }) => {
      if (!user?.signer.nip44) throw new Error("Sign in with a signer that supports NIP-44 to suggest a track.");
      if (!isRoomKey(room.key)) throw new Error("This room's key is not available on this device.");
      if (!room.details.members.includes(user.pubkey)) throw new Error("Only members of this room can suggest tracks.");
      if (room.closed) throw new Error("This room is closed.");
      const playable = roomTrackFrom(track);
      if (!playable.url) throw new Error("This track has no playable link.");
      const trimmedNote = note?.trim().slice(0, MAX_NOTE_LENGTH) || undefined;
      const event = await publish({
        kind: ROOM_SUGGESTION_KIND,
        content: encryptForRoom(room.key, { track: playable, ...(trimmedNote ? { note: trimmedNote } : {}) }),
        tags: [
          ["a", `${ROOM_KIND}:${room.host}:${room.id}`],
          ["t", ROOM_APP_TAG],
          ["alt", "Ostrify Party Room track suggestion"],
        ],
      });
      return event.id;
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["listening-room-suggestions", room.id] }),
  });
}
