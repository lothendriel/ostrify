import { useCallback, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNostr } from "@nostrify/react";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useLibraryPublish } from "@/hooks/useNostrPublish";
import { useToast } from "@/hooks/useToast";
import { publishReaction } from "@/hooks/usePlaylists";
import {
  addressCoordinateFor,
  BACKFILL_BATCH,
  chunk,
  forgetBackfilledReactions,
  isReactableTrackId,
  readBackfillState,
  recordBackfilledReaction,
  recordBackfillSkipped,
  remainingDailyCapacity,
  WITHDRAW_CHUNK,
} from "@/lib/likedReactionBackfill";

const REACTION_KIND = 7;
const DELETION_KIND = 5;
/** Pause between reactions so relays see a steady trickle, not a burst. */
const BETWEEN_PUBLISHES_MS = 500;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => { window.setTimeout(resolve, ms); });
}

/** Stable key for a long candidate list, so the query key stays a fixed size. */
function listSignature(ids: string[]): string {
  let hash = 5381;
  for (const id of ids) for (let index = 0; index < id.length; index++) hash = ((hash * 33) ^ id.charCodeAt(index)) >>> 0;
  return `${ids.length}:${hash.toString(36)}`;
}

/**
 * Publish public reactions for likes made before liking produced reactions.
 *
 * Nothing runs on its own: the caller starts a run, and each run publishes at most `BACKFILL_BATCH`
 * reactions within the daily allowance. Tracks that already carry this account's reaction are read
 * from the relays first and skipped, so a run is safe to repeat. A reaction is only ever signed by the
 * signed-in account, so no one can backfill another listener's likes.
 */
export function useLikedReactionBackfill(likedTrackIds: string[], options: { enabled?: boolean } = {}) {
  const enabled = options.enabled !== false;
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { mutateAsync: publish } = useLibraryPublish();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [isRunning, setIsRunning] = useState(false);
  const [isWithdrawing, setIsWithdrawing] = useState(false);
  const [publishedThisRun, setPublishedThisRun] = useState(0);
  // Storage is read outside React, so a counter tells derived counts that something changed.
  const [revision, setRevision] = useState(0);
  const stopRef = useRef(false);

  const candidates = useMemo(
    () => [...new Set(likedTrackIds)].filter(isReactableTrackId),
    [likedTrackIds],
  );
  const signature = useMemo(() => listSignature(candidates), [candidates]);
  const pubkey = user?.pubkey ?? "";

  // Which of these tracks this account already reacted to, whether by liking or by an earlier run.
  // Nothing is read while the offer is switched off in Settings.
  const presence = useQuery({
    queryKey: ["liked-reaction-presence", pubkey, signature],
    enabled: enabled && !!user && candidates.length > 0,
    staleTime: 60_000,
    queryFn: async ({ signal }): Promise<Set<string>> => {
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
      const eventIds = candidates.filter(id => !addressCoordinateFor(id));
      const coordinates = candidates.map(addressCoordinateFor).filter((value): value is string => !!value);
      const filters = [
        ...chunk(eventIds, 100).map(ids => ({ kinds: [REACTION_KIND], authors: [user!.pubkey], '#e': ids, limit: 1000 })),
        ...chunk(coordinates, 100).map(values => ({ kinds: [REACTION_KIND], authors: [user!.pubkey], '#a': values, limit: 1000 })),
      ];
      if (filters.length === 0) return new Set<string>();
      const events = await nostr.query(filters, { signal: timeout });
      const reacted = new Set<string>();
      for (const event of events) {
        if (event.kind !== REACTION_KIND || event.pubkey !== user!.pubkey) continue;
        const target = event.tags.find(([name]) => name === 'e')?.[1]
          ?? event.tags.find(([name]) => name === 'a')?.[1];
        if (target) reacted.add(target.toLowerCase());
      }
      return reacted;
    },
  });

  const pendingIds = useMemo(() => {
    void revision;
    const state = readBackfillState(pubkey);
    const reacted = new Set((presence.data ? [...presence.data] : []).map(id => id.toLowerCase()));
    const recorded = new Set(state.published.map(item => item.target.toLowerCase()));
    const skipped = new Set(state.skipped.map(id => id.toLowerCase()));
    return candidates.filter(id => {
      const key = id.toLowerCase();
      return !reacted.has(key) && !recorded.has(key) && !skipped.has(key);
    });
  }, [candidates, presence.data, pubkey, revision]);

  const summary = useMemo(() => {
    void revision;
    const state = readBackfillState(pubkey);
    const reacted = new Set((presence.data ? [...presence.data] : []).map(id => id.toLowerCase()));
    const skipped = new Set(state.skipped.map(id => id.toLowerCase()));
    return {
      total: candidates.length,
      pending: pendingIds.length,
      alreadyReacted: candidates.filter(id => reacted.has(id.toLowerCase())).length,
      skipped: candidates.filter(id => skipped.has(id.toLowerCase())).length,
      published: state.published.length,
      dayCount: state.dayCount,
      remaining: remainingDailyCapacity(state),
    };
  }, [candidates, pendingIds, presence.data, pubkey, revision]);

  const publishBatch = useCallback(async () => {
    if (!user || isRunning) return;
    const state = readBackfillState(user.pubkey);
    const batch = pendingIds.slice(0, Math.min(BACKFILL_BATCH, remainingDailyCapacity(state)));
    if (batch.length === 0) return;
    stopRef.current = false;
    setIsRunning(true);
    setPublishedThisRun(0);
    let done = 0;
    let failure: string | undefined;
    for (const id of batch) {
      if (stopRef.current) break;
      try {
        const event = await publishReaction(nostr, publish, id);
        if (!event) {
          // No readable event behind this id, so it cannot carry a reaction. Remember it so every run
          // does not pay for the same lookup.
          recordBackfillSkipped(user.pubkey, [id]);
          setRevision(value => value + 1);
          continue;
        }
        recordBackfilledReaction(user.pubkey, { id: event.id, target: id });
        done += 1;
        setPublishedThisRun(done);
        setRevision(value => value + 1);
      } catch (error) {
        failure = error instanceof Error ? error.message : "Unknown error";
        break;
      }
      await sleep(BETWEEN_PUBLISHES_MS);
    }
    setIsRunning(false);
    void queryClient.invalidateQueries({ queryKey: ["liked-reaction-presence"] });
    if (failure) {
      toast({ title: "Reactions stopped", description: `${failure} ${done > 0 ? `${done} reaction${done === 1 ? "" : "s"} published before stopping.` : ""}`.trim(), variant: "destructive" });
    } else if (done > 0) {
      toast({ title: `${done} reaction${done === 1 ? "" : "s"} published`, description: "Artists' stats will count them once their relays return the new reactions." });
    }
  }, [isRunning, nostr, pendingIds, publish, queryClient, toast, user]);

  const stop = useCallback(() => { stopRef.current = true; }, []);

  const withdraw = useCallback(async () => {
    if (!user || isWithdrawing) return;
    const state = readBackfillState(user.pubkey);
    const ids = state.published.map(item => item.id);
    if (ids.length === 0) return;
    setIsWithdrawing(true);
    let withdrawn = 0;
    let failure: string | undefined;
    for (const group of chunk(ids, WITHDRAW_CHUNK)) {
      try {
        await publish({ kind: DELETION_KIND, content: '', tags: group.map(id => ['e', id]) });
        forgetBackfilledReactions(user.pubkey, group);
        withdrawn += group.length;
        setRevision(value => value + 1);
      } catch (error) {
        failure = error instanceof Error ? error.message : "Unknown error";
        break;
      }
    }
    setIsWithdrawing(false);
    void queryClient.invalidateQueries({ queryKey: ["liked-reaction-presence"] });
    if (failure) toast({ title: "Could not withdraw every reaction", description: failure, variant: "destructive" });
    else toast({ title: `Withdrew ${withdrawn} reaction${withdrawn === 1 ? "" : "s"}`, description: "Relays may keep copies; artists' stats stop counting the ones they drop." });
  }, [isWithdrawing, publish, queryClient, toast, user]);

  return {
    ...summary,
    batchSize: BACKFILL_BATCH,
    isRunning,
    isWithdrawing,
    publishedThisRun,
    isReadingReactions: presence.isFetching && presence.data === undefined,
    failedRead: presence.isError,
    retryRead: () => void presence.refetch(),
    publishBatch,
    stop,
    withdraw,
  };
}
