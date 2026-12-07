import { Button } from '@/components/ui/button';
import { ChevronLeft, ChevronRight } from 'lucide-react';

interface ResultsPagerProps {
  /** One-based current page. */
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
  /** Label for the list, used in the accessible navigation name. */
  label: string;
  /** "top" or "bottom", so both ends of a list can be labelled distinctly. */
  position: 'top' | 'bottom';
  totalItems: number;
}

/**
 * Previous / Next pager matching the Browse track lists. Renders nothing when
 * everything fits on one page, so short result sets stay uncluttered.
 */
export function ResultsPager({ page, pageCount, onPageChange, label, position, totalItems }: ResultsPagerProps) {
  if (pageCount <= 1) return null;
  return <nav
    aria-label={`${label} pagination (${position})`}
    className={`${position === 'top' ? 'mb-4' : 'mt-4'} flex flex-wrap items-center justify-between gap-3 border-y py-3`}
  >
    <Button type="button" variant="outline" onClick={() => onPageChange(page - 1)} disabled={page <= 1}>
      <ChevronLeft className="size-4" /> Previous
    </Button>
    <p aria-live="polite" className="text-sm text-muted-foreground">
      Page {page} of {pageCount} <span className="hidden sm:inline">· {totalItems} total</span>
    </p>
    <Button type="button" variant="outline" onClick={() => onPageChange(page + 1)} disabled={page >= pageCount}>
      Next <ChevronRight className="size-4" />
    </Button>
  </nav>;
}
