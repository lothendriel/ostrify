# Ostrify

Ostrify is a Spotify-style player for audio media published on Nostr. It does
not define any new event kinds — it aggregates and reuses existing NIPs.

## Ostrify Chat

The signed-in chat panel uses the public NIP-72 community `34550:0155373ac79b7ffb0f586c3e68396f9e82d46f7afe7016d46ed9ca46ba3e1bed:0a9c42eb-50c8-4953-8de0-40c50019b574`. Messages are NIP-22 kind `1111` top-level comments with `A`, `a`, `K`, `k`, `P`, and `p` tags scoped to that community. The panel reads and publishes to `wss://nos.lol/`, `wss://relay.nostr.net/`, `wss://relay.primal.net/`, and `wss://relay.snort.social/`. Messages are public, not encrypted.

Replies are NIP-22 kind `1111` comments that keep the community root (`A`, `K`, `P`) and add the replied-to message's lowercase `e` tag (with the first chat relay as a hint, and the author's pubkey), `k` tag (the parent's kind, `1111`), and, unless replying to yourself, a `p` tag for the replied-to author. Replies are flat: a reply to a reply still uses the community as its root, with `e` pointing at the message you clicked. Replies are published to the four chat relays plus up to five of the replied-to author's NIP-65 read relays (excluding duplicates of chat relays) so they can be notified. If the author has no NIP-65 list, the reply goes only to the chat relays. Quotes show the first 140 characters of the parent, or "Original message unavailable" if it is not loaded. The panel displays unapproved submissions; it does not enforce community moderation, and other clients may show only moderator-approved posts. Relays can retain or reject messages, and results may be incomplete when relays do not respond. Chat starts when opened and stays active during navigation until the page closes or the account changes.

### Chat moderation

Two moderators (`0155373ac79b7ffb0f586c3e68396f9e82d46f7afe7016d46ed9ca46ba3e1bed` and `266872954d8054eef7af09b06bc0b950f73da500553e192aa700532a4d94119a`) can hide and restore chat messages. Each moderator publishes one replaceable NIP-78 event, kind `30078`, with `d` = `ostrify-chat-moderation-v1`. Each event has one `e` tag per decision: `["e", <message id>, "hide" | "show", <unix seconds>]`. Reasons for hidden messages are a NIP-44 encrypted JSON object (`{ "<message id>": "<reason>" }`) addressed to the other moderator, and are empty when no reasons are set. Ostrify ignores lists from any other pubkey. For each message, the newest decision across both moderators wins, and a tie resolves to hidden. Hidden messages are removed from the chat view for everyone. Only moderators can see them, through the "Show hidden messages" toggle, and can restore them. This is a client-side filter: the messages stay on the chat relays and other clients may still show them.

### Artist blocklist

Two accounts (`0155373ac79b7ffb0f586c3e68396f9e82d46f7afe7016d46ed9ca46ba3e1bed` and `266872954d8054eef7af09b06bc0b950f73da500553e192aa700532a4d94119a`) can block and unblock artists site-wide. Each publishes one replaceable NIP-78 event, kind `30078`, with `d` = `ostrify-artist-blocklist-v1`. Each event has one `p` tag per decision: `["p", <artist pubkey hex>, "block" | "unblock", <unix seconds>]`. For each artist the newest decision across both moderators wins, and a tie resolves to blocked. Ostrify ignores lists from any other pubkey.

A blocked artist's tracks are excluded for every visitor, including their own profile and the shared audio catalog forwarding. This is a client-side filter: the events stay public on relays and other clients may still show them. The blocked set is cached in the browser so blocks apply from the first render. The moderator page is at `/artist-blocklist`.

## Event kinds consumed

| Kind    | Source                                   | Used for                                        |
| ------- | ---------------------------------------- | ----------------------------------------------- |
| `0`     | NIP-01 metadata                          | Artist / creator display names and avatars      |
| `1`     | NIP-10 text notes                        | Tracks whose content/`imeta` carry audio files  |
| `54`    | NIP-F4 podcast episode                   | Podcast episodes                                 |
| `1063`  | NIP-94 file metadata                     | Music tracks (`m` = `audio/*` or audio URL)     |
| `10054` | NIP-51 favorite podcasts                 | Saved shows and Ostrify episode extensions       |
| `10154` | NIP-F4 podcast metadata                  | Podcast show info                                |
| `30003` | NIP-51 bookmark set                      | User playlists, Liked Songs, TuneStr Recordings, and Saved Albums |
| `30311` | NIP-53 Live Activities                   | TuneStr and other music live streams and recordings |
| `1053`  | TuneStr N94 stream variant               | TuneStr N94 recording metadata                 |
| `30440` | Wavlake NOM track                        | Artist-published music tracks (`stream_url`)    |
| `31337` | zapstr.live / lightning.fm audio track   | Artist-published music tracks (`media`/`url`)   |
| `32123` | Legacy Wavlake track                     | Music tracks (JSON metadata in `content`)       |
| `36787` | Common audio-track kind (multi-client)   | Music tracks (`url`, `title`, `artist`); Ostrify publishing uses addressable `d` IDs and optional album metadata |

### Audio detection

An event is treated as a playable **track** when it exposes an `https:` audio URL.
Because there is no single ratified NIP for music tracks yet, Ostrify supports the
several addressable "audio track" kinds that circulate in the Nostr music
ecosystem (Wavlake, zapstr.live, lightning.fm, Fountain, etc.) in addition to
NIP-94 files and plain notes.

The audio URL is resolved, in order, from:

- a direct tag: `url`, `stream_url`, `enclosure`, or `media` (zapstr), or
- a NIP-92 `imeta` attachment, or
- JSON metadata in `content` (legacy kinds like `32123`), or
- an audio URL embedded in note `content`.

A URL counts as audio when its MIME (`m`/`imeta m`) starts with `audio/` or it ends
in a known audio extension (`.mp3`, `.m4a`, `.aac`, `.wav`, `.ogg`, `.oga`, `.opus`,
`.flac`, `.weba`, `.webm`). **Kind `31337` is deliberately strict** here, because in
practice that kind is shared with many non-audio apps (game scores, fitness data,
etc.); events without a plausible audio URL are ignored.

Genre/category is collected from `t`, `c` (zapstr category), and `genre` tags.

Kind `1` notes tagged `boost` or `boostagram` (Lightning boosts, usually voice messages attached to podcast episodes) are never treated as tracks and are hidden from Ostrify.

### Ostrify music publishing convention (kind `36787`)

Ostrify publishes one addressable kind `36787` event per track with `d`, `title`, `url`, `artist`, and `alt=Music track` tags. The persistent `d` value identifies a track across revisions; it must be retained when editing that track. Album tracks additionally share `album` (display title), `album_id` (stable Ostrify grouping ID), and `image` (cover URL) tags, and carry a `track_number` tag for ordering. Album IDs are opaque values generated per release and are not separate Nostr events. Existing events without `album_id` continue to group by album title. Uploaded media may include Blossom/NIP-94 metadata tags. Ostrify uses the optional `ostrify_visibility=hidden` tag to omit a track from other users' Ostrify discovery, category results, search, and public artist-track views; absent or other values mean visible. This is only an Ostrify display convention, not access control: event metadata and the media URL remain public on the user's write relays. Ostrify-visible tracks are additionally mirrored to the shared DROPS relay (`wss://drops.basspistol.org/`); hidden tracks are not sent there. When a visible track is changed to hidden after previously being shared, Ostrify sends a newer hidden revision to DROPS so compatible clients can replace the public version; this is not a deletion guarantee and other relays or clients may retain prior copies.

Podcast episodes (kind `54`) use the NIP-F4 `audio` tag: `["audio", <url>, <mime?>]`.

### Ostrify audiobook publishing convention (kind `36787`)

An audiobook is a set of chapter events. Each chapter is one addressable kind `36787` event, the same kind as a music track, marked with two tags: `["t", "audiobook"]`, which relays index, and `["ostrify_type", "audiobook"]`. Ostrify queries `{ "kinds": [36787], "#t": ["audiobook"] }` and then keeps only events that also carry the `ostrify_type` tag, so music that happens to be tagged `audiobook` is not treated as a book. Events with both tags are excluded from every music surface.

Chapters are grouped into a book by publisher pubkey and `album_id`, and ordered by `track_number`. Book-level metadata is repeated on every chapter and read from the newest one.

| Tag | Required | Meaning |
| --- | --- | --- |
| `d` | yes | Stable chapter identifier |
| `title` | yes | Chapter title |
| `url` | yes | Audio file URL |
| `album` | yes | Book title |
| `album_id` | yes | Book identifier, 1–64 characters of `a-z`, `0-9`, `-`, shared by all chapters |
| `track_number` | yes | Chapter position, starting at 1 |
| `author`, `artist` | yes | Book author. `artist` repeats it for other kind `36787` clients |
| `ostrify_rights` | yes | `attested`: the publisher confirmed they have the rights to publish the book and the recording |
| `alt` | yes | NIP-31 description |
| `narrator`, `language`, `license`, `image`, `duration`, `m` | no | Narrator, language, license name, cover URL, length in seconds, MIME type |
| `ostrify_visibility` | no | `hidden` excludes the chapter from Ostrify discovery, as for music |

`content` holds the book description. Ostrify does not publish a chapter without the `ostrify_rights` tag, limits chapter files to 200 MB, and does not forward audiobook events to the DROPS relay. A book's address in Ostrify is `/audiobooks/nostr/<pubkey hex>_<album_id>`.

Publishers remove a book with a NIP-09 kind `5` event that lists each chapter as an `a` tag (`36787:<pubkey>:<d>`) plus `["k", "36787"]`.

### Audiobook reports and takedowns

**Rights and liability.** `ostrify_rights=attested` records that the publisher checked a box in the Ostrify publish form confirming they own or are licensed to distribute the recording and the underlying work. It is a self-declaration, not verification: anyone can write the tag from any client, Ostrify does not review uploads, and publishing copyrighted material without rights exposes the publisher to legal liability. Reports and moderator takedowns are the only enforcement; they do not remove copies already held by relays or media servers.

A signed-in user reports a book privately. The report is a NIP-17 kind `14` rumor wrapped twice (kind `13` seal inside kind `1059` gift wrap) and sent to each artist-blocklist moderator's kind-10050 DM relays. Inside the encrypted rumor: `["ostrify-audiobook-report-v1"]`, the NIP-32 label `["L", "ostrify"]` and `["l", "audiobook-report", "ostrify"]`, and `["book", "<pubkey hex>_<album_id>"]`. `content` is the reporter's explanation (max 1000 characters). Reports are private: the publisher is never named in a public event, and only the moderators can read them.

The two artist-blocklist moderators can take a book down. Each publishes one replaceable NIP-78 event, kind `30078`, with `d` = `ostrify-audiobook-takedowns-v1` and one tag per decision: `["book", "<pubkey hex>_<album_id>", "block" | "unblock", <unix seconds>]`. For each book the newest decision across both moderators wins, and a tie resolves to taken down. Ostrify ignores lists from any other pubkey.

A taken-down book is excluded for every visitor; its publisher still sees it, marked as removed, on their own management page. This is a client-side filter: the events stay on relays and the audio stays on the media server. The moderator page is at `/audiobook-moderation`.

### Lyrics on tracks (`lyrics` tag)

Music events may carry a `lyrics` tag. Its value is either:

- **Inline text**: plain lyrics, or **LRC** lines such as `[01:23.45] line text`. Lines with timestamps are highlighted as the track plays and can be used to seek. Optional `[offset:+500]` headers (milliseconds) are applied to the whole file. Metadata headers such as `[ar:Artist]` are ignored.
- **An `https:` URL** to a lyrics file in LRC, SRT, WebVTT, or Podcasting 2.0 JSON transcript format.

Ostrify reads this tag from kind `36787` and other audio-track events. The Ostrify upload form writes the tag as inline text. Lyrics are public with the rest of the event. Tracks from Podcast Index (Tuniverse) feeds use the episode's `transcriptUrl` when no `lyrics` tag is present.

When a track has no `lyrics` tag, Ostrify also reads plain-text lyrics from the event's `content`. The content is shown as lyrics only when it has at least two section labels on their own lines, such as `[Intro]`, `[Verse 1]`, `[Chorus]`, `[Bridge]`, or `[Outro]`. Content without section labels, such as descriptions or credits, is not shown as lyrics. Content lyrics are unsynced: they show as text with no line highlighting.

### Podcast publishing and manual RSS import

Ostrify publishes NIP-F4 kind `10154` show metadata and kind `54` episodes from the show account to its configured write relays. One replaceable show is associated with each pubkey. Existing unrelated show tags and content are preserved when updating. Ostrify discovery currently requires at least one playable episode to show a Nostr show; RSS and Nostr listings are not automatically merged.

For manually composed episodes, Ostrify adds an `ostrify-manual-podcast` tag with a random identifier to distinguish deliberately separate publications with otherwise identical metadata. Before sending, Ostrify stores the signed public event in account-scoped browser storage; a retry on that browser sends the same event ID. Unconfirmed events can be retried or explicitly dismissed. Browser storage, cooperating tabs, signer, and relay availability affect recovery; relay acceptance does not guarantee retention.

For manually imported episodes, Ostrify adds an `i` tag `ostrify:rss:sha256:<hex>`: SHA-256 of the UTF-8 JSON array `[normalized feed URL, episode GUID or enclosure URL]`. This Ostrify-specific identifier supports best-effort, author-filtered duplicate checks on configured read relays; changing the feed URL or GUID changes the identifier. A signed event is stored locally before delivery so a retry on the same device reuses its event ID, including after an unconfirmed send. Other clients or devices may not use this convention, relay reads can be incomplete, and simultaneous imports can create duplicates. Feed enclosures remain on their existing hosts; no RSS updates, hosting copies, background synchronization, or automatic directory listing is provided.

## Events published

### Podcast boostagrams

Podcast episodes and shows that have a Lightning recipient (a Nostr artist/publisher zap address or a Podcasting 2.0 feed value block `lnaddress`) offer a **Boost** action with a custom boostagram message. With a Nostr recipient whose LNURL-pay endpoint supports NIP-57, the message is the content of the signed kind `9734` zap request. Otherwise the message is sent as a LUD-12 `comment` only when the endpoint advertises a `commentAllowed` limit that fits it. If the provider supports neither, the payment is still offered without the message and the dialog says so. No keysend TLV is sent, and only the main non-fee `lnaddress` recipient is paid.

After a boostagram payment is confirmed, Ostrify publishes one public kind `1` note when the user is signed in and included a non-empty message. Its `content` opens with `⚡ Just boosted X sats ⚡ via Ostrify`, quotes the message, lists the boosted episode or show title and publisher when known, mentions the artist or podcast show by `nostr:npub…` when a Nostr identity is known, and ends with a link to the episode or show page. Tags follow the common Fountain-style boostagram conventions: `boostagram` and `value4value` `t` tags, `amount` in millisats (sats × 1000), `p` tags for the mentioned artist/show and the Lightning recipient when they have a Nostr identity, an `r` link tag, NIP-73 `k`/`i` tags for `podcast:item:guid:<episode GUID>` and `podcast:guid:<show GUID>` when known, and a `q` quote tag for a verified Nostr episode or show event. The note is published at most once per invoice and only after payment is confirmed; if publishing fails, the confirmed payment still succeeds and the failure is reported without hiding the payment result.

### Saved podcasts — NIP-51 favorite podcasts (kind `10054`)

The public favorite-podcasts list retains NIP-51 `p` and `url` show references. Ostrify adds `ostrify-show` and `ostrify-episode` tags for its own library. Episode tags use `["ostrify-episode", id, title, show, image, feedId, podcastIndexEpisodeId, source, audioUrl, showId, pubkey, duration, createdAt, mimeType, feedGuid, episodeGuid]`; optional fields may be empty. The original seven-field Podcast Index tags remain supported. Nostr event IDs, Fountain episode IDs, RSS-derived IDs, and Podcast Index IDs are stored as episode IDs. The sanitized HTTPS audio URL and metadata provide a playable fallback when an episode cannot be resolved from its original source; media URLs may expire or stop working. These tags are public, and other clients may not understand them. Saving does not download audio. Existing podcast entries in Liked Songs are not migrated or removed automatically.

### Playlists & Liked Songs — NIP-51 bookmark sets (kind `30003`)

Playlists are addressable bookmark sets authored by the logged-in user. Tracks are
referenced by their event id using `e` tags. Wavlake catalog tracks use a NIP-73 `i` URL tag, `https://wavlake.com/track/<uuid>`. TuneStr NIP-53 recordings use an `a` tag containing the `30311:<pubkey>:<d>` coordinate, while NIP-94 recording events use an `e` tag. Both types preserve insertion order; other clients may not understand these extensions.

```json
{
  "kind": 30003,
  "tags": [
    ["d", "nostr-tunes-liked"],
    ["title", "Liked Songs"],
    ["description", "Your favorite tracks on Nostr"],
    ["e", "<track-event-id>"],
    ["e", "<track-event-id>"]
  ],
  "content": ""
}
```

- The **Liked Songs** playlist is a reserved bookmark set with `d` tag
  `nostr-tunes-liked`. Liking/unliking a track adds/removes its `e` tag.
- **Likes are also public reactions.** Saving a track to any of these collections
  publishes a NIP-25 kind `7` reaction with `content: "+"`, tagged `["p", <author>]`,
  `["k", <kind>]`, and either `["e", <event id>]` or, for addressable events,
  `["a", <kind>:<pubkey>:<d>]`. Addressable items carry both tags when the id is known.
  Undoing the like publishes a NIP-09 kind `5` request naming the reaction event, so the
  artist's stats stop counting it. The reaction is published after the library write: if
  the signer or a relay refuses, the like still stands and no reaction is recorded. Items
  identified only by an external URL (Wavlake, Fountain, Podcast Index, plain audio links)
  are not Nostr events and get no reaction.
- **Backfilling earlier likes.** Likes saved before this existed produced no reaction. The Liked
  Songs page offers to publish them, one account at a time and always on the listener's click: a
  reaction must be signed by the person who liked the track, so no device can backfill another
  listener's likes. The offer is off by default and appears only after the listener enables
  "Offer to publish reactions for earlier likes" in Settings (`likeReactionBackfill` in AppConfig).
  Turning that off again hides the offer and stops the relay read behind it; reactions already
  published stay withdrawable from Liked Songs. A run publishes at most 10 reactions, waits 500 ms between them, stops on the
  first failure or when Stop is pressed, and stops at 100 reactions per local calendar day. Before a
  run, Ostrify reads the account's existing kind `7` events for those tracks and skips anything that
  already has one, so a run is safe to repeat. Tracks whose event cannot be read are remembered on the
  device and not retried. Published reaction ids are kept in local storage
  (`ostrify-liked-reactions-backfill-v1:<pubkey>`) so "Withdraw backfilled reactions" can publish a
  kind `5` request for them; that state is per browser and advisory, and clearing site data resets it.
- The private-by-display **TuneStr Recordings** collection uses the reserved `d` tag
  `ostrify-tunestr-recordings`. NIP-53 streams are referenced using their addressable
  `a` coordinate (`30311:<pubkey>:<d>`); NIP-94 recordings use their event id in an
  `e` tag. The collection is public NIP-51 data; it does not grant access control.
- The **Other Saved Streams** collection uses the reserved `d` tag `ostrify-other-streams`.
  Earlier versions of Ostrify called it **Other Streams** and stored that name in its `title`
  tag; a list stored under that name is shown with the current one, and the `d` tag never
  changes. It holds NIP-53 streams from hosts other than TuneStr, referenced the same way
  (`a` coordinate `30311:<pubkey>:<d>`). A stream belongs to TuneStr when its author
  is a TuneStr pubkey, its `client` tag names TuneStr, or it `p`-tags a TuneStr pubkey;
  otherwise it belongs here. Like TuneStr Recordings, it is public NIP-51 data and does
  not grant access control.
- Live stream discovery queries `kind 30311` events tagged `music` (any case) or `musik`
  (German, any case) in a `t` tag, from the user's read relays. A `category` tag with either
  value also marks a stream as music, since publishers may use one or the other.
  Discovery first reads from the user's read relays together with the TuneStr and zap.stream default relays.
  Relays are de-duplicated before querying, so a relay that appears in both is queried once.
  Live music streams found in that first pass may advertise additional endpoints in their `relays`
  tag; Ostrify queries up to eight new `wss://` relays from those hints in a second pass. Hints
  are not trusted for anything beyond reading stream events.
- Regular playlists use a random `d` tag (`playlist-xxxxxxxx`) and may carry
  optional `title`, `description`, and `image` tags. New and updated Ostrify
  music lists carry `t=ostrify-music-playlist`; older Ostrify identifiers remain
  recognized. Ostrify playlists are included in its public playlist discovery by
  default; `ostrify-visibility=private` opts a playlist out of that discovery.
  This tag is an Ostrify convention, not access control: kind `30003` events and
  their playlist contents remain public on Nostr. Other bookmark sets are only
  shown on public music profiles when a supported Wavlake reference or a
  resolvable audio event is found.
- Saved albums use a separate bookmark set with `d=ostrify-wavlake-albums-v1` and
  `title=Saved Albums`. Wavlake albums have an `i` tag referencing the catalog URL;
  `ostrify-album` stores their stable catalog ID, title, artist, image, and Ostrify
  visibility (`public` or `private`). Inferred Nostr albums use `ostrify-nostr-album`
  tags containing the publisher pubkey, album title, artist, image, and visibility.
  Their identity is the publisher pubkey plus normalized album title; they are groups
  inferred from track metadata, not canonical album events. Private is an Ostrify
  display/discovery preference, not access control: bookmark data remains public on
  Nostr. Album state syncs between devices through the user's authored replaceable
  bookmark set.
- Tuniverse releases use `ostrify-tuniverse-album` tags containing the Podcast Index
  feed ID, title, artist, image, and Ostrify visibility. The feed ID is the stable
  identity, so a saved release resolves back to its Tuniverse release page.
- Because these are addressable, replaceable events, all reads are filtered by the
  user's `authors` pubkey.

#### Collaborative playlists (public)

A playlist owner can invite other Nostr accounts to add, remove, and reorder tracks together.
Collaborative playlists are public: anyone can listen, and only the collaborators the owner
lists can change the playlist.

- **Collaborator list** — the owner's kind `30003` playlist event carries one
  `["ostrify-collaborator", <pubkey hex>]` tag and one matching `["p", <pubkey hex>]` tag per
  collaborator, so relays can index it. The owner is not listed, and a playlist can have up to
  20 collaborators. Removing someone removes both tags from the next revision. Only the owner's
  event defines the list; collaborators or operations from anyone else are ignored.
- **Invitations** — NIP-17 private messages (kind `14` rumor inside kind `1059` gift wraps) sent
  to the invitee's kind `10050` DM relays. The rumor carries
  `["ostrify-collab-playlist-invite-v1", <playlist d-tag>, <owner pubkey>, <title>]` and its
  body links to `/playlist/<d>?owner=<owner pubkey>`. The invitation holds no secret, because
  the playlist is public. The invitee's Ostrify keeps known invitations on the device and also
  finds playlists whose owner `p`-tagged the account.
- **Changes** — kind `3423` (regular), published by a collaborator with tags
  `["a", "30003:<owner>:<d>"]`, `["t", "ostrify-collab-playlist-v1"]`, `["p", <owner>]`, and
  `["alt", "Ostrify collaborative playlist change"]`. `content` is JSON
  `{"ops": [...]}` where each operation is:
  - `{"op": "add", "trackId": "<track ref>"}` — append the track when not already present;
  - `{"op": "remove", "trackId": "<track ref>"}` — drop the track;
  - `{"op": "reorder", "trackIds": ["<track ref>", ...]}` — replace the order, applied only
    when the list names exactly the tracks already present (otherwise ignored).
  A track ref is the playlist's own reference format: a 64-hex event id, an addressable
  `kind:pubkey:d` coordinate (`31337`, `36787`, `32123`, `30440`, `30311`), or a catalog id as
  `wavlake:<uuid>`, `fountain:<id>`, or `podcastindex:<id>`. Malformed operations are dropped.
- **Applying changes (auto-apply)** — every Ostrify reader shows the playlist as the owner's
  snapshot plus the operations of its current collaborators that are not listed in the
  snapshot's `["ostrify-collab-applied", <op event id>]` tags. Pending operations are applied in
  `(created_at, id)` order, so every client agrees. Operations by anyone not listed as a
  collaborator, or naming another playlist, are ignored, and signatures are verified. The
  owner's Ostrify folds pending operations into the next playlist revision (automatically while
  the app is open, and before any owner edit), recording their ids in `ostrify-collab-applied`
  tags, so other clients see the same tracks. Relays may be slow or drop events; a change shows
  once any configured relay returns it.
- **Removing a collaborator** — the owner republishes the playlist without their tags. Changes
  already folded into the snapshot stay; pending operations from someone no longer listed are
  no longer applied.
- **Owner-only fields** — title, description, cover, visibility, and deletion stay owner-only.
  The owner's NIP-09 kind `5` request for the playlist coordinate hides it.

### Followed Artists — NIP-51 follow set (kind `30000`)

Following a Nostr artist stores their pubkey as a `p` tag in the reserved follow set
with `d` tag `ostrify-artists`. Wavlake artists use an `i` URL tag of the form
`https://wavlake.com/artist/<uuid>`, an Ostrify extension. Tuniverse follows use an `i` URL tag of the form `https://podcastindex.org/podcast/<feedId>`, referencing the selected music feed as a feed-based artist profile. This is not a verified global artist identifier; the same artist may have multiple feed-based profiles, and name-matched discographies may include unrelated artists. These lists are public and other clients may interpret the URL as a release rather than an artist. The list is replaceable and read filtered by the user's `authors` pubkey.

```json
{
  "kind": 30000,
  "tags": [
    ["d", "ostrify-artists"],
    ["title", "Followed Artists"],
    ["p", "<artist-pubkey>"],
    ["p", "<artist-pubkey>"]
  ],
  "content": ""
}
```

### Followed people — NIP-51 follow set (kind `30000`)

Ostrify-only one-way follows use a public follow set with `d=ostrify-people`
and `p` tags identifying followed pubkeys. This list is independent of both
NIP-02 kind `3` follows and mutual Ostrify friend requests. Reads constrain
`authors` to the list owner; existing metadata and encrypted content are preserved.

### Private audiobook library — NIP-78 application data (kind `30078`)

The user's saved audiobook favorites and collections are synced in a replaceable
kind `30078` event with `d=ostrify-audiobook-library-v1` and an NIP-31 `alt` tag.
The JSON library state (catalog IDs, display metadata, favorites, and collections)
is NIP-44 encrypted to the author's own pubkey before publishing. Its contents are
not public; relays store ciphertext and the event author can decrypt it with a
NIP-44-capable signer. Events are queried only by the logged-in author's pubkey.
Browser-only saves are merged into the remote copy on first sync. Use only on
relays suitable for private application data; relay availability, retention, and
account signer support affect cross-device recovery.

### Private radio favorites — NIP-78 application data (kind `30078`)

Radio Browser station favorites sync as a kind `30078` event with
`d=ostrify-radio-favorites-v1` and `alt=Encrypted Ostrify radio favorites`.
The content is a JSON array of station records (ID, name, HTTPS stream and artwork
URLs, location, tags, and HLS flag), encrypted to the author's own pubkey with
NIP-44. Reads are constrained to the signed-in author. Browser-only favorites are
claimed by the first account on that browser and merged on initial sync. Subsequent
updates reconcile local additions and removals against the last synced baseline.
Sync requires at least one completed relay read and, for an update, a confirming
write to a relay that completed both checks. Unresponsive relays do not block
available relays, but may contain unseen changes from another device; Ostrify
reports partial sync rather than assuming the list is complete. Sync relies on
compatible signers and relay availability and cannot make simultaneous edits from
separate devices atomic. Ciphertext, author, event type, and identifier remain
visible to relays, which may retain older revisions.

### Ostrify directory — NIP-78 application data (kind `30078`)

An optional public listing uses `d=ostrify-directory-v1`, `t=ostrify-directory-v1`
for relay-level discovery, `status=active` or `status=inactive`, and an `alt` tag.
An inactive replacement is a withdrawal, not a guarantee of deletion: relays may
retain or serve older copies. A listing represents only its own event author and
must not be used to assert another person's participation. Names and avatars come
from the author's kind 0 profile. Results are limited to listings returned by the
reader's relays and may be incomplete. No directory event is published by default.

### Device sync

Device sync does not publish Nostr events. Pairing uses a QR code or link at `/pair#<token>`; the token
lives only in the URL fragment and carries a short-lived capability payload (`v: 1`, a random 32-byte
base64url pairing secret `s`, the owner account pubkey `p`, the showing browser's device ID `d`, an optional
display name `n`, and an expiry `e` ten minutes after creation). The token is never sent to Nostr or to the
signaling service. Both browsers derive the opaque room ID from the pairing secret
(`sha256("ostrify-device-signal-v1:" + s)`). Once a WebRTC DataChannel opens, each browser stores the
pairing secret and the peer's device ID locally for that account, so later reconnects need no signer prompt
and no approval dialog.

Signaling uses the project Worker route `/api/device-signal/ws?room=<room ID>` with one ephemeral Durable
Object per room. A room holds at most two browsers, accepts only WebSocket connections from an allowed app
origin, caps messages at 16 KiB, relays only SDP offers and answers, keeps no history, and expires after
120 seconds of inactivity. The Worker never sees account keys, pairing tokens, or snapshot contents. The
health endpoint is `/api/device-signal/health`.

Snapshots and live playback travel only over the browser-to-browser encrypted WebRTC DataChannel labeled
`ostrify-device-sync`, as chunked JSON messages. On a new pairing, the browser that displayed the QR code
or pairing link automatically sends its saved state once the channel opens; the joining browser saves a
local backup of its previous state, applies the copy paused, and reloads. A reconnect does not resend the
snapshot. The snapshot JSON has `v: 1`, `app`, `prefs`, `player`, `history`, and optional `relayAuth`; a
large snapshot is gzipped.

After pairing, shared app settings, relay authentication, player preferences (volume, loudness
normalization, track fades, Smart Shuffle, audiobook speed, visualiser) and listening history sync
continuously in both directions as revisioned state messages. Each field carries a logical revision and
the originating device ID; newer revisions win and ties break deterministically by device ID. Received
changes apply to the running app and player without a reload and are not echoed back. Listening history is
merged by track identity so entries from both browsers are kept. On every connection, browsers exchange
their current state and revisions to reconcile changes made while offline. Live sync applies `live`,
`live-ask`, and `claim` messages directly to the running player; live player state includes queue, track,
position, playing state, shuffle, repeat and the active device. Switching the active device sends the
controlling browser's latest live state to the new active browser before the claim, and the claim carries
its playing/paused state, so playback either resumes or stays stopped on the new device. No kind `30078`
device snapshot events are published or read by this flow; older copies on relays are ignored.
Connections use STUN only unless real-device testing shows TURN is needed.


### Ostrify friends — NIP-17 private messages

Ostrify friend requests use ordinary NIP-17 kind `14` plaintext messages inside
NIP-59 gift wraps. An encrypted rumor tag `["ostrify-friends-v1", action, token]`
marks a request, accept, decline, or remove action. A random 32-character hex token
links an acceptance to the matching request. Friendships are derived from verified
sender seals and reciprocal request/accept messages; they are independent of kind 3
follows. Messages are sent only to the recipient's NIP-17 DM relays, with a separate
copy to the sender's DM relays. DM relay availability and the latest 100 messages
limit recovery; the list is not a public NIP-51 list.

Listening status uses NIP-38 kind `30315` with `d=music` and an expiration. It is
public and disabled by default for accounts without a saved preference;
existing saved choices are respected. The preference is stored per account on this
device, and the switch is offered in the friends activity panel and, for members,
on the party room page. Statuses go to Ostrify's write relays and to the author's
own NIP-65 write relays, so a client that reads the author's relays finds them.

A music status expires when the track ends: `expiration` is the remaining track
time plus a 60-second buffer, with a floor of 60 seconds. A track of unknown
length uses a 35-minute window, and live or embedded video keeps a 35-minute
window that is refreshed while it plays, because neither has a reliable end.
Pausing, stopping, or turning sharing off publishes an empty `content` status
(the NIP-38 clear), and a status left by a closed tab expires on its own instead
of showing the person as listening for half an hour. Ostrify attempts a clearing
status on pause or disable, but relays or clients may retain older copies.
Embedded video status reports that the video is open because playback and pauses
cannot reliably be detected. Leaving a party room does not clear the status,
because the player keeps playing the same track.

### Playlist deletion — NIP-09 (kind `5`)

Deleting a playlist publishes a deletion request referencing the addressable
coordinate `30003:<pubkey>:<d>` and the latest event id.

### Shared relay capture limit — NIP-78 application data (kind `30078`)

Allowlisted setters publish the browser-session limit for relay catalog capture as a public, replaceable kind `30078` event. Every visitor reads it, and the newest event from an allowlisted setter applies to everyone.

| Field | Value |
| --- | --- |
| `kind` | `30078` |
| `d` tag | `ostrify-capture-limit-v1` |
| `alt` tag | `Ostrify shared relay capture limit` |
| `content` | `{"limit": <positive integer up to 1000000>}` or `{"limit": null}` for unlimited |

Ostrify trusts only events signed by its allowlisted setter pubkeys. Events from anyone else are ignored, and a malformed `content` is ignored. When no trusted event exists, the default of 5,000 applies. The last value read is cached in the browser's IndexedDB, so the limit is known before the relay answers. Attempt counts stay per browser session.

## Discovery notes

- **Shared audio catalog forwarding.** During normal browsing, Ostrify may forward eligible playable public audio Nostr events unchanged to `wss://ostrifyrelay.studio314.us`. The original signature, event data, and author are preserved: forwarding creates no signature, user-authored event, or separate index record, and goes only to this relay. Explicitly hidden Ostrify tracks and external-catalog-only items are excluded. Relay rejection or connection failure does not block browsing; acceptance does not guarantee retention. The controls and session status are shown only to allowlisted accounts; forwarding is automatic for other visitors as they browse.
- **Wavlake catalog.** Ostrify offers browser-based search and paginated browsing
  using Wavlake's public catalog API. Catalog tracks are not Nostr events and
  are saved in Nostr playlists using external URL references. The Nostr feed separately queries
  Wavlake's public profile, without assuming that it publishes the full catalog.
- **Podcasts.** Because genuine NIP-F4 (kind `54`) episodes are still rare, the
  Podcasts view also includes kind `1`/`1063` audio tagged with podcast-related
  hashtags (`podcast`, `episode`, `pc20`, etc.).
- **Artists.** An artist is simply a `pubkey`. The artist page queries all audio
  kinds filtered by that author and groups results into albums via the `album`/
  `release` tag, with the remainder shown as singles.

## Ostrify Party Rooms (private)

Ostrify Party Rooms let a host invite friends to press play on the same track together, with a chat sidebar. Rooms use NIP-53 kinds with encrypted payloads.

**Degraded reads.** Every party room read is allowed to fail without emptying a screen. Relay reads keep events that arrived before a timeout, and the room list, chat, suggestions, and room record fall back to this device's copies. A read that reached no relay is reported as a failure with a retry, never as empty content. The invitation inbox scan is cached for a few minutes on pages that refresh on a timer, so listening does not re-read the whole inbox every 45 seconds.

- **Room record** — NIP-53 kind `30311` (addressable), `d` is a random 24-hex identifier.
  - `t` tag `ostrify-listening-room-v1` marks it as an Ostrify room.
  - `status` is `live` or `ended`. The host republishes the record to close or reopen a room.
  - `service` is the public link that opens the room in Ostrify, `https://ostrify.studio314.us/rooms/<d>?host=<hostPubkey>`. NIP-53 clients can offer that link as the way in, without knowing this app's URL shape.
  - `p` tags name the host with role `Host` and the invited members with role `Participant`.
  - `content` is NIP-44 ciphertext of `{ title, track, queue, host, members }`, where `track` holds the playable fields of the host's track (`id`, `url`, `title`, `artist`, `artistId`, `artistPubkey`, `image`, `duration`, `source`, `pubkey`, `topics`, `createdAt`, and similar) and `queue` is the host's list of tracks (up to 30) in the same shape, encrypted with the room's random 32-byte key. The record is not readable without that key.
  - `queueVersion` counts the queue's publishes (starting at 1 when the room is created) and `queueUpdatedAt` is the Unix time of the current version. Both are inside the ciphertext. Rooms without them count as version 0.
  - Public tags carry only the address, status, service link, and participants; the title, track, and queue are inside the ciphertext.
- **Queue updates** — the host republishes the room record (same `d`, same tags, a new `created_at` strictly newer than the last publish) when the queue they have loaded differs from the queue in the record. Each publish increments `queueVersion`. Smart Shuffle recommendations are left out. The host publishes automatically about 3 seconds after a change, and "Update room queue" publishes at once.
  - Members poll the room record while the room is open. A device stores the version it last applied per room (local storage only). If the record's version is higher and the member is not playing from this room, the next Play starts the newer queue. If the member is playing a track from the room, Ostrify offers "Update after this track", which replaces only the upcoming tracks.
  - Invites carry the queue as it was when they were sent (`queueVersion` in the payload). Later versions are read only from the room record, so an invitee who cannot reach the record keeps the invite's queue.
  - Only the host publishes the record. Members never publish a queue, and a published version cannot be recalled.
- **Room key** — a random 32-byte key used directly as a NIP-44 conversation key. It is shared only through invites, and the host keeps a copy on the device that created the room.
- **WebRTC mesh and Worker live channel** — members connect directly with WebRTC DataChannels and also share an encrypted Worker WebSocket room `/api/party-signal/ws` backed by an ephemeral Durable Object per room. The room ID is derived from the host, room ID and room key (`sha256`), so the Worker never receives the room key; every signaling or live-state envelope is NIP-44 encrypted with the room key. Signaling targets one member pubkey; live envelopes (playback, live queue, presence, reactions and votes) are broadcast to the other members. A page records its own presence heartbeat locally, so it counts itself without needing its own envelope echoed back. If a member's unmarked beat is heard over Nostr, live-channel pages answer their asks over Nostr and mirror their own beats there until that member's presence window runs out, so members on either path still see each other. Mirrored beats carry `mirror: true` in both the encrypted Nostr payload and the live message. An unmarked Nostr beat is not taken as proof its sender is Nostr-only when its `at` matches that member's last live beat or the member was heard on the live channel moments earlier; it otherwise waits briefly, and a live copy of the same beat arriving during that wait cancels it. Live-channel members therefore never start mirroring each other. The Worker keeps no history, enforces same-origin WebSocket connections, caps messages and room members, and expires idle rooms. Ephemeral Nostr kinds (`27392` signaling, `27391` playback, `22207` queue, `27193` presence, `26777` reactions, `26778` votes) remain the fallback when the Worker room is unavailable, and the durable room record, invites, chat history and suggestions stay on Nostr.
- **Invites** — NIP-17 private messages (kind `14` rumor inside kind `1059` gift wraps) sent to each invitee's kind `10050` DM relays. The rumor carries a private tag `["ostrify-listening-room-invite-v1", roomId, roomKey, host, payload]` where `payload` is JSON `{ title, track, queue, queueVersion, members }`, so the invitee can open and play the room without finding its relay record. A body link points to `/rooms/<roomId>?host=<pubkey>&invite=<wrapPubkey>`, where `wrapPubkey` is the public key of the gift wrap carrying this invite. The invitee's app fetches that one wrap (`kinds: [1059]`, `authors: [wrapPubkey]`, `#p: [invitee]`) and decrypts it, instead of scanning the inbox. Links without `invite` fall back to scanning the newest wraps. Only the invitee can read the key. The room record is read with the invite's key, and the copy with the highest `queueVersion` is shown.
- **Chat** — NIP-53 kind `1311` with `["a", "30311:<host>:<roomId>", "", "root"]`. `content` is NIP-44 ciphertext of `{ text, image? }` keyed with the room key, where `image` is an optional https URL to an image or GIF (uploaded to Blossom or pasted as a link), so messages are unreadable to anyone without an invite. Chat is paused while a room is closed.
- **Playback sync** — kind `27391` (ephemeral, so relays forward it to live subscribers and do not store it). It is signed by the host and tagged `["a", "30311:<host>:<roomId>"]`, `["t", "ostrify-listening-room-v1"]`, and `["alt", "Ostrify Party Room playback state"]`. `content` is NIP-44 ciphertext of `{ active, trackKey, position, playing, sentAt }` keyed with the room key. `trackKey` is `<track id>|<track url>` for the host's current music track, `position` is seconds into it at `sentAt` (Unix milliseconds on the host's clock). `active: false` means the host has stopped sharing.
  - The host publishes when the track or play state changes, when its position moves more than 2 seconds from what members predict (a seek), and every 2 minutes as a heartbeat, but only while someone is listening (a member is listening once their presence heartbeat arrives). A listener joining triggers a send at once. A host behind a remote signer (a NIP-46 bunker) instead beats every 5 minutes, merges a burst of changes into one update over 5 seconds, skips a change that repeats the last one sent, and sends nothing while its tab is hidden (one catch-up on return, if the last update is older than 5 minutes). Its updates then carry `stale`, the silence in milliseconds that members accept before treating the host as stale (11 minutes here). `stale` is optional; members without it use 6 minutes, and any value is capped at 15 minutes. Sharing continues while the host uses other parts of Ostrify. It stops when the host stops it, closes or deletes the room, or after 8 hours. The host's session is kept on their device only.
  - Members subscribe to the host's write relays while they follow a room, which now includes the rest of Ostrify after they leave the room page, and reconnect if a subscription drops. Members ignore updates whose `sentAt` is not newer than the last one applied, and treat an update as stale after 6 minutes.
  - Following is kept per account and room on the member's device, alongside a session recording the room, host, and start time. The app shell runs one subscription for the followed room, and stands down while that room's page is open, which runs the same subscription. A session ends when the member stops following, the room is no longer on the device, or after 8 hours.
  - A member who follows outside the room page keeps sending presence, because the host only publishes playback and queue updates while someone is listening. When the room page hands over to the app shell, the leaving note from the page and the shell's first heartbeat can cross, so a second heartbeat is sent a few seconds later to settle who is listening.
  - Members do not compare clocks. A member predicts the host's position as `position + (now − receivedAt)`, measured on the member's own clock from when the update arrived, and corrects their player when they are more than 1.5 seconds apart. Corrections are spaced at least 2.5 seconds apart.
  - Only music tracks are synced, and only tracks in the room's queue. A track outside the queue leaves the member's player alone.
  - Only the host controls playback. A member follows by pressing Play, and can stop following at any time. Following replaces the member's queue with the room's.
- **Live queue** — kind `22207` (ephemeral), signed by the host with the same `a`, `t`, and `alt` tags as playback. `content` is NIP-44 ciphertext of `{ version, queue, updatedAt }` keyed with the room key, where `version` and `queue` match the room record's `queueVersion` and `queue`. The host sends it whenever the queue is published, when sharing starts, when a listener appears, and every 10 minutes while someone is listening, so members get a change in seconds without waiting for the record. Members apply it only when its `version` is higher than the one they hold, and the room shows the highest version from the live channel, the record, or the invite. The record remains the durable copy for late joiners and for when the live channel is unavailable.
- **Presence** — kind `27193` (ephemeral) on Nostr, and encrypted `presence` live messages on the Worker room and WebRTC mesh. Each member with the room open or following it has a presence heartbeat tagged with the room `a` tag and `alt` "Ostrify Party Room presence", whose payload is NIP-44 ciphertext of `{ at, ttl }` (plus `request: true`, `leaving: true`, `reply: true`, or `mirror: true` when needed) keyed with the room key, so only members can read it. While the Worker live room is connected, heartbeats travel there instead of being signed on Nostr, and the page counts its own beat locally. A member heard over Nostr is answered over Nostr, and other members mirror their heartbeats there while that member's window lasts, so mixed live-channel and Nostr-only members stay visible to each other. A mirrored beat is marked `mirror: true` in both its Nostr payload and live message; only an unmarked, non-reply Nostr beat from a member not just heard on the live channel and not reusing the `at` of their last live beat counts as evidence of a Nostr-only member after a brief pause that a live copy arriving just after it can cancel, so live-channel members do not mirror each other. Relays store nothing, so a page learns who is here from heartbeats sent while it is listening. To avoid a freshly opened room looking empty, a page that starts listening sends `{ at, ttl, request: true }` once its subscription is open; every other member answers with a normal heartbeat, at most once every 5 seconds per transport however many asks arrive on that path. A page asks at most once every 30 seconds. Heartbeats are then sent every 45 seconds, when the app returns to the foreground, and as a `{ at, ttl, leaving: true }` note when the page closes. A page that stops announcing because another part of the app took over does not send a leaving note. A page behind a remote signer sends its first beat, its ask, and its answers as one merged beat where they fall together, beats every 5 minutes instead of 45 seconds, sends no beats while hidden except one catch-up on return, and asks at most once every 2 minutes. Nostr heartbeats go to Ostrify's own write relays, which every Ostrify account reads.
  - **The window travels with the beat.** `ttl` is how long, in milliseconds, a sender promises its heartbeat stays good: 2 minutes from a signer that signs without asking, and 11 minutes from a remote signer that may ask its owner to approve each signature, which beats every 5 minutes instead of every 45 seconds. Readers accept a claimed `ttl` between 45 seconds and 15 minutes and fall back to 2 minutes when none is given, so a member is counted until the window their own last heartbeat claimed runs out. The count therefore follows people as they arrive and leave instead of waiting on one long time-out, and a remote signer is never prompted once a minute.
  - A leaving heartbeat removes the member at once, and its `at` is remembered for the length of the claim so a slower relay cannot put the member back by delivering an older beat. A beat signed after that goodbye is a return and counts again. Only pubkeys listed in the room record's members are counted.
- **Inviting more people** — the host can add friends to an open room. The host republishes the room record with the longer `members` list and the same `queueVersion`, then sends each new person a NIP-17 invite exactly as at creation. Only the host can invite. A member who is already in the room can be sent the invite again from the room page, which republishes nothing and only resends the invite, so an invitation that did not arrive can be retried without changing the record.
  - **Delivery and retries.** Each invite is sent to every relay in the invitee's newest kind `10050` list (at most five, `wss` only), with a short timeout per relay and a longer wait when a relay asks the account to authenticate (NIP-42) for the invite. Nothing falls back to the sender's relays: NIP-17 delivers only to the recipient's DM relays, so a recipient with no kind `10050` list or whose relays refuse or stay silent cannot receive the invite. Failures are reported per person, with the relay and the reason it gave. Invitations that did not reach a member are remembered on the host's device only, in local storage under `ostrify-party-room-undelivered-v1:<hostPubkey>` (room id, member pubkey, reason, time; capped at 100 rooms and 50 members each), cleared when a later send succeeds or the room is deleted, and shown on the Party Rooms list and the room page with a button to send each one again.
- **Track suggestions** — kind `8189` (regular), published by a member to Ostrify's write relays, tagged `["a", "30311:<host>:<roomId>"]`, `["t", "ostrify-listening-room-v1"]`, and `["alt", "Ostrify Party Room track suggestion"]`. `content` is NIP-44 ciphertext of `{ track, note? }` keyed with the room key, where `track` holds the playable fields of the suggested track and `note` is an optional text of up to 200 characters. Only members can read it, and the host ignores suggestions from anyone else. The host adds an accepted track to their own queue, and the queue reaches members through the normal queue sync. Decisions (accepted or dismissed) are kept on the host's device only, so a suggestion is not republished when it is decided.
  - **Sending from the queue menu.** A member who follows a room sends a suggestion from the shared track queue menu (the list icon on any music track in Ostrify), as `Suggest to <room title>`. Only the room the member follows is a target. The item is hidden for hosts, for members not following a room, and for podcasts, audiobooks, and tracks without a link. It is disabled, with the reason shown, when the room is closed, the track is already in the room's queue (compared by `<track id>|<url>`), or this member already suggested it. After sending it reads "Sent — waiting for the host", then "Suggested".
  - **Rate limits.** Per member and room, at most one suggestion every 10 seconds, and at most 5 inside any 30 minutes. The limits are counted on the member's device from suggestions the relays accepted, in local storage under `ostrify-party-room-suggestion-rate-v1:<pubkey>:<roomId>`. A failed send is not counted. The host's decisions are not published, so a "5 pending" cap cannot be enforced; the time-based cap is the honest substitute.
  - **Closed state.** The joined-room copy on the device stores whether the room was closed when it was last refreshed, so the menu can disable itself for a closed room.
- **Reactions** — kind `26777` (ephemeral), published by a member with the room open, tagged with the room `a` tag and `alt` "Ostrify Party Room reaction". `content` is NIP-44 ciphertext of `{ emoji, trackKey, at }` keyed with the room key. `emoji` is one of a fixed set of six, `trackKey` is the track the reaction is for, and `at` is Unix seconds. Members show a reaction only when it names the track playing now and is less than 15 seconds old. Reactions go to Ostrify's own write relays and are not stored.
- **Joined rooms on this device** — when an invite is read, the room's id, host, key, title, track, queue, and members are kept in local storage for that account. Returning to a room uses this copy, so a member can reopen a room they already joined even when the invite message can no longer be read: a scan only looks at the newest 60 gift wraps (and NIP-17 wraps are backdated up to two days, so an invite can fall outside it), relays may drop wraps, and a signer may be unavailable. A copy that cannot be verified as live is still opened, and the host's record refreshes it whenever the record is reachable. Nothing is published; the copy is local to the browser and the account.
- **Deletion checks** — a kind `5` request hides a room only when it verifies, is signed by the host, and carries the room's exact `a` address. Relays can return events that do not match a filter, so the filter alone is not trusted. Following NIP-09, a request covers only the records that existed when it was published, so a room record the host republishes afterwards is live again and its local mark is removed. A mark is also removed whenever the room's own record is read from a relay and no request names the room, so a mark left by an earlier build does not hide a live room. The Party Rooms page lists the rooms hidden on the device, and each can be shown again.
- **Delete** — the host publishes a NIP-09 kind `5` request referencing the room with an `a` tag and their own kind `1311` messages with `e` tags. The host's copy disappears from Ostrify immediately, independently of relay compliance, and invitees hide a room whose host has published a matching deletion request. Relays may ignore the request, other members' messages are not the host's to remove, and delivered invites cannot be recalled.

## Holiday theme purchases (private)

Holiday theme purchases are stored as an addressable NIP-78 application-data event owned by the buyer:

| Field | Value |
| --- | --- |
| `kind` | `30078` |
| `d` tag | `ostrify-holiday-themes-v1` |
| `alt` tag | `Encrypted Ostrify holiday theme purchases` |
| `content` | NIP-44 ciphertext, encrypted to the buyer's own pubkey, of `{"owned": ["halloween", ...], "updatedAt": <unix seconds>}` |

The record is readable only by the buyer's signer. Relays store only the ciphertext. Purchases are paid over Lightning to the Ostrify recipient address, and a theme is recorded only after the payment provider's verification endpoint reports the invoice as settled. Payments are not zaps and are not published to Nostr.

## Anonymous usage counts (off-Nostr)

Usage counts publish nothing to Nostr and define no event kind. Each open app (web, desktop, Android) sends an anonymous check-in to the Worker route `POST /api/usage/check-in` with a JSON body of at most 512 bytes and exactly these fields: `v` (`1`), `visitor` (16 random bytes in hex, made up by the browser and unrelated to any account), `platform` (`web`, `desktop` or `android`), `section` (one of `home`, `search`, `library`, `rooms`, `music`, `podcasts`, `audiobooks`, `item`, `profiles`, `settings`, `other`, chosen from the first path segment only), `signedIn` and `playing` (booleans). A body with any other field is refused. The Worker accepts the route only from the site's own origin, stores `sha256("ostrify-usage-visitor:" + visitor)` in place of the ID, and adds the time and the country of the connection (`request.cf.country`, a two-letter code), the only value it reads from Cloudflare's request data; it reads no network address. A check-in carries no name, Nostr key, track, page, playlist or query.

Totals live in the Cloudflare D1 database `ostrify-usage` (binding `USAGE_DB`), in two tables keyed by whole hour (hours since 1970-01-01T00:00Z) that the Worker creates on first use: `usage_hours` (one row per browser and hour: the time of the latest check-in in that hour, whether the browser said it was signed in or playing at any check-in in that hour, and what its latest check-in in that hour said) and `usage_hour_facets` (one row per browser, hour and value, for `platform`, `section` and `country`). Rows are kept by the hour because dates are counted in the time zone of the moderator who reads the totals: a date in a zone is the run of whole hours that begin within it, so where midnight does not fall on the hour, as in India or Nepal, a date begins at the next whole hour, up to 45 minutes after midnight. Rows older than 90 days are deleted by a daily Cron Trigger (`41 3 * * *`) and by the next moderator read. A browser counts once per period however often it checks in, and counts in each group it was seen in. The rows written under the first layout, which was keyed by UTC date, are moved once into the tables keyed by hour, each browser's facts at the hour of its latest check-in of that date, and the old tables are then dropped.

`GET /api/usage/summary` returns the totals for both ranges (30 and 90 days) and answers only a NIP-98 request: an event of kind `27235` whose `u` tag equals the full request URL and whose `method` tag is `GET`, with a valid signature, an age of at most 12 hours, a creation time at most 10 minutes ahead of the server's clock, and a signer listed in `USAGE_MODERATOR_PUBKEYS` (`src/lib/usageProtocol.ts`; the same two accounts as the other moderator lists). The request names the time zone of the moderator's device in the header `X-Ostrify-Time-Zone` (an IANA name such as `America/New_York`). The Worker counts every date and hour of the answer in that zone and names it in the answer (`timeZone`, with `v` equal to `2`), and counts in UTC when the header is missing or names a zone its calendar does not know. The header is used for that answer alone, is not stored and is not part of the signed address, so one signed request serves every time zone. The response carries no CORS header and is not cached. `POST /api/usage/forget` with `{ v: 1, visitor }` deletes every row of that browser; the app sends it when the browser turns usage counts off in Settings > Privacy. The app reports only from `https` origins, so local development pages never check in, and the reporting component is mounted outside the embed routes, so embedded players on other sites never check in either.
