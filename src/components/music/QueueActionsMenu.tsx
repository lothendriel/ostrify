import { ListEnd, ListMusic, ListPlus, Radio } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { usePlayer } from '@/hooks/usePlayer';
import { useRadio } from '@/hooks/useRadio';
import { isLocalTrack, type Track } from '@/lib/music';
import { audioDetailPath } from '@/lib/audioDetail';
import { Link } from 'react-router-dom';
import { SuggestToRoomMenuItem } from './SuggestToRoomMenuItem';

export function QueueActionsMenu({ track }: { track: Track }) {
  const player = usePlayer();
  const radio = useRadio();
  const alreadyQueued = player.queue.slice(player.index + 1).some(item => item.id === track.id);
  const isLocal = isLocalTrack(track);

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
        <ListEnd className="size-4" /> Add as next to play
      </DropdownMenuItem>
      <DropdownMenuItem
        data-queue-action="true"
        onClick={event => event.stopPropagation()}
        onSelect={() => player.addToQueue([track])}
      >
        <ListPlus className="size-4" /> {alreadyQueued ? 'Add again to queue' : 'Add to queue'}
      </DropdownMenuItem>
      {!isLocal && <SuggestToRoomMenuItem track={track} />}
      {!isLocal && <DropdownMenuItem asChild data-queue-action="true">
        <Link to={audioDetailPath(track)}>View audio details</Link>
      </DropdownMenuItem>}
    </DropdownMenuContent>
  </DropdownMenu>;
}
