import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { cn } from '@/lib/utils';
import type { MentionCandidate } from '@/hooks/useMentionSearch';

/** Suggestion list shown above the chat composer while typing an @-mention. Keyboard handling lives in the composer. */
export function MentionPicker({ id, candidates, activeIndex, loading, onPick, onHover }: { id: string; candidates: MentionCandidate[]; activeIndex: number; loading: boolean; onPick: (candidate: MentionCandidate) => void; onHover: (index: number) => void }) {
  return <div className="absolute bottom-full left-0 right-0 z-20 mb-2 overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-lg">
    <div id={id} role="listbox" aria-label="Mention a person" className="max-h-60 overflow-y-auto p-1">
      {candidates.length === 0 ? <p className="px-3 py-2 text-xs text-muted-foreground" role="status">{loading ? 'Searching people…' : 'No matching people found.'}</p> : candidates.map((candidate, index) => (
        <div
          key={candidate.pubkey}
          id={`${id}-${index}`}
          role="option"
          aria-selected={index === activeIndex}
          onMouseDown={event => event.preventDefault()}
          onMouseEnter={() => onHover(index)}
          onClick={() => onPick(candidate)}
          className={cn('flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm', index === activeIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60')}
        >
          <Avatar className="size-6 shrink-0">
            <AvatarImage src={candidate.picture} alt="" />
            <AvatarFallback className="text-[10px]">{candidate.name.slice(0, 1).toUpperCase()}</AvatarFallback>
          </Avatar>
          <span className="truncate font-medium">{candidate.name}</span>
        </div>
      ))}
    </div>
  </div>;
}
