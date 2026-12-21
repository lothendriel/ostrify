import { useCallback, useEffect, useRef, useState } from "react";
import { useNostr } from "@nostrify/react";
import type { NostrEvent } from "@nostrify/nostrify";
import { verifyEvent } from "nostr-tools";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import {
  DEVICE_SIGNAL_KIND,
  DeviceLink,
  parseDeviceSignal,
  type DeviceChannelMessage,
  type DeviceLinkState as LinkState,
  type DeviceSignal,
} from "@/lib/deviceRtc";
import { readDeviceId } from "@/lib/deviceSync";
import { deviceDisplayName } from "@/lib/deviceName";
import { subscribeLive } from "@/lib/roomLiveChannel";

const SIGNER_TIMEOUT_MS = 60_000;

function withTimeout<T>(promise: Promise<T>, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), SIGNER_TIMEOUT_MS);
    promise.then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); },
    );
  });
}

export interface DeviceLinkState {
  /** "connecting" covers our own offer waiting for an answer and a peer still opening its channel. */
  status: "idle" | "connecting" | "connected";
  /** Device IDs with an open channel. */
  peers: string[];
  /** Names the peers sent with their signals, keyed by device ID. */
  peerNames: Record<string, string>;
  connect: () => void;
  /** Withdraw our offer and drop peers that have not connected yet. Open peers stay. */
  cancel: () => void;
  /** Send a message to every connected device. Resolves with how many channels took it. */
  send: (msg: DeviceChannelMessage) => Promise<number>;
  /** Send a message to one connected device. */
  sendTo: (peer: string, msg: DeviceChannelMessage) => Promise<boolean>;
}

/**
 * Live WebRTC link between two browsers of the same account.
 *
 * Signaling events are ephemeral Nostr events (kind 27394) encrypted with NIP-44 to the account's
 * own pubkey, so only this account's signer can read them. Once the DataChannel is open, snapshots
 * travel over it directly and no more signer calls are needed.
 *
 * While enabled, this browser answers offers. It only sends an offer when `connect()` is called.
 */
export function useDeviceLink(options: {
  enabled: boolean;
  relays: string[];
  onMessage: (from: string, msg: DeviceChannelMessage) => void;
}): DeviceLinkState {
  const { enabled, onMessage } = options;
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const [linkState, setLinkState] = useState<LinkState>({ peers: [], peerNames: {}, busy: false });
  const linkRef = useRef<DeviceLink | undefined>(undefined);
  /** Set when connect() is called before the link exists, so the first connect is not lost. */
  const pendingConnectRef = useRef(false);
  const messageRef = useRef(onMessage);
  const relayKey = [...new Set(options.relays)].sort().join("|");
  const pubkey = user?.pubkey;
  const active = enabled && Boolean(pubkey) && Boolean(user?.signer.nip44) && relayKey.length > 0;

  useEffect(() => {
    messageRef.current = onMessage;
  }, [onMessage]);

  useEffect(() => {
    if (!enabled || !pubkey || !user?.signer.nip44 || !relayKey) {
      pendingConnectRef.current = false;
      return;
    }
    const relays = relayKey.split("|");
    const deviceId = readDeviceId();
    // IDs of signal events we published, so our own subscription echo does not prompt the signer to decrypt them.
    const sentIds = new Set<string>();
    let active = true;
    const signer = user.signer;
    const accountPubkey = pubkey;

    const sendSignal = async (sig: DeviceSignal) => {
      if (!signer.nip44) return;
      try {
        const payload = JSON.stringify({ from: deviceId, name: deviceDisplayName(), sig });
        const content = await withTimeout(
          signer.nip44.encrypt(accountPubkey, payload),
          "Your signer did not respond in time.",
        );
        const event = await withTimeout(
          signer.signEvent({
            kind: DEVICE_SIGNAL_KIND,
            content,
            created_at: Math.floor(Date.now() / 1000),
            tags: [["p", accountPubkey], ["alt", "Ostrify browser sync signal"]],
          }),
          "Your signer did not respond in time.",
        );
        if (!active || event.pubkey !== accountPubkey) return;
        sentIds.add(event.id);
        if (sentIds.size > 64) sentIds.delete(sentIds.values().next().value as string);
        await Promise.allSettled(relays.map(url => nostr.relay(url).event(event, { signal: AbortSignal.timeout(8000) })));
      } catch {
        // Signaling is best-effort; the offer timeout returns the UI to idle.
      }
    };

    const link = new DeviceLink(deviceId, {
      onState: state => {
        if (active) setLinkState(state);
      },
      onMessage: (from, msg) => messageRef.current(from, msg),
    });
    link.onSignal = sig => { void sendSignal(sig); };
    linkRef.current = link;
    // A child effect (live sync) runs before this effect creates the link. If it asked to connect, connect now.
    if (pendingConnectRef.current) {
      pendingConnectRef.current = false;
      void link.connect();
    }

    const controller = new AbortController();
    subscribeLive({
      nostr,
      relays,
      signal: controller.signal,
      filters: since => [{ kinds: [DEVICE_SIGNAL_KIND], "#p": [accountPubkey], since }],
      onEvent: (event: NostrEvent) => {
        if (!active || event.pubkey !== accountPubkey || sentIds.has(event.id) || !verifyEvent(event)) return;
        if (!signer.nip44) return;
        void (async () => {
          try {
            const content = await withTimeout(
              signer.nip44!.decrypt(accountPubkey, event.content),
              "Your signer did not respond in time.",
            );
            if (!active) return;
            const payload = parseDeviceSignal(JSON.parse(content) as unknown);
            if (!payload || payload.from === deviceId) return;
            await link.handleSignal(payload.from, payload.sig, payload.name);
          } catch {
            // A signal we cannot read or parse is ignored.
          }
        })();
      },
    });

    return () => {
      active = false;
      controller.abort();
      link.close();
      if (linkRef.current === link) linkRef.current = undefined;
    };
  }, [enabled, pubkey, user, nostr, relayKey]);

  const connect = useCallback(() => {
    const link = linkRef.current;
    if (!link) {
      // The link is created in an effect, which runs after child effects. Remember the request until then.
      pendingConnectRef.current = true;
      return;
    }
    // The link ignores this while it is already busy or connected, so the status cannot get stuck.
    void link.connect();
  }, []);

  const cancel = useCallback(() => {
    linkRef.current?.cancel();
  }, []);

  const send = useCallback((msg: DeviceChannelMessage) => {
    return linkRef.current?.broadcast(msg) ?? Promise.resolve(0);
  }, []);

  const sendTo = useCallback((peer: string, msg: DeviceChannelMessage) => {
    return linkRef.current?.send(peer, msg) ?? Promise.resolve(false);
  }, []);

  // When the link is not active, report idle without waiting for an effect to reset state.
  const visible = active ? linkState : { peers: [], peerNames: {}, busy: false };
  const status: DeviceLinkState["status"] =
    visible.peers.length > 0 ? "connected" : visible.busy ? "connecting" : "idle";

  return { status, peers: visible.peers, peerNames: visible.peerNames, connect, cancel, send, sendTo };
}
