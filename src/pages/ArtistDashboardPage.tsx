import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useHead, useSeoMeta } from "@unhead/react";
import { nip19 } from "nostr-tools";
import { Activity, BarChart3, BookOpen, Heart, Mic2, Music2, Radio, RefreshCw, TrendingUp, Users, Zap } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { LoginArea } from "@/components/auth/LoginArea";
import { useAuthor } from "@/hooks/useAuthor";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { usePlayer } from "@/hooks/usePlayer";
import { useArtistDashboard } from "@/hooks/useArtistDashboard";
import { useOstrifyFollowers } from "@/hooks/useOstrifyFollowers";
import { SharePageButton } from "@/components/music/SharePageButton";
import { PageStatusBadge, type PageStatusIssue } from "@/components/music/PageStatusBadge";
import { audioKindLabel, MAX_ENGAGEMENT_TRACKS, summarizeCatalog, type TrackEngagement } from "@/lib/artistStats";
import { deriveArtistProfileDetails, formatActiveYears } from "@/lib/artistProfile";
import type { Track } from "@/lib/music";
import { genUserName, sanitizeUrl } from "@/lib/sanitize";

/** Sats are exact for receipts that report an amount, so they are never rounded away. */
function formatSats(sats: number): string {
  return `${sats.toLocaleString()} ${sats === 1 ? "sat" : "sats"}`;
}

function Metric({ icon: Icon, label, value, hint }: { icon: typeof Music2; label: string; value: string | number; hint: string }) {
  return <article className="min-w-0 rounded-xl border border-border/60 bg-card p-4 sm:p-5">
    <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground"><span>{label}</span><Icon className="size-4 shrink-0 text-primary" aria-hidden="true" /></div>
    <p className="mt-3 line-clamp-2 text-2xl font-bold tracking-tight tabular-nums [overflow-wrap:anywhere]">{value}</p>
    <p className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">{hint}</p>
  </article>;
}

function Panel({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return <article className="min-w-0 rounded-xl border border-border/60 bg-card p-4 sm:p-5">
    <h3 className="font-semibold">{title}</h3>
    <p className="text-xs text-muted-foreground">{subtitle}</p>
    {children}
  </article>;
}

function TrackRow({ track, engagement, inCatalog, showCatalog, onPlay }: { track: Track; engagement: TrackEngagement; inCatalog: boolean | undefined; showCatalog: boolean; onPlay: () => void }) {
  const artwork = sanitizeUrl(track.image);
  return <tr className="align-middle">
    <td className="py-3 pr-3">
      <div className="flex min-w-0 items-center gap-3">
        <Button type="button" variant="secondary" size="icon" onClick={onPlay} className="size-9 shrink-0 rounded-md" aria-label={`Play ${track.title}`} title={`Play ${track.title}`}>
          {artwork
            ? <img src={artwork} alt="" loading="lazy" decoding="async" className="size-full rounded-md object-cover" />
            : <Music2 className="size-4" aria-hidden="true" />}
        </Button>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{track.title}</p>
          <p className="truncate text-xs text-muted-foreground">
            {audioKindLabel(track.event?.kind)}
            {track.album ? ` · ${track.album}` : ""}
            {track.visibility === "hidden" ? " · Hidden in Ostrify" : ""}
          </p>
        </div>
      </div>
    </td>
    <td className="py-3 pr-3 text-right text-sm tabular-nums">{engagement.reactions.toLocaleString()}</td>
    <td className="py-3 pr-3 text-right text-sm tabular-nums">{engagement.zaps.toLocaleString()}</td>
    <td className="py-3 pr-3 text-right text-sm tabular-nums">{engagement.sats.toLocaleString()}</td>
    {showCatalog && <td className="py-3 text-right text-xs text-muted-foreground">{inCatalog ? "Yes" : "Not found"}</td>}
  </tr>;
}

/** Overrides are always this origin, so a shared or canonical link points at the live app. */
const PUBLIC_APP_ORIGIN = "https://ostrify.studio314.us";

/** Receipt windows the dashboard can be narrowed to; 0 keeps every receipt the relays returned. */
const WINDOWS = [
  { days: 0, label: "All time" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
] as const;

export default function ArtistDashboardPage() {
  const { nip19: identifier } = useParams<{ nip19?: string }>();
  const { user } = useCurrentUser();
  const player = usePlayer();
  const [windowDays, setWindowDays] = useState(0);

  const decoded = useMemo(() => {
    if (!identifier) return undefined;
    try {
      const value = nip19.decode(identifier);
      if (value.type === "npub") return value.data;
      if (value.type === "nprofile") return value.data.pubkey;
    } catch {
      // Falls through to the invalid-identifier message below.
    }
    return undefined;
  }, [identifier]);

  const invalidIdentifier = !!identifier && !decoded;
  const pubkey = decoded ?? user?.pubkey;
  const isSelf = !!pubkey && pubkey === user?.pubkey;

  // Fixed at mount per window choice so the query key does not shift on every render.
  const since = useMemo(
    () => (windowDays > 0 ? Math.floor(Date.now() / 1000) - windowDays * 86_400 : undefined),
    [windowDays],
  );
  const windowLabel = windowDays ? `the last ${windowDays} days` : "all time";

  const author = useAuthor(pubkey);
  const dashboard = useArtistDashboard(pubkey, since);
  const followers = useOstrifyFollowers(pubkey);

  const metadata = author.data?.metadata;
  const displayName = metadata?.display_name || metadata?.name || (pubkey ? genUserName(pubkey) : "Artist");
  const picture = sanitizeUrl(metadata?.picture);

  // A public page: the numbers are the same for everyone, so the link should preview and title correctly.
  const dashboardPath = pubkey ? `/artist-dashboard/${nip19.npubEncode(pubkey)}` : undefined;
  const dashboardUrl = dashboardPath ? `${PUBLIC_APP_ORIGIN}${dashboardPath}` : `${PUBLIC_APP_ORIGIN}/artist-dashboard`;
  const description = pubkey
    ? `Reactions, zaps, followers, and catalog status for audio published by ${displayName}, counted from public Nostr relay data.`
    : "Public reaction, zap, and follower stats for audio published to Nostr.";
  useSeoMeta({
    title: pubkey ? `${displayName} — Artist Stats — Ostrify` : "Artist Stats — Ostrify",
    description,
    ogTitle: pubkey ? `${displayName} — Artist Stats — Ostrify` : "Artist Stats — Ostrify",
    ogDescription: description,
    ogType: "profile",
    ogUrl: dashboardUrl,
    ...(picture ? { ogImage: picture } : {}),
    twitterCard: picture ? "summary_large_image" : "summary",
  });
  useHead({ link: [{ rel: "canonical", href: dashboardUrl }] });

  const catalog = useMemo(() => summarizeCatalog(dashboard.tracks), [dashboard.tracks]);
  const details = useMemo(() => deriveArtistProfileDetails(dashboard.tracks), [dashboard.tracks]);
  const engagement = dashboard.engagement.data;
  const catalogIds = dashboard.catalog.data?.ids;

  const topTipped = useMemo(() => {
    if (!engagement) return undefined;
    const rows = dashboard.tracks
      .map(track => ({ track, stats: engagement.byEventId[track.event?.id ?? ""] }))
      .filter((row): row is { track: Track; stats: TrackEngagement } => !!row.stats && row.stats.sats > 0);
    return rows.sort((a, b) => b.stats.sats - a.stats.sats)[0];
  }, [dashboard.tracks, engagement]);

  const tableTracks = dashboard.tracks.slice(0, MAX_ENGAGEMENT_TRACKS);
  const boundedCount = Math.min(dashboard.tracks.length, MAX_ENGAGEMENT_TRACKS);
  const followerCount = followers.data?.pubkeys.length;
  const followersIncomplete = !!followers.data?.failedRelays.length || !!followers.data?.unconfirmed;
  const dashboardIssues: PageStatusIssue[] = [
    ...(dashboard.isError ? [{ label: "Your catalog stats couldn't be loaded from your relays" }] : []),
    ...(followersIncomplete ? [{ label: "Some follow lists could not be read; follower counts may be incomplete" }] : []),
    ...(dashboard.catalog.isError ? [{ label: "The Ostrify catalog status couldn't be checked right now" }] : []),
  ];
  const retryDashboard = () => Promise.all([dashboard.refetch(), followers.refetch()]);
  const dashboardRetrying = dashboard.isRefetching || followers.isFetching;

  if (invalidIdentifier) {
    return <main className="p-4 sm:p-6">
      <div className="rounded-xl border border-dashed p-8 text-center">
        <h1 className="text-xl font-bold">That identifier isn’t a publisher</h1>
        <p className="mx-auto mt-2 max-w-md text-sm text-muted-foreground">Open Artist Stats from a profile with published audio, or use an npub or nprofile link.</p>
        <Button asChild variant="outline" className="mt-4"><Link to="/">Back to Home</Link></Button>
      </div>
    </main>;
  }

  if (!pubkey) {
    return <main className="flex flex-col items-center justify-center gap-4 px-6 py-24 text-center">
      <TrendingUp className="size-12 text-primary" />
      <h1 className="text-2xl font-bold">See how your audio is doing</h1>
      <p className="max-w-sm text-muted-foreground">Sign in with Nostr to see reactions, tips, and followers for the audio you publish. Stats come from public relay data, so no account is needed to view someone else’s.</p>
      <LoginArea className="max-w-60" />
    </main>;
  }

  return <main className="space-y-7 p-4 sm:p-6">
    <header className="relative overflow-hidden rounded-2xl border border-border/50 bg-gradient-to-br from-violet-950 via-indigo-950 to-card p-6 text-white sm:p-8">
      <div className="absolute -right-10 -top-16 size-64 rounded-full bg-violet-500/20 blur-3xl" aria-hidden="true" />
      <div className="relative flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-4">
          <Avatar className="size-16 shrink-0 shadow-lg">
            <AvatarImage src={picture} alt="" className="object-cover" />
            <AvatarFallback className="text-xl">{displayName.slice(0, 2).toUpperCase()}</AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] text-violet-200"><BarChart3 className="size-4" aria-hidden="true" /> {isSelf ? "Your artist stats" : "Artist stats"}<span className="rounded-full border border-white/25 bg-white/10 px-2 py-0.5 text-[10px] tracking-[0.12em] text-white/85">Nostr only</span></p>
            <h1 className="mt-2 truncate text-2xl font-bold tracking-tight sm:text-3xl">{displayName}</h1>
            <p className="mt-1 text-sm text-white/70">
              {details.genres.length ? details.genres.slice(0, 3).join(" · ") : "Audio on Nostr"}
              {formatActiveYears(details) ? ` · Active ${formatActiveYears(details)}` : ""}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild size="sm" variant="secondary"><Link to={`/${nip19.npubEncode(pubkey)}`}>{isSelf ? "View your profile" : "Open profile"}</Link></Button>
          {isSelf && <Button asChild size="sm" variant="secondary"><Link to="/my-uploads">My uploads</Link></Button>}
          {isSelf && <Button asChild size="sm" variant="secondary"><Link to="/my-audiobooks">My audiobooks</Link></Button>}
          {dashboardPath && <SharePageButton title={`${displayName}’s stats`} pagePath={dashboardPath} pageType="stats" referenceTags={[["p", pubkey]]} mentionPubkey={pubkey} mentionName={displayName} />}
        </div>
      </div>
      <p className="relative mt-5 border-t border-white/10 pt-3 text-xs text-white/60">
        {isSelf
          ? "This page is public. Anyone with the link sees the same numbers, so share it when you want listeners to see what your catalog has earned."
          : "These numbers come from public relay data, so anyone can look at them. Nothing about individual listeners is shown."}
      </p>
      <PageStatusBadge className="relative mt-4" showRelaySettingsLink issues={dashboardIssues} onRetry={retryDashboard} isRetrying={dashboardRetrying} />
    </header>

    <section aria-labelledby="publisher-stats-heading" className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="publisher-stats-heading" className="text-xl font-bold">Reach and support</h2>
          <p className="mt-1 text-sm text-muted-foreground">These are Nostr-only stats: the tracks and albums this account published to Nostr relays, and the reactions and zaps anyone can see on them. Releases that live only on Wavlake, Tuniverse, or an RSS feed are not counted here, even when Ostrify can play them.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Reaction and zap window" className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-card p-1">
            {WINDOWS.map(option => <Button
              key={option.days}
              type="button"
              size="sm"
              variant={windowDays === option.days ? "secondary" : "ghost"}
              aria-pressed={windowDays === option.days}
              onClick={() => setWindowDays(option.days)}
              className="h-7 rounded-full px-3 text-xs"
            >{option.label}</Button>)}
          </div>
          <Button type="button" variant="outline" size="sm" onClick={dashboard.refetch} disabled={dashboard.isRefetching}>
            <RefreshCw className={`mr-2 size-4 ${dashboard.isRefetching ? "animate-spin" : ""}`} aria-hidden="true" />
            {dashboard.isRefetching ? "Refreshing…" : "Refresh stats"}
          </Button>
        </div>
      </div>

      {dashboard.isLoading ? <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="h-28 rounded-xl" />)}</div>
        : dashboard.isError ? <div className="rounded-xl border border-dashed p-5 text-sm text-muted-foreground" role="status">
          <p className="font-semibold">Could not load this catalog.</p>
          <p className="mt-1">Your relays did not answer.</p>
        </div>
        : <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Metric icon={Music2} label="Tracks on Nostr" value={catalog.total.toLocaleString()} hint={`${catalog.albums} ${catalog.albums === 1 ? "Nostr album" : "Nostr albums"} · ${catalog.hidden} hidden in Ostrify`} />
            <Metric icon={Users} label="Ostrify followers" value={followerCount === undefined ? "…" : followerCount.toLocaleString()} hint={followersIncomplete ? "Some follow lists could not be read" : "Accounts following you on Ostrify"} />
            <Metric icon={Zap} label="Tips received" value={engagement ? formatSats(engagement.sats) : "…"} hint={engagement ? `${engagement.zaps} ${engagement.zaps === 1 ? "zap" : "zaps"} from ${engagement.zappers} ${engagement.zappers === 1 ? "sender" : "senders"}` : "Reading zap receipts"} />
            <Metric icon={Heart} label="Reactions" value={engagement ? engagement.reactions.toLocaleString() : "…"} hint={engagement ? `On ${engagement.reactedTracks} of your ${boundedCount} most recent tracks` : "Reading reactions"} />
          </div>

          <div className="grid gap-4 lg:grid-cols-[1.2fr_0.8fr]">
            <Panel title="Tips" subtitle={`Sats received through zap receipts pointing at your tracks or at you, ${windowLabel}`}>
              {!engagement ? <p className="mt-4 text-sm text-muted-foreground">Reading zap receipts from your relays…</p>
                : engagement.zaps === 0 ? <div className="mt-4 rounded-lg border border-dashed p-6 text-center">
                  <Zap className="mx-auto size-7 text-muted-foreground" aria-hidden="true" />
                  <p className="mt-2 text-sm text-muted-foreground">
                    {windowDays
                      ? `No zaps found in the last ${windowDays} days. Choose All time to see older ones, and add a Lightning address to your profile so listeners can tip you.`
                      : "No zaps found yet. Add a Lightning address to your profile so listeners can tip you."}
                  </p>
                </div>
                : <div className="mt-4 space-y-3">
                  <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
                    <div className="rounded-lg bg-secondary/40 p-3"><dt className="text-xs text-muted-foreground">Total received</dt><dd className="mt-1 text-lg font-bold tabular-nums">{formatSats(engagement.sats)}</dd><dd className="text-xs text-muted-foreground">{engagement.zaps} {engagement.zaps === 1 ? "zap" : "zaps"}</dd></div>
                    <div className="rounded-lg bg-secondary/40 p-3"><dt className="text-xs text-muted-foreground">On these tracks</dt><dd className="mt-1 text-lg font-bold tabular-nums">{formatSats(engagement.trackSats)}</dd><dd className="text-xs text-muted-foreground">{engagement.trackZaps} {engagement.trackZaps === 1 ? "zap" : "zaps"}</dd></div>
                    <div className="rounded-lg bg-secondary/40 p-3"><dt className="text-xs text-muted-foreground">Not on these tracks</dt><dd className="mt-1 text-lg font-bold tabular-nums">{formatSats(engagement.offTrackSats)}</dd><dd className="text-xs text-muted-foreground">{engagement.offTrackZaps} {engagement.offTrackZaps === 1 ? "zap" : "zaps"}</dd></div>
                  </dl>
                  {topTipped && <p className="text-sm text-muted-foreground">Most tipped track: <span className="font-medium text-foreground">{topTipped.track.title}</span> · {formatSats(topTipped.stats.sats)}</p>}
                  <p className="text-xs text-muted-foreground">Off-track zaps are the ones that point at your profile, your notes, or tracks older than the {MAX_ENGAGEMENT_TRACKS} checked here. Sums are exact for receipts that report an amount; a receipt with no amount tag and no readable invoice counts as a zap but adds nothing.</p>
                </div>}
            </Panel>

            <Panel title="Nostr catalog" subtitle="Audio this account published to Nostr relays, grouped by format">
              <div className="mt-5 space-y-4">
                {[
                  { label: "Music", value: catalog.music, icon: Music2, color: "bg-violet-500" },
                  { label: "Podcasts", value: catalog.podcasts, icon: Mic2, color: "bg-fuchsia-500" },
                  { label: "Audiobooks", value: catalog.audiobooks, icon: BookOpen, color: "bg-rose-500" },
                ].map(item => <div key={item.label}>
                  <div className="mb-1.5 flex items-center justify-between text-sm">
                    <span className="flex items-center gap-2"><item.icon className="size-4 text-muted-foreground" aria-hidden="true" />{item.label}</span>
                    <span className="font-medium tabular-nums">{item.value}</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-secondary">
                    <div className={`h-full rounded-full ${item.color}`} style={{ width: `${catalog.total ? Math.max(item.value ? 2 : 0, item.value / catalog.total * 100) : 0}%` }} />
                  </div>
                </div>)}
              </div>
              <p className="mt-5 border-t border-border/60 pt-4 text-xs text-muted-foreground">
                {dashboard.catalog.isLoading ? "Checking the Ostrify catalog relay…"
                  : dashboard.catalog.isError ? "Catalog status is unavailable right now. The numbers above do not depend on it."
                    : catalogIds ? `${dashboard.tracks.filter(track => track.event && catalogIds.has(track.event.id)).length} of ${catalog.total} tracks are in the Ostrify catalog right now.`
                      : "No catalog check was possible."}
              </p>
            </Panel>
          </div>
        </>}
    </section>

    <section aria-labelledby="track-stats-heading" className="space-y-3">
      <div>
        <h2 id="track-stats-heading" className="text-xl font-bold">By Nostr track</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {dashboard.tracks.length > MAX_ENGAGEMENT_TRACKS
            ? `Your ${MAX_ENGAGEMENT_TRACKS} most recent Nostr tracks, newest first, with engagement from ${windowLabel}. Older tracks are not checked to keep relay queries bounded.`
            : `Nostr-published tracks, newest first. Reactions and zaps counted from ${windowLabel}.`}
        </p>
      </div>
      {dashboard.isLoading ? <div className="space-y-2">{Array.from({ length: 5 }, (_, index) => <Skeleton key={index} className="h-14 rounded-lg" />)}</div>
        : !tableTracks.length ? <div className="rounded-xl border border-dashed p-12 text-center">
          <Radio className="mx-auto size-7 text-muted-foreground" aria-hidden="true" />
          <p className="mx-auto mt-3 max-w-sm text-sm text-muted-foreground">
            No audio published to Nostr was found for this account on your read relays. Publish a track, or check Settings to make sure the relays you publish to are also read here. Music that exists only on Wavlake, Tuniverse, or an RSS feed has no Nostr event, so it cannot appear on this page.
          </p>
          {isSelf && <Button asChild className="mt-4"><Link to="/my-uploads">Publish music</Link></Button>}
        </div>
        : <div className="overflow-x-auto rounded-xl border border-border/60 bg-card">
          <table className={`w-full ${catalogIds ? "min-w-[36rem]" : "min-w-[30rem]"} text-sm`}>
            <caption className="sr-only">Nostr-published audio with reactions, zaps, and sats{catalogIds ? ", and Ostrify catalog status" : ""}</caption>
            <thead>
              <tr className="border-b border-border/60 text-xs uppercase tracking-wide text-muted-foreground">
                <th scope="col" className="py-3 pl-4 pr-3 text-left font-semibold">Track</th>
                <th scope="col" className="py-3 pr-3 text-right font-semibold">Reactions</th>
                <th scope="col" className="py-3 pr-3 text-right font-semibold">Zaps</th>
                <th scope="col" className="py-3 pr-3 text-right font-semibold">Sats</th>
                {catalogIds && <th scope="col" className="py-3 pr-4 text-right font-semibold">In catalog</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {tableTracks.map((track, index) => <TrackRow
                key={track.id}
                track={track}
                engagement={engagement?.byEventId[track.event?.id ?? ""] ?? { reactions: 0, zaps: 0, sats: 0 }}
                inCatalog={track.event ? catalogIds?.has(track.event.id) : false}
                showCatalog={!!catalogIds}
                onPlay={() => player.playQueue(tableTracks.slice(index))}
              />)}
            </tbody>
          </table>
        </div>}

      {!dashboard.engagement.isLoading && tableTracks.length > 0 && !tableTracks.some(track => track.event) && <p className="text-xs text-muted-foreground">
        <Activity className="mr-1 inline size-3" aria-hidden="true" />
        None of these items carry a Nostr event, so reactions and zaps cannot be checked for them.
      </p>}
    </section>

    <section aria-labelledby="limits-heading" className="space-y-2 rounded-xl border border-border/60 bg-card p-4 sm:p-5">
      <h2 id="limits-heading" className="text-sm font-semibold">What these numbers are, and aren’t</h2>
      <ul className="list-disc space-y-1.5 pl-5 text-xs text-muted-foreground">
        <li><strong className="font-semibold text-foreground">Nostr only.</strong> Every track, album, reaction, and zap here is tied to a Nostr event this account published. Releases that exist only on Wavlake, Tuniverse, or an RSS feed are left out entirely, even when Ostrify can play them, because there is no Nostr event to count or attach a zap to. Albums are groups of this account’s Nostr tracks sharing an album, not releases from another catalog.</li>
        <li><strong className="font-semibold text-foreground">There are no play counts.</strong> Ostrify keeps listening history in each listener’s browser and never publishes it, so an artist cannot see how many people played a track. Reactions, zaps, and follows are the signals that are public.</li>
        <li><strong className="font-semibold text-foreground">Coverage depends on relays.</strong> Counts reflect what your enabled read relays returned. A relay that was slow or unavailable can leave a number low, and relays may have dropped old events.</li>
        <li><strong className="font-semibold text-foreground">Followers means Ostrify followers.</strong> It counts accounts whose Ostrify follow sets list you, not every Nostr contact list that mentions your pubkey.</li>
        <li><strong className="font-semibold text-foreground">Sats are estimates of what was received.</strong> Wallet services sign zap receipts, so the app sums reported amounts rather than verifying payment itself. Amountless receipts are counted but add nothing.</li>
        <li><strong className="font-semibold text-foreground">The window applies to reactions and zaps only.</strong> Tracks, followers, and catalog status are always current; a 30-day window just narrows which reactions and receipts are counted.</li>
        <li><strong className="font-semibold text-foreground">Catalog status is a snapshot.</strong> “In catalog” means the Ostrify catalog relay returned that event a moment ago. It is not a guarantee the relay will keep it.</li>
      </ul>
    </section>
  </main>;
}
