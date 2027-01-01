import { useParams, useSearchParams } from 'react-router-dom';
import { useSeoMeta } from '@unhead/react';
import { Check, Music, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageStatusBadge, type PageStatusIssue } from '@/components/music/PageStatusBadge';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useSavedPlaylists, useSavedPlaylistActions } from '@/hooks/useSavedPlaylists';
import { savedPlaylistId } from '@/lib/savedPlaylists';
import { usePublicMusicPlaylist } from '@/hooks/usePublicMusicPlaylist';
import { useCollabMergedTrackIds } from '@/hooks/useCollabPlaylists';
import { useTracksByIds } from '@/hooks/useTracksByIds';
import { useAuthor } from '@/hooks/useAuthor';
import { genUserName, sanitizeUrl } from '@/lib/sanitize';
import { CollectionHeader } from '@/components/music/CollectionHeader';
import { TrackList } from '@/components/music/TrackList';
import { Skeleton } from '@/components/ui/skeleton';
import { SharePlaylistButton } from '@/components/music/SharePlaylistButton';
import { EmbedButton } from '@/components/music/EmbedButton';
import { EMBED_COLLECTION_HEIGHT, embedPlaylistUrl } from '@/lib/embed';
import { PlayerZapButton } from '@/components/music/PlayerZapButton';

export default function PublicMusicPlaylistPage() {
  const { pubkey: identifier } = useParams<{ pubkey: string }>();
  const [searchParams] = useSearchParams();
  const id = searchParams.get('d') ?? undefined;
  const playlistQuery = usePublicMusicPlaylist(identifier, id);
  const playlist = playlistQuery.data;
  // Collaborative playlists include collaborator changes that are not folded into the snapshot yet.
  const trackIds = useCollabMergedTrackIds(playlist ? { pubkey: playlist.pubkey, id: playlist.id, event: playlist.event, trackIds: playlist.trackIds, collaborators: playlist.collaborators, appliedOpIds: playlist.appliedOpIds } : undefined);
  const tracksQuery = useTracksByIds(playlist ? trackIds : undefined);
  const tracks = tracksQuery.data?.tracks ?? [];
  const authorQuery = useAuthor(playlist?.pubkey);
  const name = authorQuery.data?.metadata?.display_name || authorQuery.data?.metadata?.name || (playlist ? genUserName(playlist.pubkey) : 'Nostr publisher');
  const image = sanitizeUrl(playlist?.image);
  const isRetryPending = tracksQuery.isFetching || playlistQuery.isFetching;
  const retryPage = () => Promise.all([playlistQuery.refetch(), tracksQuery.refetch()]);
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
  if (playlistQuery.isError && !playlistQuery.data) return <div className="space-y-3 p-6 text-center"><h1 className="text-2xl font-bold">Couldn’t load this Ostrify playlist</h1><PageStatusBadge showRelaySettingsLink issues={[{ label: "This playlist couldn't be loaded from your relays" }]} onRetry={() => playlistQuery.refetch()} isRetrying={playlistQuery.isFetching} /><p className="text-muted-foreground">Check your read relays.</p></div>;
  if (!playlist) return <div className="space-y-3 py-24 text-center"><p className="text-muted-foreground">Public Ostrify playlist not found on the configured read relays. It may have been removed or the relays may not have synced it yet.</p></div>;

  const unavailableTracks = tracksQuery.data?.unavailable ?? 0;
  const pageIssues: PageStatusIssue[] = [
    ...(tracksQuery.isError ? [{ label: "The tracks in this playlist couldn't be loaded" }] : []),
    ...(unavailableTracks > 0 ? [{ label: `${unavailableTracks} of ${trackIds.length} referenced tracks aren't available right now` }] : []),
  ];

  return <div>
    <CollectionHeader
      subtitle={`${playlist.collaborators.length > 0 ? 'Collaborative public Ostrify playlist' : 'Public Ostrify playlist'} · ${name}`}
      title={playlist.title}
      description={playlist.description}
      image={image}
      icon={<Music className="size-16 text-white/70" />}
      gradient="linear-gradient(to bottom, hsl(160 45% 24%), transparent)"
      tracks={tracks}
      actions={<>
        <EmbedButton
          src={embedPlaylistUrl(playlist.pubkey, playlist.id)}
          title={playlist.title}
          height={EMBED_COLLECTION_HEIGHT}
          label="Embed playlist player"
          variant="outline"
          className="size-11"
          iconClassName="size-5"
        />
        <SharePlaylistButton
          playlist={{ id: ownerDTag, pubkey: playlist.pubkey, title: playlist.title, image, isListed: true }}
          curatorName={isOwnPlaylist ? undefined : name}
        />
        {user && !isOwnPlaylist && (
          <PlayerZapButton
            profilePubkey={playlist.pubkey}
            zapEvent={playlist.event}
            tipMessage={"Thanks for this playlist! Tipped from Ostrify."}
            className="size-11 rounded-full border border-white/15 bg-white/[0.04] hover:bg-white/[0.08]"
            iconClassName="size-5"
          />
        )}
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
      <PageStatusBadge showRelaySettingsLink issues={pageIssues} onRetry={retryPage} isRetrying={isRetryPending} />
      {unavailableTracks > 0 && <p role="status" className="text-sm text-muted-foreground">{unavailableTracks} of {trackIds.length} referenced {unavailableTracks === 1 ? 'track isn’t' : 'tracks aren’t'} available right now. They may be missing from your read relays, removed, or temporarily unreachable; remaining tracks keep their playlist order.</p>}
      <section className="space-y-3"><h2 className="text-2xl font-bold">Tracks</h2><TrackList tracks={tracks} isLoading={(tracksQuery.isLoading && tracks.length === 0) || (isRetryPending && tracks.length === 0)} emptyMessage="The tracks in this Ostrify playlist weren’t found on your read relays or their sources could not be reached." /></section>
      <p className="text-xs text-muted-foreground">Public Ostrify playlist by {name}</p>
    </div>
  </div>;
}
