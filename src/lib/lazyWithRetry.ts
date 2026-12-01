import { lazy } from 'react';

type LazyLoader = Parameters<typeof lazy>[0];
type LazyModule = Awaited<ReturnType<LazyLoader>>;

const RELOAD_FLAG = 'ostrify:chunk-reload-attempted';
const ATTEMPTS = 3;

function wait(ms: number) {
  return new Promise<void>(resolve => setTimeout(resolve, ms));
}

/**
 * React.lazy caches a rejected import permanently, so one failed chunk download
 * (flaky network, or a deploy that changed chunk names while the tab was open) keeps
 * failing until the whole page reloads. Retry inside the loader so transient failures
 * recover on their own, and reload once per tab as a last resort for stale chunks.
 */
export function lazyWithRetry(loader: LazyLoader) {
  return lazy(async (): Promise<LazyModule> => {
    let lastError: unknown;
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      try {
        const module = await loader();
        try { sessionStorage.removeItem(RELOAD_FLAG); } catch { /* storage unavailable */ }
        return module;
      } catch (error) {
        lastError = error;
        if (attempt < ATTEMPTS) await wait(250 * attempt);
      }
    }

    // Reload at most once per tab so a genuinely broken chunk can't loop forever.
    try {
      if (!sessionStorage.getItem(RELOAD_FLAG)) {
        sessionStorage.setItem(RELOAD_FLAG, '1');
        window.location.reload();
        return new Promise<LazyModule>(() => {});
      }
    } catch {
      // Storage unavailable: fall through and surface the error.
    }
    throw lastError;
  });
}
