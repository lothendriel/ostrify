import { useEffect, useState } from 'react';
import type { QueryClient } from '@tanstack/react-query';

/**
 * Returns a counter that increments whenever a query in the cache finishes or
 * updates. Components that read cached query data synchronously use it to
 * re-derive their results once new data arrives.
 */
export function useQueryCacheVersion(client: QueryClient): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let scheduled: number | undefined;
    const unsubscribe = client.getQueryCache().subscribe(event => {
      if (event.type !== 'updated' || event.action.type !== 'success') return;
      if (scheduled !== undefined) return;
      // Batch bursts of query completions into one re-render.
      scheduled = window.setTimeout(() => {
        scheduled = undefined;
        setVersion(value => value + 1);
      }, 150);
    });
    return () => {
      unsubscribe();
      if (scheduled !== undefined) window.clearTimeout(scheduled);
    };
  }, [client]);
  return version;
}
