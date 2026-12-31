import type { ReactNode } from "react";
import { Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { usePlayer } from "@/hooks/usePlayer";
import type { Track } from "@/lib/music";

interface HomeGreetingHeroProps {
  greeting: string;
  /** Profile name of the signed-in user, when their kind 0 event has one. */
  name?: string;
  /** Seasonal icon or image shown before the greeting. */
  icon: ReactNode;
  /** Page status badge, shown at the end of the greeting row. */
  status?: ReactNode;
  /** Most recent track; offers a Continue listening button when set. */
  lastTrack?: Track;
}

/**
 * Signed-in header for Home: one greeting with the user's name, the track they
 * played last, and a Continue listening button. It sits directly on the themed
 * backdrop at the top of the content area instead of inside a card.
 */
export function HomeGreetingHero({ greeting, name, icon, status, lastTrack }: HomeGreetingHeroProps) {
  const player = usePlayer();

  return (
    <section aria-labelledby="home-greeting-heading" className="home-hero relative isolate space-y-4 pt-6 pb-2">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h1 id="home-greeting-heading" className="home-greeting flex min-w-0 items-center gap-3 text-2xl font-bold tracking-tight sm:text-3xl">
          {icon}
          <span className="min-w-0 truncate">{greeting}{name && <>, {name}</>}</span>
        </h1>
        {status}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <p className="min-w-0 text-base text-muted-foreground [text-shadow:0_1px_2px_color-mix(in_srgb,var(--card)_90%,transparent),0_0_8px_color-mix(in_srgb,var(--card)_60%,transparent)] sm:text-lg">
          {lastTrack
            ? <>Last played: <span className="font-semibold text-foreground">{lastTrack.title}</span>{lastTrack.artist && <> · {lastTrack.artist}</>}</>
            : "Start listening and the music you play will show up here."}
        </p>
        {lastTrack && (
          <Button type="button" size="lg" className="rounded-full px-6" onClick={() => player.playQueue([lastTrack], 0)}>
            <Play className="size-5 fill-current" aria-hidden="true" />
            Continue listening
          </Button>
        )}
      </div>
    </section>
  );
}
