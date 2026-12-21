import { useEffect, useState } from 'react';

/**
 * Whether `expiresAt` (Unix milliseconds) has passed. Checks once, at the
 * expiry moment, instead of re-rendering every second.
 */
export function useInvoiceExpired(expiresAt: number | null): boolean {
  const [checkedAt, setCheckedAt] = useState(() => Date.now());

  useEffect(() => {
    if (expiresAt === null) return;
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) return;
    // setTimeout overflows above the 32-bit signed limit (~24.8 days), so re-arm after firing if needed.
    const timeout = window.setTimeout(() => setCheckedAt(Date.now()), Math.min(remaining + 50, 2_147_483_647));
    return () => window.clearTimeout(timeout);
  }, [expiresAt, checkedAt]);

  return expiresAt !== null && expiresAt <= checkedAt;
}
