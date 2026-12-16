import type { NostrSigner } from '@nostrify/nostrify';

/**
 * Dev-only signer request log (Phase 0 of the signer-request reduction plan).
 *
 * Every signEvent / nip44.encrypt / nip44.decrypt call is appended to
 * `window.__signerLog` with its method, event kind, timestamp, and a short
 * caller label taken from the stack. Outside development builds the signer is
 * returned unchanged, so nothing here ships to users.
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
 * (for example "useCurrentUser" or "NostrProvider"). Returns the signer
 * unchanged outside development.
 */
export function instrumentSigner(signer: NostrSigner, source: string): NostrSigner {
  if (!import.meta.env.DEV) return signer;

  const nip44 = signer.nip44;
  const wrappedNip44 = nip44 && {
    encrypt: (pubkey: string, plaintext: string) => {
      record({ method: 'nip44.encrypt', source });
      return nip44.encrypt(pubkey, plaintext);
    },
    decrypt: (pubkey: string, ciphertext: string) => {
      record({ method: 'nip44.decrypt', source });
      return nip44.decrypt(pubkey, ciphertext);
    },
  };

  const nip04 = signer.nip04;
  const wrappedNip04 = nip04 && {
    encrypt: (pubkey: string, plaintext: string) => {
      record({ method: 'nip04.encrypt', source });
      return nip04.encrypt(pubkey, plaintext);
    },
    decrypt: (pubkey: string, ciphertext: string) => {
      record({ method: 'nip04.decrypt', source });
      return nip04.decrypt(pubkey, ciphertext);
    },
  };

  return {
    getPublicKey: () => {
      record({ method: 'getPublicKey', source });
      return signer.getPublicKey();
    },
    signEvent: (event) => {
      record({ method: 'signEvent', kind: event.kind, source });
      return signer.signEvent(event);
    },
    ...(wrappedNip44 ? { nip44: wrappedNip44 } : {}),
    ...(wrappedNip04 ? { nip04: wrappedNip04 } : {}),
  } as NostrSigner;
}

/** Logs a NIP-42 AUTH signature with the relay it answers. */
export function logAuthRequest(relay: string): void {
  if (!import.meta.env.DEV) return;
  record({ method: 'signEvent', kind: 22242, source: 'NIP-42 AUTH', relay });
}
