import { Skeleton } from '@/components/ui/skeleton';

/**
 * Column rules shared by every stream card grid: live streams, recordings, and saved streams.
 * Keep every class written out in full so Tailwind can generate it.
 *
 * Columns follow the width of the nearest `@container` instead of the viewport, so the count
 * still fits when the sidebar is collapsed or a side panel is open. From three columns up
 * each card stays roughly 245px wide or more.
 */
export const STREAM_GRID_CLASS = 'grid gap-4 @sm:grid-cols-2 @3xl:grid-cols-3 @5xl:grid-cols-4';

/** Placeholder classes per column. The third and fourth only show once the grid has that many columns. */
const PLACEHOLDER_CLASSES = [
  'aspect-video rounded-xl',
  'aspect-video rounded-xl',
  'aspect-video rounded-xl hidden @3xl:block',
  'aspect-video rounded-xl hidden @5xl:block',
];

/** One row of thumbnail placeholders that matches the column count of the grid that replaces it. */
export function StreamGridSkeletons({ label }: { label: string }) {
  return (
    <div className={STREAM_GRID_CLASS} aria-label={label}>
      {PLACEHOLDER_CLASSES.map((className, index) => <Skeleton key={index} className={className} />)}
    </div>
  );
}
