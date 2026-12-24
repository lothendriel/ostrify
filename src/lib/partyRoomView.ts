import { roomQueueVersion, trackFromRoomTrack, type ListeningRoom } from "@/hooks/useListeningRooms";
import type { LiveRoomQueue } from "@/hooks/useListeningRoomPlayback";
import { ROOM_KIND } from "@/lib/listeningRoom";
import type { Track } from "@/lib/music";

/** Build the NIP-53 address for a room, used by the chat tags. */
export function roomAddress(room: ListeningRoom): string {
  return `${ROOM_KIND}:${room.host}:${room.id}`;
}

/** The room's track exactly as the host had it, so the player and artist links behave the same. */
export function trackFromRoom(room: ListeningRoom): Track {
  return trackFromRoomTrack(room.details.track);
}

/**
 * The copy of a room with the highest queue version. Relays can return older copies, and an invite
 * carries the queue as it was when it was sent, so the newest version is the one to show.
 */
export function newestRoom(candidates: (ListeningRoom | undefined)[]): ListeningRoom | undefined {
  return candidates.reduce<ListeningRoom | undefined>((best, item) =>
    item && (!best || roomQueueVersion(item.details) > roomQueueVersion(best.details)) ? item : best, undefined);
}

/** Build a placeholder room from an invite, for when the host's room record has not loaded yet. */
export function roomFromInvite(invite: { roomId: string; host: string; key: string; title: string; createdAt: number; track: ListeningRoom["details"]["track"]; queue: ListeningRoom["details"]["queue"]; queueVersion?: number; members: string[] }): ListeningRoom {
  return {
    id: invite.roomId,
    host: invite.host,
    createdAt: invite.createdAt,
    closed: false,
    key: invite.key,
    details: {
      title: invite.title,
      track: invite.track,
      queue: invite.queue,
      queueVersion: invite.queueVersion,
      host: invite.host,
      members: invite.members,
    },
  };
}

/**
 * The room with the host's live queue, when that queue is newer than the record's. Versions decide,
 * so an older live message can never roll back a queue the record already has.
 */
export function withLiveQueue(room: ListeningRoom | undefined, queue: LiveRoomQueue | undefined): ListeningRoom | undefined {
  if (!room || !queue || queue.version <= roomQueueVersion(room.details)) return room;
  return {
    ...room,
    details: { ...room.details, queue: queue.queue, queueVersion: queue.version, queueUpdatedAt: queue.updatedAt },
  };
}

/**
 * Friends the host can invite: only mutual friends are offered, the same list the create form uses.
 * People already listed as members stay on the list so their invitation can be sent again if it did
 * not reach them; the room marks them as already in the room.
 */
export function inviteCandidatesFor(
  hostPubkey: string | undefined,
  _room: Pick<ListeningRoom, "details">,
  people: string[],
  mutualPeople: string[] | undefined,
): string[] {
  if (!hostPubkey || !mutualPeople) return [];
  const mutual = new Set(mutualPeople);
  return people.filter(pubkey => mutual.has(pubkey) && pubkey !== hostPubkey);
}

/** A short description of how long ago something happened, for connection status lines. */
export function formatAgo(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  return `${Math.floor(seconds / 60)}m ago`;
}
