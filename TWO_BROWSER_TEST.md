# Party room WebRTC: two-browser test checklist

Run this before deploying. Unit tests do not cover the real connection.

## Setup
- Two browsers (or one normal window + one private window), two different accounts. Both accounts must have a signer that can sign (local key or extension).
- Account A is the host. Account B is a member. Create a room as A and invite B.
- Open the room in both browsers. Use the same build (`npm run dev` or the deployed preview).
- Open DevTools console in both. Filter for `[roomRtc]` warnings.

## Checks
1. **Connection:** within ~15 s of both being in the room, the mesh shows B as connected on both sides. If not, check the console for `offer failed` / `answer failed`.
2. **Playback:** A presses play. B's playback follows within a few seconds, without a signer prompt on A's side while the mesh is active.
3. **Presence:** the "listening now" count shows both users on both screens.
4. **Reactions:** B sends a reaction. It appears on A's screen, and the reverse. Reactions are cut off after 15 s, so the test must be done during the same track.
5. **Queue:** A changes the queue. This still goes over Nostr (known gap). Confirm it still arrives, so nothing regressed.
6. **Fallback:** block the peer connection (e.g. disable WebRTC in one browser, or use a network that blocks UDP). Playback, presence and reactions must still work through Nostr, with signer prompts as before.
7. **Signer prompts:** while connected, count signer prompts during 5 minutes of playback. Expected: near zero for playback and presence.

## Known limits
- STUN only (no TURN). Some networks (strict NAT, corporate firewalls) will fail to connect. Nostr fallback covers them.
- Queue and chat use the mesh when connected, and always keep the Nostr copy (chat history persists on Nostr).
- Chat relayed over the mesh is accepted only when the sender matches the message author.
- Rooms above roughly 10 members use a full mesh and will be heavy.

## Record results
| Check | Pass/Fail | Notes |
|---|---|---|
| 1 Connection | | |
| 2 Playback | | |
| 3 Presence | | |
| 4 Reactions | | |
| 5 Queue | | |
| 6 Fallback | | |
| 7 Signer prompts | | |
| 8 Chat over mesh | | Send in browser A while connected; B sees it at once, and it appears once after refresh |
| 9 Late join catch-up | | Open B after A has a queue and playing track; B gets playback and queue without waiting for the heartbeat |
