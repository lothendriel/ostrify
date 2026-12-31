import { useEffect, useMemo, useRef, useState } from "react";
import { Play, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { HomeSectionHeader } from "@/components/music/HomeSectionHeader";
import { TrackCard } from "@/components/music/TrackCard";
import { QueueCollectionActions } from "@/components/music/QueueCollectionActions";
import { usePlayer } from "@/hooks/usePlayer";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { usePlaylists } from "@/hooks/usePlaylists";
import { useTracksByIds } from "@/hooks/useTracksByIds";
import { useFollowedArtists } from "@/hooks/useFollowedArtists";
import { useWavlakeCatalog } from "@/hooks/useWavlake";
import { isSessionMusicTrack, readHomeSessionSnapshot, writeHomeSessionSnapshot } from "@/lib/homeSession";
import { buildDailyDiscovery, readDiscoveryFeedback, DISCOVERY_FEEDBACK_EVENT, type DiscoveryFeedback } from "@/lib/dailyDiscovery";
import { digestWeekKey, dismissDigest, isDigestDismissed } from "@/lib/weeklyDigest";
import type { Track } from "@/lib/music";

const DIGEST_SIZE = 5;
const NO_TRACKS: Track[] = [];
const NO_NAMES: string[] = [];

interface WeeklyPicks {
  week: string;
  tracks: Track[];
}

function isWeeklyPicks(value: unknown): value is WeeklyPicks {
  if (!value || typeof value !== "object") return false;
  const picks = value as Record<string, unknown>;
  return typeof picks.week === "string" && Array.isArray(picks.tracks) && picks.tracks.every(isSessionMusicTrack);
}

/**
 * In-app weekly digest: five discovery picks that stay the same all week. They are built
 * once from the same sources as Discover, saved for this session, and shown until the
 * user dismisses them for the current week.
 */
export function WeeklyDigest({ candidates, isLoading, active = true, sessionScope, className, unframed = false }: { candidates: Track[]; isLoading: boolean; active?: boolean; sessionScope?: string; className?: string; /** Omit the card border and background, for pages whose header supplies the framing. */ unframed?: boolean }) {
  const player = usePlayer();
  const { user } = useCurrentUser();
  const owner = user?.pubkey ?? "anonymous";
  const storageKey = `weekly:${user?.pubkey ?? "public"}`;
  const weekKey = digestWeekKey();
  const [dismissed, setDismissed] = useState(() => isDigestDismissed(owner));
  const [feedback, setFeedback] = useState<DiscoveryFeedback>(() => readDiscoveryFeedback(owner));
  const [picksState, setPicksState] = useState<WeeklyPicks | null>(() => {
    const stored = readHomeSessionSnapshot(storageKey, isWeeklyPicks);
    return stored?.week === weekKey ? stored : null;
  });

  const playlists = usePlaylists(active, sessionScope);
  const followedArtists = useFollowedArtists(active, sessionScope);
  const wavlake = useWavlakeCatalog(undefined, active, sessionScope);
  const likedPlaylist = playlists.data?.find(playlist => playlist.isLiked);
  const likedQuery = useTracksByIds(likedPlaylist?.trackIds, active, [], sessionScope);
  const liked = likedQuery.data?.tracks ?? NO_TRACKS;
  const followed = followedArtists.data ?? NO_NAMES;
  const wavlakeTracks = useMemo(() => wavlake.data?.pages.flatMap(page => page.tracks) ?? NO_TRACKS, [wavlake.data]);
  const allCandidates = useMemo(() => [...candidates, ...wavlakeTracks], [candidates, wavlakeTracks]);
  const pending = active && (playlists.isLoading || likedQuery.isLoading || followedArtists.isLoading || wavlake.isLoading);
  // Wait until the playlists, follows, and catalog have actually loaded; otherwise the
  // week would be seeded from incomplete data.
  const ready = active && !isLoading && !pending && playlists.isSuccess && followedArtists.isSuccess && wavlake.isSuccess && (!likedPlaylist || likedQuery.isSuccess);
  const buildStarted = useRef(false);

  useEffect(() => {
    const refresh = () => setFeedback(readDiscoveryFeedback(owner));
    window.addEventListener(DISCOVERY_FEEDBACK_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(DISCOVERY_FEEDBACK_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, [owner]);

  // Build the week's picks once, when the sources have settled, then keep them.
  useEffect(() => {
    if (buildStarted.current || picksState || !ready) return;
    buildStarted.current = true;
    const [year, month, day] = weekKey.split("-").map(Number);
    const items = buildDailyDiscovery({
      candidates: allCandidates,
      liked,
      history: player.history,
      followedArtists: followed,
      feedback,
      date: new Date(year, month - 1, day),
      limit: DIGEST_SIZE,
    });
    const next: WeeklyPicks = {
      week: weekKey,
      tracks: items.map(item => item.track).filter(track => !feedback.hiddenTrackIds.includes(track.id)).slice(0, DIGEST_SIZE),
    };
    writeHomeSessionSnapshot(storageKey, next);
    setPicksState(next);
    // Snapshot the inputs once; later changes should not reshuffle this week's picks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picksState, ready, weekKey, storageKey]);

  const tracks = picksState?.week === weekKey ? picksState.tracks : NO_TRACKS;
  const loading = !picksState && active;

  if (dismissed || (!loading && tracks.length === 0)) return null;

  const dismiss = () => {
    dismissDigest(owner);
    setDismissed(true);
  };

  return (
    <section aria-labelledby="weekly-digest-heading" className={unframed ? `relative space-y-4 ${className ?? ""}` : `relative space-y-3 rounded-2xl border border-primary/30 bg-card/70 p-4 sm:p-5 ${className ?? ""}`}>
      {unframed ? (
        <HomeSectionHeader
          titleId="weekly-digest-heading"
          eyebrow="This week"
          title="Your weekly picks"
          subtitle="Five fresh finds based on what you like and follow."
          actions={
            <>
              <Button type="button" size="sm" className="rounded-full" disabled={tracks.length === 0} onClick={() => player.playQueue(tracks, 0)}>
                <Play className="size-4 fill-current" aria-hidden="true" />
                Play picks
              </Button>
              <QueueCollectionActions tracks={tracks} label="Weekly picks" />
              <Button type="button" variant="ghost" size="icon" onClick={dismiss} aria-label="Dismiss weekly picks" title="Hide until next week">
                <X className="size-4" />
              </Button>
            </>
          }
        />
      ) : (
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wider text-emerald-300">This week</p>
          <h2 id="weekly-digest-heading" className="text-xl font-bold tracking-tight">Your weekly picks</h2>
          <p className="text-sm text-muted-foreground">Five fresh finds based on what you like and follow.</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button type="button" size="sm" className="rounded-full" disabled={tracks.length === 0} onClick={() => player.playQueue(tracks, 0)}>
            <Play className="size-4 fill-current" aria-hidden="true" />
            Play picks
          </Button>
          <QueueCollectionActions tracks={tracks} label="Weekly picks" />
          <Button type="button" variant="ghost" size="icon" onClick={dismiss} aria-label="Dismiss weekly picks" title="Hide until next week">
            <X className="size-4" />
          </Button>
        </div>
      </header>
      )}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {loading
          ? Array.from({ length: DIGEST_SIZE }, (_, index) => <div key={index} className="min-w-0 space-y-2 rounded-lg p-2"><Skeleton className="aspect-square rounded-md" /><Skeleton className="h-3 w-3/4" /></div>)
          : tracks.map(track => (
            <div key={track.id} className="min-w-0">
              <TrackCard track={track} compact />
            </div>
          ))}
      </div>
    </section>
  );
}

