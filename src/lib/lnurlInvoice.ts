/**
 * Requesting an invoice from a validated LNURL-pay callback.
 *
 * Shared by the player zap dialog, the developer zap dialog, and holiday
 * theme purchases, so every payment path gets the same retries, CORS fallback,
 * defensive parsing, amount check, and description-hash check.
 */
import { assertInvoiceAmount, invoiceCommitsTo, type DecodedInvoice } from '@/lib/bolt11';
import { fetchLightningService, lnurlVerifyUrl, type LightningFetchOptions } from '@/lib/lnurlPay';

/** Raised when the invoice is for the right amount but commits to a different description. */
export class InvoiceCommitmentMismatch extends Error {
  constructor() {
    super('The Lightning service returned an invoice for a different payment. No payment was made.');
    this.name = 'InvoiceCommitmentMismatch';
  }
}

/** A checked LNURL-pay invoice. */
export interface LnurlInvoice {
  /** The BOLT11 invoice exactly as the service returned it. */
  pr: string;
  /** The decoded invoice. Its amount and expiry have already been checked. */
  decoded: DecodedInvoice;
  /** A LUD-21 verify URL, when the service gave a plain HTTPS one. */
  verifyUrl?: string;
}

export interface RequestLnurlInvoiceOptions {
  /** Invoice callback URL from the LNURL-pay response. */
  callback: string;
  /** Amount the user approved, in millisatoshis. */
  amountMsat: number;
  /** Extra callback query parameters, e.g. `nostr`, `lnurl`, or `comment`. */
  params?: Record<string, string>;
  /**
   * Strings the invoice's description hash may commit to. LUD-06 uses the
   * endpoint's `metadata`; NIP-57 replaces it with the zap request JSON.
   */
  commitments: string[];
  /** Retry, cancellation, and progress options for the callback request. */
  fetchOptions?: LightningFetchOptions;
  /**
   * Accept an invoice whose description hash matches neither commitment.
   *
   * Some Lightning services set an opaque or unrelated description hash even when
   * they issue the invoice for the requested amount (Primal does this). The amount
   * check still guarantees the invoice charges exactly what the user approved.
   */
  allowOpaqueCommitment?: boolean;
}

/**
 * Ask an LNURL-pay callback for an invoice, then check it before anyone can pay it.
 *
 * Throws with a user-presentable message when the service refuses, the amount
 * differs from the one the user approved, or the invoice commits to something
 * else. Throws {@link InvoiceCommitmentMismatch} for the last case so callers
 * can retry as a plain payment.
 */
export async function requestLnurlInvoice({
  callback,
  amountMsat,
  params = {},
  commitments,
  fetchOptions,
  allowOpaqueCommitment = false,
}: RequestLnurlInvoiceOptions): Promise<LnurlInvoice> {
  const url = new URL(callback);
  url.searchParams.set('amount', String(amountMsat));
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);

  const response = await fetchLightningService(url.toString(), fetchOptions);
  // Services often answer errors (e.g. rate limits) with plain text, so parse defensively.
  const raw = await response.text();
  let body: { pr?: unknown; reason?: unknown; verify?: unknown } = {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      body = parsed as { pr?: unknown; reason?: unknown; verify?: unknown };
    }
  } catch {
    body = {};
  }
  if (!response.ok || typeof body.pr !== 'string') {
    if (response.status === 429) {
      throw new Error('The Lightning service is rate limiting requests. Wait a moment and try again.');
    }
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason) throw new Error(reason);
    if (!response.ok) throw new Error(`Lightning service returned HTTP ${response.status}.`);
    // Never echo an HTML error page or other markup back into a toast.
    throw new Error('Lightning service returned no invoice.');
  }

  const decoded = assertInvoiceAmount(body.pr, amountMsat);
  if (!allowOpaqueCommitment && !invoiceCommitsTo(decoded, commitments)) throw new InvoiceCommitmentMismatch();
  return { pr: body.pr, decoded, verifyUrl: lnurlVerifyUrl(body.verify) };
}
