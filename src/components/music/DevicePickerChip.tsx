import { useEffect, useMemo, useState } from "react";
import { ChevronDown, MonitorSpeaker } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useDeviceLinkContext } from "@/contexts/deviceLinkContext";
import { deviceDisplayName, peerDisplayName } from "@/lib/deviceName";
import { readDeviceId } from "@/lib/deviceSync";
import { cn } from "@/lib/utils";

/**
 * Contextual playback-device chip that floats just above the player bar.
 *
 * Shows which device is playing and opens a picker for handing playback to another connected browser.
 * Hidden when there are no connected peers and this device is active, or when the account cannot link.
 */
export function DevicePickerChip() {
  const link = useDeviceLinkContext();
  const deviceId = useMemo(() => readDeviceId(), []);
  const [open, setOpen] = useState(false);
  const { acquire } = link;

  // Keep the link open while the picker is visible, so peers can connect even with Live sync off.
  useEffect(() => {
    if (!open) return;
    return acquire?.();
  }, [open, acquire]);

  const activeDeviceId = link.activeDeviceId || deviceId;
  const activeIsSelf = activeDeviceId === deviceId;
  const activeName = peerDisplayName(link.peerNames, activeDeviceId);
  const labelText = activeIsSelf ? "Playing on this device" : `Playing on ${activeName}`;

  if (!link.canLink) return null;
  if (link.peers.length === 0 && activeIsSelf) return null;

  const thisDeviceName = deviceDisplayName();
  const choose = (target: string) => {
    setOpen(false);
    if (target !== activeDeviceId) link.selectDevice(target);
  };

  return (
    <div className="flex flex-col items-end gap-2">
      {link.autoplayBlocked && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-auto max-w-[18rem] rounded-lg border border-border bg-card px-3 py-2 text-xs text-foreground shadow-md"
        >
          Playback moved to this device — press Play to start.
        </div>
      )}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-label={`Playback device: ${labelText}`}
            title={labelText}
            className={cn(
              "pointer-events-auto inline-flex items-center gap-2 rounded-full border bg-card/95 px-3 py-1.5 text-xs font-medium text-muted-foreground shadow-md backdrop-blur transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
              activeIsSelf ? "border-border" : "border-primary/50 text-foreground",
            )}
          >
            <MonitorSpeaker
              className={cn("size-4 shrink-0", activeIsSelf ? "text-muted-foreground" : "text-primary")}
              aria-hidden="true"
            />
            <span
              className={cn("size-2 shrink-0 rounded-full", activeIsSelf ? "bg-muted-foreground/60" : "bg-primary")}
              aria-hidden="true"
            />
            {activeIsSelf ? (
              <span className="whitespace-nowrap">Playing on this device</span>
            ) : (
              <span className="min-w-0 truncate">
                Playing on{" "}
                <span className="inline-block max-w-[16rem] truncate align-bottom font-semibold text-primary" title={labelText}>
                  {activeName}
                </span>
              </span>
            )}
            <ChevronDown className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
          </button>
        </PopoverTrigger>
        <PopoverContent side="top" align="end" sideOffset={8} className="w-80 p-0">
          <div className="space-y-1 p-2">
            <button
              type="button"
              onClick={() => choose(deviceId)}
              aria-current={activeIsSelf ? "true" : undefined}
              className="flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">This device</span>
                <span className="block truncate text-xs text-muted-foreground">{thisDeviceName}</span>
              </span>
              {activeIsSelf ? (
                <span className="shrink-0 text-xs text-muted-foreground">Playing</span>
              ) : (
                <span className="shrink-0 text-xs font-medium text-primary">Move here</span>
              )}
            </button>
            {link.peers.map(peer => {
              const isActive = peer === activeDeviceId;
              const name = peerDisplayName(link.peerNames, peer);
              return (
                <button
                  key={peer}
                  type="button"
                  onClick={() => choose(peer)}
                  aria-current={isActive ? "true" : undefined}
                  className="flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {isActive ? "Connected · playing" : "Connected"}
                    </span>
                  </span>
                  {isActive && <span className="size-2 shrink-0 rounded-full bg-primary" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
          <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">
            {link.peers.length > 0
              ? "Only one device plays audio. The others stay in step and show what's playing."
              : "Open the device menu on the other browser too, or pair browsers in Settings → Privacy to keep them in sync automatically."}
          </p>
        </PopoverContent>
      </Popover>
    </div>
  );
}
