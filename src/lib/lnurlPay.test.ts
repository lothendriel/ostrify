import { afterEach, describe, expect, it, vi } from 'vitest';
import { bech32 } from '@scure/base';
import { corsProxyUrl } from '@/lib/corsProxy';
import { fetchLightningService, lnurlToUrl, resolveLnurlPay } from '@/lib/lnurlPay';

function encodeLnurl(url: string): string {
  return bech32.encode('lnurl', bech32.toWords(new TextEncoder().encode(url)), false);
}

function jsonResponse(body: unknown, status = 200, headers?: HeadersInit): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

const PAY_REQUEST = {
  tag: 'payRequest',
  callback: 'https://pay.example/lnurlp/alice/callback',
  minSendable: 1000,
  maxSendable: 100_000_000,
  metadata: '[["text/plain","Alice"]]',
  commentAllowed: 0,
  allowsNostr: true,
  nostrPubkey: 'ab'.repeat(32),
};

describe('lnurlToUrl', () => {
  it('turns a lightning address into its LUD-16 well-known URL', () => {
    expect(lnurlToUrl({ lud16: 'alice+tip@pay.example' })).toBe('https://pay.example/.well-known/lnurlp/alice%2Btip');
  });

  it('decodes a lud06 bech32 LNURL', () => {
    expect(lnurlToUrl({ lud06: encodeLnurl('https://pay.example/lnurlp/alice') })).toBe('https://pay.example/lnurlp/alice');
  });

  it('prefers lud06 when both are present', () => {
    expect(lnurlToUrl({ lud06: encodeLnurl('https://pay.example/lnurlp/a'), lud16: 'alice@pay.example' })).toBe(
      'https://pay.example/lnurlp/a',
    );
  });

  it('returns null when no pointer is present', () => {
    expect(lnurlToUrl({})).toBeNull();
    expect(lnurlToUrl({ lud16: '   ' })).toBeNull();
  });

  it('rejects insecure or malformed lud06 values with a readable error', () => {
    expect(() => lnurlToUrl({ lud06: encodeLnurl('http://pay.example/lnurlp/alice') })).toThrow('Lightning address must use HTTPS');
    expect(() => lnurlToUrl({ lud06: encodeLnurl('not a url') })).toThrow('Invalid LNURL');
    expect(() => lnurlToUrl({ lud06: bech32.encode('notlnurl', bech32.toWords(new TextEncoder().encode('https://pay.example')), false) })).toThrow('Invalid LNURL');
    expect(() => lnurlToUrl({ lud06: 'lnurl1garbage' })).toThrow('Invalid LNURL');
  });

  it('rejects malformed lightning addresses', () => {
    for (const lud16 of ['alice', 'a@b@c', 'alice@localhost', 'alice@pay.example/path', 'al ice@pay.example', '@pay.example', 'alice@']) {
      expect(() => lnurlToUrl({ lud16 })).toThrow('Invalid Lightning address');
    }
  });
});

describe('fetchLightningService', () => {
  const fetchMock = vi.fn<typeof fetch>();

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function stubFetch() {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  }

  it('returns a successful response without retrying', async () => {
    stubFetch();
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));
    const response = await fetchLightningService('https://pay.example/callback');
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries a 500 with backoff and returns the success', async () => {
    stubFetch();
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(jsonResponse({}, 500)).mockResolvedValueOnce(jsonResponse({ ok: true }));
    const promise = fetchLightningService('https://pay.example/callback');
    await vi.advanceTimersByTimeAsync(500);
    const response = await promise;
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('honours Retry-After on a 429, capped at four seconds', async () => {
    stubFetch();
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(jsonResponse({}, 429, { 'retry-after': '2' }))
      .mockResolvedValueOnce(jsonResponse({}, 429, { 'retry-after': '60' }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    const onRetry = vi.fn();
    const promise = fetchLightningService('https://pay.example/callback', { onRetry });
    await vi.advanceTimersByTimeAsync(2000);
    expect(onRetry).toHaveBeenCalledWith(expect.objectContaining({ attempt: 1, attempts: 3, delayMs: 2000, reason: 'rate limited' }));
    await vi.advanceTimersByTimeAsync(4000);
    await promise;
    expect(onRetry).toHaveBeenLastCalledWith(expect.objectContaining({ attempt: 2, delayMs: 4000 }));
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not retry a 4xx other than 429', async () => {
    stubFetch();
    fetchMock.mockResolvedValueOnce(jsonResponse({ reason: 'Amount out of range' }, 400));
    const response = await fetchLightningService('https://pay.example/callback');
    expect(response.status).toBe(400);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns the last response once attempts run out', async () => {
    stubFetch();
    vi.useFakeTimers();
    fetchMock.mockImplementation(async () => jsonResponse({}, 503));
    const promise = fetchLightningService('https://pay.example/callback', { attempts: 2 });
    await vi.advanceTimersByTimeAsync(500);
    const response = await promise;
    expect(response.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('falls back to the CORS proxy after a network failure, then retries normally', async () => {
    stubFetch();
    const url = 'https://pay.example/callback';
    fetchMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(jsonResponse({}, 500))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    vi.useFakeTimers();
    const promise = fetchLightningService(url, { attempts: 2 });
    await vi.advanceTimersByTimeAsync(500);
    const response = await promise;
    expect(response.status).toBe(200);
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
      url,
      corsProxyUrl(url),
      url,
    ]);
  });

  it('throws the proxy wait message without retrying when the proxy CORS fallback is rate limited', async () => {
    stubFetch();
    const url = 'https://pay.example/callback';
    fetchMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(jsonResponse({ error: 'Too many proxied requests. Please try again later.' }, 429, {
        'retry-after': '600',
        'x-ostrify-proxy-rate-limited': '1',
      }));
    await expect(fetchLightningService(url)).rejects.toMatchObject({
      name: 'HttpStatusError',
      status: 429,
      message: expect.stringContaining("Ostrify's fetch proxy is busy right now. Please try again in about 10 minutes."),
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('uses the caller fallback message without retrying for an upstream 429 without the proxy marker', async () => {
    stubFetch();
    const url = 'https://pay.example/callback';
    fetchMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(jsonResponse({}, 429, { 'retry-after': '600' }));
    await expect(fetchLightningService(url)).rejects.toMatchObject({
      name: 'HttpStatusError',
      status: 429,
      message: 'The Lightning service is rate limiting requests. Wait a moment and try again.',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not fall back to the proxy for a timeout', async () => {
    stubFetch();
    fetchMock.mockRejectedValue(new DOMException('The operation timed out.', 'TimeoutError'));
    vi.useFakeTimers();
    const promise = fetchLightningService('https://pay.example/callback', { attempts: 1 });
    const rejection = expect(promise).rejects.toThrow('The Lightning service took too long to respond. Try again.');
    await vi.advanceTimersByTimeAsync(0);
    await rejection;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('stops retrying when shouldContinue says the dialog has gone', async () => {
    stubFetch();
    fetchMock.mockResolvedValueOnce(jsonResponse({}, 500));
    const response = await fetchLightningService('https://pay.example/callback', { shouldContinue: () => false });
    expect(response.status).toBe(500);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects with AbortError when aborted during a retry wait', async () => {
    stubFetch();
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(jsonResponse({}, 500));
    const controller = new AbortController();
    const promise = fetchLightningService('https://pay.example/callback', { signal: controller.signal });
    const rejection = expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await rejection;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('resolveLnurlPay', () => {
  const fetchMock = vi.fn<typeof fetch>();

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubResponse(response: Response) {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(response);
  }

  it('validates and returns the payment parameters', async () => {
    stubResponse(jsonResponse(PAY_REQUEST));
    await expect(resolveLnurlPay({ lud16: 'alice@pay.example' })).resolves.toEqual({
      callback: PAY_REQUEST.callback,
      minSendable: 1000,
      maxSendable: 100_000_000,
      metadata: '[["text/plain","Alice"]]',
      commentAllowed: 0,
      allowsNostr: true,
      nostrPubkey: PAY_REQUEST.nostrPubkey,
    });
  });

  it('throws a readable error when the endpoint is not a payRequest', async () => {
    stubResponse(jsonResponse({ ...PAY_REQUEST, tag: 'channelRequest' }));
    await expect(resolveLnurlPay({ lud16: 'alice@pay.example' })).rejects.toThrow('Lightning address does not support payments');
  });

  it('rejects an insecure or invalid callback', async () => {
    stubResponse(jsonResponse({ ...PAY_REQUEST, callback: 'http://pay.example/cb' }));
    await expect(resolveLnurlPay({ lud16: 'alice@pay.example' })).rejects.toThrow('insecure payment callback');
    stubResponse(jsonResponse({ ...PAY_REQUEST, callback: 'not a url' }));
    await expect(resolveLnurlPay({ lud16: 'alice@pay.example' })).rejects.toThrow('invalid payment callback');
  });

  it('rejects missing or inverted payment limits', async () => {
    stubResponse(jsonResponse({ ...PAY_REQUEST, minSendable: 0, maxSendable: 0 }));
    await expect(resolveLnurlPay({ lud16: 'alice@pay.example' })).rejects.toThrow('invalid payment limits');
    stubResponse(jsonResponse({ ...PAY_REQUEST, minSendable: 5000, maxSendable: 1000 }));
    await expect(resolveLnurlPay({ lud16: 'alice@pay.example' })).rejects.toThrow('invalid payment limits');
  });

  it('surfaces the service reason from an error response', async () => {
    stubResponse(jsonResponse({ status: 'ERROR', reason: 'Wallet is offline' }, 200));
    await expect(resolveLnurlPay({ lud16: 'alice@pay.example' })).rejects.toThrow('Wallet is offline');
  });

  it('rejects a non-JSON response with an HTTP status message', async () => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => new Response('<html>Bad gateway</html>', { status: 502 }));
    await expect(resolveLnurlPay({ lud16: 'alice@pay.example' })).rejects.toThrow('Lightning service returned HTTP 502');
  });
});
