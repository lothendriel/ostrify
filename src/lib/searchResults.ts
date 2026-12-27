import type { Track } from '@/lib/music';
import { isLocalTrack } from '@/lib/music';
import type { PlayerState } from '@/contexts/PlayerContext';
import { playTrackFrom, type SeekablePlayer } from '@/lib/queue';
import type { CatalogItem } from '@/hooks/useWavlake';
import type { PodcastIndexMusicShow, PodcastFavorite, PodcastShow } from '@/hooks/usePodcasts';
import type { RadioStation } from '@/hooks/useRadioFavorites';
import type { DirectoryPerson } from '@/hooks/useOstrifyDirectory';
import type { SavedAudiobook } from '@/hooks/useAudiobookLibrary';
import { audiobookPath } from '@/hooks/useAudiobookLibrary';
import type { SavedAlbum } from '@/lib/savedAlbums';
import { savedAlbumPath } from '@/lib/savedAlbums';
import type { Playlist } from '@/hooks/usePlaylists';
import { audioDetailPath } from '@/lib/audioDetail';
import { sanitizeUrl } from '@/lib/sanitize';
import { normalizeSearchText, scoreSearchItem, type ParsedSearchQuery, type SearchableFields } from '@/lib/searchMatch';
import { radioStationTrack } from '@/lib/radio';
import { nip19 } from 'nostr-tools';

export type SearchSourceId = 'nostr' | 'wavlake' | 'podcast-index' | 'librivox' | 'gutenberg' | 'radio-browser' | 'library';

export type SearchSourceBadge =
  | 'Nostr'
  | 'Wavlake'
  | 'Podcast Index'
  | 'LibriVox'
  | 'Gutenberg'
  | 'Radio'
  | 'Local file'
  | 'Your library';

export type SearchContentType = 'music' | 'podcasts' | 'audiobooks' | 'radio' | 'people';
export type TopResultKind = 'track' | 'artist' | 'album' | 'show' | 'playlist' | 'audiobook' | 'person' | 'radio' | 'lyrics';

export interface FollowedArtistResult {
  ref: string;
  name: string;
  image?: string;
  href: string;
  source: 'wavlake' | 'tuniverse' | 'nostr';
  pubkey?: string;
  artistId?: string;
  feedId?: number;
}

export interface LibrarySearchStatus {
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
  retry: () => Promise<unknown>;
}

export interface LibrarySearchResults {
  /** Playable tracks saved in the user's library: Liked Songs, playlists and saved episodes. */
  tracks: Track[];
  /** Tracks only in the private, browser-local listening history. */
  historyTracks: Track[];
  /** Audio files stored in this browser. Never uploaded. */
  localTracks: Track[];
  /** Raw ids in the user's Liked Songs collection, used for the liked-track ranking boost. */
  likedTrackIds: string[];
  playlists: Playlist[];
  savedAlbums: SavedAlbum[];
  followedArtists: FollowedArtistResult[];
  savedShows: PodcastFavorite[];
  savedEpisodes: Track[];
  savedBooks: SavedAudiobook[];
  status: LibrarySearchStatus;
  /** True when there is anything in the user's library that could match. */
  hasLibraryItems: boolean;
  /** False for signed-out visitors, who only have browser-local files. */
  isSignedIn: boolean;
}

export interface LyricsSearchHit {
  id: string;
  track: Track;
  kind: 'lyrics' | 'transcript';
  /** Start time of the matching line in seconds, when the text is timed. */
  timestamp?: number;
  line: string;
  snippet: string;
  synced: boolean;
}

export interface LyricsSearchResults {
  hits: LyricsSearchHit[];
  /** Number of metadata candidates whose lyrics/transcript were checked. */
  searched: number;
  /** Candidates not checked because the bounded cap was reached. */
  skipped: number;
  /** Candidates checked that have no loadable lyrics or transcript. */
  unavailable: number;
  isLoading: boolean;
  isError: boolean;
  retry?: () => Promise<unknown>;
}

export interface TopSearchResult {
  id: string;
  kind: TopResultKind;
  contentType: SearchContentType;
  title: string;
  subtitle: string;
  image?: string;
  href?: string;
  track?: Track;
  badge: SearchSourceBadge;
  sourceId: SearchSourceId;
  /** Every source this deduplicated item represents, used by the source filter. */
  sourceIds: SearchSourceId[];
  /** Clear library labelling such as "In your library", "Recently played" or "Local file". */
  libraryLabel?: string;
  inLibrary?: boolean;
  isLiked?: boolean;
  isFollowedArtist?: boolean;
  playable?: boolean;
  createdAt?: number;
  duration?: number;
  lyricsKind?: 'lyrics' | 'transcript';
  timestamp?: number;
  snippet?: string;
  score: number;
  fields: SearchableFields;
}

export const SEARCH_SOURCE_OPTIONS: { id: SearchSourceId; label: string }[] = [
  { id: 'nostr', label: 'Nostr' },
  { id: 'wavlake', label: 'Wavlake' },
  { id: 'podcast-index', label: 'Podcast Index' },
  { id: 'librivox', label: 'LibriVox' },
  { id: 'gutenberg', label: 'Gutenberg' },
  { id: 'radio-browser', label: 'Radio Browser' },
  { id: 'library', label: 'Your library & local files' },
];

export type SearchSort = 'relevance' | 'recent' | 'title';
export type SearchDuration = 'any' | 'short' | 'medium' | 'long';
export type SearchKindFilter = 'all' | TopResultKind;

/** Result filters for the search page. Every value is stored in the URL so a view can be shared. */
export interface SearchFilters {
  /** Content-type tabs (`?type=`). Empty means All. Unknown values fall back to All. */
  types: SearchContentType[];
  /** Selected sources (`?source=`), multi-select. Empty means every source. */
  sources: SearchSourceId[];
  /** Result format (`?kind=`). `all` disables the filter. */
  kind: SearchKindFilter;
  /** Audio length (`?duration=`). `any` disables the filter. */
  duration: SearchDuration;
  /** Inclusive lower bound for the publish date (`?from=`, YYYY-MM-DD, UTC). */
  dateFrom?: string;
  /** Inclusive upper bound for the publish date (`?to=`, YYYY-MM-DD, UTC). */
  dateTo?: string;
  /** Ordering (`?sort=`). Relevance is the default. */
  sort: SearchSort;
}

export const SEARCH_CONTENT_TYPES: { id: SearchContentType; label: string }[] = [
  { id: 'music', label: 'Music' },
  { id: 'podcasts', label: 'Podcasts' },
  { id: 'audiobooks', label: 'Audiobooks' },
  { id: 'radio', label: 'Live radio' },
  { id: 'people', label: 'People' },
];

/** A content-type tab of the results page: All, or one content type. */
export type SearchTypeTab = 'all' | SearchContentType;
export const SEARCH_TYPE_TABS: { id: SearchTypeTab; label: string }[] = [{ id: 'all', label: 'All' }, ...SEARCH_CONTENT_TYPES];

/** The player actions needed to start a search result playing. */
export type SearchPlayback = Pick<PlayerState, 'current' | 'playStation' | 'playTrack'> & SeekablePlayer;

/**
 * Start a search result playing. A lyrics or transcript hit starts at its matched line: the track
 * is sought when it is already the current one, otherwise it joins the queue and begins at that
 * moment. Live radio always tunes in live. Returns false when there is nothing to play.
 */
export function playSearchResult(player: SearchPlayback, result: TopSearchResult): boolean {
  const track = result.track;
  if (!track) return false;
  if (track.source === 'radio-browser') {
    player.playStation(track);
    return true;
  }
  if (result.timestamp !== undefined) playTrackFrom(player, track, result.timestamp);
  else player.playTrack(track);
  return true;
}

export const SEARCH_KIND_OPTIONS: { id: SearchKindFilter; label: string }[] = [
  { id: 'all', label: 'All formats' },
  { id: 'track', label: 'Songs & episodes' },
  { id: 'lyrics', label: 'Lyrics & transcripts' },
  { id: 'artist', label: 'Artists' },
  { id: 'album', label: 'Albums' },
  { id: 'playlist', label: 'Playlists' },
  { id: 'show', label: 'Podcast shows' },
  { id: 'audiobook', label: 'Audiobooks' },
  { id: 'radio', label: 'Live radio' },
  { id: 'person', label: 'People & publishers' },
];

export const SEARCH_SORT_OPTIONS: { id: SearchSort; label: string }[] = [
  { id: 'relevance', label: 'Relevance' },
  { id: 'recent', label: 'Recently published' },
  { id: 'title', label: 'Title A–Z' },
];

export const SEARCH_DURATION_OPTIONS: { id: SearchDuration; label: string }[] = [
  { id: 'any', label: 'Any length' },
  { id: 'short', label: 'Under 4 minutes' },
  { id: 'medium', label: '4–20 minutes' },
  { id: 'long', label: 'Over 20 minutes' },
];

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const SHORT_MAX_SECONDS = 4 * 60;
const LONG_MIN_SECONDS = 20 * 60;

export const DEFAULT_SEARCH_FILTERS: SearchFilters = {
  types: [],
  sources: [],
  kind: 'all',
  duration: 'any',
  sort: 'relevance',
};

/** Length bucket of an audio item in seconds, or undefined when its duration is unknown. */
export function durationBucket(seconds: number | undefined): SearchDuration | undefined {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  if (seconds < SHORT_MAX_SECONDS) return 'short';
  return seconds <= LONG_MIN_SECONDS ? 'medium' : 'long';
}

function validDate(value: string | null | undefined): string | undefined {
  return value && DATE_ONLY.test(value) && Number.isFinite(Date.parse(value)) ? value : undefined;
}

function listParam(value: string | null): string[] {
  return (value ?? '').split(',').map(item => item.trim()).filter(Boolean);
}

/** Read filters from URL parameters. Unknown or stale values fall back to their defaults. */
export function parseSearchFilters(params: URLSearchParams): SearchFilters {
  const types = listParam(params.get('type')).filter((id): id is SearchContentType => SEARCH_CONTENT_TYPES.some(type => type.id === id));
  const sources = listParam(params.get('source')).filter((id): id is SearchSourceId => SEARCH_SOURCE_OPTIONS.some(source => source.id === id));
  const kindValue = params.get('kind');
  const durationValue = params.get('duration');
  const sortValue = params.get('sort');
  return {
    types: [...new Set(types)],
    sources: [...new Set(sources)],
    kind: SEARCH_KIND_OPTIONS.some(option => option.id === kindValue) ? kindValue as SearchKindFilter : 'all',
    duration: SEARCH_DURATION_OPTIONS.some(option => option.id === durationValue) ? durationValue as SearchDuration : 'any',
    dateFrom: validDate(params.get('from')),
    dateTo: validDate(params.get('to')),
    sort: SEARCH_SORT_OPTIONS.some(option => option.id === sortValue) ? sortValue as SearchSort : 'relevance',
  };
}

/** Write filters back to URL parameters, dropping the ones set to their default. */
export function writeSearchFilters(params: URLSearchParams, filters: SearchFilters): URLSearchParams {
  const next = new URLSearchParams(params);
  if (filters.types.length === 1) next.set('type', filters.types[0]);
  else next.delete('type');
  if (filters.sources.length) next.set('source', filters.sources.join(','));
  else next.delete('source');
  if (filters.kind !== 'all') next.set('kind', filters.kind);
  else next.delete('kind');
  if (filters.duration !== 'any') next.set('duration', filters.duration);
  else next.delete('duration');
  if (filters.dateFrom) next.set('from', filters.dateFrom);
  else next.delete('from');
  if (filters.dateTo) next.set('to', filters.dateTo);
  else next.delete('to');
  if (filters.sort !== 'relevance') next.set('sort', filters.sort);
  else next.delete('sort');
  return next;
}

/** True when any filter other than the defaults narrows the results. */
export function hasActiveSearchFilters(filters: SearchFilters): boolean {
  return filters.types.length > 0 || filters.sources.length > 0 || filters.kind !== 'all' || filters.duration !== 'any' || !!filters.dateFrom || !!filters.dateTo;
}

/** Short labels for the active filters, shown as removable chips. */
export function describeSearchFilters(filters: SearchFilters): { label: string; group: 'kind' | 'sources' | 'duration' | 'dates' }[] {
  const chips: { label: string; group: 'kind' | 'sources' | 'duration' | 'dates' }[] = [];
  if (filters.kind !== 'all') chips.push({ group: 'kind', label: SEARCH_KIND_OPTIONS.find(option => option.id === filters.kind)?.label ?? filters.kind });
  for (const source of filters.sources) chips.push({ group: 'sources', label: SEARCH_SOURCE_OPTIONS.find(option => option.id === source)?.label ?? source });
  if (filters.duration !== 'any') chips.push({ group: 'duration', label: SEARCH_DURATION_OPTIONS.find(option => option.id === filters.duration)?.label ?? filters.duration });
  if (filters.dateFrom || filters.dateTo) {
    const from = filters.dateFrom ?? '…';
    const to = filters.dateTo ?? '…';
    chips.push({ group: 'dates', label: filters.dateFrom && filters.dateTo ? `${from} to ${to}` : filters.dateFrom ? `From ${from}` : `Until ${to}` });
  }
  return chips;
}

/** The subset of a search item's properties the filters apply to. `TopSearchResult` satisfies it directly. */
export interface SearchFilterTarget {
  /** Shown title, used to order results alphabetically. */
  title: string;
  contentType: SearchContentType;
  kind: TopResultKind;
  sourceIds: SearchSourceId[];
  duration?: number;
  createdAt?: number;
}

/** UTC day boundaries for the date filter, as unix seconds. `to` is exclusive (start of the next day). */
function dateBounds(filters: SearchFilters): { from: number | undefined; to: number | undefined } {
  const from = filters.dateFrom ? Date.parse(filters.dateFrom) / 1000 : undefined;
  const to = filters.dateTo ? Date.parse(filters.dateTo) / 1000 + 86400 : undefined;
  return { from, to };
}

export function matchesSearchFilters(item: SearchFilterTarget, filters: SearchFilters): boolean {
  if (filters.types.length && !filters.types.includes(item.contentType)) return false;
  if (filters.sources.length && !item.sourceIds.some(source => filters.sources.includes(source))) return false;
  if (filters.kind !== 'all' && item.kind !== filters.kind) return false;
  // Length and date filters need a known value; items without one cannot satisfy them.
  if (filters.duration !== 'any' && durationBucket(item.duration) !== filters.duration) return false;
  if (filters.dateFrom || filters.dateTo) {
    if (!item.createdAt || item.createdAt <= 0) return false;
    const { from, to } = dateBounds(filters);
    if (from !== undefined && item.createdAt < from) return false;
    if (to !== undefined && item.createdAt >= to) return false;
  }
  return true;
}

/** Order already-relevant items by the chosen sort. Relevance keeps the incoming order. */
export function applySearchSort<T>(
  items: readonly T[],
  sort: SearchSort,
  describe: (item: T) => Pick<SearchFilterTarget, 'title' | 'createdAt'>,
): T[] {
  const list = [...items];
  if (sort === 'recent') {
    list.sort((a, b) => (describe(b).createdAt ?? 0) - (describe(a).createdAt ?? 0) || describe(a).title.localeCompare(describe(b).title));
  } else if (sort === 'title') {
    list.sort((a, b) => describe(a).title.localeCompare(describe(b).title));
  }
  return list;
}

/** Keep the items that pass the filters and order them by the chosen sort. */
export function refineSearchItems<T>(items: readonly T[], filters: SearchFilters, target: (item: T) => SearchFilterTarget): T[] {
  const kept: T[] = [];
  for (const item of items) if (matchesSearchFilters(target(item), filters)) kept.push(item);
  return applySearchSort(kept, filters.sort, target);
}

/** Filter target for a track, tagged with both its library membership and its original source. */
export function trackFilterTarget(track: Track, inLibrary = false): SearchFilterTarget {
  const sourceIds: SearchSourceId[] = inLibrary ? ['library', trackSourceId(track)] : [trackSourceId(track)];
  return { title: track.title, contentType: contentTypeForTrack(track), kind: 'track', sourceIds, duration: track.duration, createdAt: track.createdAt > 0 ? track.createdAt : undefined };
}

export function trackSourceId(track: Track): SearchSourceId {
  if (isLocalTrack(track) || track.source === 'local') return 'library';
  if (track.source === 'wavlake') return 'wavlake';
  if (track.source === 'podcast-index') return 'podcast-index';
  if (track.source === 'librivox') return 'librivox';
  if (track.source === 'gutenberg') return 'gutenberg';
  if (track.source === 'radio-browser') return 'radio-browser';
  return 'nostr';
}

function trackBadge(track: Track): SearchSourceBadge {
  if (track.source === 'wavlake') return 'Wavlake';
  if (track.source === 'podcast-index') return 'Podcast Index';
  if (track.source === 'librivox') return 'LibriVox';
  if (track.source === 'gutenberg') return 'Gutenberg';
  if (track.source === 'radio-browser') return 'Radio';
  return 'Nostr';
}

function trackSourceText(track: Track, inLibrary = false): string {
  const base = track.source === 'local'
    ? 'local'
    : track.source === 'wavlake'
      ? 'wavlake'
      : track.source === 'podcast-index'
        ? 'podcast index'
        : track.source === 'librivox'
          ? 'librivox'
          : track.source === 'gutenberg'
            ? 'gutenberg'
            : track.source === 'radio-browser'
              ? 'radio browser'
              : 'nostr';
  return inLibrary ? `${base} your library` : base;
}

export function searchFieldsForTrack(track: Track, inLibrary = false): SearchableFields {
  return {
    title: track.title,
    subtitle: track.artist,
    album: track.album,
    tags: (track.topics ?? []).join(' '),
    detail: track.kind === 'podcast' ? 'podcast episode' : track.kind === 'audiobook' ? 'audiobook' : '',
    source: trackSourceText(track, inLibrary),
  };
}

export function searchFieldsForBook(book: Pick<SavedAudiobook, 'title' | 'author' | 'source'>, inLibrary = false): SearchableFields {
  const base = book.source === 'gutenberg' ? 'gutenberg' : book.source === 'librivox' ? 'librivox' : book.source === 'nostr' ? 'nostr' : 'audiobook';
  return { title: book.title, subtitle: book.author, source: inLibrary ? `${base} your library` : base };
}

export function searchFieldsForShow(show: Pick<PodcastShow, 'title' | 'publisher' | 'description' | 'source'>, inLibrary = false): SearchableFields {
  const base = show.source === 'podcast-index' ? 'podcast index' : show.source === 'fountain' ? 'fountain nostr' : 'nostr';
  return { title: show.title, subtitle: show.publisher, detail: show.description, source: inLibrary ? `${base} your library` : base };
}

export function searchFieldsForRadio(station: RadioStation): SearchableFields {
  return { title: station.name, subtitle: station.location, tags: station.tags, detail: 'live radio', source: 'radio browser' };
}

export function searchFieldsForPerson(person: Pick<DirectoryPerson, 'name'>): SearchableFields {
  return { title: person.name, source: 'ostrify directory nostr' };
}

export function searchFieldsForCatalogItem(item: CatalogItem): SearchableFields {
  return {
    title: item.title,
    subtitle: item.artist,
    detail: item.type === 'artist' ? 'wavlake artist' : item.type === 'album' ? 'wavlake album' : 'wavlake track',
    source: 'wavlake',
  };
}

export function contentTypeForTrack(track: Track): SearchContentType {
  if (track.source === 'radio-browser') return 'radio';
  if (track.kind === 'podcast') return 'podcasts';
  if (track.kind === 'audiobook' || track.source === 'librivox' || track.source === 'gutenberg') return 'audiobooks';
  return 'music';
}

function favoriteShowHref(favorite: PodcastFavorite): string {
  if (favorite.source === 'nostr' && favorite.pubkey && /^[0-9a-f]{64}$/i.test(favorite.pubkey)) return `/podcasts/show/${favorite.pubkey.toLowerCase()}`;
  if (favorite.source === 'fountain' && favorite.feedGuid) return `/podcasts/fountain/${encodeURIComponent(favorite.feedGuid)}`;
  return `/podcasts?source=directory&show=${encodeURIComponent(favorite.id)}`;
}

/** Detail-page link for a track, optionally starting at a given second. Local files have no detail page. */
export function audioDetailHref(track: Track, timestamp?: number): string | undefined {
  if (isLocalTrack(track) || track.source === 'local') return undefined;
  const path = audioDetailPath(track);
  return timestamp !== undefined && Number.isFinite(timestamp) ? `${path}&t=${Math.max(0, Math.floor(timestamp))}` : path;
}

function asNpub(pubkey: string): string | undefined {
  try {
    return nip19.npubEncode(pubkey);
  } catch {
    return undefined;
  }
}

function stringField(value: unknown, keys: string[]): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const metadata = record.metadata && typeof record.metadata === 'object' && !Array.isArray(record.metadata)
    ? record.metadata as Record<string, unknown>
    : record;
  for (const key of keys) {
    const candidate = metadata[key];
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return undefined;
}

function cachedImage(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.image === 'string') return sanitizeUrl(record.image);
  return undefined;
}

interface TopCandidate extends Omit<TopSearchResult, 'score'> {
  mergeKeys?: string[];
  score?: number;
  /** Tracks carrying this inferred artist, used only for its subtitle. */
  matchCount?: number;
}

const KIND_ORDER: Record<TopResultKind, number> = {
  track: 0,
  lyrics: 1,
  radio: 2,
  artist: 3,
  album: 4,
  show: 5,
  playlist: 6,
  audiobook: 7,
  person: 8,
};

function freshnessBoost(createdAt: number | undefined): number {
  if (!createdAt || createdAt <= 0) return 0;
  const ageDays = Math.max(0, Date.now() / 1000 - createdAt) / 86400;
  // A modest, explainable recency bonus capped at 1.5 points (half-life about six months).
  return Math.min(1.5, 1.5 * Math.exp(-ageDays / 180));
}

function normalizedQueryText(query: ParsedSearchQuery): string {
  return (query.freeTerms.length ? query.freeTerms : query.terms).join(' ');
}

function inLibraryTrack(track: Track, ids: Set<string>, urls: Set<string>): boolean {
  return ids.has(track.id.toLowerCase()) || urls.has(track.url.toLowerCase());
}

export interface TopSearchInput {
  query: ParsedSearchQuery;
  tracks: Track[];
  wavlakeTracks: Track[];
  podcastEpisodes: Track[];
  wavlakeItems: CatalogItem[];
  podcastMusic: PodcastIndexMusicShow[];
  podcastShows: PodcastShow[];
  books: Array<Pick<SavedAudiobook, 'id' | 'title' | 'author' | 'covers' | 'source'>>;
  people: DirectoryPerson[];
  radio: RadioStation[];
  library: LibrarySearchResults;
  lyrics: LyricsSearchResults;
}

/**
 * Build the single deduplicated, ranked list used by both the top-bar dropdown and the results
 * page. Base relevance comes from `scoreSearchItem`; only relevant items get small, bounded boosts
 * for exact titles, followed artists, liked tracks, being in the library, playable sources, and
 * freshness. Boosts are capped at half the base score so they break ties without letting a weak
 * match leapfrog a much stronger one.
 *
 * Items are merged when they share an audio URL, a catalog id, or an artist / show / book name,
 * so one item found on several sources appears once with every source listed.
 */
export function buildTopSearchResults(input: TopSearchInput): TopSearchResult[] {
  const candidates = new Map<string, TopCandidate>();
  const aliases = new Map<string, string>();

  const merge = (existing: TopCandidate, incoming: TopCandidate) => {
    // Prefer a playable track when either copy can be played, decided before `playable` is merged.
    if (!existing.track || (!existing.playable && incoming.track)) existing.track = incoming.track;
    existing.inLibrary = !!existing.inLibrary || !!incoming.inLibrary;
    existing.isLiked = !!existing.isLiked || !!incoming.isLiked;
    existing.isFollowedArtist = !!existing.isFollowedArtist || !!incoming.isFollowedArtist;
    existing.playable = !!existing.playable || !!incoming.playable;
    existing.sourceIds = [...new Set([...existing.sourceIds, ...incoming.sourceIds])];
    existing.libraryLabel = existing.libraryLabel ?? incoming.libraryLabel;
    existing.href = existing.href ?? incoming.href;
    existing.image = existing.image ?? incoming.image;
    existing.createdAt = existing.createdAt ?? incoming.createdAt;
    existing.duration = existing.duration ?? incoming.duration;
    if (incoming.mergeKeys) for (const key of incoming.mergeKeys) aliases.set(key, existing.id);
  };

  const add = (candidate: TopCandidate) => {
    if (!candidate.id) return;
    const keys = [candidate.id, ...(candidate.mergeKeys ?? [])];
    for (const key of keys) {
      const aliasId = aliases.get(key);
      if (aliasId && candidates.has(aliasId)) {
        merge(candidates.get(aliasId)!, candidate);
        return;
      }
      if (candidates.has(key)) {
        merge(candidates.get(key)!, candidate);
        return;
      }
    }
    for (const key of keys) aliases.set(key, candidate.id);
    candidates.set(candidate.id, candidate);
  };

  const likedIds = new Set(input.library.likedTrackIds.map(id => id.toLowerCase()));
  const followedArtistKeys = new Set(input.library.followedArtists.map(artist => artist.ref.toLowerCase()));
  const followedArtistNames = new Set(input.library.followedArtists.map(artist => normalizeSearchText(artist.name)).filter(Boolean));
  const libraryTrackIds = new Set(input.library.tracks.map(track => track.id.toLowerCase()));
  const libraryTrackUrls = new Set(input.library.tracks.map(track => track.url.toLowerCase()));
  const isLikedTrack = (track: Track) => likedIds.has(track.id.toLowerCase());
  const isFollowedTrack = (track: Track) => {
    const keys = [
      track.artistId ? `wavlake:${track.artistId.toLowerCase()}` : undefined,
      track.artistPubkey ? track.artistPubkey.toLowerCase() : undefined,
      track.source === 'podcast-index' && track.kind === 'music' && track.podcastIndexFeedId ? `tuniverse:${track.podcastIndexFeedId}` : undefined,
    ].filter((key): key is string => !!key);
    if (keys.some(key => followedArtistKeys.has(key))) return true;
    return !!track.artist && followedArtistNames.has(normalizeSearchText(track.artist));
  };

  const addTrack = (track: Track, options: { fromLibrary?: boolean; local?: boolean; history?: boolean } = {}) => {
    const local = !!options.local || isLocalTrack(track) || track.source === 'local';
    const saved = !!options.fromLibrary || libraryTrackIds.has(track.id.toLowerCase()) || libraryTrackUrls.has(track.url.toLowerCase());
    const recentlyPlayed = !!options.history && !saved;
    const sourceId = local ? 'library' : trackSourceId(track);
    const sourceIds: SearchSourceId[] = saved || recentlyPlayed || local ? [...new Set<SearchSourceId>(['library', sourceId])] : [sourceId];
    const libraryLabel = local ? 'Local file' : saved ? 'In your library' : recentlyPlayed ? 'Recently played' : undefined;
    const playable = local || !!sanitizeUrl(track.url);
    add({
      id: `track:${track.id.toLowerCase()}`,
      kind: 'track',
      contentType: contentTypeForTrack(track),
      title: track.title,
      subtitle: track.artist || track.album || (local ? 'Local file' : track.source ? `${track.source} catalog` : 'Audio'),
      image: track.image,
      href: audioDetailHref(track),
      track,
      badge: libraryLabel ? (local ? 'Local file' : 'Your library') : trackBadge(track),
      sourceId,
      sourceIds,
      libraryLabel,
      inLibrary: saved,
      isLiked: isLikedTrack(track),
      isFollowedArtist: isFollowedTrack(track),
      playable,
      createdAt: track.createdAt > 0 ? track.createdAt : undefined,
      duration: track.duration,
      fields: searchFieldsForTrack(track, saved),
      mergeKeys: [`track-url:${track.url.toLowerCase()}`],
    });
  };

  for (const track of input.tracks) addTrack(track);
  for (const track of input.wavlakeTracks) addTrack(track);
  for (const track of input.podcastEpisodes) addTrack(track);
  for (const track of input.library.localTracks) addTrack(track, { fromLibrary: true, local: true });
  for (const track of input.library.tracks) addTrack(track, { fromLibrary: true });
  for (const track of input.library.historyTracks) addTrack(track, { history: true });

  for (const item of input.wavlakeItems) {
    if (item.type === 'track') continue;
    const isArtist = item.type === 'artist';
    const id = isArtist ? `artist:wavlake:${item.id.toLowerCase()}` : `album:wavlake:${item.id.toLowerCase()}`;
    const mergeKeys = isArtist
      ? [`artist:wavlake:${item.id.toLowerCase()}`, `artist:name:${normalizeSearchText(item.title)}`]
      : [`album:wavlake:${item.id.toLowerCase()}`, `album:name:${normalizeSearchText(item.artist ?? '')}:${normalizeSearchText(item.title)}`];
    const followed = isArtist && followedArtistKeys.has(`wavlake:${item.id.toLowerCase()}`);
    const sourceIds: SearchSourceId[] = followed ? ['wavlake', 'library'] : ['wavlake'];
    add({
      id,
      kind: item.type,
      contentType: 'music',
      title: item.title,
      subtitle: isArtist ? 'Wavlake artist' : item.artist ? `${item.artist} · Wavlake album` : 'Wavlake album',
      image: item.image,
      href: `/wavlake/${item.type}/${encodeURIComponent(item.id)}`,
      badge: 'Wavlake',
      sourceId: 'wavlake',
      sourceIds,
      libraryLabel: followed ? 'In your library' : undefined,
      inLibrary: followed,
      isFollowedArtist: followed,
      playable: false,
      fields: searchFieldsForCatalogItem(item),
      mergeKeys,
    });
  }

  for (const show of input.podcastMusic) {
    const followed = followedArtistKeys.has(`tuniverse:${show.feedId}`);
    add({
      id: `show:podcast-index:${show.id}`,
      kind: 'artist',
      contentType: 'music',
      title: show.title,
      subtitle: show.publisher ? `${show.publisher} · Music` : 'Podcast Index music',
      image: show.image,
      href: `/tuniverse/artist/${show.feedId}`,
      badge: 'Podcast Index',
      sourceId: 'podcast-index',
      sourceIds: followed ? ['podcast-index', 'library'] : ['podcast-index'],
      libraryLabel: followed ? 'In your library' : undefined,
      inLibrary: followed,
      isFollowedArtist: followed,
      playable: false,
      fields: searchFieldsForShow(show),
      mergeKeys: [`artist:tuniverse:${show.feedId}`, `artist:name:${normalizeSearchText(show.title)}`],
    });
  }

  for (const show of input.podcastShows) {
    const sourceId: SearchSourceId = show.source === 'podcast-index' ? 'podcast-index' : 'nostr';
    const badge: SearchSourceBadge = show.source === 'podcast-index' ? 'Podcast Index' : 'Nostr';
    const href = show.source === 'nostr' && show.pubkey && /^[0-9a-f]{64}$/i.test(show.pubkey)
      ? `/podcasts/show/${show.pubkey.toLowerCase()}`
      : `/podcasts?source=directory&show=${encodeURIComponent(show.id)}`;
    add({
      id: `show:${show.source}:${show.id}`,
      kind: 'show',
      contentType: 'podcasts',
      title: show.title,
      subtitle: show.publisher ?? 'Podcast show',
      image: show.image,
      href,
      badge,
      sourceId,
      sourceIds: [sourceId],
      playable: false,
      fields: searchFieldsForShow(show),
      mergeKeys: [`show:name:${normalizeSearchText(show.publisher ?? '')}:${normalizeSearchText(show.title)}`],
    });
    if (show.publisher?.trim()) {
      add({
        id: `person:publisher:${normalizeSearchText(show.publisher)}`,
        kind: 'person',
        contentType: 'people',
        title: show.publisher,
        subtitle: `Publisher of ${show.title}`,
        image: show.image,
        href: `/search?q=${encodeURIComponent(show.publisher)}`,
        badge,
        sourceId,
        sourceIds: [sourceId],
        playable: false,
        // Only the publisher's own name counts: a show matching the query must not pull its
        // publisher into the People results as well.
        fields: { title: show.publisher, detail: 'publisher', source: sourceId === 'podcast-index' ? 'podcast index' : 'nostr' },
      });
    }
  }

  for (const book of input.books) {
    const sourceId: SearchSourceId = book.source === 'gutenberg' ? 'gutenberg' : book.source === 'librivox' ? 'librivox' : 'nostr';
    const badge: SearchSourceBadge = book.source === 'gutenberg' ? 'Gutenberg' : book.source === 'librivox' ? 'LibriVox' : 'Nostr';
    add({
      id: `audiobook:${book.id}`,
      kind: 'audiobook',
      contentType: 'audiobooks',
      title: book.title,
      subtitle: book.author,
      image: book.covers[0],
      href: audiobookPath({ id: book.id, source: book.source, catalogId: book.id }),
      badge,
      sourceId,
      sourceIds: [sourceId],
      playable: false,
      fields: searchFieldsForBook(book),
      mergeKeys: [`audiobook:name:${normalizeSearchText(book.title)}:${normalizeSearchText(book.author)}`],
    });
  }

  for (const person of input.people) {
    const npub = asNpub(person.pubkey);
    if (!npub) continue;
    add({
      id: `person:nostr:${person.pubkey.toLowerCase()}`,
      kind: 'person',
      contentType: 'people',
      title: person.name,
      subtitle: 'Ostrify directory',
      image: person.picture,
      href: `/${npub}`,
      badge: 'Nostr',
      sourceId: 'nostr',
      sourceIds: ['nostr'],
      playable: false,
      fields: searchFieldsForPerson(person),
      mergeKeys: [`person:name:${normalizeSearchText(person.name)}`],
    });
  }

  for (const station of input.radio) {
    const safeUrl = sanitizeUrl(station.url);
    const track = safeUrl ? radioStationTrack({ ...station, url: safeUrl }) : undefined;
    add({
      id: `radio:${station.id.toLowerCase()}`,
      kind: 'radio',
      contentType: 'radio',
      title: station.name,
      subtitle: station.location || 'Live radio',
      image: station.image,
      href: track ? audioDetailPath(track) : `/search?q=${encodeURIComponent(station.name)}`,
      track,
      badge: 'Radio',
      sourceId: 'radio-browser',
      sourceIds: ['radio-browser'],
      playable: !!track,
      fields: searchFieldsForRadio(station),
    });
  }

  // Library playlists, saved albums, followed artists, saved shows and saved audiobooks.
  for (const playlist of input.library.playlists) {
    const count = playlist.trackIds.length;
    add({
      id: `playlist:${playlist.id}`,
      kind: 'playlist',
      contentType: 'music',
      title: playlist.title,
      subtitle: playlist.isLiked ? 'Liked Songs · Playlist' : `${count} ${count === 1 ? 'song' : 'songs'} · Playlist`,
      image: playlist.image,
      href: `/playlist/${encodeURIComponent(playlist.id)}`,
      badge: 'Your library',
      sourceId: 'library',
      sourceIds: ['library'],
      libraryLabel: 'In your library',
      inLibrary: true,
      playable: false,
      fields: { title: playlist.title, subtitle: playlist.description, detail: 'playlist liked songs', source: 'your library' },
      mergeKeys: [`playlist:name:${normalizeSearchText(playlist.title)}`],
    });
  }
  for (const album of input.library.savedAlbums) {
    const source: SearchSourceId = album.source === 'wavlake' ? 'wavlake' : album.source === 'tuniverse' ? 'podcast-index' : 'nostr';
    add({
      id: `album:${album.source}:${album.id}`,
      kind: 'album',
      contentType: 'music',
      title: album.title,
      subtitle: album.artist ? `${album.artist} · Saved album` : 'Saved album',
      image: album.image,
      href: savedAlbumPath(album),
      badge: 'Your library',
      sourceId: 'library',
      sourceIds: ['library', source],
      libraryLabel: 'In your library',
      inLibrary: true,
      playable: false,
      fields: { title: album.title, subtitle: album.artist, detail: 'saved album', source: `your library ${source === 'podcast-index' ? 'podcast index' : source}` },
      mergeKeys: [`album:name:${normalizeSearchText(album.artist ?? '')}:${normalizeSearchText(album.title)}`],
    });
  }
  for (const artist of input.library.followedArtists) {
    const source: SearchSourceId = artist.source === 'wavlake' ? 'wavlake' : artist.source === 'tuniverse' ? 'podcast-index' : 'nostr';
    const identityKey = artist.artistId
      ? `artist:wavlake:${artist.artistId.toLowerCase()}`
      : artist.feedId
        ? `artist:tuniverse:${artist.feedId}`
        : `artist:nostr:${(artist.pubkey ?? '').toLowerCase()}`;
    add({
      id: `artist:followed:${artist.ref.toLowerCase()}`,
      kind: 'artist',
      contentType: 'music',
      title: artist.name,
      subtitle: 'Artist you follow',
      image: artist.image,
      href: artist.href,
      badge: 'Your library',
      sourceId: 'library',
      sourceIds: ['library', source],
      libraryLabel: 'In your library',
      inLibrary: true,
      isFollowedArtist: true,
      playable: false,
      fields: { title: artist.name, detail: 'artist you follow', source: 'your library' },
      mergeKeys: [identityKey, `artist:name:${normalizeSearchText(artist.name)}`],
    });
  }
  for (const favorite of input.library.savedShows) {
    const sourceId: SearchSourceId = favorite.source === 'podcast-index' ? 'podcast-index' : 'nostr';
    add({
      id: `show:favorite:${favorite.id}`,
      kind: 'show',
      contentType: 'podcasts',
      title: favorite.title,
      subtitle: favorite.publisher ? `${favorite.publisher} · Saved show` : 'Saved podcast show',
      image: favorite.image,
      href: favoriteShowHref(favorite),
      badge: 'Your library',
      sourceId: 'library',
      sourceIds: ['library', sourceId],
      libraryLabel: 'In your library',
      inLibrary: true,
      playable: false,
      fields: { title: favorite.title, subtitle: favorite.publisher, detail: 'saved podcast show', source: `your library ${sourceId === 'podcast-index' ? 'podcast index' : 'nostr'}` },
      mergeKeys: [`show:name:${normalizeSearchText(favorite.publisher ?? '')}:${normalizeSearchText(favorite.title)}`],
    });
  }
  for (const track of input.library.savedEpisodes) addTrack(track, { fromLibrary: true });
  for (const book of input.library.savedBooks) {
    const source: SearchSourceId = book.source === 'gutenberg' ? 'gutenberg' : book.source === 'librivox' ? 'librivox' : 'nostr';
    add({
      id: `audiobook:${book.id}`,
      kind: 'audiobook',
      contentType: 'audiobooks',
      title: book.title,
      subtitle: `${book.author} · Saved audiobook`,
      image: book.covers[0],
      href: audiobookPath(book),
      badge: 'Your library',
      sourceId: 'library',
      sourceIds: ['library', source],
      libraryLabel: 'In your library',
      inLibrary: true,
      playable: false,
      fields: searchFieldsForBook(book, true),
      mergeKeys: [`audiobook:name:${normalizeSearchText(book.title)}:${normalizeSearchText(book.author)}`],
    });
  }

  for (const hit of input.lyrics.hits) {
    // The same line can be reached from two copies of a track; keep the first.
    const inLibrary = inLibraryTrack(hit.track, libraryTrackIds, libraryTrackUrls);
    const sourceId = trackSourceId(hit.track);
    add({
      id: `lyrics:${hit.id}`,
      kind: 'lyrics',
      contentType: contentTypeForTrack(hit.track),
      title: hit.track.title,
      subtitle: `${hit.kind === 'transcript' ? 'Transcript' : 'Lyrics'} · ${hit.track.artist || 'Audio'}`,
      image: hit.track.image,
      href: audioDetailHref(hit.track, hit.timestamp),
      track: hit.track,
      badge: inLibrary ? 'Your library' : trackBadge(hit.track),
      sourceId,
      sourceIds: inLibrary ? ['library', sourceId] : [sourceId],
      libraryLabel: inLibrary ? 'In your library' : undefined,
      inLibrary,
      isLiked: isLikedTrack(hit.track),
      isFollowedArtist: isFollowedTrack(hit.track),
      playable: !!sanitizeUrl(hit.track.url) || isLocalTrack(hit.track),
      createdAt: hit.track.createdAt > 0 ? hit.track.createdAt : undefined,
      duration: hit.track.duration,
      lyricsKind: hit.kind,
      timestamp: hit.timestamp,
      snippet: hit.snippet,
      fields: { ...searchFieldsForTrack(hit.track, inLibrary), detail: `${hit.kind} ${hit.snippet}` },
      mergeKeys: [`lyrics:${hit.track.id.toLowerCase()}:${hit.timestamp ?? 'unsynced'}`],
    });
  }

  // Artists named on matching tracks are added last, so they merge into the catalog or followed artist
  // when there is one and only stand alone when the artist has no page of their own yet.
  const artists = new Map<string, TopCandidate>();
  for (const track of [...input.tracks, ...input.wavlakeTracks, ...input.podcastEpisodes, ...input.library.tracks]) {
    const name = track.artist?.trim();
    if (!name || scoreSearchItem({ title: name }, input.query) === null) continue;
    const artistId = track.artistId?.toLowerCase();
    const feedId = track.source === 'podcast-index' && track.kind === 'music' ? track.podcastIndexFeedId : undefined;
    const pubkey = track.artistPubkey?.toLowerCase();
    const identity = artistId
      ? `artist:wavlake:${artistId}`
      : feedId
        ? `artist:tuniverse:${feedId}`
        : pubkey && /^[0-9a-f]{64}$/.test(pubkey) ? `artist:nostr:${pubkey}` : undefined;
    const normalized = normalizeSearchText(name);
    const source: SearchSourceId = artistId ? 'wavlake' : feedId ? 'podcast-index' : 'nostr';
    const npub = pubkey && /^[0-9a-f]{64}$/.test(pubkey) ? asNpub(pubkey) : undefined;
    const previous = artists.get(identity ?? normalized);
    const href = artistId
      ? `/wavlake/artist/${encodeURIComponent(artistId)}`
      : feedId
        ? `/tuniverse/artist/${feedId}`
        : npub ? `/${npub}` : `/search?q=${encodeURIComponent(name)}`;
    if (previous) {
      previous.matchCount = (previous.matchCount ?? 0) + 1;
      previous.image = previous.image ?? track.image;
      continue;
    }
    artists.set(identity ?? normalized, {
      id: `artist:tracks:${identity ?? `name:${normalized}`}`,
      kind: 'artist',
      contentType: 'music',
      title: name,
      subtitle: 'Artist',
      image: track.image,
      href,
      badge: artistId ? 'Wavlake' : feedId ? 'Podcast Index' : 'Nostr',
      sourceId: source,
      sourceIds: [source],
      playable: false,
      fields: { title: name, detail: 'artist' },
      mergeKeys: [identity, `artist:name:${normalized}`].filter((key): key is string => !!key),
      matchCount: 1,
    });
  }
  for (const artist of artists.values()) {
    const { matchCount, ...candidate } = artist;
    add({ ...candidate, subtitle: `${matchCount} matching ${matchCount === 1 ? 'track' : 'tracks'}` });
  }

  const exactQuery = normalizedQueryText(input.query);
  const ranked: TopSearchResult[] = [];
  for (const candidate of candidates.values()) {
    const base = scoreSearchItem(candidate.fields, input.query);
    if (base === null) continue;
    const titleNormalized = normalizeSearchText(candidate.title);
    let rawBoost = 0;
    if (exactQuery && titleNormalized === exactQuery) rawBoost += 8;
    if (candidate.isFollowedArtist) rawBoost += 4;
    if (candidate.isLiked) rawBoost += 4;
    if (candidate.inLibrary) rawBoost += 2;
    if (candidate.playable) rawBoost += 2;
    rawBoost += freshnessBoost(candidate.createdAt);
    const boost = Math.min(rawBoost, base * 0.5);
    const { mergeKeys: _mergeKeys, score: _score, ...rest } = candidate;
    ranked.push({ ...rest, score: base + boost });
  }
  return ranked.sort((a, b) =>
    b.score - a.score
    || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
    || a.title.localeCompare(b.title)
    || a.id.localeCompare(b.id));
}

/** Highlight-friendly snippet that keeps the text around the first matching term. */
export function makeSnippet(text: string, terms: string[], maxLength = 180): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLength) return clean;
  const lower = clean.toLocaleLowerCase();
  let matchIndex = -1;
  for (const term of terms) {
    const normalized = term.trim().toLocaleLowerCase();
    if (!normalized) continue;
    const found = lower.indexOf(normalized);
    if (found >= 0 && (matchIndex < 0 || found < matchIndex)) matchIndex = found;
  }
  if (matchIndex < 0) return `${clean.slice(0, maxLength - 1).trimEnd()}…`;
  const start = Math.max(0, matchIndex - Math.floor(maxLength / 3));
  const end = Math.min(clean.length, start + maxLength);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end).trim()}${end < clean.length ? '…' : ''}`;
}

/** Stable helper used by GlobalSearch for cached profiles and other lightweight extra suggestions. */
export function scoreTopResultFields(fields: SearchableFields, query: ParsedSearchQuery): number | null {
  return scoreSearchItem(fields, query);
}

/** Profile picture from a cached kind-0 profile (`{ metadata }` or the metadata itself). HTTPS only. */
export function cachedPicture(value: unknown): string | undefined {
  const picture = stringField(value, ['picture']);
  return picture ? sanitizeUrl(picture) : undefined;
}

export function cachedProfileName(value: unknown): string | undefined {
  return stringField(value, ['display_name', 'name']);
}

export function cachedWavlakeArtist(value: unknown): { name?: string; image?: string } {
  return {
    name: stringField(value, ['title', 'name']),
    image: cachedImage(value),
  };
}

export function cachedTuniverseArtist(value: unknown): { name?: string; image?: string } {
  return {
    name: stringField(value, ['artist', 'title', 'name']),
    image: cachedImage(value),
  };
}
