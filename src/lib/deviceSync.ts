import { bytesToHex } from '@noble/hashes/utils.js';
import { accountStorageKey } from '@/lib/utils';

/**
 * Encrypted, replaceable snapshot of one browser's settings and playback (NIP-78 application data).
 * Each browser has its own snapshot, identified by a random device ID kept in its local storage. Two browsers
 * on one account (for example, a preview tab and the production site) therefore never overwrite each other.
 */
export const DEVICE_SYNC_KIND = 30078;
export const DEVICE_SYNC_PREFIX = 'ostrify-device-sync-v2:';
export const DEVICE_SYNC_ALT = 'Encrypted Ostrify device sync snapshot';
const DEVICE_ID_KEY = 'ostrify-device-sync-device-id';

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
    // Without storage the device gets a new snapshot each visit. The next visit is still correct.
  }
  return id;
}

/**
 * What this browser's sync last did. Stored per account so Settings can show where publishing stopped.
 * Nothing here is sent to relays.
 */
export type SyncStep =
  | { kind: 'no-encryption'; at: number }
  | { kind: 'waiting-for-state'; at: number; detail?: string }
  | { kind: 'scheduled'; at: number }
  | { kind: 'publishing'; at: number }
  | { kind: 'published'; at: number; accepted: number; total: number }
  | { kind: 'failed'; at: number; reason: string };

const SYNC_STATUS_PREFIX = 'ostrify-device-sync-status:';
const SYNC_STATUS_EVENT = 'ostrify-device-sync-status';

export function readSyncStatus(owner: string): SyncStep | null {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(`${SYNC_STATUS_PREFIX}${owner}`) ?? 'null');
    return isRecord(parsed) && typeof parsed.kind === 'string' && typeof parsed.at === 'number' ? (parsed as unknown as SyncStep) : null;
  } catch {
    return null;
  }
}

export function writeSyncStatus(owner: string, status: SyncStep): void {
  try {
    localStorage.setItem(`${SYNC_STATUS_PREFIX}${owner}`, JSON.stringify(status));
  } catch {
    // Storage is unavailable. The status is then only visible in this session.
  }
  window.dispatchEvent(new CustomEvent(SYNC_STATUS_EVENT, { detail: owner }));
}

const HEARTBEAT_PREFIX = 'ostrify-device-sync-heartbeat:';

/** Written on every sync check. If it stops moving, the sync loop is not running in this browser. */
export function writeHeartbeat(owner: string): void {
  try {
    localStorage.setItem(`${HEARTBEAT_PREFIX}${owner}`, String(Date.now()));
  } catch {
    // Storage is unavailable, so the heartbeat cannot be shown.
  }
}

export function readHeartbeat(owner: string): number | null {
  const value = Number(localStorage.getItem(`${HEARTBEAT_PREFIX}${owner}`));
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Subscribe to status changes for any account. Returns an unsubscribe function. */
export function subscribeSyncStatus(listener: (owner: string) => void): () => void {
  const handler = (event: Event) => listener(String((event as CustomEvent<string>).detail));
  window.addEventListener(SYNC_STATUS_EVENT, handler);
  return () => window.removeEventListener(SYNC_STATUS_EVENT, handler);
}

/** The `d` tag for this browser's snapshot. */
export function deviceSnapshotId(deviceId: string): string {
  return `${DEVICE_SYNC_PREFIX}${deviceId}`;
}
/** Confirmation sent by a device that scanned a pairing code. Stored by relays, so the desktop can find it after the fact. */
export const DEVICE_LINK_KIND = 1697;
export const DEVICE_LINK_ALT = 'Ostrify device link confirmation';

/** Longest plaintext snapshot (in characters) that is published. Larger snapshots drop history first. */
export const MAX_SNAPSHOT_CHARS = 60_000;
/**
 * Progress is compared in buckets of this many seconds, so ordinary playback does not publish a new
 * snapshot every few seconds. Each publish is a signature, which some signers ask the user to approve.
 */
export const PROGRESS_BUCKET_SECONDS = 300;

const APP_CONFIG_KEY = 'nostr:app-config';
const VOLUME_KEY = 'ostrify-player-volume';
const LOUDNESS_KEY = 'ostrify-loudness-normalization';
const FADES_KEY = 'ostrify-track-fades';
const SMART_KEY = 'ostrify-player-smart-shuffle';
const SPEED_KEY = 'ostrify-audiobook-speed';
const VISUALISER_KEY = 'ostrify:visualiser-mode';
const PLAYER_STATE_PREFIX = 'ostrify-player-state:';
const HISTORY_PREFIX = 'ostrify-player-history:';
const APPLIED_PREFIX = 'ostrify-device-sync-applied:';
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

/**
 * A plain account of what this browser's storage holds for the account, for the Settings status line.
 * It names each key checked, so a mismatch between the saved data and what sync reads is visible.
 */
export function describeLocalState(owner: string): string {
  const snapshot = readLocalSnapshot(owner);
  const queue = Array.isArray(snapshot.player?.queue) ? snapshot.player.queue.length : 0;
  const history = snapshot.history?.length ?? 0;
  const settings = Object.keys(snapshot.prefs).length + Object.keys(snapshot.app).length;
  const playerSaved = localStorage.getItem(`${PLAYER_STATE_PREFIX}${owner}`) !== null;
  const configSaved = localStorage.getItem(accountStorageKey(localStorage, APP_CONFIG_KEY, owner)) !== null;
  return `Found ${queue} queued, ${history} in history, ${settings} settings. Player state ${playerSaved ? 'saved' : 'not saved'}; app config ${configSaved ? 'saved' : 'not saved'}.`;
}

/** Collect this account's synced settings and playback from browser storage. */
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

/** Compare snapshots without treating every second of playback as a change. */
export function snapshotFingerprint(snapshot: DeviceSnapshot): string {
  const player = snapshot.player;
  const progress = typeof player?.progress === 'number' ? Math.floor(player.progress / PROGRESS_BUCKET_SECONDS) : null;
  return JSON.stringify({ ...snapshot, player: player ? { ...player, progress } : null });
}

/** Write a snapshot into this device's storage. The caller reloads so the player and settings pick it up. */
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

/** The newest snapshot timestamp this device has already applied or published for an account. */
export function readAppliedRevision(owner: string): number {
  const value = Number(localStorage.getItem(`${APPLIED_PREFIX}${owner}`));
  return Number.isFinite(value) ? value : 0;
}

/** Returns false when the revision could not be saved. Callers must not reload in that case, or the same snapshot would apply forever. */
export function writeAppliedRevision(owner: string, createdAt: number): boolean {
  try {
    localStorage.setItem(`${APPLIED_PREFIX}${owner}`, String(createdAt));
    return true;
  } catch {
    return false;
  }
}

/**
 * Set while a snapshot is being applied. The page is about to reload, and the unloading player must not
 * overwrite the snapshot with its old queue. The value is the snapshot revision, so a reload that cannot
 * persist the applied revision does not reapply the same snapshot forever.
 */
export function readApplyingRevision(): number | null {
  try {
    const value = sessionStorage.getItem(APPLYING_KEY);
    return value === null ? null : Number(value);
  } catch {
    return null;
  }
}

export function setApplyingRevision(revision: number | null): void {
  try {
    if (revision === null) sessionStorage.removeItem(APPLYING_KEY);
    else sessionStorage.setItem(APPLYING_KEY, String(revision));
  } catch {
    // Storage is unavailable, so the guard cannot be kept. The reload still applies the snapshot.
  }
}

/**
 * Nothing sets this flag any more: a snapshot is no longer applied automatically, so there is no reload that
 * could overwrite it. A stale value from an earlier version is cleared on startup (see clearStaleApplyingFlag),
 * so it cannot block publishing or the player's own saves.
 */
export function isDeviceSyncApplying(): boolean {
  return false;
}

/** Remove a leftover applying flag from an earlier version of this feature, which would otherwise block syncing. */
export function clearStaleApplyingFlag(): void {
  setApplyingRevision(null);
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
