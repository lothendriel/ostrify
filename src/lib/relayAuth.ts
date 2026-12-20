/**
 * NIP-42 relay authentication preferences for this device, per Nostr account.
 *
 * Relays may ask a client to prove it controls a key (NIP-42 AUTH). Answering signs a kind 22242
 * event with the user's pubkey, relay address, and the relay's challenge. That proves identity to
 * the relay, so it is a choice:
 *
 * - Always authenticate: sign when the relay challenges (or when it refuses a request).
 * - Ask every time (default): ask in this app before signing, or when a relay refuses a request.
 * - Never authenticate: never sign; restricted relays simply refuse the request.
 *
 * A separate "proactive" switch answers the challenge as soon as the relay sends it. When it is
 * off (default), Ostrify waits until a request is actually refused with `auth-required:`.
 *
 * Settings, session approvals, and the auth-request prompt queue live here so the relay pool and
 * Settings UI share one source of truth. Auth status is session-only and never leaves this tab.
 */
import { useCallback, useSyncExternalStore } from 'react';
import { normalizeRelayAddress } from '@/lib/appRelays';
import { normalizeRelayUrl } from '@/lib/outboxRelays';

export type RelayAuthMode = 'always' | 'ask' | 'never';

export interface RelayAuthSettings {
  defaultMode: RelayAuthMode;
  /** Answer an AUTH challenge immediately instead of waiting for a refused request. */
  proactive: boolean;
  /** Per-relay choices keyed by normalized relay address. Absent means the default applies. */
  overrides: Record<string, RelayAuthMode>;
}

export const DEFAULT_RELAY_AUTH_SETTINGS: RelayAuthSettings = {
  defaultMode: 'ask',
  proactive: false,
  overrides: {},
};

const STORAGE_PREFIX = 'ostrify:relay-auth:v1:';
const MAX_OVERRIDES = 500;

function isAuthMode(value: unknown): value is RelayAuthMode {
  return value === 'always' || value === 'ask' || value === 'never';
}

function accountKey(pubkey: string | undefined): string {
  return (pubkey ?? '').toLowerCase();
}

function storageKey(pubkey: string | undefined): string {
  return `${STORAGE_PREFIX}${accountKey(pubkey)}`;
}

function parseSettings(raw: string | null): RelayAuthSettings {
  if (!raw) return { ...DEFAULT_RELAY_AUTH_SETTINGS, overrides: {} };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_RELAY_AUTH_SETTINGS, overrides: {} };
    }
    const record = parsed as Record<string, unknown>;
    const overrides: Record<string, RelayAuthMode> = {};
    let count = 0;
    if (record.overrides && typeof record.overrides === 'object' && !Array.isArray(record.overrides)) {
      for (const [url, mode] of Object.entries(record.overrides as Record<string, unknown>)) {
        if (count >= MAX_OVERRIDES) break;
        const validUrl = normalizeRelayUrl(url);
        if (!validUrl || !isAuthMode(mode)) continue;
        overrides[normalizeRelayAddress(validUrl)] = mode;
        count += 1;
      }
    }
    return {
      defaultMode: isAuthMode(record.defaultMode) ? record.defaultMode : DEFAULT_RELAY_AUTH_SETTINGS.defaultMode,
      proactive: record.proactive === true,
      overrides,
    };
  } catch {
    return { ...DEFAULT_RELAY_AUTH_SETTINGS, overrides: {} };
  }
}

const settingsCache = new Map<string, RelayAuthSettings>();
const settingsListeners = new Set<() => void>();

function notifySettings(): void {
  for (const listener of settingsListeners) listener();
}

/** Current auth settings for an account. Returns the same object until the settings change. */
export function getRelayAuthSettings(pubkey: string | undefined): RelayAuthSettings {
  const key = accountKey(pubkey);
  const cached = settingsCache.get(key);
  if (cached) return cached;
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(storageKey(key));
  } catch {
    // Storage unavailable; use defaults for this session.
  }
  const loaded = parseSettings(raw);
  settingsCache.set(key, loaded);
  return loaded;
}

export function subscribeRelayAuthSettings(listener: () => void): () => void {
  settingsListeners.add(listener);
  return () => {
    settingsListeners.delete(listener);
  };
}

function updateRelayAuthSettings(
  pubkey: string | undefined,
  updater: (current: RelayAuthSettings) => RelayAuthSettings,
): RelayAuthSettings {
  const key = accountKey(pubkey);
  const next = updater(getRelayAuthSettings(key));
  settingsCache.set(key, next);
  try {
    localStorage.setItem(storageKey(key), JSON.stringify(next));
  } catch {
    // The choice still applies for this visit.
  }
  notifySettings();
  return next;
}

export function setRelayAuthDefaultMode(pubkey: string | undefined, defaultMode: RelayAuthMode): void {
  updateRelayAuthSettings(pubkey, current => ({ ...current, defaultMode }));
}

export function setRelayAuthProactive(pubkey: string | undefined, proactive: boolean): void {
  updateRelayAuthSettings(pubkey, current => ({ ...current, proactive }));
}

/** Set a relay's choice, or pass 'default' to remove its override. */
export function setRelayAuthOverride(pubkey: string | undefined, url: string, mode: RelayAuthMode | 'default'): void {
  updateRelayAuthSettings(pubkey, current => {
    const key = normalizeRelayAddress(url);
    const overrides = { ...current.overrides };
    if (mode === 'default') delete overrides[key];
    else if (Object.keys(overrides).length < MAX_OVERRIDES || key in overrides) overrides[key] = mode;
    return { ...current, overrides };
  });
}

/** Replace an account's relay auth settings with a copy from another browser. */
export function replaceRelayAuthSettings(pubkey: string | undefined, settings: RelayAuthSettings): void {
  const key = accountKey(pubkey);
  const overrides: Record<string, RelayAuthMode> = {};
  let count = 0;
  for (const [url, mode] of Object.entries(settings.overrides ?? {})) {
    if (count >= MAX_OVERRIDES) break;
    const validUrl = normalizeRelayUrl(url);
    if (!validUrl || !isAuthMode(mode)) continue;
    overrides[normalizeRelayAddress(validUrl)] = mode;
    count += 1;
  }
  const next: RelayAuthSettings = {
    defaultMode: isAuthMode(settings.defaultMode) ? settings.defaultMode : DEFAULT_RELAY_AUTH_SETTINGS.defaultMode,
    proactive: settings.proactive === true,
    overrides,
  };
  settingsCache.set(key, next);
  try {
    localStorage.setItem(storageKey(key), JSON.stringify(next));
  } catch {
    // The choice still applies for this visit.
  }
  notifySettings();
}

/** The mode that applies to one relay: its own choice, or the account default. */
export function resolveRelayAuthMode(settings: RelayAuthSettings, url: string): RelayAuthMode {
  return settings.overrides[normalizeRelayAddress(url)] ?? settings.defaultMode;
}

/** Settings hook. Logged-out visitors get the defaults; changes apply once signed in. */
export function useRelayAuthSettings(pubkey: string | undefined): RelayAuthSettings {
  const key = accountKey(pubkey);
  const snapshot = useCallback(() => getRelayAuthSettings(key), [key]);
  return useSyncExternalStore(subscribeRelayAuthSettings, snapshot, snapshot);
}

/* ---------- Session approvals ---------- */

const sessionApprovals = new Set<string>();
const sessionDenials = new Set<string>();

function approvalKey(pubkey: string, url: string): string {
  return `${accountKey(pubkey)}\n${normalizeRelayAddress(url)}`;
}

export function approveRelayAuthForSession(pubkey: string, url: string): void {
  const key = approvalKey(pubkey, url);
  sessionDenials.delete(key);
  sessionApprovals.add(key);
}

/** Remember a denial for this session so the relay is not prompted again after Deny or the X. */
export function denyRelayAuthForSession(pubkey: string, url: string): void {
  const key = approvalKey(pubkey, url);
  sessionApprovals.delete(key);
  sessionDenials.add(key);
}

export function hasRelayAuthSessionApproval(pubkey: string | undefined, url: string): boolean {
  if (!pubkey) return false;
  return sessionApprovals.has(approvalKey(pubkey, url));
}

export function hasRelayAuthSessionDenial(pubkey: string | undefined, url: string): boolean {
  if (!pubkey) return false;
  return sessionDenials.has(approvalKey(pubkey, url));
}

/* ---------- Auth prompt queue ---------- */

export type RelayAuthPromptDecision = 'allow' | 'always' | 'never' | 'deny';

export interface RelayAuthPrompt {
  id: number;
  url: string;
  host: string;
  pubkey: string;
}

interface PendingPrompt extends RelayAuthPrompt {
  resolve: (decision: RelayAuthPromptDecision) => void;
}

let nextPromptId = 1;
const pendingPrompts: PendingPrompt[] = [];
let promptSnapshot: readonly RelayAuthPrompt[] = [];
const promptListeners = new Set<() => void>();

function syncPromptSnapshot(): void {
  promptSnapshot = pendingPrompts.map(({ id, url, host, pubkey }) => ({ id, url, host, pubkey }));
}

function notifyPromptListeners(): void {
  for (const listener of promptListeners) listener();
}

function relayHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Ask the user whether Ostrify may authenticate to a relay. Resolves with their choice. */
export function requestRelayAuthPrompt(url: string, pubkey: string): { id: number; promise: Promise<RelayAuthPromptDecision> } {
  const id = nextPromptId++;
  const promise = new Promise<RelayAuthPromptDecision>((resolve) => {
    pendingPrompts.push({ id, url, host: relayHost(url), pubkey: pubkey.toLowerCase(), resolve });
    syncPromptSnapshot();
    notifyPromptListeners();
  });
  return { id, promise };
}

/** Answer the prompt with the given id. Ignored if it was already closed. */
export function answerRelayAuthPrompt(id: number, decision: RelayAuthPromptDecision): void {
  const index = pendingPrompts.findIndex(prompt => prompt.id === id);
  if (index < 0) return;
  const [prompt] = pendingPrompts.splice(index, 1);
  syncPromptSnapshot();
  notifyPromptListeners();
  prompt.resolve(decision);
}

/**
 * Remove a prompt that no longer has a waiting authentication request (for example it was
 * replaced by a newer challenge). Its answer is ignored by the caller because the request is gone.
 */
export function withdrawRelayAuthPrompt(id: number | undefined): void {
  if (id === undefined) return;
  const index = pendingPrompts.findIndex(prompt => prompt.id === id);
  if (index < 0) return;
  const [prompt] = pendingPrompts.splice(index, 1);
  syncPromptSnapshot();
  notifyPromptListeners();
  prompt.resolve('deny');
}

/** Decline open prompts that belong to one account, for example when that account is signed out. */
export function cancelRelayAuthPromptsFor(pubkey: string | undefined): void {
  if (!pubkey) return;
  const key = pubkey.toLowerCase();
  const prompts = pendingPrompts.filter(prompt => prompt.pubkey.toLowerCase() === key);
  if (!prompts.length) return;
  for (const prompt of prompts) pendingPrompts.splice(pendingPrompts.indexOf(prompt), 1);
  syncPromptSnapshot();
  notifyPromptListeners();
  for (const prompt of prompts) prompt.resolve('deny');
}

export function getRelayAuthPromptSnapshot(): readonly RelayAuthPrompt[] {
  return promptSnapshot;
}

export function subscribeRelayAuthPrompts(listener: () => void): () => void {
  promptListeners.add(listener);
  return () => {
    promptListeners.delete(listener);
  };
}

/** The next auth request waiting for the user, if any. */
export function useRelayAuthPrompt(): RelayAuthPrompt | undefined {
  const prompts = useSyncExternalStore(subscribeRelayAuthPrompts, getRelayAuthPromptSnapshot, getRelayAuthPromptSnapshot);
  return prompts[0];
}

/* ---------- Session auth status ---------- */

export type RelayAuthStatusKind = 'requested' | 'authenticated' | 'declined' | 'failed';

export interface RelayAuthStatusEntry {
  status: RelayAuthStatusKind;
  at: number;
  mode?: RelayAuthMode;
  reason?: string;
}

const statusEntries = new Map<string, RelayAuthStatusEntry>();
let statusSnapshot: ReadonlyMap<string, RelayAuthStatusEntry> = new Map();
const statusListeners = new Set<() => void>();
const EMPTY_AUTH_STATUS: ReadonlyMap<string, RelayAuthStatusEntry> = new Map();

function notifyStatusListeners(): void {
  for (const listener of statusListeners) listener();
}

export function recordRelayAuthStatus(
  url: string,
  entry: Omit<RelayAuthStatusEntry, 'at'> & { at?: number },
): void {
  statusEntries.set(normalizeRelayAddress(url), { ...entry, at: entry.at ?? Date.now() });
  statusSnapshot = new Map(statusEntries);
  notifyStatusListeners();
}

export function getRelayAuthStatus(url: string): RelayAuthStatusEntry | undefined {
  return statusEntries.get(normalizeRelayAddress(url));
}

export function relayAuthStatusSnapshot(): ReadonlyMap<string, RelayAuthStatusEntry> {
  return statusSnapshot;
}

export function subscribeRelayAuthStatus(listener: () => void): () => void {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

/** Latest NIP-42 auth outcome per relay on this device during this session. */
export function useRelayAuthStatusSnapshot(): ReadonlyMap<string, RelayAuthStatusEntry> {
  return useSyncExternalStore(subscribeRelayAuthStatus, relayAuthStatusSnapshot, () => EMPTY_AUTH_STATUS);
}
