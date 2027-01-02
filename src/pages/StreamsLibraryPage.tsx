import { useMemo } from 'react';
import { useSeoMeta } from '@unhead/react';
import { ArrowRightLeft, Heart, Trash2, TriangleAlert, Video } from 'lucide-react';
import { LoginArea } from '@/components/auth/LoginArea';
import { LikeButton } from '@/components/music/LikeButton';
import { ShareTrackButton } from '@/components/music/ShareTrackButton';
import { PlayerZapButton } from '@/components/music/PlayerZapButton';
import { useVerifiedEvent } from '@/hooks/useVerifiedEvent';
import { LibrarySyncStatus } from '@/components/music/CollectionHeader';
import { STREAM_GRID_CLASS, StreamGridSkeletons } from '@/components/music/StreamGrid';
import { Button } from '@/components/ui/button';
import { useTunestrPlayer } from '@/lib/tunestrPlayerContext';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { usePlaylist, usePlaylistActions } from '@/hooks/usePlaylists';
import { useToast } from '@/hooks/useToast';
import { OTHER_STREAMS_FAVORITES_IDENTIFIER, OTHER_STREAMS_FAVORITES_TITLE, TUNESTR_FAVORITES_IDENTIFIER } from '@/lib/musicPlaylists';
import { isTuneStrStreamEvent, streamCollectionFor, type TunestrStream } from '@/hooks/useTunestrStreams';
import { useSavedStreams } from '@/hooks/useSavedStreams';
import { sanitizeUrl } from '@/lib/sanitize';

/** Both saved-stream playlists are read together; each stream keeps its own save target. */
const SAVED_STREAM_PLAYLISTS = [TUNESTR_FAVORITES_IDENTIFIER, OTHER_STREAMS_FAVORITES_IDENTIFIER];

export default function StreamsLibraryPage() {
  useSeoMeta({ title: 'Saved Streams — Ostrify' });
  const { user } = useCurrentUser();
  const { openStream } = useTunestrPlayer();
  const tunestrPlaylist = usePlaylist(SAVED_STREAM_PLAYLISTS[0]);
  const otherPlaylist = usePlaylist(SAVED_STREAM_PLAYLISTS[1]);
  const tunestrIds = useMemo(() => tunestrPlaylist.data?.trackIds ?? [], [tunestrPlaylist.data]);
  const savedIds = useMemo(() => [...new Set([...tunestrIds, ...(otherPlaylist.data?.trackIds ?? [])])], [tunestrIds, otherPlaylist.data]);
  const saved = useSavedStreams(savedIds, !!user);
  const streams = saved.streams;

  // TuneStr entries that either don't resolve to a stream or belong to another host.
  // They can be moved to Other Saved Streams or removed from here.
  const resolvedIds = useMemo(() => new Set(streams.map(stream => stream.track.id.toLowerCase())), [streams]);
  const unresolvedTuneStrIds = useMemo(() => tunestrIds.filter(id => !resolvedIds.has(id.toLowerCase())), [tunestrIds, resolvedIds]);
  const otherHostTuneStrStreams = useMemo(() => streams.filter(stream => tunestrIds.includes(stream.track.id) && !isTuneStrStreamEvent(stream.track.event!)), [streams, tunestrIds]);

  if (!user) return <div className="flex flex-col items-center gap-4 px-6 py-24 text-center"><Heart className="size-12 text-primary" /><h1 className="text-2xl font-bold">Saved Streams</h1><p className="max-w-sm text-muted-foreground">Log in with Nostr to save streams to your library across devices.</p><LoginArea className="max-w-60" /></div>;

  const playlistsLoading = tunestrPlaylist.isLoading || otherPlaylist.isLoading;
  const hasRead = tunestrPlaylist.hasReadRelays;
  const partial = tunestrPlaylist.isPartial || otherPlaylist.isPartial || saved.isPartial;
  const fetching = tunestrPlaylist.isFetching || otherPlaylist.isFetching || (saved.isLoading && savedIds.length > 0);
  const failed = tunestrPlaylist.isError || otherPlaylist.isError;
  const resolving = saved.isLoading && savedIds.length > 0;

  return <div className="@container space-y-8 p-4 sm:p-6">
    <header className="rounded-xl bg-gradient-to-br from-violet-900/70 via-slate-950 to-card p-6 sm:p-8"><p className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-violet-200"><Heart className="size-4" /> Your library</p><h1 className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">Saved Streams</h1><p className="mt-2 max-w-2xl text-muted-foreground">Live streams and recordings you’ve saved from any host, synced with your Nostr library.</p></header>
    <LibrarySyncStatus name="Saved streams" hasReadRelays={hasRead} isFetching={fetching} isError={failed || saved.isError} isPartial={partial} onRetry={() => Promise.all([tunestrPlaylist.refetch(), otherPlaylist.refetch(), saved.refetch()])} isRetrying={fetching} extraIssues={saved.isError && streams.length === 0 ? [{ label: "Saved streams couldn't be loaded from the current relays" }] : []} />
    {resolving && streams.length === 0 && <StreamGridSkeletons label="Loading saved streams" />}
    {!playlistsLoading && !resolving && streams.length === 0 && !saved.isError && <div className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">{partial || fetching || failed || !hasRead ? 'Your saved streams may not be fully loaded from your relays yet.' : 'No saved streams yet. Use the heart on any live stream or recording to save it here.'}</div>}
    {streams.length > 0 && <div className={STREAM_GRID_CLASS}>{streams.map(stream => <SavedStreamCard key={stream.id} stream={stream} onOpen={openStream} />)}</div>}
    {saved.missingCount > 0 && !resolving && <p role="status" className="text-sm text-muted-foreground">{saved.missingCount} saved stream(s) are unavailable from the current relays.</p>}
    {/* Only offer removal once every read relay has answered; a slow relay must not make a saved stream look orphaned. */}
    {!resolving && saved.coverage?.complete && unresolvedTuneStrIds.length > 0 && <UnresolvedEntries ids={unresolvedTuneStrIds} />}
    {otherHostTuneStrStreams.length > 0 && <OtherHostEntries streams={otherHostTuneStrStreams} />}
  </div>;
}

/** Saved TuneStr entries that didn't load as streams. Each can be removed. */
function UnresolvedEntries({ ids }: { ids: string[] }) {
  const { removeFromPlaylist } = usePlaylistActions();
  const { toast } = useToast();
  return <section aria-labelledby="unresolved-heading" className="space-y-3">
    <div><h2 id="unresolved-heading" className="flex items-center gap-2 text-lg font-bold"><TriangleAlert className="size-5 text-amber-400" aria-hidden="true" /> Entries that couldn’t be loaded</h2><p className="text-sm text-muted-foreground">These saved TuneStr entries don’t resolve to a stream on your current relays. Remove any you no longer want.</p></div>
    <ul className="space-y-2">{ids.map(id => <li key={id} className="flex items-center justify-between gap-3 rounded-lg border border-border/70 bg-secondary/30 p-3">
      <code className="min-w-0 truncate text-xs text-muted-foreground">{id}</code>
      <Button type="button" variant="outline" size="sm" disabled={removeFromPlaylist.isPending} onClick={() => removeFromPlaylist.mutate({ playlistId: TUNESTR_FAVORITES_IDENTIFIER, trackId: id }, { onSuccess: () => toast({ title: 'Removed from TuneStr Recordings' }), onError: error => toast({ title: 'Could not remove entry', description: error.message, variant: 'destructive' }) })}><Trash2 className="size-4" /> Remove</Button>
    </li>)}</ul>
  </section>;
}

/** TuneStr-list streams that come from other hosts. Each can be moved to Other Saved Streams. */
function OtherHostEntries({ streams }: { streams: TunestrStream[] }) {
  const { addToPlaylist, removeFromPlaylist } = usePlaylistActions();
  const { toast } = useToast();
  const busy = addToPlaylist.isPending || removeFromPlaylist.isPending;
  return <section aria-labelledby="other-host-heading" className="space-y-3">
    <div><h2 id="other-host-heading" className="text-lg font-bold">Saved under TuneStr, from other hosts</h2><p className="text-sm text-muted-foreground">These streams were saved to TuneStr Recordings but come from other hosts. Move them to {OTHER_STREAMS_FAVORITES_TITLE}.</p></div>
    <ul className="space-y-2">{streams.map(stream => <li key={stream.id} className="flex items-center justify-between gap-3 rounded-lg border border-border/70 bg-secondary/30 p-3">
      <span className="min-w-0 truncate text-sm font-medium">{stream.title}</span>
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => {
        // Add to Other Saved Streams first so the stream is never lost if the removal fails.
        addToPlaylist.mutate({ playlistId: OTHER_STREAMS_FAVORITES_IDENTIFIER, trackId: stream.track.id }, {
          onSuccess: () => removeFromPlaylist.mutate({ playlistId: TUNESTR_FAVORITES_IDENTIFIER, trackId: stream.track.id }, {
            onSuccess: () => toast({ title: `Moved to ${OTHER_STREAMS_FAVORITES_TITLE}` }),
            onError: error => toast({ title: `Added to ${OTHER_STREAMS_FAVORITES_TITLE}, but could not remove from TuneStr`, description: error.message, variant: 'destructive' }),
          }),
          onError: error => toast({ title: 'Could not move stream', description: error.message, variant: 'destructive' }),
        });
      }}><ArrowRightLeft className="size-4" /> Move to {OTHER_STREAMS_FAVORITES_TITLE}</Button>
    </li>)}</ul>
  </section>;
}

function SavedStreamCard({ stream, onOpen }: { stream: TunestrStream; onOpen: (stream: TunestrStream) => void }) {
  const image = sanitizeUrl(stream.image);
  const verifiedEvent = useVerifiedEvent(stream.event);
  return <article className="flex flex-col overflow-hidden rounded-xl border border-border/70 bg-secondary/30">
    <button type="button" className="group relative block aspect-video w-full shrink-0 bg-black/80 text-white focus-visible:outline-2 focus-visible:outline-primary" onClick={() => onOpen(stream)} aria-label={`${stream.isLive ? 'Watch live stream' : 'Watch recording'}: ${stream.title}`}>
      {image ? <img src={image} alt="" loading="lazy" className="size-full object-cover transition group-hover:scale-[1.02]" /> : <span className="flex size-full items-center justify-center"><Video className="size-10" /></span>}
      <span className="absolute right-3 top-3 rounded-full bg-black/70 px-2 py-1 text-xs font-bold">{stream.isLive ? 'Live' : 'Recording'}</span>
      <span aria-hidden="true" className="absolute bottom-3 left-3 rounded-full bg-black/70 px-2 py-1 text-xs font-semibold">Watch in Ostrify</span>
    </button>
    <div className="flex flex-1 flex-col p-4"><div className="min-w-0"><h3 className="truncate font-semibold">{stream.title}</h3>{stream.summary && <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{stream.summary}</p>}</div><div className="mt-auto flex items-center justify-end gap-1 pt-3"><LikeButton trackId={stream.track.id} collection={streamCollectionFor(stream.track)} />{verifiedEvent && <PlayerZapButton track={stream.track} className="size-9" iconClassName="size-4" />}<ShareTrackButton track={stream.track} className="size-9" iconClassName="size-4" /></div></div>
  </article>;
}
