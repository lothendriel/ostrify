/**
 * Queue voting for party rooms. Each member has one vote: the upcoming track they most want to hear
 * next. Votes travel over the room mesh and as an ephemeral Nostr event, and the host sees the
 * tallies and can apply the voted order to their own queue with one press.
 *
 * The players here are pure: parsing an untrusted payload, merging votes, counting them against the
 * upcoming tracks, and working out the queue moves that turn the current order into the voted one.
 */

/** A member's vote for the next track. */
export interface RoomVote {
  pubkey: string;
  trackKey: string;
  at: number;
}

/** The votes a single upcoming track has collected. */
export interface RoomVoteTally {
  key: string;
  count: number;
  voters: string[];
}

/** Track keys are `id|url`, so a little longer than a bare id. */
export const MAX_VOTE_TRACK_KEY = 600;

/** Read a vote payload from a member. Anything malformed or from a non-member is dropped. */
export function parseRoomVote(value: unknown, from: string, members: ReadonlySet<string>): RoomVote | undefined {
  if (!members.has(from) || !value || typeof value !== "object") return undefined;
  const payload = value as { trackKey?: unknown; at?: unknown };
  if (typeof payload.trackKey !== "string" || !payload.trackKey || payload.trackKey.length > MAX_VOTE_TRACK_KEY) return undefined;
  if (typeof payload.at !== "number" || !Number.isFinite(payload.at) || payload.at < 0) return undefined;
  return { pubkey: from, trackKey: payload.trackKey, at: payload.at };
}

/**
 * Add incoming votes to the ones already held. A member has one vote, so a newer vote from the same
 * pubkey replaces the older one. Returns the same object when nothing changed.
 */
export function mergeRoomVotes(previous: Readonly<Record<string, RoomVote>>, incoming: readonly RoomVote[]): Record<string, RoomVote> {
  let next: Record<string, RoomVote> | undefined;
  for (const vote of incoming) {
    const current = (next ?? previous)[vote.pubkey];
    // Equal timestamps are broken by key so two devices always settle on the same winner.
    if (current && (current.at > vote.at || (current.at === vote.at && current.trackKey >= vote.trackKey))) continue;
    next ??= { ...previous };
    next[vote.pubkey] = vote;
  }
  return next ?? (previous as Record<string, RoomVote>);
}

/** The votes on the upcoming tracks, in the order those tracks are queued. */
export function tallyRoomVotes(votes: Readonly<Record<string, RoomVote>>, upcomingKeys: readonly string[]): RoomVoteTally[] {
  const byKey = new Map<string, string[]>();
  for (const key of upcomingKeys) byKey.set(key, []);
  for (const vote of Object.values(votes)) {
    byKey.get(vote.trackKey)?.push(vote.pubkey);
  }
  return upcomingKeys.map(key => {
    const voters = byKey.get(key) ?? [];
    return { key, count: voters.length, voters };
  });
}

/** Upcoming keys sorted by votes (most first), keeping queue order for ties. */
export function votedRoomOrder(upcomingKeys: readonly string[], votes: Readonly<Record<string, RoomVote>>): string[] {
  const counts = new Map<string, number>();
  for (const vote of Object.values(votes)) counts.set(vote.trackKey, (counts.get(vote.trackKey) ?? 0) + 1);
  return upcomingKeys
    .map((key, index) => ({ key, index, count: counts.get(key) ?? 0 }))
    .sort((a, b) => b.count - a.count || a.index - b.index)
    .map(entry => entry.key);
}

/** The tracks queued after the room's current track, or after the first one when nothing plays yet. */
export function upcomingRoomKeys(sharedKeys: readonly string[], currentKey: string): string[] {
  const index = sharedKeys.indexOf(currentKey);
  if (index >= 0) return sharedKeys.slice(index + 1);
  return sharedKeys.slice(1);
}

/** The moves that turn the current list into the desired one, as [from, to] pairs. */
export function voteReorderMoves(currentKeys: readonly string[], desiredKeys: readonly string[]): Array<[number, number]> {
  const work = [...currentKeys];
  const moves: Array<[number, number]> = [];
  desiredKeys.forEach((key, target) => {
    const from = work.indexOf(key, target);
    if (from < 0 || from === target) return;
    work.splice(target, 0, ...work.splice(from, 1));
    moves.push([from, target]);
  });
  return moves;
}

/**
 * The same moves expressed as indexes into the host's player queue. `poolKeys` is that queue without
 * Smart Shuffle's unplayed recommendations. Returns nothing when the upcoming tracks are not a
 * contiguous run of the pool, because the host's queue has drifted from the room record.
 */
export function voteReapplyMoves(poolKeys: readonly string[], upcomingKeys: readonly string[], desiredKeys: readonly string[]): Array<[number, number]> {
  if (upcomingKeys.length < 2) return [];
  let start = -1;
  for (let index = 0; index + upcomingKeys.length <= poolKeys.length; index += 1) {
    if (upcomingKeys.every((key, offset) => poolKeys[index + offset] === key)) { start = index; break; }
  }
  if (start < 0) return [];
  return voteReorderMoves(upcomingKeys, desiredKeys).map(([from, to]) => [start + from, start + to]);
}

const storageKey = (pubkey: string, roomId: string) => `ostrify:room-vote:${pubkey}:${roomId}`;

/** This member's saved vote for a room, kept so a reload or a late peer still sees it. */
export function readRoomVote(pubkey: string, roomId: string): { trackKey: string; at: number } | undefined {
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey(pubkey, roomId)) ?? "null") as unknown;
    if (!parsed || typeof parsed !== "object") return undefined;
    const value = parsed as { trackKey?: unknown; at?: unknown };
    if (typeof value.trackKey !== "string" || !value.trackKey || value.trackKey.length > MAX_VOTE_TRACK_KEY) return undefined;
    if (typeof value.at !== "number" || !Number.isFinite(value.at) || value.at < 0) return undefined;
    return { trackKey: value.trackKey, at: value.at };
  } catch {
    return undefined;
  }
}

/** Remember this member's vote for a room. */
export function saveRoomVote(pubkey: string, roomId: string, vote: { trackKey: string; at: number }): void {
  try {
    localStorage.setItem(storageKey(pubkey, roomId), JSON.stringify(vote));
  } catch {
    // Storage unavailable: the vote still counts for this session.
  }
}
