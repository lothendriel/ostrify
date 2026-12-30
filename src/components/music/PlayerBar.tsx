import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Shuffle,
  Repeat,
  Repeat1,
  Sparkles,
  Volume2,
  Volume1,
  VolumeX,
  AudioLines,
  Heart,
  ThumbsDown,
  TriangleAlert,
  Video,
} from "lucide-react";
import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";
import { Slider } from "@/components/ui/slider";
import { Button } from "@/components/ui/button";
import { usePlayer } from "@/hooks/usePlayer";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useActiveSeason } from "@/hooks/useActiveSeason";
import { useDndTheme } from "@/hooks/useDndTheme";
import { formatDuration, fountainShowGuid, isLocalTrack, type Track } from "@/lib/music";
import { TrackArtwork } from "./TrackArtwork";
import { AudiobookControls } from "./AudiobookControls";
import { LikeButton, PodcastEpisodeSaveButton } from "./LikeButton";
import { ArtistLink } from "./ArtistLink";
import { AddToPlaylistMenu } from "./AddToPlaylistMenu";
import { QueuePanelButton } from "./QueuePanel";
import { ShareTrackButton } from "./ShareTrackButton";
import { audioDetailPath } from "@/lib/audioDetail";
import { PlayerZapButton } from "./PlayerZapButton";
import { StreamSatsControl } from "./StreamSatsControl";
import { RadioFavoriteButton } from "./NowPlaying";
import { useTunestrPlayer } from "@/lib/tunestrPlayerContext";
import { verifyEvent } from "nostr-tools";

function SeasonalPlayIcon() {
  // Follows the active seasonal look, so a purchased or previewed Halloween theme shows the pumpkin too.
  const isOctober = useActiveSeason() === "october";

  if (isOctober) return <img src="/images/october-player-pumpkin.webp" alt="" aria-hidden="true" className="october-player-pumpkin pointer-events-none size-16 shrink-0 object-contain" />;
  return <Play className="size-5 fill-current ml-0.5" aria-hidden="true" />;
}

function PlayerPlayButton({ isPlaying, disabled, title, isValentines, isDnd, onToggle }: {
  isPlaying: boolean;
  disabled: boolean;
  title?: string;
  isValentines: boolean;
  isDnd: boolean;
  onToggle: () => void;
}) {
  return (
    <span className={cn("player-play-ring", isPlaying && "player-play-ring-active")}>
      <Button
        onClick={onToggle}
        disabled={disabled}
        title={title}
        aria-label={isPlaying ? "Pause" : "Play"}
        className="player-play-button relative z-10 size-11 rounded-full bg-foreground text-background hover:bg-foreground motion-safe:transition-transform motion-safe:hover:scale-105 disabled:opacity-40 md:size-10"
      >
        {isValentines && <>
          <Heart aria-hidden="true" className="valentines-player-fill pointer-events-none absolute inset-0 size-full" />
          <img src="/images/valentines-heart.webp" alt="" aria-hidden="true" className="valentines-player-heart pointer-events-none absolute inset-0 size-full object-contain" />
        </>}
        {isDnd && <img src="/palettes/dnd-d20.webp" alt="" aria-hidden="true" className="dnd-player-die pointer-events-none absolute inset-0 m-auto size-12" />}
        {isPlaying ? <Pause className={cn("size-5 fill-current", isDnd && "hidden")} /> : isDnd ? null : <SeasonalPlayIcon />}
      </Button>
    </span>
  );
}

function PodcastShowLink({ track }: { track: Track }) {
  const fountainGuid = fountainShowGuid(track.showId);
  const podcastIndexShowId = track.showId && /^podcast-index:\d{1,12}$/.test(track.showId) ? track.showId : undefined;
  let to: string;

  if (fountainGuid) {
    to = `/podcasts/fountain/${encodeURIComponent(fountainGuid)}`;
  } else if (podcastIndexShowId) {
    to = `/podcasts?source=directory&show=${encodeURIComponent(podcastIndexShowId)}`;
  } else {
    to = /^[0-9a-f]{64}$/i.test(track.pubkey) ? `/podcasts/show/${track.pubkey.toLowerCase()}` : "/podcasts";
  }

  return <Link to={to} className="hover:text-foreground hover:underline focus-visible:underline" title="Open this podcast show">{track.artist || "Podcast show"}</Link>;
}


export function PlayerBar({ onQueueToggle, queueOpen = false, nowPlayingOpen, onNowPlayingToggle, videoExpanded = false }: { onQueueToggle: () => void; queueOpen?: boolean; nowPlayingOpen: boolean; onNowPlayingToggle: () => void; videoExpanded?: boolean }) {
  const player = usePlayer();
  const tunestrPlayer = useTunestrPlayer();
  // Follows the active seasonal look, so a purchased or previewed Valentine's theme shows the heart too.
  const isValentines = useActiveSeason() === "valentines";
  const isDnd = useDndTheme();
  const isMobile = useIsMobile();
  const { current } = player;
  const audioOnlyStream = tunestrPlayer.audioOnly && tunestrPlayer.stream && tunestrPlayer.stream.format !== 'odysee'
    ? tunestrPlayer.stream
    : null;
  const isRadio = current?.source === 'radio-browser';
  const isLocal = isLocalTrack(current);
  const canGoNext = !isRadio && !!current && (player.index < player.queue.length - 1 || player.repeat === "all" || (player.shuffle && player.queue.length > 1));

  const isSilent = player.muted || player.volume === 0;
  const VolumeIcon = isSilent ? VolumeX : player.volume < 0.5 ? Volume1 : Volume2;
  const compactArtist = current
    ? isLocal
      ? current.artist || 'Local file'
      : isRadio
        ? current.artist || 'Live radio'
        : current.kind === 'podcast'
          ? current.artist || 'Podcast show'
          : current.artist || (current.kind === 'audiobook' ? 'Audiobook' : 'Unknown artist')
    : '';

  return (
    <footer className="ostrify-player relative flex h-16 shrink-0 items-center gap-1 border-t px-3 md:h-24 md:justify-center md:gap-3 md:px-5 md:py-0">
      {/* Track identity: compact phone row plus the full layout from md up */}
      <div className={cn("flex min-w-0 flex-1 items-center gap-1 md:flex-initial md:w-[30%] md:max-w-xs md:gap-3", current?.kind === "audiobook" && "md:max-w-md")}>
        {!isMobile && <div className="hidden min-w-0 flex-1 items-center gap-3 md:flex">
          {current ? (
            <>
              <TrackArtwork track={current} className="size-10 shrink-0 md:size-14" />
              <div className="min-w-0 flex-1 overflow-hidden">
                <span className="mb-1 hidden text-[10px] font-bold uppercase tracking-[0.16em] text-brand-violet md:block">{player.videoActive ? "Audio paused · video open" : player.isPlaying ? "Now playing" : "Ready to play"}</span>
                {isLocal
                  ? <span className="block min-w-0 truncate text-ellipsis text-xs font-medium md:text-sm" title={current.title}>{current.title}</span>
                  : <Link to={isRadio ? '/radio' : audioDetailPath(current)} className="block min-w-0 truncate text-ellipsis text-xs font-medium hover:underline md:text-sm" aria-label={isRadio ? `Radio: ${current.title}` : `View details for ${current.title}`} title={current.title}>{current.title}</Link>}
                <div className="truncate text-[11px] text-muted-foreground md:text-xs">
                  {isLocal ? <span>{current.artist || 'Local file'}</span> : isRadio ? <span>{current.artist || 'Live radio'}</span> : current.kind === "podcast" ? <PodcastShowLink track={current} /> : <ArtistLink pubkey={current.pubkey} artistId={current.artistId} artistPubkey={current.artistPubkey} podcastIndexFeedId={current.source === 'podcast-index' && current.kind === 'music' ? current.podcastIndexFeedId : undefined} podcastIndexEpisodeId={current.source === 'podcast-index' && current.kind === 'music' && !current.podcastIndexFeedId ? current.podcastIndexEpisodeId ?? Number(/^podcast-index:episode:id:([1-9]\d{0,11})$/.exec(current.id)?.[1]) : undefined} fallbackName={current.artist} isUnverifiedArtist={!!current.event && !!current.artist} />}
                  {player.playbackError && <span role="status" className="ml-2 text-destructive" title={player.playbackError}>{player.playbackError}</span>}
                </div>
              </div>
              {isRadio && <RadioFavoriteButton track={current} className="shrink-0" />}
              {current.kind === 'audiobook' && <AudiobookControls />}
              {current.kind === 'music' && current.source !== 'tunestr' && !isRadio && !isLocal && <div className="hidden items-center md:flex">
                <LikeButton trackId={current.id} size={16} />
                {player.recommendedQueueIndexes.has(player.index) && <Button type="button" variant="ghost" size="icon" aria-label={`Not for me: skip ${current.title}`} title="Not for me — skip this recommendation" onClick={() => player.dismissRecommendation(player.index)} className="size-8 shrink-0 text-muted-foreground hover:text-destructive"><ThumbsDown className="size-4" /></Button>}
              </div>}
              {current.kind === 'podcast' && <div className="hidden items-center md:flex">
                <PodcastEpisodeSaveButton track={current} size={16} />
                {current.source !== 'librivox' && current.source !== 'fountain' && <AddToPlaylistMenu trackId={current.id} />}
              </div>}
            </>
          ) : (
            <div className="text-xs text-muted-foreground md:text-sm">Nothing playing</div>
          )}
        </div>}

        <div className="relative flex min-w-0 flex-1 items-center md:hidden">
          {current ? (
            <button
              type="button"
              onClick={onNowPlayingToggle}
              disabled={!current || videoExpanded}
              aria-label={`Open listening room for ${current.title}`}
              className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            >
              <TrackArtwork track={current} className="size-10 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-medium">{current.title}</span>
                <span className="block truncate text-[11px] text-muted-foreground">{compactArtist}</span>
              </span>
            </button>
          ) : (
            <div className="min-w-0 flex-1 text-xs text-muted-foreground">Nothing playing</div>
          )}
          <span
            role="status"
            aria-label={player.playbackError || undefined}
            title={player.playbackError || undefined}
            className={cn(
              "pointer-events-none absolute bottom-0 left-7",
              player.playbackError && "inline-flex size-5 items-center justify-center rounded-full bg-background text-destructive shadow-sm",
            )}
          >
            {player.playbackError && <>
              <TriangleAlert className="size-4" aria-hidden="true" />
              <span className="sr-only">{player.playbackError}</span>
            </>}
          </span>
        </div>

        {current && !isLocal && <PlayerZapButton key={current.id} track={current} streamingSats className="hidden md:inline-flex" />}
        {audioOnlyStream?.event && verifyEvent(audioOnlyStream.event) && (
          <div className="flex shrink-0 items-center empty:hidden [&>button]:min-h-11 [&>button]:min-w-11 md:[&>button]:min-h-0 md:[&>button]:min-w-0">
            <StreamSatsControl stream={audioOnlyStream} minimized={false} />
          </div>
        )}
        {tunestrPlayer.audioOnly && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={tunestrPlayer.returnToVideo}
            aria-label="Back to video"
            title="Return to the live video player"
            className="h-8 shrink-0 gap-1 px-2 max-md:h-11 max-md:w-11 max-md:justify-center max-md:px-0"
          >
            <Video className="size-4" />
            <span className="hidden md:inline">Back to video</span>
          </Button>
        )}
        <div className="flex shrink-0 items-center gap-1 md:hidden">
          {current && !isLocal && !isRadio && current.kind === "music" && current.source !== "tunestr" && (
            <LikeButton trackId={current.id} size={20} className="size-11" />
          )}
          {current && !isLocal && !isRadio && current.kind === "podcast" && (
            <PodcastEpisodeSaveButton track={current} size={20} className="size-11" />
          )}
          <PlayerPlayButton
            isPlaying={player.isPlaying}
            disabled={!current || player.videoActive}
            title={player.videoActive ? "Close the video player to resume audio" : undefined}
            isValentines={isValentines}
            isDnd={isDnd}
            onToggle={player.togglePlay}
          />
          {isSilent && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={player.toggleMute}
              aria-label="Unmute audio"
              title="Unmute audio"
              className="size-11 rounded-full text-muted-foreground hover:text-foreground"
            >
              <VolumeX className="size-5" aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>

      {player.videoActive && <span role="status" className="sr-only">Audio playback is paused while a video is open. Close the video to resume audio.</span>}
      {/* Controls */}
      <div className="hidden min-h-0 w-full min-w-0 flex-1 flex-col items-center gap-1 md:flex">
        <div className="flex shrink-0 items-center gap-1 md:gap-2">
          <Button
            variant="ghost"
            size="icon"
            onClick={player.cycleShuffleSmart}
            disabled={isRadio || player.videoActive}
            aria-label={player.shuffle ? "Shuffle on" : player.smartShuffle ? "Smart Shuffle on" : "Shuffle and Smart Shuffle off"}
            aria-pressed={player.shuffle || player.smartShuffle}
            title={player.shuffle ? "Shuffle on — click for Smart Shuffle" : player.smartShuffle ? "Smart Shuffle on — click to turn off" : "Shuffle and Smart Shuffle off — click to shuffle"}
            className={cn("rounded-full size-8 hidden md:inline-flex", player.shuffle || player.smartShuffle ? "text-primary" : "text-muted-foreground")}
          >
            {player.smartShuffle ? <Sparkles className="size-4" /> : <Shuffle className="size-4" />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={player.previous}
            disabled={!current || isRadio || player.videoActive}
            aria-label="Previous"
            className="rounded-full size-10 text-muted-foreground hover:text-foreground md:size-8"
          >
            <SkipBack className="size-5 fill-current" />
          </Button>
          <PlayerPlayButton
            isPlaying={player.isPlaying}
            disabled={!current || player.videoActive}
            title={player.videoActive ? "Close the video player to resume audio" : undefined}
            isValentines={isValentines}
            isDnd={isDnd}
            onToggle={player.togglePlay}
          />
          <Button
            variant="ghost"
            size="icon"
            onClick={player.next}
            disabled={!canGoNext || player.videoActive}
            aria-label="Next"
            title={canGoNext ? "Next track" : player.smartShuffle && current?.kind === "music" ? "Smart Shuffle adds recommendations to the queue" : "No next track in the queue"}
            className="rounded-full size-10 text-muted-foreground hover:text-foreground md:size-8"
          >
            <SkipForward className="size-5 fill-current" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={player.cycleRepeat}
            disabled={isRadio || player.videoActive}
            aria-label={`Repeat: ${player.repeat}`}
            className={cn("rounded-full size-8 hidden md:inline-flex", player.repeat !== "off" ? "text-primary" : "text-muted-foreground")}
          >
            {player.repeat === "one" ? <Repeat1 className="size-4" /> : <Repeat className="size-4" />}
          </Button>
        </div>

        {/* Seek bar */}
        {isRadio ? <div className="flex w-full max-w-xl items-center justify-center gap-2 text-xs font-semibold uppercase tracking-wider text-primary"><span className="size-2 rounded-full bg-red-500" /> Live radio</div> : <div className="flex items-center gap-2 w-full max-w-xl">
          <span className="text-[11px] text-muted-foreground tabular-nums w-10 text-right">
            {formatDuration(player.progress)}
          </span>
          <Slider
            value={[player.duration ? (player.progress / player.duration) * 100 : 0]}
            max={100}
            step={0.1}
            onValueChange={([v]) => {
              if (player.duration) player.seek((v / 100) * player.duration);
            }}
            aria-label="Seek"
            disabled={player.videoActive}
            className="flex-1"
          />
          <span className="text-[11px] text-muted-foreground tabular-nums w-10">
            {formatDuration(player.duration)}
          </span>
        </div>}
      </div>

      {/* Queue and volume */}
      <div className="hidden shrink-0 items-center gap-1 md:flex md:gap-2 md:w-[20%] md:max-w-[12rem] md:justify-end">
        <Button variant="ghost" size="icon" onClick={onNowPlayingToggle} disabled={!current || videoExpanded} aria-label={nowPlayingOpen ? "Close listening room" : "Open listening room"} aria-pressed={nowPlayingOpen} title="Listening room" className={cn("size-8 rounded-full", nowPlayingOpen ? "text-primary" : "text-muted-foreground")}><AudioLines className="size-4" /></Button>
        {!isLocal && <ShareTrackButton track={current} />}
        <QueuePanelButton queueLength={player.index >= 0 ? player.queue.length - player.index - 1 : player.queue.length} open={queueOpen} onClick={onQueueToggle} />
        <div className="hidden md:flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon"
            onClick={player.toggleMute}
            aria-label={isSilent ? "Unmute" : "Mute"}
            title="Mute or unmute Ostrify audio and supported video"
            className="rounded-full size-8 text-muted-foreground hover:text-foreground"
          >
            <VolumeIcon className="size-4" />
          </Button>
          <Slider
            value={[player.muted ? 0 : player.volume * 100]}
            max={100}
            onValueChange={([v]) => player.setVolume(v / 100)}
            aria-label="Global volume"
            className="w-24"
          />
        </div>
      </div>
    </footer>
  );
}
