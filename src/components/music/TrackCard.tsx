import { AudioLines, Play, Pause } from "lucide-react";
import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";
import { fountainShowGuid, isLocalTrack, type Track } from "@/lib/music";
import { usePlayer } from "@/hooks/usePlayer";
import { TrackArtwork } from "./TrackArtwork";
import { ArtistLink } from "./ArtistLink";
import { QueueActionsMenu } from "./QueueActionsMenu";
import { AddToPlaylistMenu } from "./AddToPlaylistMenu";
import { LikeButton, PodcastEpisodeSaveButton } from "./LikeButton";
import { PlayerZapButton } from "./PlayerZapButton";
import { audioDetailPath } from "@/lib/audioDetail";

interface TrackCardProps {
  track: Track;
  showPlaylistAction?: boolean;
  showLikeAction?: boolean;
  compact?: boolean;
}

export function TrackCard({ track, showPlaylistAction = false, showLikeAction = false, compact = false }: TrackCardProps) {
  const player = usePlayer();
  const isCurrent = player.current?.id === track.id;
  const isPlaying = isCurrent && player.isPlaying;
  const isLocal = isLocalTrack(track);
  const fountainGuid = track.source === "fountain" ? fountainShowGuid(track.showId) : undefined;
  const formatLabel = track.source === "radio-browser" ? "Radio" : track.kind === "podcast" ? "Podcast" : track.kind === "audiobook" ? "Audiobook" : "Music";

  const handlePlay = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isCurrent) {
      player.togglePlay();
    } else {
      player.playTrack(track);
    }
  };

  return (
    <div data-playing={isPlaying} className={cn("ostrify-audio-card group relative min-w-0 max-w-full rounded-xl", compact ? "p-2" : "p-3")}>
      <button type="button" onClick={handlePlay} aria-label={`${isPlaying ? "Pause" : "Play"} ${track.title}`} title={`${isPlaying ? "Pause" : "Play"} ${track.title}`} className="group/play block w-full cursor-pointer rounded-lg text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
        <div className={cn("relative", compact ? "mb-2" : "mb-3")}>
          <TrackArtwork track={track} className="w-full aspect-square" rounded="rounded-lg" />
          <span className="ostrify-card-label">{formatLabel}</span>
          {isPlaying && <span className="absolute bottom-2 left-2 flex items-center gap-1 rounded-full bg-black/85 px-2 py-1 text-[10px] font-semibold leading-none text-white"><AudioLines aria-hidden="true" className="size-3 text-emerald-300" /> Playing</span>}
          <span
            aria-hidden="true"
            className={cn(
              "absolute bottom-2 right-2 flex items-center justify-center rounded-full bg-primary text-primary-foreground shadow-xl",
              compact ? "size-8" : "size-12",
              "motion-safe:transition-all motion-safe:duration-200",
              isPlaying
                ? "translate-y-0 opacity-100"
                : "translate-y-2 opacity-0 group-hover/play:translate-y-0 group-hover/play:opacity-100 group-focus-visible/play:translate-y-0 group-focus-visible/play:opacity-100",
            )}
          >
            {isPlaying ? <Pause className={cn("fill-current", compact ? "size-4" : "size-5")} /> : <Play className={cn("ml-0.5 fill-current", compact ? "size-4" : "size-5")} />}
          </span>
        </div>
      </button>
      {isLocal
        ? <span className={cn("mb-0.5 block truncate font-semibold", compact && "text-sm")} title={track.title}>{track.title}</span>
        : <Link to={audioDetailPath(track)} onClick={event => event.stopPropagation()} className={cn("mb-0.5 block truncate font-semibold hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary", compact && "text-sm")} title={`View details for ${track.title}`}>
          {track.title}
        </Link>}
      <div className={cn("flex items-center justify-between gap-2", compact && "text-xs")}>
        <div className={cn("min-w-0 truncate text-sm text-muted-foreground", compact && "text-xs")}>
          {isLocal ? <span>{track.artist || "Local file"}</span> : fountainGuid ? <Link to={`/podcasts/fountain/${encodeURIComponent(fountainGuid)}`} onClick={event => event.stopPropagation()} className="hover:text-foreground hover:underline focus-visible:underline">{track.artist || "Fountain show"}</Link> : <ArtistLink pubkey={track.pubkey} artistId={track.artistId} artistPubkey={track.artistPubkey} podcastIndexFeedId={track.source === 'podcast-index' && track.kind === 'music' ? track.podcastIndexFeedId : undefined} fallbackName={track.artist} isUnverifiedArtist={!!track.event && !!track.artist} />}
        </div>
        {!isLocal && showLikeAction && (track.kind === 'podcast' ? <PodcastEpisodeSaveButton track={track} size={18} /> : <LikeButton trackId={track.id} size={18} />)}
        {!isLocal && track.source !== 'librivox' && track.source !== 'gutenberg' && track.source !== 'radio-browser' && <PlayerZapButton track={track} className="size-7" iconClassName="size-4" />}
        {!isLocal && showPlaylistAction && <AddToPlaylistMenu trackId={track.id} />}
        {track.source !== 'tunestr' && <QueueActionsMenu track={track} />}
      </div>
    </div>
  );
}
