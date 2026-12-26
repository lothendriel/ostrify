import { ListEnd, ListMusic, ListPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { usePlayer } from '@/hooks/usePlayer';
import type { Track } from '@/lib/music';
import { queueableTracks } from '@/lib/queue';
import { cn } from '@/lib/utils';

interface QueueCollectionActionsProps {
  tracks: Track[];
  label: string;
  className?: string;
}

/** Menu with the same Play next / Add to queue actions used on individual tracks. */
export function QueueCollectionActions({ tracks, label, className }: QueueCollectionActionsProps) {
  const player = usePlayer();
  const queueable = queueableTracks(tracks);

  return <DropdownMenu modal={false}>
    <DropdownMenuTrigger asChild>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        disabled={queueable.length === 0}
        aria-label={`Queue actions for ${label}`}
        title="Queue actions"
        className={cn('rounded-full text-muted-foreground hover:text-foreground', className)}
      >
        <ListMusic className="size-5" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      <DropdownMenuItem onSelect={() => player.playNext(queueable)}>
        <ListEnd className="size-4" /> Play next
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => player.addToQueue(queueable)}>
        <ListPlus className="size-4" /> Add to queue
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>;
}

interface BulkQueueActionsProps {
  tracks: Track[];
  onDone?: () => void;
}

/** Selection-bar queue actions shared by episode and track lists. */
export function BulkQueueActions({ tracks, onDone }: BulkQueueActionsProps) {
  const player = usePlayer();
  const queueable = queueableTracks(tracks);
  if (queueable.length === 0) return null;

  return <>
    <Button type="button" size="sm" variant="outline" onClick={() => { player.playNext(queueable); onDone?.(); }}>
      <ListEnd className="size-4" /> Play next
    </Button>
    <Button type="button" size="sm" variant="outline" onClick={() => { player.addToQueue(queueable); onDone?.(); }}>
      <ListPlus className="size-4" /> Add to queue
    </Button>
  </>;
}
