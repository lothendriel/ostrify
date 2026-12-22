# Party room WebRTC: two-browser test checklist

Run this before deploying. Unit tests do not cover the real connection.

## Setup
- Two browsers (or one normal window + one private window), two different accounts. Both accounts must have a signer that can sign (local key or extension).
- Account A is the host. Account B is a member. Create a room as A and invite B.
- Open the room in both browsers. For local testing of Worker signaling, serve the built app through the Worker (`npm run build` then `npx wrangler dev`) or a deployed preview; plain Vite dev falls back to Nostr signaling.
- Open DevTools console in both. Filter for `[roomRtc]` warnings.

## Checks
1. **Connection:** within ~15 s of both being in the room, the mesh shows B as connected on both sides. If not, check the console for `offer failed` / `answer failed`.
2. **Worker signaling and live channel:** with both browsers on the Worker build, Network shows an open WebSocket to `/api/party-signal/ws?room=…` for each member. Connecting the mesh should not publish a new kind `27392` signal event or ask the signer to approve signaling. Playback, queue, presence, reactions and votes should arrive over the encrypted Worker live channel (visible as the "encrypted room channel" status), also without signer prompts. Incoming envelopes must stay opaque; do not log SDP, live payloads or the room key.
3. **Playback:** A presses play. B's playback follows within a few seconds, without a signer prompt on A's side while the mesh is active.
4. **Presence:** the "listening now" count shows both users on both screens.
5. **Reactions:** B sends a reaction. It appears on A's screen, and the reverse. Reactions are cut off after 15 s, so the test must be done during the same track.
6. **Queue:** A changes the queue. It goes over the Worker live channel and mesh when connected, and also over Nostr fallback. Confirm B sees it at once, and that a member not on the Worker/mesh still receives it through a fallback path.
7. **Fallback:** block the peer connection (e.g. disable WebRTC in one browser, or use a network that blocks UDP). Playback, presence, reactions, queue and chat must still work through the Worker channel or Nostr. Partial mesh: with three members, block one peer's connection while the other two connect. The blocked member must still get playback, queue and chat, and the connected pair via the mesh. Also verify signaling and live state fall back to the Nostr kinds when the Worker WebSocket is unavailable.
8. **Signer prompts:** while connected over the Worker room or mesh, count signer prompts during 5 minutes of playback. Expected: near zero for playback and presence.

## Known limits
- STUN only (no TURN). Some networks (strict NAT, corporate firewalls) will fail to connect. Nostr fallback covers them.
- Queue and chat use the mesh when connected, and always keep the Nostr copy (chat history persists on Nostr).
- Chat over the mesh carries the full signed Nostr event. A receiver accepts it only after verifying the signature, the room tag, and the kind. A forged id from another author never overwrites an existing message.
- Rooms above roughly 10 members use a full mesh and will be heavy.

## Record results
| Check | Pass/Fail | Notes |
|---|---|---|
| 1 Connection | | |
| 2 Worker signaling and live channel | | `/api/party-signal/ws` open; signaling and live updates work without signer prompts |
| 3 Playback | | |
| 4 Presence | | |
| 5 Reactions | | |
| 6 Queue | | |
| 7 Fallback | | WebRTC failure and Worker channel unavailability fall back cleanly |
| 8 Signer prompts | | |
| 9 Chat over mesh | | Send in browser A while connected; B sees it at once, and it appears once after refresh |
| 10 Late join catch-up | | Open B after A has a queue and playing track; B gets playback and queue without waiting for the heartbeat |

# Device sync: pairing, automatic state copy and live playback (two browsers, same account)

Device Sync v2 pairs two browsers directly. Signaling (SDP only) goes through the Worker's ephemeral
Durable Object room at `/api/device-signal/ws`; snapshots and live playback go over the encrypted
browser-to-browser WebRTC DataChannel. The account signer is not used for pairing or reconnecting.

## Setup
- Two browsers (or one normal + one private window) signed in to the **same account**.
- Use the same build. Signaling needs the Worker route, so test through a deployed preview or the local
  Worker (`npm run build`, then `npx wrangler dev`), not plain Vite dev.
- Open Settings → Privacy → **Link another device** in browser A. Press **Pair another device** to show a
  QR code and link. Open the link (or enter the code) in browser B while signed in to the same account.
  Keep both browsers online for a moment. No signer prompt should appear.
- After pairing, browser B automatically reloads with A's settings, queue and history copied over (paused),
  and live sync is already on in both browsers; there are no snapshot buttons or Live sync switch to use.
- Both browsers should show each other under **Paired browsers** and **Connected directly**. Open DevTools
  console in both.

## Pairing and snapshots
1. **Pair:** B opens the `/pair#…` link, logs in if needed, and after pairing reloads with A's state. A shows
   the paired browser. The pairing token stays in the URL fragment and never appears in Nostr or signaling logs.
2. **Reconnect:** reload or close and reopen B with A open. The direct connection returns on its own, with
   no QR code and no signer prompt. A reconnect does not resend the state copy.
3. **Wrong account:** open a pairing link on a browser signed in to a different account. It says the link
   belongs to a different account and does not connect.
4. **Expired or bad code:** after ten minutes the QR dialog shows expired and the code is rejected on the
   other browser. A malformed link shows invalid or expired.
5. **Automatic state copy:** on A, change a setting or queue, then pair a fresh browser B. B reloads with A's
   queue, history, settings and track position, paused. The **Backup** card on B offers **Restore backup**
   to bring its previous state back.
6. **Continuous live sync:** after pairing, leave Settings on both browsers and play on A. B stays in step
   without pressing any button or turning on any switch; closing and reopening either browser reconnects
   and resumes syncing automatically.
7. **Continuous settings both ways:** change the theme or color theme on A; B updates immediately. Change a
   player preference such as track fades or audiobook speed on B; A updates without a reload. Change a
   relay setting on A and confirm B reflects it. Changes should not echo back and forth.
8. **History both ways:** play a track on A, then play a different track on B. Both histories contain both
   tracks after syncing.
9. **Offline edits:** while B is closed, change a setting and play a track on A. Open B and confirm it picks
   up the newer setting and merges the history. Change another setting on B before reconnecting and confirm
   A receives it after connecting.
10. **Unlink:** press **Unlink** on one browser and confirm. That browser stops connecting; the other side
    drops the connection too. Unlink it there as well to remove its pairing entry.

## Live playback
Live sync is on automatically for signed-in accounts. Paired browsers keep their connections open and apply
live changes while both are online.

1. **Connect:** the connection comes up within ~15 s without pressing Reconnect or a Live sync switch.
2. **Same track:** A plays a track. B shows the same track at the same position, paused, and its chip shows
   "Playing on …". A pauses and resumes; B stays paused and keeps the same position.
3. **Seek:** A drags the progress bar to another point. B moves to the same point, paused. Normal playback
   does not cause B to re-seek.
4. **Track change:** A skips to the next track. B switches to the same track at the same position, paused.
5. **Queue edits:** A adds, removes, or reorders tracks. B's queue updates while both stay open, without a
   page reload.
6. **Shuffle and repeat:** A toggles shuffle or repeat. B's toggles match.
7. **Initial state:** with both connected, refresh B. B reconnects, and the browser with the smaller device
   ID sends its state, so both end up on the same track and position.
8. **No echo:** after a handoff, leave both open for a minute. Neither browser keeps sending state back and
   forth and the players do not flicker.
9. **Video unaffected:** with a video playing in a party room in A, a live state from B does not interrupt
   the video.
10. **Continuous:** close Settings on both browsers. Changes still reach the other, and both browsers stay
    connected while the app is open; there is no Live sync switch to turn off.

## Handoff
Two browsers signed in to the same account, paired and connected.
- **Pick the other device while playing:** open the device chip above the player bar on A and pick B. B
  auto-plays at the same track and position, A goes silent, A's chip shows "Playing on …" with B's name,
  and B's chip shows "Playing on this device". Pick A from B's chip and it returns to A the same way.
- **Pick the other device while stopped:** pause or stop A first, then pick B from A's chip. B switches to
  active but stays paused at the same track and position. Pause B and pick A to verify the reverse.
- **Take back:** press Play (or skip or seek) on A while B is active. Playback comes back there and B goes
  silent.
- **Disconnect the active device:** while B is playing, close it or lose its connection. A's chip falls back
  to neutral, and A stays paused; it does not start playing by itself.

## Known limits
- STUN only for now; no TURN server is configured. Strict NAT or a firewall can block the connection. Add
  TURN only if real-device testing shows failures.
- Both browsers must be online for pairing, the automatic state copy, and live sync. Nothing is queued on
  a server.
- Signaling rooms are ephemeral and keep no history; the Worker only relays SDP.
- Position is predicted from when a state arrives, not from either device's clock, so clock skew does not
  matter. Drift is corrected on changes, seeks, and a heartbeat every 30 s while playing.
- Browsers that block autoplay without a user click may stay paused when the other browser presses play.
- A snapshot too large to send even compressed is skipped.
- Live sync needs the paired connection; the automatic state copy happens only on a new pairing and leaves
  the receiving browser paused until playback is handed over.

## Record results
| Check | Pass/Fail | Notes |
|---|---|---|
| Pairing 1 Pair | | No signer prompt; token only in URL fragment |
| Pairing 2 Reconnect | | Reload/drop recovers without QR or signer prompt; no state recopy |
| Pairing 3 Wrong account | | Clear mismatch; no connection |
| Pairing 4 Expired/bad code | | Rejected on both sides after expiry |
| Pairing 5 Automatic state copy | | B reloads with A's state paused; backup restore works |
| Pairing 6 Continuous live sync | | No switch/button needed; stays synced after leaving Settings |
| Pairing 7 Continuous settings both ways | | Theme/prefs/relay changes apply on the other browser without reload or echo |
| Pairing 8 History both ways | | Tracks played on either browser merge into both histories |
| Pairing 9 Offline edits | | Settings and history converge after reconnecting |
| Pairing 10 Unlink | | Closes connection and removes pairing |
| Live 1 Connect | | Connection opens automatically |
| Live 2 Same track | | Follower paused and aligned; chip names active device |
| Live 3 Seek | | Follower seeks; normal playback does not trigger seek |
| Live 4 Track change | | Follower switches |
| Live 5 Queue edits | | Follower queue updates without reload |
| Live 6 Shuffle and repeat | | Toggles match |
| Live 7 Initial state | | Refresh reconstructs same track and position |
| Live 8 No echo | | No flicker or repeated sends |
| Live 9 Video unaffected | | Party-room video keeps playing |
| Live 10 Continuous after closing Settings | | Changes still apply on both browsers |
| Handoff 1 Pick other device | | Audio moves; first goes silent; chip updates |
| Handoff 2 Take back with Play | | Playback returns to the first browser |
| Handoff 3 Active device disconnects | | Remaining browser stays paused; chip falls back |
