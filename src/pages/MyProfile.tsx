import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useSeoMeta } from '@unhead/react';
import { Library, Music2, UserRound, Mic, Play, Shuffle, Disc3, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EditProfileDialog } from '@/components/music/EditProfileDialog';
import { LoginArea } from '@/components/auth/LoginArea';
import { Skeleton } from '@/components/ui/skeleton';
import { TrackList } from '@/components/music/TrackList';
import { QueueCollectionActions } from '@/components/music/QueueCollectionActions';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { usePlaylists, LIKED_SONGS_ID } from '@/hooks/usePlaylists';
import { useFollowedArtists } from '@/hooks/useFollowedArtists';
import { useFollowedPeople, useMutualPeople } from '@/hooks/useFollowedPeople';
import { useProfilePrivacy } from '@/hooks/useProfilePrivacy';
import { useTracksByIds } from '@/hooks/useTracksByIds';
import { useWavlakeRelease } from '@/hooks/useWavlake';
import { useAuthor } from '@/hooks/useAuthor';
import { genUserName, sanitizeUrl } from '@/lib/sanitize';
import { nip19 } from 'nostr-tools';
import { usePodcastFavorites, usePodcastIndexMusicRelease } from '@/hooks/usePodcasts';
import { useSavedAlbums } from '@/hooks/useSavedAlbums';
import { savedAlbumPath } from '@/lib/savedAlbums';
import { usePlayer } from '@/hooks/usePlayer';
import { ProfileFollowers, retryButtonClass } from '@/components/music/ProfileFollowers';
import { PageStatusBadge, type PageStatusIssue } from '@/components/music/PageStatusBadge';

function FollowedPersonTile({ pubkey, mutual }: { pubkey: string; mutual: boolean }) {
  const author = useAuthor(pubkey);
  const name = author.data?.metadata?.display_name || author.data?.metadata?.name || genUserName(pubkey);
  const picture = sanitizeUrl(author.data?.metadata?.picture);
  return <Link to={`/${nip19.npubEncode(pubkey)}`} className="group block min-w-0 rounded-lg p-2 transition-colors hover:bg-white/[0.08]"><span className="ostrify-avatar-ring block aspect-square w-full rounded-full shadow-lg motion-safe:transition-transform motion-safe:group-hover:scale-105"><span className="block size-full overflow-hidden rounded-full">{picture ? <img src={picture} alt={name} loading="lazy" decoding="async" className="size-full object-cover" /> : <span className="flex size-full items-center justify-center rounded-full bg-secondary"><UserRound className="size-8" /></span>}</span></span><span className="mt-3 block truncate text-sm font-medium">{name}</span><span className="mt-1 block text-xs text-muted-foreground">{mutual ? 'Ostrify friend' : 'Following'}</span></Link>;
}

function ArtistTile({ reference }: { reference: string }) {
  const wavlake = reference.startsWith('wavlake:') ? reference.slice(8) : undefined;
  const tuniverse = reference.startsWith('tuniverse:') ? reference.slice(10) : undefined;
  const artist = useWavlakeRelease('artist', wavlake);
  const feed = usePodcastIndexMusicRelease(tuniverse ? Number(tuniverse) : undefined);
  const author = useAuthor(wavlake || tuniverse ? undefined : reference);
  const name = tuniverse ? feed.data?.artist ?? 'Tuniverse artist' : wavlake ? artist.data?.title ?? 'Wavlake artist' : author.data?.metadata?.display_name || author.data?.metadata?.name || genUserName(reference);
  const picture = sanitizeUrl(tuniverse ? feed.data?.image : wavlake ? artist.data?.image : author.data?.metadata?.picture);
  return <Link to={tuniverse ? `/tuniverse/artist/${tuniverse}` : wavlake ? `/wavlake/artist/${wavlake}` : `/${nip19.npubEncode(reference)}`} className="group block min-w-0 rounded-lg p-2 transition-colors hover:bg-white/[0.08]"><span className="ostrify-avatar-ring block aspect-square w-full rounded-full bg-secondary shadow-lg motion-safe:transition-transform motion-safe:group-hover:scale-105"><span className="block size-full overflow-hidden rounded-full">{picture ? <img src={picture} alt={name} loading="lazy" decoding="async" className="size-full object-cover" /> : <span className="flex size-full items-center justify-center"><Music2 className="size-8" /></span>}</span></span><span className="mt-3 block truncate text-sm font-medium">{name}</span><span className="mt-1 block text-xs text-muted-foreground">{tuniverse ? 'Tuniverse artist' : wavlake ? 'Wavlake artist' : 'Nostr artist'}</span></Link>;
}

export default function MyProfile() {
  const [showAllPeople, setShowAllPeople] = useState(false);
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  useSeoMeta({ title: 'My Profile — Ostrify' });
  const { user, metadata, authorError, metadataInvalid, authorFetching, authorRefetch } = useCurrentUser();
  const playlists = usePlaylists();
  const artists = useFollowedArtists();
  const followedPeople = useFollowedPeople();
  // A background refresh can fail after we already have the saved follow list; keep showing it.
  const followedPeopleError = followedPeople.isError && followedPeople.data === undefined;
  const privacy = useProfilePrivacy();
  const visiblePeople = showAllPeople ? followedPeople.people : followedPeople.people.slice(0, 6);
  const mutualPeople = useMutualPeople(user?.pubkey, privacy.isLoading || privacy.isError || privacy.isHidden('people') ? [] : visiblePeople);
  const podcastFavorites = usePodcastFavorites();
  const savedAlbums = useSavedAlbums();
  const player = usePlayer();
  const liked = playlists.data?.find(list => list.id === LIKED_SONGS_ID);
  const savedTracks = useTracksByIds(privacy.isHidden('liked') ? undefined : liked?.trackIds);
  if (!user) return <div className="py-20 px-6 text-center space-y-4"><UserRound className="size-12 mx-auto text-primary" /><h1 className="text-3xl font-bold">Your music profile</h1><p className="text-muted-foreground">Log in to see your followed artists, liked songs and playlists.</p><LoginArea className="max-w-60" /></div>;
  const name = metadata?.display_name || metadata?.name || genUserName(user.pubkey);
  const picture = sanitizeUrl(metadata?.picture);
  const banner = sanitizeUrl(metadata?.banner);
  const initials = name.trim().split(/\s+/).slice(0, 2).map(part => part[0] ?? '').join('').toUpperCase();
  const regular = (playlists.data ?? []).filter(list => !list.isLiked && !list.isTunestrFavorites && !list.isOtherStreamsFavorites && !list.isOtherStreamsFavorites);
  const tracks = savedTracks.data?.tracks ?? [];
  const profileIssues: PageStatusIssue[] = [
    ...(authorError ? [{ label: metadata ? "Couldn't refresh your profile details from relays; showing saved details" : "Couldn't load your profile details from relays; showing a placeholder name" }] : []),
    ...(metadataInvalid ? [{ label: "Your profile details aren't valid JSON, so only a placeholder name is shown" }] : []),
    ...(privacy.isError ? [{ label: "Couldn't load your profile privacy settings; profile sections are hidden for now" }] : []),
    ...(privacy.privacyUnknown && !privacy.isError ? [{ label: privacy.hasReadRelays ? "Your privacy settings couldn't be fully checked, so profile sections are hidden until they can be verified" : "Enable a read relay in Settings to load your profile sections" }] : []),
    ...(artists.isError ? [{ label: "Couldn't load followed artists" }] : []),
    ...(followedPeopleError ? [{ label: "Couldn't load followed people" }] : []),
    ...(savedAlbums.isError ? [{ label: "Couldn't load saved albums" }] : []),
    ...(podcastFavorites.isError ? [{ label: "Couldn't load saved podcasts" }] : []),
    ...(playlists.isError ? [{ label: "Couldn't load playlists and liked songs" }] : []),
    ...(savedTracks.isError ? [{ label: "Couldn't load your liked songs" }] : []),
    ...(savedTracks.data?.unavailable ? [{ label: `${savedTracks.data.unavailable} saved track${savedTracks.data.unavailable === 1 ? '' : 's'} couldn't be loaded` }] : []),
  ];
  const retryProfile = () => Promise.all([
    authorRefetch(),
    privacy.refetch(),
    artists.refetch(),
    followedPeople.refetch(),
    savedAlbums.refetch(),
    podcastFavorites.refetch(),
    playlists.refetch(),
    savedTracks.refetch(),
  ]);
  const profileRetrying = authorFetching || privacy.isFetching || artists.isFetching || followedPeople.isFetching || savedAlbums.isFetching || podcastFavorites.isFetching || playlists.isFetching || savedTracks.isFetching;
  return <div className="min-h-full w-full pb-10">
    <header className="relative isolate flex min-h-[320px] flex-col justify-start gap-5 overflow-hidden ostrify-profile-hero px-5 pb-7 pt-16 sm:min-h-[340px] sm:flex-row sm:items-end sm:gap-6 sm:px-6 sm:pb-7">
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="absolute right-4 top-4 z-30 gap-1.5 shadow-lg"
        onClick={() => setEditProfileOpen(true)}
      >
        <Pencil className="size-4" aria-hidden="true" />
        Edit profile
      </Button>
      <EditProfileDialog open={editProfileOpen} onOpenChange={setEditProfileOpen} />
      {banner && <img src={banner} alt="" fetchPriority="high" decoding="async" className="absolute inset-0 z-0 size-full object-cover opacity-40" />}
      <div className="absolute inset-0 z-10 bg-gradient-to-t from-[#15141f]/90 via-[#1c1930]/40 to-black/10" aria-hidden="true" />
      <div className="relative z-20 flex min-w-0 flex-col items-start gap-4 sm:flex-row sm:items-end sm:gap-6">
        <div className="size-36 shrink-0 overflow-hidden rounded-full bg-emerald-950 shadow-2xl ring-1 ring-white/15 sm:size-52">{picture ? <img src={picture} alt={name} fetchPriority="high" decoding="async" className="size-full object-cover" /> : <div className="flex size-full items-center justify-center text-4xl font-bold text-white sm:text-6xl">{initials}</div>}</div>
        <div className="min-w-0 flex-1 pb-1 text-white"><p className="text-sm font-medium">Your Ostrify profile</p><h1 className="mt-1 break-words text-5xl font-extrabold tracking-tight sm:text-7xl lg:text-8xl">{name}</h1><p className="mt-3 text-sm text-white/85">{tracks.length} liked {tracks.length === 1 ? 'track' : 'tracks'} · {artists.data?.length ?? 0} artists · {followedPeople.people.length} following</p></div>
      </div>
    </header>

     <div className="min-h-[calc(100vh-9rem)] ostrify-profile-body px-4 sm:px-6 lg:px-7">
      <div className="flex flex-wrap items-center gap-4 py-4 sm:py-5"><button type="button" aria-label="Play liked songs" disabled={!tracks.length} className="grid size-14 place-items-center rounded-full bg-primary text-primary-foreground transition hover:scale-105 disabled:opacity-40" onClick={() => player.playQueue(tracks)}><Play className="size-6 fill-current" /></button><button type="button" aria-label="Shuffle liked songs" disabled={!tracks.length} className="grid size-11 place-items-center rounded-full text-muted-foreground hover:text-foreground disabled:opacity-40" onClick={() => { player.toggleShuffle(); player.playQueue(tracks); }}><Shuffle className="size-5" /></button><QueueCollectionActions tracks={tracks} label="Liked songs" className="size-10" /></div>
      {profileIssues.length > 0 && <div className="py-4"><PageStatusBadge showRelaySettingsLink issues={profileIssues} onRetry={retryProfile} isRetrying={profileRetrying} /></div>}
      {privacy.isLoading ? <div className="space-y-3 pb-8"><Skeleton className="h-8 w-48" /><Skeleton className="h-48 w-full" /></div> : privacy.isError ? (
        <div className="space-y-3 rounded-lg border border-destructive/40 bg-destructive/10 p-4" role="alert">
          <p className="text-sm font-medium">Couldn’t load your profile privacy settings</p>
          <p className="text-sm text-muted-foreground">Your profile sections stay hidden until they can be checked. Nothing has been changed.</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void retryProfile()} disabled={profileRetrying}>
            {profileRetrying ? 'Trying again…' : 'Try again'}
          </Button>
        </div>
      ) : <>
        {metadata?.about && <p className="mb-5 max-w-4xl whitespace-pre-wrap break-words text-sm leading-5 text-muted-foreground">{metadata.about.trim().replace(/\n[ \t]*\n+/g, '\n')}</p>}
        {privacy.privacyUnknown && <div className="mb-5 rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground">{privacy.hasReadRelays ? 'Your privacy settings couldn’t be fully checked, so profile sections stay hidden until they can be verified.' : 'Enable a read relay in Settings to load your profile sections.'}</div>}
        {!privacy.isHidden('artists') && <section className="space-y-4 border-t border-border/80 py-5"><div className="flex items-center justify-between"><h2 className="text-xl font-bold sm:text-2xl">Followed artists</h2><Link to="/artists" className="text-xs font-semibold text-muted-foreground hover:text-foreground">Show all</Link></div>{artists.isLoading ? <Skeleton className="h-40 w-full" /> : artists.isError ? <p className="text-sm text-muted-foreground">Followed artists aren’t available right now.</p> : !artists.hasReadRelays ? <p className="text-sm text-muted-foreground">Enable a read relay in Settings to load followed artists.</p> : artists.data?.length ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">{artists.data.slice(0, 6).map(reference => <ArtistTile key={reference} reference={reference} />)}</div> : <p className="text-sm text-muted-foreground">You aren’t following any artists yet.</p>}</section>}
        {!privacy.isHidden('people') && <ProfileFollowers pubkey={user.pubkey} />}
        {!privacy.isHidden('people') && <section className="space-y-4 border-t border-border/80 py-5"><div className="flex items-center justify-between"><h2 className="text-xl font-bold sm:text-2xl">Following</h2>{followedPeople.people.length > 6 && <button type="button" aria-expanded={showAllPeople} aria-controls="my-following-list" onClick={() => setShowAllPeople(value => !value)} className="text-xs font-semibold text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary">{showAllPeople ? 'Show less' : 'See all'}</button>}</div>{followedPeople.isLoading ? <Skeleton className="h-40 w-full" /> : followedPeopleError ? <p className="text-sm text-muted-foreground">Followed people aren’t available right now.</p> : !followedPeople.hasReadRelays ? <p className="text-sm text-muted-foreground">Enable a read relay in Settings to load who you follow.</p> : followedPeople.people.length ? <div id="my-following-list" className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">{visiblePeople.map(pubkey => <FollowedPersonTile key={pubkey} pubkey={pubkey} mutual={mutualPeople.data?.includes(pubkey) ?? false} />)}</div> : <p className="text-sm text-muted-foreground">You aren’t following anyone on Ostrify yet.</p>}</section>}
        {!privacy.isHidden('albums') && <section className="space-y-4 border-t border-border/80 py-5"><div className="flex items-center justify-between"><h2 className="text-xl font-bold sm:text-2xl">Saved albums</h2><Link to="/saved-albums" className="text-xs font-semibold text-muted-foreground hover:text-foreground">Show all</Link></div>{savedAlbums.isLoading ? <Skeleton className="h-20 w-full" /> : savedAlbums.isError ? <p className="text-sm text-muted-foreground">Saved albums aren’t available right now.</p> : !savedAlbums.hasReadRelays ? <p className="text-sm text-muted-foreground">Enable a read relay in Settings to load saved albums.</p> : savedAlbums.albums.filter(album => album.isListed).length ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6">{savedAlbums.albums.filter(album => album.isListed).slice(0, 6).map(album => <Link key={album.id} to={savedAlbumPath(album)} className="group rounded-lg bg-white/[0.04] p-3 transition-colors hover:bg-white/[0.1]"><span className="flex aspect-square items-center justify-center overflow-hidden rounded-md bg-secondary">{sanitizeUrl(album.image) ? <img src={sanitizeUrl(album.image)} alt="" loading="lazy" decoding="async" className="size-full object-cover" /> : <Disc3 className="size-10 text-white/70" />}</span><span className="mt-3 block truncate text-sm font-semibold">{album.title}</span><span className="mt-1 block truncate text-xs text-muted-foreground">{album.artist ?? (album.source === 'nostr' ? 'Nostr album' : 'Wavlake album')}</span></Link>)}</div> : <p className="text-sm text-muted-foreground">You haven’t saved any public albums yet.</p>}</section>}
        {!privacy.isHidden('podcasts') && <section className="space-y-4 border-t border-border/80 py-5"><div className="flex items-center justify-between"><h2 className="text-xl font-bold sm:text-2xl">Saved podcasts</h2><Link to="/podcast-library" className="text-xs font-semibold text-muted-foreground hover:text-foreground">Show all</Link></div>{podcastFavorites.isLoading ? <Skeleton className="h-20 w-full" /> : podcastFavorites.isError ? <p className="text-sm text-muted-foreground">Saved podcasts aren’t available right now.</p> : !podcastFavorites.hasReadRelays ? <p className="text-sm text-muted-foreground">Enable a read relay in Settings to load saved podcasts.</p> : podcastFavorites.data.length ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6">{podcastFavorites.data.slice(0, 6).map(item => <Link key={item.id} to={item.episode ? '/podcast-library' : item.feedId ? `/podcasts?source=directory&show=${encodeURIComponent(item.id)}` : '/podcast-library'} className="rounded-lg bg-white/[0.04] p-3 transition-colors hover:bg-white/[0.1]">{sanitizeUrl(item.image) ? <img src={sanitizeUrl(item.image)} alt="" loading="lazy" decoding="async" className="aspect-square w-full rounded-md object-cover" /> : <span className="flex aspect-square items-center justify-center rounded-md bg-secondary"><Mic className="size-8" /></span>}<span className="mt-3 block truncate text-sm font-semibold">{item.title}</span><span className="mt-1 block truncate text-xs text-muted-foreground">{item.publisher ?? (item.episode ? 'Podcast episode' : 'Podcast')}</span></Link>)}</div> : <p className="text-sm text-muted-foreground">You haven’t saved any podcasts or episodes yet.</p>}</section>}
        {!privacy.isHidden('playlists') && <section className="space-y-4 border-t border-border/80 py-5"><div className="flex items-center justify-between"><h2 className="text-xl font-bold sm:text-2xl">Playlists</h2><span className="text-xs text-muted-foreground">{regular.length} playlists</span></div>{playlists.isLoading ? <Skeleton className="h-20 w-full" /> : playlists.isError ? <p className="text-sm text-muted-foreground">Playlists aren’t available right now.</p> : !playlists.hasReadRelays ? <p className="text-sm text-muted-foreground">Enable a read relay in Settings to load your playlists.</p> : regular.length ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6">{regular.map(list => <Link key={list.id} to={`/playlist/${encodeURIComponent(list.id)}`} className="rounded-lg bg-white/[0.04] p-3 transition-colors hover:bg-white/[0.1]">{sanitizeUrl(list.image) ? <img src={sanitizeUrl(list.image)} alt="" loading="lazy" decoding="async" className="aspect-square w-full rounded-md object-cover" /> : <span className="flex aspect-square items-center justify-center rounded-md bg-gradient-to-br from-emerald-900 to-slate-800"><Library className="size-10 text-white/70" /></span>}<span className="mt-3 block truncate text-sm font-semibold">{list.title}</span><span className="mt-1 block text-xs text-muted-foreground">{list.trackIds.length} tracks</span></Link>)}</div> : <p className="text-sm text-muted-foreground">You haven’t created a music playlist yet.</p>}</section>}
        {!privacy.isHidden('liked') && <section className="space-y-4 border-t border-border/80 py-5"><div className="flex items-center justify-between"><h2 className="text-xl font-bold sm:text-2xl">Liked songs</h2><Link to="/liked" className="text-xs font-semibold text-muted-foreground hover:text-foreground">Show all</Link></div>{playlists.isLoading || savedTracks.isLoading ? <TrackList tracks={[]} isLoading /> : playlists.isError ? <p className="text-sm text-muted-foreground">Liked songs aren’t available right now.</p> : !playlists.hasReadRelays ? <p className="text-sm text-muted-foreground">Enable a read relay in Settings to load liked songs.</p> : savedTracks.isError ? <p role="alert" className="text-sm text-muted-foreground">Couldn’t load liked songs. <button type="button" className={retryButtonClass} disabled={savedTracks.isFetching} onClick={() => void savedTracks.refetch()}>{savedTracks.isFetching ? 'Checking…' : 'Try again'}</button></p> : tracks.length ? <TrackList tracks={tracks} /> : <p className="text-sm text-muted-foreground">You haven’t liked any songs yet.</p>}</section>}
      </>}
    </div>
  </div>;
}
