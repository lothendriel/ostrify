import type { NostrFilter } from '@nostrify/nostrify';
import { usePageParam } from '@/hooks/usePageParam';
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { nip19 } from 'nostr-tools';
import { useSeoMeta } from '@unhead/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import { Users, UserPlus, Radio, Disc3, X, Check, CheckCircle2, Copy, Play, Shuffle, ArrowLeft, BarChart3 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { LoginArea } from '@/components/auth/LoginArea';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAuthor } from '@/hooks/useAuthor';
import { useFriends, useNostrFollows } from '@/hooks/useFriends';
import { useFriendLibrary, useFriendStatuses } from '@/hooks/useFriendLibrary';
import { useTracksByIds } from '@/hooks/useTracksByIds';
import { useWavlakeRelease } from '@/hooks/useWavlake';
import { usePodcastIndexMusicRelease } from '@/hooks/usePodcasts';
import { useArtistTracks, useCreditedTracks, groupIntoAlbums } from '@/hooks/useArtistTracks';
import { useRadio } from '@/hooks/useRadio';
import { SharePageButton } from '@/components/music/SharePageButton';
import { ArtistEmbedButton } from '@/components/music/ArtistEmbedButton';
import { FollowButton } from '@/components/music/FollowButton';
import { TrackList } from '@/components/music/TrackList';
import { QueueCollectionActions } from '@/components/music/QueueCollectionActions';
import { MessageFriendButton } from '@/components/music/MessageFriendButton';
import { PlayerZapButton } from '@/components/music/PlayerZapButton';
import { genUserName, sanitizeUrl } from '@/lib/sanitize';
import { useToast } from '@/hooks/useToast';
import { useOstrifyDirectory, type DirectoryPerson } from '@/hooks/useOstrifyDirectory';
import { useFollowedPeople, useMutualPeople } from '@/hooks/useFollowedPeople';
import { usePlayer } from '@/hooks/usePlayer';
import { useProfilePrivacy } from '@/hooks/useProfilePrivacy';
import { savedAlbumPath } from '@/lib/savedAlbums';
import { useAppContext } from '@/hooks/useAppContext';
import { libraryReadRetryOptions, queryLibraryEvents, reconcileLibraryEvent, saveLibraryCoverage, useLibraryRevision } from '@/lib/libraryQuery';
import { getUserDataReadRelays, getUserRelayUrls } from '@/lib/appRelays';
import { outboxEventsForProfile } from '@/lib/outboxRelays';
import { useViewerReadRelays } from '@/hooks/useViewerReadRelays';
import { ProfileFollowers, ProfilePersonCard, retryButtonClass } from '@/components/music/ProfileFollowers';
import { PageStatusBadge, type PageStatusIssue } from '@/components/music/PageStatusBadge';

function Person({ pubkey, children }: { pubkey: string; children?: React.ReactNode }) {
  const { data } = useAuthor(pubkey);
  const name = data?.metadata?.display_name || data?.metadata?.name || genUserName(pubkey);
  const image = sanitizeUrl(data?.metadata?.picture);
  return <div className="flex items-center gap-3 rounded-xl bg-secondary/50 p-3 min-w-0"><div className="size-11 rounded-full bg-muted overflow-hidden shrink-0 flex items-center justify-center">{image ? <img src={image} alt="" loading="lazy" decoding="async" className="size-full object-cover" /> : <Users className="size-5 text-muted-foreground" />}</div><div className="min-w-0 flex-1"><Link to={`/${nip19.npubEncode(pubkey)}`} className="font-semibold truncate block hover:underline">{name}</Link><p className="text-xs text-muted-foreground truncate">{nip19.npubEncode(pubkey).slice(0, 18)}…</p></div>{children}</div>;
}

function Artist({ reference }: { reference: string }) {
  const wavlakeId = reference.startsWith('wavlake:') ? reference.slice(8) : undefined;
  const feedId = reference.startsWith('tuniverse:') ? reference.slice(10) : undefined;
  const { data: wavlake } = useWavlakeRelease('artist', wavlakeId);
  const { data: feed } = usePodcastIndexMusicRelease(feedId ? Number(feedId) : undefined);
  const { data: author } = useAuthor(wavlakeId || feedId ? undefined : reference);
  const name = feedId ? feed?.artist ?? 'Tuniverse artist' : wavlakeId ? wavlake?.title ?? 'Wavlake artist' : author?.metadata?.display_name || author?.metadata?.name || genUserName(reference);
  const picture = sanitizeUrl(feed?.image ?? wavlake?.image ?? author?.metadata?.picture);
  const to = feedId ? `/tuniverse/artist/${feedId}` : wavlakeId ? `/wavlake/artist/${wavlakeId}` : `/${nip19.npubEncode(reference)}`;
  return <Link to={to} className="group block min-w-0 rounded-lg p-2 transition-colors hover:bg-white/[0.08] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"><div className="ostrify-avatar-ring aspect-square w-full rounded-full bg-secondary shadow-lg"><div className="size-full overflow-hidden rounded-full">{picture ? <img src={picture} alt="" loading="lazy" className="size-full object-cover motion-safe:transition-transform motion-safe:group-hover:scale-105" /> : <div className="flex size-full items-center justify-center bg-gradient-to-br from-emerald-900 to-slate-800"><Disc3 className="size-10 text-white/75" /></div>}</div></div><span className="mt-3 block truncate text-left text-sm font-medium">{name}</span><span className="mt-1 block text-left text-xs text-muted-foreground">Artist</span></Link>;
}


/** Shown when some read relays did not finish, so a list may be incomplete. Same wording and retry across profile lists. */
function RelayCoverageNotice({ noun, retrying, onRetry }: { noun: string; retrying: boolean; onRetry: () => void }) {
  return <p role="status" className="text-sm text-muted-foreground">Some relays could not be checked; the {noun} may be incomplete or out of date. <button type="button" className={retryButtonClass} disabled={retrying} onClick={onRetry}>{retrying ? 'Checking…' : 'Try again'}</button></p>;
}

function FollowedPeopleList({ pubkey }: { pubkey: string }) {
  const { nostr } = useNostr();
  const client = useQueryClient();
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const [showAll, setShowAll] = useState(false);
  const privacy = useProfilePrivacy(pubkey);
  const revision = useLibraryRevision(pubkey, 30000, 'ostrify-people');
  const viewerReadRelays = useViewerReadRelays();
  const isOwner = !!user && user.pubkey === pubkey;
  // On your own profile, reuse the MyProfile query and its relay set instead of fetching the same list twice.
  const ownPeople = useFollowedPeople({ enabled: isOwner });
  // On your own profile, also read the write relays your lists were published to.
  const readRelays = isOwner
    ? getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, user.pubkey, config.excludedUserRelays)
    : viewerReadRelays;
  const queryKey = ['public-ostrify-followed-people', pubkey, readRelays.join('|')];
  const people = useQuery({
    queryKey,
    enabled: readRelays.length > 0 && !isOwner,
    queryFn: async ({ signal }) => {
      const filters: NostrFilter[] = [{ kinds: [30000], authors: [pubkey], '#d': ['ostrify-people'], limit: 20 }];
      const result = await queryLibraryEvents(nostr, readRelays, filters, AbortSignal.any([signal, AbortSignal.timeout(6000)]), libraryReadRetryOptions(client, queryKey));
      // The following list is also read from the profile's own write relays.
      const outbox = await outboxEventsForProfile(nostr, readRelays, pubkey, filters, signal);
      saveLibraryCoverage(client, queryKey, {
        complete: result.complete && outbox.complete,
        completedRelays: [...new Set([...result.completedRelays, ...outbox.completedRelays])],
        incompleteRelays: [...new Set([...result.incompleteRelays, ...outbox.incompleteRelays])],
      });
      return {
        event: reconcileLibraryEvent(client, pubkey, 30000, 'ostrify-people', [...result.events, ...outbox.events]) ?? null,
        incomplete: !result.complete || !outbox.complete,
        incompleteRelays: [...new Set([...result.incompleteRelays, ...outbox.incompleteRelays])],
        failedRelays: [...new Set([...result.failedRelays, ...outbox.failedRelays])],
      };
    },
  });
  const eventTags = revision?.tags ?? (isOwner ? ownPeople.data?.tags : people.data?.event?.tags) ?? [];
  const followedPubkeys = [...new Set(eventTags.filter(([name, value]) => name === 'p' && /^[0-9a-f]{64}$/.test(value ?? '') && value !== pubkey).map(([, value]) => value))];
  const visiblePeople = showAll ? followedPubkeys : followedPubkeys.slice(0, 6);
  const mutualPeople = useMutualPeople(pubkey, privacy.isLoading || privacy.isError || privacy.privacyUnknown || privacy.isHidden('people') ? [] : visiblePeople);
  const listLoading = isOwner ? ownPeople.isLoading : people.isLoading;
  const listError = isOwner ? ownPeople.isError && ownPeople.data === undefined : people.isError;
  const listFetching = isOwner ? ownPeople.isFetching : people.isFetching;
  const listIncomplete = isOwner ? ownPeople.isPartial || ownPeople.isError : !!people.data?.failedRelays.length || people.data?.incomplete;
  const refetchList = isOwner ? ownPeople.refetch : people.refetch;
  const showList = !privacy.isLoading && !privacy.isError && !privacy.privacyUnknown && !privacy.isHidden('people') && !listError;
  return <section className="space-y-4 border-t border-border/80 py-5"><div className="flex items-center justify-between gap-3"><h2 className="text-xl font-bold tracking-tight sm:text-2xl">Following</h2>{showList && followedPubkeys.length > 6 && <button type="button" aria-expanded={showAll} aria-controls="public-following-list" onClick={() => setShowAll(value => !value)} className="text-xs font-semibold text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary">{showAll ? 'Show less' : 'See all'}</button>}</div>
    {showList && listIncomplete && <RelayCoverageNotice noun="following list" retrying={listFetching} onRetry={() => void refetchList()} />}
    {!readRelays.length ? <p role="status" className="text-sm text-muted-foreground">Enable a read relay in Settings to view this profile’s following list.</p> : privacy.isLoading || listLoading ? <Skeleton className="h-20 w-full" /> : privacy.isError || listError ? <p role="status" className="text-sm text-muted-foreground">Followed users aren’t available from your relays right now. <button type="button" className={retryButtonClass} disabled={privacy.isFetching || listFetching} onClick={() => void Promise.all([privacy.refetch(), refetchList()])}>{privacy.isFetching || listFetching ? 'Checking…' : 'Try again'}</button></p> : privacy.privacyUnknown ? <p role="status" className="text-sm text-muted-foreground">This profile’s privacy settings couldn’t be checked, so the following list stays hidden for now.</p> : privacy.isHidden('people') ? <p className="text-sm text-muted-foreground">This person has hidden their following list.</p> : !followedPubkeys.length ? <p className="text-sm text-muted-foreground">No public followed users found.</p> : <div id="public-following-list" className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">{visiblePeople.map(person => <ProfilePersonCard key={person} pubkey={person} label={mutualPeople.data?.includes(person) ? 'Ostrify friend' : 'Following'} />)}</div>}
  </section>;
}



function ProfileFriendAction({ pubkey, compact = false }: { pubkey: string; compact?: boolean }) {
  const client = useQueryClient();
  const { user } = useCurrentUser();
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const follows = useFollowedPeople();
  const { toast } = useToast();
  const readRelays = [...new Set([
    ...config.relayMetadata.relays.filter(relay => relay.read).map(relay => relay.url),
    ...getUserRelayUrls(config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? '', 'read', config.excludedUserRelays),
  ])].sort();
  const hasReadRelays = readRelays.length > 0;
  const reciprocalFollow = useQuery({
    queryKey: ['public-ostrify-follow-back', pubkey, user?.pubkey ?? '', readRelays.join('|')],
    enabled: !!user && user.pubkey !== pubkey && hasReadRelays && follows.people.includes(pubkey),
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const { events } = await queryLibraryEvents(nostr, readRelays, [{ kinds: [30000], authors: [pubkey], '#d': ['ostrify-people'], limit: 20 }], AbortSignal.any([signal, AbortSignal.timeout(8000)]));
      const event = reconcileLibraryEvent(client, pubkey, 30000, 'ostrify-people', events);
      return (event?.tags ?? []).some(([name, value]) => name === 'p' && value === user?.pubkey);
    },
  });
  if (!user || user.pubkey === pubkey) return null;
  if (!follows.hasReadRelays) return compact ? null : <p className="text-sm text-muted-foreground">Enable a read relay to add Ostrify friends.</p>;
  if (follows.isLoading) return compact ? <Skeleton className="h-9 w-24 rounded-full" /> : <Skeleton className="h-10 w-40" />;
  if (follows.isError) return compact ? <p role="alert" className="text-xs text-destructive">Friend status unavailable. <button className={retryButtonClass} onClick={() => void follows.refetch()}>Retry</button></p> : <p role="alert" className="text-sm text-destructive">Could not load your Ostrify friends. <button className={retryButtonClass} onClick={() => void follows.refetch()}>Try again</button></p>;
  const isFriend = follows.people.includes(pubkey);
  return <div className="space-y-2"><div className="flex flex-wrap items-center gap-2"><Button type="button" variant={isFriend ? 'secondary' : 'outline'} aria-pressed={isFriend} disabled={follows.toggle.isPending} className={compact ? 'h-9 rounded-full px-4 text-xs' : undefined} onClick={() => follows.toggle.mutate({ pubkey, follow: !isFriend }, {
    onSuccess: () => toast({ title: isFriend ? 'Removed from friends' : 'Added to friends' }),
    onError: error => toast({ title: 'Could not update friends', description: error.message, variant: 'destructive' }),
  })}>{isFriend ? <CheckCircle2 className="size-4" /> : <UserPlus className="size-4" />} {follows.toggle.isPending ? 'Saving…' : isFriend ? 'Following' : 'Follow'}</Button>{reciprocalFollow.data && <span className="text-sm text-muted-foreground">(Follows you)</span>}{isFriend && reciprocalFollow.data && <MessageFriendButton pubkey={pubkey} />}</div>{!compact && <p className="text-sm text-muted-foreground">Following is one-way and immediately adds this person to your Ostrify friends. This relationship is public on Nostr.</p>}</div>;
}

/**
 * The one profile page for every npub/nprofile. Visitors see follow and friend actions;
 * the account owner sees their own publishing controls. Music sections appear only when
 * the account has something to show.
 */
export function ProfilePage({ pubkey }: { pubkey: string }) {
  const player = usePlayer();
  const radio = useRadio();
  const { toast } = useToast();
  const { user } = useCurrentUser();
  const isOwner = user?.pubkey === pubkey;
  const author = useAuthor(pubkey);
  const metadata = author.data?.metadata;
  const name = metadata?.display_name || metadata?.name || genUserName(pubkey);
  useSeoMeta({ title: `${name} — Ostrify` });
  const publisherQuery = useArtistTracks(pubkey);
  const creditedQuery = useCreditedTracks(pubkey);
  const creditedTracks = creditedQuery.data ?? [];

  const library = useFriendLibrary(pubkey);
  const privacy = useProfilePrivacy(pubkey);
  const picture = sanitizeUrl(metadata?.picture);
  const banner = sanitizeUrl(metadata?.banner);
  const liked = library.data?.playlists.find(item => item.id === 'nostr-tunes-liked');
  const regular = (library.data?.playlists ?? []).filter(item => item.id !== 'nostr-tunes-liked');
  const likedTracks = useTracksByIds(privacy.isHidden('liked') ? undefined : liked?.tracks);
  const allTracks = likedTracks.data?.tracks ?? [];
  const publisherTracks = publisherQuery.data ?? [];
  // Tracks this account published, plus tracks other accounts published under this artist's name.
  const artistCredited = creditedTracks.filter(track => !publisherTracks.some(published => published.url === track.url));
  const publisherMusic = [...publisherTracks.filter(track => track.kind === 'music'), ...artistCredited.filter(track => track.kind === 'music')].sort((a, b) => b.createdAt - a.createdAt);
  const publisherOtherAudio = publisherTracks.filter(track => track.kind !== 'music');
  const publishedAudioCount = publisherMusic.length + publisherOtherAudio.length;
  const radioTracks = publisherMusic;
  const publisherAlbums = groupIntoAlbums(publisherMusic).albums;
  const [publisherPage, setPublisherPage] = usePageParam('ppage');
  const [likedPage, setLikedPage] = usePageParam('lpage');
  const normalizedProfileNames = [metadata?.name, metadata?.display_name].filter((value): value is string => !!value).map(value => value.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, ''));
  const hasArtistCredit = publisherMusic.some(track => track.artistPubkey === pubkey || !!track.artist && normalizedProfileNames.includes(track.artist.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, '')));
  const initials = name.trim().split(/\s+/).slice(0, 2).map(part => part[0] ?? '').join('').toUpperCase();
  const copyNpub = async () => {
    try {
      await navigator.clipboard.writeText(nip19.npubEncode(pubkey));
      toast({ title: 'npub copied', description: 'This profile’s Nostr public key is ready to paste.' });
    } catch {
      toast({ title: 'Could not copy npub', description: 'Your browser may not allow clipboard access on this page.', variant: 'destructive' });
    }
  };
  const profileIssues: PageStatusIssue[] = [
    ...(author.isError ? [{ label: author.data?.metadata ? "Couldn't refresh this profile from relays; showing saved details" : "Couldn't load this profile from relays; showing a placeholder name" }] : []),
    ...(author.data?.metadataInvalid ? [{ label: "This profile's details aren't valid JSON, so only a placeholder name is shown" }] : []),
    ...(privacy.isError ? [{ label: "Profile privacy settings couldn't be checked, so public sections are hidden for now" }] : []),
    ...(privacy.privacyUnknown && !privacy.isError ? [{ label: privacy.hasReadRelays ? "This profile's privacy settings couldn't be fully checked, so public sections stay hidden until they can be verified" : "Enable a read relay in Settings to load this profile" }] : []),
    ...(library.isError ? [{ label: "This profile's library couldn't be loaded" }] : []),
    ...(library.isPartial && !library.isError ? [{ label: "Some relays did not finish; this profile's library may be incomplete" }] : []),
    ...(publisherQuery.isError ? [{ label: "Couldn't load audio published by this account" }] : []),
    ...(creditedQuery.isError ? [{ label: "Couldn't load music credited to this account" }] : []),
    ...(likedTracks.isError ? [{ label: "Couldn't load this profile's liked songs" }] : []),
  ];
  const retryProfile = () => Promise.all([
    author.refetch(),
    privacy.refetch(),
    library.refetch(),
    publisherQuery.refetch(),
    creditedQuery.refetch(),
    likedTracks.refetch(),
  ]);
  const profileRetrying = author.isFetching || privacy.isFetching || library.isFetching || publisherQuery.isFetching || creditedQuery.isFetching || likedTracks.isFetching;
  return <div className="min-h-full w-full pb-10">
    <header className="relative isolate flex min-h-[320px] flex-col justify-start gap-5 overflow-hidden ostrify-profile-hero px-5 pb-7 pt-16 sm:min-h-[340px] sm:flex-row sm:items-end sm:gap-6 sm:px-6 sm:pb-7">
      {banner && <img src={banner} alt="" fetchPriority="high" decoding="async" className="absolute inset-0 z-0 size-full object-cover opacity-40" />}
      <div className="absolute inset-0 z-10 bg-gradient-to-t from-[#15141f]/90 via-[#1c1930]/40 to-black/10" aria-hidden="true" />

      <div className="relative z-20 flex min-w-0 flex-col items-start gap-4 sm:flex-row sm:items-end sm:gap-6">
        <div className="size-36 shrink-0 overflow-hidden rounded-full bg-emerald-950 shadow-2xl ring-1 ring-white/15 sm:size-52">{picture ? <img src={picture} alt={name} fetchPriority="high" decoding="async" className="size-full object-cover" /> : <div className="flex size-full items-center justify-center text-4xl font-bold text-white sm:text-6xl">{initials}</div>}</div>
        <div className="min-w-0 pb-1 text-white"><p className="text-sm font-medium">{publisherMusic.length ? hasArtistCredit ? 'Artist & Publisher' : 'Music Publisher' : 'Ostrify profile'}</p><h1 className="mt-1 break-words text-5xl font-extrabold tracking-tight sm:text-7xl lg:text-8xl">{name}</h1><p className="mt-3 text-sm text-white/85">{publisherMusic.length > 0 && <>{publisherMusic.length} published tracks <span className="px-1">·</span> </>}{allTracks.length} liked tracks <span className="px-1">·</span> {library.data?.artists.length ?? 0} artists <span className="px-1">·</span> {library.data?.people.length ?? 0} following</p></div>
      </div>
    </header>
    <div className="min-h-[calc(100vh-9rem)] ostrify-profile-body px-4 sm:px-6 lg:px-7">
      <div className="flex flex-wrap items-center gap-4 py-4 sm:py-5">{publisherMusic.length > 0 && <><Button type="button" size="icon" aria-label="Play published music" className="size-14 rounded-full bg-primary text-primary-foreground hover:bg-primary/90" onClick={() => player.playQueue(publisherMusic)}><Play className="size-6 fill-current" /></Button><Button type="button" variant="ghost" size="icon" aria-label="Shuffle published music" className="size-11 rounded-full text-muted-foreground hover:text-foreground" onClick={() => { if (!player.shuffle) player.toggleShuffle(); player.playQueue(publisherMusic); }}><Shuffle className="size-5" /></Button></>}{allTracks.length > 0 && publisherMusic.length === 0 && <Button type="button" size="icon" aria-label="Play liked songs" className="size-14 rounded-full bg-primary text-primary-foreground hover:bg-primary/90" onClick={() => player.playQueue(allTracks)}><Play className="size-6 fill-current" /></Button>}{(publisherMusic.length > 0 || allTracks.length > 0) && <QueueCollectionActions tracks={publisherMusic.length > 0 ? publisherMusic : allTracks} label={publisherMusic.length > 0 ? 'Published music' : 'Liked songs'} className="size-10" />}{publisherMusic.length > 0 && <Button type="button" variant="outline" className="rounded-full gap-2" onClick={() => radio.startArtistRadio(pubkey, radioTracks)}><Radio className="size-4" /> Start artist radio</Button>}{publishedAudioCount > 0 && !isOwner && <FollowButton pubkey={pubkey} compact noun="artist" />}<ProfileFriendAction pubkey={pubkey} compact /><PlayerZapButton profilePubkey={pubkey} className="size-10 rounded-full border border-white/15 bg-white/[0.04] hover:bg-white/[0.08]" iconClassName="size-4" /><SharePageButton title={name} pagePath={`/${nip19.npubEncode(pubkey)}`} pageType="artist" referenceTags={[['p', pubkey]]} mentionPubkey={pubkey} mentionName={name} />{publisherMusic.length > 0 && <ArtistEmbedButton pubkey={pubkey} title={name} variant="outline" className="size-10" />}{publishedAudioCount > 0 && <Button asChild variant="outline" className="rounded-full gap-2"><Link to={`/artist-dashboard/${nip19.npubEncode(pubkey)}`} aria-label={`Stats for ${name}`}><BarChart3 className="size-4" aria-hidden="true" /> Stats</Link></Button>}<Button type="button" variant="outline" size="icon" aria-label="Copy npub" title="Copy npub" className="rounded-full" onClick={() => void copyNpub()}><Copy className="size-4" /></Button></div>
      {metadata?.about && <p className="mb-5 max-w-4xl whitespace-pre-wrap break-words text-sm leading-5 text-muted-foreground">{metadata.about.trim().replace(/\n[ \t]*\n+/g, '\n')}</p>}
      {profileIssues.length > 0 && <div className="py-4"><PageStatusBadge showRelaySettingsLink issues={profileIssues} onRetry={retryProfile} isRetrying={profileRetrying} /></div>}
      {privacy.isLoading ? <div className="space-y-3 pb-8"><Skeleton className="h-8 w-48" /><Skeleton className="h-56 w-full" /></div> : privacy.isError ? (
        <div className="space-y-3 rounded-lg border border-destructive/40 bg-destructive/10 p-4" role="alert">
          <p className="text-sm font-medium">Couldn’t check this profile’s privacy settings</p>
          <p className="text-sm text-muted-foreground">Public sections stay hidden until they can be checked. Nothing about this profile has been changed.</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void retryProfile()} disabled={profileRetrying}>{profileRetrying ? 'Trying again…' : 'Try again'}</Button>
        </div>
      ) : privacy.privacyUnknown ? (
        <div className="space-y-3 rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground" role="status">
          <p>{privacy.hasReadRelays ? 'This profile’s privacy settings couldn’t be fully checked, so its sections stay hidden until they can be verified.' : 'Enable a read relay in Settings to load this profile.'}</p>
          {privacy.hasReadRelays && <button type="button" className={retryButtonClass} disabled={privacy.isFetching} onClick={() => void retryProfile()}>{privacy.isFetching ? 'Checking…' : 'Try again'}</button>}
        </div>
      ) : !library.hasReadRelays ? (
        <div className="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground">Enable a read relay in Settings to load this profile’s library.</div>
      ) : library.isLoading ? <div className="space-y-4 pb-8"><Skeleton className="h-8 w-48" /><Skeleton className="h-56 w-full" /></div> : library.isError ? (
        <div className="space-y-3 rounded-lg border border-destructive/40 bg-destructive/10 p-4" role="alert">
          <p className="text-sm font-medium">Couldn’t load this profile’s library</p>
          <p className="text-sm text-muted-foreground">Followed artists, playlists, saved albums and liked songs couldn’t be read from relays right now.</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void retryProfile()} disabled={profileRetrying}>{profileRetrying ? 'Trying again…' : 'Try again'}</Button>
        </div>
      ) : <>
        {publisherQuery.isError && <section className="space-y-3 border-t border-border/80 py-5"><p role="alert" className="text-sm text-muted-foreground">Couldn’t load audio published by this account. <button type="button" className={retryButtonClass} disabled={publisherQuery.isFetching} onClick={() => void publisherQuery.refetch()}>{publisherQuery.isFetching ? 'Checking…' : 'Try again'}</button></p></section>}
        {publisherQuery.isLoading && !publisherTracks.length ? <section className="space-y-4 border-t border-border/80 py-5"><Skeleton className="h-7 w-40" /><div className="space-y-2">{Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="h-14 w-full" />)}</div></section> : publisherMusic.length > 0 && <section className="space-y-4 border-t border-border/80 py-5"><div className="flex items-center justify-between gap-3"><div><h2 className="text-xl font-bold tracking-tight sm:text-2xl">Popular</h2><p className="mt-1 text-xs text-muted-foreground">Music published by {name}</p></div><span className="text-xs text-muted-foreground">{publisherMusic.length} tracks</span></div><TrackList tracks={publisherMusic} page={publisherPage} onPageChange={setPublisherPage} /></section>}
        {!privacy.isHidden('artists') && <section className="space-y-4 border-t border-border/80 py-5"><div className="flex items-center justify-between gap-3"><h2 className="text-xl font-bold tracking-tight sm:text-2xl">Followed artists</h2><Link to={`/friends/${nip19.npubEncode(pubkey)}/artists`} className="shrink-0 text-xs font-semibold text-muted-foreground hover:text-foreground">Show all</Link></div>{(!!library.data?.failedRelays.length || library.data?.incomplete) && <RelayCoverageNotice noun="followed artists list" retrying={library.isFetching} onRetry={() => library.refetch()} />}{library.data?.artists.length ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">{library.data.artists.slice(0, 6).map(reference => <Artist key={reference} reference={reference} />)}</div> : <p className="text-sm text-muted-foreground">No public followed artists found.</p>}</section>}
        {!privacy.isHidden('albums') && <section className="space-y-4 border-t border-border/80 py-5"><div className="flex items-center justify-between gap-3"><h2 className="text-xl font-bold tracking-tight sm:text-2xl">Saved albums</h2><span className="text-xs text-muted-foreground">{library.data?.albums.length ?? 0} albums</span></div>{library.data?.albums.length ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">{library.data.albums.slice(0, 6).map(album => <Link key={album.id} to={savedAlbumPath(album)} className="group min-w-0 rounded-lg bg-white/[0.04] p-3"><span className="block aspect-square overflow-hidden rounded-md bg-secondary">{sanitizeUrl(album.image) ? <img src={sanitizeUrl(album.image)} alt="" loading="lazy" decoding="async" className="size-full object-cover" /> : <span className="flex size-full items-center justify-center bg-gradient-to-br from-emerald-900 to-slate-800"><Disc3 className="size-9 text-white/70" /></span>}</span><span className="mt-3 block truncate text-sm font-semibold group-hover:underline">{album.title}</span><span className="mt-1 block truncate text-xs text-muted-foreground">{album.artist ?? 'Nostr album'}</span></Link>)}</div> : <p className="text-sm text-muted-foreground">No public saved albums found.</p>}</section>}
        {publisherAlbums.length > 0 && <section className="space-y-4 border-t border-border/80 py-5"><div className="flex items-center justify-between"><h2 className="text-xl font-bold tracking-tight sm:text-2xl">Discography</h2><span className="text-xs text-muted-foreground">{publisherAlbums.length} releases</span></div><div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">{publisherAlbums.slice(0, 6).map(album => <Link key={album.title} to={`/artist/${nip19.npubEncode(pubkey)}/album?title=${encodeURIComponent(album.title ?? '')}`} className="group min-w-0 rounded-lg bg-white/[0.04] p-3 focus-visible:outline-2 focus-visible:outline-primary"><span className="block aspect-square overflow-hidden rounded-md bg-secondary">{sanitizeUrl(album.image) ? <img src={sanitizeUrl(album.image)} alt="" loading="lazy" className="size-full object-cover transition-transform group-hover:scale-[1.02]" /> : <span className="flex size-full items-center justify-center bg-gradient-to-br from-emerald-900 to-slate-800"><Disc3 className="size-9 text-white/70" /></span>}</span><span className="mt-3 block truncate text-sm font-semibold group-hover:underline">{album.title}</span><span className="mt-1 block text-xs text-muted-foreground">Album · {album.tracks.length} tracks</span></Link>)}</div></section>}
        {publisherOtherAudio.length > 0 && <section className="space-y-4 border-t border-border/80 py-5"><h2 className="text-xl font-bold tracking-tight sm:text-2xl">Other published audio</h2><TrackList tracks={publisherOtherAudio.slice(0, 5)} /></section>}
        {!privacy.isHidden('people') && <><ProfileFollowers pubkey={pubkey} /><FollowedPeopleList pubkey={pubkey} /></>}
        {!privacy.isHidden('playlists') && <section className="space-y-4 border-t border-border/80 py-5"><div className="flex items-center justify-between gap-3"><h2 className="text-xl font-bold tracking-tight sm:text-2xl">Playlists</h2><span className="shrink-0 text-xs font-semibold text-muted-foreground">{regular.length} playlists</span></div>{regular.length ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">{regular.map(playlist => <Link key={playlist.id} to={`/ostrify-playlist/${nip19.npubEncode(pubkey)}?d=${encodeURIComponent(playlist.id)}`} className="min-w-0 rounded-lg bg-white/[0.04] p-3 transition-colors hover:bg-white/[0.1] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">{playlist.image ? <img src={playlist.image} alt="" loading="lazy" decoding="async" className="aspect-square w-full rounded-md object-cover" /> : <span className="flex aspect-square items-center justify-center rounded-md bg-gradient-to-br from-emerald-900 to-slate-800"><Disc3 className="size-10 text-white/70" aria-hidden="true" /></span>}<span className="mt-3 block truncate text-sm font-semibold">{playlist.title}</span><span className="mt-1 block text-xs text-muted-foreground">{playlist.tracks.length} tracks</span></Link>)}</div> : <p className="text-sm text-muted-foreground">No public playlists found.</p>}{library.data?.otherListsUnverified && <p className="text-sm text-muted-foreground">Some public lists couldn’t be checked because their referenced events weren’t available on your relays.</p>}</section>}
        {!privacy.isHidden('liked') && <section className="space-y-4 border-t border-border/80 py-5"><div className="flex items-center justify-between gap-3"><h2 className="text-xl font-bold tracking-tight sm:text-2xl">Liked songs</h2><span className="shrink-0 text-xs font-semibold text-muted-foreground">{allTracks.length} tracks</span></div>{likedTracks.isLoading ? <TrackList tracks={[]} isLoading emptyMessage="Loading liked songs…" /> : likedTracks.isError ? <p role="alert" className="text-sm text-muted-foreground">Couldn’t load liked songs. <button className={retryButtonClass} onClick={() => void likedTracks.refetch()}>Try again</button></p> : allTracks.length ? <TrackList tracks={allTracks} page={likedPage} onPageChange={setLikedPage} emptyMessage="No playable liked songs were found." /> : <p className="text-sm text-muted-foreground">{liked ? 'No playable liked songs were found.' : 'This person has no public liked songs.'}</p>}{!!likedTracks.data?.unavailable && <p className="text-sm text-muted-foreground">{likedTracks.data.unavailable} saved track(s) weren’t available from your relays.</p>}</section>}
      </>}

    </div>
  </div>;
}

function OstrifyDirectory({ me, friendKeys, onFollow, pending }: { me: string; friendKeys: string[]; onFollow: (pubkey: string) => void; pending: boolean }) {
  const directory = useOstrifyDirectory();
  const [term, setTerm] = useState('');
  const people = (directory.data ?? []).filter(person => person.pubkey !== me && person.name.toLocaleLowerCase().includes(term.trim().toLocaleLowerCase()));
  return <section className="space-y-4">
    <div><h2 className="text-2xl font-semibold">Find people on Ostrify</h2><p className="text-sm text-muted-foreground mt-1">People who opted into the public directory. Add someone to follow them as an Ostrify friend. Search covers listings returned by your read relays, so it may be incomplete. <Link to="/settings" className="text-primary underline">Manage your visibility</Link>.</p></div>
    <div className="relative">
      <Input value={term} onChange={event => setTerm(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') setTerm(''); }} placeholder="Search by name" aria-label="Search Ostrify directory by name" maxLength={100} className="pr-10" />
      {term && <button type="button" onClick={() => setTerm('')} aria-label="Clear people search" className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"><X className="size-4" /></button>}
    </div>
    {!term.trim() ? <p className="text-sm text-muted-foreground">Enter a name to find people. Clear your search to hide the results.</p> : !directory.hasReadRelays ? <div className="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground">Enable a read relay in Settings to search the directory.</div> : directory.isLoading ? <div className="grid gap-3 sm:grid-cols-2">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-20 rounded-xl" />)}</div> : directory.isError ? <div className="space-y-3"><PageStatusBadge issues={[{ label: "The Ostrify directory couldn't be loaded from your relays" }]} onRetry={() => directory.refetch()} isRetrying={directory.isFetching} /></div> : people.length === 0 ? <div className="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground">No matching people in the listings loaded from your relays.</div> : <div className="grid gap-3 sm:grid-cols-2">{people.map(person => <DirectoryResult key={person.pubkey} person={person} onFollow={onFollow} isFriend={friendKeys.includes(person.pubkey)} pending={pending} />)}</div>}
  </section>;
}

function DirectoryResult({ person, onFollow, isFriend, pending }: { person: DirectoryPerson; onFollow: (pubkey: string) => void; isFriend: boolean; pending: boolean }) {
  return (
    <div className="flex items-center gap-3 rounded-xl bg-secondary/50 p-3 min-w-0">
      <Link
        to={`/${nip19.npubEncode(person.pubkey)}`}
        aria-label={`View ${person.name}'s Ostrify profile`}
        className="group flex flex-1 min-w-0 items-center gap-3 rounded-md cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        <div className="size-12 rounded-full bg-muted overflow-hidden shrink-0 flex items-center justify-center">
          {person.picture ? <img src={person.picture} alt="" loading="lazy" decoding="async" className="size-full object-cover" /> : <Users className="size-5 text-muted-foreground" />}
        </div>
        <span className="min-w-0"><span className="block font-semibold truncate group-hover:underline">{person.name}</span><span className="block text-xs text-muted-foreground">View profile</span></span>
      </Link>
      <Button size="sm" variant={isFriend ? 'secondary' : 'outline'} disabled={pending || isFriend} onClick={() => onFollow(person.pubkey)}>{isFriend ? <><Check className="size-4" /> Friend</> : <><UserPlus className="size-4" /> Add friend</>}</Button>
    </div>
  );
}

function FriendsHome() {
  const { user } = useCurrentUser();
  const friends = useFriends();
  const follows = useNostrFollows();
  const followedPeople = useFollowedPeople();
  const { toast } = useToast();
  const migrationStarted = useRef(false);
  const [hasStartedMigration, setHasStartedMigration] = useState(false);
  const [migrationRunning, setMigrationRunning] = useState(false);
  const [inviteIdentifier, setInviteIdentifier] = useState("");
  const hasCheckedMigration = followedPeople.data?.tags.some(([name, value]) => name === 'ostrify-migration' && value === 'nip17-friends-v1') ?? false;
  const followingList = followedPeople.people;
  // "Your friends" is only people who follow you back; one-way follows are not friends yet.
  const mutual = useMutualPeople(user?.pubkey, followingList);
  const mutualKeys = new Set(mutual.data ?? []);
  const list = mutual.data ? followingList.filter(pubkey => mutualKeys.has(pubkey)) : [];
  const statuses = useFriendStatuses(followingList, 60_000);
  const outgoingInvites = new Set((friends.data?.outgoing ?? []).map(request => request.to));
  const friendsIssues: PageStatusIssue[] = [
    ...(friends.isError ? [{ label: "Existing friends couldn't be checked for migration; the follow-based friends list is still available" }] : []),
    ...(followedPeople.isError ? [{ label: "Couldn't load your friends" }] : []),
    ...(followedPeople.isPartial && !followedPeople.isLoading ? [{ label: "Some selected relays did not finish; your friends list may be incomplete or out of date. Automatic migration is paused" }] : []),
  ];
  const retryFriends = () => Promise.all([friends.refetch(), followedPeople.refetch()]);
  const friendsRetrying = friends.isFetching || followedPeople.isFetching;
  const inviteToFollowBack = (pubkey: string) => friends.send.mutate({ peer: pubkey, action: 'request' }, {
    onSuccess: () => toast({ title: 'Invite sent', description: 'Your private invite was sent. They can choose to follow you back.' }),
    onError: error => toast({ title: 'Could not send invite', description: error.message, variant: 'destructive' }),
  });
  const addFriend = (pubkey: string) => followedPeople.toggle.mutate({ pubkey, follow: true }, {
    onSuccess: () => toast({ title: 'Added to friends' }),
    onError: error => toast({ title: 'Could not add friend', description: error.message, variant: 'destructive' }),
  });
  const removeFriend = (pubkey: string) => followedPeople.toggle.mutate({ pubkey, follow: false }, {
    onSuccess: () => toast({ title: 'Removed from friends' }),
    onError: error => toast({ title: 'Could not remove friend', description: error.message, variant: 'destructive' }),
  });

  useEffect(() => {
    const oldFriendPubkeys = friends.data?.friends.map(friend => friend.pubkey) ?? [];
    if (!user || !followedPeople.hasReadRelays || followedPeople.isLoading || followedPeople.isError || followedPeople.isPartial || friends.isLoading || friends.isError || hasCheckedMigration || migrationStarted.current) return;
    migrationStarted.current = true;
    setHasStartedMigration(true);
    setMigrationRunning(true);
    void followedPeople.mergePeople.mutateAsync(oldFriendPubkeys).then(() => {
      toast({ title: 'Existing Ostrify friends moved into your friends list' });
    }).catch(error => {
      migrationStarted.current = false;
      setHasStartedMigration(false);
      toast({ title: 'Could not migrate existing friends', description: error instanceof Error ? error.message : 'Please retry from Friends.', variant: 'destructive' });
    }).finally(() => setMigrationRunning(false));
  }, [user, followedPeople.hasReadRelays, followedPeople.isLoading, followedPeople.isError, followedPeople.isPartial, hasCheckedMigration, followedPeople.mergePeople, friends.isLoading, friends.isError, friends.data, toast]);

  if (!user) return <div className="text-center py-20 space-y-4"><Users className="size-12 text-primary mx-auto" /><h1 className="text-3xl font-bold">Friends on Ostrify</h1><p className="text-muted-foreground">Log in to follow people on Ostrify and see their listening activity.</p><LoginArea className="max-w-60" /></div>;
  return <div className="space-y-8">
    <div><h1 className="text-4xl font-bold">Friends</h1><p className="mt-2 text-muted-foreground">Follow someone on Ostrify to add them as a friend instantly. Artist follows stay separate. Ostrify follows are public on Nostr; existing confirmed friends will be added to this public list.</p>{migrationRunning && <p role="status" className="mt-2 text-sm text-muted-foreground">Moving your existing Ostrify friends to your follow list…</p>}<PageStatusBadge className="mt-4" showRelaySettingsLink issues={friendsIssues} onRetry={retryFriends} isRetrying={friendsRetrying} /></div>
    {!followedPeople.hasReadRelays && <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">Enable a read relay in Settings to add Ostrify friends.</p>}
    {friends.isLoading && <p role="status" className="text-sm text-muted-foreground">Checking for existing friends to migrate…</p>}
    {followedPeople.hasReadRelays && !followedPeople.isLoading && !followedPeople.isPartial && !friends.isLoading && !friends.isError && !hasCheckedMigration && !hasStartedMigration && <p className="text-sm text-muted-foreground">Checking for existing friends to migrate…</p>}
    <section className="space-y-3 rounded-xl border border-border/60 bg-secondary/20 p-4 sm:p-5">
      <div><h2 className="text-xl font-semibold">Invite someone to follow you</h2><p className="mt-1 text-sm text-muted-foreground">Enter their Nostr npub to send a private Ostrify invite. They can review your profile and choose to follow you.</p></div>
      <form className="flex flex-col gap-2 sm:flex-row" onSubmit={event => {
        event.preventDefault();
        let recipient: string;
        try {
          const decoded = nip19.decode(inviteIdentifier.trim().replace(/^nostr:/, ""));
          if (decoded.type === "npub") recipient = decoded.data;
          else if (decoded.type === "nprofile") recipient = decoded.data.pubkey;
          else throw new Error("Enter an npub or nprofile.");
        } catch (error) {
          toast({ title: "Invalid Nostr public key", description: error instanceof Error ? error.message : "Enter a valid npub or nprofile.", variant: "destructive" });
          return;
        }
        friends.send.mutate({ peer: recipient, action: "request" }, {
          onSuccess: () => { setInviteIdentifier(""); toast({ title: "Invite sent", description: "Your private Ostrify invite was delivered to their NIP-17 inbox." }); },
          onError: error => toast({ title: "Could not send invite", description: error.message, variant: "destructive" }),
        });
      }}><Input value={inviteIdentifier} onChange={event => setInviteIdentifier(event.target.value)} placeholder="npub1…" aria-label="Nostr public key to invite" autoComplete="off" className="sm:max-w-lg" /><Button type="submit" disabled={friends.send.isPending || !inviteIdentifier.trim()}>{friends.send.isPending ? "Sending…" : "Send invite"}</Button></form>
      {friends.send.isPending && <p role="status" className="text-sm text-muted-foreground">Looking up their NIP-17 inbox and sending your private invite…</p>}
      <p className="text-xs text-muted-foreground">Invites are private Nostr messages. Both you and the recipient need NIP-44 support and NIP-17 DM relays configured.</p>
    </section>
    {friends.isError && <div role="status" className="rounded-lg border border-border p-4 text-sm text-muted-foreground">Private invites may be unavailable until your NIP-17 inbox relays are configured. {friends.error.message}</div>}
    <OstrifyDirectory me={user.pubkey} onFollow={addFriend} friendKeys={followingList} pending={followedPeople.toggle.isPending} />
    {follows.data?.length ? <section className="space-y-3"><h2 className="text-2xl font-semibold">Invite from your Nostr follows</h2><p className="text-sm text-muted-foreground">Send a private Ostrify invite to someone you already follow. They can choose to follow you back; this won’t change your Nostr follow list.</p><div className="max-h-80 space-y-2 overflow-y-auto">{follows.data.filter(pubkey => pubkey !== user.pubkey && !list.includes(pubkey)).map(pubkey => <Person key={pubkey} pubkey={pubkey}><Button size="sm" variant="outline" disabled={friends.send.isPending || outgoingInvites.has(pubkey)} onClick={() => inviteToFollowBack(pubkey)}>{outgoingInvites.has(pubkey) ? 'Invite sent' : friends.send.isPending ? 'Sending…' : 'Invite to follow back'}</Button></Person>)}</div></section> : <p className="text-sm text-muted-foreground">{follows.isLoading ? 'Loading Nostr follows…' : 'No Nostr follows available to add.'}</p>}
      <section className="space-y-3"><h2 className="text-2xl font-semibold">Your friends · {list.length}</h2>{followedPeople.isLoading || mutual.isLoading ? <Skeleton className="h-20 w-full" /> : list.length ? list.map(pubkey => <Person key={pubkey} pubkey={pubkey}><Button size="sm" variant="ghost" disabled={followedPeople.toggle.isPending} onClick={() => removeFriend(pubkey)}>Remove</Button></Person>) : <p className="text-muted-foreground">You haven’t added any friends on Ostrify yet. Search the directory above to get started.</p>}</section>
    <section className="space-y-3"><h2 className="flex items-center gap-2 text-2xl font-semibold"><Radio className="size-5" /> Listening now</h2><p className="text-sm text-muted-foreground">Public music statuses shared by people you follow on Ostrify. Sharing is optional.</p>{statuses.data?.length ? statuses.data.map(status => <div key={status.pubkey} className="space-y-1"><Person pubkey={status.pubkey} /><p className="ml-4 text-sm text-primary">{status.content}</p></div>) : <p className="text-muted-foreground">No friends are sharing a current listening status.</p>}</section>
  </div>;
}

export default function FriendsPage() {
  useSeoMeta({ title: 'Friends — Ostrify' });
  // Profiles are rendered by `ProfilePage` at `/:nip19`; this page is only the friends home.
  return <div className="p-4 sm:p-6 max-w-4xl mx-auto"><FriendsHome /></div>;
}

/** Every followed artist on a profile, as shown publicly. Unlike the library page, this reads that profile's list. */
export function ProfileArtistsPage() {
  const { nip19: identifier } = useParams<{ nip19: string }>();
  let pubkey: string | undefined;
  try {
    const decoded = identifier ? nip19.decode(identifier) : undefined;
    if (decoded?.type === 'npub') pubkey = decoded.data;
    else if (decoded?.type === 'nprofile') pubkey = decoded.data.pubkey;
  } catch { /* invalid identifier */ }
  const library = useFriendLibrary(pubkey);
  const privacy = useProfilePrivacy(pubkey ?? '');
  const author = useAuthor(pubkey);
  const metadata = author.data?.metadata;
  const name = metadata?.display_name || metadata?.name || (pubkey ? genUserName(pubkey) : 'Profile');
  useSeoMeta({ title: `Followed artists — ${name} — Ostrify` });


  if (!pubkey) return <div className="p-4 sm:p-6"><p>Profile not found.</p></div>;
  const profilePath = `/${nip19.npubEncode(pubkey)}`;
  const profileIssues: PageStatusIssue[] = [
    ...(author.isError ? [{ label: author.data?.metadata ? "Couldn't refresh this profile from relays; showing saved details" : "Couldn't load this profile from relays; showing a placeholder name" }] : []),
    ...(author.data?.metadataInvalid ? [{ label: "This profile's details aren't valid JSON, so only a placeholder name is shown" }] : []),
    ...(privacy.isError ? [{ label: "Profile privacy settings couldn't be checked, so followed artists are hidden for now" }] : []),
    ...(privacy.privacyUnknown && !privacy.isError ? [{ label: privacy.hasReadRelays ? "This profile's privacy settings couldn't be fully checked, so followed artists stay hidden until they can be verified" : "Enable a read relay in Settings to load this profile" }] : []),
    ...(library.isError ? [{ label: "Followed artists couldn't be loaded" }] : []),
    ...(library.isPartial && !library.isError ? [{ label: "Some relays did not finish; followed artists may be incomplete" }] : []),
  ];
  const retryProfile = () => Promise.all([author.refetch(), privacy.refetch(), library.refetch()]);
  const profileRetrying = author.isFetching || privacy.isFetching || library.isFetching;
  return <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
    <Link to={profilePath} className="inline-flex items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"><ArrowLeft className="size-4" aria-hidden="true" />Back to {name}</Link>
    <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Followed artists</h1>
    {profileIssues.length > 0 && <PageStatusBadge showRelaySettingsLink issues={profileIssues} onRetry={retryProfile} isRetrying={profileRetrying} />}
    {!privacy.isLoading && !privacy.isError && !privacy.privacyUnknown && !privacy.isHidden('artists') && (!!library.data?.failedRelays.length || library.data?.incomplete) && <RelayCoverageNotice noun="followed artists list" retrying={library.isFetching} onRetry={() => library.refetch()} />}
    {privacy.isLoading ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5"><Skeleton className="h-40 w-full" /><Skeleton className="h-40 w-full" /></div>
      : privacy.isError ? (
        <div className="space-y-3 rounded-lg border border-destructive/40 bg-destructive/10 p-4" role="alert">
          <p className="text-sm font-medium">Couldn’t check this profile’s privacy settings</p>
          <p className="text-sm text-muted-foreground">Followed artists stay hidden until privacy settings can be checked.</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void retryProfile()} disabled={profileRetrying}>{profileRetrying ? 'Trying again…' : 'Try again'}</Button>
        </div>
      ) : privacy.privacyUnknown ? (
        <div className="space-y-3 rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground" role="status">
          <p>{privacy.hasReadRelays ? 'This profile’s privacy settings couldn’t be fully checked, so followed artists stay hidden until they can be verified.' : 'Enable a read relay in Settings to load this profile.'}</p>
          {privacy.hasReadRelays && <button type="button" className={retryButtonClass} disabled={privacy.isFetching} onClick={() => void retryProfile()}>{privacy.isFetching ? 'Checking…' : 'Try again'}</button>}
        </div>
      ) : privacy.isHidden('artists') ? <p className="text-sm text-muted-foreground">{name} doesn’t show followed artists on their profile.</p>
      : !library.hasReadRelays ? <p className="text-sm text-muted-foreground">Enable a read relay in Settings to load followed artists.</p>
      : library.isLoading ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5"><Skeleton className="h-40 w-full" /><Skeleton className="h-40 w-full" /></div>
      : library.isError ? (
        <div className="space-y-3 rounded-lg border border-destructive/40 bg-destructive/10 p-4" role="alert">
          <p className="text-sm font-medium">Couldn’t load followed artists</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void library.refetch()} disabled={library.isFetching}>{library.isFetching ? 'Trying again…' : 'Try again'}</Button>
        </div>
      )
      : library.data?.artists.length ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">{library.data.artists.map(reference => <Artist key={reference} reference={reference} />)}</div>
      : <p className="text-sm text-muted-foreground">No public followed artists found.</p>}
  </div>;
}
