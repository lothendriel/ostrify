import { useState } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { Headphones, Home, Library, MoreHorizontal, Search } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Sidebar } from "./Sidebar";
import { cn } from "@/lib/utils";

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
  const { pathname } = useLocation();
  const libraryActive = isLibraryRoute(pathname);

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
        <SheetContent id="mobile-more-navigation" side="left" className="p-0 w-72 bg-sidebar">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <SheetDescription className="sr-only">
            Browse Ostrify and your library
          </SheetDescription>
          <Sidebar onNavigate={() => setMoreOpen(false)} />
        </SheetContent>
      </Sheet>
    </>
  );
}
