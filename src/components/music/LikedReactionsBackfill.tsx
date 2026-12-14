import { AlertTriangle, HeartHandshake, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLikedReactionBackfill } from "@/hooks/useLikedReactionBackfill";

/**
 * Offers to publish reactions for likes made before liking produced reactions.
 *
 * Nothing publishes on its own: every run starts with a click and stops on a failure, a Stop button, or
 * the daily allowance. The counts come from the relays, so a run can be repeated safely.
 */
export function LikedReactionsBackfill({ trackIds, enabled }: { trackIds: string[]; enabled: boolean }) {
  const backfill = useLikedReactionBackfill(trackIds, { enabled });

  // Switched off in Settings. Anything this browser already published can still be withdrawn, so a
  // listener can back out after turning the offer off.
  if (!enabled) {
    if (backfill.published === 0) return null;
    return (
      <section aria-label="Backfilled reactions" className="mb-4 rounded-xl border border-border/60 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            {backfill.published.toLocaleString()} reaction{backfill.published === 1 ? "" : "s"} published from earlier likes on this browser. The offer to publish more is off in Settings.
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => void backfill.withdraw()} disabled={backfill.isWithdrawing}>
            {backfill.isWithdrawing ? "Withdrawing…" : "Withdraw them"}
          </Button>
        </div>
      </section>
    );
  }

  // Nothing to offer: no Nostr tracks liked, or every one already carries a reaction.
  if (backfill.total === 0) return null;
  if (!backfill.isReadingReactions && backfill.pending === 0 && backfill.published === 0) return null;
  if (backfill.failedRead && backfill.pending === 0) return null;

  const batch = Math.min(backfill.batchSize, backfill.remaining, backfill.pending);
  const exhausted = backfill.remaining <= 0;

  return (
    <section aria-label="Reactions for earlier likes" className="mb-4 rounded-xl border border-border/60 p-4">
      <div className="flex items-start gap-3">
        <HeartHandshake className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-2">
          <p className="text-sm font-semibold">Earlier likes can count toward artist stats</p>
          <p className="text-sm text-muted-foreground">
            Likes you made before Ostrify published reactions live in your library only. Publishing a reaction for them makes the like count on
            the artist's page. Each reaction is public and signed by your account, so expect one approval per reaction. Runs publish
            {" "}{backfill.batchSize} at a time, stop when you press Stop, and are capped at 100 a day.
          </p>
          {backfill.isReadingReactions ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
              <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> Checking which likes already have a reaction…
            </p>
          ) : backfill.failedRead ? (
            <div role="status" className="space-y-2 text-sm">
              <p className="flex items-start gap-2 text-muted-foreground">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                Your relays did not answer, so Ostrify cannot tell which likes already have a reaction. A run started now could publish a
                second reaction to the same track.
              </p>
              <Button type="button" variant="outline" size="sm" onClick={backfill.retryRead}>Check again</Button>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              <span className="font-medium text-foreground">{backfill.pending.toLocaleString()}</span>
              {" "}of {backfill.total.toLocaleString()} liked tracks still have no reaction
              {backfill.alreadyReacted > 0 ? `; ${backfill.alreadyReacted.toLocaleString()} already ${backfill.alreadyReacted === 1 ? "has" : "have"} one` : ""}
              {backfill.skipped > 0 ? `, and ${backfill.skipped.toLocaleString()} could not be found on your relays` : ""}.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => void backfill.publishBatch()}
              disabled={backfill.isRunning || backfill.failedRead || backfill.isReadingReactions || batch === 0}
            >
              {backfill.isRunning ? `Publishing ${backfill.publishedThisRun} of ${batch}…` : `Publish ${batch === 0 ? "reactions" : `${batch} reaction${batch === 1 ? "" : "s"}`}`}
            </Button>
            {backfill.isRunning && (
              <Button type="button" variant="outline" size="sm" onClick={backfill.stop}>Stop</Button>
            )}
            {backfill.published > 0 && (
              <Button type="button" variant="ghost" size="sm" onClick={() => void backfill.withdraw()} disabled={backfill.isRunning || backfill.isWithdrawing}>
                {backfill.isWithdrawing ? "Withdrawing…" : `Withdraw ${backfill.published.toLocaleString()} backfilled reaction${backfill.published === 1 ? "" : "s"}`}
              </Button>
            )}
          </div>
          {exhausted && backfill.pending > 0 && !backfill.isRunning && (
            <p className="text-xs text-muted-foreground">Today's limit is reached. You can publish more tomorrow.</p>
          )}
          {backfill.pending === 0 && backfill.published > 0 && !backfill.isRunning && (
            <p className="text-xs text-muted-foreground">Every like that can carry a reaction has one.</p>
          )}
        </div>
      </div>
    </section>
  );
}
