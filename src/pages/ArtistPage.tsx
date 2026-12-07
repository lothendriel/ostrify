import { useCallback, useEffect, useMemo, useState } from "react";
import { Clock, Music2, Play, Pause, BadgeCheck, Radio, Upload, Copy, Zap } from "lucide-react";
import { Link, useLocation, useParams } from "react-router-dom";
import { nip19 } from "nostr-tools";
import { useSeoMeta } from "@unhead/react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAuthor } from "@/hooks/useAuthor";
import { usePlayer } from "@/hooks/usePlayer";
import { useRadio } from "@/hooks/useRadio";
import { useArtistTracks, groupIntoAlbums } from "@/hooks/useArtistTracks";
import { useNostr } from "@nostrify/react";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { PublishMusicPanel } from "@/components/music/PublishMusicPanel";
import { useQuery } from "@tanstack/react-query";
import { eventToTrack, type Track } from "@/lib/music";
import { isTrackVisibleInOstrify } from "@/lib/musicVisibility";
import { captureDiscoveredAudioEvents } from "@/lib/audioCatalogCapture";
import { genUserName, sanitizeUrl } from "@/lib/sanitize";
import { deriveArtistProfileDetails, formatActiveYears } from "@/lib/artistProfile";
import { TrackList } from "@/components/music/TrackList";
import { FollowButton } from "@/components/music/FollowButton";
import { SharePageButton } from "@/components/music/SharePageButton";
import { ArtistLink } from "@/components/music/ArtistLink";
import { PlayerZapButton } from "@/components/music/PlayerZapButton";
import { useToast } from "@/hooks/useToast";

function PopularTrackRow({ track, index }: { track: Track; index: number }) {
  const player = usePlayer();
  const current = player.current?.id === track.id;
  return <div className="group grid w-full grid-cols-[2.25rem_2.75rem_minmax(0,1fr)_3.5rem] items-center gap-3 rounded-md px-3 py-2 text-left transition-colors hover:bg-white/[0.08] sm:grid-cols-[2.25rem_2.75rem_minmax(0,1fr)_minmax(5rem,0.4fr)_3.5rem]">
    <button type="button" onClick={() => player.playTrack(track)} aria-label={`Play ${track.title}`} className="text-center text-sm tabular-nums text-muted-foreground focus-visible:outline-2 focus-visible:outline-primary group-hover:text-foreground">{current ? <Play className="mx-auto size-4 fill-current text-primary" /> : index + 1}</button>
    <button type="button" onClick={() => player.playTrack(track)} aria-label={`Play ${track.title}`} className="size-11 overflow-hidden rounded bg-secondary focus-visible:outline-2 focus-visible:outline-primary">{sanitizeUrl(track.image) ? <img src={sanitizeUrl(track.image)} alt="" loading="lazy" decoding="async" className="size-full object-cover" /> : <span className="flex size-full items-center justify-center"><Play className="size-4" /></span>}</button>
    <span className="min-w-0"><button type="button" onClick={() => player.playTrack(track)} className="block w-full truncate text-left text-sm font-medium focus-visible:outline-2 focus-visible:outline-primary">{track.title}</button><span className="block truncate text-xs text-muted-foreground"><ArtistLink pubkey={track.pubkey} artistId={track.artistId} artistPubkey={track.artistPubkey} podcastIndexFeedId={track.source === 'podcast-index' && track.kind === 'music' ? track.podcastIndexFeedId : undefined} fallbackName={track.artist || track.album || 'Audio'} isUnverifiedArtist={!!track.event && !!track.artist} className="hover:text-foreground" /></span></span>
    <span className="hidden truncate text-xs text-muted-foreground sm:block">{track.source === 'wavlake' ? 'Wavlake' : track.topics[0] ? `#${track.topics[0]}` : track.kind === 'podcast' ? 'Podcast' : 'Nostr'}</span>
    <span className="flex items-center justify-end gap-1 text-xs tabular-nums text-muted-foreground"><Clock className="size-3.5 sm:hidden" />{track.duration ? `${Math.floor(track.duration / 60)}:${String(Math.floor(track.duration % 60)).padStart(2, '0')}` : '—'}</span>
  </div>;
}

function TrackSections({ tracks, heading, popular = false }: { tracks: Track[]; heading: string; popular?: boolean }) {
  const { albums, singles } = useMemo(() => groupIntoAlbums(tracks), [tracks]);
  const [showAll, setShowAll] = useState(false);
  if (!tracks.length) return null;
  const popularTracks = tracks.slice(0, showAll ? tracks.length : 5);
  return <section className="space-y-5">
    {heading && <div className="flex items-center justify-between gap-3"><h2 className="text-xl font-bold tracking-tight sm:text-2xl">{heading}</h2>{popular && tracks.length > 5 && <button type="button" onClick={() => setShowAll(value => !value)} className="text-xs font-semibold text-muted-foreground hover:text-foreground">{showAll ? 'Show less' : 'See more'}</button>}</div>}
    {popular && <div className="space-y-1">{popularTracks.map((track) => <PopularTrackRow key={track.id} track={track} index={tracks.indexOf(track)} />)}</div>}
    {!popular && <>
      {albums.map((album) => <section key={album.id} id={`album-${album.id}`} className="space-y-3 scroll-mt-4 border-t border-border/80 pt-5">
        <h3 className="text-xl font-semibold tracking-tight">{album.title}</h3>
        <TrackList tracks={album.tracks} />
      </section>)}
      {singles.length > 0 && <section className="space-y-3 border-t border-border/80 pt-5"><h3 className="text-xl font-semibold">{albums.length > 0 ? "Singles and EPs" : "Tracks"}</h3><TrackList tracks={singles} /></section>}
    </>}
  </section>;
}

export function ArtistPage({ pubkey: propPubkey }: { pubkey?: string } = {}) {
  const { nip19: identifier } = useParams<{ nip19: string }>();
  let routePubkey: string | undefined;
  if (identifier) {
    try {
      const decoded = nip19.decode(identifier);
      if (decoded.type === "npub") routePubkey = decoded.data;
      else if (decoded.type === "nprofile") routePubkey = decoded.data.pubkey;
    } catch {
      // Invalid profile identifiers leave this route without a pubkey.
    }
  }
  const pubkey = propPubkey ?? routePubkey;
  if (!pubkey) return <p className="p-6 text-muted-foreground">Artist profile not found.</p>;
  return <ArtistProfile pubkey={pubkey} />;
}

function ArtistProfile({ pubkey }: { pubkey: string }) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const [publishOpen, setPublishOpen] = useState(false);
  const [paymentState, setPaymentState] = useState<"unknown" | "available" | "none">("unknown");
  // Stable callback, so the tip control's effect doesn't re-run on every render.
  const handlePaymentAvailable = useCallback((available: boolean, settled: boolean) => {
    setPaymentState(available ? "available" : settled ? "none" : "unknown");
  }, []);
  const author = useAuthor(pubkey, { persistForPublicArtistPage: true });
  const publisherTrackQuery = useArtistTracks(pubkey);
  const artistTracks = useQuery({
    queryKey: ["artist-identified-tracks", pubkey, user?.pubkey ?? "public"],
    queryFn: async ({ signal }) => {
      const events = await nostr.query([
        { kinds: [31337, 36787, 32123, 30440, 1063, 1], "#p": [pubkey], limit: 200 },
        { kinds: [31337, 36787, 32123, 30440, 1063, 1], "#artist": [nip19.npubEncode(pubkey)], limit: 200 },
        { kinds: [31337, 36787, 32123, 30440, 1063, 1], "#artist_pubkey": [pubkey], limit: 200 },
        { kinds: [31337, 36787, 32123, 30440, 1063, 1], "#artist_npub": [nip19.npubEncode(pubkey)], limit: 200 },
      ], { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
      captureDiscoveredAudioEvents(nostr, events, user?.pubkey);
      const tracks = events.map(eventToTrack).filter((track): track is Track => !!track && track.artistPubkey === pubkey && isTrackVisibleInOstrify(track, user?.pubkey, pubkey));
      return [...new Map(tracks.map((track) => [track.id, track])).values()].sort((a, b) => b.createdAt - a.createdAt);
    },
  });
  const publisherTracks = publisherTrackQuery.data ?? [];
  const metadata = author.data?.metadata;
  const name = metadata?.name || metadata?.display_name || genUserName(pubkey);
  const isThisArtist = (track: Track) => track.artistPubkey === pubkey;
  const artistPublisherTracks = publisherTracks.filter(isThisArtist);
  const otherPublisherTracks = publisherTracks.filter((track) => track.kind === 'music' && !isThisArtist(track));
  const artistPublishedTracks = (artistTracks.data ?? []).filter((track) => track.pubkey !== pubkey && (!track.artistPubkey || track.artistPubkey === pubkey));
  const tracks = [...new Map([...artistPublisherTracks, ...artistPublishedTracks].map((track) => [track.url, track])).values()].filter(track => track.kind !== "music" || isTrackVisibleInOstrify(track, user?.pubkey, pubkey)).sort((a, b) => b.createdAt - a.createdAt);
  const isLoading = publisherTrackQuery.isLoading || artistTracks.isLoading;
  const isError = publisherTrackQuery.isError && artistTracks.isError && !publisherTrackQuery.data && !artistTracks.data;
  const publishedMusicTracks = publisherTracks.filter(track => track.kind === 'music');
  // Treat every playable music item published by this account as part of its station,
  // even when it lacks an explicit artist tag. Explicitly credited tracks remain included too.
  const playableTracks = [...new Map([...tracks, ...publishedMusicTracks].map(track => [track.url, track])).values()];
  const radioTracks = playableTracks.filter(track => track.kind === 'music');
  const featuredTracks = playableTracks;
  const visiblePublishedMusicTracks = publishedMusicTracks.filter(track => isTrackVisibleInOstrify(track, user?.pubkey, pubkey));
  const profileDetails = useMemo(() => deriveArtistProfileDetails(visiblePublishedMusicTracks), [visiblePublishedMusicTracks]);
  const activeYears = formatActiveYears(profileDetails);
  const { albums, singles } = useMemo(() => groupIntoAlbums(visiblePublishedMusicTracks), [visiblePublishedMusicTracks]);
  const player = usePlayer();
  const radio = useRadio();
  const { toast } = useToast();

  const banner = sanitizeUrl(metadata?.banner);
  const picture = sanitizeUrl(metadata?.picture);
  const verified = !!metadata?.nip05;

  useSeoMeta({ title: `${name} — Ostrify` });

  const { hash } = useLocation();
  useEffect(() => {
    if (!hash || isLoading) return;
    try {
      const target = document.getElementById(decodeURIComponent(hash.slice(1)));
      target?.scrollIntoView({ block: 'start' });
    } catch {
      // Ignore malformed fragments.
    }
  }, [hash, isLoading, tracks]);

  const isThisPlaying =
    player.isPlaying && playableTracks.some((t) => t.id === player.current?.id);

  const handlePlayAll = () => {
    if (playableTracks.length === 0) return;
    if (playableTracks.some((t) => t.id === player.current?.id)) {
      player.togglePlay();
    } else {
      player.playQueue(playableTracks, 0);
    }
  };

  const copyNpub = async () => {
    try {
      await navigator.clipboard.writeText(nip19.npubEncode(pubkey));
      toast({ title: "npub copied", description: "This artist’s Nostr public key is ready to paste." });
    } catch {
      toast({ title: "Could not copy npub", description: "Your browser may not allow clipboard access on this page.", variant: "destructive" });
    }
  };

  return (
    <div className="min-h-full w-full pb-10">
      <header className="relative isolate flex min-h-[320px] flex-col justify-start gap-5 overflow-hidden ostrify-profile-hero px-5 pb-7 pt-12 sm:min-h-[340px] sm:flex-row sm:items-end sm:gap-6 sm:px-6 sm:pb-7">
        {banner && <img src={banner} alt="" fetchPriority="high" decoding="async" className="absolute inset-0 z-0 size-full object-cover opacity-40" />}
        <div className="absolute inset-0 z-10 bg-gradient-to-t from-[#15141f]/90 via-[#1c1930]/40 to-black/10" aria-hidden="true" />
        <div className="relative z-20 flex w-full min-w-0 flex-col items-start gap-4 sm:flex-row sm:items-end sm:gap-6">
          <div className="size-36 shrink-0 overflow-hidden rounded-full bg-emerald-950 shadow-2xl ring-1 ring-white/15 sm:size-52">{picture ? <img src={picture} alt={name} fetchPriority="high" decoding="async" className="size-full object-cover" /> : <div className="flex size-full items-center justify-center text-4xl font-bold text-white sm:text-6xl">{name.slice(0, 2).toUpperCase()}</div>}</div>
          <div className="min-w-0 flex-1 pb-1 text-white"><div className="flex items-center gap-1.5 text-sm font-medium">{verified &&             <BadgeCheck aria-label="Nostr profile verification" className="size-4 text-primary" />} Nostr artist & publisher</div><h1 className="mt-1 break-words text-5xl font-extrabold tracking-tight sm:text-7xl lg:text-8xl">{name}</h1><p className="mt-3 text-sm text-white/85">{isLoading ? 'Loading…' : `${publishedMusicTracks.length} published track${publishedMusicTracks.length === 1 ? '' : 's'}`}</p></div>
        </div>
        {user?.pubkey === pubkey && <div className="absolute bottom-4 right-4 z-20 sm:bottom-6 sm:right-6"><Button type="button" aria-label={publishOpen ? "Close publishing" : "Publish"} title={publishOpen ? "Close publishing" : "Publish"} aria-expanded={publishOpen} aria-controls="publish-music-panel" onClick={() => setPublishOpen(open => !open)} className="size-10 rounded-full p-0 shadow-lg sm:h-10 sm:w-auto sm:px-4"><Upload className="size-4" /><span className="hidden sm:inline">{publishOpen ? "Close publishing" : "Publish"}</span></Button></div>}
      </header>
       {user?.pubkey === pubkey && <div id="publish-music-panel" hidden={!publishOpen}><PublishMusicPanel artist={name} artistPubkey={pubkey} /></div>}

      <div className="min-h-[calc(100vh-9rem)] ostrify-profile-body px-4 sm:px-6 lg:px-7">
      <div className="flex flex-wrap items-center gap-4 py-4 sm:py-5">
        <Button
          onClick={handlePlayAll}
          disabled={playableTracks.length === 0}
          size="icon"
          className="size-14 rounded-full bg-primary text-primary-foreground shadow-xl transition-transform hover:scale-105 disabled:opacity-40"
          aria-label={isThisPlaying ? "Pause" : "Play all"}
        >
          {isThisPlaying ? (
            <Pause className="size-7 fill-current" />
          ) : (
            <Play className="size-7 fill-current ml-0.5" />
          )}
        </Button>
        <FollowButton pubkey={pubkey} />
        <PlayerZapButton profilePubkey={pubkey} onProfilePaymentAvailable={handlePaymentAvailable} className="size-10 rounded-full border border-white/15 bg-white/[0.04] hover:bg-white/[0.08]" iconClassName="size-4" />
        {paymentState === "none" && user?.pubkey !== pubkey && (
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                role="img"
                tabIndex={0}
                aria-label="No way to send tips has been published for this artist yet."
                className="relative inline-flex size-10 items-center justify-center rounded-full border border-white/15 bg-white/[0.04] text-white/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Zap className="size-4" aria-hidden="true" />
                <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center">
                  <span className="absolute size-full rounded-full border border-current" />
                  <span className="absolute h-[2px] w-[140%] rotate-45 rounded-full bg-current" />
                </span>
              </span>
            </TooltipTrigger>
            <TooltipContent>No way to send tips has been published for this artist yet.</TooltipContent>
          </Tooltip>
        )}
        <SharePageButton title={name} pagePath={`/artist/${nip19.npubEncode(pubkey)}`} pageType="artist" referenceTags={[["p", pubkey]]} />
        <Button type="button" variant="outline" size="icon" aria-label="Copy npub" title="Copy npub" className="rounded-full" onClick={() => void copyNpub()}>
          <Copy className="size-4" />
        </Button>
        <Button
          type="button"
          variant="outline"
          className="rounded-full gap-2"
          disabled={radioTracks.length === 0}
          onClick={() => radio.startArtistRadio(pubkey, radioTracks)}
        >
          <Radio className="size-4" /> Start artist radio
        </Button>
      </div>

      {metadata?.about && <p className="mb-3 max-w-4xl whitespace-pre-wrap break-words text-sm leading-5 text-muted-foreground">{metadata.about.trim().replace(/\n[ \t]*\n+/g, '\n')}</p>}
      {(profileDetails.genres.length > 0 || activeYears) && <dl className="mb-5 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
        {activeYears && <div className="flex items-baseline gap-2"><dt className="text-muted-foreground">Active</dt><dd className="font-medium tabular-nums">{activeYears}</dd></div>}
        {profileDetails.genres.length > 0 && <div className="flex flex-wrap items-baseline gap-2"><dt className="text-muted-foreground">Genres</dt><dd className="flex flex-wrap gap-2">{profileDetails.genres.map(genre => <span key={genre} className="rounded-full bg-white/10 px-2.5 py-0.5 text-xs font-medium capitalize">{genre}</span>)}</dd></div>}
      </dl>}
        {isLoading && tracks.length === 0 ? <div className="space-y-2 pb-6">{Array.from({ length: 6 }, (_, index) => <div key={index} className="flex items-center gap-3 px-3 py-2"><Skeleton className="size-10 rounded-md" /><div className="flex-1 space-y-2"><Skeleton className="h-4 w-1/3" /><Skeleton className="h-3 w-1/4" /></div></div>)}</div> : isError ? <div role="alert" className="rounded-lg border border-dashed border-white/15 px-6 py-12 text-center"><p className="mx-auto max-w-sm text-sm text-muted-foreground">Couldn’t load this publisher’s audio from your configured read relays. Check relay settings and try again.</p><Button type="button" variant="outline" className="mt-4" onClick={() => { void publisherTrackQuery.refetch(); void artistTracks.refetch(); }}>Try again</Button></div> : tracks.length === 0 && publishedMusicTracks.length === 0 ? <div className="rounded-lg border border-dashed border-white/15 px-6 py-12 text-center"><p className="mx-auto max-w-sm text-sm text-muted-foreground">No music found for this artist yet. The publisher may use event kinds or relays that Ostrify isn’t currently reading.</p></div> : <>
        {featuredTracks.length > 0 && <div className="space-y-6 pb-5"><TrackSections tracks={featuredTracks} heading="Popular" popular /></div>}
        {albums.length > 0 && <section className="space-y-4 border-t border-border/80 py-5"><div className="flex items-center justify-between"><h2 className="text-xl font-bold tracking-tight sm:text-2xl">Discography</h2><span className="text-xs text-muted-foreground">{albums.length} releases</span></div><div className="mb-3 flex flex-wrap gap-2 text-xs">{['Popular releases', 'Albums', 'Singles and EPs', 'Compilations'].map((label, index) => <span key={label} className={index === 0 ? 'rounded-full bg-white px-3 py-2 font-medium text-black' : 'rounded-full bg-white/10 px-3 py-2 text-muted-foreground'}>{label}</span>)}</div><div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">{albums.map(album => <Link key={album.id} to={`/artist/${nip19.npubEncode(pubkey)}/album?title=${encodeURIComponent(album.title ?? '')}${album.id.startsWith('id:') ? `&albumId=${encodeURIComponent(album.id.slice(3))}` : ''}`} className="group min-w-0 rounded-lg bg-white/[0.04] p-3 transition-colors hover:bg-white/[0.1] focus-visible:outline-2 focus-visible:outline-primary"><div className="aspect-square overflow-hidden rounded-md bg-secondary">{sanitizeUrl(album.image) ? <img src={sanitizeUrl(album.image)} alt="" loading="lazy" decoding="async" className="size-full object-cover transition-transform group-hover:scale-[1.02]" /> : <div className="flex size-full items-center justify-center bg-gradient-to-br from-emerald-900 to-slate-800"><Music2 className="size-10 text-white/70" /></div>}</div><h3 className="mt-3 truncate text-sm font-semibold group-hover:underline">{album.title}</h3><p className="mt-1 truncate text-xs text-muted-foreground">{Math.max(...album.tracks.map(track => track.createdAt)) > 0 ? new Date(Math.max(...album.tracks.map(track => track.createdAt)) * 1000).getFullYear() : 'Nostr'} · {album.tracks.length} {album.tracks.length === 1 ? 'track' : 'tracks'}</p></Link>)}</div></section>}
        {singles.length > 0 && <section className="space-y-4 border-t border-border/80 py-5"><h2 className="text-xl font-bold tracking-tight sm:text-2xl">Singles and EPs</h2><TrackList tracks={singles} /></section>}
        {artistPublisherTracks.length > 0 && <section className="space-y-4 border-t border-border/80 py-5"><h2 className="text-xl font-bold tracking-tight sm:text-2xl">All tracks</h2><TrackList tracks={artistPublisherTracks} /></section>}
        {otherPublisherTracks.length > 0 && <section className="space-y-4 border-t border-border/80 py-5"><h2 className="text-xl font-bold tracking-tight sm:text-2xl">Other music published by this account</h2><p className="text-sm text-muted-foreground">These tracks are published by this account but credited to a different artist.</p><TrackList tracks={otherPublisherTracks} /></section>}
        {artistPublisherTracks.length === 0 && publishedMusicTracks.length > 0 && <section className="space-y-4 border-t border-border/80 py-5"><h2 className="text-xl font-bold tracking-tight sm:text-2xl">Publisher tracks</h2><TrackList tracks={publishedMusicTracks} /></section>}
      </>}
      </div>
    </div>
  );
}
