import { useMemo, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { useSeoMeta } from "@unhead/react";
import { nip19 } from "nostr-tools";
import { BookOpen, ExternalLink, Globe2, Languages, MapPin, Music2, Pause, Play, Radio, Signal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { TrackRow } from "@/components/music/TrackRow";
import { PageStatusBadge, type PageStatusIssue } from "@/components/music/PageStatusBadge";
import { TrackArtwork } from "@/components/music/TrackArtwork";
import { SyncedLyrics } from "@/components/music/SyncedLyrics";
import { useLyrics } from "@/hooks/useLyrics";
import { ArtistLink } from "@/components/music/ArtistLink";
import { LikeButton, PodcastEpisodeSaveButton } from "@/components/music/LikeButton";
import { AddToPlaylistMenu } from "@/components/music/AddToPlaylistMenu";
import { QueueActionsMenu } from "@/components/music/QueueActionsMenu";
import { ShareTrackButton } from "@/components/music/ShareTrackButton";
import { EmbedButton } from "@/components/music/EmbedButton";
import { EMBED_TRACK_HEIGHT, embedTrackUrl } from "@/lib/embed";
import { RadioFavoriteButton } from "@/components/music/NowPlaying";
import { PlayerZapButton } from "@/components/music/PlayerZapButton";
import { usePlayer } from "@/hooks/usePlayer";
import { useTracksByIds } from "@/hooks/useTracksByIds";
import { useLibriVoxBook } from "@/hooks/useLibriVox";
import { useGutenbergAudiobook } from "@/hooks/useGutenbergAudiobooks";
import { fetchPodcastIndexEpisodes, fountainTrackUrl, useFountainRssEpisodes, useFountainShow, usePodcastIndexEpisodes, usePodcastIndexFeed } from "@/hooks/usePodcasts";
import { fetchWavlakeTrack, wavlakeTrackUrl } from "@/hooks/useWavlake";
import { AUDIO_EXT_RE, cleanPodcastGuid, fountainShowGuid, formatDuration, sanitizeAudioFallbacks, type Track } from "@/lib/music";
import { sanitizeUrl } from "@/lib/sanitize";
import { DROPS_MUSIC_RELAY } from "@/lib/sources";
import { decodeAudioDetailFallback, formatPlaybackTimestamp, parseAudioStart } from "@/lib/audioDetail";
import { playTrackFrom } from "@/lib/queue";
import { fetchRadioStationDetails, RADIO_STATION_ID } from "@/lib/radio";

function resolveTuneStrId(id: string): string {
  if (id.startsWith("tunestr:n94:")) return id.slice("tunestr:n94:".length);
  if (/^tunestr:[0-9a-f]{64}$/i.test(id)) return id.slice("tunestr:".length);
  const coordinate = /^tunestr:([0-9a-f]{64}):(.+)$/i.exec(id);
  return coordinate ? `30311:${coordinate[1].toLowerCase()}:${coordinate[2]}` : id;
}

function isTuneStrReference(id: string): boolean {
  return id.startsWith("tunestr:n94:") || /^tunestr:[0-9a-f]{64}(?::.+)?$/i.test(id);
}

function decodeAudioId(value: string): string | undefined {
  // URLSearchParams already decodes once; decoding again can corrupt IDs that
  // intentionally contain percent-encoded source identifiers.
  return value.length <= 2048 ? value : undefined;
}

/** A readable title from an audio file URL, used when a link carries no title of its own. */
function titleFromAudioUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const name = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '');
    const base = name.replace(/\.[a-z0-9]{1,8}$/i, '').replace(/[-_+]+/g, ' ').trim();
    return base && base.length <= 500 ? base : undefined;
  } catch {
    return undefined;
  }
}

/** True when an identifier is itself a playable audio URL rather than a track or catalog id. */
function isAudioFileUrl(value: string): boolean {
  return /^https:\/\//i.test(value) && (AUDIO_EXT_RE.test(value) || /\.m3u8(?:[?#].*)?$/i.test(value));
}

function parseAudiobookChapter(id: string, source: "librivox" | "gutenberg") {
  const prefix = `${source}:`;
  if (!id.startsWith(prefix)) return undefined;
  const rest = id.slice(prefix.length);
  const separator = rest.indexOf(":");
  const catalogId = separator < 0 ? rest : rest.slice(0, separator);
  const fileName = separator < 0 ? undefined : rest.slice(separator + 1);
  if (!/^[a-z0-9][a-z0-9_-]{0,159}$/i.test(catalogId) || (separator >= 0 && (!fileName || fileName.length > 512))) return undefined;
  return { catalogId, fileName, isBookLink: separator < 0 };
}

function parseFountainRssId(id: string): { feedGuid: string; expectedId: string } | undefined {
  if (!id.startsWith("fountain-rss:")) return undefined;
  const value = id.slice("fountain-rss:".length);
  const knownPrefix = value.startsWith("fountain:show:id:") ? "fountain:show:id:" : value.startsWith("fountain:") ? "fountain:" : undefined;
  if (!knownPrefix) return undefined;
  const separator = value.indexOf(":", knownPrefix.length);
  if (separator < 0) return undefined;
  const feedGuid = value.slice(knownPrefix.length, separator);
  let episodeGuid: string;
  try {
    episodeGuid = decodeURIComponent(value.slice(separator + 1));
  } catch {
    return undefined;
  }
  if (!feedGuid || feedGuid.length > 512 || !episodeGuid || episodeGuid.length > 512) return undefined;
  const rawShowId = `${knownPrefix}${feedGuid}`;
  return { feedGuid, expectedId: `fountain-rss:${rawShowId}:${encodeURIComponent(episodeGuid)}` };
}

function parsePodcastIndexFallback(id: string): { episodeId?: number; feedUrl?: string; publishedAt?: number; title?: string } | undefined {
  const episodeMatch = /^podcast-index:episode:id:(\d{1,12})$/.exec(id);
  if (episodeMatch) return { episodeId: Number(episodeMatch[1]) };
  const value = id.slice("podcast-index:".length);
  const prefixMatch = /^(https:\/\/[^:]+(?::\d+)?\/.*):(\d{1,12}):(.*)$/s.exec(value);
  if (!prefixMatch) return undefined;
  const feedUrl = sanitizeUrl(prefixMatch[1]);
  const publishedAt = Number(prefixMatch[2]);
  const title = prefixMatch[3];
  if (!feedUrl || !Number.isFinite(publishedAt) || !title) return undefined;
  return { feedUrl, publishedAt, title };
}

function sourceLabel(track: Track): string {
  if (track.source === "wavlake") return "Wavlake";
  if (track.source === "librivox") return "LibriVox";
  if (track.source === "gutenberg") return "Project Gutenberg Open Audiobook Collection";
  if (track.source === "tunestr") return "TuneStr";
  if (track.source === "fountain") return "Fountain";
  if (track.source === "podcast-index") return "Podcast Index";
  if (track.source === "radio-browser") return "Live radio";
  if (track.kind === "podcast") return "Nostr podcast";
  if (track.kind === "audiobook") return "Audiobook";
  return "Nostr music";
}

function sourceHref(track: Track, bookId?: string): string | undefined {
  if (track.event) {
    try {
      const identifier = track.event.tags.find(([name]) => name === "d")?.[1];
      const encoded = track.event.kind >= 30000 && track.event.kind < 40000 && identifier
        ? nip19.naddrEncode({ identifier, pubkey: track.event.pubkey, kind: track.event.kind })
        : nip19.neventEncode({ id: track.event.id, author: track.event.pubkey, kind: track.event.kind });
      return `https://njump.me/${encoded}`;
    } catch {
      return undefined;
    }
  }
  const wavlake = wavlakeTrackUrl(track.id);
  if (wavlake) return wavlake;
  const fountain = fountainTrackUrl(track.id);
  if (fountain) return fountain;
  if (bookId) return `https://archive.org/details/${encodeURIComponent(bookId)}`;
  return undefined;
}

export default function AudioDetailPage() {
  const [searchParams] = useSearchParams();
  // `?t=` links (for example from a lyrics search) point at a moment in the audio. Opening the
  // page only shows that moment; nothing plays until the user asks.
  const requestedStart = parseAudioStart(searchParams.get("t"));
  const compressedFallback = useMemo(() => decodeAudioDetailFallback(searchParams.get("fallback")), [searchParams]);
  const radioIdParam = searchParams.get("radio");
  const legacyRadioId = /^radio-browser:([\da-f-]{36})$/i.exec(searchParams.get("track") ?? "")?.[1];
  const requestedRadioId = radioIdParam ?? (searchParams.get("source") === "radio-browser" ? legacyRadioId : undefined);
  const radioId = requestedRadioId && RADIO_STATION_ID.test(requestedRadioId) ? requestedRadioId.toLowerCase() : undefined;
  const radioStation = useQuery({
    queryKey: ["radio-browser", "station", radioId],
    enabled: !!radioId,
    queryFn: async ({ signal }) => (await fetchRadioStationDetails(radioId!, signal)) ?? null,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
  const rawId = radioId ? `radio-browser:${radioId}` : searchParams.get("track") ?? compressedFallback?.id ?? "";
  const trackId = decodeAudioId(rawId)?.trim() ?? "";
  const sharedTrack = useMemo<Track | undefined>(() => {
    if (compressedFallback?.id === trackId) return compressedFallback;
    if (!trackId) return undefined;
    const urlParam = searchParams.get("url");
    // Older links use the audio file URL itself as the identifier, with no separate `url` parameter.
    const idIsAudioUrl = urlParam === null && isAudioFileUrl(trackId);
    if (urlParam === null && !idIsAudioUrl) return undefined;
    const url = sanitizeUrl(urlParam ?? trackId);
    // A derived title and default kind are only assumed for an id that is itself an audio file.
    const title = searchParams.get("title")?.trim() || (idIsAudioUrl ? titleFromAudioUrl(url) : undefined);
    const kind = searchParams.get("kind") ?? (idIsAudioUrl ? "music" : undefined);
    if (!url || url.length > 2048 || !title || title.length > 500 || !["music", "podcast", "audiobook"].includes(kind ?? "")) return undefined;
    const durationValue = Number(searchParams.get("duration"));
    const duration = Number.isFinite(durationValue) && durationValue > 0 ? durationValue : undefined;
    const sourceValue = searchParams.get("source");
    const source = sourceValue === "radio-browser" && /^radio-browser:[\da-f-]{36}$/i.test(trackId)
      ? "radio-browser"
      : ["wavlake", "librivox", "gutenberg", "tunestr", "fountain", "podcast-index"].includes(sourceValue ?? "") ? sourceValue as Track["source"] : undefined;
    const rawEventKind = searchParams.get("eventKind");
    const eventKindValue = rawEventKind ? Number(rawEventKind) : NaN;
    const eventKind = Number.isInteger(eventKindValue) && [1, 54, 1063, 1053, 31337, 36787, 32123, 30440, 30311].includes(eventKindValue) ? eventKindValue : undefined;
    const createdAtValue = Number(searchParams.get("createdAt"));
    return {
      id: trackId,
      source,
      eventKind,
      artistId: searchParams.get("artistId")?.slice(0, 100) || undefined,
      podcastIndexFeedId: source === 'podcast-index' && kind === 'music' && /^[1-9]\d{0,11}$/.test(searchParams.get('podcastIndexFeedId') ?? '') ? Number(searchParams.get('podcastIndexFeedId')) : undefined,
      artistPubkey: /^[0-9a-f]{64}$/i.test(searchParams.get("artistPubkey") ?? "") ? searchParams.get("artistPubkey")!.toLowerCase() : undefined,
      showId: searchParams.get("showId")?.slice(0, 256) || undefined,
      podcastGuid: cleanPodcastGuid(searchParams.get("podcastGuid") ?? undefined),
      episodeGuid: cleanPodcastGuid(searchParams.get("episodeGuid") ?? undefined),
      url,
      fallbackUrls: sanitizeAudioFallbacks(searchParams.getAll("audioFallback"), url),
      mimeType: source === "radio-browser" && searchParams.get("mimeType") === "application/vnd.apple.mpegurl" ? "application/vnd.apple.mpegurl" : undefined,
      title,
      artist: searchParams.get("artist")?.slice(0, 300) || undefined,
      album: searchParams.get("album")?.slice(0, 300) || undefined,
      image: sanitizeUrl(searchParams.get("image")),
      duration,
      kind: kind as Track["kind"],
      pubkey: /^[0-9a-f]{64}$/i.test(searchParams.get("pubkey") ?? "") ? searchParams.get("pubkey")!.toLowerCase() : "",
      topics: (searchParams.get("topics") ?? "").slice(0, 700).split(",").filter(topic => /^[a-z0-9_-]{1,50}$/i.test(topic)).slice(0, 12),
      createdAt: Number.isFinite(createdAtValue) && createdAtValue > 0 ? createdAtValue : 0,
    } satisfies Track;
  }, [trackId, searchParams, compressedFallback]);
  const nostrLookupId = useMemo(() => resolveTuneStrId(trackId), [trackId]);
  const fallbackEventKind = sharedTrack?.eventKind ?? (trackId.startsWith("tunestr:n94:") ? 1053 : undefined);
  const librivoxChapter = useMemo(() => parseAudiobookChapter(trackId, "librivox"), [trackId]);
  const gutenbergChapter = useMemo(() => parseAudiobookChapter(trackId, "gutenberg"), [trackId]);
  const fountainRss = useMemo(() => parseFountainRssId(trackId), [trackId]);
  const podcastIndexFallback = useMemo(() => parsePodcastIndexFallback(trackId), [trackId]);
  const unsupportedExternalId = !sharedTrack && ((trackId.startsWith("podcast-index:") && !podcastIndexFallback) || (trackId.startsWith("fountain-rss:") && !fountainRss) || (trackId.startsWith("gutenberg:") && !gutenbergChapter) || (trackId.startsWith("librivox:") && !librivoxChapter) || (trackId.startsWith("tunestr:") && !isTuneStrReference(trackId)));
  // A link may carry both a Nostr reference and the playable URL, so a pruned event still opens the track.
  const nostrReference = /^[0-9a-f]{64}$/i.test(trackId) || /^\d{1,5}:[0-9a-f]{64}:.+/i.test(trackId);
  const directLookup = useTracksByIds(
    trackId && nostrReference && !radioId && !librivoxChapter && !gutenbergChapter && !fountainRss && !podcastIndexFallback && !unsupportedExternalId ? [nostrLookupId] : undefined,
    true,
    [DROPS_MUSIC_RELAY],
  );
  const librivoxBook = useLibriVoxBook(librivoxChapter?.catalogId);
  const gutenbergBook = useGutenbergAudiobook(gutenbergChapter?.catalogId);
  const fountainShow = useFountainShow(fountainRss?.feedGuid);
  const fountainEpisodes = useFountainRssEpisodes(fountainShow.data);
  const podcastIndexShow = usePodcastIndexFeed(podcastIndexFallback?.episodeId ? undefined : podcastIndexFallback?.feedUrl);
  const podcastIndexEpisodes = usePodcastIndexEpisodes(
    undefined,
    podcastIndexFallback?.episodeId ? undefined : podcastIndexFallback?.feedUrl,
    podcastIndexFallback?.title,
    !!podcastIndexFallback?.feedUrl && !podcastIndexFallback.episodeId,
    podcastIndexShow.data?.lightningAddress,
  );
  const podcastIndexEpisode = useQuery({
    queryKey: ["podcast-index", "episode-detail", podcastIndexFallback?.episodeId ?? 0],
    enabled: !!podcastIndexFallback?.episodeId,
    queryFn: ({ signal }) => fetchPodcastIndexEpisodes(podcastIndexFallback?.episodeId ?? 0, signal),
  });
  const player = usePlayer();

  // Wavlake links are always looked up, even when they carry a playable URL, so the page gets the full
  // catalog record (artwork, album, artist link). The shared URL is only the fallback if the lookup fails.
  const wavlakeTrackId = /^wavlake:([0-9a-f-]{36})$/i.exec(trackId)?.[1];
  const wavlakeDetailQuery = useQuery({
    queryKey: ["wavlake", "track-detail", wavlakeTrackId ?? ""],
    enabled: !!wavlakeTrackId,
    queryFn: ({ signal }) => fetchWavlakeTrack(wavlakeTrackId!, signal),
    staleTime: 5 * 60 * 1000,
  });
  const book = librivoxChapter ? librivoxBook.data : gutenbergChapter ? gutenbergBook.data : undefined;
  const chapter = librivoxChapter?.fileName || gutenbergChapter?.fileName ? book?.chapters.find(item => item.id === trackId) : undefined;
  const bookTrack: Track | undefined = book && (librivoxChapter?.isBookLink || gutenbergChapter?.isBookLink) && book.chapters[0] ? {
    ...book.chapters[0],
    id: trackId,
    title: book.title,
    artist: book.author,
    album: book.title,
    duration: book.duration,
  } : undefined;
  const fallbackEpisode = fountainRss
    ? fountainEpisodes.data?.find(item => item.id === fountainRss.expectedId)
    : podcastIndexFallback?.episodeId
      ? podcastIndexEpisode.data ?? undefined
      : podcastIndexFallback?.title && podcastIndexFallback.publishedAt !== undefined
        ? podcastIndexEpisodes.data?.find(item => item.title === podcastIndexFallback.title && Math.abs(item.createdAt - (podcastIndexFallback.publishedAt ?? 0)) <= 2) ?? podcastIndexEpisode.data ?? undefined
        : undefined;
  const podcastShowId = podcastIndexFallback?.episodeId ? podcastIndexEpisode.data?.showId : undefined;
  const nostrTrack = directLookup.data?.tracks.find(item => item.id.toLowerCase() === nostrLookupId.toLowerCase()) ?? directLookup.data?.tracks[0];
  // A Wavlake link that carries only a track id (release notifications) is opened by the catalog lookup alone.
  const resolvedTrack = radioStation.data?.track ?? chapter ?? bookTrack ?? (!radioId && !librivoxChapter && !gutenbergChapter && !fountainRss && !podcastIndexFallback && !unsupportedExternalId ? nostrTrack : undefined) ?? fallbackEpisode ?? sharedTrack ?? wavlakeDetailQuery.data ?? undefined;
  const tuneStrEventKind = resolvedTrack?.event?.kind ?? (trackId.startsWith("tunestr:n94:") ? 1053 : undefined);
  const trackWithFallbackPublisher = resolvedTrack;
  const fallbackArtistPubkey = searchParams.get("artistPubkey");
  const trackWithFallbackArtist = trackWithFallbackPublisher && fallbackArtistPubkey && !trackWithFallbackPublisher.artistPubkey && /^[0-9a-f]{64}$/i.test(fallbackArtistPubkey) ? { ...trackWithFallbackPublisher, artistPubkey: fallbackArtistPubkey.toLowerCase() } : trackWithFallbackPublisher;
  const trackWithPodcastShowBase = trackWithFallbackArtist && trackWithFallbackArtist.kind === "podcast" && !trackWithFallbackArtist.showId && podcastShowId ? { ...trackWithFallbackArtist, showId: podcastShowId } : trackWithFallbackArtist;
  const trackWithPodcastShow = trackWithPodcastShowBase && (tuneStrEventKind ?? fallbackEventKind) && !trackWithPodcastShowBase.eventKind ? { ...trackWithPodcastShowBase, eventKind: tuneStrEventKind ?? fallbackEventKind } : trackWithPodcastShowBase;
  const detailLoadError = (!!radioId && radioStation.isError) || (!!librivoxChapter && !librivoxBook.data && librivoxBook.isError) || (!!gutenbergChapter && !gutenbergBook.data && gutenbergBook.isError) ||
    (!!fountainRss && (fountainShow.isError || fountainEpisodes.isError) && !fallbackEpisode) ||
    (!!podcastIndexFallback && (podcastIndexFallback.episodeId ? podcastIndexEpisode.isError : podcastIndexEpisodes.isError) && !fallbackEpisode) ||
    (!!wavlakeTrackId && wavlakeDetailQuery.isError && !trackWithPodcastShow) ||
    (!radioId && !sharedTrack && !unsupportedExternalId && !librivoxChapter && !gutenbergChapter && !fountainRss && !podcastIndexFallback && directLookup.isError);
  // A Wavlake link waits for its catalog record while the lookup runs; a finished lookup that found
  // nothing falls back to the link's shared URL (below), so the page never waits forever.
  const wavlakeWaiting = !!wavlakeTrackId && wavlakeDetailQuery.isLoading && !wavlakeDetailQuery.data;
  const isLoading = trackId.length > 0 && !unsupportedExternalId && (wavlakeWaiting || (!trackWithPodcastShow && !wavlakeDetailQuery.data && (
    (!!radioId && radioStation.isLoading) || (!!librivoxChapter && !librivoxBook.data && librivoxBook.isLoading) || (!!gutenbergChapter && !gutenbergBook.data && gutenbergBook.isLoading) ||
    (!!fountainRss && !fallbackEpisode && (fountainShow.isLoading || fountainEpisodes.isLoading)) ||
    (!!podcastIndexFallback && !fallbackEpisode && (podcastIndexFallback.episodeId ? podcastIndexEpisode.isLoading : podcastIndexEpisodes.isLoading)) ||
    (!radioId && !librivoxChapter && !gutenbergChapter && !fountainRss && !podcastIndexFallback && directLookup.isLoading)
  )));

  useSeoMeta({ title: trackWithPodcastShow ? `${trackWithPodcastShow.title} — Ostrify` : "Audio — Ostrify" });
  // Hooks must run before the early returns below. Lyrics are fetched only for the loaded track.
  const lyricsTrack = trackWithPodcastShow?.id === trackId && trackWithPodcastShow.url ? trackWithPodcastShow : undefined;
  const lyrics = useLyrics(lyricsTrack && (lyricsTrack.kind === "music" || lyricsTrack.kind === "podcast") ? lyricsTrack : undefined);

  if (!trackId) return <div className="p-6"><h1 className="text-2xl font-bold">Audio item not found</h1><p className="mt-2 text-muted-foreground">This link is missing its track identifier.</p></div>;

  if (isLoading) return <div className="space-y-5 p-4 sm:p-6"><Skeleton className="h-72 rounded-xl" /><Skeleton className="h-24 rounded-xl" /></div>;
  if (!trackWithPodcastShow && radioId) return <div className="space-y-3 p-6"><h1 className="text-2xl font-bold">{detailLoadError ? "Couldn’t load this station" : "Station unavailable"}</h1><PageStatusBadge issues={detailLoadError ? [{ label: "The Radio Browser directory couldn't be reached" }] : []} onRetry={() => radioStation.refetch()} isRetrying={radioStation.isFetching} /><p className="max-w-xl text-sm text-muted-foreground">{detailLoadError ? "The Radio Browser directory could not be reached." : "This station may have been removed or no longer has a secure stream."}</p><Link to="/radio" className="text-sm font-semibold text-primary underline">Browse radio stations</Link></div>;
  if (!trackWithPodcastShow) {
    const retryDetail = () => Promise.all([
      directLookup.refetch(),
      librivoxBook.refetch(),
      gutenbergBook.refetch(),
      fountainShow.refetch(),
      fountainEpisodes.refetch(),
      podcastIndexShow.refetch(),
      podcastIndexEpisodes.refetch(),
      podcastIndexEpisode.refetch(),
    ]);
    return <div className="space-y-3 p-6"><h1 className="text-2xl font-bold">{detailLoadError ? "Couldn’t load this audio" : "Audio item unavailable"}</h1><PageStatusBadge showRelaySettingsLink issues={detailLoadError ? [{ label: "This audio item couldn't be loaded from the available sources" }] : []} onRetry={retryDetail} isRetrying={directLookup.isFetching || librivoxBook.isFetching || gutenbergBook.isFetching || fountainShow.isFetching || fountainEpisodes.isFetching || podcastIndexShow.isFetching || podcastIndexEpisodes.isFetching || podcastIndexEpisode.isFetching} /><p className="max-w-xl text-sm text-muted-foreground">{detailLoadError ? "The source may be temporarily unavailable. You can also open the item from its original list." : <>This item is no longer available from the selected relays or catalog. It may have been removed, or your current sources may not include it. <strong className="font-semibold text-foreground">The relay hosting the track may not have responded.</strong></>}</p>{unsupportedExternalId && <p className="text-sm text-muted-foreground">This external podcast link doesn’t contain a supported episode identifier.</p>}<Link to="/music" className="text-sm font-semibold text-primary underline">Explore music</Link></div>;
  }

  // A loaded Wavlake catalog record is richer than a link's own fields, so it wins; the link's playable
  // URL is the fallback when the catalog did not answer.
  const track = wavlakeDetailQuery.data ?? trackWithPodcastShow;
  const isCurrent = player.current?.id === track.id;
  const isPlaying = isCurrent && player.isPlaying;
  const isLiveRadio = track.source === "radio-browser";
  // A start position plays this track from that moment. The rest of the queue is kept, as with Play.
  const playFrom = (seconds: number) => {
    if (isLiveRadio) player.playStation(track);
    else playTrackFrom(player, track, seconds);
  };
  const source = sourceLabel(track);
  const externalSource = sourceHref(track, book?.catalogId);
  const bookLink = librivoxChapter?.isBookLink || gutenbergChapter?.isBookLink;
  const fountainGuid = track.kind === "podcast" ? fountainShowGuid(track.showId) : undefined;
  const podcastIndexShowId = track.kind === "podcast" && track.showId && /^podcast-index:\d{1,12}$/.test(track.showId) ? track.showId : undefined;
  const shareTrack: Track = { ...track, eventKind: track.event?.kind ?? track.eventKind ?? tuneStrEventKind };
  const artist: ReactNode = fountainGuid
    ? <Link to={`/podcasts/fountain/${encodeURIComponent(fountainGuid)}`} className="hover:underline">{track.artist || "Podcast show"}</Link>
    : podcastIndexShowId
      ? <Link to={`/podcasts?source=directory&show=${encodeURIComponent(podcastIndexShowId)}`} className="hover:underline">{track.artist || "Podcast show"}</Link>
      : track.kind === 'podcast' && /^[0-9a-f]{64}$/i.test(track.pubkey)
        ? <Link to={`/podcasts/show/${track.pubkey.toLowerCase()}`} className="hover:underline">{track.artist || 'Podcast show'}</Link>
        : <ArtistLink pubkey={track.pubkey} artistId={track.artistId} artistPubkey={track.artistPubkey} podcastIndexFeedId={track.source === 'podcast-index' && track.kind === 'music' ? track.podcastIndexFeedId : undefined} podcastIndexEpisodeId={track.source === 'podcast-index' && track.kind === 'music' && !track.podcastIndexFeedId ? track.podcastIndexEpisodeId ?? Number(/^podcast-index:episode:id:([1-9]\d{0,11})$/.exec(track.id)?.[1]) : undefined} fallbackName={track.artist} isUnverifiedArtist={!!track.event && !!track.artist} />;
  const sourceIcon = track.source === "radio-browser" || track.kind === "podcast" ? Radio : track.kind === "audiobook" ? BookOpen : Music2;
  const SourceIcon = sourceIcon;
  const trackArtwork = <TrackArtwork track={track} className="aspect-square w-full max-w-48 shadow-lg sm:max-w-56" rounded="rounded-xl" priority />;
  const hasBookDetail = !!(librivoxChapter?.fileName || gutenbergChapter?.fileName);
  const pageDescription = track.source === "radio-browser"
    ? "A live radio station available in Ostrify."
    : track.kind === "audiobook"
    ? track.album ? `From ${track.album}.` : "An audiobook recording in your Ostrify library."
    : track.kind === "podcast"
      ? track.album ? `Part of ${track.album}.` : "A podcast episode available in Ostrify."
      : track.album ? `From the album ${track.album}.` : "A music track available in Ostrify.";
  const releaseLabel = track.kind === "audiobook" ? "Audiobook" : track.kind === "podcast" ? "Podcast" : track.album ? "Album" : undefined;
  const pageIssues: PageStatusIssue[] = [
    ...(radioStation.isError ? [{ label: "More station details couldn't be loaded" }] : []),
  ];

  return <main className="space-y-6 p-4 sm:p-6">
    <header className="flex min-w-0 flex-col gap-5 ostrify-detail-hero rounded-2xl p-5 sm:flex-row sm:items-end sm:p-8">
      {trackArtwork}
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-brand-violet"><SourceIcon className="size-4" aria-hidden="true" />{source}</p>
        <h1 className="mt-3 break-words text-3xl font-bold tracking-tight sm:text-5xl">{track.title}</h1>
        <p className="mt-3 text-lg text-muted-foreground">{artist || "Unknown artist"}</p>
        <p className="mt-3 text-sm text-muted-foreground">{pageDescription}</p>
        <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-sm text-muted-foreground">
          {releaseLabel && <span>{releaseLabel}{track.album ? ` · ${track.album}` : ""}</span>}
          {track.duration && <span>{formatDuration(track.duration)}</span>}
          {track.createdAt > 0 && <time dateTime={new Date(track.createdAt * 1000).toISOString()}>{new Date(track.createdAt * 1000).toLocaleDateString()}</time>}
        </div>
      </div>
    </header>

    <PageStatusBadge issues={pageIssues} onRetry={() => radioStation.refetch()} isRetrying={radioStation.isFetching} />

    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" className="rounded-full" onClick={() => isCurrent ? player.togglePlay() : isLiveRadio ? player.playStation(track) : player.playTrack(track)}><span className="mr-2">{isPlaying ? <Pause className="size-4 fill-current" /> : <Play className="size-4 fill-current" />}</span>{isPlaying ? "Pause" : "Play"}</Button>
      {requestedStart !== undefined && !isLiveRadio && <Button type="button" variant="outline" className="rounded-full" onClick={() => playFrom(requestedStart)}><span className="mr-2"><Play className="size-4 fill-current" aria-hidden="true" /></span>Play from {formatPlaybackTimestamp(requestedStart)}</Button>}
      {track.source === "radio-browser" && <RadioFavoriteButton track={track} station={radioStation.data?.station} className="size-10" iconClassName="size-5" />}
      {track.kind === "music" && track.source !== "tunestr" && track.source !== "radio-browser" && <LikeButton trackId={track.id} />}
      {track.kind === "podcast" && <PodcastEpisodeSaveButton track={track} showLabel />}
      <ShareTrackButton track={shareTrack} />
      <EmbedButton src={embedTrackUrl(shareTrack)} title={shareTrack.title} height={EMBED_TRACK_HEIGHT} label="Embed track player" className="size-8 text-muted-foreground hover:text-foreground" />
      {track.kind !== "audiobook" && track.source !== "tunestr" && track.source !== "radio-browser" && <QueueActionsMenu track={track} />}
      {track.source !== "radio-browser" && <PlayerZapButton key={track.id} track={track} showLabel={track.kind === "podcast"} className={track.kind === "podcast" ? "rounded-full border border-border hover:bg-accent" : "size-10 rounded-full border border-border hover:bg-accent"} iconClassName="size-4" />}
      {track.source !== "librivox" && track.source !== "gutenberg" && track.source !== "tunestr" && track.source !== "radio-browser" && <AddToPlaylistMenu trackId={track.id} />}
      {externalSource && <a href={externalSource} target="_blank" rel="noreferrer" className="rounded-full border border-border px-4 py-2 text-sm font-medium hover:bg-accent">View original source</a>}
    </div>

    {track.source === "radio-browser" && <section aria-labelledby="station-details-heading" className="max-w-3xl space-y-5 rounded-2xl border border-border/60 bg-card/60 p-5 sm:p-6">
      <div><p className="text-xs font-semibold uppercase tracking-[0.16em] text-primary">From the directory</p><h2 id="station-details-heading" className="mt-2 text-xl font-bold">About this station</h2><p className="mt-1 text-sm text-muted-foreground">Station information is provided by Radio Browser and may change.</p></div>
      <dl className="grid gap-5 sm:grid-cols-2">
        {track.artist && track.artist !== "Live radio" && <div className="flex gap-3"><MapPin className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" /><div><dt className="text-xs font-medium text-muted-foreground">Location</dt><dd className="mt-1 text-sm font-medium">{track.artist}</dd></div></div>}
        {radioStation.data?.language && <div className="flex gap-3"><Languages className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" /><div><dt className="text-xs font-medium text-muted-foreground">Language</dt><dd className="mt-1 text-sm font-medium capitalize">{radioStation.data.language}</dd></div></div>}
        {(radioStation.data?.codec || radioStation.data?.bitrate) && <div className="flex gap-3"><Signal className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" /><div><dt className="text-xs font-medium text-muted-foreground">Stream format</dt><dd className="mt-1 text-sm font-medium">{[radioStation.data.codec, radioStation.data.bitrate ? `${radioStation.data.bitrate} kbps` : undefined].filter(Boolean).join(" · ")}</dd></div></div>}
        {radioStation.data?.homepage && <div className="flex min-w-0 gap-3"><Globe2 className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" /><div className="min-w-0"><dt className="text-xs font-medium text-muted-foreground">Website</dt><dd className="mt-1"><a href={radioStation.data.homepage} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">Visit station website <ExternalLink className="size-3" aria-hidden="true" /></a></dd></div></div>}
      </dl>
      {!!radioStation.data?.genres.length && <div><h3 className="text-xs font-medium text-muted-foreground">Genres &amp; tags</h3><div className="mt-2 flex flex-wrap gap-2">{radioStation.data.genres.map((genre, index) => <span key={`${genre}-${index}`} className="rounded-full bg-secondary px-3 py-1 text-xs text-secondary-foreground">{genre}</span>)}</div></div>}
      <p className="text-xs leading-relaxed text-muted-foreground">Streams may be offline, region-restricted, or incompatible with your browser.</p>
    </section>}
    {lyrics.data && <section aria-labelledby="lyrics-heading" className="max-w-2xl space-y-3 rounded-2xl border border-border/60 bg-card/60 p-5 sm:p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2"><h2 id="lyrics-heading" className="text-xl font-bold">Lyrics</h2>{lyrics.data.synced && <p className="text-xs text-muted-foreground">{isCurrent ? "Follows playback. Select a line to jump to it." : requestedStart !== undefined ? "Showing the line this link points to. Select a line to play from it." : "Synced lyrics. Select a line to play from it."}</p>}</div>
      <SyncedLyrics lyrics={lyrics.data} position={isCurrent ? player.progress : requestedStart ?? 0} onSeek={playFrom} canSeek={!player.videoActive} />
    </section>}
    {track.topics.length > 0 && <section aria-label="Audio tags" className="flex flex-wrap gap-2">{track.topics.slice(0, 12).map(topic => <span key={topic} className="rounded-full bg-secondary px-3 py-1 text-xs text-muted-foreground">{topic.startsWith("#") ? topic : `#${topic}`}</span>)}</section>}
    {track.kind === "podcast" && <section className="rounded-xl border border-border/60 p-4"><h2 className="font-semibold">Podcast episode</h2><p className="mt-1 text-sm text-muted-foreground">Explore the show for more episodes.</p>{fountainGuid && <Link to={`/podcasts/fountain/${encodeURIComponent(fountainGuid)}`} className="mt-2 inline-block text-sm font-semibold text-primary hover:underline">View podcast show</Link>}{podcastIndexShowId && <Link to={`/podcasts?source=directory&show=${encodeURIComponent(podcastIndexShowId)}`} className="mt-2 inline-block text-sm font-semibold text-primary hover:underline">View podcast show</Link>}{!fountainGuid && !podcastIndexShowId && (/^[0-9a-f]{64}$/i.test(track.pubkey) ? <Link to={`/podcasts/show/${track.pubkey.toLowerCase()}`} className="mt-2 inline-block text-sm font-semibold text-primary hover:underline">View podcast show</Link> : <Link to="/podcasts" className="mt-2 inline-block text-sm font-semibold text-primary hover:underline">Browse podcasts</Link>)}</section>}
    {hasBookDetail && book && <section className="space-y-3"><div><h2 className="text-2xl font-bold">{book.title}</h2><p className="text-sm text-muted-foreground">{book.chapters.length} recordings · {book.author}</p></div><div className="rounded-xl border border-border/60">{book.chapters.map((item, index) => <TrackRow key={item.id} track={item} index={index} />)}</div></section>}
    {track.kind === "audiobook" && !hasBookDetail && <section className="flex min-w-0 items-center gap-4 rounded-xl border border-border/60 p-4"><TrackArtwork track={track} className="size-16" /><div className="min-w-0"><h2 className="font-semibold">{bookLink ? "Audiobook" : "Audiobook recording"}</h2><p className="mt-1 text-sm text-muted-foreground">{track.album || (bookLink ? "Audiobook from your library." : "This chapter is available from your audiobook library.")}</p></div></section>}
    {track.event && <p className="text-xs text-muted-foreground">Published as a public Nostr event. Visibility controls in Ostrify do not make relay copies private.</p>}
  </main>;
}
