import type { NostrSigner } from '@nostrify/nostrify';

/**
 * Signer request log (Phase 0 of the signer-request reduction plan).
 *
 * Every signEvent / nip44.encrypt / nip44.decrypt call is appended to
 * `window.__signerLog` with its method, event kind, timestamp, and a short
 * caller label taken from the stack. Nothing sensitive (no event content or
 * message text) is recorded.
 *
 * In development builds the log runs for everyone, as before. In production it
 * is inert unless the account is in SIGNER_LOG_ALLOWED_PUBKEYS *and* has
 * switched the log on in the browser (it defaults to off).
 */

export interface SignerLogEntry {
  at: string;
  method: 'signEvent' | 'nip44.encrypt' | 'nip44.decrypt' | 'nip04.encrypt' | 'nip04.decrypt' | 'getPublicKey';
  kind?: number;
  source: string;
  caller: string;
  relay?: string;
}

declare global {
  interface Window {
    __signerLog?: SignerLogEntry[];
  }
}

export const SIGNER_LOG_ENABLED_EVENT = 'ostrify-signer-log-enabled';
const SIGNER_LOG_KEY_PREFIX = 'ostrify:signer-log:v1:';

/** Accounts that may see and use the signer log switch in production. */
export const SIGNER_LOG_ALLOWED_PUBKEYS = new Set([
  '0155373ac79b7ffb0f586c3e68396f9e82d46f7afe7016d46ed9ca46ba3e1bed',
  '266872954d8054eef7af09b06bc0b950f73da500553e192aa700532a4d94119a',
]);

export function isAllowedSignerLogUser(pubkey: string | undefined): boolean {
  return !!pubkey && SIGNER_LOG_ALLOWED_PUBKEYS.has(pubkey.toLowerCase());
}

function storageKey(pubkey: string): string {
  return `${SIGNER_LOG_KEY_PREFIX}${pubkey.toLowerCase()}`;
}

/** Whether the log should record for this account right now. */
export function isSignerLogEnabled(pubkey: string | undefined): boolean {
  try {
    if (pubkey) {
      const value = window.localStorage.getItem(storageKey(pubkey));
      if (value !== null) return value === 'on';
    }
  } catch {
    // Storage unavailable; fall through to the build default.
  }
  return import.meta.env.DEV;
}

/** Turn the log on or off for this account in this browser. */
export function setSignerLogEnabled(pubkey: string, enabled: boolean): void {
  try {
    window.localStorage.setItem(storageKey(pubkey), enabled ? 'on' : 'off');
  } catch {
    // Storage may be disabled; the switch still reflects the request in the UI.
  }
  if (enabled) window.__signerLog = [];
  window.dispatchEvent(new CustomEvent(SIGNER_LOG_ENABLED_EVENT, { detail: pubkey.toLowerCase() }));
}

/** Current log entries, oldest first. */
export function readSignerLog(): SignerLogEntry[] {
  return typeof window === 'undefined' ? [] : [...(window.__signerLog ?? [])];
}

export function clearSignerLog(): void {
  if (typeof window !== 'undefined') window.__signerLog = [];
}

const MAX_ENTRIES = 2000;

function callerLabel(): string {
  const lines = (new Error().stack ?? '').split('\n').slice(1);
  // Skip frames inside this file and the signer wrapper itself.
  const frame = lines.find((line) => !line.includes('signerDebug') && !line.includes('node_modules'))
    ?? lines[0]
    ?? '';
  const match = /\/src\/([^?)]+)/.exec(frame);
  return match ? match[1] : frame.trim();
}

function record(entry: Omit<SignerLogEntry, 'at' | 'caller'>): void {
  if (typeof window === 'undefined') return;
  const log = (window.__signerLog ??= []);
  log.push({ at: new Date().toISOString(), caller: callerLabel(), ...entry });
  if (log.length > MAX_ENTRIES) log.splice(0, log.length - MAX_ENTRIES);
  console.debug('[signer]', entry.method, entry.kind ?? '', entry.source, entry.relay ?? '');
}

/**
 * Wraps a signer so each request is logged. `source` names the signer's origin
 * (for example "useCurrentUser" or "NostrProvider"). Ordinary accounts in
 * production get their signer back untouched; allowlisted accounts keep the
 * wrapper so the switch takes effect immediately.
 */
export function instrumentSigner(signer: NostrSigner, source: string, pubkey?: string): NostrSigner {
  if (!import.meta.env.DEV && !isAllowedSignerLogUser(pubkey)) return signer;

  const active = () => isSignerLogEnabled(pubkey);

  const nip44 = signer.nip44;
  const wrappedNip44 = nip44 && {
    encrypt: (pubkey: string, plaintext: string) => {
      if (active()) record({ method: 'nip44.encrypt', source });
      return nip44.encrypt(pubkey, plaintext);
    },
    decrypt: (pubkey: string, ciphertext: string) => {
      if (active()) record({ method: 'nip44.decrypt', source });
      return nip44.decrypt(pubkey, ciphertext);
    },
  };

  const nip04 = signer.nip04;
  const wrappedNip04 = nip04 && {
    encrypt: (pubkey: string, plaintext: string) => {
      if (active()) record({ method: 'nip04.encrypt', source });
      return nip04.encrypt(pubkey, plaintext);
    },
    decrypt: (pubkey: string, ciphertext: string) => {
      if (active()) record({ method: 'nip04.decrypt', source });
      return nip04.decrypt(pubkey, ciphertext);
    },
  };

  return {
    getPublicKey: () => {
      if (active()) record({ method: 'getPublicKey', source });
      return signer.getPublicKey();
    },
    signEvent: (event) => {
      if (active()) record({ method: 'signEvent', kind: event.kind, source });
      return signer.signEvent(event);
    },
    ...(wrappedNip44 ? { nip44: wrappedNip44 } : {}),
    ...(wrappedNip04 ? { nip04: wrappedNip04 } : {}),
  } as NostrSigner;
}

/** Logs a NIP-42 AUTH signature with the relay it answers. */
export function logAuthRequest(relay: string, pubkey?: string): void {
  if (!import.meta.env.DEV && !isAllowedSignerLogUser(pubkey)) return;
  if (!isSignerLogEnabled(pubkey)) return;
  record({ method: 'signEvent', kind: 22242, source: 'NIP-42 AUTH', relay });
}
