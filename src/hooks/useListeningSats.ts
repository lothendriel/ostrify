import { useCallback, useEffect, useRef, useState } from 'react';
import { useNostrLogin } from '@nostrify/react/login';
import { useQueryClient } from '@tanstack/react-query';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNWC } from '@/hooks/useNWCContext';
import { NWCPaymentError } from '@/hooks/useNWC';
import type { TrackPaymentRecipient } from '@/hooks/useTrackPaymentRecipient';
import { useAppContext } from '@/hooks/useAppContext';
import { useToast } from '@/hooks/useToast';
import type { Track } from '@/lib/music';
import {
  getBrowserWallet,
  hasUsableBrowserWallet,
  WALLET_ENABLE_TIMEOUT_MS,
  WALLET_PAYMENT_TIMEOUT_MS,
  withTimeout,
  type BrowserLightningWallet,
} from '@/lib/browserWallet';
import { resolveLnurlPay } from '@/lib/lnurlPay';
import {
  requestStreamTipInvoice,
  STREAM_INTERVAL_MS,
  validateStreamAmount,
} from '@/lib/streamSats';
import { verifyPaymentPreimage } from '@/lib/bolt11';
import { acquireStreamSatsLock, type StreamSatsLock } from '@/lib/streamSatsLock';
import type {
  StreamPaymentMethod,
  StreamSatsSession,
  StreamSatsStatus,
  StreamSatsSummary,
  StreamTipRecord,
} from '@/hooks/useStreamSats';

export type ListeningSatsPauseReason = 'user' | 'playback' | 'unsupported' | 'resolving';

export interface UseListeningSatsOptions {
  track?: Track;
  /** Whether the current item kind/source can use listening sats at all (music and podcasts). */
  supported: boolean;
  recipient?: TrackPaymentRecipient;
  recipientLoading: boolean;
  isPlaying: boolean;
  progress: number;
  duration: number;
}

export interface ListeningSatsState {
  status: StreamSatsStatus;
  session: StreamSatsSession | null;
  error: string | null;
  paying: boolean;
  stopping: boolean;
  lastSummary: StreamSatsSummary | null;
  now: number;
  pauseReason: ListeningSatsPauseReason | null;
  start: (amountSats: number, method: StreamPaymentMethod) => Promise<void>;
  pause: () => void;
  resume: () => void;
  stop: (message?: string) => void;
}

const MISSED_TIP_TOLERANCE_MS = 120_000;
const LISTENING_LOCK_KEY = 'listening-sats';

function newSessionId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function isUncertainPaymentError(error: unknown): boolean {
  if (error instanceof NWCPaymentError) return error.uncertain;
  const message = error instanceof Error ? error.message.toLowerCase() : '';
  return message.includes('timed out')
    || message.includes('did not respond')
    || message.includes('in time')
    || message.includes('confirmation')
    || message.includes('check your wallet');
}

function recipientKey(recipient: TrackPaymentRecipient | undefined): string {
  if (!recipient) return '';
  return `${recipient.pubkey}|${recipient.source.lud16 ?? ''}|${recipient.source.lud06 ?? ''}`;
}

function isRecipientReady(recipient: TrackPaymentRecipient | undefined): recipient is TrackPaymentRecipient {
  return !!recipient && !!recipient.params.callback;
}


function listeningMessage(track: Track): string {
  const title = track.title.trim().slice(0, 120) || 'this audio';
  return `Streaming sats while listening to “${title}” on Ostrify.`;
}

export function useListeningSatsInternal({
  track,
  supported,
  recipient,
  recipientLoading,
  isPlaying,
  progress,
  duration,
}: UseListeningSatsOptions): ListeningSatsState {
  const { user } = useCurrentUser();
  const { logins } = useNostrLogin();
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
  const [pauseReason, setPauseReason] = useState<ListeningSatsPauseReason | null>(null);

  const statusRef = useRef<StreamSatsStatus>('idle');
  const pauseReasonRef = useRef<ListeningSatsPauseReason | null>(null);
  const sessionRef = useRef<StreamSatsSession | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  const inFlightRef = useRef(false);
  const paymentStartedRef = useRef(false);
  const stopRequestedRef = useRef(false);
  const stopMessageRef = useRef<string | undefined>(undefined);
  const prepAbortRef = useRef<AbortController | null>(null);
  const lockRef = useRef<StreamSatsLock | null>(null);
  const mountedRef = useRef(true);
  const manualPausedRef = useRef(false);
  const lastTrackIdRef = useRef<string | undefined>(undefined);
  const lastRecipientKeyRef = useRef('');

  const relays = [
    ...new Set(config.relayMetadata.relays.filter((relay) => relay.read || relay.write).map((relay) => relay.url)),
  ];
  // Only a local nsec can sign a zap request every minute without prompting the user.
  const canSignSilently = logins[0]?.type === 'nsec';

  const latestRef = useRef({
    track,
    supported,
    recipient,
    recipientLoading,
    isPlaying,
    progress,
    duration,
    user,
    canSignSilently,
    relays,
    nwc,
  });
  useEffect(() => {
    latestRef.current = {
      track,
      supported,
      recipient,
      recipientLoading,
      isPlaying,
      progress,
      duration,
      user,
      canSignSilently,
      relays,
      nwc,
    };
  });

  const applyStatus = useCallback((next: StreamSatsStatus) => {
    statusRef.current = next;
    if (mountedRef.current) setStatus(next);
  }, []);

  const applyPauseReason = useCallback((next: ListeningSatsPauseReason | null) => {
    pauseReasonRef.current = next;
    if (mountedRef.current) setPauseReason(next);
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
      pauseReasonRef.current = null;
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
    manualPausedRef.current = false;
    lastTrackIdRef.current = undefined;
    lastRecipientKeyRef.current = '';
    sessionRef.current = null;
    applyStatus('idle');
    applyPauseReason(null);
    setSession(null);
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
  }, [applyPauseReason, applyStatus, releaseLock, toast]);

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
    manualPausedRef.current = true;
    applyPauseReason('user');
    applyStatus('paused');
    if (!paymentStartedRef.current) prepAbortRef.current?.abort();
  }, [applyPauseReason, applyStatus]);

  const resume = useCallback(() => {
    if ((statusRef.current !== 'paused' && statusRef.current !== 'error') || !sessionRef.current) return;
    manualPausedRef.current = false;
    setError(null);
    const latest = latestRef.current;
    if (!latest.track || !latest.supported || !isRecipientReady(latest.recipient)) {
      applyPauseReason(latest.recipientLoading ? 'resolving' : 'unsupported');
      applyStatus('paused');
      return;
    }
    if (!latest.isPlaying) {
      applyPauseReason('playback');
      applyStatus('paused');
      return;
    }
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
    applyPauseReason(null);
    applyStatus('active');
  }, [applyPauseReason, applyStatus]);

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
    applyPauseReason(null);
    applyStatus('error');
    toast({ title: 'Streaming sats paused', description: message, variant: 'destructive' });
  }, [applyPauseReason, applyStatus, toast]);

  const start = async (amountSats: number, method: StreamPaymentMethod) => {
    if (statusRef.current !== 'idle') return;
    const latest = latestRef.current;
    const startTrack = latest.track;
    const startRecipient = latest.recipient;
    if (!startTrack || !latest.supported || !isRecipientReady(startRecipient)) {
      setError(latest.recipientLoading ? 'Still checking this track’s Lightning address.' : 'This track does not have a Lightning address.');
      return;
    }
    const initialError = validateStreamAmount(amountSats, startRecipient.params);
    if (initialError) {
      setError(initialError);
      return;
    }
    if (method.kind === 'nwc' && !latest.nwc.connections.some((connection) => connection.connectionString === method.connectionString)) {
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
    applyPauseReason(null);

    const canContinueStart = () => statusRef.current === 'starting' && !controller.signal.aborted;
    const isCurrentStart = () => prepAbortRef.current === controller;
    let startLock: StreamSatsLock | null = null;
    const releaseStartLock = () => {
      if (startLock && lockRef.current === startLock) releaseLock();
    };
    const cancelStart = () => {
      releaseStartLock();
      if (isCurrentStart() && statusRef.current === 'starting') applyStatus('idle');
    };
    const sameStartTarget = () => {
      const current = latestRef.current;
      return current.track?.id === startTrack.id
        && recipientKey(current.recipient) === recipientKey(startRecipient);
    };

    try {
      const lock = await acquireStreamSatsLock(LISTENING_LOCK_KEY, () => {
        const currentStatus = statusRef.current as StreamSatsStatus;
        if (currentStatus !== 'starting' && currentStatus !== 'idle') {
          stop('Another tab started streaming sats.');
        }
      });
      if (!lock) {
        if (isCurrentStart() && (statusRef.current as StreamSatsStatus) === 'starting') {
          setError('Streaming sats is already running in another tab.');
          applyStatus('idle');
        }
        return;
      }
      if (!isCurrentStart() || !canContinueStart() || !sameStartTarget()) {
        lock.release();
        cancelStart();
        return;
      }
      startLock = lock;
      lockRef.current = lock;

      const params = await resolveLnurlPay(startRecipient.source, controller.signal, {
        shouldContinue: canContinueStart,
      });
      const validationError = validateStreamAmount(amountSats, params);
      if (validationError) throw new Error(validationError);
      if (!canContinueStart() || !sameStartTarget()) {
        cancelStart();
        return;
      }

      if (method.kind === 'webln') {
        const { wallet, status: walletStatus } = getBrowserWallet();
        if (!wallet || !hasUsableBrowserWallet(walletStatus)) {
          throw new Error('A browser Lightning wallet is not available.');
        }
        await withTimeout(wallet.enable(), WALLET_ENABLE_TIMEOUT_MS, 'Your Lightning wallet did not respond.');
        if (!canContinueStart() || !sameStartTarget()) {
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
      lastTrackIdRef.current = startTrack.id;
      lastRecipientKeyRef.current = recipientKey(startRecipient);
      manualPausedRef.current = false;
      if (mountedRef.current) {
        setSession(newSession);
        setLastSummary(null);
        setError(null);
        setNow(startedAt);
      }
      if (!latestRef.current.isPlaying) {
        applyPauseReason('playback');
        applyStatus('paused');
      } else {
        applyPauseReason(null);
        applyStatus('active');
      }
    } catch (caught) {
      releaseStartLock();
      if (!mountedRef.current) return;
      if (!isCurrentStart()) return;
      if (controller.signal.aborted) {
        cancelStart();
        return;
      }
      if ((statusRef.current as StreamSatsStatus) !== 'starting') return;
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

    const latest = latestRef.current;
    const tipTrack = latest.track;
    const tipRecipient = latest.recipient;
    if (!tipTrack || !latest.supported || !isRecipientReady(tipRecipient) || !latest.isPlaying) return;
    const tipTrackId = tipTrack.id;
    const tipRecipientKey = recipientKey(tipRecipient);

    const method = currentSession.method;
    const sats = currentSession.amountSats;
    const amountMsat = sats * 1000;
    inFlightRef.current = true;
    paymentStartedRef.current = false;
    if (mountedRef.current) setPaying(true);
    const controller = new AbortController();
    prepAbortRef.current = controller;
    const sameTarget = () => {
      const current = latestRef.current;
      return current.track?.id === tipTrackId
        && recipientKey(current.recipient) === tipRecipientKey
        && current.isPlaying;
    };
    const shouldContinue = () => activeSessionIdRef.current === sessionId
      && statusRef.current === 'active'
      && !controller.signal.aborted
      && !stopRequestedRef.current
      && sameTarget();

    try {
      if (method.kind === 'webln') {
        const detected = getBrowserWallet();
        if (!detected.wallet || !hasUsableBrowserWallet(detected.status)) {
          throw new Error('The browser Lightning wallet is no longer available.');
        }
      } else if (!latest.nwc.connections.some((connection) => connection.connectionString === method.connectionString)) {
        throw new Error('The selected NWC wallet is no longer connected.');
      }

      const invoiceResult = await requestStreamTipInvoice({
        recipient: tipRecipient,
        event: tipTrack.event,
        amountMsat,
        message: listeningMessage(tipTrack),
        relays: latest.relays,
        canAttachZap: latest.canSignSilently,
        user: latest.user,
        signal: controller.signal,
        shouldContinue,
      });
      if (activeSessionIdRef.current !== sessionId || controller.signal.aborted || stopRequestedRef.current) return;
      if (!sameTarget()) return;

      const decoded = invoiceResult.invoice.decoded;
      if (method.kind === 'nwc') {
        const connection = latest.nwc.connections.find((candidate) => candidate.connectionString === method.connectionString);
        if (!connection) throw new Error('The selected NWC wallet is no longer connected.');
        paymentStartedRef.current = true;
        await latest.nwc.sendPayment(connection, invoiceResult.invoice.pr, amountMsat);
      } else {
        const detected = getBrowserWallet();
        const browserWallet: BrowserLightningWallet | undefined = detected.wallet;
        if (!browserWallet) throw new Error('The browser Lightning wallet is no longer available.');
        await withTimeout(browserWallet.enable(), WALLET_ENABLE_TIMEOUT_MS, 'Your Lightning wallet did not respond.');
        if (activeSessionIdRef.current !== sessionId || controller.signal.aborted || stopRequestedRef.current) return;
        if (!sameTarget()) return;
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
      // The track, recipient, or playback state changed while the invoice was being
      // prepared. The tick already pauses the session for that, so this is not an error.
      // Only a payment that was never sent can be dropped this way.
      if (!paymentStartedRef.current && !sameTarget()) return;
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
  }, [finalizeStop, pauseWithError, queryClient, recordPaid]);

  const activeSessionId = session?.id;
  useEffect(() => {
    if (!activeSessionId) return;
    const tick = () => {
      const nowMs = Date.now();
      if (mountedRef.current) setNow(nowMs);
      const current = sessionRef.current;
      if (!current) return;
      const latest = latestRef.current;
      const activeTrack = latest.track;
      if (!activeTrack) {
        stop('Playback ended. Streaming sats stopped.');
        return;
      }
      const ended = !latest.isPlaying
        && latest.duration > 0
        && latest.progress >= Math.max(0, latest.duration - 1)
        && latest.progress > 0;
      if (ended) {
        stop('Playback ended. Streaming sats stopped.');
        return;
      }

      const ready = latest.supported && isRecipientReady(latest.recipient);
      const readyRecipientKey = ready ? recipientKey(latest.recipient) : '';
      const trackChanged = activeTrack.id !== lastTrackIdRef.current;
      const recipientChanged = !!readyRecipientKey && readyRecipientKey !== lastRecipientKeyRef.current;
      if (trackChanged) lastTrackIdRef.current = activeTrack.id;
      if (recipientChanged) {
        lastRecipientKeyRef.current = readyRecipientKey;
        const next = { ...current, nextTipAt: nowMs + STREAM_INTERVAL_MS };
        sessionRef.current = next;
        if (mountedRef.current) setSession(next);
        if (!paymentStartedRef.current) prepAbortRef.current?.abort();
      }

      if (manualPausedRef.current) {
        if (statusRef.current !== 'paused') applyStatus('paused');
        if (pauseReasonRef.current !== 'user') applyPauseReason('user');
        return;
      }
      if (statusRef.current === 'error') return;

      const desiredActive = latest.isPlaying && ready;
      if (!desiredActive) {
        const reason: ListeningSatsPauseReason = !latest.isPlaying
          ? 'playback'
          : latest.recipientLoading || (!latest.recipient && latest.supported)
            ? 'resolving'
            : 'unsupported';
        if (statusRef.current !== 'paused') applyStatus('paused');
        if (pauseReasonRef.current !== reason) applyPauseReason(reason);
        if (!paymentStartedRef.current) prepAbortRef.current?.abort();
        return;
      }

      if (statusRef.current !== 'active') {
        const baseSession = sessionRef.current;
        if (!baseSession) return;
        const next = { ...baseSession, nextTipAt: nowMs + STREAM_INTERVAL_MS };
        sessionRef.current = next;
        if (mountedRef.current) {
          setSession(next);
          setError(null);
        }
        applyPauseReason(null);
        applyStatus('active');
        return;
      }

      const activeSession = sessionRef.current;
      if (!activeSession || inFlightRef.current) return;
      if (nowMs < activeSession.nextTipAt) return;
      if (nowMs - activeSession.nextTipAt > STREAM_INTERVAL_MS + MISSED_TIP_TOLERANCE_MS) {
        const next = { ...activeSession, nextTipAt: nowMs + STREAM_INTERVAL_MS };
        sessionRef.current = next;
        if (mountedRef.current) setSession(next);
        return;
      }
      void runTip();
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [activeSessionId, applyPauseReason, applyStatus, runTip, stop]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      releaseLock();
      activeSessionIdRef.current = null;
      stopRequestedRef.current = false;
      stopMessageRef.current = undefined;
      if (!paymentStartedRef.current) prepAbortRef.current?.abort();
      prepAbortRef.current = null;
      inFlightRef.current = false;
      paymentStartedRef.current = false;
      sessionRef.current = null;
      statusRef.current = 'idle';
      pauseReasonRef.current = null;
    };
  }, [releaseLock]);

  return {
    status,
    session,
    error,
    paying,
    stopping,
    lastSummary,
    now,
    pauseReason,
    start,
    pause,
    resume,
    stop,
  };
}
