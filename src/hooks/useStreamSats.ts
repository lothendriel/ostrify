import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNostrLogin } from '@nostrify/react/login';
import { useNostr } from '@nostrify/react';
import { useQueryClient } from '@tanstack/react-query';
import { verifyEvent, type Event as NostrToolsEvent } from 'nostr-tools';
import type { NPool } from '@nostrify/nostrify';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNWC } from '@/hooks/useNWCContext';
import { NWCPaymentError } from '@/hooks/useNWC';
import { usePaymentMethod, type PaymentRecipient } from '@/hooks/usePaymentMethod';
import { useAppContext } from '@/hooks/useAppContext';
import { useToast } from '@/hooks/useToast';
import type { TunestrStream } from '@/hooks/useTunestrStreams';
import {
  getBrowserWallet,
  hasUsableBrowserWallet,
  WALLET_ENABLE_TIMEOUT_MS,
  WALLET_PAYMENT_TIMEOUT_MS,
  withTimeout,
  type BrowserLightningWallet,
} from '@/lib/browserWallet';
import {
  resolveLnurlPay,
} from '@/lib/lnurlPay';
import {
  requestStreamTipInvoice,
  STREAM_INTERVAL_MS,
  STREAM_MESSAGE,
  validateStreamAmount,
} from '@/lib/streamSats';
import { verifyPaymentPreimage } from '@/lib/bolt11';
import { acquireStreamSatsLock, type StreamSatsLock } from '@/lib/streamSatsLock';

export type StreamSatsStatus = 'idle' | 'starting' | 'active' | 'paused' | 'error';

export interface StreamTipRecord {
  id: string;
  at: number;
  sats: number;
  status: 'paid' | 'failed' | 'unknown';
  note?: string;
}

export type StreamPaymentMethod =
  | { kind: 'nwc'; connectionString: string; label: string }
  | { kind: 'webln'; label: string };

export interface StreamSatsSession {
  id: string;
  amountSats: number;
  method: StreamPaymentMethod;
  startedAt: number;
  nextTipAt: number;
  paidCount: number;
  paidSats: number;
  tips: StreamTipRecord[];
}

export interface StreamSatsSummary {
  paidCount: number;
  paidSats: number;
  stoppedAt: number;
}

interface UseStreamSatsOptions {
  stream: TunestrStream | null;
  recipient?: PaymentRecipient;
  /** The player saw the stream's video end. */
  ended?: boolean;
}

const MISSED_TIP_TOLERANCE_MS = 45_000;
const HEX_KEY = /^[0-9a-f]{64}$/i;

function newSessionId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function isUncertainPaymentError(error: unknown): boolean {
  // A connected NWC wallet classifies its own failures: a wallet reply means the payment failed,
  // while a timeout, a pending payment or a lost reply leaves the outcome open.
  if (error instanceof NWCPaymentError) return error.uncertain;
  // Browser wallets report through plain errors, so fall back to their wording.
  const message = error instanceof Error ? error.message.toLowerCase() : '';
  return message.includes('timed out')
    || message.includes('did not respond')
    || message.includes('in time')
    || message.includes('confirmation')
    || message.includes('check your wallet');
}

/** Stream events that publishers replace with an ended revision: NIP-53 live events and NIP-94 live activities. */
const LIVE_EVENT_KINDS = [30311, 1053];

/** Whether a stream event explicitly says the stream has ended. Any other or missing status means it may still be live. */
function revisionSaysEnded(event: NostrToolsEvent): boolean {
  const status = event.tags.find(([name]) => name === 'status')?.[1]?.trim().toLowerCase();
  return status === 'ended';
}

/** What the relays say about a stream: `unknown` means the check could not reach them. */
type StreamEndState = 'live' | 'ended' | 'unknown';

/**
 * Check whether the stream event, or a newer revision of it on the relays, says the stream has ended.
 *
 * NIP-53 (kind 30311) and NIP-94 (kind 1053) streams are both published again with the same `d` tag
 * when they end. An event without a `d` tag has no revisions to look up, so it counts as still live.
 */
async function streamEndState(nostr: NPool, event: NostrToolsEvent, signal: AbortSignal): Promise<StreamEndState> {
  if (!LIVE_EVENT_KINDS.includes(event.kind)) return 'live';
  if (revisionSaysEnded(event)) return 'ended';
  const identifier = event.tags.find(([name]) => name === 'd')?.[1];
  if (!identifier) return 'live';
  try {
    const querySignal = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    const events = await nostr.query(
      [{ kinds: [event.kind], authors: [event.pubkey], '#d': [identifier], limit: 5 }],
      { signal: querySignal },
    );
    const latest = events
      .filter((candidate) => verifyEvent(candidate))
      .sort((a, b) => b.created_at - a.created_at)[0];
    if (!latest) return 'live';
    return revisionSaysEnded(latest) ? 'ended' : 'live';
  } catch (error) {
    if (signal.aborted) throw error;
    return 'unknown';
  }
}

export function useStreamSats({ stream, recipient, ended: streamEnded = false }: UseStreamSatsOptions) {
  const { user } = useCurrentUser();
  const { logins } = useNostrLogin();
  const { nostr } = useNostr();
  const nwc = useNWC();
  const { config } = useAppContext();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [status, setStatus] = useState<StreamSatsStatus>('idle');
  const [session, setSession] = useState<StreamSatsSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [lastSummary, setLastSummary] = useState<StreamSatsSummary | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [tabHidden, setTabHidden] = useState(() => typeof document !== 'undefined' && document.visibilityState === 'hidden');

  const statusRef = useRef<StreamSatsStatus>('idle');
  const sessionRef = useRef<StreamSatsSession | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  const inFlightRef = useRef(false);
  const paymentStartedRef = useRef(false);
  const stopRequestedRef = useRef(false);
  const stopMessageRef = useRef<string | undefined>(undefined);
  const prepAbortRef = useRef<AbortController | null>(null);
  const lockRef = useRef<StreamSatsLock | null>(null);
  const mountedRef = useRef(true);
  const lastTickRef = useRef(0);
  const isStatus = useCallback((expected: StreamSatsStatus) => statusRef.current === expected, []);

  const relays = useMemo(() => [
    ...new Set(config.relayMetadata.relays.filter((relay) => relay.read || relay.write).map((relay) => relay.url)),
  ], [config.relayMetadata.relays]);
  // Only a local nsec can sign a NIP-57 zap request every minute without prompting the user.
  const canSignSilently = logins[0]?.type === 'nsec';

  const latestRef = useRef({ stream, recipient, user, canSignSilently, relays, nwc, nostr, streamEnded });
  useEffect(() => {
    latestRef.current = { stream, recipient, user, canSignSilently, relays, nwc, nostr, streamEnded };
  });

  const applyStatus = useCallback((next: StreamSatsStatus) => {
    statusRef.current = next;
    if (mountedRef.current) setStatus(next);
  }, []);

  const releaseLock = useCallback(() => {
    lockRef.current?.release();
    lockRef.current = null;
  }, []);

  const finalizeStop = useCallback((message?: string) => {
    const current = sessionRef.current;
    releaseLock();
    if (!mountedRef.current) {
      activeSessionIdRef.current = null;
      sessionRef.current = null;
      statusRef.current = 'idle';
      stopRequestedRef.current = false;
      stopMessageRef.current = undefined;
      return;
    }
    if (current && current.paidCount > 0) {
      setLastSummary({ paidCount: current.paidCount, paidSats: current.paidSats, stoppedAt: Date.now() });
    }
    activeSessionIdRef.current = null;
    inFlightRef.current = false;
    paymentStartedRef.current = false;
    stopRequestedRef.current = false;
    stopMessageRef.current = undefined;
    prepAbortRef.current = null;
    sessionRef.current = null;
    statusRef.current = 'idle';
    setSession(null);
    setStatus('idle');
    setError(null);
    setPaying(false);
    setStopping(false);
    if (message) {
      toast({ title: 'Streaming sats stopped', description: message });
    } else if (current && current.paidCount > 0) {
      toast({
        title: 'Streaming sats stopped',
        description: `${current.paidSats.toLocaleString()} sats tipped in ${current.paidCount} ${current.paidCount === 1 ? 'payment' : 'payments'}.`,
      });
    }
  }, [releaseLock, toast]);

  const stop = useCallback((message?: string) => {
    if (statusRef.current === 'idle' && !sessionRef.current) return;
    stopRequestedRef.current = true;
    stopMessageRef.current = message;
    if (!paymentStartedRef.current) prepAbortRef.current?.abort();
    if (inFlightRef.current) {
      if (mountedRef.current) setStopping(true);
      return;
    }
    finalizeStop(message);
  }, [finalizeStop]);

  const pause = useCallback(() => {
    if (statusRef.current !== 'active') return;
    applyStatus('paused');
    if (!paymentStartedRef.current) prepAbortRef.current?.abort();
  }, [applyStatus]);

  const resume = useCallback(() => {
    if ((statusRef.current !== 'paused' && statusRef.current !== 'error') || !sessionRef.current) return;
    const next = { ...sessionRef.current, nextTipAt: Date.now() + STREAM_INTERVAL_MS };
    sessionRef.current = next;
    if (mountedRef.current) {
      setSession(next);
      setError(null);
      setNow(Date.now());
    }
    stopRequestedRef.current = false;
    stopMessageRef.current = undefined;
    setStopping(false);
    applyStatus('active');
  }, [applyStatus]);

  const recordPaid = useCallback((sessionId: string, sats: number, paidAt: number) => {
    if (activeSessionIdRef.current !== sessionId || !mountedRef.current) return;
    const current = sessionRef.current;
    if (!current) return;
    const entry: StreamTipRecord = { id: `${paidAt}-${newSessionId()}`, at: paidAt, sats, status: 'paid' };
    const next: StreamSatsSession = {
      ...current,
      paidCount: current.paidCount + 1,
      paidSats: current.paidSats + sats,
      nextTipAt: paidAt + STREAM_INTERVAL_MS,
      tips: [...current.tips.slice(-19), entry],
    };
    sessionRef.current = next;
    setSession(next);
  }, []);

  const pauseWithError = useCallback((sessionId: string, message: string, tip?: { status: 'failed' | 'unknown'; sats: number; at: number; note?: string }) => {
    if (activeSessionIdRef.current !== sessionId || !mountedRef.current) return;
    const current = sessionRef.current;
    if (!current) return;
    if (tip) {
      const entry: StreamTipRecord = {
        id: `${tip.at}-${newSessionId()}`,
        at: tip.at,
        sats: tip.sats,
        status: tip.status,
        note: tip.note,
      };
      const next = { ...current, tips: [...current.tips.slice(-19), entry] };
      sessionRef.current = next;
      setSession(next);
    }
    setError(message);
    applyStatus('error');
    toast({ title: 'Streaming sats paused', description: message, variant: 'destructive' });
  }, [applyStatus, toast]);

  const start = async (amountSats: number, method: StreamPaymentMethod) => {
    if (statusRef.current !== 'idle') return;
    const { stream: currentStream, recipient: currentRecipient, nwc: currentNwc } = latestRef.current;
    if (!currentStream || !currentStream.isLive) {
      setError('This stream is not live.');
      return;
    }
    // NIP-94 streams are treated as live until an ended revision says otherwise, so check the event itself.
    if (latestRef.current.streamEnded || (currentStream.event && revisionSaysEnded(currentStream.event))) {
      setError('This stream has ended.');
      return;
    }
    if (!currentRecipient) {
      setError('The creator has no Lightning address available.');
      return;
    }
    const initialError = validateStreamAmount(amountSats, currentRecipient.params);
    if (initialError) {
      setError(initialError);
      return;
    }
    if (method.kind === 'nwc' && !currentNwc.connections.some((connection) => connection.connectionString === method.connectionString)) {
      setError('The selected NWC wallet is no longer connected.');
      return;
    }

    const controller = new AbortController();
    prepAbortRef.current = controller;
    stopRequestedRef.current = false;
    stopMessageRef.current = undefined;
    setError(null);
    setStopping(false);
    applyStatus('starting');

    const canContinueStart = () => isStatus('starting') && !controller.signal.aborted;
    // Only a start that is still the current one may touch the status: a stop followed by a new
    // start replaces the controller, and the cancelled start must not reset the newer one.
    const isCurrentStart = () => prepAbortRef.current === controller;
    let startLock: StreamSatsLock | null = null;
    const releaseStartLock = () => {
      if (startLock && lockRef.current === startLock) releaseLock();
    };
    // Stop, or hiding the tab, can cancel a start that cannot be interrupted, such as a wallet prompt.
    // Return to the start form instead of leaving the control stuck on "starting".
    const cancelStart = () => {
      releaseStartLock();
      if (isCurrentStart() && isStatus('starting')) applyStatus('idle');
    };

    try {
      // A browser-wide lock keeps a second tab from starting another session for the same stream.
      const lock = await acquireStreamSatsLock(currentStream.id, () => {
        if (statusRef.current !== 'idle' || sessionRef.current) {
          stop('Another tab started streaming sats for this stream.');
        }
      });
      if (!lock) {
        if (isCurrentStart() && isStatus('starting')) {
          setError('Streaming sats is already running in another tab for this stream.');
          applyStatus('idle');
        }
        return;
      }
      if (!isCurrentStart() || !canContinueStart()) {
        lock.release();
        cancelStart();
        return;
      }
      startLock = lock;
      lockRef.current = lock;

      const params = await resolveLnurlPay(currentRecipient.source, controller.signal, {
        shouldContinue: canContinueStart,
      });
      const validationError = validateStreamAmount(amountSats, params);
      if (validationError) throw new Error(validationError);
      if (!canContinueStart()) {
        cancelStart();
        return;
      }

      if (method.kind === 'webln') {
        const { wallet, status: walletStatus } = getBrowserWallet();
        if (!wallet || !hasUsableBrowserWallet(walletStatus)) {
          throw new Error('A browser Lightning wallet is not available.');
        }
        await withTimeout(wallet.enable(), WALLET_ENABLE_TIMEOUT_MS, 'Your Lightning wallet did not respond.');
        if (!canContinueStart()) {
          cancelStart();
          return;
        }
      }

      const id = newSessionId();
      const startedAt = Date.now();
      const newSession: StreamSatsSession = {
        id,
        amountSats,
        method,
        startedAt,
        nextTipAt: startedAt + STREAM_INTERVAL_MS,
        paidCount: 0,
        paidSats: 0,
        tips: [],
      };
      activeSessionIdRef.current = id;
      sessionRef.current = newSession;
      if (mountedRef.current) {
        setSession(newSession);
        setLastSummary(null);
        setError(null);
        setNow(startedAt);
      }
      applyStatus('active');
    } catch (caught) {
      releaseStartLock();
      if (!mountedRef.current) return;
      if (!isCurrentStart()) return;
      if (controller.signal.aborted) {
        cancelStart();
        return;
      }
      if (!isStatus('starting')) return;
      const message = caught instanceof Error ? caught.message : 'Could not start streaming sats.';
      setError(message);
      applyStatus('idle');
    } finally {
      if (prepAbortRef.current === controller) prepAbortRef.current = null;
    }
  };

  const runTip = useCallback(async () => {
    const currentSession = sessionRef.current;
    const sessionId = activeSessionIdRef.current;
    if (!currentSession || !sessionId || statusRef.current !== 'active' || inFlightRef.current) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

    const { stream: currentStream, recipient: currentRecipient, user: currentUser, canSignSilently: silentSigner, relays: currentRelays, nwc: currentNwc, nostr: currentNostr, streamEnded: currentStreamEnded } = latestRef.current;
    if (currentStreamEnded) {
      stop('This stream has ended. Streaming sats stopped.');
      return;
    }
    if (!currentStream || !currentStream.isLive) {
      stop('This stream is no longer live. Streaming sats stopped.');
      return;
    }
    if (!currentRecipient) {
      pauseWithError(sessionId, 'The creator’s Lightning address is no longer available.');
      return;
    }

    const method = currentSession.method;
    const sats = currentSession.amountSats;
    const amountMsat = sats * 1000;
    inFlightRef.current = true;
    paymentStartedRef.current = false;
    if (mountedRef.current) setPaying(true);
    const controller = new AbortController();
    prepAbortRef.current = controller;
    const isStillActive = () => activeSessionIdRef.current === sessionId && !controller.signal.aborted && !stopRequestedRef.current;
    const shouldContinue = () => activeSessionIdRef.current === sessionId && statusRef.current === 'active' && !controller.signal.aborted && !stopRequestedRef.current;

    try {
      if (currentStream.event) {
        const endState = await streamEndState(currentNostr, currentStream.event, controller.signal);
        if (endState === 'ended') {
          if (activeSessionIdRef.current === sessionId) stop('This stream has ended. Streaming sats stopped.');
          return;
        }
        if (endState === 'unknown') {
          // Without a relay answer the stream may already be over, so pause instead of tipping.
          pauseWithError(sessionId, 'Could not confirm this stream is still live. Streaming sats paused.');
          return;
        }
        if (!isStillActive()) return;
      }

      let browserWallet: BrowserLightningWallet | undefined;
      if (method.kind === 'webln') {
        const detected = getBrowserWallet();
        if (!detected.wallet || !hasUsableBrowserWallet(detected.status)) {
          throw new Error('The browser Lightning wallet is no longer available.');
        }
        browserWallet = detected.wallet;
      } else if (!currentNwc.connections.some((connection) => connection.connectionString === method.connectionString)) {
        throw new Error('The selected NWC wallet is no longer connected.');
      }

      const invoiceResult = await requestStreamTipInvoice({
        recipient: currentRecipient,
        event: currentStream.event,
        amountMsat,
        message: STREAM_MESSAGE,
        relays: currentRelays,
        canAttachZap: silentSigner,
        user: currentUser,
        signal: controller.signal,
        shouldContinue,
      });
      if (!isStillActive()) return;

      const decoded = invoiceResult.invoice.decoded;
      if (method.kind === 'nwc') {
        const connection = currentNwc.connections.find((candidate) => candidate.connectionString === method.connectionString);
        if (!connection) throw new Error('The selected NWC wallet is no longer connected.');
        if (!isStillActive()) return;
        paymentStartedRef.current = true;
        await currentNwc.sendPayment(connection, invoiceResult.invoice.pr, amountMsat);
      } else {
        if (!browserWallet) throw new Error('The browser Lightning wallet is no longer available.');
        await withTimeout(browserWallet.enable(), WALLET_ENABLE_TIMEOUT_MS, 'Your Lightning wallet did not respond.');
        if (!isStillActive()) return;
        paymentStartedRef.current = true;
        const response = await withTimeout(
          browserWallet.sendPayment(invoiceResult.invoice.pr),
          WALLET_PAYMENT_TIMEOUT_MS,
          'Your Lightning wallet did not confirm in time.',
        );
        if (!response || !verifyPaymentPreimage(response.preimage, decoded.paymentHash)) {
          throw new Error('The wallet returned an invalid payment confirmation. Check your wallet before trying again.');
        }
      }

      recordPaid(sessionId, sats, Date.now());
      void queryClient.invalidateQueries({ queryKey: ['artist-engagement'] });
    } catch (caught) {
      if (!mountedRef.current) return;
      if (controller.signal.aborted) return;
      if (activeSessionIdRef.current !== sessionId) return;
      if (stopRequestedRef.current) return;
      const raw = caught instanceof Error ? caught.message : 'The payment could not be completed.';
      if (paymentStartedRef.current) {
        const uncertain = isUncertainPaymentError(caught);
        const message = uncertain
          ? `${raw} Check your wallet before resuming so you don’t pay twice.`
          : `${raw} Streaming paused after a failed payment.`;
        pauseWithError(sessionId, message, { status: uncertain ? 'unknown' : 'failed', sats, at: Date.now(), note: raw });
      } else {
        pauseWithError(sessionId, raw);
      }
    } finally {
      if (prepAbortRef.current === controller) prepAbortRef.current = null;
      inFlightRef.current = false;
      paymentStartedRef.current = false;
      if (mountedRef.current) setPaying(false);
      if (stopRequestedRef.current && activeSessionIdRef.current === sessionId) {
        finalizeStop(stopMessageRef.current);
      }
    }
  }, [finalizeStop, pauseWithError, queryClient, recordPaid, stop]);

  useEffect(() => {
    if (status !== 'active') return;
    lastTickRef.current = Date.now();
    const tick = () => {
      const nowMs = Date.now();
      const previousTick = lastTickRef.current;
      lastTickRef.current = nowMs;
      if (mountedRef.current) setNow(nowMs);
      if (statusRef.current !== 'active') return;
      if (document.visibilityState === 'hidden') return;
      const current = sessionRef.current;
      if (!current || inFlightRef.current) return;
      if (nowMs < current.nextTipAt) return;
      if (nowMs - previousTick > 10_000 || nowMs - current.nextTipAt > MISSED_TIP_TOLERANCE_MS) {
        // The timer was suspended (sleep, browser freeze): skip missed minutes instead of back-charging.
        const next = { ...current, nextTipAt: nowMs + STREAM_INTERVAL_MS };
        sessionRef.current = next;
        if (mountedRef.current) setSession(next);
        return;
      }
      void runTip();
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [status, runTip]);

  useEffect(() => {
    const onVisibilityChange = () => {
      const hidden = document.visibilityState === 'hidden';
      if (mountedRef.current) setTabHidden(hidden);
      if (hidden) {
        // Stop preparing an invoice while the tab is hidden. A payment already handed to the
        // wallet cannot be recalled, so it is left to finish.
        if (!paymentStartedRef.current) prepAbortRef.current?.abort();
        return;
      }
      lastTickRef.current = Date.now();
      if (statusRef.current === 'active' && sessionRef.current) {
        const next = { ...sessionRef.current, nextTipAt: Date.now() + STREAM_INTERVAL_MS };
        sessionRef.current = next;
        if (mountedRef.current) {
          setSession(next);
          setNow(Date.now());
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  const streamId = stream?.id;
  const previousStreamIdRef = useRef(streamId);
  useEffect(() => {
    if (previousStreamIdRef.current === streamId) return;
    previousStreamIdRef.current = streamId;
    if (statusRef.current !== 'idle') stop('The stream changed. Streaming sats stopped.');
  }, [streamId, stop]);

  const streamLive = stream?.isLive ?? false;
  useEffect(() => {
    if (!streamLive && statusRef.current !== 'idle') {
      stop('This stream is no longer live. Streaming sats stopped.');
    }
  }, [streamLive, stop]);

  useEffect(() => {
    if (streamEnded && statusRef.current !== 'idle') {
      stop('This stream has ended. Streaming sats stopped.');
    }
  }, [streamEnded, stop]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      lockRef.current?.release();
      lockRef.current = null;
      activeSessionIdRef.current = null;
      stopRequestedRef.current = false;
      stopMessageRef.current = undefined;
      if (!paymentStartedRef.current) prepAbortRef.current?.abort();
      prepAbortRef.current = null;
      inFlightRef.current = false;
      paymentStartedRef.current = false;
      sessionRef.current = null;
      statusRef.current = 'idle';
    };
  }, []);

  return {
    status,
    session,
    error,
    paying,
    stopping,
    lastSummary,
    now,
    tabHidden,
    start,
    pause,
    resume,
    stop,
  };
}

export function useStreamSatsRecipient(stream: TunestrStream | null): PaymentRecipient | undefined {
  const event = stream?.event;
  const validEvent = useMemo(() => {
    if (!event) return undefined;
    return verifyEvent(event) ? event : undefined;
  }, [event]);
  const method = usePaymentMethod(validEvent?.pubkey);
  const metadata = method.author.data?.metadata;
  if (!validEvent || !method.query.data || !metadata) return undefined;
  const pubkey = validEvent.pubkey.toLowerCase();
  if (!HEX_KEY.test(pubkey)) return undefined;
  return {
    pubkey,
    name: metadata.display_name || metadata.name || pubkey.slice(0, 12),
    source: method.query.data.source,
    params: method.query.data.params,
  };
}
