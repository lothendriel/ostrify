import { useState } from "react";
import { Play, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import AuthDialog from "@/components/auth/AuthDialog";
import { TrackCard } from "@/components/music/TrackCard";
import { QueueCollectionActions } from "@/components/music/QueueCollectionActions";
import { usePlayer } from "@/hooks/usePlayer";
import type { Track } from "@/lib/music";

/** Genre artwork used for the slow background motion. Bundled app art only. */
const HERO_ART = [
  "/genres/rock.webp",
  "/genres/electronic.webp",
  "/genres/jazz.webp",
  "/genres/hiphop.webp",
  "/genres/ambient.webp",
  "/genres/classical.webp",
];

/** Logged-out welcome at the top of Home. Signed-in users never see it. */
export function HomeHero({ tracks, onStartListening }: { tracks: Track[]; onStartListening: () => void }) {
  const player = usePlayer();
  const [joinOpen, setJoinOpen] = useState(false);
  const trending = tracks.slice(0, 4);

  const startListening = () => {
    if (trending.length > 0) {
      player.playQueue(trending, 0);
    }
    onStartListening();
  };

  return (
    <section aria-labelledby="home-hero-heading" className="relative isolate overflow-hidden rounded-2xl border border-border/70 bg-card">
      <div aria-hidden="true" className="absolute inset-0 -z-10">
        {HERO_ART.map((src, index) => (
          <img
            key={src}
            src={src}
            alt=""
            loading={index === 0 ? "eager" : "lazy"}
            decoding="async"
            className="hero-art-slide absolute inset-0 size-full object-cover"
            style={{ animationDelay: `${index * 6}s` }}
          />
        ))}
        <div className="absolute inset-0 bg-gradient-to-r from-black/85 via-black/60 to-black/30" />
      </div>

      <div className="relative space-y-6 p-6 text-white sm:p-10">
        <div className="space-y-3">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-white/80">Ostrify</p>
          <h1 id="home-hero-heading" className="max-w-2xl text-4xl font-bold leading-tight tracking-tight sm:text-5xl">
            Open-protocol audio. One player. Your Nostr identity.
          </h1>
          <p className="max-w-2xl text-base text-white/85 sm:text-lg">
            Discover independent music, podcasts, and audiobooks, then build a library that belongs to you.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button size="lg" onClick={startListening} className="rounded-full px-6">
            <Play className="size-5 fill-current" aria-hidden="true" />
            Start listening
          </Button>
          <QueueCollectionActions tracks={trending} label="Trending now" className="size-11 text-white hover:bg-white/10 hover:text-white" />
          <Button size="lg" variant="outline" onClick={() => setJoinOpen(true)} className="rounded-full border-white/40 bg-white/10 px-6 text-white hover:bg-white/20 hover:text-white">
            <UserPlus className="size-5" aria-hidden="true" />
            Join with Nostr
          </Button>
        </div>
        <p className="max-w-2xl text-sm text-white/75">
          New to Nostr? Joining creates a Nostr identity for you. You can also sign in with an existing key or a signer app.
        </p>

        {trending.length > 0 && (
          <div className="space-y-3">
            <h2 className="text-sm font-semibold text-white/85">Trending now</h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {trending.map(track => (
                <TrackCard key={track.id} track={track} compact />
              ))}
            </div>
          </div>
        )}
      </div>

      <AuthDialog isOpen={joinOpen} onClose={() => setJoinOpen(false)} />
    </section>
  );
}
