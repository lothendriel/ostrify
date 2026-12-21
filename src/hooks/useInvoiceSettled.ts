import { useEffect, useRef } from 'react';

export { lnurlVerifyUrl } from '@/lib/lnurlPay';

const CHECK_INTERVAL_MS = 3000;
const CHECK_TIMEOUT_MS = 8000;

interface InvoiceSettledOptions {
  /** The invoice being paid. Pass `null` to stop checking. */
  invoice: string | null;
  /** The service's LUD-21 verify URL for this invoice, when it gave one. */
  verifyUrl: string | null;
  /** Called once, with the invoice, when the service reports it as paid. */
  onSettled: (invoice: string) => void;
}

/**
 * Watches a Lightning invoice until the service that issued it reports it as paid (LUD-21).
 * This confirms payments made from any wallet, including one on another device.
 */
export function useInvoiceSettled({ invoice, verifyUrl, onSettled }: InvoiceSettledOptions): void {
  const onSettledRef = useRef(onSettled);
  useEffect(() => {
    onSettledRef.current = onSettled;
  }, [onSettled]);

  useEffect(() => {
    if (!invoice || !verifyUrl) return;
    const controller = new AbortController();
    let checking = false;
    let confirmed = false;
    const check = async () => {
      if (checking || confirmed || controller.signal.aborted) return;
      // A hidden tab does not need to poll; it checks as soon as it is shown again.
      if (document.visibilityState === 'hidden') return;
      checking = true;
      try {
        const response = await fetch(verifyUrl, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(CHECK_TIMEOUT_MS)]),
          cache: 'no-store',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
        });
        const body: unknown = response.ok ? await response.json() : undefined;
        const settled = typeof body === 'object' && body !== null && (body as { settled?: unknown }).settled === true;
        if (settled && !confirmed && !controller.signal.aborted) {
          confirmed = true;
          controller.abort();
          onSettledRef.current(invoice);
        }
      } catch {
        // Temporary failures are retried on the next check.
      } finally {
        checking = false;
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void check();
    };
    const interval = window.setInterval(() => void check(), CHECK_INTERVAL_MS);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [invoice, verifyUrl]);
}
