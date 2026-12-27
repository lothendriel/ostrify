import { BookOpen, Captions, Disc3, ListMusic, Mic, Music2, Pause, Play, Quote, Radio, UserRound } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import { QueueActionsMenu } from '@/components/music/QueueActionsMenu';
import { TrackArtwork } from '@/components/music/TrackArtwork';
import { HighlightText } from '@/components/search/HighlightText';
import { usePlayer } from '@/hooks/usePlayer';
import { playSearchResult } from '@/lib/searchResults';
import { formatDuration } from '@/lib/music';
import { formatPlaybackTimestamp } from '@/lib/audioDetail';
import { sanitizeUrl } from '@/lib/sanitize';
import type { TopResultKind, TopSearchResult } from '@/lib/searchResults';
import { cn } from '@/lib/utils';

const ICONS: Record<TopResultKind, LucideIcon> = {
  track: Music2,
  lyrics: Quote,
  artist: Disc3,
  album: ListMusic,
  show: Mic,
  playlist: ListMusic,
  audiobook: BookOpen,
  person: UserRound,
  radio: Radio,
};

export function SearchResultBadges({ result, className }: { result: TopSearchResult; className?: string }) {
  return <span className={cn('flex flex-wrap items-center gap-1', className)}>
    <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium leading-4 text-secondary-foreground">{result.badge}</span>
    {result.libraryLabel && <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium leading-4', result.libraryLabel === 'Recently played' ? 'bg-muted text-muted-foreground' : 'bg-primary/15 text-primary')}>{result.libraryLabel}</span>}
    {result.isLiked && <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-medium leading-4 text-primary">Liked</span>}
    {result.isFollowedArtist && !result.libraryLabel && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium leading-4 text-muted-foreground">Followed</span>}
  </span>;
}

interface TopResultRowProps {
  result: TopSearchResult;
  /** Search terms to mark in the title, subtitle, and snippet. */
  terms: string[];
  /** Called when the row itself is activated, not one of its buttons or links. */
  onOpen: (result: TopSearchResult) => void;
  /** Highlighted as the current keyboard selection. */
  active?: boolean;
  /** DOM id used by the combobox that lists this row. */
  id?: string;
  /** Marks the row as an option of a listbox. */
  asOption?: boolean;
  /** Show the matched lyric or transcript line under the title. */
  showSnippet?: boolean;
  /** Hides the source badges, for dense lists that group by source. */
  hideBadges?: boolean;
  className?: string;
}

/**
 * One row of the shared, cross-source result list, used by both the search dropdown and the
 * results page so the same match always looks and behaves the same. Playable rows start
 * playback from their play button; the rest of the row follows `onOpen`.
 */
export function TopResultRow({ result, terms, onOpen, active = false, id, asOption = false, showSnippet = false, hideBadges = false, className }: TopResultRowProps) {
  const player = usePlayer();
  const track = result.track;
  const isCurrent = !!track && player.current?.id === track.id && player.current.url === track.url;
  const isPlaying = isCurrent && player.isPlaying;
  const canPlay = !!result.playable && !!track;
  const Icon = result.lyricsKind === 'transcript' ? Captions : ICONS[result.kind];
  const image = sanitizeUrl(result.image);
  const navigable = !!result.href && (!canPlay || result.kind === 'lyrics');
  const timestamp = result.timestamp !== undefined ? formatPlaybackTimestamp(result.timestamp) : undefined;

  return <div
    id={id}
    role={asOption ? 'option' : undefined}
    aria-selected={asOption ? active : undefined}
    onClick={event => {
      if (event.target instanceof Element && event.target.closest('button, a, [role="menuitem"], [data-queue-action="true"]')) return;
      onOpen(result);
    }}
    onKeyDown={event => {
      if (event.target !== event.currentTarget) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        onOpen(result);
      }
    }}
    tabIndex={asOption ? -1 : 0}
    className={cn('group grid grid-cols-[2.5rem_minmax(0,1fr)_auto] items-center gap-3 rounded-lg p-2 text-left transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-2 focus-visible:outline-primary', active && 'bg-accent', className)}
  >
    <div className="relative size-10 overflow-hidden rounded-md">
      {track
        ? <TrackArtwork track={track} className="size-full" />
        : image
          ? <img src={image} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
          : <div className="flex size-full items-center justify-center bg-secondary"><Icon className="size-5 text-muted-foreground" aria-hidden="true" /></div>}
      {canPlay && <button
        type="button"
        aria-label={`${isPlaying ? 'Pause' : 'Play'} ${result.title}`}
        onClick={() => (isPlaying ? player.togglePlay() : playSearchResult(player, result))}
        className="absolute inset-0 flex items-center justify-center bg-black/40 text-white opacity-0 transition-opacity hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-primary group-hover:opacity-100 motion-reduce:transition-none"
      >
        {isPlaying ? <Pause className="size-5 fill-current" aria-hidden="true" /> : <Play className="size-5 fill-current" aria-hidden="true" />}
      </button>}
    </div>
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-2">
        {navigable && result.href
          ? <Link to={result.href} className={cn('block min-w-0 truncate font-medium hover:underline focus-visible:underline', isCurrent && 'text-primary')}><HighlightText text={result.title} terms={terms} /></Link>
          : <span className={cn('block min-w-0 truncate font-medium', isCurrent && 'text-primary')}><HighlightText text={result.title} terms={terms} /></span>}
        {!navigable && result.href && track && <Link to={result.href} aria-label={`Open details for ${result.title}`} className="shrink-0 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"><Icon className="size-3.5" aria-hidden="true" /></Link>}
      </div>
      <p className="block truncate text-xs text-muted-foreground"><HighlightText text={result.subtitle} terms={terms} /></p>
      {showSnippet && result.snippet && <p className="mt-1 line-clamp-2 text-xs text-muted-foreground"><Quote className="mr-1 inline size-3 align-[-1px]" aria-hidden="true" /><HighlightText text={result.snippet} terms={terms} /> {timestamp && <span className="whitespace-nowrap text-primary">{timestamp}</span>}</p>}
      {!hideBadges && <SearchResultBadges result={result} className="mt-1" />}
      {!hideBadges && result.duration && result.kind === 'track' && <span className="sr-only">{formatDuration(result.duration)}</span>}
    </div>
    <div className="flex items-center justify-end">
      {track && !navigable && <QueueActionsMenu track={track} />}
    </div>
  </div>;
}
