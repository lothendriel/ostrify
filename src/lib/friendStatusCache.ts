import type { NostrEvent } from "@nostrify/nostrify";
import type { QueryClient } from "@tanstack/react-query";
import { isNewerReplaceableEvent, newestEventForCoordinate } from "@/lib/libraryQuery";
import type { NostrEventLike } from "@/lib/roomRtc";

/** Which friend last changed their status, and what changed, for the friends panel ordering. */
export interface FriendActivityOrder {
  signature: string;
  revisionId: string;
  revisionTime: number;
  changedAt: number;
}

/** The parts of a status that make it a visible change to the panel. */
export function activitySignature(event: Pick<NostrEvent, "content" | "tags">): string {
  const references = event.tags.filter(([name, value]) => ["e", "a", "r"].includes(name) && value).map(([name, value]) => `${name}:${value}`).sort();
  return JSON.stringify([event.content, references]);
}

/** Fold newly read statuses into the activity order. A friend keeps their first change time until the status itself changes. */
export function recordFriendActivity(
  previous: Record<string, FriendActivityOrder> | undefined,
  latest: Pick<NostrEvent, "id" | "pubkey" | "created_at" | "content" | "tags">[],
): Record<string, FriendActivityOrder> {
  const next = { ...previous };
  for (const event of latest) {
    const signature = activitySignature(event);
    const prior = next[event.pubkey];
    if (prior && !isNewerReplaceableEvent(event, { id: prior.revisionId, created_at: prior.revisionTime })) continue;
    next[event.pubkey] = {
      signature,
      revisionId: event.id,
      revisionTime: event.created_at,
      changedAt: prior?.signature === signature ? prior.changedAt : event.created_at,
    };
  }
  return next;
}

function authorsKeyIncludes(authorsKey: unknown, author: string): boolean {
  return typeof authorsKey === "string" && authorsKey.split("|").includes(author);
}

/** Merge one friend's newer status into a cached list, keeping every other friend's entry as it is. */
function mergeIntoList(current: NostrEvent[], event: NostrEvent): NostrEvent[] | undefined {
  if (current.some(item => item.id === event.id)) return undefined;
  const latest = newestEventForCoordinate([...current, event], event.pubkey, 30315, "music");
  if (!latest || latest.id !== event.id) return undefined;
  return [...current.filter(item => item.pubkey !== event.pubkey), latest];
}

/**
 * Put a friend's pushed kind 30315 status into the status caches. Only queries that already hold
 * data are updated; an unloaded query is left to its own relay read. Returns true when any cached
 * list changed.
 */
export function applyFriendStatusToCache(client: QueryClient, selfPubkey: string, pushed: NostrEventLike): boolean {
  const event = pushed as NostrEvent;
  let changed = false;
  for (const prefix of ["friend-statuses", "friend-status-revisions"] as const) {
    for (const query of client.getQueryCache().findAll({ queryKey: [prefix, selfPubkey] })) {
      const [, , authorsKey] = query.queryKey;
      if (!authorsKeyIncludes(authorsKey, event.pubkey)) continue;
      const current = client.getQueryData<NostrEvent[]>(query.queryKey);
      if (!Array.isArray(current)) continue;
      const merged = mergeIntoList(current, event);
      if (!merged) continue;
      client.setQueryData<NostrEvent[]>(query.queryKey, merged);
      changed = true;
    }
  }
  if (!changed) return false;
  client.setQueryData<Record<string, FriendActivityOrder>>(["friend-activity-order", selfPubkey], previous => (previous ? recordFriendActivity(previous, [event]) : previous));
  return true;
}
