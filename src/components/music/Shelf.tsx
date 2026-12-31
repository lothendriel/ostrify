import type { Track } from "@/lib/music";
import { HomeSectionHeader } from "@/components/music/HomeSectionHeader";
import { TrackCard } from "./TrackCard";
import { Skeleton } from "@/components/ui/skeleton";
import { HorizontalCarousel } from "@/components/music/HorizontalCarousel";

interface ShelfProps {
  title: string;
  subtitle?: string;
  tracks: Track[];
  isLoading?: boolean;
  dense?: boolean;
  compactCards?: boolean;
  seeAllHref?: string;
  emptyMessage?: string;
  carouselRows?: 1 | 2;
  onRefresh?: () => void;
  refreshDisabled?: boolean;
  /** How the carousel sizes its cards; "container" suits shelves placed in narrow columns. */
  fit?: "viewport" | "container";
}

export function Shelf({ title, subtitle, tracks, isLoading, dense = false, compactCards = false, seeAllHref, emptyMessage, carouselRows = 1, onRefresh, refreshDisabled = false, fit = "viewport" }: ShelfProps) {
  if (!isLoading && tracks.length === 0 && !emptyMessage) return null;

  const titleId = `home-shelf-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

  return (
    <section aria-labelledby={titleId} className="w-full min-w-0 max-w-full space-y-3 overflow-hidden">
      <HomeSectionHeader titleId={titleId} title={title} subtitle={subtitle} seeAllHref={seeAllHref} onRefresh={onRefresh} refreshLabel={`Refresh ${title} tracks`} refreshDisabled={refreshDisabled} />
      {tracks.length === 0 && !isLoading && emptyMessage ? <div className="rounded-lg border border-dashed border-border px-4 py-5 text-sm text-muted-foreground">{emptyMessage}</div> : <HorizontalCarousel label={`${title} tracks`} rows={carouselRows} fit={fit}>
        {isLoading
          ? Array.from({ length: 8 }, (_, index) => (
              <div key={index} className="min-w-0 snap-start space-y-3 p-2 sm:p-3">
                <Skeleton className="aspect-square w-full rounded-md" />
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-3 w-1/2" />
              </div>
            ))
          : tracks.slice(0, seeAllHref?.startsWith("/category/") ? 15 : undefined).map(track => (
              <div key={track.id} className="min-w-0 snap-start">
                <TrackCard track={track} compact={compactCards || dense} />
              </div>
            ))}
      </HorizontalCarousel>}
    </section>
  );
}
