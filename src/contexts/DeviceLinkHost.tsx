import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { DeviceLinkContext, type DeviceLinkContextValue, type DeviceLinkMessageHandler } from "@/contexts/deviceLinkContext";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useDeviceLink } from "@/hooks/useDeviceLink";
import { getUserRelayUrls, normalizeRelayAddress } from "@/lib/appRelays";
import { readLiveSyncFlag, writeLiveSyncFlag } from "@/lib/deviceLive";
import type { DeviceChannelMessage } from "@/lib/deviceRtc";

/**
 * One WebRTC link per account for the whole app, shared by the device list and live sync.
 * Opening a second link to the same peer would make the two halves of the app fight over the channel.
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

  const canLink = Boolean(user?.signer.nip44) && relays.length > 0;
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

  const link = useDeviceLink({ enabled: canLink, relays, onMessage });

  const [liveSyncState, setLiveSyncState] = useState<{ owner: string | undefined; enabled: boolean }>(() => ({
    owner: pubkey,
    enabled: pubkey ? readLiveSyncFlag(pubkey) : false,
  }));
  // Read straight from storage when the account changed, so switching accounts never shows the previous one's setting.
  const liveSync = liveSyncState.owner === pubkey ? liveSyncState.enabled : pubkey ? readLiveSyncFlag(pubkey) : false;

  const setLiveSync = useCallback((enabled: boolean) => {
    if (!pubkey) return;
    writeLiveSyncFlag(pubkey, enabled);
    setLiveSyncState({ owner: pubkey, enabled });
  }, [pubkey]);

  const value = useMemo<DeviceLinkContextValue>(
    () => ({ ...link, relays, canLink, liveSync, setLiveSync, subscribe }),
    [link, relays, canLink, liveSync, setLiveSync, subscribe],
  );

  return <DeviceLinkContext.Provider value={value}>{children}</DeviceLinkContext.Provider>;
}
