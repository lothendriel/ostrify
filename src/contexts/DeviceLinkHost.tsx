import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { DeviceLinkContext, type DeviceLinkContextValue, type DeviceLinkMessageHandler } from "@/contexts/deviceLinkContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useDeviceLink } from "@/hooks/useDeviceLink";
import { readActiveDevice, readLiveSyncFlag, writeActiveDevice, writeLiveSyncFlag } from "@/lib/deviceLive";
import { isModeratorHubUser } from "@/lib/moderatorHub";
import type { DeviceChannelMessage } from "@/lib/deviceRtc";

/**
 * One device-link manager per account for the whole app, shared by the pairing pages, device panel
 * and live sync. Each paired browser has its own signaling room and WebRTC channel.
 *
 * The rooms are only open while Live sync is on or a screen acquires the link, so no connection sits
 * in the background otherwise.
 */
export function DeviceLinkHost({ children }: { children: ReactNode }) {
  const { user } = useCurrentUser();
  const pubkey = user?.pubkey;

  const allowed = isModeratorHubUser(pubkey);
  const canLink = allowed && Boolean(pubkey);

  const [liveSyncState, setLiveSyncState] = useState<{ owner: string | undefined; enabled: boolean }>(() => ({
    owner: pubkey,
    enabled: allowed && pubkey ? readLiveSyncFlag(pubkey) : false,
  }));
  // Read straight from storage when the account changed, so switching accounts never shows the previous one's setting.
  const liveSync = allowed && (liveSyncState.owner === pubkey ? liveSyncState.enabled : pubkey ? readLiveSyncFlag(pubkey) : false);

  const setLiveSync = useCallback((enabled: boolean) => {
    if (!pubkey || !isModeratorHubUser(pubkey)) return;
    writeLiveSyncFlag(pubkey, enabled);
    setLiveSyncState({ owner: pubkey, enabled });
  }, [pubkey]);

  // The active playback device is kept per account, defaulting to this browser.
  const [activeState, setActiveState] = useState<{ owner: string | undefined; id: string }>(() => ({
    owner: pubkey,
    id: readActiveDevice(pubkey),
  }));
  const activeDeviceId = activeState.owner === pubkey ? activeState.id : readActiveDevice(pubkey);
  const setActiveDeviceId = useCallback((deviceId: string) => {
    writeActiveDevice(pubkey, deviceId);
    setActiveState({ owner: pubkey, id: deviceId });
  }, [pubkey]);

  const [autoplayBlocked, setAutoplayBlockedState] = useState(false);
  const setAutoplayBlocked = useCallback((blocked: boolean) => {
    setAutoplayBlockedState(blocked);
  }, []);

  // LiveDeviceSync registers the function that carries out a device pick from the chip.
  const selectHandlersRef = useRef(new Set<(deviceId: string) => void>());
  const selectDevice = useCallback((deviceId: string) => {
    for (const handler of [...selectHandlersRef.current]) handler(deviceId);
  }, []);
  const registerSelectDevice = useCallback((handler: (deviceId: string) => void) => {
    selectHandlersRef.current.add(handler);
    return () => {
      selectHandlersRef.current.delete(handler);
    };
  }, []);

  // How many mounted parts of the UI (the device panel, pairing page, device picker) need the link open.
  const [panelUsers, setPanelUsers] = useState(0);
  const acquire = useCallback(() => {
    setPanelUsers(count => count + 1);
    return () => setPanelUsers(count => Math.max(0, count - 1));
  }, []);

  const handlersRef = useRef(new Set<DeviceLinkMessageHandler>());

  const subscribe = useCallback((handler: DeviceLinkMessageHandler) => {
    handlersRef.current.add(handler);
    return () => {
      handlersRef.current.delete(handler);
    };
  }, []);

  const onMessage = useCallback((from: string, msg: DeviceChannelMessage) => {
    for (const handler of [...handlersRef.current]) handler(from, msg);
  }, []);

  const enabled = canLink && (liveSync || panelUsers > 0);
  const link = useDeviceLink({ enabled, onMessage });

  const value = useMemo<DeviceLinkContextValue>(
    () => ({
      ...link,
      owner: pubkey,
      canLink,
      liveSync,
      setLiveSync,
      activeDeviceId,
      setActiveDeviceId,
      autoplayBlocked,
      setAutoplayBlocked,
      selectDevice,
      registerSelectDevice,
      subscribe,
      acquire,
    }),
    [link, pubkey, canLink, liveSync, setLiveSync, activeDeviceId, setActiveDeviceId, autoplayBlocked, setAutoplayBlocked, selectDevice, registerSelectDevice, subscribe, acquire],
  );

  return <DeviceLinkContext.Provider value={value}>{children}</DeviceLinkContext.Provider>;
}
