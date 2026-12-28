/** An error for a failed HTTP response, keeping the status code so callers can decide what to do. */
export class HttpStatusError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'HttpStatusError';
    this.status = status;
  }
}

export function isRateLimitError(error: unknown): boolean {
  return error instanceof HttpStatusError && error.status === 429;
}

/**
 * Default React Query retry policy: retry transient failures twice, but never a rate limit.
 * Retrying a 429 only spends more of the shared quota that was already exhausted.
 */
export function shouldRetryQuery(failureCount: number, error: Error): boolean {
  return failureCount < 2 && !isRateLimitError(error);
}

function retryAfterSeconds(response: Response): number | undefined {
  const value = response.headers.get('Retry-After');
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, Math.ceil((timestamp - Date.now()) / 1000)) : undefined;
}

/**
 * Builds an error for a failed CORS proxy response, with a clear wait message
 * when the proxy's own per-client budget is exhausted. Only the proxy's 429
 * carries the marker header; a relayed upstream 429 keeps the caller's wording.
 * Keeping the 429 status lets `shouldRetryQuery` and `isRateLimitError` treat
 * it as final either way.
 */
export function proxyResponseError(response: Response, fallbackMessage: string): HttpStatusError {
  if (response.status === 429 && response.headers.get('X-Ostrify-Proxy-Rate-Limited') === '1') {
    const seconds = retryAfterSeconds(response);
    const wait = seconds === undefined
      ? ' Please try again later.'
      : seconds >= 120
        ? ` Please try again in about ${Math.ceil(seconds / 60)} minutes.`
        : ` Please try again in ${Math.max(1, Math.ceil(seconds))} seconds.`;
    return new HttpStatusError(`Ostrify's fetch proxy is busy right now.${wait}`, 429);
  }
  return new HttpStatusError(fallbackMessage, response.status);
}
