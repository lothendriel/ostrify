import { Button } from "@/components/ui/button";
import { formatDuration, type Track } from "@/lib/music";
import { cn } from "@/lib/utils";
import type { RoomVoteTally } from "@/lib/roomVotes";

/**
 * Upcoming tracks with their vote counts. Members tap a track to vote for it next (one vote each, and
 * a new vote moves the old one). The host also sees who voted and can apply the voted order.
 */
export function RoomQueueVotes({
  tracks,
  tally,
  myVote,
  canVote,
  isHost,
  canApply,
  onVote,
  onApply,
}: {
  tracks: Track[];
  tally: RoomVoteTally[];
  myVote: string | undefined;
  canVote: boolean;
  isHost: boolean;
  canApply: boolean;
  onVote: (key: string) => void;
  onApply: () => void;
}) {
  if (tracks.length < 2) return null;
  const byKey = new Map(tally.map(item => [item.key, item]));
  const totalVotes = tally.reduce((sum, item) => sum + item.count, 0);
  return (
    <section aria-label="Vote for the next track" className="space-y-3 rounded-lg border border-border/60 p-4">
      <div className="space-y-1">
        <h3 className="text-sm font-medium">Vote for what plays next</h3>
        <p className="text-xs text-muted-foreground">
          {canVote
            ? "Tap a track to vote for it. Each member has one vote, and a new vote replaces the old one."
            : "Voting is open to members while the room is open."}
          {totalVotes > 0 ? ` ${totalVotes} vote${totalVotes === 1 ? "" : "s"} so far.` : ""}
        </p>
      </div>
      <ol className="space-y-1.5">
        {tracks.map(track => {
          const key = `${track.id}|${track.url}`;
          const item = byKey.get(key);
          const count = item?.count ?? 0;
          const mine = myVote === key;
          return (
            <li key={key} className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium" title={track.title}>{track.title}</p>
                {track.artist && <p className="truncate text-xs text-muted-foreground">{track.artist}</p>}
                {isHost && item && item.voters.length > 0 && (
                  <p className="text-xs text-muted-foreground">Voted by {item.voters.length} member{item.voters.length === 1 ? "" : "s"}</p>
                )}
              </div>
              {track.duration ? <span className="hidden text-xs text-muted-foreground sm:inline">{formatDuration(track.duration)}</span> : null}
              <span className="min-w-8 text-right text-sm tabular-nums" aria-label={`${count} vote${count === 1 ? "" : "s"}`}>{count}</span>
              <Button
                type="button"
                size="sm"
                variant={mine ? "default" : "outline"}
                disabled={!canVote}
                aria-pressed={mine}
                onClick={() => onVote(key)}
                className={cn("min-w-20", mine && "pointer-events-none")}
              >
                {mine ? "Your vote" : "Vote"}
              </Button>
            </li>
          );
        })}
      </ol>
      {isHost && (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" size="sm" onClick={onApply} disabled={!canApply || totalVotes === 0}>
            Apply voted order
          </Button>
          <p className="text-xs text-muted-foreground">
            {canApply ? "Moves the most-voted tracks up in your queue. Members receive the new order shortly." : "Your queue no longer matches the room, so the order cannot be applied. Update the room queue first."}
          </p>
        </div>
      )}
    </section>
  );
}
