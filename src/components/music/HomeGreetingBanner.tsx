import { Link } from "react-router-dom";
import { Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { useAuthor } from "@/hooks/useAuthor";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { usePlayer } from "@/hooks/usePlayer";
import type { Track } from "@/lib/music";

// Each id is an element on Home. Deferred sections are wrapped in an element with the
// same id, so the target exists even before its content has loaded.
const SECTION_LINKS = [
  { id: "home-jump-back-in", label: "Jump back in" },
  { id: "home-made-for-you", label: "Made for you" },
  { id: "home-discover", label: "Discover" },
  { id: "home-audiobooks", label: "Audiobooks" },
  { id: "home-podcasts", label: "Podcasts" },
] as const;

function scrollToSection(id: string) {
  const target = document.getElementById(id);
  if (!target) return;
  target.scrollIntoView({ behavior: "smooth", block: "start" });
}

/**
 * Signed-in greeting: the user's name and avatar, a Continue listening button for the
 * most recent track, and jump links to the main Home sections.
 */
export function HomeGreetingBanner() {
  const { user } = useCurrentUser();
  const author = useAuthor(user?.pubkey);
  const player = usePlayer();
  const metadata = author.data?.metadata;
  const name = metadata?.display_name || metadata?.name || "there";
  const picture = metadata?.picture;
  const lastTrack: Track | undefined = player.history[0];

  if (!user) return null;

  const continueListening = () => {
    if (lastTrack) player.playQueue([lastTrack], 0);
  };

  return (
    <section aria-labelledby="home-banner-heading" className="space-y-4 rounded-2xl border border-primary/20 bg-card/60 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <Avatar className="size-12 shrink-0">
            {picture && <AvatarImage src={picture} alt="" />}
            <AvatarFallback>{name.charAt(0).toUpperCase()}</AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <p id="home-banner-heading" className="truncate text-lg font-bold tracking-tight">Welcome back, {name}</p>
            <p className="truncate text-sm text-muted-foreground">
              {lastTrack ? <>Last played: <span className="text-foreground">{lastTrack.title}</span></> : "Start listening to see your recent tracks here."}
            </p>
          </div>
        </div>
        {lastTrack && (
          <Button type="button" className="rounded-full" onClick={continueListening}>
            <Play className="size-4 fill-current" aria-hidden="true" />
            Continue listening
          </Button>
        )}
      </div>
      <nav aria-label="Jump to a Home section" className="flex flex-wrap gap-2">
        {SECTION_LINKS.map(link => (
          <Link
            key={link.id}
            to={`#${link.id}`}
            onClick={event => { event.preventDefault(); scrollToSection(link.id); }}
            className="rounded-full border border-border px-3 py-1 text-xs font-semibold text-muted-foreground transition-colors hover:border-primary hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
          >
            {link.label}
          </Link>
        ))}
      </nav>
    </section>
  );
}
