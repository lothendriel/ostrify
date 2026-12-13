import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNostr } from "@nostrify/react";
import { finalizeEvent, generateSecretKey, getEventHash, nip44, verifyEvent } from "nostr-tools";
import type { NostrEvent } from "@nostrify/nostrify";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useLibraryPublish } from "@/hooks/useNostrPublish";
import { decryptForRoom, encryptForRoom, isRoomKey, newRoomKey, ROOM_APP_TAG, ROOM_CHAT_KIND, ROOM_KIND } from "@/lib/listeningRoom";
import { newestEventForCoordinate, queryLibraryEvents } from "@/lib/libraryQuery";
import { outboxRelaysForAuthors } from "@/lib/outboxRelays";
import { getUserDataReadRelays } from "@/lib/appRelays";
import { useAppContext } from "@/hooks/useAppContext";
import type { Track } from "@/lib/music";

const HEX = /^[0-9a-f]{64}$/;
const INVITE_TAG = "ostrify-listening-room-invite-v1";

/** Room details that are encrypted with the room key. Only invited members can read them. */
export interface RoomDetails {
  title: string;
  track: { title: string; artist?: string; url: string; id: string };
  host: string;
  members: string[];
}

export interface ListeningRoom {
  /** Room identifier (the NIP-53 `d` tag). */
  id: string;
  host: string;
  createdAt: number;
  closed: boolean;
  details: RoomDetails;
  /** Room key, known only to the host and invited members. */
  key: string;
}

export interface RoomInvite {
  id: string;
  from: string;
  createdAt: number;
  roomId: string;
  host: string;
  key: string;
  title: string;
  track: RoomDetails["track"];
  members: string[];
}

/** Payload carried inside an invite, so a room is usable even if its relay record is not found. */
interface InvitePayload {
  title: string;
  track: RoomDetails["track"];
  members: string[];
}

/** Public link that opens the room in Ostrify. */
const PUBLIC_APP_ORIGIN = "https://ostrify.studio314.us";

export function roomJoinUrl(invite: { roomId: string; host: string }): string {
  const url = new URL(`/rooms/${invite.roomId}`, PUBLIC_APP_ORIGIN);
  url.searchParams.set("host", invite.host);
  return url.toString();
}

function randomRoomId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, "0")).join("");
}

function randomTime(): number {
  return Math.floor(Date.now() / 1000) - Math.floor(Math.random() * 172800);
}

function isRoomDetails(value: unknown): value is RoomDetails {
  if (!value || typeof value !== "object") return false;
  const details = value as Record<string, unknown>;
  const track = details.track as Record<string, unknown> | undefined;
  return typeof details.title === "string"
    && typeof details.host === "string"
    && Array.isArray(details.members) && details.members.every(member => typeof member === "string")
    && !!track && typeof track.title === "string" && typeof track.url === "string" && typeof track.id === "string";
}

/** Read the room's identifier and whether it is closed from its public tags. */
function roomFromEvent(event: NostrEvent, roomKeys: Map<string, string>): ListeningRoom | undefined {
  const id = event.tags.find(([name]) => name === "d")?.[1];
  if (!id) return undefined;
  const key = roomKeys.get(id);
  if (!isRoomKey(key)) return undefined;
  const status = event.tags.find(([name]) => name === "status")?.[1];
  const details = decryptForRoom<unknown>(key, event.content);
  if (!isRoomDetails(details)) return undefined;
  return {
    id,
    host: event.pubkey,
    createdAt: event.created_at,
    closed: status === "ended",
    details,
    key,
  };
}

/**
 * Listening rooms for the signed-in user: rooms they host, and rooms they were invited to.
 * A room's contents are encrypted with its room key, which is only shared through invites.
 */
export function useListeningRooms() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const queryClient = useQueryClient();
  const key = ["listening-rooms", user?.pubkey ?? ""];
  // Your own rooms are published to your write relays, so read authoured data from read + write relays.
  // Your own rooms are published to every app write relay, so read the same relays back.
  const selfRelayUrls = [...new Set([
    ...getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? "", config.excludedUserRelays),
    ...config.appRelayMetadata.relays.filter(relay => relay.write).map(relay => relay.url),
  ])];
  const relayUrls = getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? "", config.excludedUserRelays);

  const query = useQuery({
    queryKey: key,
    enabled: !!user?.signer.nip44,
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) => {
      if (!user?.signer.nip44) return { hosted: [] as ListeningRoom[], invited: [] as ListeningRoom[], invites: [] as RoomInvite[] };
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);

      // Keys for rooms this user hosts are stored on this device, keyed by room id.
      const hostedKeys = readHostedKeys(user.pubkey);
      const invites = await readInvites(user, nostr, timeout);
      const inviteKeys = new Map(invites.map(invite => [invite.roomId, invite.key]));
      const roomKeys = new Map([...inviteKeys, ...hostedKeys]);

      const hostedResult = await queryLibraryEvents(nostr, selfRelayUrls, [{ kinds: [ROOM_KIND], authors: [user.pubkey], '#t': [ROOM_APP_TAG], limit: 100 }], timeout, { waitForAll: false });
      const hostedEvents = hostedResult.events;
      // Invited rooms live on the host's write relays, which may not be among this user's read relays.
      const hostPubkeys = [...new Set(invites.map(invite => invite.host))];
      const hostWriteRelays = hostPubkeys.length
        ? await outboxRelaysForAuthors(nostr, relayUrls, hostPubkeys, timeout)
        : [];
      const invitedEvents = hostPubkeys.length
        ? (await queryLibraryEvents(nostr, [...new Set([...relayUrls, ...hostWriteRelays])], [{ kinds: [ROOM_KIND], authors: hostPubkeys, '#t': [ROOM_APP_TAG], limit: 100 }], timeout, { waitForAll: false })).events
        : [];

      const rooms = [...hostedEvents, ...invitedEvents]
        .map(event => roomFromEvent(event, roomKeys))
        .filter((room): room is ListeningRoom => !!room);
      const newest = new Map<string, ListeningRoom>();
      for (const room of rooms) {
        const existing = newest.get(room.id);
        if (!existing || room.createdAt > existing.createdAt) newest.set(room.id, room);
      }
      // An invite alone is enough to open a room, so a missing or unreachable record never hides it.
      for (const invite of invites) {
        if (newest.has(invite.roomId) || invite.host === user.pubkey) continue;
        newest.set(invite.roomId, {
          id: invite.roomId,
          host: invite.host,
          createdAt: invite.createdAt,
          closed: false,
          key: invite.key,
          details: { title: invite.title, track: invite.track, host: invite.host, members: invite.members },
        });
      }
      const all = [...newest.values()];
      // Rooms created on this device stay listed even when their relay record cannot be read right now.
      const hosted = new Map<string, ListeningRoom>();
      for (const room of all.filter(item => item.host === user.pubkey)) hosted.set(room.id, room);
      for (const local of readHostedRooms(user.pubkey)) {
        const existing = hosted.get(local.id);
        // The relay copy wins when it is newer (for example after a close from another device).
        if (!existing || local.createdAt > existing.createdAt) hosted.set(local.id, local);
      }
      return {
        hosted: [...hosted.values()].sort((left, right) => right.createdAt - left.createdAt),
        invited: all.filter(room => room.host !== user.pubkey && inviteKeys.has(room.id)),
        invites,
      };
    },
  });

  return { ...query, queryClient, key };
}

/**
 * Rooms this device hosts, stored locally. Your own rooms must stay openable even if the
 * relays you publish to are not all readable right now, so the local copy is the fallback.
 */
function hostedRoomsKey(pubkey: string) {
  return `ostrify-party-rooms-hosted-v1:${pubkey}`;
}

function isStoredRoom(value: unknown): value is ListeningRoom {
  if (!value || typeof value !== "object") return false;
  const room = value as Record<string, unknown>;
  const details = room.details as Record<string, unknown> | undefined;
  return typeof room.id === "string" && /^[0-9a-f]{24}$/.test(room.id)
    && typeof room.host === "string" && HEX.test(room.host)
    && typeof room.createdAt === "number"
    && typeof room.closed === "boolean"
    && isRoomKey(room.key)
    && !!details && isRoomDetails(details);
}

function readHostedRooms(pubkey: string): ListeningRoom[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(hostedRoomsKey(pubkey)) ?? "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter(isStoredRoom) : [];
  } catch {
    return [];
  }
}

function saveHostedRoom(pubkey: string, room: ListeningRoom): void {
  try {
    const rooms = readHostedRooms(pubkey).filter(existing => existing.id !== room.id);
    rooms.push(room);
    localStorage.setItem(hostedRoomsKey(pubkey), JSON.stringify(rooms.slice(-100)));
  } catch {
    // Storage unavailable: the room still works from its relay record when that is reachable.
  }
}

function forgetHostedRoom(pubkey: string, roomId: string): void {
  try {
    localStorage.setItem(hostedRoomsKey(pubkey), JSON.stringify(readHostedRooms(pubkey).filter(room => room.id !== roomId)));
  } catch {
    // Storage unavailable: the room may still appear on this device.
  }
}

/** Keys from the older key-only cache, kept so rooms made before this change stay openable. */
function readHostedKeys(pubkey: string): Map<string, string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(`ostrify-listening-room-keys:${pubkey}`) ?? "{}") as unknown;
    if (!parsed || typeof parsed !== "object") return new Map();
    return new Map(Object.entries(parsed as Record<string, unknown>).filter((entry): entry is [string, string] => isRoomKey(entry[1])));
  } catch {
    return new Map();
  }
}

/** Parse the JSON payload newer invites carry, ignoring anything malformed. */
function parseInvitePayload(value: string | undefined): InvitePayload | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(value) as Partial<InvitePayload>;
    const track = parsed.track as Partial<RoomDetails["track"]> | undefined;
    if (!track || typeof track !== "object" || typeof track.title !== "string" || typeof track.url !== "string" || typeof track.id !== "string") return undefined;
    if (typeof parsed.title !== "string") return undefined;
    const members = Array.isArray(parsed.members) ? parsed.members.filter((member): member is string => typeof member === "string" && HEX.test(member)) : [];
    return { title: parsed.title.slice(0, 200), track: { title: track.title, artist: typeof track.artist === "string" ? track.artist : undefined, url: track.url, id: track.id }, members };
  } catch {
    return undefined;
  }
}

/** Read room invites addressed to the user from their NIP-17 inbox. */
async function readInvites(
  user: NonNullable<ReturnType<typeof useCurrentUser>["user"]>,
  nostr: ReturnType<typeof useNostr>["nostr"],
  signal: AbortSignal,
): Promise<RoomInvite[]> {
  if (!user.signer.nip44) return [];
  // Invites are stored on the user's own NIP-17 DM relays (kind 10050), not the app's default relays.
  const dmEvents = await nostr.query([{ kinds: [10050], authors: [user.pubkey], limit: 10 }], { signal });
  const dmRelays = [...new Set((dmEvents.sort((a, b) => b.created_at - a.created_at)[0]?.tags ?? [])
    .filter(([name]) => name === "relay")
    .map(([, url]) => url)
    .filter((url): url is string => typeof url === "string" && url.startsWith("wss://")))].slice(0, 5);
  if (dmRelays.length === 0) return [];
  const wraps = await nostr.group(dmRelays).query([{ kinds: [1059], "#p": [user.pubkey], limit: 300 }], { signal });
  const invites: RoomInvite[] = [];
  for (const wrap of wraps) {
    if (!verifyEvent(wrap)) continue;
    try {
      const sealJson = await user.signer.nip44.decrypt(wrap.pubkey, wrap.content);
      const seal = JSON.parse(sealJson) as NostrEvent;
      if (seal.kind !== 13 || !verifyEvent(seal)) continue;
      const rumorJson = await user.signer.nip44.decrypt(seal.pubkey, seal.content);
      const rumor = JSON.parse(rumorJson) as { id: string; pubkey: string; created_at: number; kind: number; tags: string[][]; content: string };
      if (rumor.kind !== 14 || rumor.pubkey !== seal.pubkey || getEventHash(rumor) !== rumor.id) continue;
      const tag = rumor.tags.find(([name]) => name === INVITE_TAG);
      if (!tag || tag.length < 5) continue;
      const [, roomId, roomKey, hostOrTitle, maybePayload] = tag;
      if (!/^[0-9a-f]{24}$/.test(roomId) || !isRoomKey(roomKey)) continue;
      // New invites carry JSON room details; older ones only had a title.
      const payload = parseInvitePayload(maybePayload);
      const host = payload && HEX.test(hostOrTitle) ? hostOrTitle : (HEX.test(tag[4]) ? tag[4] : "");
      if (!HEX.test(host)) continue;
      if (payload) {
        invites.push({
          id: rumor.id, from: rumor.pubkey, createdAt: rumor.created_at, roomId, host, key: roomKey,
          title: payload.title, track: payload.track, members: payload.members,
        });
        continue;
      }
      const title = (HEX.test(tag[4]) ? tag[3] : tag[3]).slice(0, 200);
      invites.push({
        id: rumor.id, from: rumor.pubkey, createdAt: rumor.created_at, roomId, host, key: roomKey,
        title,
        track: { title: "", url: "", id: "" },
        members: [rumor.pubkey, ...(HEX.test(tag[4]) ? [tag[4]] : [])],
      });
    } catch {
      // Not a room invite, or a message this signer cannot decrypt. Skip it.
    }
  }
  return invites.sort((left, right) => right.createdAt - left.createdAt);
}

/** Close a room: republish its record with status ended. History stays and the host can reopen. */
export function useCloseListeningRoom() {
  const { user } = useCurrentUser();
  const { mutateAsync: publish } = useLibraryPublish();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ room, open }: { room: ListeningRoom; open: boolean }) => {
      if (!user || user.pubkey !== room.host) throw new Error("Only the host can close this room.");
      await publish({
        kind: ROOM_KIND,
        content: encryptForRoom(room.key, room.details),
        tags: [
          ["d", room.id],
          ["t", ROOM_APP_TAG],
          ["title", "Ostrify Party Room"],
          ["status", open ? "live" : "ended"],
          ["p", user.pubkey, "", "Host"],
          ...room.details.members.filter(member => member !== user.pubkey).map(member => ["p", member, "", "Participant"]),
        ],
      });
      // Keep the local copy in step so the closed state shows even if relays are unreachable.
      saveHostedRoom(user.pubkey, { ...room, closed: !open, createdAt: Math.floor(Date.now() / 1000) });
      return { open };
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["listening-rooms"] }),
  });
}

/**
 * Delete a room: publish a NIP-09 deletion request for the room record and the host's
 * own chat messages. Relays may ignore it and copies already delivered to members
 * cannot be recalled, so callers should say so before running this.
 */
export function useDeleteListeningRoom() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { mutateAsync: publish } = useLibraryPublish();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (room: ListeningRoom) => {
      if (!user || user.pubkey !== room.host) throw new Error("Only the host can delete this room.");
      const address = `${ROOM_KIND}:${room.host}:${room.id}`;
      // Only the host's own chat messages can be requested; relays ignore requests for other authors.
      const ownMessages = await nostr.query([{ kinds: [ROOM_CHAT_KIND], authors: [user.pubkey], '#a': [address], limit: 500 }], { signal: AbortSignal.timeout(8000) });
      await publish({
        kind: 5,
        content: "Ostrify Party Room deleted by the host.",
        tags: [
          ["a", address],
          ["k", String(ROOM_KIND)],
          ...ownMessages.map(event => ["e", event.id]),
          ...(ownMessages.length ? [["k", String(ROOM_CHAT_KIND)]] : []),
        ],
      });
      // Forget the room key on this device so the room no longer appears for the host.
      forgetHostedKey(user.pubkey, room.id);
      return { deletedMessages: ownMessages.length };
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["listening-rooms"] }),
  });
}

function forgetHostedKey(pubkey: string, roomId: string): void {
  forgetHostedRoom(pubkey, roomId);
}

/** Create a room for a track and invite friends. Only invited friends receive the room key. */
export function useCreateListeningRoom() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { mutateAsync: publish } = useLibraryPublish();

  return useMutation({
    mutationFn: async ({ track, title, inviteePubkeys }: { track: Track; title: string; inviteePubkeys: string[] }) => {
      if (!user?.signer.nip44) throw new Error("Sign in with a signer that supports NIP-44 to create a room.");
      const roomId = randomRoomId();
      const roomKey = newRoomKey();
      const members = [...new Set([user.pubkey, ...inviteePubkeys])].filter(pubkey => HEX.test(pubkey));
      const details: RoomDetails = {
        title: title.trim().slice(0, 120) || `${track.title} party room`,
        track: { title: track.title, artist: track.artist, url: track.url, id: track.id },
        host: user.pubkey,
        members,
      };
      const content = encryptForRoom(roomKey, details);
      await publish({
        kind: ROOM_KIND,
        content,
        tags: [
          ["d", roomId],
          ["t", ROOM_APP_TAG],
          ["title", "Ostrify Party Room"],
          ["status", "live"],
          ["p", user.pubkey, "", "Host"],
        ],
      });
      saveHostedRoom(user.pubkey, {
        id: roomId,
        host: user.pubkey,
        createdAt: Math.floor(Date.now() / 1000),
        closed: false,
        key: roomKey,
        details,
      });

      // Invites go as NIP-17 private messages, so only the invitee can read the room key.
      const failures: { pubkey: string; reason: string }[] = [];
      for (const invitee of members.filter(pubkey => pubkey !== user.pubkey)) {
        try {
          await sendInvite(user, nostr, invitee, { roomId, roomKey, host: user.pubkey, title: details.title, track: details.track, members });
        } catch (error) {
          failures.push({ pubkey: invitee, reason: error instanceof Error ? error.message : "Unknown error" });
        }
      }
      return { roomId, failures };
    },
  });
}

async function sendInvite(
  user: NonNullable<ReturnType<typeof useCurrentUser>["user"]>,
  nostr: ReturnType<typeof useNostr>["nostr"],
  recipient: string,
  invite: { roomId: string; roomKey: string; host: string; title: string; track: RoomDetails["track"]; members: string[] },
): Promise<void> {
  if (!user.signer.nip44) throw new Error("Your signer must support NIP-44.");
  const unsigned = {
    kind: 14,
    pubkey: user.pubkey,
    created_at: Math.floor(Date.now() / 1000),
    content: `You're invited to an Ostrify Party Room: ${invite.title}\n\nJoin here: ${roomJoinUrl(invite)}`,
    tags: [
      ["p", recipient],
      [INVITE_TAG, invite.roomId, invite.roomKey, invite.host, JSON.stringify({ title: invite.title, track: invite.track, members: invite.members })],
    ],
  };
  const rumor = { ...unsigned, id: getEventHash(unsigned) };
  const content = await user.signer.nip44.encrypt(recipient, JSON.stringify(rumor));
  const seal = await user.signer.signEvent({ kind: 13, content, created_at: randomTime(), tags: [] });
  const wrapKey = generateSecretKey();
  const ciphertext = nip44.v2.encrypt(JSON.stringify(seal), nip44.v2.utils.getConversationKey(wrapKey, recipient));
  const wrap = finalizeEvent({ kind: 1059, created_at: randomTime(), tags: [["p", recipient]], content: ciphertext }, wrapKey);
  // Deliver to the recipient's NIP-17 DM relays (kind 10050), where their inbox is read.
  const relayEvents = await nostr.query([{ kinds: [10050], authors: [recipient], limit: 10 }], { signal: AbortSignal.timeout(6000) });
  const relayUrls = [...new Set((relayEvents.sort((a, b) => b.created_at - a.created_at)[0]?.tags ?? [])
    .filter(([name]) => name === "relay")
    .map(([, url]) => url)
    .filter((url): url is string => typeof url === "string" && url.startsWith("wss://")))].slice(0, 5);
  if (relayUrls.length === 0) throw new Error("This friend has not published DM relays, so the invite cannot be delivered.");
  const delivered = await Promise.any(relayUrls.map(url => nostr.relay(url).event(wrap, { signal: AbortSignal.timeout(8000) })))
    .then(() => true, () => false);
  if (!delivered) throw new Error("Their DM relays did not accept the invite.");
}
