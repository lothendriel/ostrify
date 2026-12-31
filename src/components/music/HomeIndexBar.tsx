import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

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

function scrollToSection(id: string) {
  const target = document.getElementById(id);
  if (!target) return;
  target.scrollIntoView({ behavior: "smooth", block: "start" });
}

/** Jump links for the Home sections. The bar sticks to the top of the content area once scrolled past. */
export function HomeIndexBar({ className, children }: { className?: string; children?: ReactNode }) {
  const sentinelRef = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") return;
    // The sentinel sits just above the bar, so it leaves the viewport exactly when the bar sticks.
    const observer = new IntersectionObserver(([entry]) => setStuck(entry ? !entry.isIntersecting : false));
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <div ref={sentinelRef} aria-hidden="true" className="h-px" />
      <nav
        aria-label="Jump to a Home section"
        className={cn(
          "sticky top-0 z-20 -mx-2 flex items-center gap-1 overflow-x-auto overscroll-x-contain px-2 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>*]:shrink-0",
          "motion-safe:transition-colors",
          stuck && "bg-card/90 backdrop-blur-md",
          className,
        )}
      >
        {SECTIONS.map(link => (
          <button
            key={link.id}
            type="button"
            onClick={() => scrollToSection(link.id)}
            className="shrink-0 rounded-full border border-border px-3 py-1.5 text-xs font-semibold text-muted-foreground transition-colors hover:border-primary hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            {link.label}
          </button>
        ))}
        {children}
      </nav>
    </>
  );
}
