import { Link } from 'react-router-dom';
import { useSeoMeta } from '@unhead/react';
import { Heart, Mic, Play, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { podcastFavoriteTrack, useFountainRssEpisodes, useFountainShow, usePodcastFavoriteActions, usePodcastFavorites, usePodcastIndexFeed, type PodcastFavorite } from '@/hooks/usePodcasts';
import { useTracksByIds } from '@/hooks/useTracksByIds';
import { usePlayer } from '@/hooks/usePlayer';
import { QueueActionsMenu } from '@/components/music/QueueActionsMenu';
import { PlayerZapButton } from '@/components/music/PlayerZapButton';
import { TrackArtwork } from '@/components/music/TrackArtwork';
import { LibrarySyncStatus } from '@/components/music/CollectionHeader';
import { QueueCollectionActions } from '@/components/music/QueueCollectionActions';
import { sanitizeUrl } from '@/lib/sanitize';
import { cleanPodcastGuid } from '@/lib/music';

function SavedShowCard({ show, onRemove, pending }: { show: PodcastFavorite; onRemove: () => void; pending: boolean }) {
  const rssDetails = usePodcastIndexFeed(show.source === 'podcast-index' ? show.feedUrl : undefined);
  const fountainDetails = useFountainShow(show.source === 'fountain' ? show.feedGuid : undefined);
  const fountainEpisodes = useFountainRssEpisodes(fountainDetails.data);
  const title = fountainDetails.data?.title ?? rssDetails.data?.title ?? show.title;
  const image = sanitizeUrl(fountainDetails.data?.image) ?? sanitizeUrl(rssDetails.data?.image) ?? sanitizeUrl(show.image);
  const subtitle = fountainDetails.data?.publisher ?? rssDetails.data?.publisher ?? show.publisher;
  const lightningAddress = rssDetails.data?.lightningAddress ?? fountainDetails.data?.lightningAddress ?? fountainEpisodes.data?.find(track => track.lightningAddress)?.lightningAddress;
  const to = show.source === 'nostr' && show.pubkey && /^[0-9a-f]{64}$/i.test(show.pubkey) ? `/podcasts/show/${show.pubkey.toLowerCase()}` : show.source === 'fountain' && show.feedGuid ? `/podcasts/fountain/${encodeURIComponent(show.feedGuid)}` : `/podcasts?source=directory&show=${encodeURIComponent(show.id)}`;
  return <article className="ostrify-audio-card group min-w-0 rounded-xl p-3"><Link to={to} className="block rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"><div className="relative mb-3"><TrackArtwork track={{ id: show.id, title, image, kind: 'podcast' }} className="aspect-square w-full" rounded="rounded-lg" /><span className="ostrify-card-label">Podcast show</span></div><h3 className="truncate font-semibold group-hover:underline">{title}</h3><p className="mt-1 truncate text-sm text-muted-foreground">{subtitle ?? 'Podcast'}</p></Link><div className="mt-2 flex items-center gap-1">{lightningAddress && <PlayerZapButton feedLightning={{ name: title, lightningAddress }} boostagram={{ url: to, title, subtitle, pubkey: show.pubkey, podcastGuid: fountainDetails.data?.feedGuid ?? rssDetails.data?.feedGuid ?? show.feedGuid }} className="size-9" iconClassName="size-4" />}<Button type="button" variant="ghost" size="sm" aria-label={`Remove ${show.title} from saved podcasts`} disabled={pending} onClick={onRemove}><Trash2 className="size-4" /> Remove</Button></div></article>;
}

export default function SavedPodcastsPage() {
  useSeoMeta({ title: 'Saved Podcasts — Ostrify' });
  const favorites = usePodcastFavorites();
  const actions = usePodcastFavoriteActions();
  const player = usePlayer();
  const episodeIds = favorites.data.flatMap(item => item.episode && (/^[0-9a-f]{64}$/i.test(item.id) || /^fountain:episode:id:\S{20}$/.test(item.id) || /^podcast-index:episode:id:\d{1,12}$/.test(item.id)) ? [item.id] : []);
  const episodes = useTracksByIds(episodeIds);
  const shows = favorites.data.filter(item => !item.episode);
  const savedEpisodes = favorites.data.filter(item => item.episode);
  usePodcastIndexFeed(shows[0]?.source === 'podcast-index' && !shows[0].feedId ? shows[0].feedUrl : undefined);
  const tracksById = new Map((episodes.data?.tracks ?? []).map(track => [track.id, track]));
  const getPlayableTrack = (item: PodcastFavorite) => {
    const fallback = podcastFavoriteTrack(item);
    const track = tracksById.get(item.id) ?? fallback;
    return track ? { ...track, kind: 'podcast' as const, artist: track.artist ?? item.publisher, image: track.image ?? item.image, showId: track.showId ?? item.showId, podcastGuid: track.podcastGuid ?? fallback?.podcastGuid ?? cleanPodcastGuid(item.feedGuid), episodeGuid: track.episodeGuid ?? fallback?.episodeGuid ?? cleanPodcastGuid(item.episodeGuid) } : undefined;
  };
  const playable = savedEpisodes.flatMap(item => {
    const track = getPlayableTrack(item);
    return track ? [track] : [];
  });
  const remove = (favorite: PodcastFavorite) => actions.toggleFavorite.mutate({ favorite, saved: false });

  return <div className="space-y-8 p-4 sm:p-6">
    <header className="rounded-xl bg-gradient-to-br from-fuchsia-900 via-purple-950 to-card p-6 sm:p-8">

      <p className="mt-5 flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-fuchsia-200"><Heart className="size-4" /> Your library</p>
      <h1 className="mt-2 text-4xl font-bold tracking-tight">Saved Podcasts</h1>
      <p className="mt-2 text-muted-foreground">Shows and episodes saved to your Nostr account.</p>
    </header>

    {!favorites.isEnabled && <p className="rounded-lg border border-dashed p-6 text-muted-foreground">Log in with Nostr to save podcasts and sync them across your devices.</p>}
    {favorites.isEnabled && <LibrarySyncStatus name="Saved podcasts" hasReadRelays={favorites.hasReadRelays} isFetching={favorites.isFetching} isError={favorites.isError} isPartial={favorites.isPartial} onRetry={() => favorites.refetch()} />}

    <section className="space-y-3">
      <h2 className="flex items-center gap-2 text-2xl font-bold"><Mic className="size-5 text-primary" /> Shows</h2>
      {favorites.isLoading ? <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{Array.from({ length: 3 }, (_, index) => <Skeleton key={index} className="h-20 rounded-xl" />)}</div> : shows.length ? <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{shows.map(show => <SavedShowCard key={show.id} show={show} onRemove={() => remove(show)} pending={actions.toggleFavorite.isPending} />)}</div> : <p className="rounded-lg border border-dashed p-6 text-muted-foreground">{favorites.isPartial ? 'No saved shows were found in the responses received so far.' : 'No shows saved yet. Find a show in Discover Podcasts and choose Save show.'}</p>}
    </section>

    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="flex items-center gap-2 text-2xl font-bold"><Heart className="size-5 text-primary" /> Episodes</h2><p className="text-sm text-muted-foreground">Saved episodes remain in your library even if they disappear from search.</p></div><div className="flex items-center gap-2"><Button type="button" variant="outline" disabled={!playable.length} onClick={() => player.playQueue(playable)}><Play className="size-4" /> Play all</Button><QueueCollectionActions tracks={playable} label="Saved podcast episodes" /></div></div>
      {episodes.isLoading ? <div className="space-y-2">{Array.from({ length: 3 }, (_, index) => <Skeleton key={index} className="h-16 rounded-lg" />)}</div> : savedEpisodes.length ? <div className="space-y-2">{savedEpisodes.map(episode => {
        const playableTrack = getPlayableTrack(episode);
        const track = tracksById.get(episode.id);
        return <article key={episode.id} data-playing={!!playableTrack && player.isPlaying && player.current?.id === playableTrack.id} className="ostrify-audio-card flex items-center gap-3 rounded-xl p-3"><div className="size-12 shrink-0 overflow-hidden rounded-md bg-secondary">{sanitizeUrl(episode.image) && <img src={sanitizeUrl(episode.image)} alt="" className="size-full object-cover" />}</div><button type="button" className="min-w-0 flex-1 text-left" disabled={!playableTrack} onClick={() => { if (playableTrack) player.playQueue([playableTrack]); }}><span className="line-clamp-2 break-words font-semibold hover:text-primary">{track?.title ?? episode.title}</span><span className="mt-1 line-clamp-2 break-words text-sm text-muted-foreground">{episode.publisher ?? track?.artist ?? 'Podcast episode'}</span></button>{playableTrack && <PlayerZapButton track={playableTrack} className="size-8" iconClassName="size-4" />}{playableTrack && <QueueActionsMenu track={playableTrack} />}<Button type="button" variant="ghost" size="icon" aria-label={`Remove ${episode.title} from saved episodes`} disabled={actions.toggleFavorite.isPending} onClick={() => remove(episode)}><Trash2 className="size-4" /></Button></article>;
      })}</div> : <p className="rounded-lg border border-dashed p-6 text-muted-foreground">{favorites.isPartial ? 'No saved episodes were found in the responses received so far.' : 'No episodes saved yet. Save an episode from a show’s page.'}</p>}
      {savedEpisodes.some(item => !getPlayableTrack(item)) && <p className="text-sm text-muted-foreground">Some saved episodes couldn’t be loaded from their source. They remain in your library.</p>}
    </section>
  </div>;
}
