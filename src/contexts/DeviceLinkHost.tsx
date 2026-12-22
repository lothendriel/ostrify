import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { DeviceLinkContext, type DeviceLinkContextValue, type DeviceLinkMessageHandler } from "@/contexts/deviceLinkContext";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useDeviceLink } from "@/hooks/useDeviceLink";
import { getUserRelayUrls, normalizeRelayAddress } from "@/lib/appRelays";
import { readActiveDevice, readLiveSyncFlag, writeActiveDevice, writeLiveSyncFlag } from "@/lib/deviceLive";
import { isModeratorHubUser } from "@/lib/moderatorHub";
import type { DeviceChannelMessage } from "@/lib/deviceRtc";

/**
 * One WebRTC link per account for the whole app, shared by the device list and live sync.
 * Opening a second link to the same peer would make the two halves of the app fight over the channel.
 *
 * The link is only enabled while Live sync is on or the Device sync panel is open. While enabled it
 * listens for offers from the account's other browsers and answers them (which asks the signer to
 * decrypt the offer), so it is not kept on otherwise.
 */
export function DeviceLinkHost({ children }: { children: ReactNode }) {
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const pubkey = user?.pubkey;

  const relays = useMemo(() => {
    const excluded = new Set([...config.excludedUserRelays.read, ...config.excludedUserRelays.write].map(normalizeRelayAddress));
    return [...new Set([
      ...config.relayMetadata.relays.filter(relay => relay.write && !excluded.has(normalizeRelayAddress(relay.url))).map(relay => relay.url),
      ...(pubkey ? getUserRelayUrls(config.userRelayMetadata, config.userRelayPubkey, pubkey, 'write', config.excludedUserRelays, 'both') : []),
    ])].sort();
  }, [config, pubkey]);

  const allowed = isModeratorHubUser(pubkey);
  const canLink = allowed && Boolean(user?.signer.nip44) && relays.length > 0;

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

  // How many mounted parts of the UI (the Device sync panel) need the link open.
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
  const link = useDeviceLink({ enabled, relays, onMessage });

  const value = useMemo<DeviceLinkContextValue>(
    () => ({
      ...link,
      relays,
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
    [link, relays, pubkey, canLink, liveSync, setLiveSync, activeDeviceId, setActiveDeviceId, autoplayBlocked, setAutoplayBlocked, selectDevice, registerSelectDevice, subscribe, acquire],
  );

  return <DeviceLinkContext.Provider value={value}>{children}</DeviceLinkContext.Provider>;
}
