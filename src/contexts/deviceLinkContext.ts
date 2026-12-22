import { createContext, useContext } from "react";
import type { DeviceLinkState } from "@/hooks/useDeviceLink";
import type { DeviceChannelMessage } from "@/lib/deviceRtc";

export type DeviceLinkMessageHandler = (from: string, msg: DeviceChannelMessage) => void;

export interface DeviceLinkContextValue extends DeviceLinkState {
  /** Account pubkey, used to store paired browsers and the active playback device per account. */
  owner: string | undefined;
  /** True while the automatic pairing state copy is running and continuous state sync should wait. */
  stateSyncReady: boolean;
  /** This account can link browsers (logged in and allowed past the construction gate). */
  canLink: boolean;
  /** Live sync: keep paired browsers' players in step while the link is open. */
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
   * Keep the signaling rooms open while a panel or pairing page is visible. Returns a release
   * function. The link only connects while Live sync is on or a screen needs it, so nothing runs in
   * the background when it is not wanted.
   */
  acquire: () => () => void;
}

export const DeviceLinkContext = createContext<DeviceLinkContextValue | undefined>(undefined);

export function useDeviceLinkContext(): DeviceLinkContextValue {
  const value = useContext(DeviceLinkContext);
  if (!value) throw new Error("useDeviceLinkContext must be used inside DeviceLinkHost.");
  return value;
}
