import { useState } from "react";
import { NavLink } from "react-router-dom";
import { Home, Search, Music, Mic, Users, BookOpen, BarChart3, TrendingUp, ChevronDown, Radio, HardDrive } from "lucide-react";
import { useActiveSeason } from "@/hooks/useActiveSeason";
import { useDndTheme } from "@/hooks/useDndTheme";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { LibraryPanel } from "./LibraryPanel";

const navItems = [
  { to: "/", label: "Home", icon: Home, end: true },
  { to: "/search", label: "Search", icon: Search },
  { to: "/music", label: "Music", icon: Music },
  { to: "/local", label: "Local Files", icon: HardDrive },
  { to: "/radio", label: "Radio", icon: Radio },
  { to: "/podcasts", label: "Podcasts", icon: Mic },
  { to: "/audiobooks", label: "Audiobooks", icon: BookOpen },
  { to: "/friends", label: "Friends", icon: Users },
  { to: "/analytics", label: "Analytics", icon: BarChart3 },
  { to: "/artist-dashboard", label: "Artist Stats", icon: TrendingUp },
];

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const [menuOpen, setMenuOpen] = useState(false);
  // The logo follows the active seasonal look, including a purchased or previewed holiday theme.
  const activeSeason = useActiveSeason();
  const isDecember = activeSeason === 'december';
  const isOctober = activeSeason === 'october';
  const isNovember = activeSeason === 'november';
  const isValentines = activeSeason === 'valentines';
  const isDnd = useDndTheme();

  return (
    <nav className="flex h-full min-h-0 w-64 flex-col gap-2 overflow-hidden" aria-label="Primary">
      <NavLink
        to="/"
        end
        onClick={onNavigate}
        aria-label="Ostrify home"
        className="ostrify-logo-link relative mx-2 flex items-center gap-3 rounded-xl px-3 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="relative size-11 shrink-0">
          <img src={isDnd ? "/palettes/dnd-logo.png" : isDecember ? "/images/december-logo.png" : isOctober ? "/images/october-logo.png" : isNovember ? "/images/november-logo.png" : isValentines ? "/images/valentines-logo.png" : "/ostrify-logo-512.webp?v=opt-1"} alt="" className={cn("size-full object-contain", !isDnd && !isDecember && !isOctober && !isNovember && !isValentines && "rounded-full")} />
        </span>
        <span className="min-w-0"><span className="block text-xl font-black tracking-tight">Ostrify<span aria-hidden="true" className="text-brand-violet">.</span></span><span className="block text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">Open protocol audio</span></span>
      </NavLink>

      <Collapsible open={menuOpen} onOpenChange={setMenuOpen} className="ostrify-sidebar-panel mx-2 shrink-0 overflow-hidden rounded-2xl">
        <CollapsibleTrigger asChild>
          <Button type="button" variant="ghost" className="group flex h-11 w-full justify-between px-4 text-sm font-semibold text-foreground hover:bg-accent/50" aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"}>
            <span className="flex items-center gap-2"><span aria-hidden="true" className="size-2 rounded-full bg-primary" /> Menu</span>
            <ChevronDown className={cn("size-4 text-muted-foreground transition-transform duration-200", menuOpen && "rotate-180")} />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-accordion-up data-[state=open]:animate-accordion-down">
          <div className="space-y-0.5 px-2 pb-2">
            {navItems.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                onClick={() => {
                  setMenuOpen(false);
                  onNavigate?.();
                }}
                className={({ isActive }) => cn(
                  "flex w-full items-center gap-4 rounded-xl px-3 py-2.5 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  isActive ? "bg-brand-surface text-foreground shadow-[inset_3px_0_0_var(--primary)]" : "text-muted-foreground hover:bg-brand-surface hover:text-foreground",
                )}
              >
                <Icon className="size-5" />
                {label}
              </NavLink>
            ))}
          </div>
        </CollapsibleContent>
      </Collapsible>

      <div className="ostrify-sidebar-panel mx-2 flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl">
        <LibraryPanel onNavigate={onNavigate} />
      </div>

      <a href="https://shakespeare.diy" target="_blank" rel="noreferrer" className="px-5 py-2 text-xs text-muted-foreground hover:text-foreground transition-colors">Vibed with Shakespeare</a>
    </nav>
  );
}
