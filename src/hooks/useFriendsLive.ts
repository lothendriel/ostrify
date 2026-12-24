import { useEffect, useMemo, useRef, useState } from "react";
import { useNostr } from "@nostrify/react";
import type { NostrEvent } from "@nostrify/nostrify";
import { useQueryClient } from "@tanstack/react-query";
import { verifyEvent } from "nostr-tools";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useToast } from "@/hooks/useToast";
import { rememberJoined, type RoomInvite } from "@/hooks/useListeningRooms";
import { applyFriendStatusToCache } from "@/lib/friendStatusCache";
import {
  acceptFriendStatus,
  FRIENDS_LIVE_SIGNAL_KIND,
  FRIENDS_LIVE_TOPIC,
  friendInvitePushFromInvite,
  getOwnStatus,
  inviteFromFriendPush,
  invitePushFits,
  isLiveStatus,
  MAX_REMOTE_FRIEND_LINKS,
  parseFriendInvitePush,
  pickFriendLinks,
  registerFriendInviteSender,
  subscribeOwnStatus,
  type FriendInvitePush,
} from "@/lib/friendsLive";
import { useRemoteSigner } from "@/lib/remoteSigner";
import { appWriteRelays, subscribeLive } from "@/lib/roomLiveChannel";
import { parseRoomSignal, RoomMesh, type NostrEventLike, type RoomMeshMessage, type RtcSignal } from "@/lib/roomRtc";

/** How often a link that has not come up yet is tried again while the friend still wants one. */
const LINK_RETRY_MS = 30_000;
/**
 * Remote signers retry a stalled link far less often. Signaling asks the signer for encryption and a
 * signature, so a failed link must not turn into a steady stream of approvals.
 */
const REMOTE_LINK_RETRY_MS = 5 * 60_000;
const SIGNAL_TIMEOUT_MS = 5_000;
const HEX = /^[0-9a-f]{64}$/;

export interface FriendsLiveOptions {
  /** Mutual friends: the only people whose pushes are trusted. */
  friends: readonly string[];
  /** Friends whose latest status shows them listening right now. */
  liveFriends: ReadonlySet<string>;
  /** Whether the friends panel is open, which keeps idle friends linked too. */
  panelOpen: boolean;
}

export interface FriendsLiveState {
  /** Friends with an open direct link right now. */
  online: ReadonlySet<string>;
  /** Whether this account is advertising a live listening status. */
  live: boolean;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Direct friend links over WebRTC, app-wide.
 *
 * While the friends panel is open, this account is listening, or a friend is listening, a small
 * mesh opens to mutual friends (live friends first, at most a dozen). Accounts using a remote signer
 * open links only while the friends panel is open, only to live friends, and at most
 * MAX_REMOTE_FRIEND_LINKS of them. Listening statuses and party room invites then travel over the
 * DataChannel, ahead of relay polls and gift wraps. When none of those apply the mesh stays closed,
 * so it costs no signer events.
 */
export function useFriendsLive({ friends, liveFriends, panelOpen }: FriendsLiveOptions): FriendsLiveState {
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const { user } = useCurrentUser();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const remoteSigner = useRemoteSigner();

  const selfPubkey = user?.pubkey ?? "";
  const hasNip44 = !!user?.signer.nip44;
  const relayKey = appWriteRelays(config).join("|");

  const friendKey = useMemo(() => {
    const unique = new Set(friends.filter(pk => HEX.test(pk) && pk !== selfPubkey));
    return [...unique].sort().join(",");
  }, [friends, selfPubkey]);
  const friendList = useMemo(() => (friendKey ? friendKey.split(",") : []), [friendKey]);
  const liveKey = useMemo(() => [...liveFriends].filter(pk => HEX.test(pk)).sort().join(","), [liveFriends]);

  // The store is keyed by pubkey, so a change of account reads that account's status from the start.
  const [ownStore, setOwnStatus] = useState<{ pubkey: string; status: NostrEventLike | null }>(() => ({ pubkey: selfPubkey, status: getOwnStatus(selfPubkey) }));
  const ownStatus = ownStore.pubkey === selfPubkey ? ownStore.status : getOwnStatus(selfPubkey);
  const [peers, setPeers] = useState<ReadonlySet<string>>(() => new Set());
  const amLive = isLiveStatus(ownStatus);
  const anyFriendLive = liveKey.length > 0;
  // Stay closed unless something actually needs a link: the panel is open, I am live, or a friend is.
  // A remote signer opens links only while the friends panel is open: background links to every live
  // or mutual friend would ask for approval on each offer, answer and ICE signal.
  const enabled = !!selfPubkey && hasNip44 && (panelOpen || (!remoteSigner && (amLive || anyFriendLive)));

  const meshRef = useRef<RoomMesh | undefined>(undefined);
  const friendSetRef = useRef<ReadonlySet<string>>(new Set(friendList));
  const liveSetRef = useRef<ReadonlySet<string>>(new Set(liveKey ? liveKey.split(",") : []));
  const signerRef = useRef(user?.signer);
  const toastRef = useRef(toast);
  const relaysRef = useRef<string[]>(relayKey ? relayKey.split("|") : []);

  useEffect(() => {
    friendSetRef.current = new Set(friendList);
  }, [friendList]);
  useEffect(() => {
    liveSetRef.current = new Set(liveKey ? liveKey.split(",") : []);
  }, [liveKey]);
  useEffect(() => {
    signerRef.current = user?.signer;
  }, [user?.signer]);
  useEffect(() => {
    toastRef.current = toast;
  }, [toast]);
  useEffect(() => {
    relaysRef.current = relayKey ? relayKey.split("|") : [];
  }, [relayKey]);

  // The mesh and the signaling subscription exist only while `enabled`.
  useEffect(() => {
    if (!enabled) return;
    const self = selfPubkey;

    const sendSignal = async (peer: string, sig: RtcSignal) => {
      const signer = signerRef.current;
      if (!signer?.nip44) return;
      try {
        const content = await signer.nip44.encrypt(peer, JSON.stringify({ from: self, sig }));
        const event = await signer.signEvent({
          kind: FRIENDS_LIVE_SIGNAL_KIND,
          content,
          created_at: Math.floor(Date.now() / 1000),
          tags: [["p", peer], ["t", FRIENDS_LIVE_TOPIC], ["alt", "Ostrify friends live signal"]],
        });
        await Promise.allSettled(relaysRef.current.map(url => nostr.relay(url).event(event, { signal: AbortSignal.timeout(SIGNAL_TIMEOUT_MS) })));
      } catch {
        // Signaling is best effort; the retry timer tries the link again while it is still wanted.
      }
    };

    const handleMessage = (from: string, msg: RoomMeshMessage) => {
      if (from === self || !friendSetRef.current.has(from)) return;
      if (msg.t === "friend-status") {
        if (msg.event === null) return;
        const event = acceptFriendStatus(msg.event, from, friendSetRef.current);
        if (event) applyFriendStatusToCache(queryClient, self, event);
        return;
      }
      if (msg.t === "friend-invite") {
        const push = parseFriendInvitePush(msg.invite, from, friendSetRef.current);
        if (!push) return;
        const invite = inviteFromFriendPush(push);
        // Remember the key so the room opens even if the gift wrap never arrives.
        rememberJoined(self, invite);
        for (const mode of ["inbox", "polling", "opening"]) {
          const key = ["listening-room-invites", self, mode];
          const cached = queryClient.getQueryData<RoomInvite[]>(key);
          if (!Array.isArray(cached)) continue;
          if (cached.some(item => item.roomId === invite.roomId && item.host === invite.host)) continue;
          queryClient.setQueryData<RoomInvite[]>(key, [invite, ...cached]);
        }
        void queryClient.invalidateQueries({ queryKey: ["listening-rooms", self] });
        const track = push.track.title ? ` · ${push.track.title}` : "";
        toastRef.current({
          title: "Party room invite",
          description: `${push.title}${track} — from ${from.slice(0, 8)}…`,
        });
      }
    };

    const mesh = new RoomMesh(
      {
        onMessage: handleMessage,
        onPeer: (peer, connected) => {
          setPeers(previous => {
            const next = new Set(previous);
            if (connected) next.add(peer); else next.delete(peer);
            return next;
          });
          if (!connected) return;
          // Send my current status as soon as the channel opens, so the friend sees it at once.
          const own = getOwnStatus(self);
          if (own) mesh.send(peer, { t: "friend-status", event: own });
        },
      },
      self,
    );
    mesh.onSignal = (peer, sig) => void sendSignal(peer, sig);
    meshRef.current = mesh;

    // The same friend signal reaches every app write relay and can be replayed on reconnect. Each
    // decryption is a signer request for a remote signer, so decrypt each event id only once.
    const seenSignals = new Map<string, number>();
    const firstDelivery = (id: string): boolean => {
      const now = Date.now();
      for (const [key, at] of seenSignals) if (now - at > 60_000) seenSignals.delete(key);
      if (seenSignals.has(id)) return false;
      seenSignals.set(id, now);
      if (seenSignals.size > 512) {
        const oldest = seenSignals.keys().next().value;
        if (oldest !== undefined) seenSignals.delete(oldest);
      }
      return true;
    };

    const controller = new AbortController();
    subscribeLive({
      nostr,
      relays: relaysRef.current,
      signal: controller.signal,
      filters: since => [{ kinds: [FRIENDS_LIVE_SIGNAL_KIND], "#p": [self], since }],
      onEvent: (event: NostrEvent) => {
        if (event.pubkey === self || !friendSetRef.current.has(event.pubkey)) return;
        if (!event.tags.some(([name, value]) => name === "t" && value === FRIENDS_LIVE_TOPIC)) return;
        if (!verifyEvent(event)) return;
        if (!firstDelivery(event.id)) return;
        const signer = signerRef.current;
        if (!signer?.nip44) return;
        void signer.nip44.decrypt(event.pubkey, event.content).then(plain => {
          const payload = parseRoomSignal(parseJson(plain));
          if (!payload || payload.from !== event.pubkey) return;
          void meshRef.current?.handleSignal(payload.from, payload.sig);
        }).catch(() => {
          // A signal that cannot be decrypted is not for this account; ignore it.
        });
      },
    });

    return () => {
      controller.abort();
      mesh.close();
      meshRef.current = undefined;
      setPeers(new Set());
    };
  }, [enabled, selfPubkey, nostr, queryClient]);

  // Links this account opens: only to lower pubkeys, so two friends never offer at once.
  const linkKey = useMemo(() => {
    if (!enabled) return "";
    return pickFriendLinks({
      self: selfPubkey,
      friends: friendList,
      liveFriends: new Set(liveKey ? liveKey.split(",") : []),
      // A remote signer links only to live friends from the open friends panel, a few at most.
      includeIdle: remoteSigner ? false : panelOpen || amLive,
      max: remoteSigner ? MAX_REMOTE_FRIEND_LINKS : undefined,
    }).join(",");
  }, [enabled, selfPubkey, friendList, liveKey, panelOpen, amLive, remoteSigner]);

  useEffect(() => {
    if (!linkKey) return;
    const wanted = linkKey.split(",").filter(Boolean);
    const connectAll = () => {
      const mesh = meshRef.current;
      if (!mesh) return;
      for (const peer of wanted) if (!mesh.isConnected(peer)) void mesh.connect(peer);
    };
    connectAll();
    const retry = window.setInterval(connectAll, remoteSigner ? REMOTE_LINK_RETRY_MS : LINK_RETRY_MS);
    return () => window.clearInterval(retry);
  }, [linkKey, remoteSigner]);

  // Own status changes go out to every open link straight away.
  useEffect(() => subscribeOwnStatus((pubkey, event) => {
    if (pubkey !== selfPubkey) return;
    setOwnStatus({ pubkey: selfPubkey, status: event });
    meshRef.current?.broadcast({ t: "friend-status", event });
  }), [selfPubkey]);

  // Invites sent from the listening rooms hook ride an open link when there is one.
  useEffect(() => registerFriendInviteSender((recipient, invite) => {
    const mesh = meshRef.current;
    if (!mesh || !mesh.isConnected(recipient)) return false;
    const push: FriendInvitePush | undefined = friendInvitePushFromInvite(invite);
    if (!push || !invitePushFits(push)) return false;
    mesh.send(recipient, { t: "friend-invite", invite: push });
    return true;
  }), []);

  return { online: peers, live: amLive };
}
