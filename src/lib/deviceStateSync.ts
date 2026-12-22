import { RelayAuthSettingsSchema, SyncedAppSettingsSchema } from "@/lib/appConfigSchemas";

/** Continuous device state sync: app settings, relay auth, player preferences and history. */

export const DEVICE_STATE_VERSION = 1;
export const DEVICE_STATE_MAX_FIELDS = 64;
export const DEVICE_HISTORY_MAX_ITEMS = 50;
const FIELD_KEY_MAX = 80;
const FIELD_ORIGIN_RE = /^[A-Za-z0-9_-]{8,64}$/;

export const APP_SYNC_FIELDS = [
  "theme",
  "colorTheme",
  "overrideSeasonalTheme",
  "likeReactionBackfill",
  "appRelayMetadata",
  "userRelayMetadata",
  "includeUserRelays",
  "excludedUserRelays",
  "useAppBlossomServers",
  "primaryBlossomServer",
  "blossomServerMetadata",
] as const;

export const AUTH_SYNC_FIELDS = ["defaultMode", "proactive", "overrides"] as const;

export const PREF_SYNC_FIELDS = [
  "volume",
  "loudnessNormalization",
  "trackFades",
  "smartShuffle",
  "audiobookSpeed",
  "visualiser",
] as const;

export const ALL_SYNC_FIELD_KEYS: string[] = [
  ...APP_SYNC_FIELDS.map(appStateKey),
  ...AUTH_SYNC_FIELDS.map(authStateKey),
  ...PREF_SYNC_FIELDS.map(prefStateKey),
];

export type AppSyncField = (typeof APP_SYNC_FIELDS)[number];
export type AuthSyncField = (typeof AUTH_SYNC_FIELDS)[number];
export type PrefSyncField = (typeof PREF_SYNC_FIELDS)[number];

export interface StateFieldVersion {
  rev: number;
  origin: string;
}

export type StateVersions = Record<string, StateFieldVersion>;

export interface DeviceStateField {
  key: string;
  value: unknown;
  rev: number;
  origin: string;
}

export interface DeviceStateSnapshot {
  v: 1;
  fields: DeviceStateField[];
  history?: unknown[];
}

const APP_NULLABLE_FIELDS = new Set<AppSyncField>([
  "colorTheme",
  "overrideSeasonalTheme",
  "likeReactionBackfill",
  "primaryBlossomServer",
  "blossomServerMetadata",
]);

const APP_FIELD_SET = new Set<string>(APP_SYNC_FIELDS);
const AUTH_FIELD_SET = new Set<string>(AUTH_SYNC_FIELDS);
const PREF_FIELD_SET = new Set<string>(PREF_SYNC_FIELDS);

export function appStateKey(field: AppSyncField): string {
  return `app.${field}`;
}

export function authStateKey(field: AuthSyncField): string {
  return `auth.${field}`;
}

export function prefStateKey(field: PrefSyncField): string {
  return `prefs.${field}`;
}

export function appFieldFromKey(key: string): AppSyncField | undefined {
  if (!key.startsWith("app.")) return undefined;
  const field = key.slice(4);
  return APP_FIELD_SET.has(field) ? field as AppSyncField : undefined;
}

export function authFieldFromKey(key: string): AuthSyncField | undefined {
  if (!key.startsWith("auth.")) return undefined;
  const field = key.slice(5);
  return AUTH_FIELD_SET.has(field) ? field as AuthSyncField : undefined;
}

export function prefFieldFromKey(key: string): PrefSyncField | undefined {
  if (!key.startsWith("prefs.")) return undefined;
  const field = key.slice(6);
  return PREF_FIELD_SET.has(field) ? field as PrefSyncField : undefined;
}

export function isKnownStateField(key: string): boolean {
  return appFieldFromKey(key) !== undefined || authFieldFromKey(key) !== undefined || prefFieldFromKey(key) !== undefined;
}

export function isNullableAppField(field: AppSyncField): boolean {
  return APP_NULLABLE_FIELDS.has(field);
}

/** Validate one field value against the same rules used by saved app settings and snapshots. */
export function isValidStateFieldValue(key: string, value: unknown): boolean {
  const appField = appFieldFromKey(key);
  if (appField) {
    if (value === null) return isNullableAppField(appField);
    const schema = SyncedAppSettingsSchema.shape[appField];
    return schema.safeParse(value).success;
  }
  const authField = authFieldFromKey(key);
  if (authField) {
    return RelayAuthSettingsSchema.shape[authField].safeParse(value).success;
  }
  const prefField = prefFieldFromKey(key);
  if (prefField === "volume") return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
  if (prefField === "loudnessNormalization" || prefField === "trackFades" || prefField === "smartShuffle") {
    return typeof value === "boolean";
  }
  if (prefField === "audiobookSpeed") return typeof value === "number" && Number.isFinite(value) && value >= 0.75 && value <= 2;
  if (prefField === "visualiser") return typeof value === "string" && value.length > 0 && value.length <= 40;
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isVersion(value: unknown): value is StateFieldVersion {
  if (!isRecord(value)) return false;
  return typeof value.rev === "number" && Number.isInteger(value.rev) && value.rev >= 0
    && typeof value.origin === "string" && FIELD_ORIGIN_RE.test(value.origin);
}

export function isNewerStateVersion(incoming: StateFieldVersion, current: StateFieldVersion): boolean {
  if (incoming.rev !== current.rev) return incoming.rev > current.rev;
  return incoming.origin > current.origin;
}

/** Stable JSON for comparing synced values without caring about object key order. */
export function stableStateValue(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "undefined";
  if (Array.isArray(value)) return `[${value.map(stableStateValue).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableStateValue(record[key])}`).join(",")}}`;
}

export function stateValuesEqual(a: unknown, b: unknown): boolean {
  return stableStateValue(a) === stableStateValue(b);
}

/** Stable signature of a history list, ignoring order differences so an echo cannot loop. */
export function historySetSignature(entries: readonly unknown[]): string {
  const keys = entries.map(entry => {
    if (!isRecord(entry)) return "";
    const id = typeof entry.id === "string" ? entry.id : "";
    const url = typeof entry.url === "string" ? entry.url : "";
    return `${id}\u0000${url}`;
  }).filter(Boolean).sort();
  return [...new Set(keys)].join("\u0001");
}

export function buildDeviceStateSnapshot(
  values: Record<string, unknown>,
  versions: StateVersions,
  deviceId: string,
  history: unknown[],
): DeviceStateSnapshot {
  const fields: DeviceStateField[] = [];
  for (const [key, value] of Object.entries(values)) {
    const version = versions[key] ?? { rev: 0, origin: deviceId };
    fields.push({ key, value, rev: version.rev, origin: version.origin });
  }
  return {
    v: DEVICE_STATE_VERSION,
    fields,
    history: history.slice(0, DEVICE_HISTORY_MAX_ITEMS),
  };
}

export function encodeDeviceStateSnapshot(snapshot: DeviceStateSnapshot): string {
  return JSON.stringify(snapshot);
}

export function parseDeviceStateSnapshot(text: string): DeviceStateSnapshot | undefined {
  if (typeof text !== "string" || text.length === 0) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || parsed.v !== DEVICE_STATE_VERSION) return undefined;
  if (!Array.isArray(parsed.fields) || parsed.fields.length > DEVICE_STATE_MAX_FIELDS) return undefined;
  const fields: DeviceStateField[] = [];
  for (const entry of parsed.fields) {
    if (!isRecord(entry)) return undefined;
    if (typeof entry.key !== "string" || entry.key.length === 0 || entry.key.length > FIELD_KEY_MAX) return undefined;
    if (typeof entry.rev !== "number" || !Number.isInteger(entry.rev) || entry.rev < 0 || entry.rev > Number.MAX_SAFE_INTEGER) return undefined;
    if (typeof entry.origin !== "string" || !FIELD_ORIGIN_RE.test(entry.origin)) return undefined;
    if (!("value" in entry)) return undefined;
    fields.push({ key: entry.key, value: entry.value, rev: entry.rev, origin: entry.origin });
  }
  let history: unknown[] | undefined;
  if (parsed.history !== undefined) {
    if (!Array.isArray(parsed.history) || parsed.history.length > DEVICE_HISTORY_MAX_ITEMS) return undefined;
    if (!parsed.history.every(entry => isRecord(entry))) return undefined;
    history = parsed.history;
  }
  return { v: 1, fields, ...(history ? { history } : {}) };
}

const VERSION_STORAGE_PREFIX = "ostrify-device-state-versions:";

export function versionStorageKey(owner: string): string {
  return `${VERSION_STORAGE_PREFIX}${owner}`;
}

export function loadStateVersions(owner: string | undefined): { clock: number; versions: StateVersions } {
  if (!owner) return { clock: 0, versions: {} };
  try {
    const raw = localStorage.getItem(versionStorageKey(owner));
    if (!raw) return { clock: 0, versions: {} };
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !isRecord(parsed.fields)) return { clock: 0, versions: {} };
    const clock = typeof parsed.clock === "number" && Number.isFinite(parsed.clock) && parsed.clock >= 0 ? Math.floor(parsed.clock) : 0;
    const versions: StateVersions = {};
    for (const [key, value] of Object.entries(parsed.fields)) {
      if (key.length > FIELD_KEY_MAX || !isVersion(value)) continue;
      versions[key] = { rev: value.rev, origin: value.origin };
    }
    return { clock, versions };
  } catch {
    return { clock: 0, versions: {} };
  }
}

export function saveStateVersions(owner: string | undefined, clock: number, versions: StateVersions): void {
  if (!owner) return;
  try {
    localStorage.setItem(versionStorageKey(owner), JSON.stringify({ clock, fields: versions }));
  } catch {
    // Storage unavailable: revisions still work for this visit.
  }
}

/**
 * After a new pairing copies this browser's state, seed every shared field with the copied values
 * at a high revision from the pairing browser so the next handshake keeps the copy and later local
 * edits on the joining browser still win over the pairing browser's older revisions.
 */
export function seedPairingStateVersions(owner: string | undefined, origin: string): void {
  if (!owner) return;
  const seedRev = Math.max(1, Date.now());
  const versions: StateVersions = {};
  for (const key of ALL_SYNC_FIELD_KEYS) versions[key] = { rev: seedRev, origin };
  saveStateVersions(owner, seedRev, versions);
}
