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
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  return failureCount < 2 && !isRateLimitError(error);
}
