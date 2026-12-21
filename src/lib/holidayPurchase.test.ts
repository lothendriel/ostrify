import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOLIDAY_PRICE_USD } from '@/lib/colorThemes';
import {
  createHolidayInvoice,
  loadPendingPurchase,
  pendingPurchaseExpiresAt,
  quoteHolidayThemeSats,
  savePendingPurchase,
} from '@/lib/holidayPurchase';
import { buildBolt11, sha256Hex } from '@/test/bolt11Fixture';

const METADATA = '[["text/plain","Holiday themes"]]';
const PAY_REQUEST = {
  tag: 'payRequest',
  callback: 'https://pay.example/lnurlp/owner/callback',
  minSendable: 1000,
  maxSendable: 100_000_000,
  metadata: METADATA,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

describe('quoteHolidayThemeSats', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('converts the USD price to whole sats, rounding up', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ USD: 100_000 }));
    vi.stubGlobal('fetch', fetchMock);
    const expected = Math.ceil((HOLIDAY_PRICE_USD / 100_000) * 100_000_000);
    await expect(quoteHolidayThemeSats()).resolves.toEqual({ sats: expected, usdPerBtc: 100_000 });
  });

  it('rejects an unusable rate', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ USD: 0 })));
    await expect(quoteHolidayThemeSats()).rejects.toThrow('The Bitcoin rate is unavailable right now. Try again shortly.');
  });
});

describe('createHolidayInvoice', () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubFetch(invoiceBody: unknown, payRequest: Record<string, unknown> = PAY_REQUEST) {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(payRequest))
      .mockResolvedValueOnce(jsonResponse(invoiceBody));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('requests the approved amount and returns a verified invoice with its expiry', async () => {
    const timestamp = Math.floor(Date.now() / 1000) - 10;
    const pr = buildBolt11({ hrp: 'lnbc20000n', timestamp, expiry: 3600, descriptionHash: sha256Hex(METADATA) });
    const fetchMock = stubFetch({ pr, verify: 'https://pay.example/verify/1' });

    const result = await createHolidayInvoice(2000);

    const callback = new URL(String(fetchMock.mock.calls[1][0]));
    expect(callback.searchParams.get('amount')).toBe('2000000');
    expect(result.invoice).toBe(pr);
    expect(result.verifyUrl).toBe('https://pay.example/verify/1');
    expect(result.expiresAt).toBe((timestamp + 3600) * 1000);
  });

  it('rejects an invoice for the wrong amount', async () => {
    const pr = buildBolt11({ hrp: 'lnbc1m' }); // 1000 sats instead of 2000
    stubFetch({ pr, verify: 'https://pay.example/verify/1' });
    await expect(createHolidayInvoice(2000)).rejects.toThrow('Payment cancelled.');
  });

  it('rejects an invoice that does not commit to the payment request', async () => {
    const pr = buildBolt11({ hrp: 'lnbc20000n', descriptionHash: sha256Hex('someone else') });
    stubFetch({ pr, verify: 'https://pay.example/verify/1' });
    await expect(createHolidayInvoice(2000)).rejects.toThrow('No payment was made.');
  });

  it('requires a private HTTPS verify URL', async () => {
    const pr = buildBolt11({ hrp: 'lnbc20000n' });
    stubFetch({ pr });
    await expect(createHolidayInvoice(2000)).rejects.toThrow('cannot confirm payments privately');
    stubFetch({ pr, verify: 'http://pay.example/verify/1' });
    await expect(createHolidayInvoice(2000)).rejects.toThrow('cannot confirm payments privately');
  });

  it('enforces the wallet’s payment limits', async () => {
    stubFetch({ pr: buildBolt11({ hrp: 'lnbc20000n' }), verify: 'https://pay.example/verify/1' }, { ...PAY_REQUEST, minSendable: 5_000_000 });
    await expect(createHolidayInvoice(2000)).rejects.toThrow('below this wallet’s minimum');
  });
});

describe('pending purchases', () => {
  it('uses the stored expiry when present', () => {
    expect(pendingPurchaseExpiresAt({ invoice: 'not-an-invoice', expiresAt: 123 })).toBe(123);
  });

  it('falls back to decoding older saved invoices', () => {
    const invoice = buildBolt11({ timestamp: 1_700_000_000, expiry: 600 });
    expect(pendingPurchaseExpiresAt({ invoice })).toBe((1_700_000_000 + 600) * 1000);
    expect(pendingPurchaseExpiresAt({ invoice: 'not-an-invoice' })).toBeNull();
  });

  it('round-trips through local storage', () => {
    const purchase = { themeId: 'christmas', invoice: 'lnbc1x', verifyUrl: 'https://pay.example/v', sats: 2000, createdAt: 1, expiresAt: 2 };
    savePendingPurchase(purchase);
    expect(loadPendingPurchase()).toEqual(purchase);
    savePendingPurchase(null);
    expect(loadPendingPurchase()).toBeNull();
  });
});
