import { createContext, useContext } from "react";
import type { DeviceLinkState } from "@/hooks/useDeviceLink";
import type { DeviceChannelMessage } from "@/lib/deviceRtc";

export type DeviceLinkMessageHandler = (from: string, msg: DeviceChannelMessage) => void;

export interface DeviceLinkContextValue extends DeviceLinkState {
  /** Write relays used for signaling. */
  relays: string[];
  /** Account pubkey, used to store the active playback device per account. */
  owner: string | undefined;
  /** This account has a NIP-44 signer and at least one relay, so a link can be opened. */
  canLink: boolean;
  /** Live sync: keep both browsers' players in step while the link is open. */
  liveSync: boolean;
  setLiveSync: (enabled: boolean) => void;
  /** Device ID that should play audio. */
  activeDeviceId: string;
  setActiveDeviceId: (deviceId: string) => void;
  /** True when this device took over playback but the browser blocked autoplay. */
  autoplayBlocked: boolean;
  setAutoplayBlocked: (blocked: boolean) => void;
  /** Ask a device to become the active playback device. */
  selectDevice: (deviceId: string) => void;
  /** Register the handler that carries out selectDevice. Returns an unregister function. */
  registerSelectDevice: (handler: (deviceId: string) => void) => () => void;
  /** Listen for channel messages. Returns an unsubscribe function. */
  subscribe: (handler: DeviceLinkMessageHandler) => () => void;
  /**
   * Keep the link open while the Device sync panel is visible. Returns a release function.
   * The link listens for offers while it is open, and answering one asks the signer to decrypt it,
   * so the host only opens it while Live sync is on or the panel is open.
   */
  acquire: () => () => void;
}

export const DeviceLinkContext = createContext<DeviceLinkContextValue | undefined>(undefined);

export function useDeviceLinkContext(): DeviceLinkContextValue {
  const value = useContext(DeviceLinkContext);
  if (!value) throw new Error("useDeviceLinkContext must be used inside DeviceLinkHost.");
  return value;
}
