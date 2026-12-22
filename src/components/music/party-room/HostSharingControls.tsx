import { Button } from "@/components/ui/button";
import type { RoomSyncHealth } from "@/lib/roomSyncStatus";
import { formatAgo } from "@/lib/partyRoomView";

/** The host's sharing status, with buttons to start or stop sharing and to publish the queue now. */
export function HostSharingControls({ sharing, health, now, hostNeedsUpdate, updating, onToggleSharing, onUpdateQueue }: {
  sharing: boolean;
  health: RoomSyncHealth;
  now: number;
  hostNeedsUpdate: boolean;
  updating: boolean;
  onToggleSharing: () => void;
  onUpdateQueue: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg bg-secondary/30 p-3 text-sm">
      <p className="text-muted-foreground" role="status">
        {!sharing
          ? "Playback sharing is off. Members are not following your playback."
          : [
            health.lastSentAt
              ? `Sharing · last update ${formatAgo(now - health.lastSentAt)} ${health.workerLive ? "over the encrypted room channel" : `to ${health.lastSentAccepted ?? 0} relay${health.lastSentAccepted === 1 ? "" : "s"}`}`
              : "Sharing · waiting for playback",
            hostNeedsUpdate ? "Your queue has changed; members will get it shortly." : undefined,
          ].filter(Boolean).join(". ")}
      </p>
      <Button type="button" variant="outline" size="sm" onClick={onToggleSharing}>
        {sharing ? "Stop sharing playback" : "Share playback"}
      </Button>
      <Button type="button" variant="outline" size="sm" disabled={!hostNeedsUpdate || updating} onClick={onUpdateQueue}>
        {updating ? "Updating…" : "Update room queue"}
      </Button>
    </div>
  );
}
