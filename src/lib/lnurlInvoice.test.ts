import { afterEach, describe, expect, it, vi } from 'vitest';
import { InvoiceCommitmentMismatch, requestLnurlInvoice } from '@/lib/lnurlInvoice';
import { buildBolt11, sha256Hex } from '@/test/bolt11Fixture';

const METADATA = '[["text/plain","Alice"]]';
const ZAP_REQUEST = '{"kind":9734,"content":"hi"}';
const CALLBACK = 'https://pay.example/lnurlp/alice/callback';

function invoiceResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

describe('requestLnurlInvoice', () => {
  const fetchMock = vi.fn<typeof fetch>();

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubFetch(response: Response) {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(response);
  }

  function callbackUrl(): URL {
    const call = fetchMock.mock.calls[0][0];
    return new URL(String(call));
  }

  it('asks the callback for the approved amount and returns the checked invoice', async () => {
    const pr = buildBolt11({ hrp: 'lnbc2500n', paymentHash: 'aa'.repeat(32), descriptionHash: sha256Hex(METADATA) });
    stubFetch(invoiceResponse({ pr, verify: 'https://pay.example/verify/1', routes: [] }));

    const result = await requestLnurlInvoice({
      callback: CALLBACK,
      amountMsat: 250_000,
      params: { nostr: ZAP_REQUEST },
      commitments: [ZAP_REQUEST, METADATA],
    });

    expect(callbackUrl().searchParams.get('amount')).toBe('250000');
    expect(callbackUrl().searchParams.get('nostr')).toBe(ZAP_REQUEST);
    expect(result.pr).toBe(pr);
    expect(result.decoded.amountMsat).toBe(250_000);
    expect(result.decoded.paymentHash).toBe('aa'.repeat(32));
    expect(result.verifyUrl).toBe('https://pay.example/verify/1');
  });

  it('drops a verify URL that is not plain HTTPS', async () => {
    const pr = buildBolt11({ hrp: 'lnbc2500n' });
    stubFetch(invoiceResponse({ pr, verify: 'http://pay.example/verify/1' }));
    const result = await requestLnurlInvoice({ callback: CALLBACK, amountMsat: 250_000, commitments: [METADATA] });
    expect(result.verifyUrl).toBeUndefined();
  });

  it('rejects an invoice for a different amount', async () => {
    const pr = buildBolt11({ hrp: 'lnbc10u' }); // 1000 sats
    stubFetch(invoiceResponse({ pr }));
    await expect(
      requestLnurlInvoice({ callback: CALLBACK, amountMsat: 250_000, commitments: [METADATA] }),
    ).rejects.toThrow('Lightning service returned an invoice for 1000 sats, but 250 sats was requested. Payment cancelled.');
  });

  it('rejects an invoice that commits to neither the zap request nor the metadata', async () => {
    const pr = buildBolt11({ hrp: 'lnbc2500n', descriptionHash: sha256Hex('another invoice') });
    stubFetch(invoiceResponse({ pr }));
    const promise = requestLnurlInvoice({ callback: CALLBACK, amountMsat: 250_000, commitments: [ZAP_REQUEST, METADATA] });
    await expect(promise).rejects.toBeInstanceOf(InvoiceCommitmentMismatch);
    await expect(promise).rejects.toThrow('No payment was made.');
  });

  it('explains a rate limit in plain words', async () => {
    stubFetch(invoiceResponse({ reason: 'Too many requests' }, 429));
    await expect(
      requestLnurlInvoice({ callback: CALLBACK, amountMsat: 250_000, commitments: [METADATA], fetchOptions: { attempts: 1 } }),
    ).rejects.toThrow('The Lightning service is rate limiting requests. Wait a moment and try again.');
  });

  it('reports the service reason when it refuses to issue an invoice', async () => {
    stubFetch(invoiceResponse({ status: 'ERROR', reason: 'Amount is too small' }, 400));
    await expect(
      requestLnurlInvoice({ callback: CALLBACK, amountMsat: 1000, commitments: [METADATA] }),
    ).rejects.toThrow('Amount is too small');
  });

  it('never dumps an HTML error page or empty body into the error message', async () => {
    stubFetch(new Response('<html><body>Internal error</body></html>', { status: 400 }));
    await expect(
      requestLnurlInvoice({ callback: CALLBACK, amountMsat: 250_000, commitments: [METADATA] }),
    ).rejects.toThrow('Lightning service returned HTTP 400.');
  });

  it('handles an empty successful response', async () => {
    stubFetch(new Response('', { status: 200 }));
    await expect(
      requestLnurlInvoice({ callback: CALLBACK, amountMsat: 250_000, commitments: [METADATA] }),
    ).rejects.toThrow('Lightning service returned no invoice.');
  });
});
