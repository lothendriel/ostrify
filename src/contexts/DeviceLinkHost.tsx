import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DeviceLinkContext, type DeviceLinkContextValue, type DeviceLinkMessageHandler } from "@/contexts/deviceLinkContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useDeviceLink } from "@/hooks/useDeviceLink";
import { clearActiveDevice, readActiveDevice, writeActiveDevice } from "@/lib/deviceLive";
import { readPairings } from "@/lib/devicePairings";
import { applyPairingSnapshot, encodePairingSnapshot } from "@/lib/deviceSync";
import { seedPairingStateVersions } from "@/lib/deviceStateSync";
import type { DevicePairingEvent } from "@/lib/deviceLinkController";
import { isModeratorHubUser } from "@/lib/moderatorHub";
import type { DeviceChannelMessage } from "@/lib/deviceRtc";

/**
 * One device-link manager per account for the whole app, shared by the pairing pages, device panel,
 * live sync and automatic pairing state transfer. Each paired browser has its own signaling room
 * and WebRTC channel.
 *
 * For allowed accounts the link and live sync stay on, so paired browsers stay connected and their
 * state and playback stay in step without any switches or buttons.
 */
export function DeviceLinkHost({ children }: { children: ReactNode }) {
  const { user } = useCurrentUser();
  const pubkey = user?.pubkey;

  const allowed = isModeratorHubUser(pubkey);
  const canLink = allowed && Boolean(pubkey);

  // Live sync is always on for allowed accounts; it is not a user setting.
  const liveSync = canLink;
  const setLiveSync = useCallback((enabled: boolean) => {
    void enabled;
  }, []);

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

  const pubkeyRef = useRef(pubkey);
  useEffect(() => {
    pubkeyRef.current = pubkey;
  }, [pubkey]);
  const applyingSnapshotRef = useRef(false);

  const onMessage = useCallback((from: string, msg: DeviceChannelMessage) => {
    if (msg.t === "snapshot") {
      const owner = pubkeyRef.current;
      if (!owner || applyingSnapshotRef.current) return;
      if (!readPairings(owner).some(pairing => pairing.peerDeviceId === from)) return;
      applyingSnapshotRef.current = true;
      void applyPairingSnapshot(owner, msg.body).then(error => {
        if (error) {
          applyingSnapshotRef.current = false;
          return;
        }
        seedPairingStateVersions(owner, from);
        clearActiveDevice(owner);
        window.location.reload();
      }, () => {
        applyingSnapshotRef.current = false;
      });
      return;
    }
    for (const handler of [...handlersRef.current]) handler(from, msg);
  }, []);

  const [pairedEvent, setPairedEvent] = useState<DevicePairingEvent | null>(null);
  const [stateSyncReady, setStateSyncReady] = useState(true);
  const stateSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const allowStateSync = useCallback(() => {
    if (stateSyncTimerRef.current !== null) {
      clearTimeout(stateSyncTimerRef.current);
      stateSyncTimerRef.current = null;
    }
    setStateSyncReady(true);
  }, []);
  useEffect(() => () => {
    if (stateSyncTimerRef.current !== null) clearTimeout(stateSyncTimerRef.current);
  }, []);
  const onPaired = useCallback((event: DevicePairingEvent) => {
    setPairedEvent(event);
    setStateSyncReady(false);
    if (stateSyncTimerRef.current !== null) clearTimeout(stateSyncTimerRef.current);
    // The joiner reloads after applying the snapshot; if no copy arrives, resume continuous sync anyway.
    stateSyncTimerRef.current = setTimeout(allowStateSync, 5_000);
  }, [allowStateSync]);

  const enabled = canLink && (liveSync || panelUsers > 0);
  const link = useDeviceLink({ enabled, onMessage, onPaired });
  const { sendTo } = link;

  // A new pairing sends the initiating browser's saved state to the browser that just joined.
  useEffect(() => {
    if (!pubkey || !pairedEvent || pairedEvent.owner !== pubkey || pairedEvent.role !== "initiator") return;
    let cancelled = false;
    void (async () => {
      const text = await encodePairingSnapshot(pubkey);
      if (cancelled || !text) return;
      await sendTo(pairedEvent.pairing.peerDeviceId, { t: "snapshot", body: text });
    })().catch(() => undefined).finally(() => {
      if (!cancelled) allowStateSync();
    });
    return () => {
      cancelled = true;
    };
  }, [allowStateSync, pairedEvent, pubkey, sendTo]);

  const value = useMemo<DeviceLinkContextValue>(
    () => ({
      ...link,
      owner: pubkey,
      stateSyncReady,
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
    [link, pubkey, stateSyncReady, canLink, liveSync, setLiveSync, activeDeviceId, setActiveDeviceId, autoplayBlocked, setAutoplayBlocked, selectDevice, registerSelectDevice, subscribe, acquire],
  );

  return <DeviceLinkContext.Provider value={value}>{children}</DeviceLinkContext.Provider>;
}
