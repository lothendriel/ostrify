import { useMemo } from 'react';
import { highlightRanges } from '@/lib/highlightText';
import { cn } from '@/lib/utils';

/**
 * Text with the search terms marked. Every part is rendered as a React text node, so the
 * text is never interpreted as markup.
 */
export function HighlightText({ text, terms, className }: { text: string; terms: readonly string[]; className?: string }) {
  const ranges = useMemo(() => highlightRanges(text, terms), [text, terms]);
  if (!ranges.length) return <>{text}</>;
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  ranges.forEach(([start, end], index) => {
    if (start > cursor) parts.push(text.slice(cursor, start));
    parts.push(<mark key={index} className={cn('rounded-sm bg-primary/20 text-foreground', className)}>{text.slice(start, end)}</mark>);
    cursor = end;
  });
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}
