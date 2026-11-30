import { useCallback, useEffect, useRef } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';

/**
 * Keep a list's page number in the URL, so Back from a detail page returns to
 * the same page. Page changes replace the current history entry so they don't
 * add a Back step for every Next click.
 */
export function usePageParam(name: string): [number, (page: number) => void] {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const raw = Number(params.get(name));
  const page = Number.isSafeInteger(raw) && raw >= 1 && raw <= 100000 ? raw : 1;

  const setPage = useCallback((next: number) => {
    setParams(previous => {
      const updated = new URLSearchParams(previous);
      if (next <= 1) updated.delete(name);
      else updated.set(name, String(next));
      return updated;
    }, { replace: true, state });
  }, [name, setParams, state]);

  return [page, setPage];
}

/** Reset to page 1 when a search changes, without resetting on the first render (which would drop a restored page). */
export function useSearchResetPage(searchKey: string, setPage: (page: number) => void) {
  const last = useRef(searchKey);
  useEffect(() => {
    if (last.current === searchKey) return;
    last.current = searchKey;
    setPage(1);
  }, [searchKey, setPage]);
}
