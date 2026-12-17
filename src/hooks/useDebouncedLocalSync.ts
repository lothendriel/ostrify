import { useCallback, useEffect, useRef } from 'react';

/** Local library edits settle before they cost an encrypt + sign round trip. */
const LOCAL_SYNC_DELAY_MS = 1500;

/**
 * Coalesce bursts of local edits into one sync request. Explicit user actions
 * (Sync now / Retry) should call `requestSync` on the owning coordinator
 * instead; this only covers edit-driven requests. A pending edit is flushed
 * when the page is hidden or unloaded, so it is not lost on Android tab switches.
 */
export function useDebouncedLocalSync(onDue: () => void, delay = LOCAL_SYNC_DELAY_MS) {
  const due = useRef(onDue);
  due.current = onDue;
  const timer = useRef<number | null>(null);

  const cancelLocalSync = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  const flushLocalSync = useCallback(() => {
    cancelLocalSync();
    due.current();
  }, [cancelLocalSync]);

  const requestLocalSync = useCallback(() => {
    cancelLocalSync();
    timer.current = window.setTimeout(flushLocalSync, delay);
  }, [cancelLocalSync, flushLocalSync, delay]);

  useEffect(() => {
    const onPageLeave = () => { if (timer.current !== null) flushLocalSync(); };
    const onVisibility = () => { if (document.visibilityState === 'hidden') onPageLeave(); };
    window.addEventListener('pagehide', onPageLeave);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelLocalSync();
      window.removeEventListener('pagehide', onPageLeave);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [cancelLocalSync, flushLocalSync]);

  return { requestLocalSync, flushLocalSync, cancelLocalSync };
}
