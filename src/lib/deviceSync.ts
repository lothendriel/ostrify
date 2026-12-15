import { bytesToHex } from '@noble/hashes/utils.js';
import { accountStorageKey } from '@/lib/utils';

/**
 * Encrypted, replaceable snapshot of one browser's settings and playback (NIP-78 application data).
 * Each browser has its own snapshot, identified by a random device ID kept in its local storage. Two browsers
 * on one account (for example, a preview tab and the production site) never overwrite each other.
 */
export const DEVICE_SYNC_KIND = 30078;
export const DEVICE_SYNC_PREFIX = 'ostrify-device-sync-v2:';
export const DEVICE_SYNC_ALT = 'Encrypted Ostrify device sync snapshot';
const DEVICE_ID_KEY = 'ostrify-device-sync-device-id';

/** Confirmation sent by a device that scanned a pairing code. Stored by relays, so the desktop can find it after the fact. */
export const DEVICE_LINK_KIND = 1697;
export const DEVICE_LINK_ALT = 'Ostrify device link confirmation';

/** Longest plaintext snapshot (in characters) that is sent. Larger snapshots drop history first. */
export const MAX_SNAPSHOT_CHARS = 60_000;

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
  app: { theme?: string; colorTheme?: string; overrideSeasonalTheme?: boolean };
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

/** The `d` tag for a browser's snapshot. */
export function deviceSnapshotId(deviceId: string): string {
  return `${DEVICE_SYNC_PREFIX}${deviceId}`;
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

/** Collect this account's synced settings and playback from this browser's storage. */
export function readLocalSnapshot(owner: string): DeviceSnapshot {
  const config = readJson(accountStorageKey(localStorage, APP_CONFIG_KEY, owner));
  const app: DeviceSnapshot['app'] = {};
  if (isRecord(config)) {
    if (typeof config.theme === 'string') app.theme = config.theme;
    if (typeof config.colorTheme === 'string') app.colorTheme = config.colorTheme;
    if (typeof config.overrideSeasonalTheme === 'boolean') app.overrideSeasonalTheme = config.overrideSeasonalTheme;
  }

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
    player: isRecord(player) ? player : null,
    history: Array.isArray(history) ? history : null,
  };
}

/** Write a snapshot into this browser's storage. The page must reload for the player and settings to pick it up. */
export function writeLocalSnapshot(owner: string, snapshot: DeviceSnapshot): void {
  const configKey = accountStorageKey(localStorage, APP_CONFIG_KEY, owner);
  const current = readJson(configKey);
  localStorage.setItem(configKey, JSON.stringify({ ...(isRecord(current) ? current : {}), ...snapshot.app }));

  const { prefs } = snapshot;
  if (prefs.volume !== undefined) localStorage.setItem(accountStorageKey(localStorage, VOLUME_KEY, owner), JSON.stringify(prefs.volume));
  if (prefs.loudnessNormalization !== undefined) localStorage.setItem(accountStorageKey(localStorage, LOUDNESS_KEY, owner), String(prefs.loudnessNormalization));
  if (prefs.trackFades !== undefined) localStorage.setItem(accountStorageKey(localStorage, FADES_KEY, owner), String(prefs.trackFades));
  if (prefs.smartShuffle !== undefined) localStorage.setItem(accountStorageKey(localStorage, SMART_KEY, owner), String(prefs.smartShuffle));
  if (prefs.audiobookSpeed !== undefined) localStorage.setItem(SPEED_KEY, String(prefs.audiobookSpeed));
  if (prefs.visualiser !== undefined) localStorage.setItem(VISUALISER_KEY, prefs.visualiser);

  const playerKey = `${PLAYER_STATE_PREFIX}${owner}`;
  if (snapshot.player) localStorage.setItem(playerKey, JSON.stringify(snapshot.player));
  else localStorage.removeItem(playerKey);

  const historyKey = `${HISTORY_PREFIX}${owner}`;
  if (snapshot.history) localStorage.setItem(historyKey, JSON.stringify(snapshot.history));
  else localStorage.removeItem(historyKey);
}

/** Validate decrypted snapshot content before anything is written to storage. */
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

  const app: DeviceSnapshot['app'] = {};
  if (typeof parsed.app.theme === 'string') app.theme = parsed.app.theme;
  if (typeof parsed.app.colorTheme === 'string') app.colorTheme = parsed.app.colorTheme;
  if (typeof parsed.app.overrideSeasonalTheme === 'boolean') app.overrideSeasonalTheme = parsed.app.overrideSeasonalTheme;

  const raw = parsed.prefs;
  const prefs: DeviceSnapshot['prefs'] = {};
  if (typeof raw.volume === 'number' && Number.isFinite(raw.volume)) prefs.volume = Math.min(1, Math.max(0, raw.volume));
  if (typeof raw.loudnessNormalization === 'boolean') prefs.loudnessNormalization = raw.loudnessNormalization;
  if (typeof raw.trackFades === 'boolean') prefs.trackFades = raw.trackFades;
  if (typeof raw.smartShuffle === 'boolean') prefs.smartShuffle = raw.smartShuffle;
  if (typeof raw.audiobookSpeed === 'number' && raw.audiobookSpeed >= 0.75 && raw.audiobookSpeed <= 2) prefs.audiobookSpeed = raw.audiobookSpeed;
  if (typeof raw.visualiser === 'string' && raw.visualiser.length <= 40) prefs.visualiser = raw.visualiser;

  return { v: 1, app, prefs, player: parsed.player, history: parsed.history };
}

/** Serialize for encryption. Drops listening history first when too large. Returns null if still too large. */
export function serializeSnapshot(snapshot: DeviceSnapshot): string | null {
  let text = JSON.stringify(snapshot);
  if (text.length > MAX_SNAPSHOT_CHARS) text = JSON.stringify({ ...snapshot, history: null });
  return text.length > MAX_SNAPSHOT_CHARS ? null : text;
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

/** True only during the short window between writing a copied state and the reload that follows it. */
export function isDeviceSyncApplying(): boolean {
  try {
    return sessionStorage.getItem(APPLYING_KEY) !== null;
  } catch {
    return false;
  }
}


/** A random, one-time code for one pairing QR. It is shown only on the desktop and never sent to a server. */
export function createLinkNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

/**
 * Pairing link carried by the QR code. It holds the account's public key, the one-time code, and relay hints.
 * It never holds a key or any secret; the phone must sign in with its own signer to confirm.
 */
export function buildLinkUrl(origin: string, pubkey: string, nonce: string, relays: string[]): string {
  const params = new URLSearchParams();
  params.set('p', pubkey);
  params.set('n', nonce);
  for (const relay of relays) params.append('r', relay);
  return `${origin}/pair#${params.toString()}`;
}

export function parseLinkHash(hash: string): { pubkey: string; nonce: string; relays: string[] } | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const pubkey = params.get('p') ?? '';
  const nonce = params.get('n') ?? '';
  if (!/^[0-9a-f]{64}$/.test(pubkey) || !/^[0-9a-f]{32}$/.test(nonce)) return null;
  const relays = params.getAll('r').filter(relay => /^wss:\/\/[^\s]+$/.test(relay)).slice(0, 8);
  return { pubkey, nonce, relays };
}
