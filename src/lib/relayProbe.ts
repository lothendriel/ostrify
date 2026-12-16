/**
 * A small, self-contained relay connection check for the Settings relay lists.
 *
 * It opens its own socket instead of using the app pool so a check never signs a NIP-42 AUTH
 * request, never shares a subscription with app queries, and can tell the difference between
 * "could not connect" and "connected, but the relay declined this read". Results:
 *
 * - `reachable`: the relay answered with an EVENT or EOSE.
 * - `limited`: the relay connected and answered, but declined the read (for example because it
 *   requires NIP-42 authentication, sent a notice, or restricts this query).
 * - `unreachable`: no usable response: timeout, network error, or an address a page can't open.
 *
 * Publishing is never tested, because a write check would have to send a real event.
 */
import { normalizeRelayUrl } from '@/lib/outboxRelays';

export type RelayProbeStatus = 'reachable' | 'limited' | 'unreachable';

export type RelayProbeReason =
  | 'answered'
  | 'closed'
  | 'notice'
  | 'auth'
  | 'timeout'
  | 'network'
  | 'insecure'
  | 'invalid'
  | 'aborted';

export interface RelayProbeResult {
  status: RelayProbeStatus;
  reason: RelayProbeReason;
}

export const RELAY_PROBE_TIMEOUT_MS = 10_000;

/** Human-readable status used for the relay dot's label and tooltip. */
export function relayProbeLabel(result: RelayProbeResult | undefined): string {
  if (!result) return 'Checking read connection';
  if (result.status === 'reachable') return 'Read connection reachable';
  if (result.status === 'limited') {
    switch (result.reason) {
      case 'auth':
        return 'Relay requires authentication';
      case 'notice':
        return 'Relay answered with a notice';
      default:
        return 'Relay answered but declined the read check';
    }
  }
  switch (result.reason) {
    case 'timeout':
      return 'No response before the check timed out';
    case 'insecure':
      return 'Insecure ws:// address cannot connect from this page';
    case 'invalid':
      return 'Not a usable relay address';
    case 'aborted':
      return 'Check stopped';
    default:
      return 'Could not connect';
  }
}

/** Tailwind classes for the status dot. Missing results are still being checked. */
export function relayProbeDotClass(result: RelayProbeResult | undefined): string {
  if (!result) return 'animate-pulse bg-amber-400 text-amber-400';
  if (result.status === 'reachable') return 'bg-emerald-500 text-emerald-500';
  if (result.status === 'limited') return 'bg-amber-500 text-amber-500';
  return 'bg-red-500 text-red-500';
}

/** Check whether a relay answers a small read subscription. Never throws. */
export function probeRelay(
  url: string,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<RelayProbeResult> {
  const { signal, timeoutMs = RELAY_PROBE_TIMEOUT_MS } = options;
  if (signal?.aborted) return Promise.resolve({ status: 'unreachable', reason: 'aborted' });

  const normalized = normalizeRelayUrl(url);
  if (!normalized) return Promise.resolve({ status: 'unreachable', reason: 'invalid' });

  // Browsers block insecure WebSocket connections from HTTPS pages (and the app's CSP does too).
  if (typeof location !== 'undefined' && location.protocol === 'https:' && normalized.startsWith('ws://')) {
    return Promise.resolve({ status: 'unreachable', reason: 'insecure' });
  }

  return new Promise((resolve) => {
    let settled = false;
    let sawAuth = false;
    let sawNotice = false;
    let socket: WebSocket | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const subscriptionId = `ostrify-relay-check-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;

    /** The relay spoke, but did not answer the read: auth challenge or notice counts as reachable-but-limited. */
    function fallbackAfterResponse(): RelayProbeResult | undefined {
      if (sawAuth) return { status: 'limited', reason: 'auth' };
      if (sawNotice) return { status: 'limited', reason: 'notice' };
      return undefined;
    }

    function finish(result: RelayProbeResult): void {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (socket) {
        if (socket.readyState === WebSocket.OPEN) {
          try {
            socket.send(JSON.stringify(['CLOSE', subscriptionId]));
          } catch {
            // The socket is already closing.
          }
        }
        try {
          socket.close();
        } catch {
          // Already closed.
        }
      }
      resolve(result);
    }

    const onAbort = () => finish({ status: 'unreachable', reason: 'aborted' });
    signal?.addEventListener('abort', onAbort, { once: true });

    timer = setTimeout(() => {
      finish(fallbackAfterResponse() ?? { status: 'unreachable', reason: 'timeout' });
    }, timeoutMs);

    try {
      socket = new WebSocket(normalized);
    } catch {
      finish({ status: 'unreachable', reason: 'invalid' });
      return;
    }

    socket.onopen = () => {
      if (settled) return;
      try {
        socket?.send(JSON.stringify(['REQ', subscriptionId, { kinds: [0], limit: 1 }]));
      } catch {
        finish({ status: 'unreachable', reason: 'network' });
      }
    };

    socket.onmessage = (event: MessageEvent<unknown>) => {
      if (settled || typeof event.data !== 'string') return;
      let message: unknown;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!Array.isArray(message) || typeof message[0] !== 'string') return;
      const type = message[0];
      if (type === 'AUTH') {
        // A challenge proves the relay is reachable, but we don't sign anything for a health check.
        sawAuth = true;
        return;
      }
      if (type === 'NOTICE') {
        // Some relays send a welcome or status notice before answering; keep waiting for the answer.
        sawNotice = true;
        return;
      }
      if (message[1] !== subscriptionId) return;
      if (type === 'EVENT' || type === 'EOSE') {
        finish({ status: 'reachable', reason: 'answered' });
      } else if (type === 'CLOSED') {
        const detail = typeof message[2] === 'string' ? message[2] : '';
        finish(detail.startsWith('auth-required:') || sawAuth
          ? { status: 'limited', reason: 'auth' }
          : { status: 'limited', reason: 'closed' });
      }
    };

    socket.onerror = () => finish(fallbackAfterResponse() ?? { status: 'unreachable', reason: 'network' });
    socket.onclose = () => finish(fallbackAfterResponse() ?? { status: 'unreachable', reason: 'network' });
  });
}
