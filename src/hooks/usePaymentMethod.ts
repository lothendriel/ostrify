import { useQuery } from '@tanstack/react-query';
import { useAuthor } from '@/hooks/useAuthor';
import { resolveLnurlPay, type LnurlPayParams, type LnurlSource } from '@/lib/lnurlPay';

export interface PaymentMethodData {
  source: LnurlSource;
  params: LnurlPayParams;
}

export function paymentMethodQueryKey(pubkey: string | undefined, lud16: string | undefined, lud06: string | undefined) {
  return ["player-payment-method", pubkey, lud16, lud06] as const;
}

/** Resolve the LNURL-pay parameters for a Lightning address or LNURL pointer. */
export function useLnurlPayParams(source: LnurlSource | undefined) {
  const lud16 = source?.lud16?.trim() ?? '';
  const lud06 = source?.lud06?.trim() ?? '';
  return useQuery({
    queryKey: ["lnurl-pay-params", lud06, lud16] as const,
    enabled: !!(lud16 || lud06),
    queryFn: ({ signal }) => resolveLnurlPay(source ?? {}, AbortSignal.any([signal, AbortSignal.timeout(8000)])),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
}

export async function fetchPaymentMethod(
  metadata: { lud16?: string; lud06?: string } | undefined,
  signal: AbortSignal,
): Promise<PaymentMethodData | null> {
  for (const source of [{ lud16: metadata?.lud16 }, { lud06: metadata?.lud06 }]) {
    if (!source.lud16 && !source.lud06) continue;
    try {
      const params = await resolveLnurlPay(source, AbortSignal.any([signal, AbortSignal.timeout(8000)]));
      if (params.maxSendable >= Math.max(1000, Math.ceil(params.minSendable / 1000) * 1000) && params.metadata) return { source, params };
    } catch {
      if (signal.aborted) throw signal.reason;
    }
  }
  return null;
}

/**
 * Resolve a pubkey's advertised lightning address into LNURL-pay parameters.
 * Each pointer is tried independently so an invalid lud06 doesn't mask a working lud16.
 */
export function usePaymentMethod(pubkey: string | undefined) {
  const author = useAuthor(pubkey);
  const metadata = author.data?.metadata;
  const query = useQuery({
    queryKey: paymentMethodQueryKey(pubkey, metadata?.lud16, metadata?.lud06),
    enabled: !!pubkey && !!(metadata?.lud16 || metadata?.lud06),
    queryFn: ({ signal }) => fetchPaymentMethod(metadata, signal),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
  return { author, query };
}

export interface PaymentRecipient {
  pubkey: string;
  name: string;
  source: LnurlSource;
  params: LnurlPayParams;
}
