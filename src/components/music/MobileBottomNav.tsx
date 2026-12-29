import { useEffect, useRef, useState } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { Headphones, Home, Library, MoreHorizontal, Search, X } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { mobileMoreGroups } from "./navigationItems";

const tabs = [
  { to: "/", label: "Home", icon: Home, end: true },
  { to: "/search", label: "Search", icon: Search, end: false },
] as const;

const LIBRARY_ROUTES = [
  "/library",
  "/liked",
  "/saved-albums",
  "/playlist",
  "/streams",
  "/podcast-library",
  "/audiobook-library",
  "/radio-favorites",
  "/ostrify-playlist",
  "/artists",
];

function isLibraryRoute(pathname: string): boolean {
  return LIBRARY_ROUTES.some(route => pathname === route || pathname.startsWith(`${route}/`));
}

const tabClass = (isActive: boolean) => cn(
  "flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-xl px-1 text-xs font-semibold motion-safe:transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
  isActive
    ? "bg-brand-surface text-foreground shadow-[inset_0_3px_0_var(--primary)]"
    : "text-muted-foreground hover:bg-brand-surface hover:text-foreground",
);

export function MobileBottomNav() {
  const [moreOpen, setMoreOpen] = useState(false);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const { pathname } = useLocation();
  const libraryActive = isLibraryRoute(pathname);

  useEffect(() => {
    if (moreOpen) closeButtonRef.current?.focus();
  }, [moreOpen]);

  return (
    <>
      <nav
        aria-label="Mobile navigation"
        className="ostrify-mobile-nav relative z-20 flex h-[calc(4rem_+_env(safe-area-inset-bottom))] shrink-0 items-stretch gap-1 border-t px-2 pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        {tabs.map(({ to, label, icon: Icon, end }) => (
          <NavLink key={to} to={to} end={end} className={({ isActive }) => tabClass(isActive)}>
            <Icon className="size-5" aria-hidden="true" />
            <span>{label}</span>
          </NavLink>
        ))}
        <Link to="/library" aria-current={libraryActive ? "page" : undefined} className={tabClass(libraryActive)}>
          <Library className="size-5" aria-hidden="true" />
          <span>Library</span>
        </Link>
        <NavLink to="/rooms" className={({ isActive }) => tabClass(isActive)}>
          <Headphones className="size-5" aria-hidden="true" />
          <span>Rooms</span>
        </NavLink>
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={moreOpen}
          aria-controls="mobile-more-navigation"
          onClick={() => setMoreOpen(true)}
          className={tabClass(moreOpen)}
        >
          <MoreHorizontal className="size-5" aria-hidden="true" />
          <span>More</span>
        </button>
      </nav>
      <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
        <SheetContent
          id="mobile-more-navigation"
          side="left"
          showCloseButton={false}
          className="h-dvh w-full max-w-none gap-0 overflow-hidden border-0 bg-card p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] sm:max-w-none"
        >
          <div className="flex h-full min-h-0 flex-col">
            <header className="flex shrink-0 items-start justify-between gap-3 border-b border-border/70 px-4 py-4">
              <div>
                <SheetTitle className="text-xl font-bold tracking-tight">More</SheetTitle>
                <SheetDescription className="mt-1 text-sm text-muted-foreground">Explore Ostrify</SheetDescription>
              </div>
              <Button
                ref={closeButtonRef}
                type="button"
                variant="ghost"
                size="icon"
                className="size-11 shrink-0 rounded-full text-muted-foreground hover:text-foreground"
                aria-label="Close more menu"
                onClick={() => setMoreOpen(false)}
              >
                <X className="size-5" aria-hidden="true" />
              </Button>
            </header>
            <nav aria-label="More navigation" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4">
              <div className="space-y-5">
                {mobileMoreGroups.map(group => (
                  <section key={group.id} aria-labelledby={`more-group-${group.id}`}>
                    <h3 id={`more-group-${group.id}`} className="px-3 pb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      {group.label}
                    </h3>
                    <div className="space-y-1">
                      {group.items.map(({ to, label, icon: Icon, end }) => (
                        <NavLink
                          key={to}
                          to={to}
                          end={end}
                          onClick={() => setMoreOpen(false)}
                          className={({ isActive }) => cn(
                            "flex min-h-11 items-center gap-3 rounded-xl px-3 py-2.5 text-base font-medium motion-safe:transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                            isActive
                              ? "bg-brand-surface text-foreground shadow-[inset_3px_0_0_var(--primary)]"
                              : "text-muted-foreground hover:bg-brand-surface hover:text-foreground",
                          )}
                        >
                          <Icon className="size-5 shrink-0" aria-hidden="true" />
                          {label}
                        </NavLink>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
              <div className="mt-6 border-t border-border/60 px-3 pt-4">
                <a
                  href="https://shakespeare.diy"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex min-h-11 items-center rounded-sm text-sm text-muted-foreground motion-safe:transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Vibed with Shakespeare
                </a>
              </div>
            </nav>
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
