import { useEffect, useState } from 'react';
import { RESULTS_PER_PAGE } from '@/lib/pagination';

/**
 * Pages a list client-side. The page resets to 1 whenever the list's identity
 * changes (for example, a new query), so a user never lands past the last page.
 */
export function usePagedList<T>(items: readonly T[], resetKey: string, pageSize = RESULTS_PER_PAGE) {
  const [page, setPage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));

  useEffect(() => { setPage(1); }, [resetKey]);

  // Clamp in case the list shrank (for example, a source dropped out while the user was paging).
  const current = Math.min(page, pageCount);
  const start = (current - 1) * pageSize;
  return {
    page: current,
    pageCount,
    visible: items.slice(start, start + pageSize),
    setPage,
    total: items.length,
  };
}
