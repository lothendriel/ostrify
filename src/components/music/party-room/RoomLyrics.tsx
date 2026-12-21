import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { SyncedLyrics } from "@/components/music/SyncedLyrics";
import { useLyrics } from "@/hooks/useLyrics";
import { usePlayer } from "@/hooks/usePlayer";
import type { Track } from "@/lib/music";
import { cn } from "@/lib/utils";

/**
 * Lyrics for the room's current track. The room already keeps every follower on the host's clock
 * through the player, so the highlighted line simply follows the local playback position. Seeking
 * is offered only when this device is actually playing that track.
 */
export function RoomLyrics({ track }: { track: Track }) {
  const { data: lyrics } = useLyrics(track);
  const player = usePlayer();
  const [open, setOpen] = useState(true);
  if (!lyrics?.lines.length) return null;
  const playingThis = player.current?.id === track.id;
  const canSeek = playingThis && !player.videoActive && player.duration > 0;
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="rounded-lg border border-border/60 bg-card/60">
      <CollapsibleTrigger className="flex w-full items-center justify-between gap-3 rounded-lg px-4 py-2.5 text-left text-sm font-medium text-foreground/85 transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
        <span>Lyrics{lyrics.synced ? " · synced" : ""}</span>
        <ChevronDown aria-hidden="true" className={cn("size-4 shrink-0 transition-transform motion-reduce:transition-none", open && "rotate-180")} />
      </CollapsibleTrigger>
      <CollapsibleContent className="px-4 pb-4">
        <SyncedLyrics
          lyrics={lyrics}
          position={playingThis ? player.progress : 0}
          onSeek={canSeek ? player.seek : undefined}
          canSeek={canSeek}
          className="max-h-64 overflow-y-auto"
        />
      </CollapsibleContent>
    </Collapsible>
  );
}
