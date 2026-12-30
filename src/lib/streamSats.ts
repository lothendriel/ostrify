import { verifyEvent, type Event as NostrToolsEvent } from 'nostr-tools';
import type { NUser } from '@nostrify/react/login';
import type { PaymentRecipient } from '@/hooks/usePaymentMethod';
import type { LnurlPayParams } from '@/lib/lnurlPay';
import { lnurlToUrl, resolveLnurlPay } from '@/lib/lnurlPay';
import { requestLnurlInvoice, type LnurlInvoice } from '@/lib/lnurlInvoice';
import { isAuthorizedStreamRecipient, isStreamEvent, isVerifiedStreamEvent } from '@/lib/streamRecipients';

export const STREAM_INTERVAL_MS = 60_000;
export const STREAM_MESSAGE = 'Streaming sats on your live stream on Ostrify.';
const HEX_KEY = /^[0-9a-f]{64}$/i;

export interface StreamSatsLimits {
  minSats: number;
  maxSats: number;
}

export function streamSatsLimits(params: Pick<LnurlPayParams, 'minSendable' | 'maxSendable'>): StreamSatsLimits {
  return {
    minSats: Math.max(1, Math.ceil(params.minSendable / 1000)),
    maxSats: Math.floor(params.maxSendable / 1000),
  };
}

/** Return a user-facing error for an unusable per-minute amount, or `null` when valid. */
export function validateStreamAmount(amountSats: number, params: Pick<LnurlPayParams, 'minSendable' | 'maxSendable'>): string | null {
  if (!Number.isSafeInteger(amountSats) || amountSats <= 0) return 'Enter a positive whole number of sats.';
  if (amountSats > Math.floor(Number.MAX_SAFE_INTEGER / 1000)) return 'That amount is too large.';
  const { minSats, maxSats } = streamSatsLimits(params);
  if (minSats > maxSats) return 'This Lightning address has invalid payment limits.';
  if (amountSats < minSats || amountSats > maxSats) {
    return `This Lightning address accepts ${minSats}–${maxSats} sats per payment.`;
  }
  return null;
}

export interface StreamInvoiceRequestOptions {
  recipient: PaymentRecipient;
  /** The signed stream event the tip points at, when there is one. */
  event?: NostrToolsEvent;
  amountMsat: number;
  message?: string;
  /** Relays advertised in the NIP-57 zap request. */
  relays: string[];
  /** Only true when the logged-in account can sign a zap request without prompting the user each minute. */
  canAttachZap: boolean;
  user?: NUser;
  signal: AbortSignal;
  shouldContinue: () => boolean;
}

export interface StreamInvoiceResult {
  invoice: LnurlInvoice;
  /** True when the tip is a plain Lightning payment without a NIP-57 zap request. */
  plain: boolean;
  /** True when the invoice request included a public note (NIP-57 zap request or LUD-12 comment). */
  attachedNote: boolean;
}

/**
 * Resolve the creator's current LNURL-pay limits, create a fresh invoice for one minute's tip,
 * and attach a NIP-57 zap request when the account can sign one silently.
 *
 * Mirrors the player zap dialog's safeguards: the callback and invoice are validated by the
 * shared LNURL helpers, the amount must match exactly, and a mismatched zap commitment falls
 * back to a checked plain payment instead of paying an invoice for something else.
 */
export async function requestStreamTipInvoice({
  recipient,
  event,
  amountMsat,
  message = STREAM_MESSAGE,
  relays,
  canAttachZap,
  user,
  signal,
  shouldContinue,
}: StreamInvoiceRequestOptions): Promise<StreamInvoiceResult> {
  const params = await resolveLnurlPay(recipient.source, signal, { shouldContinue });
  const limitsError = validateStreamAmount(amountMsat / 1000, params);
  if (limitsError) throw new Error(limitsError);

  const recipientPubkey = recipient.pubkey.toLowerCase();
  let zapRequest: NostrToolsEvent | undefined;
  let lnurl: string | undefined;

  const eventMatchesRecipient = !!event
    && verifyEvent(event)
    && (event.pubkey.toLowerCase() === recipientPubkey
      || (isStreamEvent(event) && isVerifiedStreamEvent(event) && isAuthorizedStreamRecipient(recipientPubkey, event)));
  const canZap = canAttachZap
    && !!user
    && params.allowsNostr
    && !!params.nostrPubkey
    && HEX_KEY.test(params.nostrPubkey)
    && HEX_KEY.test(recipientPubkey)
    && eventMatchesRecipient;

  if (canZap && user && event) {
    try {
      const lnurlUrl = lnurlToUrl(recipient.source);
      if (lnurlUrl) {
        const { bech32 } = await import('@scure/base');
        lnurl = bech32.encode('lnurl', bech32.toWords(new TextEncoder().encode(lnurlUrl)), false);
      }
    } catch {
      lnurl = undefined;
    }

    const tags: string[][] = [
      ['relays', ...relays],
      ['amount', String(amountMsat)],
      ['p', recipientPubkey],
      ...(lnurl ? [['lnurl', lnurl]] : []),
      ['e', event.id],
      ['k', String(event.kind)],
    ];
    if (event.kind >= 30000 && event.kind < 40000) {
      const identifier = event.tags.find(([name]) => name === 'd')?.[1];
      if (identifier) tags.push(['a', `${event.kind}:${event.pubkey}:${identifier}`]);
    }

    try {
      const signed = await user.signer.signEvent({
        kind: 9734,
        content: message,
        created_at: Math.floor(Date.now() / 1000),
        tags,
      });
      if (verifyEvent(signed)) zapRequest = signed;
    } catch {
      // Signing failed or was declined: fall back to a plain Lightning payment rather than failing the stream.
      zapRequest = undefined;
    }
  }

  const requestInvoice = async (withZap: boolean, allowOpaqueCommitment = false) => {
    const query: Record<string, string> = {};
    const commitments = [params.metadata];
    if (withZap && zapRequest) {
      const requestJson = JSON.stringify(zapRequest);
      commitments.unshift(requestJson);
      query.nostr = requestJson;
      if (lnurl) query.lnurl = lnurl;
    } else if (params.commentAllowed >= message.length) {
      query.comment = message;
    }
    return requestLnurlInvoice({
      callback: params.callback,
      amountMsat,
      params: query,
      commitments,
      allowOpaqueCommitment,
      fetchOptions: {
        signal,
        attempts: 2,
        attemptTimeoutMs: 15_000,
        shouldContinue,
      },
    });
  };

  let invoice: LnurlInvoice;
  let plain = false;
  if (zapRequest) {
    try {
      invoice = await requestInvoice(true);
    } catch (error) {
      if (signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) throw error;
      invoice = await requestInvoice(false, true);
      plain = true;
    }
  } else {
    invoice = await requestInvoice(false, true);
    plain = true;
  }

  if (!invoice.decoded.paymentHash || !HEX_KEY.test(invoice.decoded.paymentHash)) {
    throw new Error('This invoice has no valid payment hash, so it cannot be paid safely.');
  }

  return { invoice, plain, attachedNote: (!!zapRequest && !plain) || (plain && params.commentAllowed >= message.length) };
}
