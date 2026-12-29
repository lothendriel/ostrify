import { Home, Search, Music, Mic, Users, BookOpen, BarChart3, TrendingUp, Radio, HardDrive } from "lucide-react";

type IconComponent = typeof Home;

export type NavItem = {
  to: string;
  label: string;
  icon: IconComponent;
  end?: boolean;
};

export const navItems: NavItem[] = [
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

const itemsByPath = new Map(navItems.map(item => [item.to, item]));

function pick(paths: string[]): NavItem[] {
  return paths.map(path => itemsByPath.get(path)).filter((item): item is NavItem => item !== undefined);
}

export const mobileMoreGroups = [
  { id: "browse", label: "Browse", items: pick(["/music", "/local", "/radio", "/podcasts", "/audiobooks"]) },
  { id: "community", label: "Community", items: pick(["/friends"]) },
  { id: "creator", label: "Creator", items: pick(["/analytics", "/artist-dashboard"]) },
];
