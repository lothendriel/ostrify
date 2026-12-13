import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useNow } from "@/hooks/useNow";
import { readJoinedRooms, roomFromJoined, roomTrackFrom, roomTrackKey, type ListeningRoom } from "@/hooks/useListeningRooms";
import { useMemberRoomSession } from "@/lib/memberRoomSession";
import { readSuggestionTimes, suggestionGate, suggestionRate, type SuggestionGate } from "@/lib/partyRoomSuggestions";
import type { Track } from "@/lib/music";

/**
 * The party room a member follows, and whether its queue menu may offer a suggestion for a track.
 *
 * Only the room a member follows is a target: there is no picker. The room comes from this device's
 * copy, so the menu works while browsing the rest of Ostrify without reading relays. Whether this
 * member already suggested the track is answered by the room's suggestions read, which costs a relay
 * read, so it is left to the caller and passed to `gate`.
 */
export interface SuggestableRoom {
  /** The room this member follows, when a suggestion is possible at all. */
  room?: ListeningRoom;
  isMember: boolean;
  isHost: boolean;
  /** Whether the queue menu shows the item for this track. */
  visible: boolean;
  /** The item's state, including the reason it cannot be used. */
  gate: (options?: { alreadySuggested?: boolean }) => SuggestionGate;
}

export function useSuggestableRoom(track: Track | undefined): SuggestableRoom {
  const { user } = useCurrentUser();
  const session = useMemberRoomSession(user?.pubkey);
  // The countdown and the spent allowance are shown as they change while the menu is open.
  const now = useNow(1_000);

  const joined = user && session
    ? readJoinedRooms(user.pubkey).find(item => item.id === session.roomId && item.host === session.host)
    : undefined;
  const room = joined ? roomFromJoined(joined) : undefined;
  const isMember = !!user && !!room && room.details.members.includes(user.pubkey);
  const isHost = !!user && !!room && room.host === user.pubkey;
  const rate = suggestionRate(readSuggestionTimes(user?.pubkey ?? "", room?.id ?? "", now), now);
  // Compared against the queue as last synced to this device, which is updated whenever the room's
  // record is read (the room page, and the rooms list).
  const inRoomQueue = !!room && !!track
    && room.details.queue.some(item => roomTrackKey(item) === roomTrackKey(roomTrackFrom(track)));

  const gate = (options: { alreadySuggested?: boolean } = {}): SuggestionGate => suggestionGate({
    track: track ? { kind: track.kind, url: track.url } : { kind: "music", url: "" },
    signedIn: !!user,
    hasRoom: !!room,
    isHost,
    isMember,
    closed: room?.closed === true,
    inRoomQueue,
    alreadySuggested: options.alreadySuggested === true,
    rate,
  });

  return { room, isMember, isHost, visible: gate().visible, gate };
}
