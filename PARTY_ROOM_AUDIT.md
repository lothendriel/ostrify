# Party room — sign-request audit and no-backend options

Repo: `/opt/data/workspace/ostrify` (Ostrify). Room = NIP-53 record (kind 30311) + NIP-17 gift-wrap invites + ephemeral kinds over Nostr relays.

## Where signer requests come from

| # | Trigger | File | Signer cost |
|---|---------|------|-------------|
| 1 | Room record publish (create / queue update / close / invite) | `useListeningRooms.ts` `publishRoomRecord`, `useCreateListeningRoom`, `useUpdateRoomQueue` | 1 signEvent + 1 nip44.encrypt per publish |
| 2 | NIP-17 invite | `sendInvite` | nip44.encrypt + signEvent(seal) per invitee |
| 3 | Inbox scan on open | `scanInvites`/`unwrapInvite` | 2× nip44.decrypt per wrap, up to 60 wraps = up to 120 decrypts |
| 4 | Invite lookup by `?invite=` wrap id | `useListeningRoomInvite`/`readInviteByWrap` | 1 fetch + 2 decrypts (seal+rumor) — already optimized |
| 5 | Room record reads + decryption | `useListeningRooms`, `useInvitedRoom` | 1 nip44.decrypt per room record per poll |
| 6 | Host playback heartbeat | `usePublishRoomPlayback` | 1 signEvent every 2 min (5 min remote signer) |
| 7 | Member presence heartbeat | `usePresenceHeartbeat` | 1 signEvent every 45 s (5 min remote signer) |
| 8 | Queue live update | `useLiveRoomQueueSender` | 1 signEvent per queue change |
| 9 | Reactions | `useRoomReactions.ts` | 1 signEvent per reaction |
| 10 | Chat message | `useListeningRoomChat` | 1 signEvent + 1 nip44.encrypt per message |
| 11 | Track suggestions | `useRoomSuggestions.ts` | 1 signEvent + 1 nip44.encrypt per suggestion |
| 12 | NIP-42 AUTH on relay connects | `NostrProvider.tsx` | 1 sign per AUTH-requiring relay |

Key point: **every one of these is a signer round-trip when the signer is remote (Amber/NIP-46).** The code already has heavy mitigation for remote signers (coalescing, spacing, dedup, beat merging), but the *architecture* still routes every room event through the signer.

## The real bottleneck

The single biggest cost is **#3 — the inbox scan**. Every cold load scans up to 60 gift wraps × 2 decrypts = up to 120 signer decrypts before the room even opens. The `?invite=` wrap-id path (#4) already avoids this for fresh joins, but:
- Returning members lose the benefit once the wrap scrolls out of the newest-300 window.
- The room *list* page still scans the inbox.

Second biggest: **#6+#7 heartbeats** — a member sitting in a room for an hour pays ~80 presence beats + ~30 playback heartbeats from the host.

## Options without a backend

### A. WebRTC DataChannel for live state (biggest win, no server)
- Replace ephemeral Nostr kinds (playback #6, queue #8, presence #7, reactions #9) with a **WebRTC mesh** between room members.
- Signaling can ride the existing Nostr room record / ephemeral events (one-time, not per-beat).
- Playback position, presence, reactions, and live queue updates become **zero-signer-cost** after setup — they're just `RTCDataChannel.send()`.
- Room record (kind 30311) stays as the durable copy for late joiners / offline members.
- Cost: WebRTC code complexity, NAT traversal (needs STUN; TURN only for ~10-20% of peers), and members must be online simultaneously.
- **This is the standard answer for "listen together" without a server** — it's how most web listening parties work.

### B. Reduce heartbeat frequency further
- Presence TTL is already 2 min (member) / 11 min (remote signer). Could drop member heartbeat to 90 s with TTL 4 min — halves #7.
- Playback heartbeat is 2 min; could go to 5 min for everyone since members already self-correct on drift. Small win.

### C. Persist the invite lookup
- Already done via `joinedRooms` localStorage. Could also persist the *scan cursor* (last wrap id seen) so returning members only scan wraps newer than their last visit — cuts #3 from 120 decrypts to ~0-4.
- Store `lastScanWrapCreatedAt` per account; filter kind-1059 query with `since:`.

### D. Replace gift-wrap invites with a shareable link that carries the key
- Currently the room key only travels inside an encrypted NIP-17 message. A `nostr:` / `ostrify:` URI or a `#k`-tagged public key could let a joiner fetch the room record + key without scanning the inbox.
- NIP-44 key could be encoded in the URL fragment (`#key=...`) — but that leaks the key to anyone with the link. Acceptable for "party room" semantics (the link IS the invite), not for private rooms.
- This eliminates #3 entirely for link-based joins.

### E. Use Nostr's own relay-side features
- NIP-42 AUTH is per-connection; pooling connections (already done via `NPool`) reduces repeats.
- Could move chat to a single kind with `since` polling instead of live subscription — trades latency for fewer relay events, but doesn't reduce signer cost (chat still needs sign+encrypt per message).

## Recommendation

**WebRTC mesh (A) is the only option that fundamentally removes the signer bottleneck for live state.** Everything else is incremental. The room record + invite flow can stay on Nostr (it's already optimized); the *live* layer — playback sync, presence, reactions, queue pushes — is what generates 90% of signer requests during an active session, and that's exactly what WebRTC is built for.

If WebRTC is too big a change, **C + D** (scan cursor + key-in-link) removes the startup cost, and **B** trims the steady-state cost by ~50%.
