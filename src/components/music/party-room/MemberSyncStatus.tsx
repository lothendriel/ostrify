import type { RoomSyncHealth } from "@/lib/roomSyncStatus";
import { formatAgo } from "@/lib/partyRoomView";

/** A member's playback status, live connection line, and any playback error while following. */
export function MemberSyncStatus({ isHost, closed, followingNow, syncMessage, health, now, playbackError }: {
  isHost: boolean;
  closed: boolean;
  followingNow: boolean;
  syncMessage: string | undefined;
  health: RoomSyncHealth;
  now: number;
  playbackError: string | undefined;
}) {
  return (
    <>
      {syncMessage && (
        <p role="status" className="rounded-lg bg-secondary/30 p-3 text-sm text-muted-foreground">{syncMessage}</p>
      )}
      {!isHost && !closed && (
        <p className="text-xs text-muted-foreground" role="status">
          {health.workerLive
            ? `Live · encrypted room channel${health.lastReceivedAt ? ` · last update ${formatAgo(now - health.lastReceivedAt)}` : ""}`
            : health.relaysOpen === 0
              ? "Live updates are not connected right now. Reopen the room if this continues."
              : `Live · ${health.relaysOpen} relay${health.relaysOpen === 1 ? "" : "s"}${health.lastReceivedAt ? ` · last update ${formatAgo(now - health.lastReceivedAt)}` : ""}`}
        </p>
      )}
      {followingNow && playbackError && (
        <p role="alert" className="text-sm text-destructive">{playbackError} Press Join playback to try again.</p>
      )}
    </>
  );
}
