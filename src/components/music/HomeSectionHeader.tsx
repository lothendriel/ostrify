import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ChevronRight, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";

interface HomeSectionHeaderProps {
  /** id of the heading, referenced by the section's aria-labelledby. */
  titleId: string;
  title: ReactNode;
  subtitle?: ReactNode;
  /** Small label above the title, e.g. "This week". */
  eyebrow?: ReactNode;
  /** Extra buttons shown before the See all link. */
  actions?: ReactNode;
  seeAllHref?: string;
  seeAllLabel?: string;
  onRefresh?: () => void;
  refreshLabel?: string;
  refreshDisabled?: boolean;
  /** True while a refresh is running; spins the refresh icon. */
  refreshing?: boolean;
  className?: string;
}

/*
 * Shared header for Home sections: one title size, one subtitle style, actions aligned at the end.
 * The text halo uses the page colour, so it is invisible on the plain page and only separates the
 * text from themed artwork that some looks keep fixed behind the page.
 */
export function HomeSectionHeader({ titleId, title, subtitle, eyebrow, actions, seeAllHref, seeAllLabel = "See all", onRefresh, refreshLabel = "Refresh", refreshDisabled = false, refreshing = false, className }: HomeSectionHeaderProps) {
  return (
    <div className={cn("flex flex-wrap items-end justify-between gap-x-4 gap-y-2", className)}>
      <div className="min-w-0 space-y-1 [text-shadow:0_1px_2px_color-mix(in_srgb,var(--card)_90%,transparent),0_0_8px_color-mix(in_srgb,var(--card)_60%,transparent)]">
        {eyebrow && <p className="text-xs font-semibold uppercase tracking-wider text-foreground/85">{eyebrow}</p>}
        <h2 id={titleId} className="text-2xl font-bold tracking-tight">{title}</h2>
        {subtitle && <p className="text-sm text-muted-foreground">{subtitle}</p>}
      </div>
      {(actions || onRefresh || seeAllHref) && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {actions}
          {onRefresh && (
            <button type="button" onClick={onRefresh} disabled={refreshDisabled} aria-label={refreshLabel} title={refreshLabel} className="inline-flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50">
              <RefreshCw className={`size-4 ${refreshing ? "motion-safe:animate-spin" : ""}`} aria-hidden="true" />
            </button>
          )}
          {seeAllHref && (
            <Link to={seeAllHref} className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary">
              {seeAllLabel} <ChevronRight className="size-4" />
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
