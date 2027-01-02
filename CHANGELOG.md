# Changelog

All notable user-facing changes to Ostrify are recorded here, newest first.

## Updates — 2027-01-01

- Moderators can now see how many people use Ostrify and when. A new **Active usage** card on the moderator hub (`/moderator`) shows browsers online now, today so far beside yesterday, the last 7 and 30 days beside the periods before them, how many were seen for the first time, a chart by day for the last 30 or 90 days, today by hour, and which app, area of the app and country the use came from. Every figure is a count of browsers, never a name: one person on several devices counts more than once. Dates and hours follow the time zone of the moderator's own device, so a new day begins at midnight there; the card names the zone it used and, if the server could not use it, says that it fell back to the world clock. Reading the totals asks your signer to approve one request, which is then reused for up to about 11 hours.
- The counts come from small anonymous reports that each open app (web, desktop and Android) sends while it is in use: on opening, every four minutes while the app is visible, every eight minutes while it is hidden with audio still playing (also when the desktop app's window is closed to the tray or shown as a mini-player), soon after you move to another area of the app, sign in or out, or start or stop playback (at most one extra report a minute), and a last one when the app closes. A report carries only a random ID made up by the browser, the kind of app, the broad area of the app that is open, whether you are signed in, and whether something is playing; the server adds the time and the country of the connection. It never carries an account, key, network address, track, page, playlist or search, and nothing is published to Nostr. The server keeps only a hash of the random ID and stores totals for 90 days.
- **Settings > Privacy** has a new **Usage counts** switch, on by default and saved in the browser only. Turning it off stops the reports from that browser and asks the server to delete its earlier ones; if that request does not get through, it is retried the next time the app opens. Counting starts as this update reaches the apps, and embedded players on other sites are not counted.
- The moderator hub now shows **Active usage** first. Each tool on the hub can also be folded shut by clicking its heading and opened again the same way, so one tool can be read at a time. A folded tool is closed, and its contents load afresh when it is opened.
- Live streams, recordings and saved streams now appear in rows of up to four cards instead of two. The number per row follows the width of the page rather than the size of the screen, so it changes when the sidebar or a side panel opens or closes: one card per row on a phone, two on a narrow page, three in between, and four once the page is about 1024px wide, which is the case on screens from about 1366px with the sidebar open and from 1280px with it folded. Each card gives its title and summary the full width of the card, shows **Watch in Ostrify** as a small label in the corner of the thumbnail, and keeps its buttons along the bottom of the card so they line up across a row.
- The **Streams** tab on the Music page is now called **Music Streams**. The tab's address is unchanged, so existing links to it still open it. When the page is too narrow for both video tabs to fit on one line, **Odysee** now moves to a second line; before, it could run past the edge of its row when the sidebar and a side panel were open on a screen narrower than about 1040px.
- The video row of the Music page has a new **Other Streams** tab, to the right of **Music Streams**. It lists the live streams and recordings that **Music Streams** leaves out: every stream that is neither tagged as music nor published through TuneStr, whatever its topic or host. Each stream appears in one of the two tabs and never in both. The tab works like **Music Streams**: live streams are checked automatically every minute, and **Show recordings**, **Show more recordings** and **Load older recordings** browse further back. Relays cannot be asked for everything except music, so this tab reads the recent streams of every topic from your relays and sorts them itself. Its address is `/music?source=non-music-streams`. Links that use the older `other-streams` address still open **Music Streams**, as they have since December. Streams in the new tab can be played, saved, shared and opened from a link in the same ways as music streams, and **Browse streams** on a stream's page now opens whichever of the two tabs lists that stream.
- The moderator hub (`/moderator`) now opens with every tool folded, so the page is a short list of headings and nothing loads until a tool is opened; before, all six tools were open and loading at once. The usage totals, which ask your signer to approve a request, are therefore now requested when **Active usage** is opened rather than on every visit to the hub. **Expand all** and **Collapse all**, at the top right of the list, open or fold every tool at once, and each is greyed out while it would change nothing. Which tools are open is not remembered: the hub starts folded again on each visit.
- The saved streams page (`/streams`) is now called **Saved Streams**: in the page heading, in the browser tab title, and in its row of the Library list in the sidebar, whose play button is now **Play Saved Streams**. Before, all of these said **Streams**. The saved list that earlier versions called **Other Streams** is now called **Other Saved Streams**, which tells it apart from the **Other Streams** tab on the Music page. The list itself is unchanged: it keeps the same address on Nostr (`ostrify-other-streams`) and the same streams, and the save, remove and move labels that name it use the new name. A list that already exists under the old name is shown with the new one without anything being published; the name stored in the list changes the next time Ostrify writes to it, as when you add or remove a stream in it.

## Updates — 2026-12-30

- Nostr Wallet Connect connections created for other apps now work even when the wallet does not allow the optional `get_info` method, such as a connection that only grants `pay_invoice`. Zap invoices also no longer fail when a Lightning service refuses a Nostr zap request or returns an opaque description hash (Primal lightning addresses do this); Ostrify retries as a checked plain Lightning payment instead.
- A remote signer that does not answer no longer leaves a zap stuck on “Creating invoice…” for a minute and then failing. Ostrify waits up to 20 seconds for the signed zap request, then creates a checked plain Lightning payment.
- Music and podcast episodes now support streaming sats while you listen. Open the existing zap dialog from the player bar or listening room and switch to **Stream per minute** to pay the current artist, publisher or podcast show once a minute. The active state reuses the same zap button, follows playback across tracks, pauses when playback pauses, skips items without a Lightning address until a supported item plays, and stops when playback ends or a payment fails.
- Home-page images are about half the size they were. The December decorations are stored at the size they are shown, and the genre backgrounds and the December night scene use a leaner encoding.
- The artwork for the October, November, Valentine's Day and Dungeons & Dragons themes, the backgrounds of the color palettes, the audiobooks picture and the theme preview pictures are about 80% smaller in total. Small decorations are stored at the size they are shown, and the larger pictures use a leaner encoding.

## Updates — 2026-12-29

- Release notifications now open the release. When a followed artist publishes a new track on Nostr or Wavlake, or a followed Tuniverse show publishes a new episode, the notification names the track or episode, and selecting the notification opens that item on its audio page; the artist's name still opens the artist page. Notifications saved before this change keep opening the artist page.
- Tuniverse release alerts now fire. Podcast Index's feed record does not report a newest-item date, which the alert relied on, so the alert now reads the feed's episode list to find the newest episode; both requests come from the Worker's four-hour cache.
- The app starts faster in the browser, the desktop app and the Android app. The HLS radio player library (about 180 KB compressed) now downloads only when an HLS station starts, and an unused Buffer polyfill no longer ships, which makes the JavaScript loaded on startup about a quarter smaller.
- Returning visitors no longer re-check every script and stylesheet with the server on each visit, because built files are now kept in the browser cache for a year.
- Caching the app for offline use now waits until the page has finished loading, so it no longer competes with the first paint.
- The Audio option of a live stream's video player now plays in the Android app. The player had handed the stream to the browser's own HLS player, which desktop Chrome can play but the Android app's browser cannot; the stream now plays through the same HLS player library the video player uses. A browser whose own HLS player fails a stream it claims to support now retries that stream through the library instead of showing an error.

## Updates — 2026-12-28

- On phones, the player bar is now a single compact row showing artwork, track information, like/save, play/pause, unmute, audio-only stream controls and playback errors. Seeking, skipping, shuffle, repeat, queue, audiobook controls, zap, radio favorites and sharing remain available in the Listening Room, and the full player bar is unchanged on desktop.
- Phones now have a bottom navigation bar for Home, Search, Library, Rooms and More. More opens a focused list of secondary destinations (Music, Local Files, Radio, Podcasts, Audiobooks, Friends, Analytics and Artist Stats) instead of the desktop sidebar.
- Chat, queue, notifications and friends activity panels fill the full height of the screen on phones, with their headers and close buttons kept clear of the top and bottom safe areas.
- The Library tab on phones now opens a dedicated Library page listing Favorite Radio, Party Rooms, Followed Artists, Saved Music, Streams, Saved Audiobooks, Saved Podcasts and playlists, with the sidebar’s filters, sorting, playlist creation and organization tools.

## Updates — 2026-12-27

- Boostagram posts now use a clearer Ostrify layout: a `⚡ Just boosted X sats ⚡ via Ostrify` headline, a quoted message, the boosted episode or show title and publisher when known, an automatic creator mention when known, and a link. The underlying tags, payment rules and one-post-per-invoice guarantee are unchanged.
- Podcast episodes and shows with a Lightning address now offer **Boost**: send sats with a custom boostagram message. The message travels in your signed Nostr zap request when the recipient supports zaps, or as a Lightning payment comment when the recipient’s LNURL-pay endpoint advertises comments. If the provider supports neither, the payment can still be made and the dialog says the message cannot be attached. After a signed-in listener’s payment is confirmed, a non-empty message is also published publicly on Nostr as a kind `1` boostagram note with `boostagram`/`value4value` tags, the tip amount in sats, an automatic mention of the artist or podcast show when its Nostr identity is known, and podcast/episode references when known. Episode pages show a labeled Boost button, and the podcast zap buttons open the boostagram dialog.

## Updates — 2026-12-25

- Party room “listening now” shows every listener again, including you. Each page counts its own heartbeat instead of relying on a relay echo, and a member whose encrypted Worker connection falls back to Nostr is answered over Nostr while live-channel listeners mirror their beats there, so mixed connections still show everyone as they come and go. Mirrored beats are marked so live-channel listeners stop signing extra Nostr heartbeats for each other once a fallback listener leaves.
- Party Rooms are open to everyone again. The under-construction label is gone from the sidebar entry, and every signed-in account can open the Party Rooms page, host or join rooms, and sync them across devices.

## Updates — 2026-12-24

- Party room hosts can send an invitation again to a friend already listed in the room. The friend stays selectable in the invite list instead of disappearing after the first attempt, so an invite that never reached their DM relays can be retried.
- Party room playback controls reach mobile members reliably again. Host pause, play, seek and track changes go out over the encrypted Worker room and WebRTC without waiting for presence, the Worker keeps the latest encrypted playback and queue state for reconnects and late joiners, and a member returning to the app catches up over HTTP if it missed a live update. Members apply a fresh host update immediately instead of waiting for the next follow tick or action cooldown. Dead mobile signaling sockets are detected and reconnected instead of silently staying open.
- Remote signers such as Amber are no longer flooded with signature requests while you listen or join a party room. Background friend links stay closed for remote signers and open only from the friends panel to a few live friends, stalled links retry less often, a friend signal arriving from several relays is decrypted once, and WebRTC offers and answers no longer send separate signed events for ICE candidates already carried in their SDP. Party room signaling also gives the Worker room longer to connect before falling back to signed Nostr events.
- Party rooms recover faster when the Worker signaling room cannot be reached: remote signers start the signed relay fallback as soon as the realtime connection drops instead of waiting 15 seconds. A party room signal relayed more than once is handled once, and an ICE candidate that arrives before the offer is applied instead of sent back to its sender.
- Party room invitations that fail now say who was not reached and why, naming the friend and their DM relays instead of a key prefix and "their DM relays did not accept the invite". A DM relay that asks you to authenticate is given a chance to accept the invite after you approve the request, and a friend with no DM relay list is told apart from one whose relays are offline.
- If a party room invitation does not arrive, it is remembered on the host's device. The room page lists the undelivered invitations with **Send again**, and the Party Rooms list marks rooms that have one, so you can send the invite again without republishing the room or reinviting everyone else.
- The mobile player bar now keeps the like/save heart, Lightning zap, Listening Room and queue controls visible, while shuffle, repeat, and sharing live in a compact More menu. The Lightning zap remains available in the expanded Listening Room too.
- Pairing no longer copies a muted player state to the other browser, and mobile now lets you unmute and adjust volume from the expanded Listening Room. When muted on a small screen, the player bar shows a tappable Muted indicator.
- Collaborative playlist invitations are no longer scanned automatically on every page load. The library reads invitations already saved on this device, and checking the NIP-17 inbox for new invitations is now an explicit refresh button in Your Library, so loading the home page no longer asks your signer to decrypt unrelated messages.

## Updates — 2026-12-22

- Party Rooms are under construction for regular accounts. The sidebar entry is covered by an under-construction banner and the room pages are unavailable until the feature is finished; allowlisted accounts can still open and test them.
- **Local Files** lets you play music stored on your device through Ostrify without uploading it. Add individual audio files or a folder from the sidebar; tracks, artists, albums, duration and embedded cover art are read on your device, and the imported copies live in this browser’s IndexedDB storage. Local files work with the queue, shuffle, repeat, fades and listening room, but stay on that browser: they are not sent to Blossom or relays, shared to Nostr, synced to other browsers, shown in listening statuses or shared in party rooms. Use **Protect storage** on the Local Files page to ask the browser to keep the library when disk space runs low; clearing site data removes imported copies while leaving your originals untouched.

- Device sync is rebuilt around direct browser-to-browser connections and is available to all signed-in accounts. Pair another browser with a QR code or link; paired browsers reconnect through an ephemeral Worker signaling room without asking your signer to approve anything, and state, history and playback travel directly over an encrypted WebRTC data channel. Relay-stored snapshot events and the old relay browser list are no longer used.
- Switching playback to another connected browser carries the current player state with it: if the controlling browser is playing, the other browser resumes playing at the same spot; if it is paused or stopped, the other browser stays stopped too. This works in either direction.
- Pairing is automatic after the link opens: the browser showing the QR code or pairing link sends its settings, queue, and listening history to the new browser, which keeps a local backup of its previous state. Live sync stays on without a switch, so paired browsers keep state and playback in step whenever both are online.
- Settings, relay and player preferences, and listening history now sync continuously in both directions while paired browsers are online. Changes apply immediately without a reload, simultaneous changes resolve deterministically, listening history merges entries from both browsers, and reconnecting exchanges state so offline changes are not lost.
- Party Room WebRTC signaling now prefers the Worker WebSocket room `/api/party-signal/ws` with encrypted SDP/ICE envelopes, avoiding Nostr signing for mesh setup. Live playback, queue, presence, reactions and votes also travel over the same encrypted Worker room when connected, with the WebRTC mesh used as a direct path and ephemeral Nostr kinds retained as fallback when the Worker room is unavailable. The durable room record, invites, chat history and suggestions stay on Nostr.

## Updates — 2026-12-21

- The profile editor loads again when some read relays are unreachable or slow. It still refuses to treat an incomplete lookup as "no profile yet", so an existing profile is never overwritten from a partial read.
- Profile pages no longer keep all sections hidden when one of the default read relays is down. Relays that error or stay silent are treated as unavailable instead of leaving the privacy check unfinished forever, while relays that are merely slow still count as an incomplete read.
- The notification bell now shows more than new followers: zaps sent to you, party rooms started by people you follow, new releases from artists you follow on Tuniverse, Wavlake and Nostr, and (for moderators) changes to the shared artist blocklist and audiobook takedown list. Notifications stay on this device.
- The notifications panel uses one status message for every notification source, and its Try again button rechecks follows, zaps, party rooms, releases and moderation updates instead of only follows.
- Zap alerts only count receipts whose attached zap request is signed by the sender and addressed to you, so a forged receipt cannot put words in someone else's mouth.
- Release alerts check the first 8 followed artists on Tuniverse and the first 8 on Wavlake; the notifications panel now says when you follow more artists than that. Newly followed artists are recorded quietly, so following someone does not replay their back catalogue.
- The bell checks less often while the panel is closed, and pauses while the tab is hidden.
- Party-room notifications open the room instead of the host's profile.
- Lightning payments are more reliable. Asking a Lightning address or zap service for an invoice now retries brief network hiccups and rate limits, falls back when a browser blocks the request, and shows a clear reason when the service refuses instead of a raw error or blank message. Every invoice is checked against the amount you approved before it is shown, and an invoice that is for the wrong payment is never displayed.
- The zap dialogs and holiday theme checkout now tell you when an invoice expires and let you create a new one in place, instead of leaving an old QR code on screen that a wallet would reject. Holiday theme payments also stop polling an expired invoice after a short grace period, and check the address and amount before asking for an invoice.
- Paying with a browser wallet no longer gets stuck if the wallet extension never answers. If the wallet doesn’t confirm a payment, the dialog says the payment status is unknown and asks you to check your wallet’s history before paying again, so you don’t pay twice.
- Zapping the developer now uses the same checks and safeguards as zapping an artist, including the “plain Lightning payment” fallback when a service ignores the zap request.
- Confirming a payment no longer keeps polling the Lightning service while the Ostrify tab is in the background; it checks again as soon as you return to the tab.

## Updates — 2026-12-20

- Feeds and pages stay responsive while Ostrify checks relay data. Event signatures are verified in background workers instead of on the page, so the Home feed loading or scrolling no longer freezes while events arrive.
- Changing a setting that has nothing to do with relays (such as the theme) no longer makes every Nostr query refetch, and the first page load no longer repeats its queries right after starting them. Queries refresh only when the relays in use actually change.
- The Home feed skips relays that have been failing until they recover, instead of waiting on them for every section.

## Updates — 2026-12-19

- You can now publish audiobooks. Open **Audiobooks > Community > Publish an audiobook**, add the book details and one audio file per chapter, and put the chapters in order. Each chapter can be up to 200 MB. You must confirm that you have the rights to the book and the recording before publishing.
- Published audiobooks appear in a new **Community** tab on the Audiobooks page, play with the same speed and sleep-timer controls as other audiobooks, and can be saved to your audiobook library.
- **My audiobooks** lets you hide a book in Ostrify or delete it. Deleting asks relays to remove it; some relays may keep a copy.
- Each community audiobook has a **Report** button. Moderators review reports and can remove a book from Ostrify.

## Updates — 2026-12-18

- Collaborative playlists. A playlist owner can open a playlist and choose **Invite people** to invite friends or anyone by npub. Invited people see the playlist under Collaborative in their library and can add, remove, and reorder tracks with everyone else who was invited. Changes apply automatically—no owner approval step—and everyone who opens the playlist sees them, including its public playlist page. Only the owner can invite or remove collaborators, change the playlist's name, description, cover, or visibility, or delete it. Collaborative playlists are public: anyone can listen. Removing a collaborator keeps the tracks they already added and stops their future changes from applying. Invite messages are NIP-17 private messages; the playlist itself is public, and Ostrify also finds a playlist from its public list once relays have it. Relays may be slow or drop events, so a change can take a moment or need a refresh before it shows.

## Updates — 2026-12-16

- Relay health indicators in Settings > Relays are more accurate and resilient. A relay that connects but declines the check (for example because it requires authentication) is shown in amber with the reason instead of red, and checks no longer ask your signer to answer NIP-42 authentication. Each list has a **Check again** button, a dropped connection is retried once, and an unreachable relay explains whether it timed out, could not connect, or uses an insecure `ws://` address. Importing the NIP-65 list or Blossom server list reads from the right relays and says when some did not respond. The Ostrify relay list accepts only WebSocket addresses, and unusable saved relay entries are kept out of queries.
- The sign-in dialog has a new Firewisp-style layout: a left-aligned header with the Ostrify logo, an Extension / Bunker / Key / New tab bar, and one primary action per tab. The page behind it is dimmed and blurred so the dialog stands out. The browser-extension confirmation dialog uses the same look.
- The Party Rooms page now explains why **Create room** is greyed out: no track is loaded in the player, or the signer does not support NIP-44 encryption. The reason appears right under the button instead of leaving a dead control when a name and friends are filled in.
- Your NIP-65 relay list is now editable in Settings > Relays. Add a relay by address, remove one, and choose whether each is read from, published to, or both. A bare host is saved as `wss://`, and only WebSocket relay addresses without credentials are accepted.
- **Import from Nostr** loads the newest kind 10002 list your relays return and shows it on this device. It asks first when you have unpublished changes, and keeps this device's list when nothing can be found.
- **Publish list to Nostr** signs a new kind 10002 event and reports how many write relays accepted it, so a partly delivered list is visible instead of silently assumed. Relays switched off for writing here are not sent it.
- Edits are saved on this device and marked unpublished. Background relay reads no longer replace them; the section says when changes are waiting and offers to publish them or import the published list over them.
- The per-relay read and write switches still control only how Ostrify uses a relay on this device. They now sit in each relay's menu, labelled, so they are not confused with the markers that are published.
- Device sync sends a browser's settings, queue, current track, and listening history as one encrypted event. Each send is encrypted on the device, so a long queue no longer makes the signer fail. Your signer only encrypts a small key that unlocks it.
- Large queues are compressed before sending. If a snapshot is still too large after compression, the send stops and tells you to remove some queued tracks. Listening history is dropped first if that makes it fit.
- Continue on this browser reads both the new format and copies sent by earlier builds.
- Remove deletes a browser's sync event, including the separate queue events that an earlier build published.
- Device sync is manual. Nothing syncs in the background. Send and Continue only run when you press them in Settings > Privacy. This corrects the 2026-12-15 entry below, which said a device applies a newer snapshot when it starts.

## Updates — 2026-12-15

- Link another device. Settings > Privacy shows a QR code. Scan it with your phone, log in with your signer app, and confirm. The code holds no secret, and the link expires after five minutes.
- Settings, the playback queue, the now-playing position, and listening history sync between devices on the same account. The snapshot is encrypted to your own key, and a device applies a newer snapshot when it starts.

## Updates — 2026-12-14

- "Listening now" follows a room as it happens. Members' presence beats every 45 seconds instead of every five minutes, and a beat lapses two minutes after the last one, so someone who closes the tab on their way out drops off the count in about two minutes rather than eleven. The count carries a live pulse and is announced by screen readers as it changes.
- Each member's heartbeat now says how long it stays good, and readers honour that per member. An account behind a remote signer that may ask for approval on every signature keeps the slower five-minute beat and an eleven-minute window it declares itself, so it is neither prompted once a minute nor dropped in between beats.
- Leaving still removes a member at once, and a beat delivered late by a slow relay after their goodbye no longer puts them back in the count. The Party Rooms list and the room header count members the same way.

- Likes made before Ostrify published reactions can now count toward artist stats. A new switch in Settings, **Offer to publish reactions for earlier likes**, adds a card to Liked Songs that publishes them 10 per run and 100 a day, with a Stop button and a Withdraw option for anything it published. The switch is off by default, and turning it off again hides the offer while leaving already-published reactions withdrawable. Each run first checks which likes already have a reaction, so it is safe to repeat. Likes are only ever signed by the account that made them, so nobody's likes can be backfilled for them.
- Liking a track now also publishes a public Nostr reaction (kind 7), so it counts in the artist's stats instead of staying private. Undoing the like withdraws the reaction.
- Party rooms explain track suggestions.
 Members see how to suggest a track from the list icon on any track, what happens after they send it, and the limits on how often they can. The host sees a note that Add puts the track at the end of their queue and that Dismiss hides it on this device.
- Artist and publisher profiles have a **Follow artist** button beside Start artist radio, and it writes to your Followed Artists set. Before, the only follow on a profile added that account to your Ostrify friends, so an artist you followed there never appeared in Followed Artists in your library. The two buttons now sit next to each other and are named for what they save.
- Following an artist from a profile keeps their relay hints and any Wavlake or Tuniverse entries in your follow set, and the button reports Unfollowed artist when you remove one. Wavlake and Tuniverse artist pages are unchanged, and following still needs a signed-in Nostr account.

## Updates — 2026-12-13

- Artists get Artist Stats for the audio they publish: the tracks found on their relays, Ostrify followers, reactions, and sats received through zap receipts, with a per-track table. Open it from the sidebar, a publisher's profile, or `/artist-dashboard/<npub>`.
- Artist Stats is Nostr only, and says so on the page: a badge beside the title, a section explaining that releases living only on Wavlake, Tuniverse, or an RSS feed are left out even when Ostrify can play them, and cards reading "Tracks on Nostr", "Nostr albums", and "Nostr catalog" instead of a bare "Published audio". The first limits entry spells out why: there is no Nostr event to count or attach a zap to.
- Tip totals separate the sats that point at your tracks from the zaps sent to your profile or notes, so a busy account's zaps do not read as music income. A track that is later republished still collects its reactions and zaps, because addressable tracks are matched by their address as well as their event id.
- A window narrows reactions and zaps to the last 30 or 90 days, or the whole receipt history with All time. The relay applies it, so a busy account's recent tips are not pushed out of the response by older ones. Tracks, followers, and catalog status stay current either way, and every figure names the window it was counted over.
- Artist Stats says which of your tracks the Ostrify catalog relay returns right now, and says plainly when that relay cannot be reached instead of showing an empty result.
- There are no play counts, and the page states why: listening history stays in each listener's browser. Reactions, zaps, and followers are the signals that are actually public, and the page lists what each number can and cannot tell you.
- Artist Stats is a public page and behaves like one: each artist's page has its own title and description, a canonical link, preview metadata using the artist's own image, and a Share button. A line under the header says the numbers come from public relay data, so an artist knows a shared link shows listeners what it shows them.
- Artist profiles that publish audio carry a Stats link to Artist Stats, and the page is named Artist Stats in the sidebar, its header, its title, and its share text. The URL is still `/artist-dashboard`.

- "Listening now" fills in as soon as someone opens a room. Presence is sent as a short-lived note, so a page that had just loaded used to show only itself until the next heartbeat, up to five minutes later. A page that starts listening now asks the room who is there, and the others answer within a second. Answers are spaced out, so a busy room costs one extra signature, not one per person.
- A host remains shown as listening while they use the rest of Ostrify with sharing on, instead of dropping out of the room's "Listening now" after the presence time-out.

- A music listening status now ends when the track does. The expiration is the track's remaining time plus a minute, so pausing, closing the tab, or walking away stops showing you as listening instead of leaving a "Listening Now" entry for half an hour. Live and embedded video keep a refreshed window, because they have no predictable end, and a track of unknown length still expires.
- Listening statuses are published to your own NIP-65 write relays as well as Ostrify's, so a client that reads your relays finds them. One relay refusing no longer counts as a failed update.
- Party room members can turn listening status sharing on from the room itself, next to the playback controls, instead of only in the friends activity panel. Sharing stays off until someone turns it on.
- Party room records carry a `service` link, so a NIP-53 client can offer a way into a room without knowing Ostrify's URLs. The record also carries `status: ended` when the host closes it, as before.

- Clicking a friend's listening status opens the track itself. A status now carries the track's reference and its playable audio URL, so the title opens the song instead of searching for it by name. This covers tracks resumed from listening history, which previously published no reference at all, along with catalog and live radio items.
- The opened track page shows its own artwork, album, and a linked artist, from a copy of the track carried in the status. It no longer depends on a catalog or relay answer to look complete, and a track page waits for the full catalog record when one is available.
- A track page opens the referenced post when it can be read, and falls back to playing the audio file when that post or catalog entry cannot be loaded, rather than showing "Audio item unavailable". Statuses now always include the playable audio URL, including for Wavlake tracks.
- Track links that name an audio file rather than a track now play it, instead of reporting that the audio is unavailable.
- Friends' listening statuses from Amethyst, which write "Title - Artist", are read in that order, so the title is searched rather than the artist. The search uses the title alone, so a track is found even when the status names several collaborators.

- Party room members suggest tracks from the queue menu. Any music track in Ostrify has a "Suggest to <room>" item for the room the member follows, so suggestions can come from anywhere in the app. The in-room "Suggest this track" button, which only offered the room's own playing track, has been removed. Hosts and members who are not following a room do not see the item.
- Suggestions are limited to one every 10 seconds and five every 30 minutes per room, so a room is not flooded. The menu shows the countdown, and a track already in the room's queue or already suggested is shown as disabled with the reason.
- A closed room is remembered on the device, so the suggestion item is disabled for it while following.

- Party rooms keep working on slow or unreliable connections. A relay that stalls or times out no longer empties the room list, the chat, or the suggestions, and anything that did arrive is kept. The chat shows what it received, and says when it could not load the rest.
- Track suggestions report a failed check with Try again, instead of looking as though nobody has suggested anything.
- A room page no longer reads the whole invitation inbox every 45 seconds. The scan is cached for a few minutes, which cuts relay and signer work while you listen. The Party Rooms page still finds a new invitation within seconds.
- Returning to Ostrify after the phone was asleep sends a listening update straight away, so the host resumes playback updates instead of waiting for the next scheduled one.
- Closing a room ends following for members, rather than leaving them waiting on a host who cannot publish.
- If a host's queue cannot be published, Ostrify retries a few times with a growing pause and then asks the host to send it by hand. Before, one failed publish left members on the old queue until the queue changed again.

- Members who follow a party room stay in step after leaving the room page, the same way a host's sharing keeps running. Playback and the room's queue keep arriving while they browse, and a banner shows which room they are following, with Open room and Stop following. Following still ends when they stop it, or after 8 hours.
- A member following from elsewhere keeps their listening status current, so the host keeps sending updates. A duplicate heartbeat settles the handover when the room page closes.

- The list of rooms hidden on this device is collapsed by default. Its heading shows how many there are, and it opens and closes from that heading, so it no longer takes space at the bottom of the Party Rooms page.
- The temporary device room data readout has been removed from the Party Rooms page.

- A party room's chat history loads for members who joined from an invite. Messages are read from the host's relays as well as the member's own, so history appears even when the member's relays do not hold it. The relay lookup and the message read each have their own time limit, so a slow lookup no longer starves the read.
- The chat no longer says "No messages yet" when the history could not be loaded. It shows that the load failed, with Try again. Messages already on screen stay visible if a refresh fails.

- The Party Rooms page no longer goes blank when a relay is slow. A read that ran past its time limit used to discard the whole result, so the page showed no rooms and no hidden-room list at all, even though the rooms were saved on the device. Each relay read now fails on its own, and the rooms kept on the device are always listed.
- Party rooms appear as soon as the page opens. The list is filled from this device first, instead of waiting for the inbox scan and relay reads, which on a phone can take many seconds.
- The hidden-room list is read from this device, so it shows even when relays are unreachable. A failed check is reported with Check again, rather than looking like an empty list.

- Rooms hidden by mistake come back. Ostrify used to hide a room whenever any of the host's deletions were returned for it, so a room could vanish from your list and from its own page. A room's own record now decides: if no current deletion request names it, it is shown again. The Party Rooms page also lists the rooms hidden on this device, each with Show again.
- Opening a room from a join link, the list, or a host's record now always records it on this device, so leaving and returning keeps the room in your list.
- When the friends check fails, the Party Rooms page no longer says you have no friends. It says the check failed, and offers Check again. The same applies to inviting more people to a room.

- A party room a member has joined stays in their list and keeps opening, even after they leave the room page and come back. The invite is remembered on the device, so returning no longer depends on finding the invite message again. Gift wraps can drop off relays, and the inbox scan only reads the newest messages.
- Party rooms are no longer hidden by mistake. A deletion request is checked before it hides a room: it must come from the host and name that room. If the host republishes a room after a deletion request, the room shows again.
- A party room that fails to open no longer stays broken for the session after one signer error. Messages that could not be decrypted are retried instead of being remembered as "not an invite".

- Party room hosts can invite more friends after a room is created. Friends who are not in the room yet are listed, and each invite arrives as a private message, like the first ones.
- Party room members can suggest the track playing in the room. The host sees suggestions with Add and Dismiss. Adding a track puts it at the end of the host's queue, and the queue reaches members as usual. Nothing changes for members until the host decides.
- Party room members can send quick emoji reactions to the current track. Reactions float above the bar for everyone with the room open, and only reactions to the track now playing are shown.
- The Party Rooms list shows each room's status: whether it is live or closed, how many people are listening now, and what the host is playing.

- Party rooms sign far fewer events, so signers that ask for approval on each signature prompt much less. Playback heartbeats are every 2 minutes instead of 10 seconds, and are sent only while someone is listening. Queue resends are every 10 minutes instead of every minute. Presence heartbeats are every 5 minutes, and a member who leaves the room is removed from the list straight away. Track changes, play, pause, and seeks are still sent at once.

- A host's party room keeps sharing playback and its queue while they use other parts of Ostrify. A banner across the app shows while sharing is on, with Stop sharing. Sharing ends when the host stops it, closes or deletes the room, or after 8 hours.
- Party rooms show who is listening now, as avatars, from members who have the room open.
- Party room status lines show the connection: members see how many relays are live and when the last update arrived; hosts see when they last sent an update and how many relays accepted it.

- Party room chat delivers messages as they are posted, instead of on an 8-second poll. A message you send appears at once and is confirmed when your relays accept it. The members' relays are looked up once every ten minutes, not on every refresh.

- Party room chat fits narrow screens. The message field shrinks to make room, so the emoji, image, and send buttons stay on screen while typing on a phone.

- A party room shows the track under its Play together button: cover art, title, artist, album, and length. It shows the track playing from the room, or the first track the room starts with.

- Party room queues reach members in seconds. The host sends the queue over a live channel whenever it changes, and again on entry and every minute, so members no longer wait for the room record to refresh. The newest version wins, so an old copy from a relay or an invite cannot replace a newer queue.

- Party room invites open faster. Each join link names its invite, so Ostrify decrypts that one message instead of scanning the inbox. This matters on phones whose signer takes a moment for every decryption. Older invite links still scan. A room opened from an invite also reads its current record and shows the newest queue, instead of the queue from when the invite was sent. Deleted rooms stay hidden.

- Party rooms can sync playback. When the host plays, pauses, seeks, or changes track, members who follow them move to the same track and position. The host controls playback, and each member can stop following at any time. Following starts on a member's Play press, and it replaces their queue with the room's. Only music tracks in the room's queue are synced. Hosts can turn sharing off, and sharing stops when the host leaves the room page.

- A party room's queue follows the host. When the host opens a room or changes their queue while on the room page, the queue is shared automatically about 3 seconds later, and an "Update room queue" button shares it at once. Members see the newest queue the next time they press Play, and the room page refreshes every 45 seconds.
- A member who is playing a track from the room sees "Update after this track" when the host's queue changes. It replaces only the upcoming tracks, so the song they are playing finishes first. Members who are not playing get the new list on Play.
- Smart Shuffle recommendations are not shared, so the room does not republish when Ostrify adds them.

## Updates — 2026-12-12

- A party room carries the host's queue (up to 30 tracks), so when members press Play together they all start the same list in the same order. Rooms and invites without a shared queue play their single track.
- A party room now plays the track the host had in the player. The room keeps the track's playable details (artwork, duration, artist link, source), and its artist link goes to the track's artist instead of the host's profile. Rooms created before this change keep only the basic track details.
- Party room chat shows each member's display name and profile picture instead of their key. Messages support an emoji picker, and images or GIFs that are either uploaded or added as an https link. Images are shown only when they are https links.
- Deleting a party room removes it from Ostrify immediately, without waiting for relays. The Party Rooms page reports whether reachable relays have dropped their copies and keeps checking automatically every 30 seconds, with a Check relays now button. Invited members also stop seeing a room whose host deleted it.
- Ostrify Party Rooms at /rooms and /rooms/:id. Start a room around the track that is playing and invite friends. Invites arrive as private messages carrying a join link, and only invited friends can read the room or its chat. Press play together starts the same track for each member; playback is not synced between listeners. The host can close, reopen, or delete a room.
- Home shows a "Your weekly picks" card with five picks that stay the same for the week (Monday to Sunday), a Play picks button, and a dismiss button. Dismissing hides it until the next week. The card builds its own picks from your likes, follows, and the music catalog, so it no longer waits for the Discover section to load.
- Daily Discovery picks that come from an artist you like now name the liked track, for example "Because you liked Early Tombs – Fail Again". Other reasons are unchanged.
- Logged-out visitors see a welcome hero at the top of Home with the tagline "Open-protocol audio. One player. Your Nostr identity.", a slowly moving genre artwork background (still under reduced motion), a Start listening button that plays trending tracks, and a Join with Nostr button that opens the sign-up dialog. Signed-in users do not see the hero.
- The Audiobooks and Podcasts pages use their illustrations as header banners.
- The same illustrations are used as the background on each genre page header and on the Browse all tiles in Search, which now also has Audiobooks and Podcasts artwork.
- Every genre shelf on Home has an illustrated banner above its title, including Rock, Electronic, Hip-Hop, Jazz & Blues, Classical, Folk & Acoustic, Pop, Ambient & Chill, Bitcoin & Nostr, and General. If a banner fails to load, the shelf falls back to its plain title.
- Track titles in the friends activity panel are now links. Selecting one opens the track's page for Nostr tracks, Wavlake tracks, and Tuniverse releases. A status with no track reference falls back to an Ostrify search for that song, so the title is always selectable.
- A friend listening to live radio opens the station page. Statuses that name a station, such as `BBC Radio 1 Dance: Artist — Track`, are recognized, and the station name is matched to a real station in the Radio Browser directory. When no station matches closely enough, the link opens radio search results instead of an unrelated station.
- A friend watching a TuneStr live stream opens in Ostrify's video player, instead of an audio-only track page. Odysee video statuses open the same way.
- Listening statuses that separate artist and title with a hyphen or en dash, as some other clients publish, now display the artist separately instead of treating the whole line as the title.
- Share buttons were added to TuneStr live streams and recordings, on the Music page's Streams tab and in the Saved Streams library. The shared link opens Ostrify and starts the video player for that stream.

- Relay settings offer separate read and write switches for each NIP-65 relay.
- Relay settings sections can be collapsed, with Expand all and Collapse all controls.
- Added a relay health panel showing which relays respond, along with outbox usage, where relays can be blocked and reset.
- Slow relays no longer delay library reads and public playlist pages. Results from relays that respond are shown, and the pages report which relays did not answer.
- Podcast Index responses are cached and upstream lookups are rate limited in the Worker, so the Home page sends fewer requests and stops retrying rate-limited lookups.
- Artist lookups run alongside the read-relay track query instead of after it.
- Podcast show and episode lookups, TuneStr stream revisions, and public playlist discovery also use the NIP-65 write relays of the people who published them, so content published outside your read relays can appear.
- Profile playlists are cards that open the same public playlist page as the Music page, with cover art and track counts that match the playlist page.
- A confirmed Lightning payment shows a sats float and confetti.
- Removed the duplicate pagination at the bottom of public playlists.
- The Dungeons & Dragons theme uses tabletop art as the content header on every page, not only on Home.

## Updates — 2026-12-11

- A profile's Followers list now counts the same follows as the notification bell. Someone who follows you through either their artists or people list appears in your Followers list, so a "followed you" notification no longer conflicts with the profile.
- The Followers list also checks each candidate follower on the write relays they publish to, not only on your read relays. This is capped and skips relays that have recently failed, so a follow published outside your read relays can still appear.
- "Try again" and "Retry" links on friends and profile pages now show a pointer cursor and hover and focus styles. The Followers "Try again" shows "Checking…" while it runs.
- "Show all" on a profile's Followed artists section now opens that profile's full list of followed artists, instead of your own Followed Artists library. The list respects the profile's privacy settings.
- The Shuffle button on a profile's published music now turns shuffle on, instead of switching it off when it was already on.
- A profile's Followed artists and Following lists now show the same "Some relays could not be checked" notice and Try again button as Followers. Both lists are read from your read relays, and the full followed-artists page shows the notice too.
- A profile's Followed artists and Following lists are also read from that person's own write relays, so lists published outside your read relays can appear. A profile no longer lists itself as a followed artist.
- "Ostrify friend" labels on a profile's following list now also check each person's follow list on their own write relays, so a follow-back published outside your read relays can be recognized.
- Playlists on a profile are now cards that open the same public playlist page as the Music page. Before, they expanded in place with a View button. Playlist cards on profiles show the playlist's cover art, with a placeholder when it has none. Track counts on profile playlist cards now match the playlist page, including tracks that are referenced by artist address.
- The Followers section shows six people at first, with a See all button to show the rest, like Following.
- Your own profile now has a Followers section, matching the one on other people's profiles, placed above Following.
- Follow notifications find new followers on your read relays, and then check each follower's follow lists on their own write relays too. A follow published outside your read relays can now produce a notification.

## Updates — 2026-12-06

- Events that arrive from several relays are signature-checked once instead of each time they arrive, which reduces the work the page does before it can update.
- Playlists and Liked Songs with many Wavlake tracks load faster, because the track lookups run several at a time instead of in sequential groups of five.
- The home page shows its music sections without waiting for the Podcast Index music catalog, which now fills in afterward.
- Profile lookups that happen together, such as the names on a page of tracks, now share one relay request instead of one each, so pages with many artists load with fewer requests.
- The player bar shows a "Not for me" thumbs-down beside Like when the current track was recommended by Smart Shuffle, matching the queue and listening room.
- Listening status no longer lingers after a page reload or closed tab. Ostrify remembers on this device that a status may be live and clears it the next time the account is open, unless something is playing.
- Friends listening status now also checks each friend's published write relays (from their relay list), so statuses published outside your read relays can still appear. This is capped at three relays per friend and thirty overall, and relays that repeatedly fail are skipped for ten minutes.
- Friends activity shows when each friend's status was last updated, and marks statuses older than two hours as possibly out of date.
- Added a tip button to Wavlake artist pages. It tries the artist's Wavlake Lightning address first, then the Lightning address on their Nostr profile, using the same name check as Wavlake tracks. Wavlake tracks in the player use the same rules: the artist's Wavlake wallet first, then the Nostr profile linked on the artist record, with no name check.
- Artist pages say when an artist has no published way to receive tips, instead of hiding the tip control silently.
- Wavlake tip matching now requires the artist's Nostr profile name to match the Wavlake artist name exactly, or to start with it followed by a non-letter.
- Added a tip button to artist and publisher profile pages. It appears only when the profile can receive Lightning or Nostr zap payments, and it uses whichever method the profile supports.
- Made zap and Lightning payments to artists and publishers more robust. Expired invoices and invoices for a different Bitcoin network are rejected before a wallet is asked to pay. Lightning services that block direct browser requests now work for the initial payment lookup too. Invalid Lightning addresses and non-JSON service errors show clear messages. A wallet payment that completes after the dialog was closed is still reported as sent. Temporary Lightning service failures (network errors, timeouts, rate limits, and server errors) are retried automatically, with a short status message in the zap dialog.
- Hid Nostr notes tagged `boost` or `boostagram` from Ostrify. These Lightning boost messages, often voice recordings, no longer appear as music tracks.

## Updates — 2026-12-05

- Added lyrics for tracks. Lyrics appear on the track page and in a collapsible panel in the listening room. Synced LRC lines highlight as the track plays and can be tapped to seek. Lyrics come from a Nostr `lyrics` tag (inline text or a link to an LRC, SRT, VTT, or JSON file) and from Podcast Index transcripts for Tuniverse feeds.
- The single-track upload form has an optional lyrics field for plain text or synced LRC lines.

## Updates — 2026-11-29

- Replaced unavailable Flockstr event links with an Ostrify event details page, including event descriptions, dates, locations, and links when available.

- Added a public Nostr music-event listing form with event details, artwork, participant tags, and music and custom hashtags.

- Added optional five-second fades for music in Settings. Tracks remain sequential and skips are immediate; device volume support may vary.
- Added optional browser-local music volume leveling, which estimates compatible tracks' loudness and reduces louder tracks. Analysis requires a separate download and may be unavailable for some sources or devices; non-music audio and video are unchanged.
- Reduced signer requests by remembering processed non-Ostrify inbox message IDs on this device, combining rapid listening changes, refreshing active listening statuses less often, and avoiding repeated 30-second retries after status publishing failures. Each published status still requires a signature, and statuses can remain visible until expiration if clearing fails.
- Listening activity sharing is off by default when no preference has been saved; existing saved choices remain unchanged. The friends activity panel now uses compact privacy and relay status controls with a refresh button.

## Version 2 — 2026-11-27

### Library and sync

- Added relay sync status panels, retry controls, and direct relay-settings links across library pages, including playlists, saved music, podcasts, recordings, and audiobook collections. Partial results warn that another device may have unseen changes.
- Added Local Radio discovery and a Favorite Radio library, with private NIP-44 sync across devices and partial-relay feedback. Added HLS playback and visualizer support for compatible radio streams.
- Combined Liked Songs and Saved Albums under Saved Music. Improved private audiobook sync and protected library reads and updates against stale or incomplete relay responses.
- Scoped browser playback sessions and queues to the active account.

### Playback and discovery

- Added Odysee music video discovery with pagination and embedded playback. TuneStr and Odysee videos open expanded by default; the video player supports adjustable sizes and docks when navigating.
- Coordinated video and audio playback and restored TuneStr video after refresh. Added a full-screen listening-room visualizer and track actions.
- Added artist and publisher Lightning payment options in the player, including compatible browser wallets and invoice payments when supported. The video player now offers zaps or Lightning payments for Nostr stream publishers with a usable payment method; Odysee videos do not currently have a verified Nostr payment recipient in Ostrify.
- Shared player-bar volume and mute settings with directly played videos. Third-party embedded players, including Odysee, retain their own independent volume controls.
- Added a green chasing ring around the player-bar button while audio is playing, with a static treatment for reduced-motion preferences.
- Added a responsive wreath and twinkling lights to Home and a Christmas-tree play icon during December; the decorations and icon switch off automatically afterward.
- Refreshed the app shell and audio cards, added featured audiobooks, and improved Home discovery stability and player controls.

### Privacy

- Listening activity sharing is now on by default for signed-in accounts without a saved preference. Existing off choices remain off. Sharing can be disabled in Settings; embedded video statuses indicate the video is open, not necessarily playing.

## Updates — 2026-11-21

- Home genre shelves with tracks now appear before empty shelves, allowing populated categories such as General to use open grid positions instead of leaving gaps between shelves.
- Refreshed the README feature list to describe current discovery, playback, library, sharing, privacy, relay, and analytics features and recent improvements.

## Ver. 1

Initial documented release of Ostrify as an open-protocol audio discovery and listening app.

### Features

- Browse Nostr music, genre shelves, Wavlake catalog tracks, and audio shared through the DROPS relay.
- Play music, podcasts, TuneStr streams and recordings, and audiobooks with a persistent player, queue, playback history, and listening controls.
- Discover podcasts from Nostr and Fountain references, and search the Podcast Index directory.
- Browse LibriVox and Project Gutenberg Open Audiobook Collection recordings.
- Search audio and opted-in Ostrify directory profiles; view music news and local listening analytics.
- Create and publish Nostr playlists and likes; save albums, podcasts, and audiobooks; follow artists and Ostrify accounts.
- Publish tracks and albums, manage uploaded music, and control whether tracks appear in Ostrify discovery.
- Find friends through the opt-in directory, send private NIP-17 invites, and optionally share listening status with NIP-38.
- Configure Ostrify-specific read and write relays, Blossom servers, profile visibility, and appearance preferences.

### Notes

- Public Nostr events and media URLs remain public. Ostrify visibility controls affect Ostrify discovery and do not delete relay copies or provide access control.
- Audiobook libraries can optionally sync privately using NIP-44 encrypted NIP-78 application data; playback state and listening analytics remain local to the browser.
- Content availability depends on configured relays, signer capabilities, external catalogs, and service credentials.
