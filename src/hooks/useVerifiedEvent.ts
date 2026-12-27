import { useMemo } from 'react';
import type { NostrEvent } from '@nostrify/nostrify';
import { verifyEvent } from 'nostr-tools';

/** Memoize Schnorr verification for an event that may re-render in a list. */
export function useVerifiedEvent(event: NostrEvent | undefined): boolean {
  return useMemo(() => !!event && verifyEvent(event), [event]);
}
