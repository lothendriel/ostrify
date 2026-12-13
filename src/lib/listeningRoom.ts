import { nip44 } from "nostr-tools";

/** NIP-53 live activity kind used for a listening room record. */
export const ROOM_KIND = 30311;
/** NIP-53 live chat message kind. */
export const ROOM_CHAT_KIND = 1311;
/** Ephemeral kind for a host's live playback state. Relays forward it to listeners and do not store it. */
export const ROOM_PLAYBACK_KIND = 27391;
/** Application tag marking room events so other clients can ignore them. */
export const ROOM_APP_TAG = "ostrify-listening-room-v1";
/** Regular kind for a member's track suggestion. Stored by relays, so the host can read it later. */
export const ROOM_SUGGESTION_KIND = 8189;
/** The emoji a member can send as a quick reaction to the current track. */
export const ROOM_REACTIONS = ["🎉", "🔥", "❤️", "🎶", "👏", "😂"] as const;

export type RoomReactionEmoji = (typeof ROOM_REACTIONS)[number];

/** Whether a value is one of the reactions a room accepts. Anything else is dropped. */
export function isRoomReaction(value: unknown): value is RoomReactionEmoji {
  return typeof value === "string" && (ROOM_REACTIONS as readonly string[]).includes(value);
}

const HEX64 = /^[0-9a-f]{64}$/;

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index++) {
    bytes[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Create a fresh random 32-byte room key, returned as 64 hex characters. */
export function newRoomKey(): string {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
}

/** Whether a value is a room key in the expected hex format. */
export function isRoomKey(value: unknown): value is string {
  return typeof value === "string" && HEX64.test(value);
}

/**
 * Encrypt a JSON-serializable payload for room members. The room key is the
 * NIP-44 conversation key, so anyone without it sees only ciphertext.
 */
export function encryptForRoom(roomKey: string, payload: unknown): string {
  if (!isRoomKey(roomKey)) throw new Error("Invalid room key.");
  return nip44.v2.encrypt(JSON.stringify(payload), hexToBytes(roomKey));
}

/**
 * Decrypt a room payload. Returns undefined when the key is wrong or the content
 * is malformed, so callers can skip messages they cannot read.
 */
export function decryptForRoom<T = unknown>(roomKey: string, ciphertext: string): T | undefined {
  if (!isRoomKey(roomKey)) return undefined;
  try {
    return JSON.parse(nip44.v2.decrypt(ciphertext, hexToBytes(roomKey))) as T;
  } catch {
    return undefined;
  }
}
