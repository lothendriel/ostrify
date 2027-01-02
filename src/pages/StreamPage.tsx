import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useSeoMeta } from '@unhead/react';
import { LoaderCircle, Play, TriangleAlert, Video } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageStatusBadge } from '@/components/music/PageStatusBadge';
import { isMusicStreamEvent, useTunestrStreamById } from '@/hooks/useTunestrStreams';
import { useTunestrPlayer } from '@/lib/tunestrPlayerContext';

/**
 * Deep link for a shared stream, so a share opens the video player instead of an audio track page.
 * A stream is a replaceable event, so the link carries the stream's own event id. The player opens
 * once per page load: closing it must not immediately reopen it.
 */
export default function StreamPage() {
  const [searchParams] = useSearchParams();
  const { openStream, stream: openVideo } = useTunestrPlayer();
  const rawId = searchParams.get('id') ?? '';
  const eventId = /^[0-9a-f]{64}$/i.test(rawId) ? rawId.toLowerCase() : undefined;
  const stream = useTunestrStreamById(eventId);
  const openedRef = useRef(false);
  const [autoOpened, setAutoOpened] = useState(false);

  useSeoMeta({ title: stream.data ? `${stream.data.title} — Ostrify` : 'Stream — Ostrify' });

  // Open the player once the stream resolves, so the shared link starts playing immediately.
  useEffect(() => {
    if (!stream.data || openedRef.current) return;
    openedRef.current = true;
    setAutoOpened(true);
    openStream(stream.data);
  }, [stream.data, openStream]);

  if (!eventId) {
    return <div className="space-y-3 p-6">
      <h1 className="text-2xl font-bold">Stream not found</h1>
      <p className="text-muted-foreground">This link is missing its stream identifier.</p>
      <Button asChild variant="outline"><Link to="/music?source=streams">Browse streams</Link></Button>
    </div>;
  }

  if (stream.isLoading) {
    return <div className="flex items-center gap-3 p-6 text-muted-foreground" role="status">
      <LoaderCircle className="size-5 animate-spin" aria-hidden="true" /> Opening the stream…
    </div>;
  }

  const data = stream.data;
  if (!data) {
    return <div className="space-y-3 p-6">
      <h1 className="flex items-center gap-2 text-2xl font-bold"><TriangleAlert className="size-5 text-amber-500" aria-hidden="true" /> Stream unavailable</h1>
      <PageStatusBadge showRelaySettingsLink issues={stream.isError ? [{ label: "This stream couldn't be loaded from your relays" }] : []} onRetry={() => stream.refetch()} isRetrying={stream.isFetching} />
      <p className="max-w-xl text-muted-foreground">This stream could not be found on your current relays. It may have ended, been replaced by a newer announcement, or be published to a relay you do not read from.</p>
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="ghost"><Link to="/music?source=streams">Browse live streams</Link></Button>
      </div>
    </div>;
  }

  const playerShowing = !!openVideo && openVideo.id === data.id;
  return <div className="space-y-4 p-4 sm:p-6">
    <header className="flex flex-col gap-4 sm:flex-row sm:items-center">
      {data.image
        ? <img src={data.image} alt="" referrerPolicy="no-referrer" className="aspect-video w-full max-w-sm rounded-xl object-cover" />
        : <div className="flex aspect-video w-full max-w-sm items-center justify-center rounded-xl bg-secondary text-muted-foreground"><Video className="size-10" aria-hidden="true" /></div>}
      <div className="min-w-0 space-y-2">
        <p className="text-sm font-semibold uppercase tracking-wider text-primary">{data.isLive ? 'Live now' : 'Recording'}</p>
        <h1 className="break-words text-2xl font-bold sm:text-3xl">{data.title}</h1>
        {data.summary && <p className="line-clamp-3 text-sm text-muted-foreground">{data.summary}</p>}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button type="button" onClick={() => openStream(data)}>
            <Play className="mr-2 size-4 fill-current" /> {playerShowing ? 'Video open' : 'Watch in Ostrify'}
          </Button>
          <Button asChild variant="ghost"><Link to={`/music?source=${data.event && !isMusicStreamEvent(data.event) ? 'non-music-streams' : 'streams'}`}>Browse streams</Link></Button>
        </div>
        {autoOpened && !playerShowing && <p role="status" className="text-xs text-muted-foreground">The video player was closed. Use “Watch in Ostrify” to open it again.</p>}
      </div>
    </header>
  </div>;
}
