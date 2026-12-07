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
    const { words } = bech32.decode(lud06.trim().toLowerCase() as `${Lowercase<string>}1${string}`, false);
    raw = new TextDecoder().decode(bech32.fromWords(words));
  } else if (lud16?.trim()) {
    const parts = lud16.trim().split('@');
    if (parts.length !== 2) throw new Error('Invalid Lightning address');
    const [name, domain] = parts;
    if (!LUD16_NAME.test(name) || !HOSTNAME.test(domain)) throw new Error('Invalid Lightning address');
    raw = new URL(`/.well-known/lnurlp/${encodeURIComponent(name)}`, `https://${domain}`).toString();
  } else {
    return null;
  }

  const url = new URL(raw);
  if (url.protocol !== 'https:') {
    throw new Error('Lightning address must use HTTPS');
  }
  return url.toString();
}

/**
 * Fetch JSON from an LNURL endpoint. Some Lightning services omit CORS headers, so a
 * network-level failure (a TypeError from fetch) is retried once through Ostrify's proxy.
 */
async function fetchLnurlJson(url: string, signal?: AbortSignal): Promise<Response> {
  try {
    return await fetch(url, { signal });
  } catch (error) {
    if (!(error instanceof TypeError) || signal?.aborted) throw error;
    return fetch(corsProxyUrl(url), { signal });
  }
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
export async function resolveLnurlPay(source: LnurlSource, signal?: AbortSignal): Promise<LnurlPayParams> {
  const url = lnurlToUrl(source);
  if (!url) {
    throw new Error('No lightning address configured');
  }

  const res = await fetchLnurlJson(url, signal);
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
  const callback = new URL(body.callback);
  if (callback.protocol !== 'https:') {
    throw new Error('Lightning service requested an insecure payment callback');
  }

  const minSendable = toCount(body.minSendable);
  const maxSendable = toCount(body.maxSendable);
  if (minSendable === null || maxSendable === null || minSendable > maxSendable) {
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
