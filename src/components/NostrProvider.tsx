import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  type NostrClientMsg,
  type NostrSigner,
  type NostrEvent,
  type NostrFilter,
  type NostrRelayMsg,
  NPool,
  NRelay1,
} from '@nostrify/nostrify';
import { isVerifiedCached } from '@/lib/verifiedEvents';
import { getEventVerifier } from '@/lib/eventVerification';
import { OrderedRelayMessages } from '@/lib/orderedRelayMessages';
import { relayConfigKey } from '@/lib/relayConfigKey';
import { NostrContext } from '@nostrify/react';
import { NUser, useNostrLogin } from '@nostrify/react/login';
import { useQueryClient } from '@tanstack/react-query';
import { useAppContext } from '@/hooks/useAppContext';
import { setReadSwitchedOffRelays } from '@/lib/outboxRelays';
import { logAuthRequest } from '@/lib/signerDebug';
import {
  approveRelayAuthForSession,
  denyRelayAuthForSession,
  getRelayAuthSettings,
  hasRelayAuthSessionApproval,
  hasRelayAuthSessionDenial,
  recordRelayAuthStatus,
  requestRelayAuthPrompt,
  resolveRelayAuthMode,
  setRelayAuthOverride,
  withdrawRelayAuthPrompt,
  type RelayAuthMode,
} from '@/lib/relayAuth';

interface RelayIdentity {
  signer: NostrSigner;
  pubkey: string;
}

interface PendingAuth {
  challenge: string;
  promise: Promise<NostrEvent>;
  resolve: (event: NostrEvent) => void;
  reject: (error: Error) => void;
  started: boolean;
  settled: boolean;
  promptId?: number;
}

/**
 * Decides whether to answer a relay's NIP-42 challenge. NRelay1 calls `auth` as soon as the
 * challenge arrives; the promise is settled later if the account is set to wait for a refused
 * request (`proactive: false`) or the user has to approve the request first.
 *
 * A relay may send a new challenge while the previous one is still being handled (a reconnect,
 * or a repeated AUTH). The latest challenge replaces the earlier one, but the pending request is
 * kept, so an open prompt is answered once and its choice is not discarded.
 */
class RelayAuthGate {
  private pending: PendingAuth | null = null;
  private lastChallenge: string | null = null;
  private lastAuthEventId: string | null = null;
  private lastMode: RelayAuthMode | undefined;

  constructor(
    private readonly url: string,
    private readonly getIdentity: () => RelayIdentity | undefined,
  ) {}

  auth(challenge: string): Promise<NostrEvent> {
    this.lastChallenge = challenge;
    const existing = this.pending;
    if (existing && !existing.settled) {
      // Keep the same request and prompt; sign with the newest challenge when it is time to sign.
      existing.challenge = challenge;
      if (!existing.started) this.decide(existing, false);
      return existing.promise;
    }
    let resolveFn: (event: NostrEvent) => void = () => {};
    let rejectFn: (error: Error) => void = () => {};
    const promise = new Promise<NostrEvent>((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    const pending: PendingAuth = {
      challenge,
      promise,
      resolve: resolveFn,
      reject: rejectFn,
      started: false,
      settled: false,
    };
    this.pending = pending;
    this.decide(pending, false);
    return promise;
  }

  /** Whether an authentication request is already waiting or signing. */
  hasPending(): boolean {
    return !!this.pending && !this.pending.settled;
  }

  /** Whether the relay is waiting on the user or the signer for an authentication answer. */
  isAwaitingAuth(): boolean {
    const pending = this.pending;
    return !!pending && pending.started && !pending.settled;
  }

  /** Resolves once the current authentication request has been answered, declined, or failed. */
  waitUntilAuthSettled(): Promise<void> {
    const pending = this.pending;
    if (!pending || pending.settled) return Promise.resolve();
    return pending.promise.then(() => undefined, () => undefined);
  }

  /** Record a newer challenge for the pending request instead of starting a second auth attempt. */
  updateChallenge(challenge: string): void {
    this.lastChallenge = challenge;
    const pending = this.pending;
    if (!pending || pending.settled) return;
    pending.challenge = challenge;
    if (!pending.started) this.decide(pending, false);
  }

  /** A relay refused a subscription or event with `auth-required:`. */
  requireAuth(): void {
    if (this.pending) {
      this.decide(this.pending, true);
      return;
    }
    // The earlier challenge was already answered or declined. A new refusal means the earlier
    // outcome no longer satisfies the relay; reuse the last challenge to ask or sign again.
    if (!this.lastChallenge) return;
    let resolveFn: (event: NostrEvent) => void = () => {};
    let rejectFn: (error: Error) => void = () => {};
    const promise = new Promise<NostrEvent>((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    const pending: PendingAuth = {
      challenge: this.lastChallenge,
      promise,
      resolve: resolveFn,
      reject: rejectFn,
      started: false,
      settled: false,
    };
    this.pending = pending;
    this.decide(pending, true);
  }

  authSent(event: NostrEvent): void {
    this.lastAuthEventId = event.id;
  }

  onOk(id: string, ok: boolean, reason?: string): void {
    if (!this.lastAuthEventId || id !== this.lastAuthEventId) return;
    this.lastAuthEventId = null;
    recordRelayAuthStatus(this.url, ok
      ? { status: 'authenticated', mode: this.lastMode }
      : { status: 'failed', mode: this.lastMode, reason: reason || 'The relay rejected the authentication event.' });
  }

  private decide(pending: PendingAuth, required: boolean): void {
    if (pending.settled || pending.started) return;
    const identity = this.getIdentity();
    if (!identity) {
      this.fail(pending, 'No signer is available.', undefined, 'failed');
      return;
    }
    const settings = getRelayAuthSettings(identity.pubkey);
    const mode = resolveRelayAuthMode(settings, this.url);
    if (mode === 'never') {
      this.fail(pending, 'Authentication is turned off for this relay.', mode, 'declined');
      return;
    }
    if (hasRelayAuthSessionDenial(identity.pubkey, this.url)) {
      this.fail(pending, 'Authentication was declined for this session.', mode, 'declined');
      return;
    }
    // Without proactive authentication, wait until a relay actually refuses a request.
    if (!settings.proactive && !required) return;
    pending.started = true;
    this.lastMode = mode;
    recordRelayAuthStatus(this.url, { status: 'requested', mode });
    void this.complete(pending, identity, mode);
  }

  private async complete(pending: PendingAuth, identity: RelayIdentity, mode: RelayAuthMode): Promise<void> {
    let effectiveMode: RelayAuthMode = mode;
    try {
      if (mode === 'ask' && !hasRelayAuthSessionApproval(identity.pubkey, this.url)) {
        const prompt = requestRelayAuthPrompt(this.url, identity.pubkey);
        pending.promptId = prompt.id;
        const decision = await prompt.promise;
        pending.promptId = undefined;
        if (pending.settled || this.pending !== pending) return;
        const current = this.getIdentity();
        if (!current || current.pubkey !== identity.pubkey || current.signer !== identity.signer) {
          this.fail(pending, 'The account changed before authentication completed.', mode, 'declined');
          return;
        }
        if (decision === 'never') {
          setRelayAuthOverride(identity.pubkey, this.url, 'never');
          this.fail(pending, 'Authentication was declined for this relay.', mode, 'declined');
          return;
        }
        if (decision === 'deny') {
          denyRelayAuthForSession(identity.pubkey, this.url);
          this.fail(pending, 'Authentication was declined.', mode, 'declined');
          return;
        }
        if (decision === 'always') {
          setRelayAuthOverride(identity.pubkey, this.url, 'always');
          effectiveMode = 'always';
        } else {
          approveRelayAuthForSession(identity.pubkey, this.url);
        }
      }
      const current = this.getIdentity();
      if (!current || current.pubkey !== identity.pubkey || current.signer !== identity.signer) {
        this.fail(pending, 'The account changed before authentication completed.', effectiveMode, 'declined');
        return;
      }
      if (pending.settled || this.pending !== pending) return;
      logAuthRequest(this.url, identity.pubkey);
      const event = await identity.signer.signEvent({
        kind: 22242,
        content: '',
        tags: [
          ['relay', this.url],
          ['challenge', pending.challenge],
        ],
        created_at: Math.floor(Date.now() / 1000),
      });
      if (pending.settled || this.pending !== pending) return;
      if (event.kind !== 22242 || event.pubkey !== identity.pubkey) {
        throw new Error('The signer returned a different account or event.');
      }
      pending.settled = true;
      this.pending = null;
      pending.resolve(event);
    } catch (error) {
      if (pending.settled || this.pending !== pending) return;
      const message = error instanceof Error ? error.message : 'The signer could not sign the authentication event.';
      this.fail(pending, message, effectiveMode, 'failed');
    }
  }

  private fail(
    pending: PendingAuth,
    reason: string,
    mode: RelayAuthMode | undefined,
    kind: 'declined' | 'failed',
  ): void {
    if (pending.settled) return;
    pending.settled = true;
    if (this.pending === pending) this.pending = null;
    withdrawRelayAuthPrompt(pending.promptId);
    pending.promptId = undefined;
    recordRelayAuthStatus(this.url, { status: kind, mode, reason });
    pending.reject(new Error(reason));
  }
}

/** NRelay1 with profile-controlled NIP-42 authentication, auth status reporting, and
 * signature checks that run in a worker instead of on the main thread. */
class AuthenticatedRelay extends NRelay1 {
  private readonly gate: RelayAuthGate;
  private readonly messages: OrderedRelayMessages;

  constructor(
    url: string,
    verifyEvent: (event: NostrEvent) => Promise<boolean>,
    getIdentity: () => RelayIdentity | undefined,
  ) {
    const gate = new RelayAuthGate(url, getIdentity);
    // NRelay1 re-checks events it forwards with this option. Events reach it only after the
    // worker verified them and recorded them in the cache, so this is a cheap cache lookup.
    super(url, { verifyEvent: isVerifiedCached, auth: (challenge) => gate.auth(challenge) });
    this.gate = gate;
    this.messages = new OrderedRelayMessages(verifyEvent, (msg) => this.dispatchVerified(msg));
  }

  /** Hand a verified message to NRelay1 so its subscriptions see it in relay order. */
  private dispatchVerified(msg: NostrRelayMsg): void {
    super.receive(msg);
  }

  protected override receive(msg: NostrRelayMsg): void {
    if (msg[0] === 'EVENT' || msg[0] === 'EOSE') {
      this.messages.accept(msg);
      return;
    }
    if (msg[0] === 'AUTH' && this.gate.hasPending()) {
      // The relay re-sent a challenge while we already have a request in progress. Fold it into
      // that request; starting a second NRelay1 auth attempt would discard the user's answer.
      this.gate.updateChallenge(msg[1]);
      return;
    }
    if (msg[0] === 'CLOSED' && typeof msg[2] === 'string' && msg[2].startsWith('auth-required:')) {
      this.gate.requireAuth();
    } else if (msg[0] === 'OK' && msg[2] === false && typeof msg[3] === 'string' && msg[3].startsWith('auth-required:')) {
      this.gate.requireAuth();
    } else if (msg[0] === 'OK') {
      this.gate.onOk(msg[1], msg[2], typeof msg[3] === 'string' ? msg[3] : undefined);
    }
    super.receive(msg);
  }

  protected override send(msg: NostrClientMsg): void {
    if (msg[0] === 'AUTH') this.gate.authSent(msg[1]);
    if (msg[0] === 'CLOSE') this.messages.forget(msg[1]);
    super.send(msg);
  }

  /** Whether this relay is waiting for the user or signer to answer an authentication challenge. */
  authPending(): boolean {
    return this.gate.isAwaitingAuth();
  }

  /** Resolves when the current authentication request is answered, declined, or failed. */
  authSettled(): Promise<void> {
    return this.gate.waitUntilAuthSettled();
  }
}

/**
 * Publish an event to one relay, waiting for NIP-42 authentication when the relay needs it.
 *
 * A relay that requires authentication refuses the event with `auth-required:` until the account
 * answers its challenge. Waiting for that answer and sending the event again lets the publish
 * succeed instead of being counted as rejected. A declined or failed authentication still fails.
 *
 * `authSignal` bounds the send that follows the answer. A caller that gives a relay a short time to
 * answer otherwise can leave the person no time to approve the authentication request.
 */
// Shared publish helper for UserRelayListManager; needs the internal AuthenticatedRelay..
// eslint-disable-next-line react-refresh/only-export-components
export async function publishWithAuth(
  pool: Pick<NPool, 'relay'>,
  url: string,
  event: NostrEvent,
  signal: AbortSignal,
  authSignal: AbortSignal = signal,
): Promise<void> {
  const relay = pool.relay(url);
  try {
    await relay.event(event, { signal });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (!message.startsWith('auth-required:') && !(relay instanceof AuthenticatedRelay && relay.authPending())) {
      throw error;
    }
    if (relay instanceof AuthenticatedRelay) await relay.authSettled();
    if (authSignal.aborted) throw authSignal.reason;
    await relay.event(event, { signal: authSignal });
  }
}

/** Verify signatures off the main thread (gift-wrap outer signatures are skipped; everything else is checked once). */
function verifyRelayEvent(event: NostrEvent): Promise<boolean> {
  return getEventVerifier().verify(event);
}

interface NostrProviderProps {
  children: React.ReactNode;
}

const NostrProvider: React.FC<NostrProviderProps> = (props) => {
  const { children } = props;
  const { config } = useAppContext();
  const { logins } = useNostrLogin();

  const queryClient = useQueryClient();

  // Use refs so the pool callbacks always see the latest data without
  // recreating the pool. The refs are written from effects (never during
  // render) to satisfy React's purity rules.
  const relayMetadataRef = useRef(config.relayMetadata);
  // Per-permission switches: reads skip read-off relays, and publishing skips write-off relays.
  const readSwitchedOffRef = useRef(new Set(config.excludedUserRelays.read.map(url => url.trim().replace(/\/+$/, '').toLowerCase())));
  const writeSwitchedOffRef = useRef(new Set(config.excludedUserRelays.write.map(url => url.trim().replace(/\/+$/, '').toLowerCase())));

  // Stable ref to the current user's signer for NIP-42 AUTH.
  // The `open()` callback reads from this ref when a relay sends an AUTH
  // challenge, so it always uses the latest signer without recreating the pool.
  const signerRef = useRef<NostrSigner | undefined>(undefined);
  const signerPubkeyRef = useRef<string | undefined>(undefined);

  // Lazily create the pool once, via useState's initializer. This keeps
  // the render body pure (no ref writes) while guaranteeing a single
  // NPool instance per provider. The initializer runs exactly once at
  // mount, so reading refs inside its closures is safe.
  // eslint-disable-next-line react-hooks/refs
  const [pool] = useState<NPool>(() => new NPool({
    open(url: string) {
      // A per-relay request answers AUTH only when the account's settings allow it. It opens
      // its own socket through NRelay1, so the policy is evaluated for this relay only.
      return new AuthenticatedRelay(url, verifyRelayEvent, () => {
        const signer = signerRef.current;
        const pubkey = signerPubkeyRef.current;
        return signer && pubkey ? { signer, pubkey } : undefined;
      });
    },
    reqRouter(filters: NostrFilter[]) {
      const routes = new Map<string, NostrFilter[]>();

      // Route to all read relays
      const readRelays = relayMetadataRef.current.relays
        .filter(r => r.read && !readSwitchedOffRef.current.has(r.url.trim().replace(/\/+$/, '').toLowerCase()))
        .map(r => r.url);

      for (const url of readRelays) {
        routes.set(url, filters);
      }

      return routes;
    },
    eventRouter(_event: NostrEvent) {
      // Get write relays from metadata
      const writeRelays = relayMetadataRef.current.relays
        .filter(r => r.write && !writeSwitchedOffRef.current.has(r.url.trim().replace(/\/+$/, '').toLowerCase()))
        .map(r => r.url);

      const allRelays = new Set<string>(writeRelays);

      return [...allRelays];
    },
    // Keep ordinary feeds responsive; saved-library queries use a separate
    // scoped pool with a modestly longer relay grace period.
    eoseTimeout: 200,
  }));

  // Derive the current signer from the active login. This mirrors the
  // logic in useCurrentUser but avoids a circular dependency (useCurrentUser
  // depends on NostrContext which we are providing here).
  const currentLogin = logins[0];
  const currentSigner = useMemo(() => {
    if (!currentLogin) return undefined;
    try {
      switch (currentLogin.type) {
        case 'nsec':
          return NUser.fromNsecLogin(currentLogin).signer;
        case 'bunker':
          return NUser.fromBunkerLogin(currentLogin, pool).signer;
        case 'extension':
          return NUser.fromExtensionLogin(currentLogin).signer;
        default:
          return undefined;
      }
    } catch {
      return undefined;
    }
  }, [currentLogin, pool]);

  // Keep the ref in sync so the AUTH callback always sees the latest signer.
  // Writing refs from an effect (not during render) satisfies purity rules.
  useEffect(() => {
    signerRef.current = currentSigner;
    signerPubkeyRef.current = currentLogin?.pubkey;
  }, [currentSigner, currentLogin?.pubkey]);

  // Invalidate user-owned libraries on login changes; the selected account
  // determines the authors filter, and cached account data must not linger.
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: ['playlists'] });
    void queryClient.invalidateQueries({ queryKey: ['followed-artists'] });
    void queryClient.invalidateQueries({ queryKey: ['podcast-favorites'] });
    void queryClient.invalidateQueries({ queryKey: ['audiobook-library-remote'] });
  }, [currentLogin?.id, queryClient]);

  // Invalidate Nostr queries when the relay set actually changes. AppProvider rebuilds its config
  // objects on every render, so the relay key (not object identity) decides whether anything changed.
  const relayKeyRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    relayMetadataRef.current = config.relayMetadata;
    readSwitchedOffRef.current = new Set(config.excludedUserRelays.read.map(url => url.trim().replace(/\/+$/, '').toLowerCase()));
    writeSwitchedOffRef.current = new Set(config.excludedUserRelays.write.map(url => url.trim().replace(/\/+$/, '').toLowerCase()));
    // Outbox lookups and friend checks also honor the read switch.
    setReadSwitchedOffRelays(config.excludedUserRelays.read);
    const key = relayConfigKey(config.relayMetadata, config.excludedUserRelays);
    const changed = relayKeyRef.current !== undefined && relayKeyRef.current !== key;
    relayKeyRef.current = key;
    if (changed) void queryClient.invalidateQueries({ queryKey: ['nostr'] });
  }, [config.relayMetadata, config.excludedUserRelays, queryClient]);

  const contextValue = useMemo(() => ({ nostr: pool }), [pool]);

  return (
    <NostrContext.Provider value={contextValue}>
      {children}
    </NostrContext.Provider>
  );
};

export default NostrProvider;
