import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { LoaderCircle, Share2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { MentionTextarea } from '@/components/music/MentionTextarea';
import { resolveMentions, type MentionMap } from '@/lib/mentions';
import { nip19 } from 'nostr-tools';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { useToast } from '@/hooks/useToast';
import { sanitizeUrl } from '@/lib/sanitize';
import { cn } from '@/lib/utils';
import { cleanPodcastGuid, fountainShowGuid, type Track } from '@/lib/music';
import { audioDetailPath, encodeAudioDetailFallback } from '@/lib/audioDetail';
import { radioSharePath } from '@/lib/radio';
import { useShareMention, type ShareMention } from '@/hooks/useShareMention';
import { usePodcastShowMention } from '@/hooks/usePodcastShowMention';
import type { PodcastShowIdentity } from '@/lib/podcastShowIdentity';

const PUBLIC_APP_ORIGIN = 'https://ostrify.studio314.us';
const AUDIO_SHARE_API_URL = '/api/audio-shares';

function streamDetailUrl(track: Track): URL | undefined {
  const streamEventId = track.source === 'tunestr' && /^[0-9a-f]{64}$/i.test(track.id) ? track.id.toLowerCase() : undefined;
  if (!streamEventId) return undefined;
  const streamUrl = new URL('/stream', PUBLIC_APP_ORIGIN);
  streamUrl.searchParams.set('id', streamEventId);
  return streamUrl;
}

function compactAudioDetailUrl(track: Track): URL | undefined {
  // A TuneStr stream is a replaceable event addressed by its id, not a catalog track. Share the
  // stream route so the recipient lands in the video player instead of an audio track page.
  const streamUrl = streamDetailUrl(track);
  if (streamUrl) return streamUrl;
  const isResolvableId = /^wavlake:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(track.id)
    || /^fountain:episode:id:[A-Za-z0-9]{20}$/.test(track.id)
    || /^fountain-rss:(?:fountain:(?:show:id:)?)?[^:\s]{1,512}:\S{1,512}$/.test(track.id)
    || /^podcast-index:episode:id:\d{1,12}$/.test(track.id)
    || /^podcast-index:https:\/\/[^:]+(?::\d+)?\/.*:\d{1,12}:.+$/s.test(track.id)
    || /^(?:gutenberg|librivox):[a-z0-9][a-z0-9_-]{0,159}(?::.{1,512})?$/i.test(track.id);
  if (!isResolvableId || track.id.length > 2048) return undefined;
  const compactUrl = new URL('/audio', PUBLIC_APP_ORIGIN);
  compactUrl.searchParams.set('track', track.id);
  compactUrl.searchParams.set('title', track.title.slice(0, 500));
  compactUrl.searchParams.set('kind', track.kind);
  if (track.source) compactUrl.searchParams.set('source', track.source);
  return compactUrl;
}

function nostrAudioFallbackUrl(track: Track): URL | undefined {
  const isEventId = /^[0-9a-f]{64}$/i.test(track.id);
  const isAddressableReference = /^(?:30311|31337|36787|32123|30440):[0-9a-f]{64}:\S{1,256}$/i.test(track.id)
    || /^tunestr:[0-9a-f]{64}:\S{1,256}$/i.test(track.id);
  const isN94Reference = /^tunestr:n94:[0-9a-f]{64}$/i.test(track.id);
  const isKindEventReference = /^(?:1|54|1063|1053):[0-9a-f]{64}$/i.test(track.id);
  if (!isEventId && !isAddressableReference && !isN94Reference && !isKindEventReference) return undefined;

  const coordinateKind = /^(?:tunestr:)?(\d+):[0-9a-f]{64}:/i.exec(track.id)?.[1];
  const eventKind = track.event?.kind
    ?? track.eventKind
    ?? (isN94Reference ? 1053 : track.id.startsWith('tunestr:') && /^[0-9a-f]{64}:/i.test(track.id.slice('tunestr:'.length)) ? 30311 : coordinateKind ? Number(coordinateKind) : isEventId ? track.kind === 'podcast' ? 54 : 1 : undefined);
  const audioUrl = sanitizeUrl(track.url);
  if (!audioUrl || audioUrl.length > 2048 || !track.title.trim() || !eventKind) return undefined;

  const fallbackPayload = encodeAudioDetailFallback({ ...track, eventKind, url: audioUrl });
  if (!fallbackPayload) return undefined;
  const fallbackUrl = new URL('/audio', PUBLIC_APP_ORIGIN);
  fallbackUrl.searchParams.set('fallback', fallbackPayload);
  return fallbackUrl.href.length <= 7000 ? fallbackUrl : undefined;
}

function radioDetailUrl(track: Track): URL | undefined {
  const path = radioSharePath(track);
  return path ? new URL(path, PUBLIC_APP_ORIGIN) : undefined;
}

function audioDetailUrl(track: Track): URL | undefined {
  const radioUrl = radioDetailUrl(track);
  if (radioUrl) return radioUrl;
  const compactUrl = compactAudioDetailUrl(track);
  if (compactUrl) return compactUrl;
  const nostrFallbackUrl = nostrAudioFallbackUrl(track);
  if (nostrFallbackUrl) return nostrFallbackUrl;
  const audioUrl = sanitizeUrl(track.url);
  if (audioUrl && audioUrl.length > 2048) return undefined;
  const eventKind = track.event?.kind ?? track.eventKind ?? (track.id.startsWith('tunestr:n94:') ? 1053 : /^[0-9a-f]{64}$/i.test(track.id) ? track.kind === 'podcast' ? 54 : 1 : undefined);
  const detailUrl = new URL(audioDetailPath({ ...track, eventKind }), PUBLIC_APP_ORIGIN);
  if (audioUrl) detailUrl.searchParams.set('url', audioUrl);
  detailUrl.searchParams.set('title', track.title.slice(0, 500));
  detailUrl.searchParams.set('kind', track.kind);
  if (track.artist) detailUrl.searchParams.set('artist', track.artist.slice(0, 300));
  if (track.image && sanitizeUrl(track.image)) detailUrl.searchParams.set('image', sanitizeUrl(track.image)!);
  if (track.duration && Number.isFinite(track.duration) && track.duration > 0) detailUrl.searchParams.set('duration', String(track.duration));
  if (track.source) detailUrl.searchParams.set('source', track.source);
  if (track.source === 'radio-browser' && track.mimeType === 'application/vnd.apple.mpegurl') detailUrl.searchParams.set('mimeType', track.mimeType);
  if (track.album) detailUrl.searchParams.set('album', track.album.slice(0, 300));
  if (track.artistId) detailUrl.searchParams.set('artistId', track.artistId.slice(0, 100));
  if (track.artistPubkey && /^[0-9a-f]{64}$/i.test(track.artistPubkey)) detailUrl.searchParams.set('artistPubkey', track.artistPubkey);
  if (track.showId && track.showId.length <= 256) detailUrl.searchParams.set('showId', track.showId);
  if (/^[0-9a-f]{64}$/i.test(track.pubkey)) detailUrl.searchParams.set('pubkey', track.pubkey);
  if (track.topics.length) detailUrl.searchParams.set('topics', track.topics.slice(0, 12).map(topic => topic.slice(0, 50)).join(','));
  if (track.createdAt > 0) detailUrl.searchParams.set('createdAt', String(track.createdAt));
  const optionalParameters = ['url', 'image', 'topics', 'artistPubkey', 'pubkey', 'artistId', 'showId', 'album', 'artist'] as const;
  for (const parameter of optionalParameters) {
    if (detailUrl.href.length <= 7000) break;
    detailUrl.searchParams.delete(parameter);
  }
  if (detailUrl.href.length <= 7000) return detailUrl;
  for (const parameter of optionalParameters) detailUrl.searchParams.delete(parameter);
  if (detailUrl.href.length <= 7000) return detailUrl;
  const stableItemId = track.id.startsWith('wavlake:') || track.id.startsWith('fountain:') || track.id.startsWith('podcast-index:') || track.id.startsWith('gutenberg:') || track.id.startsWith('librivox:') || track.id.startsWith('tunestr:') || /^\d+:[0-9a-f]{64}:.+$/i.test(track.id);
  if (stableItemId) {
    const minimalUrl = new URL('/audio', PUBLIC_APP_ORIGIN);
    minimalUrl.searchParams.set('track', track.id.slice(0, 2048));
    minimalUrl.searchParams.set('title', track.title.slice(0, 500));
    minimalUrl.searchParams.set('kind', track.kind);
    if (eventKind) minimalUrl.searchParams.set('eventKind', String(eventKind));
    if (track.source) minimalUrl.searchParams.set('source', track.source);
    return minimalUrl.href.length <= 7000 ? minimalUrl : undefined;
  }
  return undefined;
}

async function createShortAudioLink(path: string): Promise<string | undefined> {
  try {
    const response = await fetch(AUDIO_SHARE_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return undefined;
    const result: unknown = await response.json();
    if (!result || typeof result !== 'object' || !('url' in result) || typeof result.url !== 'string') return undefined;
    const shortUrl = new URL(result.url, PUBLIC_APP_ORIGIN);
    if (shortUrl.origin !== PUBLIC_APP_ORIGIN || !/^\/s\/[A-Za-z0-9_-]{22}$/.test(shortUrl.pathname) || shortUrl.search || shortUrl.hash) return undefined;
    return shortUrl.toString();
  } catch {
    return undefined;
  }
}

function defaultMessage(track: Track, mention?: ShareMention, linkUrl?: string): string {
  const credit = mention ? ` ${track.kind === 'podcast' ? 'from' : 'by'} ${mention.display}` : '';
  const message = `I'm listening to ${track.title.slice(0, 500)}${credit} on Ostrify. Check it out!`;
  const detailUrl = linkUrl ?? audioDetailUrl(track)?.toString();
  return detailUrl ? `${message}\n\n${detailUrl}` : message;
}

function trackTags(track: Track): string[][] {
  if (track.event) {
    const identifier = track.event.tags.find(([name]) => name === 'd')?.[1];
    if (track.event.kind >= 30000 && track.event.kind < 40000 && identifier) {
      return [['q', `${track.event.kind}:${track.event.pubkey}:${identifier}`, '', track.event.pubkey]];
    }
    return [['q', track.event.id, '', track.event.pubkey]];
  }

  const url = sanitizeUrl(track.url);
  return url ? [['r', url]] : [];
}

export function ShareTrackButton({ track, className, iconClassName, menuItem = false }: { track: Track | undefined; className?: string; iconClassName?: string; /** Render as a dropdown menu row instead of an icon button. */ menuItem?: boolean }) {
  const { user } = useCurrentUser();
  const { mutateAsync: publish, isPending } = useNostrPublish();
  const { toast } = useToast();
  const artworkCheckboxId = useId();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [mentions, setMentions] = useState<MentionMap>(new Map());
  const [sharedTrack, setSharedTrack] = useState<Track>();
  const [isPreparingLink, setIsPreparingLink] = useState(false);
  const [linkError, setLinkError] = useState(false);
  const [includeArtwork, setIncludeArtwork] = useState(true);
  const [artworkFailed, setArtworkFailed] = useState(false);
  const artworkUrl = sanitizeUrl(sharedTrack?.image);
  const [compressedFallback, setCompressedFallback] = useState<string | undefined>(undefined);
  const shortLinkRef = useRef<string | undefined>(undefined);
  const linkRequestIdRef = useRef(0);
  const autoMessageRef = useRef<string | undefined>(undefined);
  const userEditedRef = useRef(false);
  // Mention the identified artist, or the publisher / podcast show account when there is no separate artist.
  const artistMention = useShareMention(track?.artistPubkey, track?.artist);
  const publisherMention = useShareMention(artistMention ? undefined : track?.pubkey, track?.artist);
  const directMention = artistMention ?? publisherMention;
  // External podcast episodes have no pubkey of their own; resolve the show's Nostr account from its catalog metadata.
  const podcastIdentity: PodcastShowIdentity | undefined = !directMention && track?.kind === 'podcast' && (track.source === 'fountain' || track.source === 'podcast-index')
    ? { title: track.artist || track.album, feedGuid: cleanPodcastGuid(track.podcastGuid) ?? fountainShowGuid(track.showId) }
    : undefined;
  const showMention = usePodcastShowMention(podcastIdentity);
  const mention = directMention ?? showMention;

  const openShareDialog = () => {
    if (!track) return;
    const requestId = ++linkRequestIdRef.current;
    const fallbackUrl = audioDetailUrl(track)?.toString();
    setCompressedFallback(fallbackUrl);
    shortLinkRef.current = undefined;
    setSharedTrack(track);
    setIncludeArtwork(true);
    setArtworkFailed(false);
    setLinkError(false);
    setIsPreparingLink(false);
    userEditedRef.current = false;
    const initial = defaultMessage(track, mention);
    autoMessageRef.current = initial;
    setMessage(initial);
    setMentions(mention ? new Map([[mention.display, mention.pubkey]]) : new Map());
    setOpen(true);
    // Radio Browser's stable station ID and TuneStr's stream event ID are already compact, so they
    // do not need the short-link service. The service only accepts /audio paths, so a /stream link
    // would be rejected there and block publishing.
    if (fallbackUrl && (radioDetailUrl(track) || streamDetailUrl(track))) {
      shortLinkRef.current = fallbackUrl;
      return;
    }
    if (!fallbackUrl || !user) return;

    setIsPreparingLink(true);
    void createShortAudioLink(fallbackUrl).then(shortUrl => {
      if (requestId !== linkRequestIdRef.current) return;
      if (!shortUrl) { setLinkError(true); return; }
      shortLinkRef.current = shortUrl;
      const auto = autoMessageRef.current;
      const nextAuto = auto !== undefined && auto.includes(fallbackUrl) ? auto.replace(fallbackUrl, shortUrl) : auto;
      if (nextAuto !== undefined) autoMessageRef.current = nextAuto;
      if (!userEditedRef.current && nextAuto !== undefined) setMessage(nextAuto);
      else setMessage(current => current.includes(fallbackUrl) ? current.replace(fallbackUrl, shortUrl) : current);
    }).finally(() => {
      if (requestId === linkRequestIdRef.current) setIsPreparingLink(false);
    });
  };

  // If the show account resolves after the dialog opened and the user has not edited the post,
  // add its mention to the draft.
  useEffect(() => {
    if (!open || !sharedTrack || !mention || userEditedRef.current || track?.id !== sharedTrack.id) return;
    const auto = autoMessageRef.current;
    if (auto === undefined || auto.includes(mention.display)) return;
    const linkUrl = shortLinkRef.current ?? compressedFallback ?? audioDetailUrl(sharedTrack)?.toString();
    const next = defaultMessage(sharedTrack, mention, linkUrl);
    autoMessageRef.current = next;
    setMessage(next);
    setMentions(current => new Map(current).set(mention.display, mention.pubkey));
  }, [open, sharedTrack, mention, track?.id, compressedFallback]);

  const share = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!sharedTrack || !message.trim() || !user || isPreparingLink) return;

    try {
      const fallbackPath = compressedFallback;
      const shortUrl = shortLinkRef.current;
      if (!fallbackPath || !shortUrl) throw new Error('The short-link service is unavailable right now. Your post was not published; please close and reopen this dialog to try again.');

      let content = resolveMentions(message.trim(), mentions, nip19.npubEncode);
      if (content.includes(fallbackPath)) content = content.replace(fallbackPath, shortUrl);
      else if (!content.includes(shortUrl)) content = `${content}\n\n${shortUrl}`;
      const tags = trackTags(sharedTrack);
      if (includeArtwork && artworkUrl && !artworkFailed) {
        // Put the image after the share link, even if the message was edited.
        content = `${content}\n\n${artworkUrl}`;
        tags.push(['imeta', `url ${artworkUrl}`, `alt Cover art for ${sharedTrack.title.replace(/\s+/g, ' ').trim().slice(0, 300)}`]);
      }
      await publish({ kind: 1, content, tags });
      setOpen(false);
      toast({ title: 'Shared to Nostr', description: `Your post about “${sharedTrack.title}” was published.` });
    } catch (error) {
      toast({
        title: 'Could not share to Nostr',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setIsPreparingLink(false);
    }
  };

  return <>
    {menuItem ? (
      <DropdownMenuItem onSelect={openShareDialog} disabled={!track}>
        <Share2 className={cn("size-4", iconClassName)} /> Share to Nostr
      </DropdownMenuItem>
    ) : (
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={openShareDialog}
        disabled={!track}
        aria-label="Share to Nostr"
        title="Share to Nostr"
        className={cn("rounded-full size-8 text-muted-foreground hover:text-foreground", className)}
      >
        <Share2 className={cn("size-4", iconClassName)} />
      </Button>
    )}
    <Dialog open={open} onOpenChange={value => { if (!isPending) setOpen(value); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] min-w-0 overflow-y-auto overflow-x-hidden">
        <DialogHeader>
          <DialogTitle>Share to Nostr</DialogTitle>
          <DialogDescription>
            Edit your post before sharing{sharedTrack ? ` “${sharedTrack.title}”` : ''} with your followers.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={share} className="min-w-0 space-y-4">
          <MentionTextarea
            autoFocus
            value={message}
            onChange={value => { userEditedRef.current = true; setMessage(value); }}
            mentions={mentions}
            onMentionsChange={setMentions}
            aria-label="Post message"
            placeholder="Write a message about what you’re listening to…"
            maxLength={5000}
            rows={5}
            wrap="soft"
            className="block h-36 max-h-48 min-w-0 max-w-full resize-y overflow-x-hidden overflow-y-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
            disabled={isPending || isPreparingLink}
          />
          {artworkUrl && !artworkFailed ? <div className="flex items-center gap-3 rounded-lg border bg-muted/30 p-3">
            <img src={artworkUrl} alt={`Cover art for ${sharedTrack?.title ?? 'this audio'}`} onError={() => setArtworkFailed(true)} className="size-16 shrink-0 rounded-md object-cover" />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-center gap-2">
                <Checkbox id={artworkCheckboxId} checked={includeArtwork} onCheckedChange={checked => setIncludeArtwork(checked === true)} disabled={isPending} />
                <label htmlFor={artworkCheckboxId} className="cursor-pointer text-sm font-medium">Include cover art</label>
              </div>
              <p className="text-xs text-muted-foreground">The image link will be added below the Ostrify link in your post.</p>
            </div>
          </div> : <p className="text-xs text-muted-foreground">No cover art available to include. You can still share the link.</p>}
          {!user && <p role="status" className="text-sm text-muted-foreground">Sign in with Nostr to publish this post.</p>}
          {user && (linkError || !compressedFallback) && <p role="status" className="text-sm text-destructive">Could not prepare a short link. Close and reopen this dialog to try again.</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={isPending || isPreparingLink}>Cancel</Button>
            <Button type="submit" disabled={!user || !message.trim() || isPending || isPreparingLink}>
              {isPending ? <><LoaderCircle className="size-4 animate-spin" /> Sharing…</> : isPreparingLink ? <><LoaderCircle className="size-4 animate-spin" /> Preparing short link…</> : <><Share2 className="size-4" /> Share to Nostr</>}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </>;
}
