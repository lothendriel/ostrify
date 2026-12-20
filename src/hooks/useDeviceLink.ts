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
  type DeviceSignal,
} from "@/lib/deviceRtc";
import { readDeviceId } from "@/lib/deviceSync";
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
  /** "connecting" covers both our own offer waiting for an answer and an answer on its way back. */
  status: "idle" | "connecting" | "connected";
  /** Device IDs with an open channel. */
  peers: string[];
  connect: () => void;
  cancel: () => void;
  /** Send a message to every connected device. Returns how many channels took it. */
  send: (msg: DeviceChannelMessage) => number;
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
  const [status, setStatus] = useState<DeviceLinkState["status"]>("idle");
  const [peers, setPeers] = useState<string[]>([]);
  const linkRef = useRef<DeviceLink | undefined>(undefined);
  const messageRef = useRef(onMessage);
  messageRef.current = onMessage;
  const relayKey = [...new Set(options.relays)].sort().join("|");
  const pubkey = user?.pubkey;

  useEffect(() => {
    if (!enabled || !pubkey || !user?.signer.nip44 || !relayKey) {
      setStatus("idle");
      setPeers([]);
      return;
    }
    const relays = relayKey.split("|");
    const deviceId = readDeviceId();
    // IDs of signal events we published, so our own subscription echo does not prompt the signer to decrypt them.
    const sentIds = new Set<string>();

    const sendSignal = async (sig: DeviceSignal) => {
      if (!user.signer.nip44) return;
      try {
        const payload = JSON.stringify({ from: deviceId, sig });
        const content = await withTimeout(
          user.signer.nip44.encrypt(pubkey, payload),
          "Your signer did not respond in time.",
        );
        const event = await withTimeout(
          user.signer.signEvent({
            kind: DEVICE_SIGNAL_KIND,
            content,
            created_at: Math.floor(Date.now() / 1000),
            tags: [["p", pubkey], ["alt", "Ostrify browser sync signal"]],
          }),
          "Your signer did not respond in time.",
        );
        if (event.pubkey !== pubkey) return;
        sentIds.add(event.id);
        if (sentIds.size > 64) sentIds.delete(sentIds.values().next().value as string);
        await Promise.allSettled(relays.map(url => nostr.relay(url).event(event, { signal: AbortSignal.timeout(8000) })));
      } catch {
        // Signaling is best-effort; the user can press Connect again.
      }
    };

    const link = new DeviceLink(deviceId, {
      onPeer: (peer, connected) => {
        setPeers(prev => {
          const next = new Set(prev);
          if (connected) next.add(peer); else next.delete(peer);
          return [...next];
        });
        setStatus(connected ? "connected" : "idle");
      },
      onMessage: (from, msg) => messageRef.current(from, msg),
    });
    link.onSignal = sig => { void sendSignal(sig); };
    linkRef.current = link;

    const controller = new AbortController();
    subscribeLive({
      nostr,
      relays,
      signal: controller.signal,
      filters: since => [{ kinds: [DEVICE_SIGNAL_KIND], "#p": [pubkey], since }],
      onEvent: (event: NostrEvent) => {
        if (event.pubkey !== pubkey || sentIds.has(event.id) || !verifyEvent(event)) return;
        if (!user.signer.nip44) return;
        void (async () => {
          try {
            const content = await withTimeout(
              user.signer.nip44!.decrypt(pubkey, event.content),
              "Your signer did not respond in time.",
            );
            const payload = parseDeviceSignal(JSON.parse(content) as unknown);
            if (!payload || payload.from === deviceId) return;
            await linkRef.current?.handleSignal(payload.from, payload.sig);
          } catch {
            // A signal we cannot read or parse is ignored.
          }
        })();
      },
    });

    return () => {
      controller.abort();
      link.close();
      linkRef.current = undefined;
      setStatus("idle");
      setPeers([]);
    };
  }, [enabled, pubkey, user, nostr, relayKey]);

  const connect = useCallback(() => {
    const link = linkRef.current;
    if (!link) return;
    setStatus("connecting");
    void link.connect();
  }, []);

  const cancel = useCallback(() => {
    linkRef.current?.close();
    setStatus("idle");
    setPeers([]);
  }, []);

  const send = useCallback((msg: DeviceChannelMessage) => {
    return linkRef.current?.broadcast(msg) ?? 0;
  }, []);

  return { status, peers, connect, cancel, send };
}
