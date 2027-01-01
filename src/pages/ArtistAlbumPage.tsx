import { useMemo } from 'react';
import { SaveAlbumButton } from '@/components/music/SaveAlbumButton';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { nip19 } from 'nostr-tools';
import { useSeoMeta } from '@unhead/react';
import { Disc3, Play } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { TrackList } from '@/components/music/TrackList';
import { QueueCollectionActions } from '@/components/music/QueueCollectionActions';
import { PageStatusBadge } from '@/components/music/PageStatusBadge';
import { SharePageButton } from '@/components/music/SharePageButton';
import { EmbedButton } from '@/components/music/EmbedButton';
import { EMBED_COLLECTION_HEIGHT, embedAlbumUrl } from '@/lib/embed';
import { PlayerZapButton } from '@/components/music/PlayerZapButton';
import { useArtistTracks, groupIntoAlbums } from '@/hooks/useArtistTracks';
import { useAuthor } from '@/hooks/useAuthor';
import { usePlayer } from '@/hooks/usePlayer';
import { useAccentColor } from '@/hooks/useAccentColor';
import { sanitizeUrl, genUserName } from '@/lib/sanitize';

export default function ArtistAlbumPage() {
  const { nip19: identifier } = useParams<{ nip19: string }>();
  const [searchParams] = useSearchParams();
  const title = searchParams.get('title')?.trim() ?? '';
  const albumId = searchParams.get('albumId')?.trim() ?? '';
  let pubkey: string | undefined;
  if (identifier) {
    try {
      const decoded = nip19.decode(identifier);
      if (decoded.type === 'npub') pubkey = decoded.data;
      else if (decoded.type === 'nprofile') pubkey = decoded.data.pubkey;
    } catch {
      // Invalid identifiers are handled by the not-found state below.
    }
  }
  const author = useAuthor(pubkey);
  const query = useArtistTracks(pubkey);
  const player = usePlayer();
  const album = useMemo(() => groupIntoAlbums(query.data ?? []).albums.find(item => albumId ? item.id === `id:${albumId}` : item.title?.toLocaleLowerCase() === title.toLocaleLowerCase()), [query.data, albumId, title]);
  const artist = author.data?.metadata?.display_name || author.data?.metadata?.name || (pubkey ? genUserName(pubkey) : 'Nostr artist');
  const accent = useAccentColor(album?.image);
  useSeoMeta({ title: title ? `${title} — ${artist} — Ostrify` : 'Album — Ostrify' });

  if (!pubkey || !title) return <div className="p-6"><h1 className="text-2xl font-bold">Album not found</h1></div>;

  const artistPath = `/${identifier}`;

  if (query.isLoading) return <div className="space-y-6 p-4 sm:p-6"><Skeleton className="h-48 w-full rounded-xl" /><Skeleton className="h-72 w-full rounded-xl" /></div>;
  if (query.isError) return <div className="space-y-4 p-4 sm:p-6">
    <header>
      <p className="text-sm font-semibold uppercase tracking-wider text-brand-violet">Nostr album</p>
      <h1 className="mt-2 break-words text-3xl font-bold tracking-tight sm:text-4xl">{title || 'Album'}</h1>
      <PageStatusBadge className="mt-4" showRelaySettingsLink issues={[{ label: "This album's tracks couldn't be loaded from your relays" }]} onRetry={() => query.refetch()} isRetrying={query.isFetching} />
    </header>
    <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">This album’s tracks couldn’t be loaded from your selected relays right now.</div>
  </div>;
  if (!album) return <div className="space-y-4 p-6"><div className="rounded-lg border border-dashed p-8 text-center"><h1 className="text-2xl font-bold">Album not found</h1><p className="mt-2 text-sm text-muted-foreground">This album title is not present in the tracks currently returned by your relays.</p></div></div>;

  const image = sanitizeUrl(album.image);
  const authorIssues = [
    ...(author.isError ? [{ label: author.data?.metadata ? "Couldn't refresh this artist's profile from relays; showing saved details" : "Couldn't load this artist's profile from relays; showing a placeholder name" }] : []),
    ...(author.data?.metadataInvalid ? [{ label: "This artist's profile details aren't valid JSON; showing a placeholder name" }] : []),
  ];
  return <div className="space-y-6 p-4 sm:p-6">
    <header
      className="flex flex-col items-start gap-5 ostrify-detail-hero rounded-2xl p-5 sm:flex-row sm:items-end sm:p-8 transition-[background] duration-500"
      style={accent ? { backgroundImage: `linear-gradient(to bottom, ${accent}, transparent 85%)` } : undefined}
    >
      <div className="size-40 shrink-0 overflow-hidden rounded-lg bg-secondary shadow-xl sm:size-52">{image ? <img src={image} alt="" fetchPriority="high" decoding="async" className="size-full object-cover" /> : <div className="flex size-full items-center justify-center"><Disc3 className="size-16 text-muted-foreground" /></div>}</div>
      <div className="min-w-0 flex-1"><p className="text-sm font-semibold uppercase tracking-wider text-brand-violet">Nostr album</p><h1 className="mt-2 break-words text-4xl font-extrabold tracking-tight sm:text-6xl">{album.title}</h1><Link to={artistPath} className="mt-3 inline-block text-sm text-muted-foreground hover:text-foreground hover:underline">{artist}</Link><p className="mt-2 text-sm text-muted-foreground">{album.tracks.length} {album.tracks.length === 1 ? 'track' : 'tracks'}</p></div>
    </header>
    {authorIssues.length > 0 && <PageStatusBadge showRelaySettingsLink issues={authorIssues} onRetry={() => author.refetch()} isRetrying={author.isFetching} />}
    <div className="space-y-2"><div className="flex flex-wrap items-center gap-3"><SaveAlbumButton album={{ title: album.title ?? title }} artist={artist} image={image} artistPubkey={pubkey} className="rounded-full" /><Button type="button" size="icon" className="size-12 rounded-full" aria-label={`Play ${album.title}`} onClick={() => player.playTrack(album.tracks[0])}><Play className="size-5 fill-current" /></Button><QueueCollectionActions tracks={album.tracks} label={album.title ?? title} className="size-11" /><SharePageButton title={album.title ?? title} pagePath={`${artistPath}/album?title=${encodeURIComponent(album.title ?? title)}${album.id.startsWith('id:') ? `&albumId=${encodeURIComponent(album.id.slice(3))}` : ''}`} pageType="album" referenceTags={[["p", pubkey], ...album.tracks.slice(0, 10).flatMap(track => track.event ? [["q", track.event.id, "", track.event.pubkey]] : [])]} mentionPubkey={pubkey} mentionName={artist} /><EmbedButton src={embedAlbumUrl(nip19.npubEncode(pubkey), album.title ?? title, album.id.startsWith('id:') ? album.id.slice(3) : undefined)} title={album.title ?? title} height={EMBED_COLLECTION_HEIGHT} label="Embed album player" variant="outline" className="size-10" /><PlayerZapButton profilePubkey={pubkey} className="size-10 rounded-full border border-white/15 bg-white/[0.04] hover:bg-white/[0.08]" iconClassName="size-4" /><span className="text-sm text-muted-foreground">Tracks are grouped by the album name published with each track. Availability depends on your enabled relays.</span></div><p className="text-xs text-muted-foreground">Saved Albums sync across your devices. Private albums are hidden from your Ostrify profile, but bookmark data remains public on Nostr.</p></div>
    <section className="space-y-3"><h2 className="text-2xl font-bold">Tracks</h2><TrackList tracks={album.tracks} /></section>
  </div>;
}
