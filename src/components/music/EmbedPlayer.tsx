import { useMemo } from 'react';
import { AudioLines, ExternalLink, LoaderCircle, Pause, Play, SkipBack, SkipForward } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { TrackArtwork } from '@/components/music/TrackArtwork';
import { useEmbedAudio } from '@/hooks/useEmbedAudio';
import { formatDuration, type Track } from '@/lib/music';
import { cn } from '@/lib/utils';

const OSTRIFY_LINK_CLASS = 'inline-flex shrink-0 items-center gap-1 rounded text-[11px] font-semibold text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const formatted = formatDuration(seconds);
  return formatted === '--:--' ? '0:00' : formatted;
}

function OstrifyLink({ href }: { href: string }) {
  return <a href={href} target="_blank" rel="noopener noreferrer" className={OSTRIFY_LINK_CLASS} aria-label="Open on Ostrify">
    Ostrify <ExternalLink className="size-3" aria-hidden="true" />
  </a>;
}

function SeekControl({ progress, duration, onSeek, className }: {
  progress: number;
  duration: number;
  onSeek: (seconds: number) => void;
  className?: string;
}) {
  const seekable = Number.isFinite(duration) && duration > 0;
  const max = seekable ? duration : 1;
  return <div className={cn('flex min-w-0 items-center gap-2', className)}>
    <span className="w-8 shrink-0 text-right text-[10px] tabular-nums text-muted-foreground">{formatClock(progress)}</span>
    <input
      type="range"
      min={0}
      max={max}
      step={0.1}
      value={Math.min(Math.max(progress, 0), max)}
      onChange={event => onSeek(Number(event.target.value))}
      disabled={!seekable}
      aria-label="Seek"
      className="h-1.5 min-w-0 flex-1 cursor-pointer accent-primary disabled:cursor-default disabled:opacity-50"
    />
    <span className="w-9 shrink-0 text-[10px] tabular-nums text-muted-foreground">{seekable ? formatClock(duration) : '--:--'}</span>
  </div>;
}

function PlayButton({ isPlaying, isLoading, onClick, className }: {
  isPlaying: boolean;
  isLoading: boolean;
  onClick: () => void;
  className?: string;
}) {
  return <Button
    type="button"
    size="icon"
    onClick={onClick}
    aria-label={isPlaying ? 'Pause' : 'Play'}
    title={isPlaying ? 'Pause' : 'Play'}
    className={cn('shrink-0 rounded-full bg-primary text-primary-foreground hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary', className)}
  >
    {isLoading && isPlaying
      ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
      : isPlaying
        ? <Pause className="size-4 fill-current" aria-hidden="true" />
        : <Play className="size-4 translate-x-px fill-current" aria-hidden="true" />}
  </Button>;
}

function PlaybackError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <p role="status" className="flex min-w-0 items-center gap-2 text-[11px] leading-tight text-destructive">
    <span className="min-w-0 flex-1 truncate">{message}</span>
    <button type="button" onClick={onRetry} className="shrink-0 font-semibold underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">Retry</button>
  </p>;
}

/** Compact 160px single-track embed player. */
export function EmbedTrackPlayer({ track, openHref }: { track: Track; openHref: string }) {
  const tracks = useMemo(() => [track], [track]);
  const audio = useEmbedAudio(tracks);

  return <div className="flex h-svh w-full items-center gap-3 overflow-hidden bg-card p-3 text-card-foreground sm:gap-4 sm:p-4">
    <audio ref={audio.audioRef} className="hidden" preload="metadata" />
    <TrackArtwork track={track} className="size-20 rounded-lg sm:size-24" priority />
    <div className="flex min-w-0 flex-1 flex-col justify-center gap-1.5">
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-bold leading-tight sm:text-base" title={track.title}>{track.title}</p>
          <p className="truncate text-xs text-muted-foreground sm:text-sm" title={track.artist}>{track.artist || 'Unknown artist'}</p>
        </div>
        <OstrifyLink href={openHref} />
      </div>
      <div className="flex min-w-0 items-center gap-2 sm:gap-3">
        <PlayButton isPlaying={audio.isPlaying} isLoading={audio.isLoading} onClick={audio.togglePlay} className="size-10" />
        <SeekControl progress={audio.progress} duration={audio.duration} onSeek={audio.seek} className="min-w-0 flex-1" />
      </div>
      {audio.error && <PlaybackError message={audio.error} onRetry={audio.retry} />}
    </div>
  </div>;
}

/** Scrollable playlist/album embed player with a persistent transport bar. */
export function EmbedCollectionPlayer({ kind, title, creator, image, tracks, openHref }: {
  kind: 'Playlist' | 'Album';
  title: string;
  creator?: string;
  image?: string;
  tracks: Track[];
  openHref: string;
}) {
  const audio = useEmbedAudio(tracks);
  const current = audio.current;
  const cover = useMemo(() => ({ id: `embed-cover:${title}`, title, kind: 'music' as const, image }), [image, title]);

  return <div className="flex h-svh w-full flex-col overflow-hidden bg-card text-card-foreground">
    <audio ref={audio.audioRef} className="hidden" preload="metadata" />
    <header className="flex shrink-0 items-center gap-3 border-b border-border/60 p-3 sm:p-4">
      <TrackArtwork track={cover} className="size-16 rounded-lg" priority />
      <div className="min-w-0 flex-1">
        <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-brand-violet">{kind}</p>
        <h1 className="truncate text-base font-bold leading-tight" title={title}>{title}</h1>
        <p className="truncate text-xs text-muted-foreground">
          {creator ? `${creator} · ` : ''}{tracks.length} {tracks.length === 1 ? 'track' : 'tracks'}
        </p>
      </div>
      <PlayButton isPlaying={audio.isPlaying} isLoading={audio.isLoading} onClick={audio.togglePlay} className="size-10" />
      <OstrifyLink href={openHref} />
    </header>

    <ol className="min-h-0 flex-1 overflow-y-auto p-1.5 sm:p-2" aria-label={`${title} tracks`}>
      {tracks.length === 0
        ? <li className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">No playable tracks are available in this {kind.toLowerCase()} right now.</li>
        : tracks.map((track, position) => {
          const active = audio.index === position;
          return <li key={`${track.id}:${position}`}>
            <button
              type="button"
              onClick={() => audio.selectTrack(position)}
              aria-current={active ? 'true' : undefined}
              className={cn(
                'flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-primary/10 focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary sm:gap-3 sm:px-2',
                active && 'bg-primary/15',
              )}
            >
              <span className="flex w-4 shrink-0 items-center justify-center text-[10px] tabular-nums text-muted-foreground" aria-hidden="true">
                {active && audio.isPlaying ? <AudioLines className="size-3.5 text-primary" /> : position + 1}
              </span>
              <TrackArtwork track={track} className="size-9 rounded" />
              <span className="min-w-0 flex-1">
                <span className={cn('block truncate text-xs font-medium', active && 'text-primary')}>{track.title}</span>
                <span className="block truncate text-[10px] text-muted-foreground">{track.artist || 'Unknown artist'}</span>
              </span>
              {track.duration && <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">{formatClock(track.duration)}</span>}
            </button>
          </li>;
        })}
    </ol>

    <footer className="shrink-0 border-t border-border/60 bg-card p-2.5 sm:p-3">
      {audio.error && <div className="mb-1.5"><PlaybackError message={audio.error} onRetry={audio.retry} /></div>}
      <div className="flex items-center gap-2">
        {current
          ? <>
            <TrackArtwork track={current} className="size-10 rounded-md" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold" title={current.title}>{current.title}</p>
              <p className="truncate text-[10px] text-muted-foreground" title={current.artist}>{current.artist || 'Unknown artist'}</p>
            </div>
          </>
          : <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">Nothing playing</p>}
        <Button type="button" variant="ghost" size="icon" onClick={audio.previous} disabled={!audio.hasPrevious && audio.progress <= 3} aria-label="Previous track" title="Previous track" className="size-8 rounded-full text-muted-foreground hover:text-foreground">
          <SkipBack className="size-4 fill-current" aria-hidden="true" />
        </Button>
        <PlayButton isPlaying={audio.isPlaying} isLoading={audio.isLoading} onClick={audio.togglePlay} className="size-9" />
        <Button type="button" variant="ghost" size="icon" onClick={audio.next} disabled={!audio.hasNext} aria-label="Next track" title="Next track" className="size-8 rounded-full text-muted-foreground hover:text-foreground">
          <SkipForward className="size-4 fill-current" aria-hidden="true" />
        </Button>
      </div>
      <SeekControl progress={audio.progress} duration={audio.duration} onSeek={audio.seek} className="mt-1.5" />
    </footer>
  </div>;
}
