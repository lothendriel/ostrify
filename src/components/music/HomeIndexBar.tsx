import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { scrollToElement } from "@/lib/scroll";

// Each id is an element on Home. Sections are wrapped in an element with that id,
// so the target exists even before the section's content has loaded.
const SECTIONS = [
  { id: "home-jump-back-in", label: "Jump back in" },
  { id: "home-made-for-you", label: "Made for you" },
  { id: "home-discover", label: "Discover" },
  { id: "home-audiobooks", label: "Audiobooks" },
  { id: "home-news", label: "News & events" },
  { id: "home-fresh", label: "Fresh on Nostr" },
  { id: "home-podcasts", label: "Podcasts" },
  { id: "browse-genres", label: "Genres" },
] as const;

/**
 * Jump links for the Home sections, with anything passed as children kept after them, outside the
 * navigation. The bar sticks to the top of the content area once scrolled past.
 *
 * It renders two siblings, so its parent has to be `relative` and has to contain the rest of the
 * page: a sticky bar only travels within its parent, and the sentinel is pinned to the parent's top
 * edge, just above the bar.
 */
export function HomeIndexBar({ showJumpBackIn = true, children }: { showJumpBackIn?: boolean; children?: ReactNode }) {
  const sentinelRef = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") return;
    // The sentinel sits directly above the bar, so it leaves the viewport as soon as the bar sticks.
    const observer = new IntersectionObserver(([entry]) => setStuck(entry ? !entry.isIntersecting : false));
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <div ref={sentinelRef} aria-hidden="true" className="absolute inset-x-0 -top-px h-px" />
      <div
        className={cn(
          "sticky top-0 z-20 -mx-2 flex items-center gap-2 px-2 py-2",
          "motion-safe:transition-colors",
          stuck && "bg-card/90 backdrop-blur-md",
        )}
      >
        <nav
          aria-label="Jump to a Home section"
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>*]:shrink-0"
        >
          {SECTIONS.filter(link => link.id !== "home-jump-back-in" || showJumpBackIn).map(link => (
            <button
              key={link.id}
              type="button"
              onClick={() => scrollToElement(document.getElementById(link.id))}
              className="shrink-0 rounded-full border border-primary bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground transition-colors hover:border-accent hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              {link.label}
            </button>
          ))}
        </nav>
        {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
      </div>
    </>
  );
}
