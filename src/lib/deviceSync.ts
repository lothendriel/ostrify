import { bytesToHex } from '@noble/hashes/utils.js';
import type { z } from 'zod';
import { accountStorageKey } from '@/lib/utils';
import { SyncedAppSettingsSchema, RelayAuthSettingsSchema } from '@/lib/appConfigSchemas';
import { getRelayAuthSettings, replaceRelayAuthSettings, type RelayAuthSettings } from '@/lib/relayAuth';
import { MAX_CHANNEL_BODY_CHARS } from '@/lib/deviceRtc';

/** App settings carried by a snapshot: appearance, the Privacy-tab likes setting, and the Relays tab. */
export type SyncedAppSettings = z.infer<typeof SyncedAppSettingsSchema>;

const SYNCED_APP_KEYS = Object.keys(SyncedAppSettingsSchema.shape) as (keyof SyncedAppSettings)[];

/** Keep only the synced app settings that pass their schema. Each field is checked on its own. */
function pickAppSettings(source: Record<string, unknown>): SyncedAppSettings {
  const app: SyncedAppSettings = {};
  for (const key of SYNCED_APP_KEYS) {
    const parsed = SyncedAppSettingsSchema.shape[key].safeParse(source[key]);
    if (parsed.success && parsed.data !== undefined) Object.assign(app, { [key]: parsed.data });
  }
  return app;
}

/**
 * Snapshot of one browser's settings and playback, sent directly to a paired browser over the
 * encrypted WebRTC DataChannel. Nothing about a snapshot is published to Nostr relays.
 *
 * Each browser has its own random device ID kept in local storage, so two browsers on one account
 * (for example a preview tab and the production site) never share state by accident.
 */
const DEVICE_ID_KEY = 'ostrify-device-sync-device-id';

/** Dispatched so the player writes its current queue and position to storage before a snapshot is read. */
export const FLUSH_PLAYER_STATE_EVENT = 'ostrify-flush-player-state';

/**
 * Ask the player to save its current state. The event is handled synchronously, so storage is up to date
 * as soon as this returns.
 */
export function flushPlayerState(): void {
  window.dispatchEvent(new Event(FLUSH_PLAYER_STATE_EVENT));
}

/**
 * Largest plaintext snapshot text stored in a local backup before listening history is dropped.
 * Snapshots sent over the live channel use the larger chunked channel limit instead.
 */
export const MAX_SNAPSHOT_BYTES = 16_000;

const utf8Encoder = new TextEncoder();

function byteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

const APP_CONFIG_KEY = 'nostr:app-config';
const VOLUME_KEY = 'ostrify-player-volume';
const LOUDNESS_KEY = 'ostrify-loudness-normalization';
const FADES_KEY = 'ostrify-track-fades';
const SMART_KEY = 'ostrify-player-smart-shuffle';
const SPEED_KEY = 'ostrify-audiobook-speed';
const VISUALISER_KEY = 'ostrify:visualiser-mode';
const PLAYER_STATE_PREFIX = 'ostrify-player-state:';
const HISTORY_PREFIX = 'ostrify-player-history:';
const APPLYING_KEY = 'ostrify-device-sync-applying';

export interface DeviceSnapshot {
  v: 1;
  app: SyncedAppSettings;
  prefs: {
    volume?: number;
    loudnessNormalization?: boolean;
    trackFades?: boolean;
    smartShuffle?: boolean;
    audiobookSpeed?: number;
    visualiser?: string;
  };
  /** The saved player state as the player stores it. The player validates it when restoring. */
  player: Record<string, unknown> | null;
  history: unknown[] | null;
  /** Relay authentication choices (NIP-42), which live outside the app config. */
  relayAuth?: RelayAuthSettings;
}

/** The random ID for this browser. It is created once and kept in local storage. */
export function readDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing && /^[0-9a-f]{32}$/.test(existing)) return existing;
  } catch {
    // Storage is unavailable. A new ID for this session still works, but it cannot be remembered.
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const id = bytesToHex(bytes);
  try {
    localStorage.setItem(DEVICE_ID_KEY, id);
  } catch {
    // Without storage the browser gets a new snapshot each visit.
  }
  return id;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function readFlag(key: string): boolean | undefined {
  const raw = localStorage.getItem(key);
  return raw === 'true' ? true : raw === 'false' ? false : undefined;
}

function isLocalStoredTrack(value: unknown): boolean {
  return isRecord(value) && value.source === 'local';
}

/** Muting is local to one browser and must not carry to another device in a copied player state. */
function withoutMuted(player: Record<string, unknown>): Record<string, unknown> {
  const next = { ...player };
  delete next.muted;
  return next;
}

/** Local files exist only in one browser, so another device's snapshot must not carry them. */
function shareablePlayerState(player: Record<string, unknown>): Record<string, unknown> {
  const queue = Array.isArray(player.queue) ? player.queue : [];
  const rawIndex = typeof player.index === 'number' && Number.isInteger(player.index) ? player.index : -1;
  const index = rawIndex >= 0 && rawIndex < queue.length ? rawIndex : -1;
  const currentLocal = index >= 0 && isLocalStoredTrack(queue[index]);
  if (currentLocal) {
    // Continue from the next shared track, paused, rather than pointing at a file this device does not have.
    const upcoming = queue.slice(index + 1).filter(entry => !isLocalStoredTrack(entry));
    return withoutMuted({ ...player, queue: upcoming, index: upcoming.length ? 0 : -1, progress: 0, isPlaying: false });
  }
  let nextIndex = index;
  const filtered: unknown[] = [];
  for (let position = 0; position < queue.length; position++) {
    if (isLocalStoredTrack(queue[position])) {
      if (position < index) nextIndex--;
      continue;
    }
    filtered.push(queue[position]);
  }
  const sharedIndex = index < 0 || filtered.length === 0 ? -1 : Math.max(0, Math.min(nextIndex, filtered.length - 1));
  return withoutMuted({ ...player, queue: filtered, index: sharedIndex });
}

/** Collect this account's synced settings and playback from this browser's storage. */
export function readLocalSnapshot(owner: string): DeviceSnapshot {
  const config = readJson(accountStorageKey(localStorage, APP_CONFIG_KEY, owner));
  const app: SyncedAppSettings = isRecord(config) ? pickAppSettings(config) : {};
  // Only this browser's own Blossom list is synced. A list fetched from Nostr is already on the account's relays.
  if (app.blossomServerMetadata && app.blossomServerMetadata.isLocal !== true) delete app.blossomServerMetadata;

  const prefs: DeviceSnapshot['prefs'] = {};
  const volume = readJson(accountStorageKey(localStorage, VOLUME_KEY, owner));
  if (typeof volume === 'number' && Number.isFinite(volume)) prefs.volume = volume;
  const loudness = readFlag(accountStorageKey(localStorage, LOUDNESS_KEY, owner));
  if (loudness !== undefined) prefs.loudnessNormalization = loudness;
  const fades = readFlag(accountStorageKey(localStorage, FADES_KEY, owner));
  if (fades !== undefined) prefs.trackFades = fades;
  const smart = readFlag(accountStorageKey(localStorage, SMART_KEY, owner));
  if (smart !== undefined) prefs.smartShuffle = smart;
  const speed = localStorage.getItem(SPEED_KEY);
  if (speed !== null && Number.isFinite(Number(speed))) prefs.audiobookSpeed = Number(speed);
  const visualiser = localStorage.getItem(VISUALISER_KEY);
  if (visualiser !== null) prefs.visualiser = visualiser;

  const player = readJson(`${PLAYER_STATE_PREFIX}${owner}`);
  const history = readJson(`${HISTORY_PREFIX}${owner}`);

  return {
    v: 1,
    app,
    prefs,
    player: isRecord(player) ? shareablePlayerState(player) : null,
    history: Array.isArray(history) ? history.filter(entry => !isLocalStoredTrack(entry)) : null,
    relayAuth: getRelayAuthSettings(owner),
  };
}

/** Write a snapshot into this browser's storage. The page must reload for the player and settings to pick it up. */export function writeLocalSnapshot(owner: string, snapshot: DeviceSnapshot): void {
  // The copy replaces these settings, so a setting the other browser does not have is cleared here too.
  // A Blossom list fetched from Nostr is kept when the copy has none of its own.
  const configKey = accountStorageKey(localStorage, APP_CONFIG_KEY, owner);
  const current = readJson(configKey);
  const next: Record<string, unknown> = isRecord(current) ? { ...current } : {};
  for (const key of SYNCED_APP_KEYS) {
    const value = snapshot.app[key];
    if (value !== undefined) next[key] = value;
    else if (key !== 'blossomServerMetadata') delete next[key];
  }
  localStorage.setItem(configKey, JSON.stringify(next));

  if (snapshot.relayAuth) replaceRelayAuthSettings(owner, snapshot.relayAuth);

  const { prefs } = snapshot;
  if (prefs.volume !== undefined) localStorage.setItem(accountStorageKey(localStorage, VOLUME_KEY, owner), JSON.stringify(prefs.volume));
  if (prefs.loudnessNormalization !== undefined) localStorage.setItem(accountStorageKey(localStorage, LOUDNESS_KEY, owner), String(prefs.loudnessNormalization));
  if (prefs.trackFades !== undefined) localStorage.setItem(accountStorageKey(localStorage, FADES_KEY, owner), String(prefs.trackFades));
  if (prefs.smartShuffle !== undefined) localStorage.setItem(accountStorageKey(localStorage, SMART_KEY, owner), String(prefs.smartShuffle));
  if (prefs.audiobookSpeed !== undefined) localStorage.setItem(SPEED_KEY, String(prefs.audiobookSpeed));
  if (prefs.visualiser !== undefined) localStorage.setItem(VISUALISER_KEY, prefs.visualiser);

  const playerKey = `${PLAYER_STATE_PREFIX}${owner}`;
  if (snapshot.player) {
    // Keep this browser's own mute state; snapshots from older clients may still contain one.
    const existing = readJson(playerKey);
    const localMuted = isRecord(existing) && existing.muted === true;
    const nextPlayer = withoutMuted(snapshot.player);
    if (localMuted) nextPlayer.muted = true;
    localStorage.setItem(playerKey, JSON.stringify(nextPlayer));
  } else {
    localStorage.removeItem(playerKey);
  }

  const historyKey = `${HISTORY_PREFIX}${owner}`;
  if (snapshot.history) localStorage.setItem(historyKey, JSON.stringify(snapshot.history));
  else localStorage.removeItem(historyKey);
}

/** Validate snapshot content before anything is written to storage. */
export function parseSnapshot(text: string): DeviceSnapshot | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.v !== 1 || !isRecord(parsed.app) || !isRecord(parsed.prefs)) return null;
  if (parsed.player !== null && !isRecord(parsed.player)) return null;
  if (parsed.history !== null && !Array.isArray(parsed.history)) return null;

  const app = pickAppSettings(parsed.app);

  const raw = parsed.prefs;
  const prefs: DeviceSnapshot['prefs'] = {};
  if (typeof raw.volume === 'number' && Number.isFinite(raw.volume)) prefs.volume = Math.min(1, Math.max(0, raw.volume));
  if (typeof raw.loudnessNormalization === 'boolean') prefs.loudnessNormalization = raw.loudnessNormalization;
  if (typeof raw.trackFades === 'boolean') prefs.trackFades = raw.trackFades;
  if (typeof raw.smartShuffle === 'boolean') prefs.smartShuffle = raw.smartShuffle;
  if (typeof raw.audiobookSpeed === 'number' && raw.audiobookSpeed >= 0.75 && raw.audiobookSpeed <= 2) prefs.audiobookSpeed = raw.audiobookSpeed;
  if (typeof raw.visualiser === 'string' && raw.visualiser.length <= 40) prefs.visualiser = raw.visualiser;

  let relayAuth: RelayAuthSettings | undefined;
  if (parsed.relayAuth !== undefined) {
    const checked = RelayAuthSettingsSchema.safeParse(parsed.relayAuth);
    if (checked.success) relayAuth = checked.data;
  }

  return { v: 1, app, prefs, player: parsed.player, history: parsed.history, ...(relayAuth ? { relayAuth } : {}) };
}

/** Version of the compressed envelope. Plain snapshots stay at version 1 so older browsers can still read them. */
const COMPRESSED_SNAPSHOT_VERSION = 2;
/** Largest decompressed snapshot accepted when reading. Guards against a crafted payload that expands hugely. */
const MAX_DECOMPRESSED_BYTES = 5 * 1024 * 1024;

/** A one-chunk readable stream over bytes. Works where Blob.stream() is missing (older Safari, jsdom). */
function bytesStream(bytes: Uint8Array): ReadableStream<BufferSource> {
  const copy = new Uint8Array(bytes);
  return new ReadableStream<BufferSource>({
    start(controller) {
      controller.enqueue(copy);
      controller.close();
    },
  });
}

/** Gzip a string and return the bytes as base64, so the result can be encrypted as text. */
export async function gzipToBase64(text: string): Promise<string> {
  const reader = bytesStream(utf8Encoder.encode(text)).pipeThrough(new CompressionStream('gzip')).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Reverse of gzipToBase64. Throws if the data is not valid base64 or gzip, or expands past the limit. */
export async function gunzipFromBase64(data: string): Promise<string> {
  const binary = atob(data);
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  const reader = bytesStream(bytes).pipeThrough(new DecompressionStream('gzip')).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_DECOMPRESSED_BYTES) {
      await reader.cancel();
      throw new Error('Decompressed snapshot is too large.');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(out);
}

/** Plain JSON for a local backup. Listening history is dropped first if the text is too large. */
export function serializePlainSnapshot(snapshot: DeviceSnapshot): string {
  const text = JSON.stringify(snapshot);
  if (fitsInBackup(text)) return text;
  return JSON.stringify({ ...snapshot, history: null });
}

/** Whether text fits the local backup size limit, measured after JSON escaping. */
function fitsInBackup(text: string): boolean {
  return byteLength(JSON.stringify(text)) <= MAX_SNAPSHOT_BYTES;
}

/**
 * Whether text fits the live DataChannel. The channel splits text into chunks, so this is a
 * character limit rather than a byte limit.
 */
function fitsInChannel(text: string): boolean {
  return text.length <= MAX_CHANNEL_BODY_CHARS;
}

/**
 * Serialize a snapshot for the live DataChannel. Tries, in order, the full snapshot as plain JSON,
 * the full snapshot compressed, then the same two without listening history. Compression keeps the
 * queue intact. Returns null only if even the compressed snapshot without history is too large.
 */
export async function encodeSnapshotForChannel(snapshot: DeviceSnapshot): Promise<string | null> {
  const candidates = [snapshot, { ...snapshot, history: null }];
  for (const candidate of candidates) {
    const plain = JSON.stringify(candidate);
    if (fitsInChannel(plain)) return plain;
    const envelope = JSON.stringify({ v: COMPRESSED_SNAPSHOT_VERSION, z: 'gzip', data: await gzipToBase64(plain) });
    if (fitsInChannel(envelope)) return envelope;
  }
  return null;
}

/** Read snapshot text in either the plain or compressed format. Returns null if it cannot be read or validated. */
export async function decodeSyncedSnapshot(text: string): Promise<DeviceSnapshot | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (isRecord(parsed) && parsed.v === COMPRESSED_SNAPSHOT_VERSION) {
    if (parsed.z !== 'gzip' || typeof parsed.data !== 'string') return null;
    try {
      return parseSnapshot(await gunzipFromBase64(parsed.data));
    } catch {
      return null;
    }
  }
  return parseSnapshot(text);
}

/** Capture this browser's saved state for the automatic state transfer on a new pairing. */
export async function encodePairingSnapshot(owner: string): Promise<string | null> {
  flushPlayerState();
  return encodeSnapshotForChannel(readLocalSnapshot(owner));
}

/**
 * Apply a state sent automatically after pairing. The previous state is backed up first, and the
 * newly paired browser starts paused so live sync can decide which browser should play. Returns an
 * error message, or null once the copy is written and the page should reload.
 */
export async function applyPairingSnapshot(owner: string, text: string): Promise<string | null> {
  const snapshot = await decodeSyncedSnapshot(text);
  if (!snapshot) return "The state sent over the connection could not be read.";
  flushPlayerState();
  if (!saveBackup(owner, readLocalSnapshot(owner))) {
    return "Could not save a backup of this browser’s current state, so nothing was changed.";
  }
  try {
    setApplyingRevision(Date.now());
    writeLocalSnapshot(owner, {
      ...snapshot,
      player: snapshot.player ? { ...snapshot.player, isPlaying: false } : null,
    });
  } catch {
    setApplyingRevision(null);
    return "Could not finish copying the browser state.";
  }
  return null;
}

/**
 * Set while a copied state is being written and the page is about to reload. The unloading player would
 * otherwise save its old queue over the copy. Cleared when the page starts again.
 */
export function setApplyingRevision(revision: number | null): void {
  try {
    if (revision === null) sessionStorage.removeItem(APPLYING_KEY);
    else sessionStorage.setItem(APPLYING_KEY, String(revision));
  } catch {
    // Storage is unavailable, so the guard cannot be kept. The reload still applies the copy.
  }
}

/** Clear the guard. Called at page start, before the player mounts. */
export function clearStaleApplyingFlag(): void {
  setApplyingRevision(null);
}

const BACKUP_PREFIX = 'ostrify-device-sync-backup:';

export interface DeviceBackup {
  /** Unix seconds when the backup was saved. */
  savedAt: number;
  snapshot: DeviceSnapshot;
}

/**
 * Keep one backup of this browser's state, replacing any earlier backup. Returns false when storage refuses
 * the write, so the caller can stop before overwriting anything. History is dropped first if it is too large.
 */
export function saveBackup(owner: string, snapshot: DeviceSnapshot): boolean {
  const text = serializePlainSnapshot(snapshot);
  try {
    localStorage.setItem(`${BACKUP_PREFIX}${owner}`, JSON.stringify({ savedAt: Math.floor(Date.now() / 1000), text }));
    return true;
  } catch {
    return false;
  }
}

/** The saved backup for this account, or null when there is none or it cannot be read. */
export function readBackup(owner: string): DeviceBackup | null {
  const raw = readJson(`${BACKUP_PREFIX}${owner}`);
  if (!isRecord(raw) || typeof raw.savedAt !== 'number' || typeof raw.text !== 'string') return null;
  const snapshot = parseSnapshot(raw.text);
  return snapshot ? { savedAt: raw.savedAt, snapshot } : null;
}

/** True only during the short window between writing a copied state and the reload that follows it. */
export function isDeviceSyncApplying(): boolean {
  try {
    return sessionStorage.getItem(APPLYING_KEY) !== null;
  } catch {
    return false;
  }
}
