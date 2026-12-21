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
5. **Queue:** A changes the queue. It goes over the mesh when B is connected, and always also over Nostr. Confirm B sees it at once, and that a member not on the mesh still receives it through Nostr.
6. **Fallback:** block the peer connection (e.g. disable WebRTC in one browser, or use a network that blocks UDP). Playback, presence, reactions, queue and chat must still work through Nostr, with signer prompts as before. Partial mesh: with three members, block one peer's connection while the other two connect. The blocked member must still get playback, queue and chat via Nostr, and the connected pair via the mesh.
7. **Signer prompts:** while connected, count signer prompts during 5 minutes of playback. Expected: near zero for playback and presence.

## Known limits
- STUN only (no TURN). Some networks (strict NAT, corporate firewalls) will fail to connect. Nostr fallback covers them.
- Queue and chat use the mesh when connected, and always keep the Nostr copy (chat history persists on Nostr).
- Chat over the mesh carries the full signed Nostr event. A receiver accepts it only after verifying the signature, the room tag, and the kind. A forged id from another author never overwrites an existing message.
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

# Device sync: live playback (two browsers, same account)

Live sync keeps two browsers signed in to the **same account** in step over the account's DeviceLink channel. Unlike the snapshot sync, it does not reload the page: play, pause, seek, track changes and queue edits apply to the running player.

## Setup
- Two browsers (or one normal + one private window) signed in to the **same account**, with a NIP-44 signer.
- Open Settings → Device sync in both. Under **Live connection**, turn on **Live sync** in both. Each browser opens (or keeps) the live connection by itself while the switch is on. A second device must also be reachable (turn on Live sync there too, or press Connect live).
- Both should show the other browser as connected. Open DevTools console in both.

## Checks
1. **Connect:** with Live sync on in both, the connection comes up within ~15 s without pressing Connect live. Turning Live sync on in only one browser opens the connection there, but the other must also turn it on to send and apply.
2. **Same track:** A plays a track. B shows the same track at the same position, paused, and its chip shows “Playing on …”. A pauses and resumes; B stays paused and keeps the same position.
3. **Seek:** A drags the progress bar to another point. B moves to the same point, paused. A normal play-through does not cause B to re-seek.
4. **Track change:** A skips to the next track. B switches to the same track at the same position, paused.
5. **Queue edits:** A adds or removes a track, or reorders. B's queue updates while both stay open, without a page reload.
6. **Shuffle and repeat:** A toggles shuffle or repeat. B's toggles match.
7. **Initial state:** with both connected, refresh B. B reconnects, and the browser with the smaller device ID sends its state, so both end up on the same track and position.
8. **No echo:** after a handoff, leave both open for a minute. Neither browser keeps sending state back and forth (DevTools → Network is not involved; check the console has no errors and the players do not flicker).
9. **Video unaffected:** with a video playing in a party room in A, a live state from B does not interrupt the video.
10. **Off:** turn Live sync off in one browser. Changes there no longer reach the other, and the other's changes no longer apply there.

## Handoff
Two browsers signed in to the same account, with Live sync on in both and both connected.
- **Pick the other device:** open the device chip above the player bar on the first browser and pick the other browser. Audio moves to the other browser and the first goes silent. The chip on the first shows “Playing on …” with the other browser’s name; the chip on the other shows “Playing on this device”.
- **Take back:** press Play (or skip or seek) on the first browser. Playback comes back there and the other browser goes silent.
- **Disconnect the active device:** while the other browser is playing, close it or lose its connection. The remaining browser’s chip falls back to neutral, and it stays paused; it does not start playing by itself.

## Known limits
- STUN only, same as the party-room mesh; strict NAT or a firewall can block the connection.
- Position is predicted from when a state arrives, not from either device's clock, so clock skew does not matter. Drift is corrected on every change, on seeks, and by a heartbeat every 30 s while playing.
- Browsers that block autoplay without a user click may stay paused when the other browser presses play.
- A queue too large to send even compressed is skipped for that change; the next change tries again.
- Live sync needs the live connection; the snapshot sync in the same panel is separate and still reloads the page.

## Record results
| Check | Pass/Fail | Notes |
|---|---|---|
| 1 Connect | | |
| 2 Handoff, same track | | |
| 3 Seek | | |
| 4 Track change | | |
| 5 Queue edits | | |
| 6 Shuffle and repeat | | |
| 7 Initial state | | |
| 8 No echo | | |
| 9 Video unaffected | | |
| 10 Off | | |
| 11 Handoff: pick other device | | Audio moves; first goes silent; chip shows “Playing on …” |
| 12 Handoff: take back with Play | | Playback returns to the first browser |
| 13 Handoff: active device disconnects | | Remaining browser stays paused; chip falls back to neutral |
