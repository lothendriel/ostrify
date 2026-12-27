import { useMemo } from 'react';
import { useNostr } from '@nostrify/react';
import { useQueries } from '@tanstack/react-query';
import { authorQueryKey, fetchAuthorData, type AuthorData } from '@/lib/authorQueries';
import { useAuthorReadRelays } from '@/hooks/useAuthor';
import { fetchPaymentMethod, paymentMethodQueryKey, type PaymentMethodData, type PaymentRecipient } from '@/hooks/usePaymentMethod';
import { extractStreamCandidates, isVerifiedStreamEvent } from '@/lib/streamRecipients';

/**
 * Resolve the first payable Lightning recipient for a verified stream event.
 * Candidates are tried in order: event author first, then tagged participants with
 * explicit stream roles (host/speaker/participant/guest), then other tagged pubkeys.
 */
export function useStreamRecipient(event: Parameters<typeof extractStreamCandidates>[0]): { recipient?: PaymentRecipient; isLoading: boolean } {
  const { nostr } = useNostr();
  const readRelays = useAuthorReadRelays();
  const streamEvent = useMemo(() => (event && isVerifiedStreamEvent(event) ? event : undefined), [event]);
  const candidates = useMemo(() => extractStreamCandidates(streamEvent), [streamEvent]);

  const profileResults = useQueries({
    queries: candidates.map(candidate => ({
      queryKey: authorQueryKey(candidate.pubkey),
      enabled: !!candidate.pubkey,
      staleTime: 5 * 60 * 1000,
      retry: 1,
      queryFn: (): Promise<AuthorData> => fetchAuthorData(nostr, candidate.pubkey, readRelays),
    })),
  });

  const methodResults = useQueries({
    queries: candidates.map((candidate, index) => {
      const metadata = profileResults[index]?.data?.metadata;
      return {
        queryKey: paymentMethodQueryKey(candidate.pubkey, metadata?.lud16, metadata?.lud06),
        enabled: !!metadata?.lud16 || !!metadata?.lud06,
        staleTime: 5 * 60 * 1000,
        retry: false,
        queryFn: ({ signal }: { signal: AbortSignal }): Promise<PaymentMethodData | null> => fetchPaymentMethod(metadata, signal),
      };
    }),
  });

  let isLoading = false;
  let recipient: PaymentRecipient | undefined;

  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    const profile = profileResults[index];
    if (profile?.isLoading || (profile?.isFetching && !profile.data)) {
      isLoading = true;
      break;
    }
    const metadata = profile?.data?.metadata;
    if (!metadata?.lud16 && !metadata?.lud06) continue;

    const method = methodResults[index];
    if (method?.isLoading || (method?.isFetching && !method.data)) {
      isLoading = true;
      break;
    }
    if (!method?.data) continue;

    recipient = {
      pubkey: candidate.pubkey,
      name: metadata.display_name || metadata.name || candidate.pubkey.slice(0, 12),
      source: method.data.source,
      params: method.data.params,
    };
    break;
  }

  return { recipient, isLoading };
}
