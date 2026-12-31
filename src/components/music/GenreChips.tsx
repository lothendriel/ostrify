import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { CATEGORIES } from "@/lib/categories";

/** Genre links for Home, one per category, each with its category artwork. */
export function GenreChips({ decorations }: { decorations?: ReactNode }) {
  return (
    <div className="home-genres relative space-y-3">
      {decorations}
      <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
        <h2 id="browse-genres-heading" className="text-sm font-semibold text-muted-foreground">Browse genres</h2>
        <Link to="/music" className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary">All music <ChevronRight className="size-3.5" /></Link>
      </div>
      <nav aria-label="Browse music genres" className="flex flex-wrap justify-center gap-2 pb-1">
        {CATEGORIES.map(category => (
          <Link key={category.id} to={`/category/${category.id}`} className="genre-pill inline-flex items-center gap-2 rounded-full border border-primary bg-primary py-1 pr-3.5 pl-1 text-xs font-semibold text-primary-foreground transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-primary">
            {category.artwork && <img src={category.artwork} alt="" loading="lazy" decoding="async" onError={event => { event.currentTarget.style.display = 'none'; }} className="size-6 rounded-full object-cover" />}
            {category.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
