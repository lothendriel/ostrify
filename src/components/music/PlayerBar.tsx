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
  Moon,
  MoreHorizontal,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";
import { Slider } from "@/components/ui/slider";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { usePlayer } from "@/hooks/usePlayer";
import { useActiveSeason } from "@/hooks/useActiveSeason";
import { useDndTheme } from "@/hooks/useDndTheme";
import { formatDuration, fountainShowGuid, type Track } from "@/lib/music";
import { TrackArtwork } from "./TrackArtwork";
import { LikeButton, PodcastEpisodeSaveButton } from "./LikeButton";
import { ArtistLink } from "./ArtistLink";
import { AddToPlaylistMenu } from "./AddToPlaylistMenu";
import { QueuePanelButton } from "./QueuePanel";
import { ShareTrackButton } from "./ShareTrackButton";
import { audioDetailPath } from "@/lib/audioDetail";
import { PlayerZapButton } from "./PlayerZapButton";
import { RadioFavoriteButton } from "./NowPlaying";

function SeasonalPlayIcon() {
  // Follows the active seasonal look, so a purchased or previewed Halloween theme shows the pumpkin too.
  const isOctober = useActiveSeason() === "october";

  if (isOctober) return <img src="/images/october-player-pumpkin.webp" alt="" aria-hidden="true" className="october-player-pumpkin pointer-events-none size-16 shrink-0 object-contain" />;
  return <Play className="size-5 fill-current ml-0.5" aria-hidden="true" />;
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

function AudiobookControls() {
  const { audiobookSpeed, setAudiobookSpeed, sleepTimer, setSleepTimer, videoActive } = usePlayer();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (sleepTimer?.type !== "deadline") return;
    const update = () => setNow(Date.now());
    update();
    const interval = window.setInterval(update, 10_000);
    return () => window.clearInterval(interval);
  }, [sleepTimer]);
  const remaining = sleepTimer?.type === "deadline" ? Math.max(1, Math.ceil((sleepTimer.endsAt - now) / 60_000)) : 0;
  const timerStatus = sleepTimer?.type === "chapter" ? "End of chapter" : sleepTimer ? `${remaining} min remaining` : "Off";

  return <div className="flex shrink-0 items-center gap-0.5">
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" disabled={videoActive} aria-label={`Sleep timer: ${timerStatus}`} title={`Sleep timer: ${timerStatus}`} className={cn("size-8 rounded-full", sleepTimer ? "text-primary" : "text-muted-foreground")}><Moon className="size-4" />{sleepTimer && <span className="absolute mt-5 ml-5 size-1.5 rounded-full bg-primary" />}</Button></DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" className="w-48">
        <DropdownMenuLabel>Sleep timer</DropdownMenuLabel>
        <p className="px-2 pb-2 text-xs text-muted-foreground">{sleepTimer ? timerStatus : "Pause after…"}</p>
        {[15, 30, 45, 60].map(minutes => <DropdownMenuItem key={minutes} onSelect={() => setSleepTimer(minutes)}>{minutes} minutes</DropdownMenuItem>)}
        <DropdownMenuItem onSelect={() => setSleepTimer("chapter")}>End of chapter</DropdownMenuItem>
        {sleepTimer && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => setSleepTimer(null)}>Turn timer off</DropdownMenuItem></>}
      </DropdownMenuContent>
    </DropdownMenu>
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" disabled={videoActive} aria-label={`Audiobook playback speed: ${audiobookSpeed}×`} title="Audiobook playback speed" className="h-8 min-w-9 rounded-full px-1 text-xs font-semibold tabular-nums text-muted-foreground">{audiobookSpeed}×</Button></DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" className="w-44">
        <DropdownMenuLabel>Playback speed</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={String(audiobookSpeed)} onValueChange={value => setAudiobookSpeed(Number(value))}>
          {[0.75, 1, 1.25, 1.5, 1.75, 2].map(speed => <DropdownMenuRadioItem key={speed} value={String(speed)}>{speed}×{speed === 1 ? " (Normal)" : ""}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  </div>;
}

export function PlayerBar({ onQueueToggle, queueOpen = false, nowPlayingOpen, onNowPlayingToggle, videoExpanded = false }: { onQueueToggle: () => void; queueOpen?: boolean; nowPlayingOpen: boolean; onNowPlayingToggle: () => void; videoExpanded?: boolean }) {
  const player = usePlayer();
  // Follows the active seasonal look, so a purchased or previewed Valentine's theme shows the heart too.
  const isValentines = useActiveSeason() === "valentines";
  const isDnd = useDndTheme();
  const { current } = player;
  const isRadio = current?.source === 'radio-browser';
  const canGoNext = !isRadio && !!current && (player.index < player.queue.length - 1 || player.repeat === "all" || (player.shuffle && player.queue.length > 1));

  const VolumeIcon = player.muted || player.volume === 0 ? VolumeX : player.volume < 0.5 ? Volume1 : Volume2;

  return (
    <footer className="ostrify-player relative flex h-28 shrink-0 flex-col justify-center gap-1 border-t px-3 py-2 sm:h-24 sm:flex-row sm:items-center sm:gap-3 sm:px-5 sm:py-0">
      {/* Track identity and compact mobile actions */}
      <div className={cn("flex w-full min-w-0 items-center gap-2 sm:w-[30%] sm:max-w-xs sm:gap-3", current?.kind === "audiobook" && "sm:max-w-md")}>
        <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
          {current ? (
            <>
              <TrackArtwork track={current} className="size-10 shrink-0 sm:size-14" />
              <div className="min-w-0 flex-1 overflow-hidden">
                <span className="mb-1 hidden text-[10px] font-bold uppercase tracking-[0.16em] text-brand-violet sm:block">{player.videoActive ? "Audio paused · video open" : player.isPlaying ? "Now playing" : "Ready to play"}</span>
                <Link to={isRadio ? '/radio' : audioDetailPath(current)} className="block min-w-0 truncate text-ellipsis text-xs font-medium hover:underline sm:text-sm" aria-label={isRadio ? `Radio: ${current.title}` : `View details for ${current.title}`} title={current.title}>{current.title}</Link>
                <div className="truncate text-[11px] text-muted-foreground sm:text-xs">
                  {isRadio ? <span>{current.artist || 'Live radio'}</span> : current.kind === "podcast" ? <PodcastShowLink track={current} /> : <ArtistLink pubkey={current.pubkey} artistId={current.artistId} artistPubkey={current.artistPubkey} podcastIndexFeedId={current.source === 'podcast-index' && current.kind === 'music' ? current.podcastIndexFeedId : undefined} podcastIndexEpisodeId={current.source === 'podcast-index' && current.kind === 'music' && !current.podcastIndexFeedId ? current.podcastIndexEpisodeId ?? Number(/^podcast-index:episode:id:([1-9]\d{0,11})$/.exec(current.id)?.[1]) : undefined} fallbackName={current.artist} isUnverifiedArtist={!!current.event && !!current.artist} />}
                  {player.playbackError && <span role="status" className="ml-2 text-destructive" title={player.playbackError}>{player.playbackError}</span>}
                </div>
              </div>
              {isRadio && <RadioFavoriteButton track={current} className="shrink-0" />}
              {current.kind === 'audiobook' && <AudiobookControls />}
              {current.kind === 'music' && current.source !== 'tunestr' && !isRadio && <div className="hidden sm:flex items-center">
                <LikeButton trackId={current.id} size={16} />
              </div>}
              {current.kind === 'podcast' && <div className="hidden sm:flex items-center">
                <PodcastEpisodeSaveButton track={current} size={16} />
                {current.source !== 'librivox' && current.source !== 'fountain' && <AddToPlaylistMenu trackId={current.id} />}
              </div>}
            </>
          ) : (
            <div className="text-xs text-muted-foreground sm:text-sm">Nothing playing</div>
          )}
        </div>
        {current && <PlayerZapButton key={current.id} track={current} />}
        <div className="flex shrink-0 items-center gap-1 sm:hidden">
          <Button variant="ghost" size="icon" onClick={onNowPlayingToggle} disabled={!current || videoExpanded} aria-label={nowPlayingOpen ? "Close listening room" : "Open listening room"} aria-pressed={nowPlayingOpen} title="Listening room" className={cn("size-8 rounded-full", nowPlayingOpen ? "text-primary" : "text-muted-foreground")}><AudioLines className="size-4" /></Button>
          {current?.kind === 'audiobook' ? <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label="More playback options" className="size-8 rounded-full text-muted-foreground"><MoreHorizontal className="size-4" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="end">
              <DropdownMenuItem disabled={player.videoActive} onSelect={player.cycleShuffleAutoplay}>{player.shuffle ? "Shuffle on" : player.autoplay ? "Autoplay on" : "Shuffle and autoplay off"}</DropdownMenuItem>
              <DropdownMenuItem disabled={player.videoActive} onSelect={player.cycleRepeat}>Repeat: {player.repeat}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu> : <>
          <Button
            variant="ghost"
            size="icon"
            onClick={player.cycleShuffleAutoplay}
            disabled={isRadio || player.videoActive}
            aria-label={player.shuffle ? "Shuffle on" : player.autoplay ? "Autoplay similar music on" : "Shuffle and autoplay off"}
            aria-pressed={player.shuffle || player.autoplay}
            title={player.shuffle ? "Shuffle on — click for autoplay" : player.autoplay ? "Autoplay on — click to turn off" : "Shuffle and autoplay off — click to shuffle"}
            className={cn("size-8 rounded-full", player.shuffle || player.autoplay ? "text-primary" : "text-muted-foreground")}
          >
            {player.autoplay ? <Sparkles className="size-4" /> : <Shuffle className="size-4" />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={player.cycleRepeat}
            disabled={isRadio || player.videoActive}
            aria-label={`Repeat: ${player.repeat}`}
            aria-pressed={player.repeat !== "off"}
            title={player.repeat === "off" ? "Repeat off — click to repeat queue" : player.repeat === "all" ? "Repeat queue — click to repeat current track" : "Repeat current track — click to turn off"}
            className={cn("size-8 rounded-full", player.repeat !== "off" ? "text-primary" : "text-muted-foreground")}
          >
            {player.repeat === "one" ? <Repeat1 className="size-4" /> : <Repeat className="size-4" />}
          </Button>
          </>}
          <ShareTrackButton track={current} />
          <QueuePanelButton queueLength={player.index >= 0 ? player.queue.length - player.index - 1 : player.queue.length} open={queueOpen} onClick={onQueueToggle} />
        </div>
      </div>

      {player.videoActive && <span role="status" className="sr-only">Audio playback is paused while a video is open. Close the video to resume audio.</span>}
      {/* Controls */}
      <div className="flex min-h-0 w-full min-w-0 flex-1 flex-row items-center gap-2 sm:flex-col sm:items-center sm:gap-1">
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <Button
            variant="ghost"
            size="icon"
            onClick={player.cycleShuffleAutoplay}
            disabled={isRadio || player.videoActive}
            aria-label={player.shuffle ? "Shuffle on" : player.autoplay ? "Autoplay similar music on" : "Shuffle and autoplay off"}
            aria-pressed={player.shuffle || player.autoplay}
            title={player.shuffle ? "Shuffle on — click for autoplay" : player.autoplay ? "Autoplay on — click to turn off" : "Shuffle and autoplay off — click to shuffle"}
            className={cn("rounded-full size-8 hidden sm:inline-flex", player.shuffle || player.autoplay ? "text-primary" : "text-muted-foreground")}
          >
            {player.autoplay ? <Sparkles className="size-4" /> : <Shuffle className="size-4" />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={player.previous}
            disabled={!current || isRadio || player.videoActive}
            aria-label="Previous"
            className="rounded-full size-10 text-muted-foreground hover:text-foreground sm:size-8"
          >
            <SkipBack className="size-5 fill-current" />
          </Button>
          <span className={cn("player-play-ring", player.isPlaying && "player-play-ring-active")}>
            <Button
              onClick={player.togglePlay}
              disabled={!current || player.videoActive}
              title={player.videoActive ? "Close the video player to resume audio" : undefined}
              aria-label={player.isPlaying ? "Pause" : "Play"}
              className="player-play-button relative z-10 size-10 rounded-full bg-foreground text-background hover:bg-foreground motion-safe:transition-transform motion-safe:hover:scale-105 disabled:opacity-40 sm:size-10"
            >
              {isValentines && <>
                <Heart aria-hidden="true" className="valentines-player-fill pointer-events-none absolute inset-0 size-full" />
                <img src="/images/valentines-heart.webp" alt="" aria-hidden="true" className="valentines-player-heart pointer-events-none absolute inset-0 size-full object-contain" />
              </>}
              {isDnd && <img src="/palettes/dnd-d20.png" alt="" aria-hidden="true" className="dnd-player-die pointer-events-none absolute inset-0 m-auto size-12" />}
              {player.isPlaying ? <Pause className={cn("size-5 fill-current", isDnd && "hidden")} /> : isDnd ? null : <SeasonalPlayIcon />}
            </Button>
          </span>
          <Button
            variant="ghost"
            size="icon"
            onClick={player.next}
            disabled={!canGoNext || player.videoActive}
            aria-label="Next"
            title={canGoNext ? "Next track" : player.autoplay && current?.kind === "music" ? "Similar music can start automatically when this track ends" : "No next track in the queue"}
            className="rounded-full size-10 text-muted-foreground hover:text-foreground sm:size-8"
          >
            <SkipForward className="size-5 fill-current" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={player.cycleRepeat}
            disabled={isRadio || player.videoActive}
            aria-label={`Repeat: ${player.repeat}`}
            className={cn("rounded-full size-8 hidden sm:inline-flex", player.repeat !== "off" ? "text-primary" : "text-muted-foreground")}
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
      <div className="hidden shrink-0 items-center gap-1 sm:flex sm:gap-2 md:w-[20%] md:max-w-[12rem] md:justify-end">
        <Button variant="ghost" size="icon" onClick={onNowPlayingToggle} disabled={!current || videoExpanded} aria-label={nowPlayingOpen ? "Close listening room" : "Open listening room"} aria-pressed={nowPlayingOpen} title="Listening room" className={cn("size-8 rounded-full", nowPlayingOpen ? "text-primary" : "text-muted-foreground")}><AudioLines className="size-4" /></Button>
        <ShareTrackButton track={current} />
        <QueuePanelButton queueLength={player.index >= 0 ? player.queue.length - player.index - 1 : player.queue.length} open={queueOpen} onClick={onQueueToggle} />
        <div className="hidden md:flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon"
            onClick={player.toggleMute}
            aria-label={player.muted ? "Unmute" : "Mute"}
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
