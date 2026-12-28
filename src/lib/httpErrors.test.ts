import { describe, expect, it } from 'vitest';
import { HttpStatusError, proxyResponseError } from '@/lib/httpErrors';

describe('proxyResponseError', () => {
  it('uses the proxy wait message with Retry-After for the proxy marker header', () => {
    const response = new Response('{}', {
      status: 429,
      headers: { 'Retry-After': '600', 'X-Ostrify-Proxy-Rate-Limited': '1' },
    });

    const error = proxyResponseError(response, 'Fallback message');

    expect(error).toBeInstanceOf(HttpStatusError);
    expect(error.status).toBe(429);
    expect(error.message).toBe("Ostrify's fetch proxy is busy right now. Please try again in about 10 minutes.");
  });

  it('uses seconds for short waits and a generic wait when Retry-After is missing', () => {
    const short = proxyResponseError(new Response('{}', {
      status: 429,
      headers: { 'Retry-After': '30', 'X-Ostrify-Proxy-Rate-Limited': '1' },
    }), 'Fallback message');
    const missing = proxyResponseError(new Response('{}', {
      status: 429,
      headers: { 'X-Ostrify-Proxy-Rate-Limited': '1' },
    }), 'Fallback message');

    expect(short.message).toBe("Ostrify's fetch proxy is busy right now. Please try again in 30 seconds.");
    expect(missing.message).toBe("Ostrify's fetch proxy is busy right now. Please try again later.");
  });

  it('keeps the caller fallback message for a relayed 429 without the proxy marker', () => {
    const response = new Response('{}', {
      status: 429,
      headers: { 'Retry-After': '600' },
    });

    const error = proxyResponseError(response, 'Upstream service is rate limiting requests.');

    expect(error.status).toBe(429);
    expect(error.message).toBe('Upstream service is rate limiting requests.');
  });

  it('keeps the caller fallback message for other failed responses', () => {
    const response = new Response('{}', { status: 502 });

    const error = proxyResponseError(response, 'The resource is unavailable.');

    expect(error).toBeInstanceOf(HttpStatusError);
    expect(error.status).toBe(502);
    expect(error.message).toBe('The resource is unavailable.');
  });
});
