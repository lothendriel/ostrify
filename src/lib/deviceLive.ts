import type { PlayerState, RepeatMode } from "@/contexts/PlayerContext";
import { MAX_CHANNEL_BODY_CHARS } from "@/lib/deviceRtc";
import { gunzipFromBase64, gzipToBase64, readDeviceId } from "@/lib/deviceSync";

/**
 * Live playback state shared between two of this account's browsers over the DeviceLink channel.
 *
 * Unlike a snapshot (which replaces saved state and reloads the page), a live state is applied to the
 * running player: play, pause, seek, track changes and queue edits take effect at once. Volume and
 * other browser-local settings stay per browser.
 */
export const LIVE_STATE_VERSION = 1;
/** Most tracks a live state may carry. Matches the largest queue the player restores. */
export const LIVE_QUEUE_LIMIT = 2000;
/** Version of the compressed envelope. Plain states stay at version 1. */
const COMPRESSED_LIVE_VERSION = 2;

/** The part of a live state that is applied to the player. */
export interface LivePlaybackState {
  queue: unknown[];
  index: number;
  position: number;
  playing: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
}

export interface LiveDeviceState extends LivePlaybackState {
  v: 1;
  /** Sender's clock when the state was built. */
  updatedAt: number;
  /**
   * Device ID that should play audio. Missing on older clients, which are treated as legacy
   * mirror mode (no single-active enforcement).
   */
  active?: string;
}

const REPEAT_MODES: ReadonlySet<string> = new Set(["off", "all", "one"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseLiveObject(value: unknown): LiveDeviceState | null {
  if (!isRecord(value)) return null;
  if (value.v !== LIVE_STATE_VERSION) return null;
  if (!Array.isArray(value.queue) || value.queue.length > LIVE_QUEUE_LIMIT) return null;
  if (typeof value.index !== "number" || !Number.isInteger(value.index) || value.index < 0) return null;
  if (typeof value.position !== "number" || !Number.isFinite(value.position) || value.position < 0) return null;
  if (typeof value.playing !== "boolean") return null;
  if (typeof value.shuffle !== "boolean") return null;
  if (typeof value.repeat !== "string" || !REPEAT_MODES.has(value.repeat)) return null;
  if (typeof value.updatedAt !== "number" || !Number.isFinite(value.updatedAt)) return null;
  if (value.active !== undefined && (typeof value.active !== "string" || value.active.length === 0 || value.active.length > 128)) return null;
  return {
    v: 1,
    queue: value.queue,
    index: value.index,
    position: value.position,
    playing: value.playing,
    shuffle: value.shuffle,
    repeat: value.repeat as RepeatMode,
    updatedAt: value.updatedAt,
    ...(typeof value.active === "string" ? { active: value.active } : {}),
  };
}

/** Validate plain live state text. Returns null if malformed. */
export function parseLiveState(text: string): LiveDeviceState | null {
  try {
    return parseLiveObject(JSON.parse(text) as unknown);
  } catch {
    return null;
  }
}

/** Read live state text, plain or gzip-compressed. Returns null if it cannot be read or validated. */
export async function decodeLiveState(text: string): Promise<LiveDeviceState | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (isRecord(parsed) && parsed.v === COMPRESSED_LIVE_VERSION) {
    if (parsed.z !== "gzip" || typeof parsed.data !== "string") return null;
    try {
      return parseLiveState(await gunzipFromBase64(parsed.data));
    } catch {
      return null;
    }
  }
  return parseLiveObject(parsed);
}

/** Serialize live state for the channel, compressing when the plain text would not fit. Returns null if it cannot fit. */
export async function encodeLiveStateForChannel(state: LiveDeviceState): Promise<string | null> {
  const plain = JSON.stringify(state);
  if (plain.length <= MAX_CHANNEL_BODY_CHARS) return plain;
  try {
    const envelope = JSON.stringify({ v: COMPRESSED_LIVE_VERSION, z: "gzip", data: await gzipToBase64(plain) });
    return envelope.length <= MAX_CHANNEL_BODY_CHARS ? envelope : null;
  } catch {
    return null;
  }
}

/**
 * What the sender decides when something other than the position changes. Two states with the same key
 * describe the same queue, track, play/pause, shuffle and repeat, so one is not sent again for the other.
 */
export function liveStateKey(state: Pick<LiveDeviceState, "queue" | "index" | "playing" | "shuffle" | "repeat" | "active">): string {
  const items = state.queue.map(item => {
    if (!isRecord(item)) return "";
    return `${String(item.id ?? "")}\u0000${String(item.url ?? "")}`;
  });
  return [state.index, state.playing ? 1 : 0, state.shuffle ? 1 : 0, state.repeat, state.active ?? "", ...items].join("\u0001");
}

/** Where the active playback device is stored, per account. */
const ACTIVE_DEVICE_STORAGE_PREFIX = "ostrify-device-active:";

export function activeDeviceStorageKey(owner: string): string {
  return `${ACTIVE_DEVICE_STORAGE_PREFIX}${owner}`;
}

/** The stored active device ID for this account, or null when none was chosen yet. */
export function readStoredActiveDevice(owner: string | undefined): string | null {
  if (!owner) return null;
  try {
    const value = window.localStorage.getItem(activeDeviceStorageKey(owner));
    return value && value.length > 0 && value.length <= 128 ? value : null;
  } catch {
    return null;
  }
}

/** The active device ID for this account, defaulting to this browser. */
export function readActiveDevice(owner: string | undefined): string {
  return readStoredActiveDevice(owner) ?? readDeviceId();
}

export function writeActiveDevice(owner: string | undefined, deviceId: string): void {
  if (!owner) return;
  try {
    window.localStorage.setItem(activeDeviceStorageKey(owner), deviceId);
  } catch {
    // Storage is unavailable. The choice lasts for this session only.
  }
}

/** Forget the stored active device so the next live state can set it after a pairing copy. */
export function clearActiveDevice(owner: string | undefined): void {
  if (!owner) return;
  try {
    window.localStorage.removeItem(activeDeviceStorageKey(owner));
  } catch {
    // Storage is unavailable, so there is nothing stored to clear.
  }
}

/** Whether the user turned on live sync for this account, stored per account so two accounts on one browser do not share it. */
const LIVE_SYNC_STORAGE_PREFIX = "ostrify-device-live-sync:";

export function liveSyncStorageKey(owner: string): string {
  return `${LIVE_SYNC_STORAGE_PREFIX}${owner}`;
}

export function readLiveSyncFlag(owner: string): boolean {
  try {
    return window.localStorage.getItem(liveSyncStorageKey(owner)) === "1";
  } catch {
    return false;
  }
}

export function writeLiveSyncFlag(owner: string, enabled: boolean): void {
  try {
    if (enabled) window.localStorage.setItem(liveSyncStorageKey(owner), "1");
    else window.localStorage.removeItem(liveSyncStorageKey(owner));
  } catch {
    // Storage is unavailable. The setting lasts for this session only.
  }
}

/** Where the sender is now, counted from when the state arrived here. Avoids comparing two devices' clocks. */
export function expectedLivePosition(state: Pick<LiveDeviceState, "position" | "playing">, receivedAt: number, now: number): number {
  return state.position + (state.playing ? Math.max(0, now - receivedAt) / 1000 : 0);
}

function isLocalQueueItem(item: unknown): boolean {
  return isRecord(item) && item.source === "local";
}

/** Build the live state from the running player. Uses the audio element for the real position and play state. */
export function liveStateFromPlayer(
  player: Pick<PlayerState, "queue" | "index" | "progress" | "isPlaying" | "shuffle" | "repeat" | "getPlaybackElement">,
  now: number,
  active?: string,
): LiveDeviceState {
  const audio = player.getPlaybackElement();
  const rawIndex = Math.max(0, player.index);
  const currentLocal = rawIndex < player.queue.length && isLocalQueueItem(player.queue[rawIndex]);
  let queue: unknown[] = [];
  let index: number;
  if (currentLocal) {
    // Local files only exist on this device. Followers get the next shared track, paused.
    queue = player.queue.slice(rawIndex + 1).filter(track => !isLocalQueueItem(track));
    index = 0;
  } else {
    let filteredIndex = 0;
    for (let position = 0; position < player.queue.length; position++) {
      if (isLocalQueueItem(player.queue[position])) continue;
      queue.push(player.queue[position]);
      if (position < rawIndex) filteredIndex++;
    }
    index = queue.length ? Math.max(0, Math.min(filteredIndex, queue.length - 1)) : 0;
  }
  const playing = currentLocal ? false : audio ? !audio.paused : player.isPlaying;
  const position = audio && Number.isFinite(audio.currentTime) ? audio.currentTime : player.progress;
  return {
    v: 1,
    queue,
    index,
    position: currentLocal ? 0 : Number.isFinite(position) ? Math.max(0, position) : 0,
    playing,
    shuffle: player.shuffle,
    repeat: player.repeat,
    updatedAt: now,
    ...(active ? { active } : {}),
  };
}
