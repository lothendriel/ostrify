import { useLocation } from 'react-router-dom';

/** Router state that records the list view a detail link was opened from. */
export type ReturnState = { from: string };

/** Build router state pointing at the current view, to pass to a Link or navigate call. */
export function useReturnState(): ReturnState {
  const location = useLocation();
  return { from: `${location.pathname}${location.search}${location.hash}` };
}

/**
 * The view the user came from (restored exactly, including list pages and
 * their query params), or the fallback when there is no recorded origin, such
 * as a shared link. Only same-app paths are accepted.
 */
export function useReturnPath(fallback: string): string {
  const location = useLocation();
  const from = (location.state as { from?: unknown } | null)?.from;
  return typeof from === 'string' && from.startsWith('/') && !from.startsWith('//') ? from : fallback;
}
