import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { lnurlVerifyUrl, useInvoiceSettled } from '@/hooks/useInvoiceSettled';

const VERIFY_URL = 'https://pay.example/verify/abc';

function verifyResponse(settled: boolean): Response {
  return new Response(JSON.stringify({ status: 'OK', settled }), { status: 200 });
}

describe('lnurlVerifyUrl', () => {
  it('accepts an HTTPS verify URL', () => {
    expect(lnurlVerifyUrl(VERIFY_URL)).toBe(VERIFY_URL);
  });

  it('rejects anything that is not plain HTTPS', () => {
    expect(lnurlVerifyUrl('http://pay.example/verify/abc')).toBeUndefined();
    expect(lnurlVerifyUrl('https://user:secret@pay.example/verify/abc')).toBeUndefined();
    expect(lnurlVerifyUrl('not a url')).toBeUndefined();
    expect(lnurlVerifyUrl(undefined)).toBeUndefined();
  });
});

describe('useInvoiceSettled', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('reports the invoice once the Lightning service says it is paid', async () => {
    fetchMock.mockResolvedValueOnce(verifyResponse(false)).mockResolvedValue(verifyResponse(true));
    const onSettled = vi.fn();
    renderHook(() => useInvoiceSettled({ invoice: 'lnbc1invoice', verifyUrl: VERIFY_URL, onSettled }));

    await vi.advanceTimersByTimeAsync(3000);
    expect(onSettled).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(3000);
    expect(onSettled).toHaveBeenCalledExactlyOnceWith('lnbc1invoice');

    // Later checks never report the same payment again.
    await vi.advanceTimersByTimeAsync(9000);
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it('keeps checking after a failed request', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(verifyResponse(true));
    const onSettled = vi.fn();
    renderHook(() => useInvoiceSettled({ invoice: 'lnbc1invoice', verifyUrl: VERIFY_URL, onSettled }));

    await vi.advanceTimersByTimeAsync(6000);
    expect(onSettled).toHaveBeenCalledExactlyOnceWith('lnbc1invoice');
  });

  it('does nothing without an invoice or a verify URL', async () => {
    const onSettled = vi.fn();
    renderHook(() => useInvoiceSettled({ invoice: null, verifyUrl: VERIFY_URL, onSettled }));
    renderHook(() => useInvoiceSettled({ invoice: 'lnbc1invoice', verifyUrl: null, onSettled }));

    await vi.advanceTimersByTimeAsync(9000);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onSettled).not.toHaveBeenCalled();
  });

  it('stops checking once the invoice is dismissed', async () => {
    fetchMock.mockResolvedValue(verifyResponse(false));
    const onSettled = vi.fn();
    const { unmount } = renderHook(() => useInvoiceSettled({ invoice: 'lnbc1invoice', verifyUrl: VERIFY_URL, onSettled }));

    await vi.advanceTimersByTimeAsync(3000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    unmount();
    await vi.advanceTimersByTimeAsync(9000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('pauses while the tab is hidden and checks as soon as it is visible again', async () => {
    fetchMock.mockResolvedValue(verifyResponse(true));
    const onSettled = vi.fn();
    const visibility = vi.spyOn(Document.prototype, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      renderHook(() => useInvoiceSettled({ invoice: 'lnbc1invoice', verifyUrl: VERIFY_URL, onSettled }));

      await vi.advanceTimersByTimeAsync(9000);
      expect(fetchMock).not.toHaveBeenCalled();

      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(onSettled).toHaveBeenCalledExactlyOnceWith('lnbc1invoice');
    } finally {
      visibility.mockRestore();
    }
  });
});
