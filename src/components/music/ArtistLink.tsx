import { Link } from "react-router-dom";
import { nip19 } from "nostr-tools";
import { cn } from "@/lib/utils";
import { useAuthor } from "@/hooks/useAuthor";
import { genUserName } from "@/lib/sanitize";
import { useQuery } from '@tanstack/react-query';
import { fetchPodcastIndexEpisodes } from '@/hooks/usePodcasts';

interface ArtistLinkProps {
  pubkey: string;
  artistId?: string;
  artistPubkey?: string;
  /** Only supplied for Podcast Index music, not spoken-word shows. */
  podcastIndexFeedId?: number;
  podcastIndexEpisodeId?: number;
  /** A name in event metadata can describe someone other than the publisher. */
  isUnverifiedArtist?: boolean;
  /** Preferred display name (e.g. the track's `artist` tag). */
  fallbackName?: string;
  className?: string;
  /** Stop click from bubbling to a parent row/card handler. */
  stopPropagation?: boolean;
}

function safeNpubEncode(hex: string): string | undefined {
  try { return nip19.npubEncode(hex); } catch { return undefined; }
}

/** A clickable artist name that navigates to the artist's page. */
export function ArtistLink({ pubkey, artistId, artistPubkey, podcastIndexFeedId, podcastIndexEpisodeId, fallbackName, isUnverifiedArtist, className, stopPropagation = true }: ArtistLinkProps) {
  const validFeedId = typeof podcastIndexFeedId === 'number' && Number.isSafeInteger(podcastIndexFeedId) && podcastIndexFeedId > 0 && podcastIndexFeedId <= 999999999999 ? podcastIndexFeedId : undefined;
  const validEpisodeId = typeof podcastIndexEpisodeId === 'number' && Number.isSafeInteger(podcastIndexEpisodeId) && podcastIndexEpisodeId > 0 && podcastIndexEpisodeId <= 999999999999 ? podcastIndexEpisodeId : undefined;
  const legacyTrack = useQuery({
    queryKey: ['podcast-index', 'artist-link', validEpisodeId ?? 0],
    enabled: !validFeedId && !!validEpisodeId,
    queryFn: ({ signal }) => fetchPodcastIndexEpisodes(validEpisodeId!, AbortSignal.any([signal, AbortSignal.timeout(12000)])),
    staleTime: 10 * 60 * 1000,
    retry: false,
  });
  const feedId = validFeedId ?? (legacyTrack.data?.kind === 'music' ? legacyTrack.data.podcastIndexFeedId : undefined);
  const artistAuthor = useAuthor(artistPubkey);
  const author = useAuthor(fallbackName || artistId ? undefined : pubkey || undefined);
  const name =
    artistAuthor.data?.metadata?.display_name ||
    artistAuthor.data?.metadata?.name ||
    fallbackName ||
    author.data?.metadata?.name ||
    author.data?.metadata?.display_name ||
    genUserName(pubkey);

  if (feedId) {
    return <Link to={`/tuniverse/artist/${feedId}`} onClick={(e) => { if (stopPropagation) e.stopPropagation(); }} className={cn("hover:underline hover:text-foreground focus-visible:underline focus-visible:outline-2 focus-visible:outline-primary", className)} title="Open the Tuniverse artist page">{name}</Link>;
  }
  if (artistId) {
    return <Link to={`/wavlake/artist/${artistId}`} onClick={(e) => { if (stopPropagation) e.stopPropagation(); }} className={cn("hover:underline hover:text-foreground focus-visible:underline", className)}>{name}</Link>;
  }
  if (artistPubkey) {
    const artist = safeNpubEncode(artistPubkey);
    if (!artist) return <span className={className}>{name}</span>;
    const publisher = pubkey && pubkey !== artistPubkey && isUnverifiedArtist ? safeNpubEncode(pubkey) : undefined;
    if (pubkey && pubkey !== artistPubkey && isUnverifiedArtist && !publisher) return <span className={className}>{name}</span>;
    return <span className={className}><Link to={`/${artist}`} onClick={(e) => { if (stopPropagation) e.stopPropagation(); }} className="hover:underline hover:text-foreground focus-visible:underline" title="Open the identified artist’s page">{name}</Link>{publisher && <> <Link to={`/${publisher}`} onClick={(e) => { if (stopPropagation) e.stopPropagation(); }} className="text-xs hover:underline" title="View tracks published by this account">· Publisher</Link></>}</span>;
  }
  if (!pubkey) return <span className={className}>{fallbackName || 'Unknown artist'}</span>;
  if (isUnverifiedArtist) {
    const publisher = safeNpubEncode(pubkey);
    if (!publisher) return <span className={className}>{name}</span>;
    return <span className={className}>{name} <Link to={`/${publisher}`} onClick={(e) => { if (stopPropagation) e.stopPropagation(); }} className="text-xs hover:underline" title="View tracks published by this account">· Publisher</Link></span>;
  }

  const npub = safeNpubEncode(pubkey);
  if (!npub) return <span className={className}>{name}</span>;

  return (
    <Link
      to={`/${npub}`}
      onClick={(e) => {
        if (stopPropagation) e.stopPropagation();
      }}
      className={cn("hover:underline hover:text-foreground focus-visible:underline outline-none", className)}
      title={name}
    >
      {name}
    </Link>
  );
}
