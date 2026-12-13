import { useEffect, useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { nip19 } from 'nostr-tools';
import { AlertCircle, CheckCircle2, Headphones, Info, RefreshCw, Users, X } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { SheetHeader } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { LISTENING_STATUS_CLEAR_RESULT_EVENT, useListeningSharing, type ListeningStatusClearResult } from '@/hooks/useListeningSharing';
import { useToast } from '@/hooks/useToast';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useFollowedPeople, useMutualPeople } from '@/hooks/useFollowedPeople';
import { useFriendStatuses } from '@/hooks/useFriendLibrary';
import { useAuthor } from '@/hooks/useAuthor';
import { genUserName, sanitizeUrl } from '@/lib/sanitize';
import { AUDIO_EXT_RE } from '@/lib/music';
import { wavlakeTrackId } from '@/hooks/useWavlake';
import { podcastIndexTrackId } from '@/hooks/usePodcasts';
import { useRadioSearch } from '@/hooks/useRadioSearch';
import type { RadioStation } from '@/hooks/useRadioFavorites';
import { useTunestrStreamById } from '@/hooks/useTunestrStreams';
import { useTunestrPlayer } from '@/lib/tunestrPlayerContext';
import type { OdyseeVideo } from '@/components/music/TunestrPlayer';

/**
 * Listening statuses are free text. Ostrify publishes "Artist — Title", but other clients use
 * hyphen separators, so accept an em dash, en dash, or spaced hyphen. Require spaces around a
 * hyphen so names like "Jay-Z" and titles like "Summer 91 - Looking Back" keep their own dashes.
 */
const STATUS_SEPARATOR = /\s+[—–-]\s+/g;

/**
 * Parsed listening status. Some clients publish a radio or show format, `Station: Artist — Track`,
 * which would otherwise read as one long artist name and match nothing.
 */
type ListeningStatus = { title: string; artist?: string; station?: string };

/** Clients that publish the title first, `Title - Artist`, instead of Ostrify's `Artist — Title`. */
const TITLE_FIRST_CLIENTS = /^(amethyst)$/i;

function parseListeningStatus(status: string | undefined, client?: string): ListeningStatus | undefined {
  if (!status) return undefined;
  const trimmed = status.trim();
  const separators = [...trimmed.matchAll(STATUS_SEPARATOR)];
  if (!separators.length || separators[0].index === undefined) return { title: trimmed };
  // Amethyst writes "Title - Artist"; Ostrify writes "Artist — Title". Splitting at the last separator
  // keeps titles that contain a spaced dash intact, so use it for artist-first clients and switch to the
  // first separator for title-first ones. A title-first status has no `Station: Artist` prefix to read.
  if (TITLE_FIRST_CLIENTS.test(client ?? '')) {
    const first = separators[0];
    const title = trimmed.slice(0, first.index).trim();
    const artist = trimmed.slice(first.index! + first[0].length).trim();
    if (!title) return { title: trimmed };
    return { title, artist: artist || undefined };
  }
  const last = separators.at(-1)!;
  const left = trimmed.slice(0, last.index).trim();
  const title = trimmed.slice(last.index! + last[0].length).trim();
  if (!title) return { title: trimmed };
  // `Station: Artist` — the part before the first colon names the station or show.
  const colon = left.indexOf(':');
  if (colon > 0) {
    const station = left.slice(0, colon).trim();
    const artist = left.slice(colon + 1).trim();
    if (station) return { title, artist: artist || undefined, station };
  }
  return { title, artist: left || undefined };
}

/** An Odysee video referenced by a status, from its `r` tag on an odysee.com claim URL. */
function odyseeVideoFromTags(tags: string[][] | undefined): OdyseeVideo | undefined {
  const url = tags?.find(([name, value]) => name === 'r' && /^https:\/\/odysee\.com\//i.test(value ?? ''))?.[1];
  const claim = url ? /^https:\/\/odysee\.com\/([^/:@#?]+):([a-f0-9]{40})/i.exec(url) : null;
  if (!claim) return undefined;
  let name: string;
  try {
    name = decodeURIComponent(claim[1]);
  } catch {
    return undefined;
  }
  return { format: 'odysee', id: `odysee:${claim[2]}`, name, claimId: claim[2], title: name, creator: 'Odysee' };
}

/** Statuses older than this are shown as possibly out of date; the friend's client may have stopped without clearing. */
const STALE_STATUS_SECONDS = 2 * 60 * 60;

function formatAge(seconds: number): string {
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86400)} d ago`;
}

/** Normalized station name, ignoring a trailing quality suffix such as "(320kbps)". */
function normalizeStationName(value: string): string {
  return value.toLocaleLowerCase().replace(/\s*\([^)]*\)\s*$/, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * Resolve a station name from a listening status to a playable station, so the link opens the
 * station page rather than a search list. Many stations share a name with different bitrates, so
 * prefer an exact name match, then a prefix. Requiring a real match keeps a colon inside an artist
 * name from sending the link to an unrelated station.
 */
function useResolvedStation(station: string | undefined): RadioStation | undefined {
  // A station name is only known for the `Station: Artist — Track` format; otherwise this is idle.
  const search = useRadioSearch(station ?? '');
  return useMemo(() => {
    if (!station || !search.data?.length) return undefined;
    const wanted = normalizeStationName(station);
    if (!wanted) return undefined;
    return search.data.find(item => normalizeStationName(item.name) === wanted)
      ?? search.data.find(item => normalizeStationName(item.name).startsWith(wanted));
  }, [station, search.data]);
}

/** Radio Browser station endpoints resolve back to a station UUID, which `/audio?radio=` accepts. */
function radioStationPath(url: string): string | undefined {
  const stationId = /^https:\/\/[\w.-]*(?:radio-browser\.info|radio-browser\.net)\/json\/stations\/byuuid\/([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})/i.exec(url)?.[1];
  return stationId ? `/audio?radio=${stationId.toLowerCase()}` : undefined;
}

/** Audio event kinds whose `a` coordinate resolves to a track, matching the track lookup. */
const AUDIO_ADDRESSABLE_KINDS = [30311, 31337, 32123, 30440, 36787];

/**
 * An `a` tag names an addressable event by coordinate, which survives event replacement and is
 * therefore preferred over an event id when a status carries both.
 */
function addressableTrackCoordinate(tags: string[][] | undefined): string | undefined {
  for (const [name, value] of tags ?? []) {
    if (name !== 'a' || !value) continue;
    const coordinate = /^(\d{1,5}):([0-9a-f]{64}):(.+)$/i.exec(value);
    if (!coordinate || !AUDIO_ADDRESSABLE_KINDS.includes(Number(coordinate[1]))) continue;
    return `${Number(coordinate[1])}:${coordinate[2].toLowerCase()}:${coordinate[3]}`;
  }
  return undefined;
}

/**
 * Build a track route for an identifier, adding the playable URL when the status carries one.
 * The track page prefers the resolved event and falls back to the URL, so the link stays useful
 * even when the referenced event has since been removed from relays.
 */
function audioRoute(id: string, listening: ListeningStatus, audioUrl?: string): string {
  const params = new URLSearchParams({ track: id });
  const audio = sanitizeUrl(audioUrl);
  // The track page builds a playable track from the `url`, `title`, and `kind` params, so send them
  // whenever there is a URL, including when the URL is also the id.
  if (audio && audio.length <= 2048) {
    params.set('url', audio);
    params.set('title', listening.title.slice(0, 500));
    params.set('kind', 'music');
    if (listening.artist) params.set('artist', listening.artist.slice(0, 300));
  }
  return `/audio?${params.toString()}`;
}

/**
 * A status can carry the track's own audio URL when no event or catalog reference exists. Build a
 * track route from it so a friend opens the same recording rather than a search for its name.
 */
function audioUrlTrackPath(url: string, listening: ListeningStatus): string | undefined {
  const audio = sanitizeUrl(url);
  if (!audio || audio.length > 2048) return undefined;
  return audioRoute(audio, listening, audio);
}

/** True for a URL that is plausibly the audio itself, not a page about it. */
function isPlayableAudioUrl(url: string): boolean {
  if (AUDIO_EXT_RE.test(url) || /\.m3u8(?:[?#].*)?$/i.test(url)) return true;
  try {
    // Media servers serve content-addressed files without an extension, for example Blossom.
    return new URL(url).hostname.toLowerCase().split('.').some(part => ['blossom', 'media', 'audio', 'cdn', 'files'].includes(part));
  } catch {
    return false;
  }
}

/** Build an Ostrify track route from the tags of a NIP-38 music status, when the track can be resolved. */
function listeningStatusTrackPath(tags: string[][] | undefined, listening: ListeningStatus): string | undefined {
  if (!tags) return undefined;
  // A packed copy of the track carries its own artwork, album, and artist, so the page needs no lookup
  // at all. It is the most reliable reference, and the page still prefers a live catalog or relay record.
  const packed = tags.find(([name, value]) => name === 'fallback' && !!value)?.[1];
  if (packed) return `/audio?${new URLSearchParams({ fallback: packed }).toString()}`;
  // Ostrify marks a status's playable audio URL explicitly, so this one is never a page link.
  const audioTag = tags.find(([name, value]) => name === 'audio' && !!value)?.[1];
  const addressable = addressableTrackCoordinate(tags);
  if (addressable) return audioRoute(addressable, listening, audioTag);
  const eventId = tags.find(([name, value]) => name === 'e' && /^[0-9a-f]{64}$/i.test(value ?? ''))?.[1];
  if (eventId) return audioRoute(eventId.toLowerCase(), listening, audioTag);
  // `r` tags carry a catalog URL: Wavlake tracks, Podcast Index episodes (Tuniverse), or Radio Browser stations.
  let audioFallback: string | undefined;
  for (const [name, value] of tags) {
    if (name !== 'r' || !value) continue;
    const radioStation = radioStationPath(value);
    if (radioStation) return radioStation;
    const trackId = wavlakeTrackId(value) ?? podcastIndexTrackId(value);
    // Carry the playable URL with the catalog reference, so the page can still play the track if the
    // catalog lookup fails (the Wavlake lookup has no other source to fall back on).
    if (trackId) return audioRoute(trackId, listening, audioTag);
    // Keep the first remaining audio-looking URL as a fallback; a catalog match in a later tag wins.
    if (!audioFallback && isPlayableAudioUrl(value)) audioFallback = audioUrlTrackPath(value, listening);
  }
  if (audioFallback) return audioFallback;
  // A declared playable URL is trustworthy even when it does not look like an audio file.
  return audioTag ? audioUrlTrackPath(audioTag, listening) : undefined;
}

/**
 * Build a search query from a status with no track reference. The title comes first so the link
 * lands on the song itself; the artist narrows it to the right song when titles repeat. Search
 * matches terms across title and artist, so both can be in one query.
 */
function listeningStatusSearchQuery(listening: ListeningStatus): string {
  // A station name identifies live radio; the artist after it is whatever is playing right now.
  if (listening.station) return listening.station;
  // Search the title, which is what the link names. Adding the artist drops results to zero whenever a
  // publisher writes the label or several collaborators there, and the title alone has the best recall.
  const stripped = listening.title.replace(/[([][^)\]]*[)\]]/g, ' ').replace(/\s+/g, ' ').trim();
  return (stripped || listening.title).split(' ').filter(Boolean).slice(0, 8).join(' ');
}

function FriendActivity({ pubkey, status, tags, updatedAt, statusUnavailable, statusPartial, checking, close }: { pubkey: string; status?: string; tags?: string[][]; updatedAt?: number; statusUnavailable: boolean; statusPartial: boolean; checking: boolean; close: () => void }) {
  const { data } = useAuthor(pubkey);
  const name = data?.metadata?.display_name || data?.metadata?.name || genUserName(pubkey);
  const avatar = sanitizeUrl(data?.metadata?.picture);
  const listening = parseListeningStatus(status, tags?.find(([name]) => name === 'client')?.[1]);
  const trackReference = listening ? listeningStatusTrackPath(tags, listening) : undefined;
  const station = useResolvedStation(trackReference ? undefined : listening?.station);
  // A status can point at a TuneStr stream (`e` tag on a kind 30311 event) or an Odysee claim.
  const odyseeVideo = odyseeVideoFromTags(tags);
  const streamEventId = odyseeVideo ? undefined : tags?.find(([name, value]) => name === 'e' && /^[0-9a-f]{64}$/i.test(value ?? ''))?.[1]?.toLowerCase();
  // A referenced event may be a stream or a plain music track, so resolve it before choosing a link.
  const streamQuery = useTunestrStreamById(streamEventId, !!streamEventId);
  const videoStream = odyseeVideo ?? streamQuery.data ?? undefined;
  const { openStream, openOdysee } = useTunestrPlayer();
  // Without a track reference (older statuses, other apps), open the live station or search Ostrify.
  const searchQuery = listening ? listeningStatusSearchQuery(listening) : '';
  // A resolved station opens its own page; otherwise a station search lands on the radio tab.
  const searchPath = searchQuery ? `/search?q=${encodeURIComponent(searchQuery)}${listening?.station ? '&type=radio' : ''}` : undefined;
  const stationPath = station ? `/audio?radio=${station.id.toLowerCase()}` : undefined;
  const trackPath = trackReference ?? stationPath ?? searchPath;
  // A referenced event may still turn out to be a stream; do not offer the track page meanwhile.
  const awaitingStream = !!streamEventId && !videoStream && streamQuery.isLoading;
  const openVideo = () => {
    if (!videoStream) return;
    if (videoStream.format === 'odysee') openOdysee(videoStream);
    else openStream(videoStream);
    close();
  };
  const ageSeconds = updatedAt === undefined ? undefined : Math.max(0, Math.floor(Date.now() / 1000) - updatedAt);
  // A status can linger if the friend's app closed without clearing it. Say so instead of presenting it as live.
  const stale = !!listening && ageSeconds !== undefined && ageSeconds > STALE_STATUS_SECONDS;
  return <article className="flex items-center gap-3 rounded-xl border border-border/70 bg-card p-2.5">
    <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-secondary text-sm font-semibold">{avatar ? <img src={avatar} alt="" loading="lazy" decoding="async" className="size-full object-cover" /> : name.slice(0, 1)}</div>
    <div className="min-w-0 flex-1">
      <Link to={`/${nip19.npubEncode(pubkey)}`} onClick={close} className="block truncate text-sm font-semibold hover:underline">{name}</Link>
      <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs">
        <Headphones className={`size-3 shrink-0 ${listening ? 'text-primary' : 'text-muted-foreground'}`} aria-hidden="true" />
        {listening ? <div className="min-w-0 flex-1">
          <p className="min-w-0 truncate">{videoStream
            ? <button type="button" onClick={openVideo} title={`Watch ${videoStream.title} in Ostrify`} className="rounded-sm font-medium text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-primary">{listening.title}</button>
            : awaitingStream
              ? <span className="font-medium text-foreground">{listening.title}</span>
              : trackPath
                ? <Link to={trackPath} onClick={close} title={stationPath ? `Open ${station?.name ?? 'the live station'}` : trackReference ? `Open ${listening.title}` : `Search Ostrify for “${searchQuery}”`} className="font-medium text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-primary rounded-sm">{listening.title}</Link>
                : <span className="font-medium text-foreground">{listening.title}</span>}{listening.artist && <span className="text-muted-foreground"> · {listening.artist}</span>}</p>
          {stale ? <p className="truncate text-amber-700 dark:text-amber-400" title="This status hasn’t been updated in a while and may be out of date.">Possibly out of date · updated {formatAge(ageSeconds!)}</p> : ageSeconds !== undefined && <p className="truncate text-muted-foreground">Updated {formatAge(ageSeconds)}</p>}
        </div> : <>
          <p className="min-w-0 truncate text-muted-foreground">{statusUnavailable ? 'Status unavailable' : checking ? 'Checking status…' : statusPartial ? 'No status found' : 'Not listening right now'}</p>
          {!checking && (statusUnavailable || statusPartial) && <Popover>
            <PopoverTrigger asChild><button type="button" aria-label={`About ${name}'s listening status`} className="shrink-0 rounded p-1 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"><Info className="size-3.5" aria-hidden="true" /></button></PopoverTrigger>
            <PopoverContent align="end" className="w-72 max-w-[calc(100vw-2rem)] space-y-2 text-xs leading-relaxed"><p className="font-semibold text-foreground">Listening status</p><p>{statusUnavailable ? 'Listening statuses are temporarily unavailable. Ostrify will check again automatically.' : 'No status was found for this friend, but some relays did not respond. Their listening status may be unavailable or out of date.'}</p></PopoverContent>
          </Popover>}
        </>}
      </div>
    </div>
  </article>;
}

function ListeningSharingControl({ user }: { user: ReturnType<typeof useCurrentUser>["user"] }) {
  const sharing = useListeningSharing();
  const { toast } = useToast();
  const [clearResult, setClearResult] = useState<ListeningStatusClearResult | null>(null);
  const id = useId();

  useEffect(() => {
    const handleClearResult = (event: Event) => {
      const result = (event as CustomEvent<ListeningStatusClearResult>).detail;
      setClearResult(result);
      if (result.state === 'failed') {
        toast({ title: 'Status clearing update failed', description: 'Sharing is off in Ostrify, but an earlier public status may remain visible until it expires.', variant: 'destructive' });
      }
    };
    window.addEventListener(LISTENING_STATUS_CLEAR_RESULT_EVENT, handleClearResult);
    return () => window.removeEventListener(LISTENING_STATUS_CLEAR_RESULT_EVENT, handleClearResult);
  }, [toast]);

  return <div className="mb-4 rounded-xl border border-primary/30 bg-primary/5 p-3">
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <label htmlFor={id} className="text-sm font-semibold">Listening activity</label>
        <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
          <span aria-hidden="true" className={`size-2 rounded-full ${user && sharing.enabled ? 'bg-emerald-500' : 'bg-muted-foreground'}`} />
          <span id={`${id}-description`}>{!user ? 'Sign in to manage sharing' : sharing.enabled ? 'Public on Nostr' : 'Sharing off'}</span>
          <Popover><PopoverTrigger asChild><button type="button" aria-label="About listening privacy" className="rounded p-1 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"><Info className="size-3.5" /></button></PopoverTrigger>
            <PopoverContent align="start" className="w-72 max-w-[calc(100vw-2rem)] space-y-2 text-xs leading-relaxed"><p className="font-semibold text-foreground">Listening privacy</p><p>Sharing is off by default and saved per account on this device. When enabled, your current track or video is public on Nostr. Embedded video is reported as open because playback and pauses cannot be reliably detected.</p><p>Turning sharing off stops new statuses and attempts a clearing update. An earlier status may remain visible until it expires, and relays or clients may retain older copies.</p></PopoverContent>
          </Popover>
        </div>
      </div>
      <Switch id={id} aria-describedby={`${id}-description`} checked={sharing.enabled} disabled={!user} className="data-[state=checked]:bg-emerald-600" onCheckedChange={value => {
        try {
          setClearResult(null);
          sharing.setEnabled(value);
          toast({ title: value ? 'Listening activity sharing enabled' : 'Sharing is off in Ostrify', description: value ? 'Your current track or video may be published publicly.' : 'Ostrify is attempting to publish a clearing update; this does not confirm that relays removed an earlier status.' });
        } catch (error) {
          toast({ title: 'Could not update listening privacy', description: error instanceof Error ? error.message : 'Try again.', variant: 'destructive' });
        }
      }} />
    </div>
    {!sharing.enabled && clearResult?.state === 'pending' && <p role="status" className="mt-2 text-xs text-muted-foreground">Publishing a clearing update…</p>}
    {!sharing.enabled && clearResult?.state === 'published' && <p role="status" className="mt-2 text-xs text-muted-foreground">Clearing update accepted; older copies may remain.</p>}
    {!sharing.enabled && clearResult?.state === 'failed' && <p role="alert" className="mt-2 text-xs text-destructive">Clearing failed; an earlier status may remain visible. {clearResult.message}</p>}
  </div>;
}

function FriendsActivityContent({ close, user, followedPeople, mutualPeople, statuses }: { close: () => void; user: ReturnType<typeof useCurrentUser>["user"]; followedPeople: ReturnType<typeof useFollowedPeople>; mutualPeople: ReturnType<typeof useMutualPeople>; statuses: ReturnType<typeof useFriendStatuses> }) {
  const friendKeys = followedPeople.people
    .filter(pubkey => mutualPeople.data?.includes(pubkey))
    .sort((a, b) => (statuses.activityOrder?.[b]?.changedAt ?? 0) - (statuses.activityOrder?.[a]?.changedAt ?? 0));
  const statusByFriend = new Map((statuses.data ?? []).map(event => [event.pubkey, { content: event.content, tags: event.tags, updatedAt: event.created_at }]));
  const client = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const loading = followedPeople.isLoading || (followedPeople.people.length > 0 && mutualPeople.isLoading);
  const issue = !followedPeople.hasReadRelays || followedPeople.isError || mutualPeople.isError || followedPeople.isPartial || mutualPeople.isPartial;
  const fetching = refreshing || followedPeople.isFetching || mutualPeople.isFetching;
  const statusLabel = refreshing ? 'Refreshing' : issue ? 'Needs attention' : fetching ? 'Checking' : 'Relay check';
  const refresh = async () => {
    if (!user || !followedPeople.hasReadRelays || refreshing) return;
    setRefreshing(true);
    try {
      await followedPeople.refetch({ cancelRefetch: true });
      // Refresh reciprocal follow checks, including any newly loaded follow list.
      await client.invalidateQueries({ queryKey: ['ostrify-mutual-people', user.pubkey] });
    } finally {
      setRefreshing(false);
    }
  };

  return <ScrollArea type="always" className="min-h-0 flex-1 px-4 py-3 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:w-full [&_[data-slot=scroll-area-viewport]>div]:min-w-0 [&_[data-slot=scroll-area-viewport]>div]:max-w-full">
        <ListeningSharingControl key={user?.pubkey ?? 'signed-out'} user={user} />
        {user && <div className="mb-3 flex items-center justify-between gap-2 border-b border-border/60 pb-2">
          <Popover><PopoverTrigger asChild><button type="button" aria-label={`Friends list status: ${statusLabel.toLowerCase()}`} className={`inline-flex items-center gap-1.5 rounded-md px-1 py-1 text-xs font-medium focus-visible:outline-2 focus-visible:outline-primary ${issue ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground'}`}>
            {refreshing || !issue && fetching ? <RefreshCw className="size-4 motion-safe:animate-spin" aria-hidden="true" /> : issue ? <AlertCircle className="size-4" aria-hidden="true" /> : <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />}
            {statusLabel}
          </button></PopoverTrigger><PopoverContent align="start" className="w-72 max-w-[calc(100vw-2rem)] space-y-2 text-xs leading-relaxed">
            <p className="font-semibold text-foreground">Friends list status</p>
            {!followedPeople.hasReadRelays ? <p>Enable a read relay in Settings to check your friends.</p> : <>
              {(followedPeople.isPartial || mutualPeople.isPartial) && <p>Some relays did not finish checking follow lists. Mutual friends may be incomplete or out of date.</p>}
              {followedPeople.isError && <p>Could not refresh your followed people. {followedPeople.error.message}</p>}
              {mutualPeople.isError && <p>Could not check who follows you back. {mutualPeople.error.message}</p>}
              {!issue && <p>{fetching ? 'Checking your friends list with your relays.' : 'No relay errors were reported. Results can still be incomplete; relays may not have every update.'}</p>}
              <p>Use the refresh button to check your friends list again. Listening statuses refresh automatically.</p>
            </>}
            <Link to="/settings?tab=relays" onClick={close} className="inline-block font-medium text-primary underline">Relay settings</Link>
          </PopoverContent></Popover>
          <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={refreshing ? 'Refreshing friends list' : 'Refresh friends list'} title="Refresh friends list" disabled={!followedPeople.hasReadRelays || refreshing} onClick={() => void refresh()}><RefreshCw className={`size-4 ${refreshing ? 'motion-safe:animate-spin' : ''}`} /></Button>
        </div>}
        {!user ? <div className="py-10 text-center"><Users className="mx-auto size-10 text-muted-foreground" /><p className="mt-3 font-semibold">Sign in to see your friends</p><p className="mt-1 text-sm text-muted-foreground">Mutual Ostrify follows appear here.</p></div> : !followedPeople.hasReadRelays ? <div className="py-10 text-center"><Users className="mx-auto size-10 text-muted-foreground" /><p className="mt-3 font-semibold">Friends unavailable</p><p className="mt-1 text-sm text-muted-foreground">Enable a read relay to continue.</p></div> : loading ? <div className="space-y-2" aria-label="Checking mutual follows"><Skeleton className="h-20 w-full" /><Skeleton className="h-20 w-full" /></div> : (followedPeople.isError && !followedPeople.data || mutualPeople.isError && !mutualPeople.data) ? <p role="status" className="py-6 text-center text-sm text-muted-foreground">Friends unavailable. Check the relay status above.</p> : <div className="space-y-2">
          {!friendKeys.length ? <div className="py-10 text-center"><Users className="mx-auto size-10 text-muted-foreground" /><p className="mt-3 font-semibold">No mutual friends found</p><p className="mt-1 text-sm text-muted-foreground">Follow each other on Ostrify to appear here.</p><Button asChild className="mt-4"><Link to="/friends" onClick={close}>Find friends</Link></Button></div> : <>
            <div className="mb-3 flex items-center justify-between text-sm"><span className="font-semibold">Mutual friends</span><Link to="/friends" onClick={close} className="text-primary hover:underline">Manage friends</Link></div>
            {friendKeys.map(pubkey => <FriendActivity key={pubkey} pubkey={pubkey} status={statusByFriend.get(pubkey)?.content} tags={statusByFriend.get(pubkey)?.tags} updatedAt={statusByFriend.get(pubkey)?.updatedAt} statusUnavailable={statuses.isError || !statuses.hasReadRelays} statusPartial={statuses.isPartial} checking={statuses.isLoading} close={close} />)}
            {(statuses.isError || !statuses.hasReadRelays || statuses.isPartial) && <div className="flex items-center gap-1 text-xs text-muted-foreground" role="status">
              <span>Listening status check</span>
              <Popover><PopoverTrigger asChild><button type="button" aria-label="About listening status availability" className="rounded p-1 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"><Info className="size-3.5" aria-hidden="true" /></button></PopoverTrigger>
                <PopoverContent align="start" className="w-72 max-w-[calc(100vw-2rem)] space-y-2 text-xs leading-relaxed"><p className="font-semibold text-foreground">Listening status availability</p><p>{statuses.isError || !statuses.hasReadRelays ? 'Listening statuses are temporarily unavailable. Ostrify will check again automatically.' : 'Some relays did not respond; listening statuses may be incomplete or out of date.'}</p></PopoverContent>
              </Popover>
            </div>}
          </>}
        </div>}
      </ScrollArea>;
}

export function FriendsActivitySheet({ open, onToggle, liveFriendCount }: { open: boolean; onToggle: () => void; liveFriendCount: number }) {

  return <Button type="button" variant="ghost" size="icon" className={`relative rounded-full ${open ? 'bg-accent text-foreground' : ''}`} aria-label={open ? 'Close friends listening activity' : 'Friends listening activity'} aria-pressed={open} title="Friends activity" onClick={onToggle}>
    <Users className="size-5" />
    {liveFriendCount > 0 && <span className="absolute -right-0.5 -top-0.5 flex size-4 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground">{liveFriendCount > 9 ? '9+' : liveFriendCount}</span>}
  </Button>;
}

export function FriendsActivityPanel({ open, onClose, user, followedPeople, mutualPeople, statuses }: { open: boolean; onClose: () => void; user: ReturnType<typeof useCurrentUser>["user"]; followedPeople: ReturnType<typeof useFollowedPeople>; mutualPeople: ReturnType<typeof useMutualPeople>; statuses: ReturnType<typeof useFriendStatuses> }) {
  return <section className="flex h-full min-w-0 flex-col overflow-hidden bg-card md:rounded-lg md:border md:border-border/70" aria-label="Friends listening activity">
    <SheetHeader className="shrink-0 border-b border-border/70 px-4 py-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 font-semibold"><Users className="size-5 text-primary" /> Friends activity</h2>
          <p className="mt-1 text-sm text-muted-foreground">Listening activity from mutual Ostrify follows.</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button type="button" variant="ghost" size="icon" className="size-8" aria-label="Close friends activity" onClick={onClose}><X className="size-4" /></Button>
        </div>
      </div>
    </SheetHeader>
    {open && <FriendsActivityContent close={onClose} user={user} followedPeople={followedPeople} mutualPeople={mutualPeople} statuses={statuses} />}
  </section>;
};
