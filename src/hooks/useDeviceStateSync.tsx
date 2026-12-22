import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppConfig, AppContextType } from "@/contexts/AppContext";
import type { DeviceChannelMessage } from "@/lib/deviceRtc";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useDeviceLinkContext } from "@/contexts/deviceLinkContext";
import { usePlayer } from "@/hooks/usePlayer";
import { getRelayAuthSettings, replaceRelayAuthSettings, useRelayAuthSettings, type RelayAuthSettings } from "@/lib/relayAuth";
import { readDeviceId } from "@/lib/deviceSync";
import {
  APP_SYNC_FIELDS,
  AUTH_SYNC_FIELDS,
  PREF_SYNC_FIELDS,
  appFieldFromKey,
  appStateKey,
  authFieldFromKey,
  authStateKey,
  buildDeviceStateSnapshot,
  encodeDeviceStateSnapshot,
  historySetSignature,
  isNewerStateVersion,
  isKnownStateField,
  isValidStateFieldValue,
  loadStateVersions,
  parseDeviceStateSnapshot,
  prefFieldFromKey,
  prefStateKey,
  saveStateVersions,
  stateValuesEqual,
  type AppSyncField,
  type DeviceStateField,
  type StateVersions,
} from "@/lib/deviceStateSync";
import { readVisualiserPreference, writeVisualiserPreference, VISUALISER_CHANGE_EVENT } from "@/lib/visualiserPreference";

const SEND_DEBOUNCE_MS = 200;

function currentFieldValues(
  config: AppConfig,
  relayAuth: RelayAuthSettings,
  prefs: {
    volume: number;
    loudnessNormalization: boolean;
    trackFades: boolean;
    smartShuffle: boolean;
    audiobookSpeed: number;
    visualiser: string;
  },
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const field of APP_SYNC_FIELDS) {
    if (field === "blossomServerMetadata" && config.blossomServerMetadata?.isLocal !== true) continue;
    const value = config[field];
    values[appStateKey(field)] = value === undefined ? null : value;
  }
  for (const field of AUTH_SYNC_FIELDS) values[authStateKey(field)] = relayAuth[field];
  for (const field of PREF_SYNC_FIELDS) values[prefStateKey(field)] = prefs[field];
  return values;
}

function applyAuthField(settings: RelayAuthSettings, field: ReturnType<typeof authFieldFromKey>, value: unknown): RelayAuthSettings {
  if (!field) return settings;
  if (field === "defaultMode") return { ...settings, defaultMode: value as RelayAuthSettings["defaultMode"] };
  if (field === "proactive") return { ...settings, proactive: value as boolean };
  return { ...settings, overrides: value as RelayAuthSettings["overrides"] };
}

/**
 * Continuous, bidirectional sync for app settings, relay auth, player preferences and listening
 * history over the paired WebRTC channel. Playback queue/transport state stays in LiveDeviceSync.
 *
 * Every field carries a logical revision and origin device ID; newer revisions win, ties break by
 * device ID. Remote applies are marked so the resulting provider update is not sent back.
 */
export function DeviceStateSync(): null {
  const { config, updateConfig } = useAppContext();
  const player = usePlayer();
  const { user } = useCurrentUser();
  const link = useDeviceLinkContext();
  const owner = user?.pubkey;
  const relayAuth = useRelayAuthSettings(owner);
  const deviceId = useMemo(() => readDeviceId(), []);
  const [visualiser, setVisualiser] = useState(readVisualiserPreference);

  useEffect(() => {
    const update = () => setVisualiser(readVisualiserPreference());
    window.addEventListener(VISUALISER_CHANGE_EVENT, update);
    return () => window.removeEventListener(VISUALISER_CHANGE_EVENT, update);
  }, []);

  const fieldValues = useMemo(
    () => currentFieldValues(config, relayAuth, {
      volume: player.volume,
      loudnessNormalization: player.loudnessNormalization,
      trackFades: player.trackFades,
      smartShuffle: player.smartShuffle,
      audiobookSpeed: player.audiobookSpeed,
      visualiser,
    }),
    [config, relayAuth, player.volume, player.loudnessNormalization, player.trackFades, player.smartShuffle, player.audiobookSpeed, visualiser],
  );
  const deviceHistory = useMemo(() => player.getDeviceHistory(), [player.getDeviceHistory]);
  const historySignature = useMemo(() => historySetSignature(deviceHistory), [deviceHistory]);

  const ownerRef = useRef(owner);
  const linkRef = useRef(link);
  const playerRef = useRef(player);
  const updateConfigRef = useRef<AppContextType["updateConfig"]>(updateConfig);
  const fieldValuesRef = useRef(fieldValues);
  const historyRef = useRef(deviceHistory);
  const initializedOwnerRef = useRef<string | undefined>(undefined);
  const versionsRef = useRef<StateVersions>({});
  const clockRef = useRef(0);
  const baseValuesRef = useRef<Record<string, unknown>>({});
  const remoteFieldsRef = useRef<Set<string>>(new Set());
  const lastHistorySignatureRef = useRef("");
  const previousPeersRef = useRef<Set<string>>(new Set());
  const sendTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => { ownerRef.current = owner; }, [owner]);
  useEffect(() => { linkRef.current = link; }, [link]);
  useEffect(() => { playerRef.current = player; }, [player]);
  useEffect(() => { updateConfigRef.current = updateConfig; }, [updateConfig]);
  useEffect(() => { fieldValuesRef.current = fieldValues; }, [fieldValues]);
  useEffect(() => { historyRef.current = deviceHistory; }, [deviceHistory]);

  const sendSnapshot = useCallback((target?: string) => {
    const currentOwner = ownerRef.current;
    if (!currentOwner || initializedOwnerRef.current !== currentOwner) return;
    const currentLink = linkRef.current;
    if (!currentLink.liveSync || !currentLink.canLink) return;
    const snapshot = buildDeviceStateSnapshot(fieldValuesRef.current, versionsRef.current, deviceId, historyRef.current);
    const message: DeviceChannelMessage = { t: "state", body: encodeDeviceStateSnapshot(snapshot) };
    if (target) void currentLink.sendTo(target, message);
    else if (currentLink.peers.length > 0) void currentLink.send(message);
  }, [deviceId]);

  const scheduleSend = useCallback(() => {
    if (sendTimerRef.current !== null) clearTimeout(sendTimerRef.current);
    sendTimerRef.current = setTimeout(() => {
      sendTimerRef.current = null;
      sendSnapshot();
    }, SEND_DEBOUNCE_MS);
  }, [sendSnapshot]);

  useEffect(() => () => {
    if (sendTimerRef.current !== null) clearTimeout(sendTimerRef.current);
  }, []);

  // Load per-account revision state and establish this render's values as the local baseline.
  useEffect(() => {
    if (!owner) {
      initializedOwnerRef.current = undefined;
      return;
    }
    const loaded = loadStateVersions(owner);
    versionsRef.current = loaded.versions;
    clockRef.current = loaded.clock;
    baseValuesRef.current = { ...fieldValuesRef.current };
    remoteFieldsRef.current.clear();
    lastHistorySignatureRef.current = historySetSignature(historyRef.current);
    previousPeersRef.current = new Set();
    initializedOwnerRef.current = owner;
    if (linkRef.current.peers.length > 0) scheduleSend();
  }, [owner, scheduleSend]);

  // Detect local changes and assign them a new logical revision.
  useEffect(() => {
    const currentOwner = owner;
    if (!currentOwner || initializedOwnerRef.current !== currentOwner) return;
    const next = fieldValues;
    const previous = baseValuesRef.current;
    const updated: Record<string, unknown> = { ...previous };
    let dirty = false;
    for (const [key, value] of Object.entries(next)) {
      if (remoteFieldsRef.current.has(key)) {
        remoteFieldsRef.current.delete(key);
        updated[key] = value;
        continue;
      }
      if (!(key in previous)) {
        updated[key] = value;
        const rev = ++clockRef.current;
        versionsRef.current[key] = { rev, origin: deviceId };
        dirty = true;
        continue;
      }
      if (!stateValuesEqual(previous[key], value)) {
        updated[key] = value;
        const rev = ++clockRef.current;
        versionsRef.current[key] = { rev, origin: deviceId };
        dirty = true;
      }
    }
    for (const key of Object.keys(previous)) {
      if (!(key in next)) delete updated[key];
    }
    baseValuesRef.current = updated;

    if (historySignature !== lastHistorySignatureRef.current) {
      lastHistorySignatureRef.current = historySignature;
      dirty = true;
    }
    if (dirty) {
      saveStateVersions(currentOwner, clockRef.current, versionsRef.current);
      scheduleSend();
    }
  }, [deviceId, fieldValues, historySignature, owner, scheduleSend]);

  const applyRemote = useCallback((body: string) => {
    const currentOwner = ownerRef.current;
    if (!currentOwner || initializedOwnerRef.current !== currentOwner) return;
    const snapshot = parseDeviceStateSnapshot(body);
    if (!snapshot) return;

    const accepted: DeviceStateField[] = [];
    let versionsChanged = false;
    for (const field of snapshot.fields) {
      if (!isKnownStateField(field.key) || !isValidStateFieldValue(field.key, field.value)) continue;
      const current = versionsRef.current[field.key] ?? { rev: 0, origin: deviceId };
      if (!isNewerStateVersion({ rev: field.rev, origin: field.origin }, current)) continue;
      versionsRef.current[field.key] = { rev: field.rev, origin: field.origin };
      clockRef.current = Math.max(clockRef.current, field.rev);
      versionsChanged = true;
      if (!stateValuesEqual(fieldValuesRef.current[field.key], field.value)) accepted.push(field);
    }

    const appUpdates: Partial<AppConfig> = {};
    let appChanged = false;
    let authNext: RelayAuthSettings | null = null;
    const remotePrefs: {
      volume?: number;
      loudnessNormalization?: boolean;
      trackFades?: boolean;
      smartShuffle?: boolean;
      audiobookSpeed?: number;
    } = {};
    let prefsChanged = false;

    for (const field of accepted) {
      const appField = appFieldFromKey(field.key);
      if (appField) {
        const value = field.value === null ? undefined : field.value;
        (appUpdates as Record<string, unknown>)[appField as AppSyncField] = value;
        appChanged = true;
        remoteFieldsRef.current.add(field.key);
        continue;
      }
      const authField = authFieldFromKey(field.key);
      if (authField) {
        authNext = applyAuthField(authNext ?? getRelayAuthSettings(currentOwner), authField, field.value);
        remoteFieldsRef.current.add(field.key);
        continue;
      }
      const prefField = prefFieldFromKey(field.key);
      if (!prefField) continue;
      if (prefField === "volume" && typeof field.value === "number") {
        remotePrefs.volume = field.value;
        prefsChanged = true;
      } else if (prefField === "loudnessNormalization" && typeof field.value === "boolean") {
        remotePrefs.loudnessNormalization = field.value;
        prefsChanged = true;
      } else if (prefField === "trackFades" && typeof field.value === "boolean") {
        remotePrefs.trackFades = field.value;
        prefsChanged = true;
      } else if (prefField === "smartShuffle" && typeof field.value === "boolean") {
        remotePrefs.smartShuffle = field.value;
        prefsChanged = true;
      } else if (prefField === "audiobookSpeed" && typeof field.value === "number") {
        remotePrefs.audiobookSpeed = field.value;
        prefsChanged = true;
      } else if (prefField === "visualiser" && typeof field.value === "string") {
        writeVisualiserPreference(field.value);
        setVisualiser(field.value);
      }
      remoteFieldsRef.current.add(field.key);
    }

    if (appChanged) updateConfigRef.current(current => ({ ...current, ...appUpdates }));
    if (authNext) replaceRelayAuthSettings(currentOwner, authNext);
    if (prefsChanged) playerRef.current.applyRemotePreferences(remotePrefs);
    if (snapshot.history) playerRef.current.mergeDeviceHistory(snapshot.history);
    if (versionsChanged) saveStateVersions(currentOwner, clockRef.current, versionsRef.current);
  }, [deviceId]);

  const { subscribe, liveSync, canLink } = link;
  const stateSyncReady = link.stateSyncReady !== false;
  useEffect(() => {
    if (!liveSync || !canLink || !stateSyncReady) return;
    return subscribe((_from, msg) => {
      if (msg.t === "state") applyRemote(msg.body);
    });
  }, [applyRemote, canLink, liveSync, stateSyncReady, subscribe]);

  // Exchange the full current state whenever a paired browser comes online. Revision comparison
  // makes this reconciliation safe in both directions.
  const peerList = link.peers;
  useEffect(() => {
    const currentOwner = owner;
    if (!currentOwner || !liveSync || !canLink || !stateSyncReady || initializedOwnerRef.current !== currentOwner) {
      previousPeersRef.current = new Set();
      return;
    }
    const current = new Set(peerList);
    for (const peer of current) {
      if (!previousPeersRef.current.has(peer)) sendSnapshot(peer);
    }
    previousPeersRef.current = current;
  }, [canLink, liveSync, owner, peerList, sendSnapshot, stateSyncReady]);

  return null;
}
