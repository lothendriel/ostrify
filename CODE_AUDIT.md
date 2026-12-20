# Ostrify Code Audit

**Last updated:** 2026-12-16 after device sync size and signer-limit changes, verified on live devices (see "Session review: 2026-12-16"). Earlier: 2026-12-09 after a read-only full-site audit of the Worker, CSP and headers, URL sinks, CI, and maintainability (see "Session review: 2026-12-09"). Earlier: 2026-12-04 after the canonical-domain fix and a read-only review of first-load performance, NIP-19 routes, and friend-invite sync (see "Session review: 2026-12-04"). Earlier updates (2026-11-25 and before) record library, event-selection, playback, and URL-safety changes; the original re-audit reviewed commit `305d88a`.

**Scope:** A targeted review of previous audit findings and representative security, Nostr, playback, persistence, accessibility, and catalog code. This is not a complete security assessment or a comprehensive signer, cross-device, accessibility, or performance test. Statuses describe the reviewed implementation and its known limitations; completion of a relay query does not prove that a relay has all events.

**Status key:** **Done** = the specific earlier recommendation is present in the reviewed code; **Partial** = some improvements are present but meaningful follow-up remains; **Open** = the issue or recommendation remains; **Review** = an opportunity requiring measurement or broader verification rather than a confirmed defect.

## Remaining work, in priority order

0. **Full-site audit (2026-12-09), highest priority first:** lock down the open `/api/proxy` relay (S1), add rate limits to Worker API routes (S2), add anti-framing and other security headers (S5), add Worker tests (R1), and consolidate CI and the Worker URL configuration (R2, R3). See "Session review: 2026-12-09" for the full list, including items S3, S4, S6, R4, R5, and C1 to C4 and M1 to M5.
1. **Verify video provider compatibility and finish external-data review.** The arbitrary iframe issue is addressed; verify Cloudflare, ZapClub, and N94 playback on real devices, and continue reviewing catalog metadata and URL handling. See §§1 and 9.
2. **Finish playback verification.** The identified queue, restoration, end-of-queue, rapid-update, and rejected-playback paths were improved and exercised with simulated audio. Add automated regression coverage and verify real audio, autoplay, and browser/device differences. See §11.
3. **Complete NIP-19 destinations.** Replace note, event, and addressable-event placeholders with useful views or clear unsupported states. See §13.
4. **Review private invites.** Assess replay and ordering assumptions and measure inbox decryption and signer prompts. Preserve the correct distinction between wrapper and seal authors. See §§2–3.
5. **Improve accessibility.** Check live loading announcements, keyboard navigation, focus indicators, and dark-theme contrast. See §12.
6. **Improve notification and relay transparency.** Explain notification limitations and measure polling and TuneStr relay request costs before optimizing. See §§7–8.
7. **Review sharing metadata.** Confirm the intended canonical domain and verify social sharing previews. See the sharing-metadata observation below.
8. **Clean up cache-key and maintainability issues.** Review Home-session cache behavior, shared key helpers, and compressed JSX. The duplicate podcast guard is already fixed. See §§10 and 14.

**Replaceable-event follow-up:** The three identified settings, TuneStr, and follower paths have been addressed, subject to relay and verification limitations in §5.

**Completed library-read improvement:** Per-relay response coverage, cached-revision reconciliation, and partial-result notices are implemented. The remaining limitations and verification needs are documented in the library-completeness section below.

**Follow-up on library writes:** The requested safeguards have been implemented, but authenticated, cross-tab, and multi-device validation is still needed, and conflicts cannot be eliminated completely. Review private audiobook sync separately. See §6.

## Previous findings: status at a glance

| Previous finding | Status | Summary |
| --- | --- | --- |
| Listening status clearing feedback | **Done** | Settings distinguishes local opt-out, pending, success, and failure, and warns about retained copies. |
| NIP-17 validation | **Partial** | Wrap, seal, rumor, author, timestamp structure, and relevant tags are checked; further protocol and replay review is worthwhile. The old recommendation to match seal and wrapper authors was incorrect. |
| NIP-17 sync cost | **Partial** | Processed wrap IDs are cached during the query-cache lifetime, but initial decryptions and retries can still be expensive. |
| External catalog validation | **Partial** | The specifically cited audiobook covers and metadata now have meaningful checks; other catalog paths still need a systematic review. |
| Notification baseline and polling | **Partial** | The UI mentions device-local storage and known followers are retained across refreshes. Initial omissions and polling costs still merit review. |
| Cache-key mismatches | **Partial** | Normal playlist, artist, and podcast update paths account for relay-scoped keys; Home-session keys and consistency still need review. |
| Library-read relay completeness | **Done** | Per-relay EOSE coverage is reported, incomplete results are surfaced, and the reviewed library reads retain the newest known revisions. Relay data can still be missing or stale. |
| URL validation and iframe origins | **Partial** | Arbitrary HTTPS iframe embedding is blocked, CSP is narrower, and shared media and URL boundaries have additional validation. Provider compatibility and broader catalog review remain. |
| Replaceable-event selection | **Done** | The specifically identified settings, TuneStr, follower, profile and library paths now reconcile revisions using the NIP-01 tie-break. Relay completeness and controlled-conflict validation remain limitations; this is not a proof of app-wide coverage. |
| Concurrent replaceable-list writes | **Partial** | Public library writes now use local coordination, relay reconciliation, and delivery warnings; cross-device conflicts remain possible and authenticated testing is outstanding. |
| Playback edge cases and tests | **Partial** | Queue transitions, restoration, Next, and rejected playback were hardened and checked with simulated audio. A focused automated player suite and broader real-device verification remain outstanding. |
| Accessibility consistency | **Open** | Some asynchronous placeholders still use labels without a live status; a broader accessibility check remains. |
| NIP-19 destinations | **Open** | Note, event, and addressable-event routes still show placeholders. |
| Duplicate podcast read-relay check | **Done** | The duplicate guard was removed in the library-write update. |
| JSX maintainability | **Review** | Long, compressed JSX remains in several components. |
| TuneStr request cost | **Review** | Per-relay multi-filter queries remain; performance and partial-result behavior need measurement. |

## Detailed findings and recommendations

### 1. URL validation and iframe origins — Partial; arbitrary iframe issue addressed

**Implemented:** TuneStr embeds only validated Cloudflare Stream customer-host player URLs with a 32-hex video ID. The embed URL is reconstructed without event-supplied query parameters, uses an iframe sandbox and no referrer, and `frame-src` is narrowed to Cloudflare Stream subdomains. The sandbox and CSP supplement the stricter application-level hostname and path checks; CSP alone cannot express the customer-host pattern. HTTPS HLS `.m3u8` sources (including StreamRoad, ZapClub, and other publishers) and direct video files use an in-app video element rather than an iframe. HLS uses hls.js when Media Source Extensions are supported and falls back to native HLS, preserving the original manifest query. Unsupported web pages show a warning and an external link instead of being embedded; invalid URLs provide no link.

The common URL sanitizer now accepts only credential-free HTTPS URLs. Shared track artwork, selected catalog and saved-library image/link sinks, the audio playback source, and Blossom server lists received additional validation. N94 segments are restricted to the stream event’s author and expected parent/variant/MIME type, fetched without credentials or referrer, limited to 16 MiB, and checked against their signed SHA-256 hash before decoding. Event-supplied relay hints are limited and must use credential-free WSS.

**Limits and compatibility:** Cloudflare Stream’s customer subdomains are a provider family, not a single account; the reconstructed player URL still displays content supplied by that provider. HTTPS HLS resources may reference additional hosts and depend on publisher CORS, browser codec and autoplay support; native HLS handling and redirects are governed by the browser. A media URL is not proof the publisher or its content is trustworthy. Signed-token player pages and other unsupported webpage formats fall back to opening the source. Requiring the stream author to sign N94 segments is an Ostrify safety policy; the draft N94-stream proposal does not mandate that relationship, so streams using delegated segment publishers or missing hashes will need another client/source. The size cap and browser SHA-256 support can also affect compatibility. Actual Cloudflare, ZapClub, and N94 playback across browsers/devices has not been verified. This was a targeted URL-sink review, not a complete assessment of every external service or all catalog fields; see §9.

### 2. NIP-17 friend-message validation — Partial; correction to prior audit

`src/hooks/useFriends.ts` now validates the outer wrap and seal signatures, kind and field shape, recipient and application tags, safe integer timestamps, an empty seal tag list, an unsigned kind-14 rumor, the rumor hash, and the **seal-to-rumor author match**. It checks that the current user participates in the rumor. These are meaningful improvements over the previous description.

**Correction:** The old audit suggested matching the seal author against the outer gift-wrap author. Do **not** add that check: NIP-17/NIP-59 use a one-time wrapper key, which normally differs from the sender's seal key. NIP-17 instead requires matching the seal author to the rumor author, which the code does.

Further review should consider application-specific replay, ordering, timestamp bounds, and malformed or adversarial messages without rejecting legitimate randomized wrapper timestamps or valid protocol behavior. This review did not prove a replay vulnerability.

### 3. Friend inbox sync cost — Partial

`useFriends.ts` still queries up to 500 gift wraps every 30 seconds and decrypts unseen wraps sequentially. It now remembers successfully processed wrap IDs in the TanStack Query cache, so repeated polls within that cache lifetime do not repeatedly decrypt the same wraps. Failed signer decryptions remain eligible for retry; initial loads, cache loss, and repeated failures may still prompt users or be costly. Measure with extension and remote signers, and consider bounded/incremental processing while accounting for NIP-17 randomized timestamps and potentially missed older events.

### 4. Listening activity clearing feedback — Done

`src/hooks/useListeningSharing.ts`, `src/components/music/ListeningStatusSync.tsx`, and `src/pages/SettingsPage.tsx` communicate pending, published, and failed clear results. Settings says that sharing is off locally while an earlier public status may remain visible, and warns that relays and clients can retain older copies. This addresses the original UI recommendation; acceptance by the configured publisher is not proof that every relay erased a prior status.

### 5. Replaceable-event selection — Done for the identified paths, with limitations

The shared comparator in `src/lib/libraryQuery.ts` selects the newest timestamp and, on a tie, the lexically lowest event ID. Coordinate selection checks author and kind, and for addressable events the first `d` tag. Library reconciliation keeps whole signed revisions and can consider recent local public writes.

**Implemented in this update:**

- Remote profile privacy and the public followed-people view reconcile the same coordinate and observe the shared revision; friend library playlist, album, artist, and people selection and music-status reads apply the tie-break with author/kind/identifier checks. Followed-artist display reads now request up to 20 candidates per relay instead of one.
- Private audiobook remote selection uses the same tie-break without placing decrypted data in the public revision cache. NIP-17 inbox-relay and Nostr follow lookups, direct-message relay selection, notification follow sets, account and author metadata, and publisher metadata also select matching revisions consistently.

**Follow-up implemented:**

- NIP-65 and Blossom sync select matching author/kind revisions with the same tie-break and retain event IDs for later comparisons. Local Blossom edits are marked and are not overwritten by background reads. Legacy lists whose source is unknown are preserved conservatively when they differ from the published list. Settings provides an explicit, confirmed option to replace the local list with a published list; if no list is returned or settings change during the lookup, the local list is kept. A publish does not discard edits made while signing.
- TuneStr rechecks discovered kind-30311 coordinates by author and identifier without the original topic or time filter. It selects the latest revision before parsing, including across loaded pages, so a received unplayable replacement can suppress an older playable revision. Missing responses and bounded lookups are reported as potentially incomplete.
- Public follower discovery treats `#p` results as candidates, then queries their current author-constrained follow sets without `#p`. It reconciles cached revisions and retains previously known followers when there is no evidence of an unfollow; partial or unconfirmed results show a warning and retry control.

**Limits:** Relays can omit newer events, apply limits, or return stale versions even after EOSE; neither follower lists nor TuneStr results are guaranteed complete. TuneStr coordinate checks are limited to 250 authors per batch, add a second relay request, and do not discover an event absent from the initial filters. The Blossom list is device-local when edited, including across account switches, until explicitly published or replaced; the explicit replacement uses only responding relays. Cross-tab coordination and real signer/account-switch races have not been fully tested. These changes address the reviewed paths, not every possible replaceable-event use in the app.

### 6. Concurrent replaceable-list writes — Partial

**Implemented in `25f6865`:**

- Playlist and like changes, playlist deletion, artist and people follows, profile-section visibility, podcast favorites, and saved albums use a shared per-coordinate in-memory write queue. Where Web Locks are available, cooperating Ostrify tabs on the same origin also coordinate writes.
- Before writing, `readLibraryForWrite()` queries the configured user-data read relays, requires at least one completed response, filters to the relevant author and kind, and considers valid recent locally published events and applicable cached events. It reports when some read relays did not finish. Same-second updates wait rather than deliberately publishing a future-dated replacement.
- Playlist editing, reordering, and deletion check the revision the user saw; conflicting changes produce a refresh-and-retry error instead of silently overwriting that revision. Reordering also checks the track IDs.
- `useLibraryPublish()` checks the signer account, sends to configured write relays individually, reports partial acceptance, and explains that a wholly unconfirmed update might still have reached a relay. The affected action UIs expose relevant errors. The app keeps a signed public last-write event locally to help cooperating tabs see it; no signer secret is stored there.
- The duplicate podcast read-relay guard was removed.

**Remaining limitations and work:**

- Nostr has no atomic compare-and-swap. Other devices, browsers, clients, and tabs without Web Locks can still publish concurrent replacements. A read can be incomplete or become stale between checking and publishing. Some relay reads may be incomplete and the write can still proceed with a warning; an accepting relay may not retain the event.
- Validate the safeguards with authenticated signers and controlled relays: simultaneous same-tab and cross-tab changes, delayed or missing relay responses, partial and unconfirmed writes, stale playlist edits and deletions, same-second updates, storage failure, and account switching. Also test real cross-device conflicts and clarify recovery where necessary. These scenarios have not been verified by the preview used for the implementation.
- Private audiobook sync uses its separate `useAudiobookLibrarySync.ts` flow; it was not moved to this public-library write coordinator. It now pauses remote reconciliation and publication when any selected relay fails to finish. Review its concurrent-update and deletion/merge behavior separately without storing decrypted private library content in the public-event cache.

### 7. Notifications and polling — Partial / Review

`NotificationsPanel` says updates are saved only on this device. `NotificationsBell.tsx` retains the union of previously known followers, reducing the original risk that a temporarily missing *already-known* follower is repeatedly reported as new. An initially omitted follower may still appear new when discovered later; the initial baseline and incomplete relay results are not explained in the UI. Its follower query still polls every 60 seconds.

`useSavedAlbums.ts` separately invalidates on window focus, while other queries use focus refresh or periodic polling. The former audit's broad focus/visibility-invalidation characterization was not re-established across the current app. Measure real request volume and overlapping triggers before changing them.

### 8. TuneStr query fan-out — Review

`useTunestrStreams.ts` sends four discovery filters to each selected and recommended relay, then sends a bounded author/identifier lookup for discovered stream revisions. It refreshes every 60 seconds while enabled and reports failed or unconfirmed lookups. Measure the added request volume, slow and partially responding relay behavior, and pagination before changing limits or deduplication. This is a performance investigation, not a measured defect in this audit.

### 9. External data validation — Partial

The earlier audiobook-specific recommendation is substantially addressed: `useLibriVox.ts` and `useGutenbergAudiobooks.ts` check response shape and identifiers, construct Internet Archive cover and audio URLs from validated identifiers, and sanitize the Gutenberg source URL; `AudiobookCover.tsx` sanitizes cover URLs before rendering. A broader review of other external catalog fields and URL sinks remains advisable; this audit did not establish that every catalog is fully validated.

### 10. Query cache keys — Partial

`useFollowedArtists.ts` uses prefix-based `setQueriesData` for ordinary relay-scoped keys, `usePlaylists.ts` updates ordinary playlist keys with a relay-aware cache key and prefix updates, and `usePodcastFavoriteActions()` updates its full relay-aware key. Thus the old examples should not be treated as evidence that all writes simply omit relay keys.

Home queries can instead be prefixed with `['home-session', scope, ...]` by `homeSessionQueryKey()`, while the normal playlist and artist update/invalidation prefixes start with `['playlists', ...]` or `['followed-artists', ...]`. Check whether those separate Home snapshots are intentionally stable or should be reconciled after mutations. Shared key factories and focused tests would make the intended scope clearer.

### 11. Playback edge cases and tests — Partial

**Implemented:** Queue operations use the latest queue and position rather than stale render snapshots. Removing the active track advances only to upcoming audio or clears the queue, and duplicate adjacent entries restart correctly. Restoring a queue skips invalid items, preserves the saved position while metadata is pending, and starts a fallback item paused if the saved active item is invalid. Playback attempts are tracked so a late rejection from an earlier track cannot change the new track’s state; a failed attempt displays a retry message and saves the paused state. User actions invalidate pending autoplay recommendations. Next is disabled when there is no next queue item, except when repeat-all or a multi-item shuffle can advance; automatic recommendations still wait for the track to end. A single-item shuffle no longer silently repeats without repeat-all.

**Validation and remaining work:** A temporary browser harness with simulated audio exercised empty-queue restoration, recovery from an invalid active item, a queued update before restored metadata, rapid additions, removing the active item, duplicate-track transitions, repeat-all, end-of-queue Next, rejected playback, and a delayed rejection from a previous track. The harness was removed. Add a maintained automated player regression suite and verify real audio playback, natural endings, autoplay recommendations, restore behavior, and mobile browser restrictions on actual devices. The preview blocked a real media playback attempt, so it did not establish that live audio plays successfully in a normal browser.

### 12. Accessibility consistency — Open

Some structured loading states still use `aria-label` on non-live containers, for example `FriendsActivitySheet.tsx`, `NostrCollections.tsx`, and `AudiobooksPage.tsx`. Other areas already use `role="status"` or `aria-live`. Review meaningful asynchronous announcements, keyboard navigation, focus indicators, and dark-theme text contrast with real assistive technology and contrast measurements; these were not tested here.

### 13. NIP-19 destinations — Open

`src/pages/NIP19Page.tsx` resolves `npub` and `nprofile`, but renders `Note placeholder`, `Event placeholder`, and `Addressable event placeholder` for the other supported identifier types. Implement appropriate content views or useful unsupported/not-found states. This does not mean Ostrify's separate `/audio` or `/listen` sharing routes are necessarily broken.

### 14. Maintainability cleanup — Partial / Review

- **Done:** the duplicate `if (!readRelayKey)` check in `usePodcastFavoriteActions()` was removed in `25f6865`.
- Long compressed JSX remains, for example in `MyUploadsManager.tsx` and `NotificationsBell.tsx`. Extracting focused helpers could make future review safer, but should be prioritized below functional and security work.

## Additional observations from this review

### Library-read completeness across relays — Done, with limitations

**Implemented:**

- `queryLibraryEvents()` now deduplicates selected relays and records which relays reached EOSE and which did not. `complete` is true only when every selected relay finished, rather than when the first relay responded. The initial query uses a 1.6-second grace period after the first EOSE and a five-second overall limit; after an incomplete check, subsequent library retries wait up to the full five seconds for slower relays. Slow, failed, or stopped subscriptions are reported as incomplete. Events received before a relay stops are still considered.
- Followed artists, saved podcasts, followed people, and saved albums reconcile the newest known **whole signed revision** with new relay results and recent local writes. This protects known newer lists from an empty or stale partial response without automatically unioning incompatible revisions and resurrecting removed entries. Playlist reads retain cached entries and honor known deletion events; their event comparison now includes the tie-break.
- Library views, including Liked Songs, followed artists, saved podcasts, saved albums, friends, playlist pages, and profile settings, report incomplete relay responses or preserve an existing partial-state warning. Users can retry. If no privacy preference event is known and the read is partial, Ostrify treats profile visibility as unconfirmed instead of assuming it is public.
- Private audiobook sync keeps local data unchanged and pauses remote reconciliation and publication when any selected relay did not finish; the audiobook library provides retry and relay-settings controls. Automatic friend migration is also paused on a partial follow-list read.

**Limits and follow-up:** EOSE only confirms that a relay finished this bounded query; it does not prove the relay retained every event, delivered the latest revision, or returned results beyond query limits. The short grace period deliberately favors responsiveness and can classify slow relays as incomplete. Cached remote revisions are retained in the current app query cache; this is not a durable backup or cross-device sync. With unavailable selected relays, private audiobook sync and automatic friend migration remain paused until a full check succeeds. Check real-world relay responsiveness and, if necessary, refine retry or relay-selection guidance. Cross-device conflicts, write delivery, other public-profile queries, and broader replaceable-event consistency remain separate follow-up work.

Browser checks with simulated relay responses exercised complete, delayed, and failed responses, duplicate relay URLs, longer retries, cached newer revisions, mismatched authors, and timestamp ties. A signed-in preview also showed partial-result notices and retry controls with live relays. These checks do not replace automated tests or full cross-device testing.

### Sharing metadata points to a different host — Review

**Done:** `index.html` now sets `og:url`, `og:image`, and `twitter:image` to the canonical domain `https://ostrify.studio314.us`, matching the app's share links and README. The og:image file `ostrify-icon-512.png` is in `public/`. Social crawlers read the initial HTML, so share previews should still be checked after deployment.

### Chart helper uses injected CSS — Review

`src/components/ui/chart.tsx` builds a `<style>` element with `dangerouslySetInnerHTML` from chart configuration. The search in this review found no current application use of `ChartContainer` outside the helper, so this is not an identified active event-data injection path. If used later, keep its IDs, color values, and configuration keys trusted or strictly validated; do not pass Nostr-sourced strings into CSS unchecked.

## Session review: 2026-12-04

This session was an audit with one code change. Other items were reviewed read-only; no code was changed for them.

### Canonical domain for sharing metadata — Done

`index.html` now sets `og:url`, `og:image`, and `twitter:image` to `https://ostrify.studio314.us`, the origin the app uses for share links (`AppLayout.tsx`, `ShareTrackButton.tsx`, `SharePageButton.tsx`, `QuoteNostrEventButton.tsx`, `useFriends.ts`) and the README. The `og:image` file `ostrify-icon-512.png` is in `public/`. Share previews still need checking on the deployed site, since crawlers read the initial HTML.

### First-load performance — Measured; prior concern not confirmed on the live site

- **Local build:** Shakespeare's build output is a single ~6.3 MB `main-*.js` with no chunks. A source-map breakdown showed most packages were resolved from esm.sh, and `hls.js` (~590 KB unminified) and `mpegts.js` (~300 KB) were inside that file. This build does not match what is deployed.
- **Live site (checked with `curl`):** `https://ostrify.studio314.us` loads a ~457 KB entry chunk and ~110 JavaScript chunks. `hls.js` is its own ~580 KB chunk (`hls-*.js`), and `mpegts.js` is in the `TunestrPlayer` and radio chunks, so both load on demand. The entry chunk preloads about 40 shared chunks through `modulepreload` links.
- **Conclusion:** the earlier recommendations to lazy-load HLS and to split pages are already in effect on the deployed site. The remaining opportunities are trimming the entry chunk and reducing the preload list. These have not been measured with compressed sizes or in a browser waterfall.

### NIP-19 destinations — Partly stale; one placeholder remains

`src/pages/NIP19Page.tsx` now routes `note` and `nevent` to `MusicNewsPostPage`, `naddr` kinds 31922/31923 to `MusicEventDetailPage`, and `naddr` kind 30023 to `MusicNewsPostPage`. The previous audit text about placeholders for `note`, `nevent`, and `naddr` is out of date.

Remaining work:
- **Other `naddr` kinds** still render the text "Addressable event placeholder". Replace it with a view or a clear unsupported state.
- **`nevent` lookup** queries only by event ID and ignores the relay hints and author in the identifier. Events outside the app's read relays show "Post not found" even if they exist elsewhere.
- **`note` and `nevent` of other kinds** are rendered by the music news post page, which is built for kinds 1 and 30023. A generic fallback view is needed.

### Private friend invites (NIP-17) — Reviewed; cost depends on signer

`src/hooks/useFriends.ts` validates wrap and seal signatures, kinds, recipient and app tags, timestamps, the rumor hash, and the seal-to-rumor author match. The wrapper/seal author distinction in the earlier audit is correct and was not changed.

Observations:
- Inbox polling is every 30 seconds, with up to 500 kind 1059 wraps per query and focus refresh.
- Processed wrap IDs are cached in the query cache and, for non-Ostrify messages, in `localStorage`. Signer errors are retried on each poll, so a repeatedly failing wrap can prompt again each time.
- Wraps beyond the newest 500 are never requested. This is a correctness gap for accounts with many messages, not only a performance one.
- Decryption runs sequentially to limit overlapping signer prompts.

Field test (sidecar signer, a user with an existing friends list): the Friends list loads, and the relay shows kind 1059 wraps addressed to the user, so inbox reads and decryption work end to end. No signer prompts appeared, which is consistent with a sidecar that auto-approves decryption for this site. First-load prompt counts therefore could not be measured. A second test with the sidecar set to prompt each time would provide that number.

### Not yet tested

- Playback, accessibility, and test-suite results are unchanged from earlier sections. `npm test`, ESLint, and Vitest could not run in this environment.
- The earlier recommendation to replace or drop the `dangerouslySetInnerHTML` in `components/ui/chart.tsx` remains open.

## Session review: 2026-12-09 (full-site audit, read-only)

This session was a read-only audit of the whole site: the Cloudflare Worker (`worker.ts`), the HTML/CSP and service worker, the URL sanitizers, build and CI configuration, and targeted searches across `src/`. No application code was changed. Findings below are static-review results unless marked as verified.

**Verified in this session:** `tsc --noEmit` passes. A source search found no `any` in non-test application code, no empty `catch` blocks, no hardcoded API keys or `nsec` values in the repository, and one `dangerouslySetInnerHTML` use (`components/ui/chart.tsx`, not reachable with event data). `eslint` and `vitest` could not run here because the packages are not installed in this environment, so lint and test status is unknown.

### Security and abuse

**S1. `/api/proxy` is an open public relay — Open, high priority.** `handleProxy` in `worker.ts` forwards any public HTTPS URL for GET, HEAD, and POST. There is no authentication, origin check, host allowlist, or rate limit. Anyone can use it to consume Worker bandwidth and quota or to relay arbitrary traffic under the project's domain. Recommended: restrict targets to an allowlist of hosts the app actually uses (for example Wavlake, Odysee, Internet Archive, and the podcast feed hosts), add a per-client rate limit like the share endpoint's KV counter, and remove POST unless a feature needs it.

**S2. Paid and upstream APIs have no rate limits — Open, high priority.** The Podcast Index routes spend the project's API credentials, and the Fountain content, lookup, and RSS routes forward to upstream services without limits. A scripted client can exhaust quota or get the project blocked upstream. Recommended: Cloudflare rate-limiting rules or a KV counter per client address, with a conservative budget for Podcast Index.

**S3. RSS DNS check is not pinned to the validated address — Open.** `resolvePublicHostname()` (`worker.ts`) confirms that a feed hostname resolves only to public addresses and returns an IPv4 address, but the caller discards that return value and `fetchRssFeed` fetches by hostname. DNS could change between validation and fetch (rebinding). Cloudflare's network limits what a Worker can reach, so practical risk is lower than on a conventional server, but the code does not do what its check implies. Either fetch by the validated address (keeping the Host header and TLS server name), or document the check as advisory. The `/api/proxy` path does not resolve DNS at all, so the same question applies there.

**S4. CSP `connect-src`, `img-src`, and `media-src` allow any HTTPS host — Open, accepted trade-off to revisit.** `index.html` sets `connect-src 'self' blob: https: wss:`, and the image and media directives also allow any `https:` origin. Catalogs and relays are numerous, so narrowing these is hard. The key concern is that Nostr secret keys are stored in `localStorage` (see `nostr-security`), so an injected script could exfiltrate a key to any HTTPS host without tripping the CSP. Recommended: prefer NIP-07 or NIP-46 signers in the login UI, document the trade-off, and treat any HTML-injection finding as critical.

**S5. No anti-framing protection — Open.** A `<meta>` CSP cannot set `frame-ancestors`, and no `X-Frame-Options` header is set anywhere in the repository. Recommended: add response headers for HTML (`X-Frame-Options: DENY` or `frame-ancestors 'none'`, `Referrer-Policy`, `Permissions-Policy`, `X-Content-Type-Options`) through Worker responses or a headers file for static assets.

**S6. Unsanitized avatar and picture sources in a few places — Review.** Most image sinks pass through `sanitizeUrl`. `components/music/MentionPicker.tsx` passes `candidate.picture` directly to `AvatarImage`, and `components/auth/QuickLoginDialog.tsx` passes `metadata?.picture` directly to `AvatarImage`. Both values come from kind 0 metadata. These are image URLs only, so the impact is limited (tracking pixels, mixed-content noise), but they should use `sanitizeUrl` for consistency. `BlossomServerManager.tsx` renders server URLs as links without a shown sanitization step; those values come from user-configured or event-supplied server lists and should be checked against the HTTPS-only rule.

### Reliability and operations

**R1. Worker is largely untested — Open, highest-value testing gap.** There are 9 test files for about 43k lines of source. `worker.ts` (about 800 lines of validation, share-link, proxy, RSS, and Podcast Index logic) has no tests. Its handler is a plain `fetch(request, env)` function, so it can be tested with a mocked KV namespace and a mocked `fetch`. Playback, the library merge logic in `libraryQuery.ts`, and share-link validators also lack focused tests.

**R2. Two conflicting CI pipelines, and installs during build — Open.** `.github/workflows/deploy.yml` and `.gitlab-ci.yml` both publish `dist/` to static Pages hosting. The production site runs on Cloudflare Workers with `/api/*` routes, so a Pages deploy would serve the frontend without its API. Pick one authoritative pipeline and disable the other. Separately, the `dev`, `build`, and `test` npm scripts run `npm i --silent`, which can modify the lockfile during a build; CI should use `npm ci`.

**R3. Hardcoded personal Worker URL in client code — Open.** `src/lib/corsProxy.ts` and `src/hooks/usePodcasts.ts` fall back to `https://ostrify.lothendriel.workers.dev` when the `VITE_CORS_PROXY_URL` and `VITE_PODCAST_INDEX_WORKER_URL` variables are unset. If that Worker name or account changes, the fallback fails without an obvious error. Move the production origin into one configuration constant.

**R4. No production error reporting — Open.** `ErrorBoundary` catches render errors, but nothing collects errors from real users. A lightweight reporter with user data scrubbed would show which failures happen in the field, especially for playback and relay behavior.

**R5. Playback needs real-device and automated coverage — Open.** This repeats §11: simulated-audio checks passed, but the suite has no maintained player regression tests, and iOS Safari, Android Chrome, and background-tab behavior are unverified.

### Correctness and product

**C1. NIP-19 placeholders and `nevent` lookups — Open.** Unchanged from §13 and the 2026-12-04 session. `nevent` ignores relay hints and author, so events outside the app's read relays show "Post not found" even when they exist.

**C2. Friend inbox reads only the newest 500 gift wraps — Open.** Unchanged from the 2026-12-04 session. Older invites are never requested for accounts with heavy message history. This is a correctness gap as well as a cost issue.

**C3. Dead route branch in the Podcast Index proxy — Open, low risk.** `worker.ts` has a branch for `episodes/byfeedurl`, but that route is not in `allowedRoutes`, so the branch can never run. Either add the route to the allowlist (if the client needs it) or delete the branch.

**C4. Redundant share-origin check — Open, low risk.** `isAllowedAudioShareOrigin` hardcodes `https://ostrify.studio314.us` and also requires that value to appear in `AUDIO_SHARE_APP_ORIGINS`. Both must agree for a request to pass. Keep one source of truth to avoid a future mismatch when origins change.

### Maintainability

**M1. Very large modules — Open.** `usePodcasts.ts` (about 2,000 lines), `PlayerProvider.tsx` (about 1,700), `NowPlaying.tsx` and `AppLayout.tsx` (about 1,000 each), and `auth/AuthDialog.tsx` (about 820) are difficult to review safely. Splitting playback persistence, queue logic, and loudness handling out of `PlayerProvider.tsx` would have the largest payoff.

**M2. Scattered `localStorage` access — Open.** Dozens of call sites repeat `try { localStorage… } catch {}` with account-scoped keys. A single typed storage helper would make quota and private-mode failures consistent and reduce key-name mistakes.

**M3. Long compressed JSX — Open.** Carried over from §14. Some components have very long single-line JSX, which makes accessibility and bug review harder.

**M4. Accessibility labels on non-live loading regions — Open.** Carried over from §12. This session did not re-test it.

**M5. Dependency audit not run — Open.** The app imports from both `radix-ui` and the standalone `@radix-ui/react-toast`, and the `dependencies` list includes older media libraries. Run `npm audit` in an environment with npm and consolidate duplicate UI primitives where possible.

### Recommended order

1. **Immediate:** S1 (lock down `/api/proxy`), S2 (rate limits on Worker API routes), S5 (anti-framing and other security headers).
2. **Next:** R1 (Worker tests, starting with proxy and share-link validators), R2 (one CI pipeline, `npm ci`), R3 (centralize Worker URLs), S3 (pin or document the RSS address check).
3. **Then:** R4 (error reporting), R5 and §11 (player regression tests), C1 and C2 (NIP-19 and friend inbox gaps), S6 (consistent `sanitizeUrl` on image sinks).
4. **Ongoing:** M1 to M5, C3, C4, and the accessibility items in §12.

## Session review: 2026-12-16 (device sync size and signer limits)

This session changed device sync after live tests on a phone signer (Amber, over NIP-46) and a desktop signer (Sidecar). Verification was manual, on the live site, and is listed under "Verified." Static checks (type check and build) passed. ESLint and Vitest were not available in the authoring environment and were not run.

### Verified

- A 30-, 35-, 40-, and 64-track queue each sent from the phone and was read back on the desktop with the queue, current track, and settings intact.
- The phone's send succeeds once the plaintext limit is 16,000 bytes. Earlier builds failed with "Invalid plaintext size" (NIP-44) and "Failed to read the response from the remote signer" at larger sizes.

### Changes

- Each send publishes one event. The snapshot is encrypted locally with a random 32-byte key, and the signer encrypts only that key (`key` tag). The signer no longer receives the snapshot.
- The plaintext limit is 16,000 bytes. Larger snapshots are gzipped (`v: 2` envelope). History is dropped only if the compressed form is still too large.
- The earlier two-event format (settings plus `:queue` events, paired by `batch`) is still read, and Remove deletes its queue events. It is no longer written.

### Findings and limits

- **Why 16 KB:** The signed event's content travels inside the signer's own NIP-44-encrypted request. NIP-44 pads to power-of-two steps and base64 adds about a third, so a plaintext above about 16 KB pushes the inner request past 65,535 bytes. This is an inference from the observed failures, not a measured relay or signer limit.
- **Ceiling not found:** The largest queue tested is 64 tracks. Compression ratio depends on track metadata, so the true limit is unknown. "Too large to send, even compressed" is the expected failure.
- **Relay acceptance:** Relays may reject an event larger than their own limit. No relay rejection was observed in these tests, but the limit was not measured.
- **Older copies:** Copies from earlier builds may remain on relays after a send. Remove deletes the browser's events, but relays may keep them.
- **No automated tests:** `encodeSnapshotForSync`, `decodeSyncedSnapshot`, `decryptDeviceEvent`, and the two-event pairing have no unit tests. The compressed round trip was not run in a browser; it was exercised on real devices (the 64-track queue).
- **Documentation:** The 2026-12-15 changelog entry described background sync. Sync is manual. The changelog and README now say so.

### Recommended next steps

1. Add unit tests for the snapshot encode and decode round trip, including a compressed envelope, a history-drop case, and an oversized snapshot.
2. Measure how large a sync event can get before a relay rejects it, to decide whether the 16 KB limit can be raised.
3. Remove the two-event read path once no browser on any account still holds a copy in that format.

## Session review: 2026-12-20 (relay performance, PR 14)

PR 14 targets relay interaction: first-load and refresh speed, relay/tab switching, and scrolling freezes. Measured on the Raspberry Pi host in headless Chromium (built `dist`, Home page, 12 s after load, one tab per run).

### Measured

- Old build: about 2.5 s of Schnorr signature verification on the main thread in the first 12 s (elliptic-curve self time in a CPU profile); main thread busy about 10.3 s of 12.5 s.
- New build: 0 ms of signature verification on the main thread; main thread busy about 7.9 s of 12.5 s. Verification runs in a small Web Worker pool (up to 3 workers, sized to leave a core free).
- Time-to-first-tracks was too network-bound to compare (4.9–11 s across runs in both builds).
- Earlier live probe (Node, 12 public app relays, Home filters): 3,771 EVENT messages → 2,245 unique events; about 2.6 ms per `verifyEvent` on this host.

### Changes

- `src/lib/eventVerification.ts` and `src/workers/verifyEvents.worker.ts`: worker pool, batches of 64, successful results cached, gift wraps (kinds 1059 and 21059) still checked by id hash only, and a main-thread fallback when workers are unavailable or crash.
- `src/lib/orderedRelayMessages.ts`: keeps relay order per subscription (an EVENT waits for the events before it, EOSE waits for its subscription's events, failed events are dropped, CLOSE forgets the subscription).
- `src/lib/verifiedEvents.ts`: `isVerifiedCached` re-derives the id hash so a relay cannot reuse a verified id and signature with different content. `markVerified` sets nostr-tools' verified symbol on the main-thread copy, because nostr-tools memoizes on the event object and the worker only saw a copy; without it the app's own `verifyEvent()` calls (for example audio catalog capture) would re-verify every event on the main thread.
- `src/components/NostrProvider.tsx`: `AuthenticatedRelay` routes EVENT and EOSE through the ordered queue. The invalidation effect compares `relayConfigKey` instead of object identity (AppProvider rebuilds `config` on every render) and no longer invalidates on first mount.
- `src/lib/homeRelays.ts`: Home feed queries skip relays in cooldown, falling back to all relays when every relay is cooling down.

### Limits

- Time-to-content depends mostly on relay latency and was not measurable in the headless environment.
- The worker pool is covered by unit tests with a fake worker; real Worker execution was confirmed in Chromium (no main-thread verification in the CPU profile), not on iOS Safari or Firefox.
- The invalidation fix is unit-tested (`relayConfigKey`), but "no refetch on theme change" was not measured end to end.
- PR 13 (`party-room-sync`) also touches `src/App.tsx`; PR 14 does not.

### Recommended next steps

1. Incremental refresh (`since` the newest seen event) instead of refetching full Home filters on refresh.
2. A cross-reload verified-event cache (IndexedDB) so a reload does not re-verify everything.
3. Measure time-to-content on a real device and network.

## Validation and review history

- The original re-audit compared previous findings to source and reviewed NIP-17 and NIP-59 for the wrapper/seal author correction. Its review was static; it did not exercise live signers, relays, multiple devices, playback, screen readers, or performance.
- For library-write commit `25f6865`, `tsc --noEmit` and Shakespeare's `build_project` passed. The signed-out library and like flows rendered in preview. Authenticated writes, relay failures, and cross-device conflicts were not exercised. `npm test` and a direct Vitest attempt could not run because the necessary commands/packages were unavailable in that environment.
- The library-read update was checked with simulated relay responses in the preview and a temporary signed-in preview account for partial notices, privacy controls, and retry controls. `tsc --noEmit` and Shakespeare's build passed. `npm test` and a direct Vitest attempt could not run because `npm` and Vitest are unavailable in this environment. No live cross-device conflict test or automated test suite was performed for this update; see the library-completeness section for the checks and their limits.
- For the replaceable-event selection update, `tsc --noEmit` and Shakespeare's build passed. A public profile loaded from live relay responses in preview, including its followed people and playlists, and expanding a playlist worked. The preview did not verify same-second competing events or authenticated signer flows. `npm test` could not run because `npm` is unavailable; direct Vitest was also unavailable.
- For the settings, stream, and follower follow-up, `tsc --noEmit` and Shakespeare's build passed. The preview showed a local Blossom edit surviving reload, and kept the list when no published list was found. Live TuneStr results and an older-recording batch rendered, and the public follower view displayed its partial-result warning and retry control. A temporary browser check of the actual TuneStr merge helper passed for timestamp ties across pages, a newer unplayable replacement, and separate authors; the temporary harness was removed. The preview did not simulate competing relay responses for followers or settings, or exercise a real signer, cross-tab edits, or account switches. `npm test` and Vitest remain unavailable in this environment.
- For the TuneStr regression fix, a live StreamRoad HLS manifest and its segments were fetched in the preview and hls.js reported a buffered fragment. The in-app video surface opened for several live stations and dock controls worked. The preview could not confirm audible/visible playback, and real-device Safari and cross-origin provider behavior remain unverified. Regression tests were added for source classification, hls.js/native selection, URL blocking and cleanup; they could not be run here because npm and Vitest are unavailable.
- For playback hardening, `tsc --noEmit` and Shakespeare's build passed. The temporary simulated-audio browser checks described in §11 passed and the harness was removed. The actual player bar showed the failure/retry state when live media could not start in preview; successful real-media playback and mobile-device behavior remain unverified. `npm test` and direct Vitest could not run because npm and Vitest are unavailable.
- For the 2026-12-09 full-site audit, no application code was changed. `tsc --noEmit` passed. `eslint` and `vitest` could not run because the packages are not installed in this environment. Findings are from static review of `worker.ts`, `index.html`, `public/service-worker.js`, the URL sanitizers, CI configuration, and targeted source searches; no live site, relay, or browser test was performed in this session.
- For the URL-safety follow-up, `tsc --noEmit` and Shakespeare's build passed. A temporary browser harness checked Cloudflare URL reconstruction, rejected spoofed hosts, credentials, unsafe schemes, ports, and paths; it exercised the supported iframe, native ZapClub surface, and untrusted-source fallback on desktop and mobile. Synthetic N94 checks accepted a correctly hashed segment and rejected wrong hashes, oversized responses, wrong authors/parents, and unsafe URLs. The harness was removed. Preview also rejected unsafe listening links and displayed a live relay-sourced unsupported stream as an external-link fallback. Successful real-provider playback, N94 delegated-publisher compatibility, and a complete external-service audit remain unverified. `npm test` and direct Vitest could not run because npm and Vitest are unavailable.
