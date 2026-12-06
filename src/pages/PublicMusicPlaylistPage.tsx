import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useSeoMeta } from '@unhead/react';
import { Check, Music, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useSavedPlaylists, useSavedPlaylistActions } from '@/hooks/useSavedPlaylists';
import { savedPlaylistId } from '@/lib/savedPlaylists';
import { usePublicMusicPlaylist } from '@/hooks/usePublicMusicPlaylist';
import { useTracksByIds } from '@/hooks/useTracksByIds';
import { useAuthor } from '@/hooks/useAuthor';
import { genUserName, sanitizeUrl } from '@/lib/sanitize';
import { CollectionHeader } from '@/components/music/CollectionHeader';
import { TrackList } from '@/components/music/TrackList';
import { Skeleton } from '@/components/ui/skeleton';
import { SharePlaylistButton } from '@/components/music/SharePlaylistButton';

export default function PublicMusicPlaylistPage() {
  const { pubkey: identifier } = useParams<{ pubkey: string }>();
  const [searchParams] = useSearchParams();
  const id = searchParams.get('d') ?? undefined;
  const playlistQuery = usePublicMusicPlaylist(identifier, id);
  const playlist = playlistQuery.data;
  const [isRetrying, setIsRetrying] = useState(false);
  const tracksQuery = useTracksByIds(playlist?.trackIds);
  const tracks = tracksQuery.data?.tracks ?? [];
  const authorQuery = useAuthor(playlist?.pubkey);
  const name = authorQuery.data?.metadata?.display_name || authorQuery.data?.metadata?.name || (playlist ? genUserName(playlist.pubkey) : 'Nostr publisher');
  const image = sanitizeUrl(playlist?.image);
  const retryTracks = async () => {
    setIsRetrying(true);
    try {
      await Promise.all([
        tracksQuery.refetch(),
        new Promise<void>(resolve => window.setTimeout(resolve, 600)),
      ]);
    } finally {
      setIsRetrying(false);
    }
  };
  const isRetryPending = isRetrying || tracksQuery.isFetching;
  const { user } = useCurrentUser();
  const savedPlaylists = useSavedPlaylists(!!user);
  const savedActions = useSavedPlaylistActions();
  const ownerDTag = playlist ? (id ?? '') : '';
  const isOwnPlaylist = !!playlist && user?.pubkey === playlist.pubkey;
  const isSaved = !!playlist && savedActions.isSaved(savedPlaylists.data, playlist.pubkey, ownerDTag);
  const toggleSaved = () => {
    if (!playlist || !ownerDTag) return;
    if (isSaved) savedActions.remove.mutate({ id: savedPlaylistId(playlist.pubkey, ownerDTag) });
    else savedActions.save.mutate({ ownerPubkey: playlist.pubkey, ownerDTag });
  };
  useSeoMeta({ title: `${playlist?.title ?? 'Ostrify playlist'} — Ostrify`, description: playlist?.description ?? 'An Ostrify playlist shared on Nostr.' });

  if (playlistQuery.isLoading && !playlistQuery.data) return <div className="space-y-6 p-6"><Skeleton className="h-56 w-full rounded-xl" /><Skeleton className="h-80 w-full rounded-xl" /></div>;
  if (playlistQuery.isError && !playlistQuery.data) return <div className="space-y-3 p-6 text-center"><h1 className="text-2xl font-bold">Couldn’t load this Ostrify playlist</h1><p className="text-muted-foreground">Check your read relays and try again.</p><button type="button" className="rounded-md border px-4 py-2 hover:bg-secondary" onClick={() => void playlistQuery.refetch()}>Retry</button></div>;
  if (!playlist) return <div className="space-y-3 py-24 text-center"><p className="text-muted-foreground">Public Ostrify playlist not found on the configured read relays. It may have been removed or the relays may not have synced it yet.</p></div>;

  return <div>
    <CollectionHeader
      subtitle={`Public Ostrify playlist · ${name}`}
      title={playlist.title}
      description={playlist.description}
      image={image}
      icon={<Music className="size-16 text-white/70" />}
      gradient="linear-gradient(to bottom, hsl(160 45% 24%), transparent)"
      tracks={tracks}
      actions={<>
        <SharePlaylistButton
          playlist={{ id: ownerDTag, pubkey: playlist.pubkey, title: playlist.title, image, isListed: true }}
          curatorName={isOwnPlaylist ? undefined : name}
        />
        {user && !isOwnPlaylist && ownerDTag ? (
        <Button
          variant="outline"
          size="icon"
          className="size-11 rounded-full"
          onClick={toggleSaved}
          disabled={savedActions.save.isPending || savedActions.remove.isPending}
          aria-label={isSaved ? 'Remove playlist from your library' : 'Add playlist to your library'}
          aria-pressed={isSaved}
          title={isSaved ? 'Remove from your library' : 'Add to your library'}
        >
          {isSaved ? <Check className="size-5" /> : <Plus className="size-5" />}
        </Button>
        ) : undefined}
      </>}
    />
    <div className="space-y-4 px-3 sm:px-6">
      {tracksQuery.isError && <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm"><p>Couldn’t load the tracks in this Ostrify playlist. They may be unavailable on your relays or their catalog may be temporarily unreachable.</p><button type="button" className="mt-2 font-medium text-primary underline disabled:cursor-not-allowed disabled:opacity-60" disabled={isRetryPending} onClick={() => void retryTracks()}>{isRetryPending ? 'Retrying…' : 'Retry loading tracks'}</button>{isRetryPending && <p role="status" className="mt-2 text-muted-foreground">Retrying track lookup on your read relays and supported catalogs…</p>}</div>}
      {!!tracksQuery.data?.unavailable && <div role="status" className="rounded-lg border border-border bg-secondary/30 p-4 text-sm text-muted-foreground"><p>{tracksQuery.data.unavailable} of {playlist.trackIds.length} referenced {tracksQuery.data.unavailable === 1 ? 'tracks isn’t' : 'tracks aren’t'} available right now. They may be missing from your read relays, removed, or temporarily unreachable; remaining tracks keep their playlist order.</p><button type="button" className="mt-2 font-medium text-primary underline disabled:cursor-not-allowed disabled:opacity-60" disabled={isRetryPending} onClick={() => void retryTracks()}>{isRetryPending ? 'Retrying…' : 'Retry missing tracks'}</button>{isRetryPending && <p role="status" className="mt-2">Retrying track lookup on your read relays and supported catalogs…</p>}<p className="mt-2 text-xs">If tracks stay unavailable, try enabling additional read relays in <Link to="/settings" className="underline">Settings</Link>.</p></div>}
      <section className="space-y-3"><h2 className="text-2xl font-bold">Tracks</h2><TrackList tracks={tracks} isLoading={(tracksQuery.isLoading && tracks.length === 0) || isRetryPending && tracks.length === 0} emptyMessage="The tracks in this Ostrify playlist weren’t found on your read relays or their sources could not be reached. Retry loading above, or try additional read relays." /></section>
      <p className="text-xs text-muted-foreground">Public Ostrify playlist by {name}</p>
    </div>
  </div>;
}
