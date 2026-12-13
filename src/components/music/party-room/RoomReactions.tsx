import { Button } from "@/components/ui/button";
import { ROOM_REACTIONS, type RoomReactionEmoji } from "@/lib/listeningRoom";
import type { ShownReaction } from "@/hooks/useRoomReactions";
import { cn } from "@/lib/utils";

/** Quick reactions to the current track, with reactions from members floating above the bar. */
export function RoomReactions({ shown, canSend, disabled, onSend }: {
  shown: ShownReaction[];
  canSend: boolean;
  disabled: boolean;
  onSend: (emoji: RoomReactionEmoji) => void;
}) {
  return (
    <div className="space-y-2">
      <div className="relative h-10 overflow-visible" aria-hidden>
        {shown.map(item => (
          <span
            key={item.id}
            className="reaction-float absolute bottom-0 select-none text-2xl"
            style={{ left: `${item.left}%` }}
          >
            {item.emoji}
          </span>
        ))}
      </div>
      <div role="group" aria-label="Send a reaction" className="flex flex-wrap gap-2">
        {ROOM_REACTIONS.map(emoji => (
          <Button
            key={emoji}
            type="button"
            variant="outline"
            size="sm"
            disabled={!canSend || disabled}
            onClick={() => onSend(emoji)}
            aria-label={`React with ${emoji}`}
            className={cn("min-w-10 text-base")}
          >
            {emoji}
          </Button>
        ))}
      </div>
      {!canSend && <p className="text-xs text-muted-foreground">Reactions are available to members while the room is open.</p>}
    </div>
  );
}
