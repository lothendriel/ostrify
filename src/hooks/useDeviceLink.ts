import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { DeviceLinkController, type DevicePairingEvent, type JoinPairingResult, type LinkSnapshot } from "@/lib/deviceLinkController";
import { readPairings, type DevicePairing, type PairingInvite } from "@/lib/devicePairings";
import { readDeviceId } from "@/lib/deviceSync";
import { deviceDisplayName } from "@/lib/deviceName";
import type { DeviceChannelMessage } from "@/lib/deviceRtc";

export interface DeviceLinkState {
  /** True once the controller has opened signaling for the current account. */
  ready: boolean;
  /** "connecting" covers an open offer waiting for an answer and a peer still opening its channel. */
  status: "idle" | "connecting" | "connected";
  /** Device IDs with an open DataChannel. */
  peers: string[];
  /** Names the peers sent when signaling, keyed by device ID. */
  peerNames: Record<string, string>;
  connect: () => void;
  /** Withdraw pending offers and drop peers that have not connected yet. Open peers stay. */
  cancel: () => void;
  /** Send a message to every connected device. Resolves with how many channels took it. */
  send: (msg: DeviceChannelMessage) => Promise<number>;
  /** Send a message to one connected device. */
  sendTo: (peer: string, msg: DeviceChannelMessage) => Promise<boolean>;
  /** Paired browsers remembered by this browser for the current account. */
  pairings: DevicePairing[];
  /** Start a fresh pairing invite room (QR/link) while the link is open. */
  createPairingInvite: () => PairingInvite | null;
  /** Close an unlinked invite room when its QR/link is dismissed. */
  cancelPairingInvite: (secret: string) => void;
  /** Accept a pairing token and open its signaling room. */
  joinPairing: (token: string) => JoinPairingResult;
  /** Leave an unlinked join room when the page is closed or the user cancels. */
  leavePairing: (secret: string) => void;
  /** Forget a paired browser on this browser and close its room. */
  unlinkPairing: (secret: string) => void;
}

const EMPTY_SNAPSHOT: LinkSnapshot = { peers: [], peerNames: {}, busy: false };

/**
 * Device Sync v2 link manager.
 *
 * Each paired browser is a separate pairwise WebSocket room on the Worker (signaling SDP only) and a
 * WebRTC DataChannel for snapshots and live playback sync. The account signer is never used for
 * linking or reconnecting.
 */
export function useDeviceLink(options: {
  enabled: boolean;
  onMessage: (from: string, msg: DeviceChannelMessage) => void;
  onPaired?: (event: DevicePairingEvent) => void;
}): DeviceLinkState {
  const { enabled, onMessage, onPaired } = options;
  const { user } = useCurrentUser();
  const pubkey = user?.pubkey;
  const deviceId = useMemo(() => readDeviceId(), []);
  const deviceName = useMemo(() => deviceDisplayName(), []);

  const messageRef = useRef(onMessage);
  useEffect(() => {
    messageRef.current = onMessage;
  }, [onMessage]);
  const pairedRef = useRef(onPaired);
  useEffect(() => {
    pairedRef.current = onPaired;
  }, [onPaired]);

  const [linkState, setLinkState] = useState<LinkSnapshot>(EMPTY_SNAPSHOT);
  const [ready, setReady] = useState(false);
  const [pairingsState, setPairingsState] = useState<{ owner?: string; items: DevicePairing[] }>(() => ({
    owner: pubkey,
    items: readPairings(pubkey),
  }));

  const controllerRef = useRef<DeviceLinkController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new DeviceLinkController({
      deviceId,
      deviceName,
      onState: state => setLinkState(state),
      onPairings: (owner, items) => setPairingsState({ owner, items }),
      onPaired: event => pairedRef.current?.(event),
      onMessage: (from, msg) => messageRef.current(from, msg),
    });
  }
  const controller = controllerRef.current;

  useEffect(() => {
    setPairingsState({ owner: pubkey, items: readPairings(pubkey) });
  }, [pubkey]);

  useEffect(() => {
    controller.setEnabled(enabled, pubkey);
    setReady(Boolean(enabled && pubkey));
    return () => controller.setEnabled(false, undefined);
  }, [controller, enabled, pubkey]);

  useEffect(() => () => controller.dispose(), [controller]);

  const connect = useCallback(() => controller.connect(), [controller]);
  const cancel = useCallback(() => controller.cancel(), [controller]);
  const send = useCallback((msg: DeviceChannelMessage) => controller.send(msg), [controller]);
  const sendTo = useCallback((peer: string, msg: DeviceChannelMessage) => controller.sendTo(peer, msg), [controller]);

  const createPairingInvite = useCallback(() => {
    if (!pubkey) return null;
    return controller.createInvite(pubkey);
  }, [controller, pubkey]);
  const cancelPairingInvite = useCallback((secret: string) => {
    controller.cancelInvite(secret);
  }, [controller]);
  const joinPairing = useCallback((token: string): JoinPairingResult => {
    if (!pubkey) return { ok: false, reason: "Log in to link another device." };
    return controller.joinPairing(token, pubkey);
  }, [controller, pubkey]);
  const leavePairing = useCallback((secret: string) => {
    controller.leaveJoin(secret);
  }, [controller]);
  const unlinkPairing = useCallback((secret: string) => {
    if (!pubkey) return;
    controller.unlinkPairing(pubkey, secret);
  }, [controller, pubkey]);

  const pairings = pairingsState.owner === pubkey ? pairingsState.items : readPairings(pubkey);
  const visible = enabled ? linkState : EMPTY_SNAPSHOT;
  const status: DeviceLinkState["status"] =
    visible.peers.length > 0 ? "connected" : visible.busy ? "connecting" : "idle";

  return {
    ready,
    status,
    peers: visible.peers,
    peerNames: visible.peerNames,
    connect,
    cancel,
    send,
    sendTo,
    pairings,
    createPairingInvite,
    cancelPairingInvite,
    joinPairing,
    leavePairing,
    unlinkPairing,
  };
}
