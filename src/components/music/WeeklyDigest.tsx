import { useState } from "react";
import { Play, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TrackCard } from "@/components/music/TrackCard";
import { usePlayer } from "@/hooks/usePlayer";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { isSessionMusicTrack, readHomeSessionSnapshot } from "@/lib/homeSession";
import type { DailyDiscoveryTrack } from "@/lib/dailyDiscovery";
import { digestWeekKey, dismissDigest, isDigestDismissed } from "@/lib/weeklyDigest";
import type { Track } from "@/lib/music";

const DIGEST_SIZE = 5;

interface DiscoverySnapshotLike {
  items: DailyDiscoveryTrack[];
  date: string;
}

function isSnapshotLike(value: unknown): value is DiscoverySnapshotLike {
  if (!value || typeof value !== "object") return false;
  const snapshot = value as Record<string, unknown>;
  return typeof snapshot.date === "string" && Array.isArray(snapshot.items)
    && snapshot.items.every((item: unknown) => !!item && typeof item === "object"
      && typeof (item as Record<string, unknown>).reason === "string"
      && isSessionMusicTrack((item as Record<string, unknown>).track));
}

/**
 * In-app weekly digest: a card of the current Daily Discovery picks, shown once per
 * week per account until dismissed. It reads the same saved picks as the Discover
 * section, so it makes no extra relay requests.
 */
export function WeeklyDigest() {
  const { user } = useCurrentUser();
  const owner = user?.pubkey ?? "anonymous";
  const player = usePlayer();
  const [dismissed, setDismissed] = useState(() => isDigestDismissed(owner));

  const snapshot = readHomeSessionSnapshot(`discovery:${user?.pubkey ?? "public"}`, isSnapshotLike);
  const weekKey = digestWeekKey();
  // Only show picks from the current week, so the digest never recaps an old snapshot.
  const sameWeek = !!snapshot && digestWeekKey(new Date(snapshot.date)) === weekKey;
  const tracks: Track[] = sameWeek ? snapshot.items.slice(0, DIGEST_SIZE).map(item => item.track) : [];

  if (dismissed || tracks.length === 0) return null;

  const dismiss = () => {
    dismissDigest(owner);
    setDismissed(true);
  };

  return (
    <section aria-labelledby="weekly-digest-heading" className="relative space-y-3 rounded-2xl border border-primary/30 bg-card/70 p-4 sm:p-5">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wider text-emerald-300">This week</p>
          <h2 id="weekly-digest-heading" className="text-xl font-bold tracking-tight">Your weekly picks</h2>
          <p className="text-sm text-muted-foreground">Five fresh finds based on what you like and follow.</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button type="button" size="sm" className="rounded-full" onClick={() => player.playQueue(tracks, 0)}>
            <Play className="size-4 fill-current" aria-hidden="true" />
            Play picks
          </Button>
          <Button type="button" variant="ghost" size="icon" onClick={dismiss} aria-label="Dismiss weekly picks" title="Hide until next week">
            <X className="size-4" />
          </Button>
        </div>
      </header>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {tracks.map(track => (
          <div key={track.id} className="min-w-0">
            <TrackCard track={track} compact />
          </div>
        ))}
      </div>
    </section>
  );
}
