import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { cn } from '@/lib/utils';
import type { MentionCandidate } from '@/hooks/useMentionSearch';

/**
 * Suggestion list shown while typing an @-mention. Keyboard handling lives in the composer.
 * `above` floats over the field (chat composer); `below` sits in the normal flow, for dialogs that would clip a floating list.
 */
export function MentionPicker({ id, candidates, activeIndex, loading, onPick, onHover, placement = 'above' }: { id: string; candidates: MentionCandidate[]; activeIndex: number; loading: boolean; onPick: (candidate: MentionCandidate) => void; onHover: (index: number) => void; placement?: 'above' | 'below' }) {
  return <div className={cn('left-0 right-0 z-20 overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-lg', placement === 'above' ? 'absolute bottom-full mb-2' : 'mt-2')}>
    <div id={id} role="listbox" aria-label="Mention a person" className="max-h-48 overflow-y-auto p-1">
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
