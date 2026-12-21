import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useInvoiceExpired } from '@/hooks/useInvoiceExpired';

describe('useInvoiceExpired', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is false without an expiry', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useInvoiceExpired(null));
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current).toBe(false);
  });

  it('becomes true exactly when the expiry passes', () => {
    vi.useFakeTimers();
    const expiresAt = Date.now() + 10_000;
    const { result } = renderHook(() => useInvoiceExpired(expiresAt));

    expect(result.current).toBe(false);
    act(() => {
      vi.advanceTimersByTime(9_999);
    });
    expect(result.current).toBe(false);
    act(() => {
      vi.advanceTimersByTime(51);
    });
    expect(result.current).toBe(true);
  });

  it('re-arms the timer for invoices that expire more than ~24.8 days out', () => {
    vi.useFakeTimers();
    const expiresAt = Date.now() + 30 * 24 * 60 * 60 * 1000;
    const { result } = renderHook(() => useInvoiceExpired(expiresAt));
    act(() => {
      vi.advanceTimersByTime(2_147_483_647 + 100);
    });
    expect(result.current).toBe(false);
    act(() => {
      vi.advanceTimersByTime(30 * 24 * 60 * 60 * 1000);
    });
    expect(result.current).toBe(true);
  });

  it('starts over when a new invoice is created', () => {
    vi.useFakeTimers();
    const first = Date.now() + 5_000;
    const { result, rerender } = renderHook(({ expiresAt }: { expiresAt: number | null }) => useInvoiceExpired(expiresAt), {
      initialProps: { expiresAt: first },
    });
    act(() => {
      vi.advanceTimersByTime(6_000);
    });
    expect(result.current).toBe(true);

    rerender({ expiresAt: Date.now() + 60_000 });
    expect(result.current).toBe(false);
    act(() => {
      vi.advanceTimersByTime(60_100);
    });
    expect(result.current).toBe(true);
  });
});
