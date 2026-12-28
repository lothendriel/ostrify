import { ListEnd, ListMusic, ListPlus, Radio } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { usePlayer } from '@/hooks/usePlayer';
import { useRadio } from '@/hooks/useRadio';
import { isLocalTrack, type Track } from '@/lib/music';
import { audioDetailPath } from '@/lib/audioDetail';
import { Link } from 'react-router-dom';
import { SuggestToRoomMenuItem } from './SuggestToRoomMenuItem';
import { isQueueableTrack } from '@/lib/queue';

/** Queue-related menu items shared by the standalone trigger and the mobile row menu. */
export function QueueActionMenuItems({ track }: { track: Track }) {
  const player = usePlayer();
  const radio = useRadio();
  const isLocal = isLocalTrack(track);
  if (!isQueueableTrack(track)) return null;

  return <>
    {!isLocal && track.kind === 'music' && <DropdownMenuItem
      data-queue-action="true"
      onClick={event => event.stopPropagation()}
      onSelect={() => radio.startTrackRadio(track)}
    >
      <Radio className="size-4" /> Start track radio
    </DropdownMenuItem>}
    <DropdownMenuItem
      data-queue-action="true"
      onClick={event => event.stopPropagation()}
      onSelect={() => player.playNext([track])}
    >
      <ListEnd className="size-4" /> Play next
    </DropdownMenuItem>
    <DropdownMenuItem
      data-queue-action="true"
      onClick={event => event.stopPropagation()}
      onSelect={() => player.addToQueue([track])}
    >
      <ListPlus className="size-4" /> Add to queue
    </DropdownMenuItem>
    {!isLocal && <SuggestToRoomMenuItem track={track} />}
    {!isLocal && <DropdownMenuItem asChild data-queue-action="true">
      <Link to={audioDetailPath(track)}>View audio details</Link>
    </DropdownMenuItem>}
  </>;
}

export function QueueActionsMenu({ track }: { track: Track }) {
  if (!isQueueableTrack(track)) return null;

  return <DropdownMenu modal={false}>
    <DropdownMenuTrigger asChild>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={`Queue actions for ${track.title}`}
        title="Queue actions"
        className="rounded-full text-muted-foreground hover:text-foreground"
        onClick={event => event.stopPropagation()}
      >
        <ListMusic className="size-4" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" data-queue-action="true" onClick={event => event.stopPropagation()}>
      <QueueActionMenuItems track={track} />
    </DropdownMenuContent>
  </DropdownMenu>;
}
