import type { Track } from "@/lib/music";
import { Link } from "react-router-dom";
import { ChevronRight, RefreshCw } from "lucide-react";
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
  carouselClassName?: string;
  onRefresh?: () => void;
  refreshDisabled?: boolean;
  /** Optional banner image shown above the shelf title. Omit for the plain shelf. */
  artwork?: string;
  /** How the carousel sizes its cards; "container" suits shelves placed in narrow columns. */
  fit?: "viewport" | "container";
}

export function Shelf({ title, subtitle, tracks, isLoading, dense = false, compactCards = false, seeAllHref, emptyMessage, carouselRows = 1, carouselClassName, onRefresh, refreshDisabled = false, artwork, fit = "viewport" }: ShelfProps) {
  if (!isLoading && tracks.length === 0 && !emptyMessage) return null;

  const titleId = `home-shelf-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  const actions = (onRefresh || seeAllHref) && (
    <div className="flex shrink-0 items-center gap-2">
      {onRefresh && <button type="button" onClick={onRefresh} disabled={refreshDisabled} aria-label={`Refresh ${title} tracks`} title={`Show another ${title} selection`} className={artwork ? "inline-flex size-8 items-center justify-center rounded-full bg-black/40 text-white transition-colors hover:bg-black/60 focus-visible:outline-2 focus-visible:outline-white disabled:cursor-not-allowed disabled:opacity-50" : "inline-flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50"}><RefreshCw className="size-4" /></button>}
      {seeAllHref && (
        <Link to={seeAllHref} className={artwork ? "inline-flex items-center gap-1 rounded-full bg-black/40 px-3 py-1 text-sm font-semibold text-white transition-colors hover:bg-black/60 focus-visible:outline-2 focus-visible:outline-white" : "inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary"}>
          See all <ChevronRight className="size-4" />
        </Link>
      )}
    </div>
  );

  return (
    <section aria-labelledby={artwork ? undefined : titleId} className="w-full min-w-0 max-w-full space-y-3 overflow-hidden">
      {artwork ? (
        <div className="relative h-28 overflow-hidden rounded-xl border sm:h-36">
          <img src={artwork} alt="" loading="lazy" decoding="async" className="absolute inset-0 size-full object-cover object-right" onError={event => { event.currentTarget.style.display = 'none'; }} />
          <div className="absolute inset-0 bg-gradient-to-r from-black/70 via-black/30 to-transparent" aria-hidden="true" />
          <div className="absolute inset-x-4 top-3 flex items-start justify-end gap-2">{actions}</div>
          <h2 className="absolute bottom-3 left-4 text-2xl font-bold tracking-tight text-white drop-shadow sm:text-3xl">{title}</h2>
        </div>
      ) : (
        <HomeSectionHeader titleId={titleId} title={title} subtitle={subtitle} seeAllHref={seeAllHref} onRefresh={onRefresh} refreshLabel={`Refresh ${title} tracks`} refreshDisabled={refreshDisabled} />
      )}
      {artwork && subtitle && <p className="text-sm text-muted-foreground">{subtitle}</p>}
      {tracks.length === 0 && !isLoading && emptyMessage ? <div className="rounded-lg border border-dashed border-border px-4 py-5 text-sm text-muted-foreground">{emptyMessage}</div> : <HorizontalCarousel label={`${title} tracks`} rows={carouselRows} className={carouselClassName} fit={fit}>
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
