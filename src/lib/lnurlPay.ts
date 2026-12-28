/**
 * LNURL-pay (LUD-06 / LUD-16) resolution for zaps.
 *
 * `nostr-tools`' `nip57.getZapEndpoint` returns only the `callback` URL and
 * throws away everything else the endpoint said — including the `minSendable`
 * / `maxSendable` bounds and the `metadata` string that LUD-06 uses to bind an
 * invoice to the endpoint that issued it. Both are needed to check that the
 * invoice we get back is the one we asked for, so resolution lives here
 * instead.
 *
 * Everything in an LNURL-pay response is chosen by the payment *recipient*, so
 * none of it is trusted: it is validated for shape, the transport is pinned to
 * HTTPS, and the caller re-checks the resulting invoice against the amount the
 * user actually approved (see `assertInvoiceAmount` in `@/lib/bolt11`).
 */
import { bech32 } from '@scure/base';
import { corsProxyUrl } from '@/lib/corsProxy';
import { proxyResponseError } from '@/lib/httpErrors';

/** Lightning address local part (LUD-16): letters, digits and `._+-`. */
const LUD16_NAME = /^[a-z0-9._+-]{1,64}$/i;
/** A plain DNS hostname with at least one dot. Rejects IPs, ports, userinfo and paths. */
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

/** A validated LNURL-pay response. */
export interface LnurlPayParams {
  /** URL to request the invoice from. Always `https:`. */
  callback: string;
  /** Smallest payable amount, in millisatoshis. */
  minSendable: number;
  /** Largest payable amount, in millisatoshis. */
  maxSendable: number;
  /** LUD-06 metadata string. The invoice's description hash may commit to it. */
  metadata: string;
  /** Maximum number of characters accepted as an LNURL-pay comment. */
  commentAllowed: number;
  /** Whether the endpoint accepts a NIP-57 zap request. */
  allowsNostr: boolean;
  /** Pubkey the endpoint signs zap receipts with, when it supports zaps. */
  nostrPubkey?: string;
}

/** Shape of the JSON an LNURL-pay endpoint returns. */
interface LnurlPayResponse {
  tag?: unknown;
  callback?: unknown;
  minSendable?: unknown;
  maxSendable?: unknown;
  metadata?: unknown;
  commentAllowed?: unknown;
  allowsNostr?: unknown;
  nostrPubkey?: unknown;
  reason?: unknown;
}

/** A lightning address (`name@domain`) or a bech32 `lnurl1…` string. */
export interface LnurlSource {
  lud06?: string;
  lud16?: string;
}

/**
 * Turn a `lud06` / `lud16` pointer into the URL to fetch LNURL-pay params
 * from. Returns `null` when neither is usable.
 *
 * HTTPS is required. A `lud06` may encode any URL at all, and plaintext HTTP
 * would let anyone on the network path swap the invoice for one of their own —
 * which is the entire attack this module exists to prevent.
 */
export function lnurlToUrl({ lud06, lud16 }: LnurlSource): string | null {
  let raw: string;

  if (lud06?.trim()) {
    let decoded: { prefix: string; words: number[] };
    try {
      decoded = bech32.decode(lud06.trim().toLowerCase() as `${Lowercase<string>}1${string}`, false);
    } catch {
      throw new Error('Invalid LNURL');
    }
    if (decoded.prefix.toLowerCase() !== 'lnurl') throw new Error('Invalid LNURL');
    raw = new TextDecoder().decode(bech32.fromWords(decoded.words));
  } else if (lud16?.trim()) {
    const parts = lud16.trim().split('@');
    if (parts.length !== 2) throw new Error('Invalid Lightning address');
    const [name, domain] = parts;
    if (!LUD16_NAME.test(name) || !HOSTNAME.test(domain)) throw new Error('Invalid Lightning address');
    raw = new URL(`/.well-known/lnurlp/${encodeURIComponent(name)}`, `https://${domain}`).toString();
  } else {
    return null;
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Invalid LNURL');
  }
  if (url.protocol !== 'https:') {
    throw new Error('Lightning address must use HTTPS');
  }
  return url.toString();
}

/** A LUD-21 verify URL from a Lightning service. Only HTTPS URLs without credentials are used. */
export function lnurlVerifyUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** Total attempts for a Lightning service request (first try plus retries). */
const DEFAULT_ATTEMPTS = 3;
/** Per-attempt timeout, so one hung request can't use up the whole retry budget. */
const DEFAULT_ATTEMPT_TIMEOUT_MS = 20000;
const RETRY_BASE_MS = 500;
const RETRY_MAX_MS = 4000;

export interface LightningFetchOptions {
  /** Overall cancellation. Aborting stops both the current attempt and any retry. */
  signal?: AbortSignal;
  /** Total attempts, including the first. Defaults to 3. */
  attempts?: number;
  /** Timeout for each attempt. Defaults to 20 seconds. */
  attemptTimeoutMs?: number;
  /** Return false to stop retrying, e.g. when the user has closed the payment dialog. */
  shouldContinue?: () => boolean;
  /** Called before each retry wait, so the UI can say what is happening. */
  onRetry?: (info: { attempt: number; attempts: number; delayMs: number; reason: string }) => void;
}

/**
 * Fetch from a Lightning service. Some services omit CORS headers, so a network-level
 * failure (a TypeError from fetch) is retried once through Ostrify's proxy.
 */
async function fetchWithCorsFallback(url: string, signal: AbortSignal): Promise<Response> {
  try {
    return await fetch(url, { signal });
  } catch (error) {
    if (!(error instanceof TypeError) || signal.aborted) throw error;
    const response = await fetch(corsProxyUrl(url), { signal });
    if (response.status === 429) {
      throw proxyResponseError(response, 'The Lightning service is rate limiting requests. Wait a moment and try again.');
    }
    return response;
  }
}

/** Only failures that can clear up on their own are worth repeating. */
function isTransientNetworkError(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof DOMException && error.name === 'TimeoutError');
}

/** Backoff for the next retry. Honors a `Retry-After` in seconds, capped so the user isn't left waiting. */
function retryDelayMs(attempt: number, retryAfter: string | null): number {
  const seconds = retryAfter && /^\d+$/.test(retryAfter.trim()) ? Number(retryAfter.trim()) : NaN;
  if (Number.isFinite(seconds)) return Math.min(seconds * 1000, RETRY_MAX_MS);
  return Math.min(RETRY_BASE_MS * 2 ** (attempt - 1), RETRY_MAX_MS);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Fetch from a Lightning service, retrying transient failures with backoff.
 *
 * Retries network errors, timeouts, HTTP 429 and HTTP 5xx. Any other response is returned as-is,
 * so callers keep their own handling of errors such as an amount outside the service's limits.
 * When attempts run out, the last response (or error) is returned or thrown unchanged.
 */
export async function fetchLightningService(url: string, options: LightningFetchOptions = {}): Promise<Response> {
  const { signal, attempts = DEFAULT_ATTEMPTS, attemptTimeoutMs = DEFAULT_ATTEMPT_TIMEOUT_MS, shouldContinue, onRetry } = options;

  for (let attempt = 1; ; attempt++) {
    const attemptSignal = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(attemptTimeoutMs)]);
    let delayMs: number;
    let reason: string;
    try {
      const response = await fetchWithCorsFallback(url, attemptSignal);
      const transientStatus = response.status === 429 || response.status >= 500;
      if (!transientStatus || !canRetry(attempt, attempts, signal, shouldContinue)) return response;
      delayMs = retryDelayMs(attempt, response.headers.get('retry-after'));
      reason = response.status === 429 ? 'rate limited' : `HTTP ${response.status}`;
    } catch (error) {
      if (!isTransientNetworkError(error) || !canRetry(attempt, attempts, signal, shouldContinue)) {
        if (error instanceof DOMException && error.name === 'TimeoutError') {
          throw new Error('The Lightning service took too long to respond. Try again.', { cause: error });
        }
        throw error;
      }
      delayMs = retryDelayMs(attempt, null);
      reason = 'network error';
    }
    onRetry?.({ attempt, attempts, delayMs, reason });
    await sleep(delayMs, signal);
    // The caller may have gone away during the wait (e.g. the user closed the dialog).
    if (shouldContinue && !shouldContinue()) throw new DOMException('Retry cancelled', 'AbortError');
  }
}

function canRetry(attempt: number, attempts: number, signal: AbortSignal | undefined, shouldContinue: (() => boolean) | undefined): boolean {
  return attempt < attempts && !signal?.aborted && (shouldContinue?.() ?? true);
}

/** Coerce a JSON value to a non-negative integer, or `null` if it isn't one. */
function toCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

/**
 * Fetch and validate the LNURL-pay parameters for a payment pointer.
 *
 * Throws with a user-presentable message when the endpoint is unreachable or
 * its response doesn't conform.
 */
export async function resolveLnurlPay(source: LnurlSource, signal?: AbortSignal, options: Pick<LightningFetchOptions, 'onRetry' | 'shouldContinue'> = {}): Promise<LnurlPayParams> {
  const url = lnurlToUrl(source);
  if (!url) {
    throw new Error('No lightning address configured');
  }

  const res = await fetchLightningService(url, { ...options, signal });
  // Services often answer errors (rate limits, maintenance pages) with plain text or HTML.
  const raw = await res.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(res.ok ? 'Lightning service returned an unreadable response' : `Lightning service returned HTTP ${res.status}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Lightning service returned an unreadable response');
  }
  const body = parsed as LnurlPayResponse;

  if (!res.ok) {
    throw new Error(typeof body.reason === 'string' ? body.reason : `Lightning service returned HTTP ${res.status}`);
  }
  if (typeof body.reason === 'string' && !body.callback) {
    throw new Error(body.reason);
  }
  if (body.tag !== 'payRequest') {
    throw new Error('Lightning address does not support payments');
  }
  if (typeof body.callback !== 'string') {
    throw new Error('Lightning service returned no payment callback');
  }

  // The callback is a second, separate URL the endpoint gets to choose. Pin it
  // to HTTPS for the same reason as the LNURL itself.
  let callback: URL;
  try {
    callback = new URL(body.callback);
  } catch {
    throw new Error('Lightning service requested an invalid payment callback');
  }
  if (callback.protocol !== 'https:') {
    throw new Error('Lightning service requested an insecure payment callback');
  }

  const minSendable = toCount(body.minSendable);
  const maxSendable = toCount(body.maxSendable);
  if (minSendable === null || maxSendable === null || minSendable <= 0 || minSendable > maxSendable) {
    throw new Error('Lightning service returned invalid payment limits');
  }

  return {
    callback: callback.toString(),
    minSendable,
    maxSendable,
    metadata: typeof body.metadata === 'string' ? body.metadata : '',
    commentAllowed: toCount(body.commentAllowed) ?? 0,
    allowsNostr: body.allowsNostr === true,
    nostrPubkey: typeof body.nostrPubkey === 'string' ? body.nostrPubkey : undefined,
  };
}
