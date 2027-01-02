<div align="center">
  <img src="public/ostrify-logo-512.webp" alt="Ostrify logo" width="112" />
  <h1>Ostrify</h1>
  <p><strong>Version 2</strong></p>
  <p><strong>Open-protocol audio. One player. Your Nostr identity.</strong></p>
  <p>Discover and listen to independent music, podcasts, live streams, and audiobooks—then build a library that belongs to you.</p>
  <p>
    <a href="https://ostrify.studio314.us/">Open Ostrify</a>
    ·
    <a href="CHANGELOG.md">Changelog</a>
    ·
    <a href="NIP.md">Nostr event formats</a>
  </p>
  <p>
    <a href="https://shakespeare.diy/clone?url=https%3A%2F%2Fgithub.com%2Flothendriel%2Fostrify.git">
      <img src="https://shakespeare.diy/badge.svg" alt="Edit with Shakespeare" />
    </a>
  </p>
</div>

---

Ostrify is an audio discovery and listening app built around [Nostr](https://nostr.com/), an open, decentralized protocol. It brings audio published to Nostr relays together with independent music catalogs and open audiobook collections in a responsive web player.

There is no Ostrify account server. Sign in with a Nostr-compatible signer to publish and sync supported parts of your library. Your Nostr identity is your account; available content depends on your relays, publishers, and external services.

## Features

### Discover music and audio

- **Home:** jump back into recent listening, browse a personalized mix and daily discoveries, and explore fresh Nostr tracks, music news, podcasts, and genre shelves. Distant sections and their queries load as you scroll toward them. Home discovery keeps useful cached results visible while refreshing, tolerates relays that fail or respond slowly, and requests Wavlake genre catalogs where they can fill sparse shelves.
- **Personalized genre shelves:** explore Rock, Electronic, Hip-Hop, Jazz & Blues, Classical, Folk & Acoustic, Pop, Ambient & Chill, and General. Bitcoin & Nostr remains available from the Home genre links and its full category page, but is not shown as a Home shelf. Shelves favor tracks not shown recently, avoid repeating a track across the current selection where possible, and can be refreshed. Shelves with tracks are placed before empty shelves; use **See all** for a category’s full catalog.
- **Music and video:** discover playable tracks from enabled read relays and the shared DROPS relay; browse Wavlake music, TuneStr live streams and recordings, and Odysee music videos; and explore artists, publishers, albums, releases, and public Ostrify playlists. Odysee videos play through an embedded player and can also be opened at their source. Catalog and relay results may be partial and depend on source availability.
- **Podcasts:** browse Nostr shows and episodes, Fountain-linked shows and RSS episodes, or Podcast Index directory results. Search Nostr and Fountain catalogs, open show pages, select episodes for the queue, and save shows or episodes to your library. Cached lookups and progressive results help surface available matches without waiting for every source.
- **Audiobooks:** search and browse volunteer-read LibriVox books and AI-narrated selections from the Project Gutenberg Open Audiobook Collection. Play available recordings in sequence, save favorites, and organize collections.
- **Local Files:** play music stored on your device without uploading it. Add audio files or a folder and Ostrify reads titles, artists, albums, duration, and embedded cover art on your device. Imported copies are kept in this browser’s IndexedDB storage and work with the queue, shuffle, repeat, and listening room. They stay on that browser and are not shared, synced, published, or sent to Blossom or relays. Clearing site data removes imported copies; original files are unchanged.
- **Local Radio:** search Radio Browser stations by name, country, or region, play compatible live streams, and save favorite stations. Stream availability varies by station and browser.
- **Search:** search Nostr audio, Wavlake tracks and artists, Podcast Index shows and episodes, LibriVox and Gutenberg audiobooks, live radio, and Ostrify profiles that opted into the public directory, ranked into one list in the top-bar search box and on the Search page. Signed-in users also search their own library (Liked Songs, playlists, saved albums, saved podcasts, audiobooks, followed artists, and listening history), and local files in that browser are included for everyone. Lyrics and transcripts of the best matches are searched too; opening a lyric hit jumps to that line. Queries support quoted phrases, `-exclusions`, and `artist:`, `album:`, `tag:`, and `source:` filters, and the results page can be filtered by type, format, source, length, and publish date, with the filters kept in the page address. Pressing `/` or Ctrl/Cmd+K focuses search. Recent searches are stored in the browser only, per account, and can be cleared. Pasting a Nostr profile, note, or event link opens it directly; a pasted secret key is cleared and never searched, stored, or sent. Sources that don't respond are listed and can be retried, and the results found so far stay visible while others load.
- **Music news and events:** read recent music updates, reviews, releases, and articles, and browse upcoming NIP-52 music calendar events found on your read relays. The Home shelf keeps its selection in the current browser tab across navigation and reloads, and checks for replacements when events have ended. Relays are checked independently, and previously discovered events can remain visible while refreshing or when a relay is unavailable. Cached events may have changed or been removed. Music tags and selected keywords help identify events; results are a bounded sample and may be incomplete. Event details open in Ostrify and are refreshed from available configured relays. Signed-in users can list public NIP-52 music events from the music news page, including optional flyer uploads, participant keys, links, and genre or location hashtags. Publication reports relay confirmation; discovery depends on available read relays.

### Listen and manage playback

- **Persistent player:** audio continues as you navigate. Use play/pause, previous/next, seek, volume, shuffle, autoplay, repeat, and queue controls. A green animation circles the player-bar button during playback. The listening room includes track actions and a full-screen visualizer for compatible audio.
- **Music volume leveling:** on by default and adjustable in Settings, this browser-local feature estimates a track’s loudness and turns compatible louder music down without changing your volume setting. Analysis downloads a separate copy (up to 25 MB) and can take time; inaccessible or unsupported files play unchanged. Radio, podcasts, audiobooks, and videos are not adjusted. Results are approximate, not standardized loudness measurements, and browser volume controls may not support adjustment on every device.
- **Music track fades:** optionally fade music in over five seconds and out over the last five seconds when another music track follows. Tracks play sequentially without overlapping; short tracks use shorter fades, skips remain immediate, and other formats are unaffected. Enable it in Settings; support depends on the device allowing app-controlled volume.
- **Queue and history:** manage upcoming tracks, revisit recent listening, and resume playback from this browser. Playback sessions and the queue are scoped to the active Nostr account.
- **Track actions and sharing:** like tracks, add supported audio to playlists, use queue actions while browsing, and share audio or pages to Nostr. Audio shares use compact links and can resolve back to a playable track.
- **Embeddable player:** copy an iframe snippet from a track, public playlist, or album page to put a compact Ostrify player on another website. Embedded players are self-contained, support playlists/albums with next/previous, and link back to Ostrify; only `/embed` pages are frameable by third-party sites. Artist profiles with music also offer card and compact pill badges that link to the artist’s Ostrify profile.
- **Video player:** play supported TuneStr live streams and recordings and Odysee music videos in an expanded or docked player, with adjustable sizes. Video playback coordinates with the audio player; save TuneStr recordings to your library.
- **Shared volume:** the player-bar volume and mute controls also apply to videos played directly by Ostrify, and native video volume controls update the shared setting. Odysee and other third-party embedded players use their own controls and cannot be muted from Ostrify’s player bar.
- **Support creators:** send Lightning payments or Nostr zaps to available artist or publisher recipients from the player, using a compatible browser wallet or a Lightning invoice. The video player offers a zap button for Nostr stream publishers with a usable Lightning payment method. Odysee videos do not currently provide a verified Nostr payment recipient in Ostrify. Availability depends on recipient and wallet support.
- **Daily Discovery:** get a locally personalized selection and give feedback with **More like this**, **Not for me**, and artist-blocking controls.
- **Analytics:** review private, browser-local listening time, sessions, format breakdowns, top tracks, and a seven-day overview. The Nostr network pulse shows a sampled view of playable audio events and publishers returned by enabled read relays; these are not global counts.

### Build a library and publish music

- **Liked Songs and playlists:** create, edit, organize, and reorder playlists; publish supported lists as Nostr events; and browse public Ostrify playlists. A playlist owner can invite other Nostr accounts to collaborate: invited people can add, remove, and reorder tracks together, and their changes apply automatically. Collaborative playlists are public; only the owner can invite or remove people, edit the playlist's details, or delete it.
- **Saved Music:** browse Liked Songs and saved albums together. Bookmark Wavlake and Nostr publisher albums in a Nostr-synced library, with per-album visibility controls for Ostrify profiles.
- **Follow artists and people:** keep artist follows separate from Ostrify follows, view followed artists, follow Ostrify accounts, and find people who opted into the directory.
- **Saved podcasts:** keep shows and episodes together in a Nostr-synced library; saved state is shown on podcast show and episode pages.
- **Audiobook library:** organize favorites and collections on this device and automatically sync them privately across browsers when signed in with a compatible Nostr signer.
- **Favorite radio stations:** save Radio Browser stations in your library and sync them privately across devices with a compatible Nostr signer.
- **Library sync status:** library pages show relay checks, incomplete results, and retry and relay-settings controls. Available data can still be shown when some relays do not respond; check again before making changes on another device. A successful read does not guarantee that relays retained every update.
- **Public music profile:** choose which supported library sections Ostrify displays on your profile.
- **Publish music:** upload a track or multi-track album through a configured Blossom server, or publish an HTTPS audio URL. Add artwork and genre metadata, reuse and reorder previously published tracks, and choose whether each track is shown in Ostrify.
- **My Uploads:** review and paginate through your published tracks, then change Ostrify visibility for individual tracks or albums. A visibility change is not a deletion or a way to make a public Nostr event private.
- **DROPS sharing:** public music uploads are also sent to the shared DROPS relay for Ostrify discovery. Publishing reports sharing outcomes and can help share eligible existing public tracks.
- **Artist Stats:** see how your published audio is doing, with the tracks found on your relays, Ostrify followers, reactions, and sats received through zap receipts. Tip totals separate sats that point at your tracks from zaps sent to your profile or notes, and a per-track table shows reactions, zaps, sats, and whether the Ostrify catalog relay currently returns each track. A window narrows reactions and zaps to the last 30 or 90 days. Counts cover audio published as Nostr events; Wavlake and Tuniverse releases that were never published to Nostr do not appear. There are no play counts: listening history stays in each listener's browser. Open it from the sidebar, a publisher's profile, or `/artist-dashboard/<npub>`.

### Friends, privacy, and settings

- **Friends on Ostrify:** follow accounts, browse the public profile sections they choose to display, and discover opt-in directory listings. Friend listening activity can be viewed from the Friends page or activity panel. The panel shows only people who follow each other on Ostrify, based on the follow lists available from your relays. It checks listening statuses when opened and every 5 seconds while open, or every 60 seconds while closed; browser background throttling and relay availability can delay updates. Friends are ordered by the latest listening change observed during the current session; initial order uses the latest available status timestamps and may reflect renewals.
- **Private invites:** send NIP-17 encrypted friend invites to a Nostr public key; the recipient chooses whether to follow you back. This browser remembers IDs of processed non-Ostrify inbox messages per account to avoid decrypting them again; private message contents are not stored in that cache.
- **Listening status:** share the current track or video as a public NIP-38 status. Sharing is off by default for accounts without a saved preference; existing choices are respected. Manage it in the friends activity panel per account on this device, or from the switch on a party room's page, and Ostrify reports whether it could publish a clearing update. Statuses go to Ostrify's relays and to your own NIP-65 write relays, so other clients can find them. A music status expires when the track ends, so pausing, closing the tab, or walking away stops showing you as listening within about a minute; long tracks and live video extend their window while they play. Changes are briefly delayed to combine rapid skips. For embedded video, the status reports that the video is open because playback and pauses cannot be reliably detected.
- **Relay controls:** manage Ostrify’s recommended read/write relays, your own NIP-65 list, and Blossom upload servers separately. The NIP-65 section edits the list other Nostr clients use to find you: add or remove relays, choose whether each is read from, published to, or both, import the list already published to Nostr, and publish this device’s list as a new kind 10002 event. Edits are kept on this device and marked unpublished until you publish them, so a background read from a relay cannot replace them, and publishing reports how many write relays accepted the list. Optionally include your NIP-65 read relays for broader discovery; the per-relay read and write switches only change how Ostrify uses that relay on this device.
- **Privacy and appearance:** opt into or withdraw from the public Ostrify directory, choose which library sections appear on your profile, and select light or dark appearance. In December, Home displays a responsive wreath and twinkling lights, and the player-bar play icon becomes a Christmas tree; these disappear automatically afterward.

## A look around

### Music, artists, and albums

Explore Nostr-published audio, browse independent catalog music, and move from tracks into artists, publishers, albums, and genres.

![Ostrify's Browse all page with category tiles and the persistent music player](public/screenshots/browse.png)

### Podcasts

Browse Nostr podcasts, Fountain.fm shows and episodes, or Podcast Index directory results.

![Ostrify podcast discovery with Nostr, Fountain.fm, and podcast directory tabs](public/screenshots/podcasts.png)

### Music news and listening insights

Catch up on music news shared across Nostr, and review private listening stats alongside a sampled view of relay activity.

| Music news | Listening insights |
| --- | --- |
| ![Music news shared across Nostr](public/screenshots/music-news.png) | ![Private listening insights and sampled Nostr network activity](public/screenshots/analytics.png) |

### Friends and discovery

Find people who opted into the Ostrify directory, follow friends, and explore more audio from Search.

| Friends on Ostrify | Search and browse |
| --- | --- |
| ![Friends on Ostrify](public/screenshots/friends.png) | ![Search browse categories](public/screenshots/search.png) |

### Settings and relays

Choose which relays Ostrify reads from and publishes to, and edit, import, or publish your own NIP-65 relay list. Manage Blossom servers, directory and profile visibility, and appearance preferences. Listening status sharing is controlled in the friends activity panel and on a party room's page.

![Ostrify relay settings on mobile](public/screenshots/settings-mobile.png)

## Your identity and data

Ostrify uses your selected Nostr signer for signing and encryption; the app does not access your private key directly.

- **Public on Nostr:** playlists and likes, followed artists and people, directory listings, and profile visibility preferences are published as relay events. Profile controls affect what Ostrify displays; they do not make published events private or erase relay copies.
- **Shared audio catalog:** while people browse, Ostrify may forward eligible playable public Nostr audio events unchanged to its shared relay at `wss://ostrifyrelay.studio314.us`. No new user-authored event or index record is made; original signatures and authorship are preserved. A relay may reject the event, and acceptance does not guarantee retention. This does not forward events to other write relays.
- **Music visibility is not privacy:** tracks marked **Hidden in Ostrify** are omitted from Ostrify discovery and are not forwarded to the Ostrify catalog relay or DROPS. The track event and its media URL remain public on configured write relays, and relays or other clients may retain older public copies.
- **Private audiobook sync:** favorites and collections are encrypted to your own public key with NIP-44 before publication as NIP-78 application data. Sync requires the same Nostr account on each device, a signer with NIP-44 support, and reachable write relays that retain the data. Existing browser-only saves are merged during initial sync. If your books were saved before sync, open Ostrify in the original browser and sign in to upload them first; check Saved Audiobooks for any sync errors.
- **Private radio favorites:** station favorites are encrypted to your own public key with NIP-44 and synced as NIP-78 data. The same Nostr account, a compatible signer, and reachable write relays that retain the data are required. Open the original browser and sign in first to import its existing favorites; check Favorite Radio for sync errors. Browser-only favorites are claimed by the first account that signs in on that browser.
- **Public listening status:** sharing is off by default for accounts with no saved preference and can be enabled in the friends activity panel or on a party room's page on each device. Existing saved choices are respected. Ostrify attempts to clear the current status when sharing is disabled, but a failed update or retained relay copies can leave an earlier status visible. Embedded video status indicates the video is open, not necessarily playing.
- **Device sync:** sync happens only when you press a button in Settings > Privacy. "Send this browser's state" publishes this browser's settings, queue, current track, and listening history once, as one event encrypted to your account. The snapshot is encrypted on the device with a random key, and your signer encrypts only that key. Large queues are compressed; if a queue is still too large, the send asks you to remove some tracks. "Continue on this browser" copies another browser's state into this one and reloads. Nothing is sent or signed in the background. Volume, loudness cache, and listening analytics stay on each browser.
- **Relay controls:** Ostrify’s own read and write relay choices apply only to this app; they do not change your NIP-65 list. The NIP-65 section edits that list directly. You add or remove relays and choose read and write for each, import the newest list your relays return, and publish this device’s list as a replaceable kind 10002 event. Edits made here stay on this device and are kept out of background relay reads until you publish them; loading the published list replaces them, and relays that fail to accept a publish are reported. Published lists are public, and relays or other clients may keep older copies after you change it.
- **Usage counts:** to show the moderators how many people use Ostrify and when, each open app (web, desktop, Android) reports now and then that this browser is active. The report carries a random ID made up by the browser (the server keeps only a hashed copy of it), the kind of app, the broad area of the app that is open, whether you are signed in, and whether something is playing; the server adds the time and the country of the connection. It never carries your name, Nostr keys, network address, the page, track, playlist or profile you have open, or your searches, and nothing is published to Nostr. Only totals are stored (for 90 days) and shown, on the moderator hub, to the two moderators, with days and hours counted in each moderator's own time zone (the moderator's device names that time zone when it asks for the totals; the name is used for that one answer and is not stored). Counts are of browsers, so one person on several devices counts more than once. This is on by default; turn it off under Settings > Privacy > Usage counts, which stops the reports from this browser and asks the server to delete its earlier ones.

Use relays you trust to retain application data. Features vary with relay availability, publisher event formats, signer capabilities, and external catalog services.

## Sources and availability

Ostrify combines Nostr events with the Wavlake catalog, the shared DROPS relay, Odysee, Radio Browser, Fountain, Podcast Index, LibriVox, Project Gutenberg, and Internet Archive. Each source has its own availability and terms. Podcast Index discovery requires API credentials and a reachable server-side proxy. Fountain and other services can be affected by upstream availability. Nostr discovery depends on the relays you enable and the event formats publishers use. Relay samples and search results are not guaranteed to be complete or global.

For event kinds, tags, and Ostrify-specific conventions, see **[NIP.md](NIP.md)**.

### Embedding players

The embed button on a track, public playlist, or album page copies an `<iframe>` snippet sized for that route. Artist profiles with music also offer a badge dialog:

- **Track:** `/embed/track?track=<track-id>` (resolves supported Nostr, Wavlake, podcast, radio, and audiobook track identifiers from relays or the corresponding catalog/directory; direct media URLs and packed fallback snapshots are not trusted for playback)
- **Public playlist:** `/embed/playlist/<npub>?d=<playlist-id>`
- **Album:** `/embed/album/<npub>?title=<album-title>` with an optional `albumId`
- **Artist card:** `/embed/artist/<npub>?style=card` (280×72 clickable badge linking to the artist’s Ostrify profile)
- **Artist compact pill:** `/embed/artist/<npub>?style=pill` (200×48 clickable badge linking to the artist’s Ostrify profile)

The embed pages render without the app shell, login, or global sync providers, apply the site-wide artist blocklist, and send `frame-ancestors *` only for `/embed/*`; every other app page remains protected from framing. When the app is opened on `localhost`, `127.0.0.1`, or `::1`, generated embed URLs use that local origin so the copied snippet and preview link can be tested against the local server.

## Local development

Run the web app with `npm run dev` (Vite serves it at `http://localhost:5173`). The app normally calls the deployed Worker for `/api/proxy`, and the deployed Worker only accepts configured HTTPS app origins, so a local `http://localhost:5173` origin is rejected unless the Worker's local-development flag is enabled.

To run the Worker locally with the proxy loopback escape hatch:

```sh
npm run build
npx wrangler dev --port 8787 --var PROXY_ALLOW_LOCAL_DEV:true
```

Then point the web app at that Worker in another terminal:

```sh
VITE_CORS_PROXY_URL=http://localhost:8787/api/proxy npm run dev
```

`PROXY_ALLOW_LOCAL_DEV="true"` is never set in `wrangler.jsonc` and must stay off for deployed Workers. When enabled, only `http://localhost`, `http://127.0.0.1`, and `http://[::1]` origins on any port are allowed; all other HTTP origins remain rejected.

## Links

- **Open the app:** [ostrify.studio314.us](https://ostrify.studio314.us/)
- **Changelog:** [CHANGELOG.md](CHANGELOG.md)
- **Nostr event formats:** [NIP.md](NIP.md)

---

<div align="center">
  <sub>Open protocols. Independent audio. Your library.</sub>
  <br />
  <sub><a href="https://shakespeare.diy">Vibed with Shakespeare</a></sub>
</div>
